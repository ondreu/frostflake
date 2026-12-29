//! The properties of a canvas, drawing or table, in the hidden note beside it
//! (see [`pkm_core::companion`]), and how the two stay together.
//!
//! A file that moves gets a copy of its properties at the new place first,
//! then it moves, then the old copy goes. So wherever a crash leaves the file,
//! its properties are beside it; at worst a second copy stays where nothing
//! uses it, and the next attempt of the same move clears it.

use std::{io, path::Path};

use pkm_core::{
    companion::{companion_owner, companion_path},
    paths::path_key,
};

use crate::{NoteReceipt, Vault, VaultError, durable, rename::rename_no_replace};

const LIMIT: u64 = crate::MAX_NOTE_BYTES;

impl Vault {
    /// Writes the first properties of the canvas, drawing or table at `path`.
    /// Later changes are ordinary edits of the note this returns.
    pub fn create_companion(&self, path: &str, source: &str) -> Result<NoteReceipt, VaultError> {
        let companion = companion_path(path).ok_or(VaultError::InvalidNotePath)?;
        self.check_write(Path::new(path))?;
        pkm_core::portable::check_relative_path(&companion)
            .map_err(|_| VaultError::InvalidNotePath)?;
        let _guard = crate::SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        // Only beside a file that is there.
        self.read_movable(path)?;
        self.create_file_bytes(&companion, source.as_bytes())?;
        Ok(NoteReceipt {
            path: companion,
            revision: pkm_core::Revision::of(source.as_bytes()).to_string(),
        })
    }

    /// Before the file at `from` moves to `to`: its properties are there too.
    pub(crate) fn bring_companion(&self, from: &str, to: &str) -> Result<(), VaultError> {
        let (Some(old), Some(new)) = (companion_path(from), companion_path(to)) else {
            return Ok(());
        };
        let bytes = self.read_vault_file(&old, LIMIT)?;
        if let Some(there) = self.read_vault_file(&new, LIMIT)? {
            // One file under two spellings, where case makes no difference:
            // it is renamed once the file is.
            if bytes.as_ref() == Some(&there) || self.is_one_file(&old, &new)? {
                return Ok(());
            }
            self.set_companion_aside(&new)?;
        }
        let Some(bytes) = bytes else {
            return Ok(());
        };
        let (directory, name) = self.open_parent(&new, true)?;
        crate::staging::StagedFile::commit_created(&directory, name.as_ref(), &bytes)?;
        durable::sync_directory_after(&directory, "created_file_directory")?;
        crate::crash_point("companion_copied");
        Ok(())
    }

    /// After the file moved, or when a move that was cut short is finished:
    /// its properties are only where it is. The file has moved whatever
    /// happens here, so what fails is left for the next attempt.
    pub(crate) fn settle_companion(&self, from: &str, to: &str) {
        let (Some(old), Some(new)) = (companion_path(from), companion_path(to)) else {
            return;
        };
        let _ = (|| -> Result<(), VaultError> {
            if self.is_one_file(&old, &new)? {
                // A file that came to the old spelling since keeps its own.
                if self.is_spelled(&old)? && !self.is_spelled(from)? {
                    let (from, from_name) = self.open_parent(&old, false)?;
                    let (to, to_name) = self.open_parent(&new, false)?;
                    rename_no_replace(&from, from_name.as_ref(), &to, to_name.as_ref())?;
                }
                return Ok(());
            }
            self.remove_companion_copy(&old, &new)
        })();
    }

    /// When the file did not move after all: the copy goes, not the original.
    pub(crate) fn leave_companion(&self, from: &str, to: &str) {
        if let (Some(old), Some(new)) = (companion_path(from), companion_path(to))
            && self.is_one_file(&old, &new).is_ok_and(|one| !one)
        {
            let _ = self.remove_companion_copy(&new, &old);
        }
    }

    /// When a move cut short cannot be finished because another file has its
    /// new path: the copy made for it goes from beside that file to the Trash.
    pub(crate) fn withdraw_companion(&self, from: &str, to: &str) {
        let (Some(old), Some(new)) = (companion_path(from), companion_path(to)) else {
            return;
        };
        let _ = (|| -> Result<(), VaultError> {
            self.check_write(Path::new(to))?;
            if self.read_movable(from).is_err()
                || self.read_movable(to).is_err()
                || self.is_one_file(&old, &new)?
            {
                return Ok(());
            }
            let copy = self.read_vault_file(&new, LIMIT)?;
            if copy.is_some() && copy == self.read_vault_file(&old, LIMIT)? {
                self.set_companion_aside(&new)?;
            }
            Ok(())
        })();
    }

    /// Whether there is a file spelled exactly so.
    pub(crate) fn is_spelled(&self, path: &str) -> Result<bool, VaultError> {
        let (directory, name) = self.open_parent(path, false)?;
        for entry in directory.entries()? {
            if entry?.file_name() == name.as_str() {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether two paths that differ only in case are not two files here.
    fn is_one_file(&self, a: &str, b: &str) -> Result<bool, VaultError> {
        Ok(path_key(a) == path_key(b) && !(self.is_spelled(a)? && self.is_spelled(b)?))
    }

    /// Removes `copy` only while `kept` holds the same bytes.
    fn remove_companion_copy(&self, copy: &str, kept: &str) -> Result<(), VaultError> {
        let bytes = self.read_vault_file(copy, LIMIT)?;
        if bytes.is_none() || bytes != self.read_vault_file(kept, LIMIT)? {
            return Ok(());
        }
        let (directory, name) = self.open_parent(copy, false)?;
        directory.remove_file(name)?;
        durable::sync_directory_after(&directory, "deleted_file_directory")?;
        Ok(())
    }

    /// Properties whose file is gone (deleted by another program) are in the
    /// way of a file that comes: they go to the Trash, where they are listed.
    fn set_companion_aside(&self, companion: &str) -> Result<(), VaultError> {
        let owner = companion_owner(companion).ok_or(VaultError::InvalidNotePath)?;
        let trash_path = self.free_trash_path(&format!("{owner}.properties.md"), &[]);
        let (from, name) = self.open_parent(companion, false)?;
        let (to, trash_name) = self.open_parent(&trash_path, true)?;
        rename_no_replace(&from, name.as_ref(), &to, trash_name.as_ref())?;
        durable::sync_directory_after(&to, "move_directories")?;
        durable::sync_directory_after(&from, "move_directories")?;
        Ok(())
    }

    /// Before the user makes a new file at `path`: properties an earlier file
    /// left there are not its own, so they go to the Trash. Never for a file
    /// that sync writes, whose properties may arrive first.
    pub(crate) fn clear_leftover(&self, path: &str) -> Result<(), VaultError> {
        let Some(companion) = companion_path(path) else {
            return Ok(());
        };
        // A file that is there keeps its properties; making it is refused.
        if self.root.symlink_metadata(path).is_ok()
            || self.read_vault_file(&companion, LIMIT)?.is_none()
        {
            return Ok(());
        }
        self.set_companion_aside(&companion)
    }

    /// Deletes the properties of a trashed file for good, once the file is
    /// gone. A crash before it leaves properties no file has, never a file
    /// that can be restored without them.
    pub(crate) fn delete_companion(&self, path: &str) -> Result<(), VaultError> {
        let Some(companion) = companion_path(path) else {
            return Ok(());
        };
        if self.read_vault_file(&companion, LIMIT)?.is_none() {
            return Ok(());
        }
        let (directory, name) = self.open_parent(&companion, false)?;
        directory.remove_file(name)?;
        durable::sync_directory_after(&directory, "delete_directory")?;
        Ok(())
    }
}
