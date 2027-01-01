//! Pinned notes in the vault: read, pin, unpin, and reorder the sidebar pin
//! list stored in `.frostflake/pinned.json`, through the pure planner in
//! `pkm_core::pinned`.
//!
//! Reads are scoped like every other listing: a pinned path outside this
//! client's read scope is reported `missing` (its existence is not leaked),
//! and a path whose file is gone is reported `missing` too. Writes are
//! audited like a note edit and run under the save lock, so a stale pin list
//! is refused as a conflict and a malformed file is never rewritten. A pin
//! names an existing note: pinning a path with no file behind it is refused
//! (`not_found`); the file may still be deleted later, which the next read
//! reports as missing without dropping the entry. Moving or renaming a note
//! rewrites its entry in the same batch (see `batch.rs`), and deleting one
//! removes it, so the list never points at a moved note's old path.

use std::io;

use cap_fs_ext::DirExt;
use pkm_core::Revision;
use pkm_core::pinned::{PINNED_PATH, PinError, PinOp, Pinned};

use crate::{Vault, VaultError, audit::PlannedWrite};

/// One pinned entry as a host reports it: the path and whether the note is
/// still there (inside the caller's read scope and an existing file).
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct PinnedEntry {
    pub path: String,
    pub missing: bool,
}

/// What a pin write reports: the list after the write, each entry with its
/// missing flag, and the pin file's new revision.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct PinnedReceipt {
    pub pinned: Vec<PinnedEntry>,
    pub revision: String,
}

fn pin_error(error: PinError) -> VaultError {
    VaultError::Pinned {
        code: error.code(),
        message: error.to_string(),
    }
}

impl Vault {
    fn pinned_source(&self) -> Result<Option<String>, VaultError> {
        self.read_config(PINNED_PATH)
    }

    fn pinned_entries(&self, pinned: &Pinned) -> Result<Vec<PinnedEntry>, VaultError> {
        let mut entries = Vec::with_capacity(pinned.paths().len());
        for path in pinned.paths() {
            let missing = !self.access.can_read(path) || !self.note_exists(path);
            entries.push(PinnedEntry {
                path: path.clone(),
                missing,
            });
        }
        Ok(entries)
    }

    /// Whether a vault-relative file exists (without following symlinks).
    fn note_exists(&self, path: &str) -> bool {
        let parts: Vec<&str> = path.split('/').collect();
        let Some((name, folders)) = parts.split_last() else {
            return false;
        };
        let mut directory = self.root.try_clone().ok();
        for folder in folders {
            directory = directory.and_then(|dir| dir.open_dir_nofollow(folder).ok());
            if directory.is_none() {
                return false;
            }
        }
        directory.is_some_and(|dir| {
            dir.symlink_metadata(name)
                .is_ok_and(|metadata| metadata.is_file())
        })
    }

    /// The pin list, in order, each entry marked missing when its note is
    /// gone or outside this client's read scope. A missing file is an empty
    /// list; a malformed file is an error and is never rewritten.
    pub fn list_pinned(&self) -> Result<PinnedReceipt, VaultError> {
        let source = self.pinned_source()?;
        let pinned = Pinned::parse(source.as_deref()).map_err(pin_error)?;
        let revision = source
            .as_deref()
            .map(|text| Revision::of(text.as_bytes()).to_string())
            .unwrap_or_else(|| Revision::of(&[]).to_string());
        Ok(PinnedReceipt {
            pinned: self.pinned_entries(&pinned)?,
            revision,
        })
    }

