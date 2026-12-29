//! The vault trash: deleting a note moves it to `.trash/<its relative
//! path>` (Obsidian's "move to Obsidian trash" place) instead of
//! removing it, so a local-only vault keeps the file restorable.
//! A sidecar under `.trash-meta/` records the original path and the
//! deletion time and syncs like any other file, so restore works the
//! same on every device. Files Obsidian itself trashed have no
//! sidecar: their original path is derived from the trash path and
//! their deletion time is the file's own modification time.
//!
//! Deletes stay revision-checked and byte-preserving: the move is a
//! rename, never a read-and-rewrite, and repeats are numbered instead
//! of overwritten. An external vault's `trashOption: "system"` is
//! still `.trash` here: the OS trash is invisible to sync, and this
//! module never uses it.

use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
};

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::{Dir, OpenOptions};
use pkm_core::{
    Revision,
    companion::companion_path,
    paths::path_key,
    trash::{
        TrashEntry, TrashMeta, free_restore_target, free_trash_path, is_trash_path,
        original_path_for, stays_inside, trash_meta_path,
    },
};
use serde::{Deserialize, Serialize};

use crate::{Vault, VaultError, durable};

/// What a restore did: the path the file returned to and whether the
/// original path was taken, so the file landed at a numbered name.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct RestoreReceipt {
    pub path: String,
    pub original_path: String,
    pub taken: bool,
}

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

