//! Conflict copies that sync or the mesh left beside a note, and resolving
//! one: keep the note, take the copy's version into it, or, when the note
//! is gone, restore the copy as the note. The version not kept goes to
//! `Conflicts/Resolved/` under the copy's name: visible, synced, in
//! backups, and readable by agents, so a review never deletes text. The
//! whole resolution runs under the vault's save lock with both revisions
//! checked, so a sync round cannot slip in between its steps.

use std::{
    io::{self, Write},
    path::Path,
};

use cap_std::fs::Dir;
use pkm_core::{
    EditError, Revision,
    compare::{Kinship, kinship, moved_candidate, moved_candidate_path, moved_note},
    paths::{RESOLVED_FOLDER, conflict_note},
};
use serde::Serialize;

use crate::{
    SAVE_LOCK, Vault, VaultError, audit, batch, durable,
    rename::rename_no_replace,
    staging::StagedFile,
    sync_replica::{load_bytes, valid_sync_path},
};

const REASON: Option<&str> = Some("conflict reviewed");
/// At most this many files are read in that search.
const MOVED_MAX_CANDIDATES: usize = 5_000;

/// A conflict copy among the files this client may read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ConflictCopy {
    /// The copy, which holds the version that lost the race.
    pub copy: String,
    pub copy_revision: String,
    /// The note it belongs to.
    pub note: String,
    /// Whether the note still exists (it may have been renamed or deleted).
    pub note_exists: bool,
    /// The note's revision, when it exists.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note_revision: Option<String>,
    /// When the note is gone: the one file that looks like it now, so it
    /// was probably renamed or moved ([`pkm_core::compare::moved_note`]).
    /// Restoring the copy would then duplicate it, so that is refused.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub moved_to: Option<String>,
}

/// What to keep when resolving a conflict copy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Resolution {
    /// Keep the note (merged by hand, or the right version), if it is still
    /// at this revision when one is given; the copy goes to the resolved
    /// folder.
    KeepNote { note_revision: Option<Revision> },
    /// Replace the note's bytes with the copy's, if the note is still at
    /// this revision; the note's previous version goes to the resolved
    /// folder.
    UseCopy { note_revision: Revision },
    /// The note no longer exists: the copy becomes the note.
    RestoreNote,
}

/// What resolving changed.
#[derive(Debug, Serialize)]
pub struct ResolveReceipt {
    /// Where the version not kept went, in [`RESOLVED_FOLDER`]; absent when
    /// the copy was restored as the note.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_to: Option<String>,
    /// The note's revision afterwards.
    pub note_revision: String,
}

fn check(bytes: &[u8], expected: Revision) -> Result<(), VaultError> {
    let actual = Revision::of(bytes);
    if actual == expected {
        Ok(())
    } else {
        Err(EditError::StaleRevision { actual }.into())
    }
}

fn planned<'a>(
    kind: &'static str,
    path: &'a str,
    new_path: Option<&'a str>,
    base: Revision,
    after: Revision,
    inserted: usize,
) -> audit::PlannedWrite<'a> {
    audit::PlannedWrite {
        kind,
        batch: None,
        path,
        new_path,
        base: Some(base),
        planned: after,
        start: 0,
        end: 0,
        inserted,
        reason: REASON,
    }
}

impl Vault {
    /// The conflict copies among the files this client may read, sorted by
    /// path, with their revisions. Copies already in the resolved folder
    /// are not listed.
    pub fn conflict_copies(&self) -> Result<Vec<ConflictCopy>, VaultError> {
        let files = self.sync_list()?;
        let revisions: std::collections::BTreeMap<&str, &Revision> = files
            .iter()
            .map(|(path, revision)| (path.as_str(), revision))
            .collect();
        let mut copies: Vec<ConflictCopy> = files
            .iter()
            .filter(|(path, _)| self.check_read(Path::new(path)).is_ok())
            .filter_map(|(path, revision)| {
                let note = conflict_note(path)?;
                let note_revision = revisions.get(note.as_str()).map(ToString::to_string);
                Some(ConflictCopy {
                    copy: path.clone(),
                    copy_revision: revision.to_string(),
                    note_exists: note_revision.is_some(),
                    note_revision,
                    note,
                    moved_to: None,
                })
            })
            .collect();
        copies.sort_by(|a, b| a.copy.cmp(&b.copy));
        for copy in copies.iter_mut().filter(|copy| !copy.note_exists) {
            let (dir, name) = self.file_location(&copy.copy)?;
            let bytes = load_bytes(&dir, name)?.0;
            copy.moved_to = self.moved_note(&copy.copy, &bytes, &files)?;
        }
        Ok(copies)
    }

