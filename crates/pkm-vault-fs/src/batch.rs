use std::{
    collections::HashSet,
    fs,
    io::{self, Write},
    ops::Range,
    path::Path,
};

use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use cap_tempfile::{TempDir, TempFile};
use pkm_core::{EditError, Note, Revision};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

use crate::{
    Vault, VaultError,
    search::{json_revision, markdown_paths, portable_path},
};

pub struct BatchState {
    directory: Dir,
    namespace: String,
}

#[derive(Deserialize, Serialize, JsonSchema)]
pub struct BatchRequest {
    /// A stable client-generated ID. Repeat the same ID and payload after a timeout.
    pub batch_id: String,
    /// One to five independent operations, processed in order.
    pub items: Vec<BatchItem>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
pub struct BatchItem {
    pub item_id: String,
    pub path: String,
    #[serde(flatten)]
    pub operation: Operation,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Operation {
    Create {
        source: String,
    },
    Edit {
        expected_revision: String,
        start_byte: usize,
        end_byte: usize,
        replacement: String,
    },
    AppendTask {
        expected_revision: String,
        checkbox: String,
    },
}

#[derive(Serialize)]
pub struct BatchResult {
    batch_id: String,
    status: &'static str,
    items: Vec<ItemResult>,
}

#[derive(Deserialize, Serialize)]
struct ItemResult {
    item_id: String,
    path: String,
    #[serde(flatten)]
    outcome: Outcome,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum Outcome {
    Applied {
        revision: String,
        previous_revision: Option<String>,
    },
    Skipped {
        reason: String,
        revision: String,
        existing_path: String,
    },
    Rejected {
        reason: String,
        expected_revision: Option<String>,
        current_revision: Option<String>,
        existing_path: Option<String>,
    },
}

#[derive(Deserialize, Serialize)]
struct Intent {
    previous: Option<String>,
    planned: String,
}

#[derive(Deserialize, Serialize)]
struct Journal {
    request_hash: String,
    items: Vec<ItemResult>,
    pending: Option<Intent>,
}

enum Change {
    Create {
        note: Note,
    },
    Edit {
        expected: Revision,
        range: Range<usize>,
        replacement: String,
        note: Note,
    },
}

impl BatchState {
    /// Opens an existing private state directory outside the vault. Share it between clients.
    pub fn open(vault: &Path, state: &Path) -> Result<Self, VaultError> {
        let vault = fs::canonicalize(vault)?;
        let state = fs::canonicalize(state)?;
        if state.starts_with(&vault) {
            return Err(VaultError::InvalidRequest(
                "batch state must be outside the vault",
            ));
        }
        Ok(Self {
            directory: Dir::open_ambient_dir(state, ambient_authority())?,
            namespace: json_revision(&vault)?.to_string(),
        })
    }

    pub fn apply(&self, vault: &Vault, request: BatchRequest) -> Result<BatchResult, VaultError> {
        let mut ids = HashSet::new();
        if !valid_id(&request.batch_id)
            || !(1..=5).contains(&request.items.len())
            || request
                .items
                .iter()
                .any(|item| !valid_id(&item.item_id) || !ids.insert(&item.item_id))
        {
            return Err(VaultError::InvalidRequest(
                "expected a batch ID and one to five unique item IDs",
            ));
        }
        let lock = self
            .directory
            .open_with(
                format!("{}.lock", self.namespace),
                OpenOptions::new()
                    .read(true)
                    .write(true)
                    .create(true)
                    .follow(FollowSymlinks::No),
            )?
            .into_std();
        lock.lock()?;
        let request_hash = json_revision(&request)?.to_string();
        let key = json_revision(&request.batch_id)?;
        let filename = format!("{}-{key}.json", self.namespace);
        let mut journal = match self.directory.open_with(
            &filename,
            OpenOptions::new().read(true).follow(FollowSymlinks::No),
        ) {
            Ok(file) => serde_json::from_reader(file).map_err(io::Error::other)?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => Journal {
                request_hash: request_hash.clone(),
                items: Vec::new(),
                pending: None,
            },
            Err(error) => return Err(error.into()),
        };
        if journal.request_hash != request_hash {
            return Err(VaultError::InvalidRequest("idempotency_key_reuse"));
        }
        let remaining = request.items.get(journal.items.len()..).ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                "invalid batch journal item count",
            )
        })?;
        for item in remaining {
            let outcome = self.apply_item(vault, item, &mut journal, &filename)?;
            journal.items.push(ItemResult {
                item_id: item.item_id.clone(),
                path: item.path.clone(),
                outcome,
            });
            journal.pending = None;
            self.save(&filename, &journal)?;
        }
        let rejected = journal
            .items
            .iter()
            .filter(|item| matches!(item.outcome, Outcome::Rejected { .. }))
            .count();
        let status = match rejected {
            0 => "completed",
            count if count == journal.items.len() => "rejected",
            _ => "partial",
        };
        Ok(BatchResult {
            batch_id: request.batch_id,
            status,
            items: journal.items,
        })
    }