impl Vault {
    /// Every movable file under `.trash/`, newest deletion first.
    /// Entries outside the client's read scope are hidden, like every
    /// other walk: a scoped client lists only its own scope's trash.
    pub fn list_trash(&self) -> Result<Vec<TrashEntry>, VaultError> {
        let trash_dir = self.root_path.join(pkm_core::trash::TRASH_FOLDER);
        if !trash_dir.is_dir() {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        collect_trash(&trash_dir, &trash_dir, &mut out)?;
        let mut entries: Vec<TrashEntry> = Vec::new();
        for entry in out {
            let Some(original) = self.trash_original(&entry.trash_path) else {
                continue;
            };
            if !self.access.can_read(&original) {
                continue;
            }
            let deleted_at_ms = self.trash_deleted_at(&entry.trash_path, entry.deleted_at_ms);
            entries.push(TrashEntry {
                name: entry.name,
                original_folder: original
                    .rsplit_once('/')
                    .map(|(folder, _)| folder.to_owned())
                    .unwrap_or_default(),
                trash_path: entry.trash_path,
                original_path: original,
                deleted_at_ms,
            });
        }
        entries.sort_by(|a, b| {
            b.deleted_at_ms
                .cmp(&a.deleted_at_ms)
                .then_with(|| a.trash_path.cmp(&b.trash_path))
        });
        Ok(entries)
    }

    /// Moves the trashed file at `trash_path` back to its original
    /// path (from its sidecar, else derived). When that path is taken,
    /// the file lands at the next free numbered name and the receipt
    /// says so (`taken: true`). The sidecar is removed with the move;
    /// the bytes never change.
    pub fn restore_from_trash(&self, trash_path: &str) -> Result<RestoreReceipt, VaultError> {
        if !is_trash_path(trash_path) {
            return Err(VaultError::InvalidTrashPath);
        }
        let original = self
            .trash_original(trash_path)
            .ok_or(VaultError::InvalidTrashPath)?;
        self.check_write(Path::new(&original))?;
        let _guard = crate::SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        let (from_dir, from_name) = self.open_parent(trash_path, false)?;
        let bytes = read_in(&from_dir, &from_name)?;
        let mut names = Taken::default();
        let target = free_restore_target(&original, |candidate| names.contains(self, candidate));
        let taken = target != original;
        let (to_dir, to_name) = self.open_parent(&target, true)?;
        self.bring_companion(trash_path, &target)?;
        let moved = self.audited(
            crate::audit::PlannedWrite {
                kind: "restore",
                batch: None,
                path: trash_path,
                new_path: Some(&target),
                base: None,
                planned: Revision::of(&bytes),
                start: 0,
                end: 0,
                inserted: 0,
                reason: Some("restore from trash"),
            },
            || {
                crate::rename::rename_no_replace(
                    &from_dir,
                    from_name.as_ref(),
                    &to_dir,
                    to_name.as_ref(),
                )?;
                durable::sync_directory_after(&from_dir, "move_directories")?;
                durable::sync_directory_after(&to_dir, "move_directories")?;
                Ok(())
            },
            |_| None,
        );
        if let Err(error) = moved {
            if !error.is_sync_failed() {
                self.leave_companion(trash_path, &target);
            }
            return Err(error);
        }
        self.settle_companion(trash_path, &target);
        self.remove_trash_meta(trash_path);
        Ok(RestoreReceipt {
            path: target,
            original_path: original,
            taken,
        })
    }

    /// Deletes a trashed file forever: the file and its sidecar go.
    /// This is the only permanent delete the vault layer offers, and
    /// callers gate it behind their own confirmation.
    pub fn delete_forever(&self, trash_path: &str) -> Result<(), VaultError> {
        if !is_trash_path(trash_path) {
            return Err(VaultError::InvalidTrashPath);
        }
        let original = self
            .trash_original(trash_path)
            .ok_or(VaultError::InvalidTrashPath)?;
        self.check_write(Path::new(&original))?;
        let _guard = crate::SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        let (directory, name) = self.open_parent(trash_path, false)?;
        let bytes = read_in(&directory, &name)?;
        self.audited(
            crate::audit::PlannedWrite {
                kind: "delete_forever",
                batch: None,
                path: trash_path,
                new_path: None,
                base: Some(Revision::of(&bytes)),
                planned: Revision::of(&bytes),
                start: 0,
                end: 0,
                inserted: 0,
                reason: Some("delete forever from trash"),
            },
            || {
                directory.remove_file(&name)?;
                durable::sync_directory_after(&directory, "delete_directory")?;
                Ok(())
            },
            |_| None,
        )?;
        crate::crash_point("deleted_forever");
        self.delete_companion(trash_path)?;
        self.remove_trash_meta(trash_path);
        Ok(())
    }

    /// The folder a vault path is in, and its name there. No folder on the
    /// way may be a link: a permanent delete or a restore through one would
    /// reach a file outside the trash or the vault.
    pub(crate) fn open_parent(
        &self,
        path: &str,
        create: bool,
    ) -> Result<(Dir, String), VaultError> {
        if !stays_inside(path) {
            return Err(VaultError::InvalidTrashPath);
        }
        let mut parts = path.split('/');
        let name = parts.next_back().ok_or(VaultError::InvalidTrashPath)?;
        let mut directory = self.root.try_clone()?;
        for folder in parts {
            directory = match directory.open_dir_nofollow(folder) {
                Err(error) if create && error.kind() == io::ErrorKind::NotFound => {
                    match directory.create_dir(folder) {
                        // Another thread or program made it first.
                        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                        made => made?,
                    }
                    directory.open_dir_nofollow(folder)?
                }
                opened => opened?,
            };
        }
        Ok((directory, name.to_owned()))
    }

    pub(crate) fn remove_trash_meta(&self, trash_path: &str) {
        if let Some(meta_path) = trash_meta_path(trash_path)
            && let Ok((directory, name)) = self.open_parent(&meta_path, false)
        {
            let _ = directory.remove_file(name);
        }
    }

    /// The revision a trashed file must still be at for the caller to
    /// act on it (restore and delete-forever re-check under locks).
    pub fn trash_revision(&self, trash_path: &str) -> Result<Revision, VaultError> {
        if !is_trash_path(trash_path) {
            return Err(VaultError::InvalidTrashPath);
        }
        let (directory, name) = self.open_parent(trash_path, false)?;
        let bytes = read_in(&directory, &name)?;
        Ok(Revision::of(&bytes))
    }

    /// The title of a trashed capture that still has the name it was saved
    /// under: a list of numbers says nothing about what may come back.
    pub fn trash_title(&self, trash_path: &str) -> Option<String> {
        let original = self.trash_original(trash_path)?;
        if !pkm_inbox::has_capture_name(&original) || !self.access.can_read(&original) {
            return None;
        }
        let (directory, name) = self.open_parent(trash_path, false).ok()?;
        let source = String::from_utf8(read_in(&directory, &name).ok()?).ok()?;
        let title = pkm_rules::NoteFacts::new(&original, &source).text("title");
        (!title.trim().is_empty()).then(|| title.trim().to_owned())
    }

    pub(crate) fn trash_original(&self, trash_path: &str) -> Option<String> {
        if let Some(meta_path) = trash_meta_path(trash_path)
            && let Ok(Some(bytes)) = self.read_vault_file(&meta_path, 64 * 1024)
            && let Ok(meta) = serde_json::from_slice::<TrashMeta>(&bytes)
            && stays_inside(&meta.original_path)
            && !meta
                .original_path
                .split('/')
                .any(|part| part.starts_with('.'))
        {
            return Some(meta.original_path);
        }
        original_path_for(trash_path)
    }

    pub(crate) fn trash_deleted_at(&self, trash_path: &str, fallback_mtime_ms: i64) -> i64 {
        if let Some(meta_path) = trash_meta_path(trash_path)
            && let Ok(Some(bytes)) = self.read_vault_file(&meta_path, 64 * 1024)
            && let Ok(meta) = serde_json::from_slice::<TrashMeta>(&bytes)
        {
            return meta.deleted_at_ms;
        }
        fallback_mtime_ms
    }

    /// A free trash path for `path` (the pure planner over what is on
    /// disk plus `held`, paths this batch already reserved).
    pub(crate) fn free_trash_path(&self, path: &str, held: &[String]) -> String {
        let mut taken = Taken::default();
        for path in held {
            taken.hold(self, path);
        }
        // Properties left in the Trash are not those of what comes there.
        free_trash_path(path, |candidate| {
            taken.contains(self, candidate)
                || companion_path(candidate).is_some_and(|path| taken.contains(self, &path))
        })
    }

    /// Every file path in the vault: a plain recursive listing without
    /// the note-scope walk, because `.trash` is hidden from it.
    /// Symlinks are not followed.
    pub(crate) fn vault_paths_snapshot(&self) -> Vec<String> {
        fn walk(dir: &Path, prefix: &str, out: &mut Vec<String>) {
            let Ok(entries) = fs::read_dir(dir) else {
                return;
            };
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                let path = if prefix.is_empty() {
                    name
                } else {
                    format!("{prefix}/{name}")
                };
                let Ok(kind) = entry.file_type() else {
                    continue;
                };
                if kind.is_dir() {
                    // A directory is just as taken as a file: restore and
                    // trash-path planning must number around it instead of
                    // trying to rename a file onto it and failing.
                    out.push(path.clone());
                    walk(&entry.path(), &path, out);
                } else if kind.is_file() {
                    out.push(path);
                }
            }
        }
        let mut out = Vec::new();
        walk(&self.root_path, "", &mut out);
        out
    }

