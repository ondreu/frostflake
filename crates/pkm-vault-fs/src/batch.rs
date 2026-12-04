use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io,
    path::{Path, PathBuf},
};

use pkm_core::{
    EditError, Note, Revision,
    commands::{
        BatchItem, BatchRequest, BatchResult, BatchStatus, CitationResult, ItemOutcome, ItemResult,
        Operation,
    },
    search::fold,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::{CommandError, Vault, VaultError, queries::wire_path, sync_directory};

pub(crate) struct BatchStore {
    lock_path: PathBuf,
    database_path: PathBuf,
}

impl BatchStore {
    pub(crate) fn new(vault: &Path, state: &Path) -> io::Result<Self> {
        let vault = fs::canonicalize(vault)?;
        let state = fs::canonicalize(state)?;
        if state.starts_with(&vault) || !state.is_dir() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "batch state must be an existing directory outside the vault",
            ));
        }
        let key = Revision::from_bytes(vault.as_os_str().as_encoded_bytes());
        let store = Self {
            lock_path: state.join(format!("{key}.lock")),
            database_path: state.join(format!("{key}.sqlite3")),
        };
        for path in [
            &store.lock_path,
            &store.database_path,
            &state.join(format!("{key}.sqlite3-wal")),
            &state.join(format!("{key}.sqlite3-shm")),
        ] {
            match fs::symlink_metadata(path) {
                Ok(metadata) if !metadata.is_file() => {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidInput,
                        "batch state entries must be regular files",
                    ));
                }
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        Ok(store)
    }

    pub(crate) fn lock(&self) -> io::Result<File> {
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&self.lock_path)?;
        lock.lock()?;
        Ok(lock)
    }

    fn connect(&self) -> Result<Connection, CommandError> {
        let connection = Connection::open(&self.database_path).map_err(journal_error)?;
        connection
            .execute_batch(
                "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = FULL;
             CREATE TABLE IF NOT EXISTS batches (
                 id TEXT PRIMARY KEY, digest TEXT NOT NULL, progress TEXT NOT NULL
             ) STRICT;",
            )
            .map_err(journal_error)?;
        Ok(connection)
    }
}

fn journal_error(_: impl std::error::Error) -> CommandError {
    CommandError::new("batch_journal_error")
}

#[derive(Default, Deserialize, Serialize)]
struct Progress {
    items: Vec<ItemResult>,
    pending: Option<Intent>,
}

#[derive(Deserialize, Serialize)]
struct Intent {
    path: String,
    previous_revision: Option<String>,
    revision: String,
}

struct Journal<'a> {
    connection: &'a Connection,
    id: &'a str,
    progress: Progress,
}