    fn apply_item(
        &self,
        vault: &Vault,
        item: &BatchItem,
        journal: &mut Journal,
        filename: &str,
    ) -> Result<Outcome, VaultError> {
        if let Some(intent) = &journal.pending {
            let actual = match vault.read_note(&item.path) {
                Ok(note) => Some(note.revision().to_string()),
                Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => None,
                Err(error) => return Ok(item_error(item, error)),
            };
            if actual.as_deref() == Some(intent.planned.as_str()) {
                return Ok(intent.applied());
            }
            if actual != intent.previous {
                return Ok(rejected(
                    "recovery_conflict",
                    intent.previous.clone(),
                    actual,
                ));
            }
        }
        let change = match prepare(vault, item) {
            Ok(Ok(change)) => change,
            Ok(Err(outcome)) => return Ok(outcome),
            Err(error) => return Ok(item_error(item, error)),
        };
        let intent = match &change {
            Change::Create { note } => Intent {
                previous: None,
                planned: note.revision().to_string(),
            },
            Change::Edit { expected, note, .. } => Intent {
                previous: Some(expected.to_string()),
                planned: note.revision().to_string(),
            },
        };
        journal.pending = Some(intent);
        self.save(filename, journal)?;
        let written = match change {
            Change::Create { note } => create(vault, &item.path, &note),
            Change::Edit {
                expected,
                range,
                replacement,
                ..
            } => vault
                .edit_note(&item.path, expected, range, &replacement)
                .map(|_| ()),
        };
        Ok(match written {
            Ok(()) => journal
                .pending
                .as_ref()
                .expect("intent was written above")
                .applied(),
            Err(error) => item_error(item, error),
        })
    }

    fn save(&self, filename: &str, journal: &Journal) -> Result<(), VaultError> {
        let mut staged = TempFile::new(&self.directory)?;
        serde_json::to_writer(&mut staged, journal).map_err(io::Error::other)?;
        staged.as_file().sync_all()?;
        staged.replace(filename)?;
        Ok(())
    }
}

impl Intent {
    fn applied(&self) -> Outcome {
        Outcome::Applied {
            revision: self.planned.clone(),
            previous_revision: self.previous.clone(),
        }
    }
}