    /// Writes the sidecar for a file just moved into the trash. A
    /// sidecar that cannot be written leaves the file restorable by
    /// derivation, so this never fails the delete.
    pub(crate) fn write_trash_meta(&self, trash_path: &str, original_path: &str) {
        let Some(meta_path) = trash_meta_path(trash_path) else {
            return;
        };
        let Ok(text) = trash_meta_text(original_path) else {
            return;
        };
        let target = self.root_path.join(&meta_path);
        if let Some(parent) = target.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::write(&target, text);
    }
}

/// The sidecar of a file moved into the trash now.
pub(crate) fn trash_meta_text(original_path: &str) -> io::Result<String> {
    Ok(serde_json::to_string(&TrashMeta {
        original_path: original_path.to_owned(),
        deleted_at_ms: now_ms(),
    })?)
}

/// The names that are not free, folder by folder, as they are asked for.
/// Names equal but for case or the composition of letters are one name, on
/// every filesystem, since the vault may be synced to one where they are.
#[derive(Default)]
pub(crate) struct Taken(HashMap<String, HashSet<String>>);

impl Taken {
    fn names(&mut self, vault: &Vault, path: &str) -> (&mut HashSet<String>, String) {
        let key = path_key(path);
        let (folder, name) = key.rsplit_once('/').unwrap_or(("", &key));
        let name = name.to_owned();
        let names = self
            .0
            .entry(folder.to_owned())
            .or_insert_with(|| names_in(&vault.root_path, folder));
        (names, name)
    }