    /// The file that the note of conflict copy `copy` (holding `bytes`)
    /// was probably renamed or moved to: among readable files with the
    /// same extension that are not conflict copies, the one closest match.
    fn moved_note(
        &self,
        copy: &str,
        bytes: &[u8],
        files: &[(String, Revision)],
    ) -> Result<Option<String>, VaultError> {
        let size = bytes.len() as u64;
        let mut candidates: Vec<(&str, Vec<u8>)> = Vec::new();
        for (path, _) in files {
            if candidates.len() >= MOVED_MAX_CANDIDATES {
                break;
            }
            if !moved_candidate_path(copy, path) || self.check_read(Path::new(path)).is_err() {
                continue;
            }
            let Ok((dir, name)) = self.file_location(path) else {
                continue;
            };
            let Ok(metadata) = dir.symlink_metadata(name) else {
                continue;
            };
            if !moved_candidate(copy, size, path, metadata.len()) {
                continue;
            }
            if let Ok((candidate, _)) = load_bytes(&dir, name) {
                candidates.push((path, candidate));
            }
        }
        Ok(moved_note(
            bytes,
            candidates
                .iter()
                .map(|(path, bytes)| (*path, bytes.as_slice())),
        )
        .map(str::to_owned))
    }

    /// Resolves the conflict copy `copy`, still at `copy_revision`, in one
    /// step under the save lock. Nothing is deleted: the version not kept
    /// is moved or written to [`RESOLVED_FOLDER`] first. A crash part way
    /// leaves extra files, never less text.
    pub fn resolve_conflict(
        &self,
        copy: &str,
        copy_revision: Revision,
        resolution: Resolution,
    ) -> Result<ResolveReceipt, VaultError> {
        let note = conflict_note(copy).ok_or(VaultError::NotAConflictCopy)?;
        valid_sync_path(copy)?;
        self.check_write(Path::new(copy))?;
        self.check_write(Path::new(&note))?;
        // Test recovery keeps versions of note edits only; refuse rather
        // than write around it.
        #[cfg(any(target_os = "linux", windows))]
        if self.recovery.is_some() {
            return Err(VaultError::MoveUnavailable);
        }
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        let _journal = self
            .batch_store
            .as_ref()
            .map(batch::BatchStore::lock)
            .transpose()?;

        let (copy_dir, copy_name) = self.file_location(copy)?;
        let copy_bytes = load_bytes(&copy_dir, copy_name)?.0;
        check(&copy_bytes, copy_revision)?;
        let note_bytes = match self.file_location(&note) {
            Ok((dir, name)) => match load_bytes(&dir, name) {
                Ok((bytes, _)) => Some(bytes),
                Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => None,
                Err(error) => return Err(error),
            },
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error),
        };