    /// Pins `path` (at `position`, appended by default), requiring the note
    /// to exist and be readable; writes revision-checked through the staged
    /// config write. Returns the list afterwards.
    pub fn pin_note(
        &self,
        path: &str,
        position: Option<usize>,
        expected_revision: Option<&str>,
        reason: Option<&str>,
    ) -> Result<PinnedReceipt, VaultError> {
        if !pkm_core::pinned::is_pinnable_path(path) {
            return Err(pin_error(PinError::InvalidPinnedPath(path.to_owned())));
        }
        if !self.access.can_read(path) {
            return Err(VaultError::OutOfScope);
        }
        if !self.note_exists(path) {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                format!("{path} is not in this vault"),
            )
            .into());
        }
        self.write_pinned(PinOp::Pin(path, position), expected_revision, reason)
    }

    /// Unpins `path`; a path that is not pinned is refused.
    pub fn unpin_note(
        &self,
        path: &str,
        expected_revision: Option<&str>,
        reason: Option<&str>,
    ) -> Result<PinnedReceipt, VaultError> {
        self.write_pinned(PinOp::Unpin(path), expected_revision, reason)
    }

    /// Moves `path` to `to_index` in the pin list.
    pub fn move_pinned(
        &self,
        path: &str,
        to_index: usize,
        expected_revision: Option<&str>,
        reason: Option<&str>,
    ) -> Result<PinnedReceipt, VaultError> {
        self.write_pinned(PinOp::Move(path, to_index), expected_revision, reason)
    }

    /// The shared pin write: plan with the pure planner, then write the file
    /// revision-checked under the save lock, audited as one `pin` write.
    /// `expected_revision` names the pin file's revision the caller read;
    /// `None` means the file must not exist yet.
    fn write_pinned(
        &self,
        operation: PinOp<'_>,
        expected_revision: Option<&str>,
        reason: Option<&str>,
    ) -> Result<PinnedReceipt, VaultError> {
        crate::audit::valid_reason(reason)?;
        // The pin file is the vault's own config: folder scopes never apply
        // to it (as for read_config/write_config). The note path itself was
        // scope-checked by the caller where it matters (pin_note).
        let _guard = crate::SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        let _journal = self
            .batch_store
            .as_ref()
            .map(crate::batch::BatchStore::lock)
            .transpose()?;
        let source = self.pinned_source()?;
        // A malformed pin file is refused with its own code before the
        // revision is compared: the file is never rewritten here.
        let _ = Pinned::parse(source.as_deref()).map_err(pin_error)?;
        let current = source.as_deref().map(|text| Revision::of(text.as_bytes()));
        // A missing pin file reads as the revision of empty text, as a
        // missing types.json does in save_object_types: the caller's
        // expected revision from list_pinned then matches a vault with no
        // pin file too, and the write creates it.
        let expected = match expected_revision {
            Some(text) => {
                let parsed = text.parse::<Revision>().ok();
                let current_or_empty = current.unwrap_or_else(|| Revision::of(&[]));
                if parsed != Some(current_or_empty) {
                    return Err(pkm_core::EditError::StaleRevision {
                        actual: current_or_empty,
                    }
                    .into());
                }
                current
            }
            None => {
                if let Some(actual) = current {
                    return Err(pkm_core::EditError::StaleRevision { actual }.into());
                }
                None
            }
        };
        let Some(text) = pkm_core::pinned::plan(source.as_deref(), operation).map_err(pin_error)?
        else {
            // Nothing changes (a move to the current index): report the list
            // as it is, without writing.
            let pinned = Pinned::parse(source.as_deref()).map_err(pin_error)?;
            return Ok(PinnedReceipt {
                pinned: self.pinned_entries(&pinned)?,
                revision: expected.unwrap_or_else(|| Revision::of(&[])).to_string(),
            });
        };
        let planned = Revision::of(text.as_bytes());
        self.audited(
            PlannedWrite {
                kind: "pin",
                batch: None,
                path: PINNED_PATH,
                new_path: None,
                base: expected,
                planned,
                start: 0,
                end: 0,
                inserted: text.len(),
                reason,
            },
            || self.write_config_locked(PINNED_PATH, expected, &text),
            |_| None,
        )?;
        let pinned = Pinned::parse(Some(&text)).map_err(pin_error)?;
        Ok(PinnedReceipt {
            pinned: self.pinned_entries(&pinned)?,
            revision: planned.to_string(),
        })
    }

    /// Takes notes that are gone off the pin list, for a caller holding the
    /// save lock. The notes are in the Trash already, so a list that cannot be
    /// written keeps them as missing, which the pin list shows.
    pub(crate) fn unpin_gone(&self, paths: &[&str]) {
        for _ in 0..3 {
            let Ok(source) = self.pinned_source() else {
                return;
            };
            let Ok(mut pinned) = Pinned::parse(source.as_deref()) else {
                return;
            };
            let changed = paths.iter().filter(|path| pinned.remove(path)).count() > 0;
            let base = source.as_deref().map(|text| Revision::of(text.as_bytes()));
            if !changed
                || self
                    .write_config_locked(PINNED_PATH, base, &pinned.to_json())
                    .is_ok()
            {
                return;
            }
        }
    }

    /// The pins of notes in a folder that moved follow it, each in its place,
    /// for a caller holding the save lock. The folder is there already, so a
    /// list that cannot be written keeps them as missing.
    pub(crate) fn repin_folder(&self, from: &str, to: &str) {
        for _ in 0..3 {
            let Ok(source) = self.pinned_source() else {
                return;
            };
            let Ok(mut pinned) = Pinned::parse(source.as_deref()) else {
                return;
            };
            let base = source.as_deref().map(|text| Revision::of(text.as_bytes()));
            if !pinned.rename_folder(from, to)
                || self
                    .write_config_locked(PINNED_PATH, base, &pinned.to_json())
                    .is_ok()
            {
                return;
            }
        }
    }

    /// The pinned plan for a batch move or delete: the pin file's text after
    /// `from` becomes `to` (move) or is removed (delete), whenever the list
    /// mentions `from`. `None` when it does not, so callers write nothing.
    /// The stored revision rides along (`base`), so a stale pin file is
    /// refused as a conflict at apply time, never silently rewritten.
    pub(crate) fn pinned_after(
        &self,
        from: &str,
        to: Option<&str>,
    ) -> Result<Option<(Option<Revision>, String)>, VaultError> {
        let source = self.pinned_source()?;
        let mut pinned = Pinned::parse(source.as_deref()).map_err(pin_error)?;
        let changed = match to {
            Some(to) => pinned.rename(from, to),
            None => pinned.remove(from),
        };
        if !changed {
            return Ok(None);
        }
        let base = source.as_deref().map(|text| Revision::of(text.as_bytes()));
        Ok(Some((base, pinned.to_json())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pin_then_unpin_round_trip_on_a_synthetic_vault() -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        std::fs::write(root.path().join("a.md"), "# A\n")?;
        std::fs::write(root.path().join("b.md"), "# B\n")?;
        let vault = Vault::open(root.path())?;

        let empty = vault.list_pinned()?;
        assert_eq!(empty.pinned, vec![]);
        assert_eq!(empty.revision, Revision::of(&[]).to_string());

        let pinned = vault.pin_note("a.md", None, None, None)?;
        assert_eq!(pinned.pinned.len(), 1);
        assert_eq!(pinned.pinned[0].path, "a.md");
        assert!(!pinned.pinned[0].missing);
        let text = std::fs::read_to_string(root.path().join(PINNED_PATH))?;
        assert_eq!(text, "{\n  \"pinned\": [\n    \"a.md\"\n  ]\n}\n");

        let again = vault.pin_note("b.md", Some(0), Some(&pinned.revision), None)?;
        assert_eq!(
            again
                .pinned
                .iter()
                .map(|e| e.path.as_str())
                .collect::<Vec<_>>(),
            ["b.md", "a.md"]
        );

        let gone = vault.unpin_note("b.md", Some(&again.revision), None)?;
        assert_eq!(gone.pinned.len(), 1);
        assert_eq!(gone.pinned[0].path, "a.md");
        assert_eq!(
            std::fs::read_to_string(root.path().join(PINNED_PATH))?,
            "{\n  \"pinned\": [\n    \"a.md\"\n  ]\n}\n"
        );

        // A stale pin revision is a conflict and writes nothing.
        let stale = vault.unpin_note("a.md", Some(&again.revision), None);
        assert_eq!(stale.err().map(|e| e.code()), Some("conflict"));
        assert!(root.path().join(PINNED_PATH).exists());
        Ok(())
    }

    #[test]
    fn a_missing_note_is_reported_not_dropped() -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        std::fs::write(root.path().join("a.md"), "# A\n")?;
        let vault = Vault::open(root.path())?;
        let pinned = vault.pin_note("a.md", None, None, None)?;
        std::fs::remove_file(root.path().join("a.md"))?;
        let listed = vault.list_pinned()?;
        assert_eq!(listed.pinned.len(), 1);
        assert_eq!(listed.pinned[0].path, "a.md");
        assert!(listed.pinned[0].missing, "a gone note reports missing");
        assert_eq!(listed.revision, pinned.revision, "listing never rewrites");
        // Pinning a note that is not there is refused.
        let refused = vault.pin_note("a.md", None, Some(&pinned.revision), None);
        assert_eq!(refused.err().map(|e| e.code()), Some("note_not_found"));
        Ok(())
    }

    #[test]
    fn a_malformed_pin_file_is_never_rewritten() -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        std::fs::create_dir(root.path().join(".frostflake"))?;
        std::fs::write(root.path().join("a.md"), "# A\n")?;
        std::fs::write(root.path().join(PINNED_PATH), "{oops\n")?;
        let vault = Vault::open(root.path())?;
        assert_eq!(
            vault.list_pinned().err().map(|e| e.code()),
            Some("invalid_pinned")
        );
        let refused = vault.pin_note("a.md", None, None, None);
        assert_eq!(refused.err().map(|e| e.code()), Some("invalid_pinned"));
        assert_eq!(
            std::fs::read_to_string(root.path().join(PINNED_PATH))?,
            "{oops\n",
            "the broken file stays byte-identical"
        );
        Ok(())
    }
}