    pub(crate) fn contains(&mut self, vault: &Vault, path: &str) -> bool {
        let (names, name) = self.names(vault, path);
        names.contains(&name)
    }

    /// Takes a path for a file that is about to be there.
    pub(crate) fn hold(&mut self, vault: &Vault, path: &str) {
        let (names, name) = self.names(vault, path);
        names.insert(name);
    }
}

/// The keys of all that is in the folder with this key, or in each of them
/// when several differ only in case. A folder is as taken as a file: restore
/// and trash-path planning number around it instead of failing on it.
/// Symlinks are not followed.
fn names_in(root: &Path, folder: &str) -> HashSet<String> {
    let entries = |folder: &PathBuf| {
        fs::read_dir(folder)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|entry| {
                entry
                    .file_type()
                    .is_ok_and(|kind| kind.is_dir() || kind.is_file())
            })
            .map(|entry| {
                let key = path_key(&entry.file_name().to_string_lossy());
                (key, entry)
            })
            .collect::<Vec<_>>()
    };
    let mut folders = vec![root.to_path_buf()];
    for part in folder.split('/').filter(|part| !part.is_empty()) {
        folders = folders
            .iter()
            .flat_map(entries)
            .filter(|(key, entry)| key == part && entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .map(|(_, entry)| entry.path())
            .collect();
    }
    folders
        .iter()
        .flat_map(entries)
        .map(|(key, _)| key)
        .collect()
}

/// Reads a plain file; a link in its place is not followed.
pub(crate) fn read_in(directory: &Dir, name: &str) -> Result<Vec<u8>, VaultError> {
    let mut file = directory.open_with(
        name,
        OpenOptions::new().read(true).follow(FollowSymlinks::No),
    )?;
    if !file.metadata()?.is_file() {
        return Err(VaultError::NotRegularFile);
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn collect_trash(root: &Path, dir: &Path, out: &mut Vec<TrashEntry>) -> Result<(), VaultError> {
    let read_dir = fs::read_dir(dir).map_err(VaultError::Io)?;
    let mut entries: Vec<_> = read_dir.collect::<Result<_, _>>()?;
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let path = entry.path();
        let kind = entry.file_type().map_err(VaultError::Io)?;
        if kind.is_symlink() {
            continue;
        }
        if kind.is_dir() {
            collect_trash(root, &path, out)?;
            continue;
        }
        if !kind.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let relative = path
            .strip_prefix(root)
            .map_err(|_| VaultError::InvalidTrashPath)?
            .to_string_lossy()
            .replace('\\', "/");
        let trash_path = format!(".trash/{relative}");
        let mtime_ms = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
            .unwrap_or(0);
        out.push(TrashEntry {
            name,
            original_folder: String::new(),
            trash_path,
            original_path: String::new(),
            deleted_at_ms: mtime_ms,
        });
    }
    Ok(())
}