        match resolution {
            Resolution::RestoreNote => {
                if note_bytes.is_some() {
                    return Err(io::Error::new(
                        io::ErrorKind::AlreadyExists,
                        "the note exists; keep it or use the copy instead",
                    )
                    .into());
                }
                if let Some(moved_to) = self.moved_note(copy, &copy_bytes, &self.sync_list()?)? {
                    return Err(VaultError::ConflictNoteMoved(moved_to));
                }
                let (note_dir, note_name) = self.sync_location(&note)?;
                self.audited(
                    planned("move", copy, Some(&note), copy_revision, copy_revision, 0),
                    || {
                        check(&load_bytes(&copy_dir, copy_name)?.0, copy_revision)?;
                        rename_no_replace(&copy_dir, copy_name, &note_dir, note_name)?;
                        durable::sync_directory_after(&copy_dir, "move_directories")?;
                        durable::sync_directory_after(&note_dir, "move_directories")?;
                        Ok(())
                    },
                    |_| None,
                )?;
                Ok(ResolveReceipt {
                    resolved_to: None,
                    note_revision: copy_revision.to_string(),
                })
            }
            Resolution::KeepNote { note_revision } => {
                if let Some(expected) = note_revision {
                    let Some(bytes) = &note_bytes else {
                        return Err(io::Error::from(io::ErrorKind::NotFound).into());
                    };
                    check(bytes, expected)?;
                }
                let (resolved_dir, resolved) = self.free_resolved(copy)?;
                self.audited(
                    planned(
                        "move",
                        copy,
                        Some(&resolved),
                        copy_revision,
                        copy_revision,
                        0,
                    ),
                    || {
                        check(&load_bytes(&copy_dir, copy_name)?.0, copy_revision)?;
                        let name = resolved.rsplit('/').next().unwrap_or(&resolved);
                        rename_no_replace(&copy_dir, copy_name, &resolved_dir, name.as_ref())?;
                        durable::sync_directory_after(&copy_dir, "move_directories")?;
                        durable::sync_directory_after(&resolved_dir, "move_directories")?;
                        Ok(())
                    },
                    |_| None,
                )?;
                Ok(ResolveReceipt {
                    resolved_to: Some(resolved),
                    note_revision: note_bytes
                        .map(|bytes| Revision::of(&bytes).to_string())
                        .unwrap_or_default(),
                })
            }
            Resolution::UseCopy { note_revision } => {
                let Some(old) = note_bytes else {
                    return Err(io::Error::new(
                        io::ErrorKind::NotFound,
                        "the note no longer exists; restore the copy as the note instead",
                    )
                    .into());
                };
                check(&old, note_revision)?;
                if let Kinship::Unrelated(_) = kinship(&old, &copy_bytes) {
                    return Err(VaultError::ConflictNoteReplaced);
                }
                let (note_dir, note_name) = self.file_location(&note)?;
                // 1. The note's version goes to the resolved folder.
                let (resolved_dir, resolved) = self.free_resolved(copy)?;
                let resolved_name = resolved.rsplit('/').next().unwrap_or(&resolved).to_owned();
                self.audited(
                    planned(
                        "create",
                        &resolved,
                        None,
                        note_revision,
                        note_revision,
                        old.len(),
                    ),
                    || {
                        let mut staged = StagedFile::new_named(&resolved_dir)?;
                        staged.write_all(&old)?;
                        durable::sync_file(staged.as_file(), "created_file")?;
                        staged.commit_new(resolved_name.as_ref())?;
                        durable::sync_directory_after(&resolved_dir, "created_directory")?;
                        Ok(())
                    },
                    |_| None,
                )?;
                crate::crash_point("conflict_resolved_saved");
                // 2. The note takes the copy's bytes, checked again.
                if old != copy_bytes {
                    self.audited(
                        planned(
                            "edit",
                            &note,
                            None,
                            note_revision,
                            copy_revision,
                            copy_bytes.len(),
                        ),
                        || replace_checked(&note_dir, note_name, &copy_bytes, note_revision),
                        |_| None,
                    )?;
                }
                crate::crash_point("conflict_note_written");
                // 3. The copy, now in the note, is removed if unchanged.
                self.audited(
                    planned("delete", copy, None, copy_revision, copy_revision, 0),
                    || {
                        check(&load_bytes(&copy_dir, copy_name)?.0, copy_revision)?;
                        copy_dir.remove_file(copy_name)?;
                        durable::sync_directory_after(&copy_dir, "note_directory")?;
                        Ok(())
                    },
                    |_| None,
                )?;
                Ok(ResolveReceipt {
                    resolved_to: Some(resolved),
                    note_revision: copy_revision.to_string(),
                })
            }
        }
    }

    /// The resolved folder (created if missing) and a free path in it for
    /// the copy's name: `Name.ext`, then `Name (2).ext`, and so on.
    fn free_resolved(&self, copy: &str) -> Result<(Dir, String), VaultError> {
        let name = copy.rsplit('/').next().unwrap_or(copy);
        let first = format!("{RESOLVED_FOLDER}/{name}");
        self.check_write(Path::new(&first))?;
        let (dir, _) = self.sync_location(&first)?;
        let (stem, extension) = match name.rfind('.') {
            Some(dot) if dot > 0 => name.split_at(dot),
            _ => (name, ""),
        };
        let free = (1..10_000)
            .map(|number| {
                if number == 1 {
                    name.to_owned()
                } else {
                    format!("{stem} ({number}){extension}")
                }
            })
            .find(|candidate| {
                matches!(dir.symlink_metadata(candidate),
                    Err(error) if error.kind() == io::ErrorKind::NotFound)
            })
            .ok_or_else(|| {
                io::Error::other("the resolved folder has no free name for this copy")
            })?;
        Ok((dir, format!("{RESOLVED_FOLDER}/{free}")))
    }
}

/// Replaces a file's bytes if it is still at `expected`: staged beside it,
/// synced, checked again, renamed over it, and the directory synced.
fn replace_checked(
    directory: &Dir,
    name: &std::ffi::OsStr,
    bytes: &[u8],
    expected: Revision,
) -> Result<(), VaultError> {
    let current = |directory: &Dir| -> Result<cap_std::fs::File, VaultError> {
        let (current, file) = load_bytes(directory, name)?;
        check(&current, expected)?;
        Ok(file)
    };
    let original = current(directory)?;
    let mut staged = StagedFile::new(directory)?;
    staged.write_all(bytes)?;
    staged
        .as_file()
        .set_permissions(original.metadata()?.permissions())?;
    // Windows cannot rename over a file this process holds open.
    drop(original);
    durable::sync_file(staged.as_file(), "staged_file")?;
    current(directory)?;
    staged.replace(name)?;
    durable::sync_directory_after(directory, "note_directory")?;
    Ok(())
}
