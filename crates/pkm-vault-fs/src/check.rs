//! A read-only check of the state a write leaves behind, for use after an
//! interruption: unfinished batch items, recovery records that need review,
//! files left by a step that stopped midway, and audit intents without a
//! result. It never changes the vault or the state.

use std::{collections::BTreeMap, ffi::OsStr, fs, io, path::Path};

use serde::Serialize;

use crate::{Vault, VaultError, audit::AuditPhase, audit::AuditRecord};

/// An unfinished item in a batch journal. Applying the same request again
/// finishes it.
#[derive(Debug, Serialize)]
pub struct PendingBatchItem {
    /// The journal file, named after the vault and the batch id.
    pub journal: String,
    pub index: usize,
    /// The note revision the item planned to produce.
    pub after_revision: String,
    pub recovery_id: Option<String>,
    /// For a move: notes whose link updates were planned.
    pub link_notes: Vec<String>,
}

/// An audit intent without a result: the write may or may not have
/// happened; check the path.
#[derive(Debug, Serialize)]
pub struct UnpairedIntent {
    pub pair_id: String,
    pub time_ms: u64,
    pub client: String,
    pub kind: String,
    pub path: String,
    pub new_path: Option<String>,
    pub batch_id: Option<String>,
    pub item_id: Option<String>,
}

#[derive(Debug, Default, Serialize)]
pub struct StateCheck {
    /// Nothing below needs attention.
    pub clean: bool,
    pub pending_batch_items: Vec<PendingBatchItem>,
    /// Journals whose later items have not started; the same request
    /// starts them.
    pub unstarted_batch_journals: Vec<String>,
    /// Recovery records that are `prepared` or `needs_review` and not
    /// acknowledged (an acknowledged `prepared` record was abandoned).
    pub recovery_needing_review: Vec<String>,
    /// Records moved aside by a removal that stopped; the next prune
    /// restores them.
    pub quarantined_recovery: Vec<String>,
    /// Record directories never published; they hold no applied change.
    pub unpublished_recovery: Vec<String>,
    /// Journals, records, or audit lines that could not be read.
    pub damaged: Vec<String>,
    pub unpaired_audit_intents: Vec<UnpairedIntent>,
    /// Staged replacement files left in the vault (named staging only).
    pub staging_files: Vec<String>,
}

impl Vault {
    /// Checks the batch journal, recovery records, the audit log at
    /// `audit_log` when given, and the vault for staging leftovers. Reads
    /// the whole vault, whatever the scopes, so run it as an administrator.
    pub fn check_state(&self, audit_log: Option<&Path>) -> Result<StateCheck, VaultError> {
        let mut check = StateCheck::default();
        if let Some(store) = &self.batch_store {
            let _guard = store.lock_for_reading()?;
            store.check(&mut check)?;
        }
        #[cfg(any(target_os = "linux", windows))]
        if let Some(store) = &self.recovery {
            let _guard = self
                .batch_store
                .as_ref()
                .map(|store| store.lock_for_reading())
                .transpose()?;
            store.check(self, &mut check)?;
        }
        if let Some(log) = audit_log {
            check_audit(log, &mut check)?;
        }
        staging_files(&self.root, "", &mut check.staging_files)?;
        check.clean = check.pending_batch_items.is_empty()
            && check.unstarted_batch_journals.is_empty()
            && check.recovery_needing_review.is_empty()
            && check.quarantined_recovery.is_empty()
            && check.unpublished_recovery.is_empty()
            && check.damaged.is_empty()
            && check.unpaired_audit_intents.is_empty()
            && check.staging_files.is_empty();
        Ok(check)
    }
}

fn check_audit(log: &Path, check: &mut StateCheck) -> io::Result<()> {
    let text = match fs::read_to_string(log) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    let mut intents: BTreeMap<String, AuditRecord> = BTreeMap::new();
    for (number, line) in text.lines().enumerate() {
        match serde_json::from_str::<AuditRecord>(line) {
            Ok(record) if record.phase == AuditPhase::Intent => {
                intents.insert(record.pair_id.clone(), record);
            }
            Ok(record) => {
                intents.remove(&record.pair_id);
            }
            Err(_) => check
                .damaged
                .push(format!("{}:{}", log.display(), number + 1)),
        }
    }
    check
        .unpaired_audit_intents
        .extend(intents.into_values().map(|record| UnpairedIntent {
            pair_id: record.pair_id,
            time_ms: record.time_ms,
            client: record.client,
            kind: record.kind,
            path: record.path,
            new_path: record.new_path,
            batch_id: record.batch_id,
            item_id: record.item_id,
        }));
    Ok(())
}

fn staging_files(
    directory: &cap_std::fs::Dir,
    prefix: &str,
    found: &mut Vec<String>,
) -> io::Result<()> {
    for entry in directory.entries()? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let path = if prefix.is_empty() {
            name.to_owned()
        } else {
            format!("{prefix}/{name}")
        };
        let kind = entry.file_type()?;
        if kind.is_dir() {
            staging_files(&entry.open_dir()?, &path, found)?;
        } else if name.starts_with(crate::staging::NAMED_PREFIX) {
            found.push(path);
        }
    }
    found.sort();
    Ok(())
}