fn valid_id(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn prepare(vault: &Vault, item: &BatchItem) -> Result<Result<Change, Outcome>, VaultError> {
    let path = Path::new(&item.path);
    if portable_path(path).as_deref() != Some(&item.path)
        || item.path.contains(['\\', ':'])
        || item
            .path
            .split('/')
            .any(|part| part.starts_with('.') || part.ends_with([' ', '.']))
    {
        return Err(VaultError::InvalidNotePath);
    }
    vault.note_location(path)?;
    if let Operation::Create { source } = &item.operation {
        return prepare_create(vault, path, source);
    }

    let original = vault.read_note(path)?;
    let (expected, range, replacement) = match &item.operation {
        Operation::Edit {
            expected_revision,
            start_byte,
            end_byte,
            replacement,
        } => (
            parse_revision(expected_revision)?,
            *start_byte..*end_byte,
            replacement.clone(),
        ),
        Operation::AppendTask {
            expected_revision,
            checkbox,
        } => {
            let revision = parse_revision(expected_revision)?;
            if revision != original.revision() {
                return Err(EditError::StaleRevision {
                    actual: original.revision(),
                }
                .into());
            }
            if !checkbox
                .strip_prefix("- [ ] ")
                .is_some_and(|text| !text.trim().is_empty())
                || checkbox.contains(['\n', '\r'])
            {
                return Err(VaultError::InvalidRequest("invalid_checkbox"));
            }
            if original
                .source()
                .lines()
                .any(|line| line.trim_start_matches('\u{feff}') == checkbox)
            {
                return Ok(Err(skipped("unchanged", &item.path, &original)));
            }
            let text = original.source();
            let end = text.len();
            let newline = if text
                .split_once('\n')
                .is_some_and(|(first, _)| first.ends_with('\r'))
            {
                "\r\n"
            } else {
                "\n"
            };
            let separator = if text.is_empty() || text == "\u{feff}" || text.ends_with('\n') {
                ""
            } else {
                newline
            };
            (
                revision,
                end..end,
                format!("{separator}{checkbox}{newline}"),
            )
        }
        Operation::Create { .. } => unreachable!(),
    };
    let note = original.apply_edit(expected, range.clone(), &replacement)?;
    if original == note {
        return Ok(Err(skipped("unchanged", &item.path, &original)));
    }
    Ok(Ok(Change::Edit {
        expected,
        range,
        replacement,
        note,
    }))
}

fn prepare_create(
    vault: &Vault,
    path: &Path,
    source: &str,
) -> Result<Result<Change, Outcome>, VaultError> {
    let title = title_key(
        path.file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or_default(),
    );
    if title.is_empty() {
        return Err(VaultError::InvalidNotePath);
    }
    let without_accents = accent_key(&title);
    let mut paths = markdown_paths(&vault.root, Path::new(""))?;
    paths.sort_unstable();
    let mut candidate = None;
    for existing in paths {
        let (Some(stem), Some(name)) = (
            existing.file_stem().and_then(|stem| stem.to_str()),
            portable_path(&existing),
        ) else {
            continue;
        };
        let key = title_key(stem);
        if key == title
            && let Ok(note) = vault.read_note(&existing)
        {
            return Ok(Err(skipped("equivalent_exists", &name, &note)));
        }
        if accent_key(&key) == without_accents {
            candidate.get_or_insert(name);
        }
    }
    if let Some(path) = candidate {
        let current_revision = vault
            .read_note(&path)
            .ok()
            .map(|note| note.revision().to_string());
        return Ok(Err(Outcome::Rejected {
            reason: "possible_equivalent".into(),
            expected_revision: None,
            current_revision,
            existing_path: Some(path),
        }));
    }
    Ok(Ok(Change::Create {
        note: Note::from_source(source.to_owned()),
    }))
}

fn title_key(stem: &str) -> String {
    stem.nfc()
        .flat_map(char::to_lowercase)
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn accent_key(title: &str) -> String {
    title
        .nfd()
        .filter(|character| !is_combining_mark(*character))
        .collect()
}

fn create(vault: &Vault, path: &str, note: &Note) -> Result<(), VaultError> {
    let (directory, name) = vault.note_location(Path::new(path))?;
    let temporary = TempDir::new_in(&directory)?;
    let mut staged = temporary.create("note")?;
    staged.write_all(note.source().as_bytes())?;
    staged.sync_all()?;
    drop(staged);
    temporary.hard_link("note", &directory, name)?;
    Ok(())
}

fn parse_revision(revision: &str) -> Result<Revision, VaultError> {
    revision
        .parse()
        .map_err(|_| VaultError::InvalidRequest("invalid_revision"))
}

fn skipped(reason: &str, path: &str, note: &Note) -> Outcome {
    Outcome::Skipped {
        reason: reason.into(),
        revision: note.revision().to_string(),
        existing_path: path.into(),
    }
}

fn rejected(
    reason: &str,
    expected_revision: Option<String>,
    current_revision: Option<String>,
) -> Outcome {
    Outcome::Rejected {
        reason: reason.into(),
        expected_revision,
        current_revision,
        existing_path: None,
    }
}

fn item_error(item: &BatchItem, error: VaultError) -> Outcome {
    match error {
        VaultError::Edit(EditError::StaleRevision { actual }) => {
            let expected = match &item.operation {
                Operation::Edit {
                    expected_revision, ..
                }
                | Operation::AppendTask {
                    expected_revision, ..
                } => Some(expected_revision.clone()),
                Operation::Create { .. } => None,
            };
            rejected("conflict", expected, Some(actual.to_string()))
        }
        other => rejected(other.code(), None, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replays_pending_items_against_the_current_revision() -> Result<(), Box<dyn std::error::Error>>
    {
        let folder = tempfile::tempdir()?;
        let journal_folder = tempfile::tempdir()?;
        let state = BatchState::open(folder.path(), journal_folder.path())?;
        let vault = Vault::open(folder.path())?;
        let path = folder.path().join("Dnes.md");
        let original = Note::from_source("A\r\n".to_owned());
        let edited = Note::from_source("B\r\n".to_owned());
        for (case, on_disk, status, expected_source) in [
            (
                "before-write",
                original.source(),
                "applied",
                edited.source(),
            ),
            ("after-write", edited.source(), "applied", edited.source()),
            ("outside-write", "C\r\n", "rejected", "C\r\n"),
        ] {
            fs::write(&path, on_disk)?;
            let request = BatchRequest {
                batch_id: case.into(),
                items: vec![BatchItem {
                    item_id: "edit".into(),
                    path: "Dnes.md".into(),
                    operation: Operation::Edit {
                        expected_revision: original.revision().to_string(),
                        start_byte: 0,
                        end_byte: 1,
                        replacement: "B".into(),
                    },
                }],
            };
            let key = json_revision(&request.batch_id)?;
            state.save(
                &format!("{}-{key}.json", state.namespace),
                &Journal {
                    request_hash: json_revision(&request)?.to_string(),
                    items: Vec::new(),
                    pending: Some(Intent {
                        previous: Some(original.revision().to_string()),
                        planned: edited.revision().to_string(),
                    }),
                },
            )?;
            let recovered = BatchState::open(folder.path(), journal_folder.path())?;
            let result = serde_json::to_value(recovered.apply(&vault, request)?)?;
            assert_eq!(result["items"][0]["status"], status, "{case}");
            assert_eq!(fs::read_to_string(&path)?, expected_source, "{case}");
            if status == "rejected" {
                assert_eq!(result["items"][0]["reason"], "recovery_conflict");
            }
        }
        Ok(())
    }
}
