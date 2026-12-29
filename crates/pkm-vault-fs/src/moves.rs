//! Moving or renaming a note, sheet, canvas, or base with every link that
//! points at it: links in notes and file cards on canvases. A move is
//! planned with `preview_batch`, which lists each link update; `apply_batch`
//! applies the move only when the request carries exactly the updates the
//! plan produces at that moment, so an agent never applies link edits it has
//! not seen.
#![allow(clippy::result_large_err)]

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    io,
    path::Path,
};

use pkm_core::{EditError, Note, Revision, companion::companion_path};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::{
    Vault, VaultError,
    audit::PlannedWrite,
    batch::{BatchItem, BatchOutcome},
    load_note,
    rename::rename_no_replace,
};

/// One link edit a move needs, as `preview_batch` lists it.
#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(deny_unknown_fields)]
pub struct LinkUpdate {
    /// The note or canvas holding the link, at its path after the move.
    pub path: String,
    /// That file's revision before the move.
    pub expected_revision: String,
    /// As UTF-8 byte offsets in that revision: in a note, the file part of
    /// the link target; in a canvas, the file card's whole `file` string
    /// value, quotes included (the replacement is a JSON string literal).
    pub start_byte: usize,
    pub end_byte: usize,
    pub replacement: String,
}

pub(crate) struct PlannedMove {
    pub(crate) from: String,
    pub(crate) to: String,
    pub(crate) base: Revision,
    /// Sorted by path and offset.
    pub(crate) updates: Vec<LinkUpdate>,
    /// The moved note after its own link updates.
    pub(crate) note: Note,
    /// Each updated note's revision after its updates, so a replay can tell
    /// an applied update from a note that changed.
    pub(crate) link_revisions: Vec<(String, String)>,
    /// The pin file's new text and its planned revision, when the moved
    /// note is pinned: the entry follows the note in the same batch.
    pub(crate) pinned: Option<(Revision, String)>,
    /// Files with a link in their properties that stays as it was.
    pub(crate) unwritten: Vec<String>,
}

/// A replacement of `start..end` with the text.
type Edit<'a> = (usize, usize, &'a str);

/// Applies edits of one note, last first. Edits must not overlap.
pub(crate) fn apply_edits(source: &str, edits: &[(usize, usize, &str)]) -> String {
    let mut ordered = edits.to_vec();
    ordered.sort_by_key(|(start, _, _)| std::cmp::Reverse(*start));
    let mut text = source.to_owned();
    for (start, end, replacement) in ordered {
        text.replace_range(start..end, replacement);
    }
    text
}

fn is_not_found(error: &VaultError) -> bool {
    matches!(error, VaultError::Io(error) if error.kind() == io::ErrorKind::NotFound)
}

impl Vault {
    /// The folder of `path`, when this client may read it: what a
    /// `folder_not_found` names.
    pub(crate) fn missing_folder(&self, path: &str) -> Option<String> {
        let folder = &path[..path.rfind('/')?];
        self.access.can_read(folder).then(|| folder.to_owned())
    }