pub(crate) fn is_name(name: &OsStr, prefix: &str, suffix: &str) -> bool {
    name.to_str()
        .is_some_and(|name| name.starts_with(prefix) && name.ends_with(suffix))
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use std::os::unix::fs::DirBuilderExt;

    use super::*;

    #[test]
    fn reports_leftovers_without_changing_anything() {
        let root = tempfile::tempdir().unwrap();
        let vault_path = root.path().join("vault");
        let state = root.path().join("state");
        fs::create_dir_all(vault_path.join("Notes")).unwrap();
        fs::DirBuilder::new().mode(0o700).create(&state).unwrap();
        fs::write(vault_path.join("Notes/a.md"), "# A\n").unwrap();
        let vault = Vault::open_with_recovery(&vault_path, &state).unwrap();
        let log = root.path().join("audit.jsonl");
        let clean = vault.check_state(Some(&log)).unwrap();
        assert!(clean.clean, "{clean:?}");

        let note = vault.read_note("Notes/a.md").unwrap();
        let mut audited = vault.view().unwrap();
        audited.set_audit(
            std::sync::Arc::new(crate::FileAuditLog::open(&log, &vault_path).unwrap()),
            "checker",
            "vault",
        );
        audited
            .edit_note_with_reason("Notes/a.md", note.revision(), 0..0, "x", None)
            .unwrap();
        assert!(vault.check_state(Some(&log)).unwrap().clean);

        fs::DirBuilder::new()
            .mode(0o700)
            .create(state.join(format!("prune-{}", uuid::Uuid::new_v4().simple())))
            .unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(state.join(".preparing-0"))
            .unwrap();
        fs::write(vault_path.join("Notes/.pkm-staging-1.tmp"), "partial").unwrap();
        let mut text = fs::read_to_string(&log).unwrap();
        text.push_str("{\"torn\": ");
        fs::write(&log, &text).unwrap();
        let files = |path: &Path| {
            let mut found: Vec<_> = walk(path);
            found.sort();
            found
        };
        let before = (files(&vault_path), files(&state), fs::read(&log).unwrap());

        let report = vault.check_state(Some(&log)).unwrap();
        assert!(!report.clean);
        assert_eq!(report.quarantined_recovery.len(), 1);
        assert_eq!(report.unpublished_recovery, [".preparing-0"]);
        assert_eq!(report.staging_files, ["Notes/.pkm-staging-1.tmp"]);
        assert_eq!(report.damaged, [format!("{}:3", log.display())]);
        assert!(report.unpaired_audit_intents.is_empty());
        assert!(report.recovery_needing_review.is_empty());
        assert_eq!(
            (files(&vault_path), files(&state), fs::read(&log).unwrap()),
            before
        );
    }

    #[test]
    fn damaged_state_is_reported_and_refused() {
        let root = tempfile::tempdir().unwrap();
        let vault_path = root.path().join("vault");
        let state = root.path().join("state");
        fs::create_dir_all(&vault_path).unwrap();
        fs::DirBuilder::new().mode(0o700).create(&state).unwrap();
        fs::write(vault_path.join("a.md"), "# A\n").unwrap();
        let vault = Vault::open_with_recovery(&vault_path, &state).unwrap();
        let note = vault.read_note("a.md").unwrap();
        let id = vault
            .edit_note_with_receipt("a.md", note.revision(), 0..0, "x")
            .unwrap()
            .recovery_id
            .unwrap();
        let request = || -> crate::BatchRequest {
            serde_json::from_value(serde_json::json!({
                "batch_id": "b", "items": [{"item_id": "c", "path": "b.md",
                "operation": {"kind": "create", "source": "# B\n"}}]
            }))
            .unwrap()
        };
        vault.apply_batch(request()).unwrap();
        assert!(vault.check_state(None).unwrap().clean);

        // A hand edit of the proposal breaks the intent's checksum.
        let intent = state.join(&id).join("intent.json");
        let text = fs::read_to_string(&intent).unwrap();
        assert!(text.starts_with("{\"format\":2,\"sha256\":"), "{text}");
        fs::write(&intent, text.replace("x# A", "y# A")).unwrap();
        let journal = fs::read_dir(&state)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .find(|path| path.extension().is_some_and(|ext| ext == "json"))
            .unwrap();
        let text = fs::read_to_string(&journal).unwrap();
        fs::write(&journal, text.replace("applied", "rejected")).unwrap();

        let report = vault.check_state(None).unwrap();
        assert!(!report.clean);
        let name = journal.file_name().unwrap().to_str().unwrap().to_owned();
        assert_eq!(report.damaged, [name, id.clone()]);
        // Damaged state is refused, never trusted or replaced.
        assert_eq!(
            vault.recovery_report(&id).unwrap_err().code(),
            "damaged_state"
        );
        assert!(matches!(
            vault.apply_batch(request()).map_err(|error| error.code()),
            Err("damaged_state")
        ));
        assert!(!vault_path.join("y# A").exists());
        assert_eq!(
            fs::read_to_string(vault_path.join("a.md")).unwrap(),
            "x# A\n"
        );
    }

    fn walk(path: &Path) -> Vec<(std::path::PathBuf, Vec<u8>)> {
        let mut found = Vec::new();
        for entry in fs::read_dir(path).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                found.push((path.clone(), Vec::new()));
                found.extend(walk(&path));
            } else {
                found.push((path.clone(), fs::read(&path).unwrap()));
            }
        }
        found
    }
}