impl<'a> Journal<'a> {
    fn open(connection: &'a Connection, request: &'a BatchRequest) -> Result<Self, CommandError> {
        let digest =
            Revision::from_bytes(&serde_json::to_vec(request).map_err(journal_error)?).to_string();
        let record: Option<(String, String)> = connection
            .query_row(
                "SELECT digest, progress FROM batches WHERE id = ?1",
                [&request.batch_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(journal_error)?;
        let progress = if let Some((stored, progress)) = record {
            if stored != digest {
                return Err(CommandError::new("idempotency_key_reuse"));
            }
            serde_json::from_str(&progress).map_err(journal_error)?
        } else {
            let progress = Progress::default();
            let json = serde_json::to_string(&progress).map_err(journal_error)?;
            connection
                .execute(
                    "INSERT INTO batches (id, digest, progress) VALUES (?1, ?2, ?3)",
                    params![request.batch_id, digest, json],
                )
                .map_err(journal_error)?;
            progress
        };
        Ok(Self {
            connection,
            id: &request.batch_id,
            progress,
        })
    }

    fn save(&self) -> Result<(), CommandError> {
        let json = serde_json::to_string(&self.progress).map_err(journal_error)?;
        self.connection
            .execute(
                "UPDATE batches SET progress = ?2 WHERE id = ?1",
                params![self.id, json],
            )
            .map_err(journal_error)?;
        Ok(())
    }
}

impl Vault {
    pub fn can_apply_batch(&self) -> bool {
        self.batch.is_some()
    }

    pub fn apply_batch(&self, request: BatchRequest) -> Result<BatchResult, CommandError> {
        self.apply_batch_inner(request, || Ok(()))
    }

    fn apply_batch_inner(
        &self,
        request: BatchRequest,
        mut after_write: impl FnMut() -> Result<(), CommandError>,
    ) -> Result<BatchResult, CommandError> {
        let store = self
            .batch
            .as_ref()
            .ok_or_else(|| CommandError::new("batch_write_disabled"))?;
        if !valid_structure(&request) {
            return Err(CommandError::new("invalid_batch"));
        }
        let _lock = store.lock().map_err(journal_error)?;
        let connection = store.connect()?;
        let mut journal = Journal::open(&connection, &request)?;
        for item in request.items.iter().skip(journal.progress.items.len()) {
            let path = wire_path(&item.path);
            let outcome = match path {
                Some(path) => self.apply_item(item, path, &mut journal, &mut after_write)?,
                None => reject("invalid_note_path"),
            };
            journal.progress.pending = None;
            journal.progress.items.push(ItemResult {
                item_id: item.item_id.clone(),
                path: item.path.clone(),
                outcome,
            });
            journal.save()?;
        }
        let items = journal.progress.items;
        let rejected = items
            .iter()
            .filter(|item| matches!(item.outcome, ItemOutcome::Rejected { .. }))
            .count();
        let status = match rejected {
            0 => BatchStatus::Completed,
            count if count == items.len() => BatchStatus::Rejected,
            _ => BatchStatus::Partial,
        };
        Ok(BatchResult {
            batch_id: request.batch_id,
            status,
            items,
        })
    }

    fn apply_item(
        &self,
        item: &BatchItem,
        path: &Path,
        journal: &mut Journal<'_>,
        after_write: &mut impl FnMut() -> Result<(), CommandError>,
    ) -> Result<ItemOutcome, CommandError> {
        if let Some(intent) = &journal.progress.pending {
            let pending_path = Path::new(&intent.path);
            let current = match self.read_note(pending_path) {
                Ok(note) => Some(note.revision().to_string()),
                Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => None,
                Err(VaultError::NotRegularFile) => {
                    return Ok(conflict(intent.previous_revision.clone(), None));
                }
                Err(error) => return Err(error.into()),
            };
            if current.as_ref() == Some(&intent.revision) {
                let (directory, _) = self.note_location(pending_path)?;
                sync_directory(&directory)?;
                return Ok(applied(intent));
            }
            if current != intent.previous_revision {
                return Ok(conflict(intent.previous_revision.clone(), current));
            }
        }
        let (note, previous_revision) = match self.prepare(item, path) {
            Ok(prepared) => prepared,
            Err(outcome) => return Ok(outcome),
        };
        journal.progress.pending = Some(Intent {
            path: item.path.clone(),
            previous_revision: previous_revision.map(|revision| revision.to_string()),
            revision: note.revision().to_string(),
        });
        journal.save()?;

        let result = match (&item.operation, previous_revision) {
            (Operation::Create { .. }, _) => self.create_note(path, &note),
            (
                Operation::Edit {
                    start_byte,
                    end_byte,
                    replacement,
                    ..
                },
                Some(revision),
            ) => self
                .edit_note_inner(path, revision, *start_byte..*end_byte, replacement)
                .map(|_| ()),
            _ => unreachable!("an edit intent always includes the original revision"),
        };
        match result {
            Ok(()) => {
                let (directory, _) = self.note_location(path)?;
                sync_directory(&directory)?;
                after_write()?;
                Ok(applied(
                    journal
                        .progress
                        .pending
                        .as_ref()
                        .expect("intent saved before write"),
                ))
            }
            Err(VaultError::Edit(EditError::StaleRevision { actual })) => Ok(conflict(
                previous_revision.map(|rev| rev.to_string()),
                Some(actual.to_string()),
            )),
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::AlreadyExists => {
                let current = self
                    .read_note(path)
                    .ok()
                    .map(|note| note.revision().to_string());
                Ok(conflict(None, current))
            }
            Err(error) => Ok(reject_vault_error(error)),
        }
    }

    fn prepare(
        &self,
        item: &BatchItem,
        path: &Path,
    ) -> Result<(Note, Option<Revision>), ItemOutcome> {
        for citation in &item.citations {
            match self.resolve_citation(citation.clone()) {
                Ok(CitationResult::Valid { .. }) => {}
                Ok(CitationResult::Stale { .. }) => return Err(reject("stale_citation")),
                Err(error) => return Err(reject(error.code)),
            }
        }
        match &item.operation {
            Operation::Create { source } => {
                if let Some((existing_path, revision)) = self.find_equivalent(path)? {
                    return Err(ItemOutcome::Skipped {
                        reason: "equivalent_exists".into(),
                        existing_path,
                        revision,
                    });
                }
                Ok((Note::from_source(source.clone()), None))
            }
            Operation::Edit {
                expected_revision,
                start_byte,
                end_byte,
                replacement,
            } => {
                let expected = expected_revision
                    .parse::<Revision>()
                    .map_err(|_| reject("invalid_revision"))?;
                let note = self.read_note(path).map_err(reject_vault_error)?;
                let changed = note
                    .apply_edit(expected, *start_byte..*end_byte, replacement)
                    .map_err(|error| match error {
                        EditError::StaleRevision { actual } => {
                            conflict(Some(expected.to_string()), Some(actual.to_string()))
                        }
                        EditError::InvalidRange => reject("invalid_byte_range"),
                    })?;
                Ok((changed, Some(expected)))
            }
        }
    }

    fn find_equivalent(&self, path: &Path) -> Result<Option<(String, String)>, ItemOutcome> {
        let (directory, name) = self.note_location(path).map_err(reject_vault_error)?;
        let requested = Path::new(name)
            .file_stem()
            .and_then(|stem| stem.to_str())
            .ok_or_else(|| reject("invalid_note_path"))?;
        let equivalent_name = equivalent_key(requested);
        let mut found = None;
        for entry in directory
            .entries()
            .map_err(|error| reject_vault_error(error.into()))?
        {
            let entry = entry.map_err(|error| reject_vault_error(error.into()))?;
            let filename = entry.file_name();
            let candidate = Path::new(&filename);
            if candidate
                .extension()
                .is_none_or(|extension| !extension.eq_ignore_ascii_case("md"))
                || candidate
                    .file_stem()
                    .and_then(|stem| stem.to_str())
                    .is_none_or(|stem| equivalent_key(stem) != equivalent_name)
            {
                continue;
            }
            if found.is_some() {
                return Err(reject("ambiguous_equivalent"));
            }
            found = Some(filename);
        }
        let Some(found) = found else { return Ok(None) };
        let matching = path.with_file_name(found);
        let (note, _) =
            crate::load_note(&directory, matching.file_name().expect("matching filename"))
                .map_err(reject_vault_error)?;
        let path = matching
            .components()
            .map(|component| component.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        Ok(Some((path, note.revision().to_string())))
    }
}

fn valid_structure(request: &BatchRequest) -> bool {
    let valid_id = |id: &str| !id.trim().is_empty() && id.chars().count() <= 128;
    let mut ids = HashSet::new();
    valid_id(&request.batch_id)
        && (1..=5).contains(&request.items.len())
        && request
            .items
            .iter()
            .all(|item| valid_id(&item.item_id) && ids.insert(&item.item_id))
}

fn equivalent_key(name: &str) -> String {
    fold(name).split_whitespace().collect::<Vec<_>>().join(" ")
}

fn reject_vault_error(error: VaultError) -> ItemOutcome {
    reject(CommandError::from(error).code)
}

fn reject(reason: &str) -> ItemOutcome {
    ItemOutcome::Rejected {
        reason: reason.into(),
        expected_revision: None,
        current_revision: None,
    }
}

fn conflict(expected_revision: Option<String>, current_revision: Option<String>) -> ItemOutcome {
    ItemOutcome::Rejected {
        reason: "conflict".into(),
        expected_revision,
        current_revision,
    }
}

fn applied(intent: &Intent) -> ItemOutcome {
    ItemOutcome::Applied {
        previous_revision: intent.previous_revision.clone(),
        revision: intent.revision.clone(),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn open(root: &Path, state: &Path) -> Vault {
        let mut vault = Vault::open(root).unwrap();
        vault.batch = Some(BatchStore::new(root, state).unwrap());
        vault
    }

    fn request(value: &Value) -> BatchRequest {
        serde_json::from_value(value.clone()).unwrap()
    }

    #[test]
    fn reconciles_two_interrupted_writes_and_returns_the_stored_partial_result() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("vault");
        fs::create_dir(&root).unwrap();
        let state = fixture.path().join("state");
        fs::create_dir(&state).unwrap();
        let original = "\u{feff}# Today\r\n\r\nKeep [[link]].\r\n";
        let daily = root.join("Today.md");
        fs::write(&daily, original).unwrap();
        let original_revision = Revision::from_bytes(original.as_bytes()).to_string();
        let value = json!({
            "batch_id": "restart-test",
            "items": [
                {"item_id": "create", "op": "create", "path": "Research.md", "source": "Source."},
                {"item_id": "append", "op": "edit", "path": "Today.md",
                 "expected_revision": original_revision, "start_byte": original.len(), "end_byte": original.len(),
                 "replacement": "- [ ] [[Research]]\r\n"},
                {"item_id": "stale", "op": "edit", "path": "Today.md",
                 "expected_revision": original_revision, "start_byte": 0, "end_byte": 0, "replacement": "stale"}
            ]
        });

        let interrupted = || Err(CommandError::new("injected_interruption"));
        let first = open(&root, &state).apply_batch_inner(request(&value), interrupted);
        assert_eq!(first.unwrap_err().code, "injected_interruption");
        assert_eq!(
            fs::read_to_string(root.join("Research.md")).unwrap(),
            "Source."
        );
        assert_eq!(fs::read_to_string(&daily).unwrap(), original);

        let second = open(&root, &state).apply_batch_inner(request(&value), interrupted);
        assert_eq!(second.unwrap_err().code, "injected_interruption");
        let edited = format!("{original}- [ ] [[Research]]\r\n");
        assert_eq!(fs::read_to_string(&daily).unwrap(), edited);

        let vault = open(&root, &state);
        let result = vault.apply_batch(request(&value)).unwrap();
        assert_eq!(result.status, BatchStatus::Partial);
        assert!(matches!(
            result.items[0].outcome,
            ItemOutcome::Applied { .. }
        ));
        assert!(matches!(
            result.items[1].outcome,
            ItemOutcome::Applied { .. }
        ));
        assert!(
            matches!(&result.items[2].outcome, ItemOutcome::Rejected { reason, .. } if reason == "conflict")
        );
        assert_eq!(result, vault.apply_batch(request(&value)).unwrap());
        assert_eq!(fs::read_to_string(&daily).unwrap(), edited);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);

        let mut different = value;
        different["items"][0]["source"] = json!("different source");
        assert_eq!(
            vault.apply_batch(request(&different)).unwrap_err().code,
            "idempotency_key_reuse"
        );
    }

    #[test]
    fn recovery_never_replaces_a_new_external_revision() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("vault");
        fs::create_dir(&root).unwrap();
        let path = root.join("Today.md");
        fs::write(&path, "original").unwrap();
        let original_revision = Revision::from_bytes(b"original").to_string();
        let value = json!({
            "batch_id": "external",
            "items": [{"item_id": "edit", "op": "edit", "path": "Today.md",
                "expected_revision": original_revision, "start_byte": 8, "end_byte": 8, "replacement": " appended"}]
        });
        let result = open(&root, fixture.path()).apply_batch_inner(request(&value), || {
            Err(CommandError::new("injected_interruption"))
        });
        assert_eq!(result.unwrap_err().code, "injected_interruption");
        fs::write(&path, "external").unwrap();
        let result = open(&root, fixture.path())
            .apply_batch(request(&value))
            .unwrap();
        assert_eq!(result.status, BatchStatus::Rejected);
        assert!(matches!(&result.items[0].outcome, ItemOutcome::Rejected {
            reason, current_revision: Some(revision), ..
        } if reason == "conflict" && revision == &Revision::from_bytes(b"external").to_string()));
        assert_eq!(fs::read_to_string(path).unwrap(), "external");
    }
}
