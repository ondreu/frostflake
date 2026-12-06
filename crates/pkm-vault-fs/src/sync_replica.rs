//! Whole-note operations for the sync client: list every note with its
//! revision, and replace, create, rename, or delete a note against the
//! revision the client saw. They go through the same scopes, save lock,
//! audit, and durable writes as every other write; the audit `kind` names
//! the operation and the reason is `sync`.

use std::{
    ffi::OsStr,
    io::{self, Write},
    path::{Component, Path},
};

use cap_std::fs::Dir;
use cap_tempfile::TempDir;
use pkm_core::{EditError, Note, Revision};

use crate::{
    SAVE_LOCK, Vault, VaultError, audit, batch, durable, load_note, rename::rename_no_replace,
};

const REASON: Option<&str> = Some("sync");

impl Vault {
    /// Every note the client may read, with its revision, sorted by path.
    /// Folders whose names start with a dot (such as `.obsidian`) and notes
    /// that are not valid UTF-8 are left out.
    pub fn sync_list(&self) -> Result<Vec<(String, Revision)>, VaultError> {
        let mut found = Vec::new();
        self.sync_walk(&self.root, "", &mut found)?;
        found.sort_by(|a, b| a.0.cmp(&b.0));
        Ok(found)
    }

    fn sync_walk(
        &self,
        directory: &Dir,
        prefix: &str,
        found: &mut Vec<(String, Revision)>,
    ) -> Result<(), VaultError> {
        for entry in directory.entries()? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            if name.starts_with('.') {
                continue;
            }
            let path = if prefix.is_empty() {
                name.to_owned()
            } else {
                format!("{prefix}/{name}")
            };
            let kind = entry.file_type()?;
            if kind.is_dir() {
                if self.access.may_enter(&path) {
                    self.sync_walk(&entry.open_dir()?, &path, found)?;
                }
            } else if kind.is_file()
                && Path::new(name)
                    .extension()
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
                && self.access.can_read(&path)
            {
                match load_note(directory, OsStr::new(name)) {
                    Ok((note, _)) => found.push((path, note.revision())),
                    Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::InvalidData => {}
                    Err(error) => return Err(error),
                }
            }
        }
        Ok(())
    }

    /// Replaces a note's whole text if its revision is still `expected`, or
    /// creates it when `expected` is `None` and nothing is at the path.
    pub fn sync_write(
        &self,
        path: &str,
        text: &str,
        expected: Option<Revision>,
    ) -> Result<(), VaultError> {
        let Some(expected) = expected else {
            return self.sync_create(path, text);
        };
        let current = self.read_note(path)?;
        if current.revision() != expected {
            return Err(EditError::StaleRevision {
                actual: current.revision(),
            }
            .into());
        }
        self.edit_note_with_reason(path, expected, 0..current.source().len(), text, REASON)
            .map(|_| ())
    }

    fn sync_create(&self, path: &str, text: &str) -> Result<(), VaultError> {
        self.check_write(Path::new(path))?;
        valid_sync_path(path)?;
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        let _journal = self
            .batch_store
            .as_ref()
            .map(batch::BatchStore::lock)
            .transpose()?;
        let note = Note::from_source(text.to_owned());
        self.audited(
            audit::PlannedWrite {
                kind: "create",
                batch: None,
                path,
                new_path: None,
                base: None,
                planned: note.revision(),
                start: 0,
                end: 0,
                inserted: text.len(),
                reason: REASON,
            },
            || {
                let (directory, name) = self.sync_location(path)?;
                let temp = TempDir::new_in(&directory)?;
                let mut file = temp.create("note")?;
                file.write_all(text.as_bytes())?;
                durable::sync_file(&file, "created_file")?;
                drop(file);
                // Linking fails if a file appeared at the path meanwhile.
                temp.hard_link("note", &directory, name)?;
                durable::sync_directory_after(&directory, "created_directory")?;
                Ok(())
            },
            |_| None,
        )
    }

    /// Moves a note whose revision is still `expected`, never replacing a
    /// file at the destination. Links in other notes are not changed: sync
    /// delivers those edits as versions of their own.
    pub fn sync_rename(&self, from: &str, to: &str, expected: Revision) -> Result<(), VaultError> {
        self.check_write(Path::new(from))?;
        self.check_write(Path::new(to))?;
        valid_sync_path(to)?;
        #[cfg(target_os = "linux")]
        if self.recovery.is_some() {
            return Err(VaultError::MoveUnavailable);
        }
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        self.audited(
            audit::PlannedWrite {
                kind: "move",
                batch: None,
                path: from,
                new_path: Some(to),
                base: Some(expected),
                planned: expected,
                start: 0,
                end: 0,
                inserted: 0,
                reason: REASON,
            },
            || {
                let (from_dir, from_name) = self.note_location(Path::new(from))?;
                let (to_dir, to_name) = self.sync_location(to)?;
                let (current, _) = load_note(&from_dir, from_name)?;
                if current.revision() != expected {
                    return Err(EditError::StaleRevision {
                        actual: current.revision(),
                    }
                    .into());
                }
                rename_no_replace(&from_dir, from_name, &to_dir, to_name)?;
                durable::sync_directory_after(&from_dir, "move_directories")?;
                durable::sync_directory_after(&to_dir, "move_directories")?;
                Ok(())
            },
            |_| None,
        )
    }

    /// Deletes a note whose revision is still `expected`.
    pub fn sync_delete(&self, path: &str, expected: Revision) -> Result<(), VaultError> {
        self.check_write(Path::new(path))?;
        #[cfg(target_os = "linux")]
        if self.recovery.is_some() {
            return Err(VaultError::MoveUnavailable);
        }
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        self.audited(
            audit::PlannedWrite {
                kind: "delete",
                batch: None,
                path,
                new_path: None,
                base: Some(expected),
                planned: expected,
                start: 0,
                end: 0,
                inserted: 0,
                reason: REASON,
            },
            || {
                let (directory, name) = self.note_location(Path::new(path))?;
                let (current, _) = load_note(&directory, name)?;
                if current.revision() != expected {
                    return Err(EditError::StaleRevision {
                        actual: current.revision(),
                    }
                    .into());
                }
                directory.remove_file(name)?;
                durable::sync_directory_after(&directory, "note_directory")?;
                Ok(())
            },
            |_| None,
        )
    }

    /// Like `note_location`, creating missing folders durably; the path was
    /// checked with `valid_sync_path`.
    fn sync_location<'path>(&self, path: &'path str) -> Result<(Dir, &'path OsStr), VaultError> {
        let path = Path::new(path);
        let mut components = path.components();
        let Some(Component::Normal(name)) = components.next_back() else {
            return Err(VaultError::InvalidNotePath);
        };
        if !Path::new(name)
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
        {
            return Err(VaultError::InvalidNotePath);
        }
        let mut directory = self.root.try_clone()?;
        for component in components {
            let Component::Normal(folder) = component else {
                return Err(VaultError::InvalidNotePath);
            };
            match directory.create_dir(folder) {
                Ok(()) => durable::sync_directory_after(&directory, "created_directory")?,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.into()),
            }
            directory = cap_fs_ext::DirExt::open_dir_nofollow(&directory, folder)?;
        }
        Ok((directory, name))
    }
}

/// A note path sync may create: a `.md` name in folders that are not hidden.
fn valid_sync_path(path: &str) -> Result<(), VaultError> {
    let path = Path::new(path);
    let valid = path
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
        && path.components().all(|component| {
            matches!(component, Component::Normal(part)
                if part.to_str().is_some_and(|part| !part.starts_with('.')))
        });
    if valid {
        Ok(())
    } else {
        Err(VaultError::InvalidNotePath)
    }
}