    /// Whether two vault paths of movable files name one file (same device
    /// and inode, or volume and file ID on Windows).
    fn same_file(&self, left: &Path, right: &Path) -> Result<bool, VaultError> {
        use cap_fs_ext::{FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
        let identity = |path: &Path| -> Result<(u64, u64), VaultError> {
            let (directory, name) = self.movable_location(path)?;
            let file = directory.open_with(
                name,
                cap_std::fs::OpenOptions::new()
                    .read(true)
                    .follow(FollowSymlinks::No),
            )?;
            let metadata = file.metadata()?;
            Ok((metadata.dev(), metadata.ino()))
        };
        Ok(identity(left)? == identity(right)?)
    }

    /// Validates a move and plans its link updates. `read` returns the note
    /// or canvas a path holds before the move; the moved file itself and
    /// the target are read with [`Vault::read_movable`], which also reads a
    /// base. (A move is alone in its batch, so no earlier item's planned
    /// result can be at either path.)
    pub(crate) fn plan_move(
        &self,
        item: &BatchItem,
        expected_revision: &str,
        to: &str,
        read: &dyn Fn(&Path) -> Result<Note, VaultError>,
    ) -> Result<PlannedMove, BatchOutcome> {
        let base: Revision = expected_revision
            .parse()
            .map_err(|_| item.rejected("invalid_revision", None, None))?;
        let target = Path::new(to);
        self.check_write(target)
            .map_err(|error| item.failure(error))?;
        match self.movable_location(target) {
            Ok(_) => {}
            Err(error) if is_not_found(&error) => {
                let folder = self.missing_folder(to);
                return Err(item.rejected("folder_not_found", None, folder));
            }
            Err(error) => return Err(item.failure(error)),
        }
        // A move keeps the kind: a note stays a note, a sheet a sheet, a
        // canvas a canvas, and a base a base.
        let kind = |path: &str| {
            Path::new(path)
                .extension()
                .map(|extension| extension.to_ascii_lowercase())
        };
        if kind(to) != kind(&item.path) {
            return Err(item.failure(VaultError::InvalidNotePath));
        }
        if to == item.path {
            return Err(BatchOutcome::Skipped {
                reason: "unchanged".into(),
                revision: Some(base.to_string()),
            });
        }
        let current = self
            .read_movable(&item.path)
            .map_err(|error| item.failure(error))?;
        if current.revision() != base {
            return Err(item.failure(
                EditError::StaleRevision {
                    actual: current.revision(),
                }
                .into(),
            ));
        }
        // A file whose name differs from the target only by case or Unicode
        // form is the same file on Windows and macOS, so the move would give
        // the vault two names for one file. The moved file itself is no
        // collision. Checked first, because such a volume also opens the other
        // file under the target's name, and `exists` would name the wrong path.
        if let Some((related, reason)) = self
            .case_collision(target, Some(&item.path))
            .map_err(|error| item.failure(error))?
        {
            let visible = self.access.can_read(&related).then_some(related);
            return Err(item.rejected(reason, None, visible));
        }
        match self.read_movable(target) {
            // On a case-insensitive volume (Windows, macOS) a case-only
            // rename finds the moved file itself at the target.
            Ok(_)
                if self
                    .same_file(Path::new(&item.path), target)
                    .map_err(|error| item.failure(error))? => {}
            Ok(_) => return Err(item.rejected("exists", None, Some(to.to_owned()))),
            Err(error) if is_not_found(&error) => {}
            Err(error) => return Err(item.failure(error)),
        }
        let (plan, updates) = self
            .plan_move_updates(&item.path, to)
            .map_err(|error| item.failure(error))?;
        if !plan.problems.is_empty() {
            return Err(item.link_problems(plan.problems));
        }
        let unwritten: BTreeSet<String> = plan
            .unwritten
            .into_iter()
            .map(|link| link.path)
            .filter(|path| self.access.can_read(path))
            .collect();
        let mut own = Vec::new();
        let mut link_revisions: Vec<(String, String)> = Vec::new();
        for of_note in updates.chunk_by(|a, b| a.path == b.path) {
            let edits: Vec<Edit<'_>> = of_note
                .iter()
                .map(|edit| (edit.start_byte, edit.end_byte, edit.replacement.as_str()))
                .collect();
            let (path, expected) = (&of_note[0].path, &of_note[0].expected_revision);
            if path == to {
                own = edits;
                if *expected != base.to_string() {
                    return Err(item.stale(expected));
                }
                continue;
            }
            // Read again for the revision it gets, so it has to be the text
            // the plan was made for.
            let text = read(Path::new(path)).map_err(|error| item.failure(error))?;
            if text.revision().to_string() != *expected {
                return Err(item.stale(&text.revision().to_string()));
            }
            let edited = Note::from_source(apply_edits(text.source(), &edits));
            link_revisions.push((path.clone(), edited.revision().to_string()));
        }
        let note = Note::from_source(apply_edits(current.source(), &own));
        if !own.is_empty() {
            link_revisions.push((to.to_owned(), note.revision().to_string()));
        }
        link_revisions.sort();
        // The pin entry follows the note: plan its rewrite here so the move
        // and the pin update are one journaled batch (a stale pin file is a
        // conflict at apply time). A move onto a path that is already pinned
        // would duplicate the entry, so it is refused like a link problem.
        let pinned = match self.pinned_after(&item.path, Some(to)) {
            Ok(Some((base, text))) => {
                if base.is_none() {
                    return Err(item.rejected("invalid_pinned", None, None));
                }
                Some((base.expect("checked above"), text))
            }
            Ok(None) => None,
            Err(error) => return Err(item.failure(error)),
        };
        Ok(PlannedMove {
            from: item.path.clone(),
            to: to.to_owned(),
            base,
            updates,
            note,
            link_revisions,
            pinned,
            unwritten: unwritten.into_iter().collect(),
        })
    }

    /// The link updates a new file at `item.path` needs: a link by name that
    /// would lead to it gets the folder of the one it leads to now.
    pub(crate) fn plan_create_links(
        &self,
        item: &BatchItem,
        planned: &HashMap<String, Note>,
    ) -> Result<Vec<LinkUpdate>, BatchOutcome> {
        let (problems, updates) = self
            .plan_new_links(&item.path, planned)
            .map_err(|error| item.failure(error))?;
        if problems.is_empty() {
            Ok(updates)
        } else {
            Err(item.link_problems(problems))
        }
    }

    /// Writes the updates of [`Vault::plan_new_links`]. A link with the
    /// folder leads where it led without it, so stopping halfway is harmless.
    pub(crate) fn apply_create_links(
        &self,
        updates: &[LinkUpdate],
        batch: Option<(&str, &str)>,
        reason: Option<&str>,
    ) -> Result<(), VaultError> {
        for note in updates.chunk_by(|a, b| a.path == b.path) {
            let note: Vec<&LinkUpdate> = note.iter().collect();
            self.apply_link_updates(&note[0].path, &note, batch, reason, "link_update")?;
            crate::crash_point("create_link_updated");
        }
        Ok(())
    }

    /// Renames the note, then applies the link updates note by note. Each
    /// step is audited. Returns the notes whose link updates could not be
    /// applied because they changed meanwhile.
    pub(crate) fn apply_move(
        &self,
        planned: &PlannedMove,
        batch: (&str, &str),
        reason: Option<&str>,
    ) -> Result<Vec<String>, VaultError> {
        #[cfg(any(target_os = "linux", windows))]
        if self.recovery.is_some() {
            return Err(VaultError::MoveUnavailable);
        }
        let (from_dir, from_name) = self.movable_location(Path::new(&planned.from))?;
        let (to_dir, to_name) = self.movable_location(Path::new(&planned.to))?;
        self.bring_companion(&planned.from, &planned.to)?;
        let moved = self.audited(
            PlannedWrite {
                kind: "move",
                batch: Some(batch),
                path: &planned.from,
                new_path: Some(&planned.to),
                base: Some(planned.base),
                planned: planned.base,
                start: 0,
                end: 0,
                inserted: 0,
                reason,
            },
            || {
                let (current, _) = load_note(&from_dir, from_name)?;
                if current.revision() != planned.base {
                    return Err(EditError::StaleRevision {
                        actual: current.revision(),
                    }
                    .into());
                }
                rename_no_replace(&from_dir, from_name, &to_dir, to_name)?;
                crate::durable::sync_directory_after(&from_dir, "move_directories")?;
                crate::durable::sync_directory_after(&to_dir, "move_directories")?;
                Ok(())
            },
            |_| None,
        );
        if let Err(error) = moved {
            if !error.is_sync_failed() {
                self.leave_companion(&planned.from, &planned.to);
            }
            return Err(error);
        }
        self.edit_sessions.moved(&planned.from, &planned.to);
        crate::crash_point("move_renamed");
        self.settle_companion(&planned.from, &planned.to);
        let mut conflicts = self.follow_own_properties(&planned.from, &planned.to, batch, reason);
        let mut grouped: BTreeMap<&str, Vec<&LinkUpdate>> = BTreeMap::new();
        for update in &planned.updates {
            grouped.entry(&update.path).or_default().push(update);
        }
        for (path, updates) in grouped {
            match self.apply_link_updates(path, &updates, Some(batch), reason, "link_update") {
                Ok(()) => {}
                Err(error) if error.is_sync_failed() => return Err(error),
                Err(_) => conflicts.push(path.to_owned()),
            }
            crate::crash_point("move_link_updated");
        }
        // The pin entry, when the moved note was pinned: one audited config
        // write, revision-checked against the planned base. A pin file that
        // changed since the plan is a conflict, reported like a link
        // conflict (the move itself already happened and is not undone).
        if let Some((base, text)) = &planned.pinned {
            match self.apply_pinned_update(*base, text, batch, reason) {
                Ok(()) => {}
                Err(error) if error.is_sync_failed() => return Err(error),
                Err(_) => conflicts.push(pkm_core::pinned::PINNED_PATH.to_owned()),
            }
        }
        crate::crash_point("move_pinned_updated");
        for path in &planned.unwritten {
            if !conflicts.contains(path) {
                conflicts.push(path.clone());
            }
        }
        Ok(conflicts)
    }

    /// Writes one planned pin file (a move's rename or a delete's removal of
    /// an entry), audited as a `pin` write in the batch. The base revision
    /// is rechecked inside `write_config`, so a pin file changed since the
    /// plan writes nothing.
    pub(crate) fn apply_pinned_update(
        &self,
        base: Revision,
        text: &str,
        batch: (&str, &str),
        reason: Option<&str>,
    ) -> Result<(), VaultError> {
        let planned = Revision::of(text.as_bytes());
        self.audited(
            PlannedWrite {
                kind: "pin",
                batch: Some(batch),
                path: pkm_core::pinned::PINNED_PATH,
                new_path: None,
                base: Some(base),
                planned,
                start: 0,
                end: 0,
                inserted: text.len(),
                reason,
            },
            || self.write_config_locked(pkm_core::pinned::PINNED_PATH, Some(base), text),
            |_| None,
        )
    }

    /// Finishes a move's pin update after an interruption: applies it when
    /// the pin file is still at the planned base, skips it when it already
    /// holds the planned text, and reports it otherwise.
    pub(crate) fn resume_pinned(
        &self,
        pinned: Option<(Revision, String)>,
        batch: (&str, &str),
        reason: Option<&str>,
    ) -> Vec<String> {
        let Some((base, text)) = pinned else {
            return Vec::new();
        };
        let current = self
            .config_revision(pkm_core::pinned::PINNED_PATH)
            .ok()
            .flatten();
        let planned = Revision::of(text.as_bytes());
        if current == Some(planned) {
            return Vec::new();
        }
        if current == Some(base) && self.apply_pinned_update(base, &text, batch, reason).is_ok() {
            return Vec::new();
        }
        vec![pkm_core::pinned::PINNED_PATH.to_owned()]
    }

    /// Whether the file of an interrupted move is at its new path. The new
    /// path decides: another file may be at the old one again. It holds the
    /// text the move was planned for or the one its own links were updated
    /// to, or a link already follows it, which only happens after the rename.
    pub(crate) fn move_happened(
        &self,
        item: &BatchItem,
        after_revision: &str,
        link_revisions: &[(String, String)],
    ) -> bool {
        let crate::BatchOperation::Move {
            expected_revision,
            new_path,
            ..
        } = &item.operation
        else {
            return false;
        };
        // Where case makes no difference, a file that is still to get its new
        // spelling can be read under it too.
        let spelled = |path: &str| self.is_spelled(path).unwrap_or(false);
        let Ok(there) = self.read_movable(new_path) else {
            return false;
        };
        let revision = there.revision().to_string();
        (spelled(new_path) || !spelled(&item.path))
            && (revision == after_revision
                || revision == *expected_revision
                || self.a_link_followed(new_path, link_revisions))
    }

    /// Why an interrupted move whose file is not at its new path must not
    /// start again: another file has that path, or the links already lead
    /// there, so what is at the old path is not the file that was moved.
    /// `None` when the rename is still to be done.
    pub(crate) fn lost_move(
        &self,
        item: &BatchItem,
        link_revisions: &[(String, String)],
    ) -> Option<BatchOutcome> {
        let crate::BatchOperation::Move { new_path, .. } = &item.operation else {
            return None;
        };
        match self.read_movable(&item.path) {
            Ok(note) if self.a_link_followed(new_path, link_revisions) => {
                Some(item.stale(&note.revision().to_string()))
            }
            Err(_) if self.read_movable(new_path).is_ok() => {
                Some(item.rejected("exists", None, Some(new_path.clone())))
            }
            _ => None,
        }
    }

    fn a_link_followed(&self, to: &str, link_revisions: &[(String, String)]) -> bool {
        link_revisions.iter().any(|(path, planned)| {
            path != to
                && self
                    .read_note(path)
                    .is_ok_and(|note| note.revision().to_string() == *planned)
        })
    }

    /// Finishes a move whose rename happened before the process stopped:
    /// applies each note's link updates that are still due, skips notes
    /// already at their planned revision, and reports the others.
    pub(crate) fn resume_move(
        &self,
        updates: &[LinkUpdate],
        link_revisions: &[(String, String)],
        to: &str,
        batch: (&str, &str),
        reason: Option<&str>,
    ) -> Result<(String, Vec<String>), VaultError> {
        let conflicts = self.resume_updates(updates, link_revisions, batch, reason, "link_update");
        let revision = self.read_movable(to)?.revision().to_string();
        Ok((revision, conflicts))
    }

    /// Applies each note's updates that are still due after an interruption,
    /// skips notes already at their planned revision, and returns the notes
    /// that changed meanwhile.
    pub(crate) fn resume_updates(
        &self,
        updates: &[LinkUpdate],
        planned_revisions: &[(String, String)],
        batch: (&str, &str),
        reason: Option<&str>,
        kind: &'static str,
    ) -> Vec<String> {
        let mut grouped: BTreeMap<&str, Vec<&LinkUpdate>> = BTreeMap::new();
        for update in updates {
            grouped.entry(&update.path).or_default().push(update);
        }
        let mut conflicts = Vec::new();
        for (path, updates) in grouped {
            let current = self.read_note(path).map(|note| note.revision().to_string());
            let planned = planned_revisions
                .iter()
                .find(|(planned, _)| planned == path)
                .map(|(_, revision)| revision);
            match current {
                Ok(revision) if planned == Some(&revision) => {}
                Ok(revision) if revision == updates[0].expected_revision => {
                    if self
                        .apply_link_updates(path, &updates, Some(batch), reason, kind)
                        .is_err()
                    {
                        conflicts.push(path.to_owned());
                    }
                }
                _ => conflicts.push(path.to_owned()),
            }
        }
        conflicts
    }

    /// After a file moved: the links in its own properties that lead to it
    /// follow. They are planned where they are now, so a move that was cut
    /// short does the same again and finds nothing left. Returns the
    /// properties when a link in them could not be written.
    pub(crate) fn follow_own_properties(
        &self,
        from: &str,
        to: &str,
        batch: (&str, &str),
        reason: Option<&str>,
    ) -> Vec<String> {
        let Some(own) = companion_path(to) else {
            return Vec::new();
        };
        let Ok(properties) = self.read_note(&own) else {
            return Vec::new();
        };
        if !properties.source().contains("[[") {
            return Vec::new();
        }
        let done = self
            .plan_own_properties(from, to, &properties)
            .and_then(|plan| {
                let updates: Vec<LinkUpdate> = plan
                    .edits
                    .into_iter()
                    .map(|edit| LinkUpdate {
                        path: edit.path,
                        expected_revision: properties.revision().to_string(),
                        start_byte: edit.start_byte,
                        end_byte: edit.end_byte,
                        replacement: edit.inserted,
                    })
                    .collect();
                if !updates.is_empty() {
                    let updates: Vec<&LinkUpdate> = updates.iter().collect();
                    self.apply_link_updates(&own, &updates, Some(batch), reason, "link_update")?;
                }
                Ok(plan.unwritten.is_empty())
            });
        if done.unwrap_or(false) {
            Vec::new()
        } else {
            vec![own]
        }
    }

    /// Applies the updates of one note as one revision-checked edit spanning
    /// the first to the last update, audited as `kind`.
    pub(crate) fn apply_link_updates(
        &self,
        path: &str,
        updates: &[&LinkUpdate],
        batch: Option<(&str, &str)>,
        reason: Option<&str>,
        kind: &'static str,
    ) -> Result<(), VaultError> {
        let first = updates.first().ok_or(VaultError::InvalidBatch)?;
        let base: Revision = first
            .expected_revision
            .parse()
            .map_err(|_| VaultError::InvalidBatch)?;
        let current = self.read_note(path)?;
        let source = current.source();
        // Updates on a resume come from the request and the journal, so
        // their ranges are untrusted: refuse anything that is not a
        // sorted, non-overlapping set of in-bounds character ranges
        // instead of letting `replace_range` panic on it.
        let mut edits: Vec<(usize, usize, &str)> = Vec::with_capacity(updates.len());
        for update in updates {
            let (start, end) = (update.start_byte, update.end_byte);
            if start > end
                || end > source.len()
                || !source.is_char_boundary(start)
                || !source.is_char_boundary(end)
            {
                return Err(VaultError::InvalidBatch);
            }
            edits.push((start, end, update.replacement.as_str()));
        }
        edits.sort_by_key(|edit| (edit.0, edit.1));
        if edits.windows(2).any(|pair| pair[1].0 < pair[0].1) {
            return Err(VaultError::InvalidBatch);
        }
        let start = edits.first().map_or(0, |edit| edit.0);
        let end = edits.last().map_or(0, |edit| edit.1);
        if current.revision() != base {
            return Err(EditError::StaleRevision {
                actual: current.revision(),
            }
            .into());
        }
        let edited = apply_edits(source, &edits);
        let replacement = &edited[start..edited.len() - (source.len() - end)];
        let planned = current.apply_edit(base, start..end, replacement)?;
        self.audited(
            PlannedWrite {
                kind,
                batch,
                path,
                new_path: None,
                base: Some(base),
                planned: planned.revision(),
                start,
                end,
                inserted: replacement.len(),
                reason,
            },
            || self.edit_locked(Path::new(path), base, start..end, replacement, None),
            |receipt| receipt.recovery_id.clone(),
        )
        .map(|_| ())
    }
}
