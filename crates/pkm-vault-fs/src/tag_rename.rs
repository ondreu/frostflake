//! Renaming a tag subtree across the vault as one batch item (see
//! `docs/tags.md`). `preview_batch` lists every byte update and a plan hash;
//! `apply_batch` writes only when the plan on disk still has that hash, then
//! note by note with a revision check, like the link updates of a move.
#![allow(clippy::result_large_err)]

use std::{collections::BTreeMap, io};

use pkm_core::Note;
use pkm_retrieval::tags::{TagRename, apply, plan_rename};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::{
    Vault, VaultError,
    batch::{BatchItem, BatchOutcome},
    load_note,
    moves::LinkUpdate,
    search::visit_notes,
};

/// A note that carries the tag and that the rename leaves alone.
#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct SkippedNote {
    pub path: String,
    /// `out_of_write_scope`, `frontmatter_unsupported`, or
    /// `unexpected_result`.
    pub reason: String,
}

pub(crate) struct PlannedTagRename {
    /// The hash over the rename, every update, and every skipped note.
    pub(crate) plan: String,
    /// Sorted by path and offset; `path` is the note, `expected_revision`
    /// its current revision.
    pub(crate) updates: Vec<LinkUpdate>,
    /// Each changed note's revision after its updates.
    pub(crate) revisions: Vec<(String, String)>,
    pub(crate) skipped: Vec<SkippedNote>,
}

impl Vault {
    /// Plans the rename over every note this client may read.
    pub(crate) fn plan_tag_rename(
        &self,
        item: &BatchItem,
        from: &str,
        to: &str,
    ) -> Result<PlannedTagRename, BatchOutcome> {
        if !item.path.is_empty() {
            return Err(item.failure(VaultError::InvalidNotePath));
        }
        #[cfg(any(target_os = "linux", windows))]
        if self.recovery.is_some() {
            return Err(item.rejected("rename_tag_unavailable", None, None));
        }
        let rename =
            TagRename::new(from, to).map_err(|reason| item.rejected(reason, None, None))?;
        let mut updates = Vec::new();
        let mut revisions = Vec::new();
        let mut skipped = Vec::new();
        if !rename.is_noop() {
            visit_notes(
                &self.root,
                "",
                &self.access,
                &mut |directory, name, path| {
                    let note = match load_note(directory, name.as_ref()) {
                        Ok((note, _)) => note,
                        Err(VaultError::NotRegularFile) => return Ok(()),
                        Err(VaultError::Io(error))
                            if matches!(
                                error.kind(),
                                io::ErrorKind::NotFound | io::ErrorKind::InvalidData
                            ) =>
                        {
                            return Ok(());
                        }
                        Err(error) => return Err(error),
                    };
                    let source = note.source();
                    if !pkm_retrieval::metadata::tags(source)
                        .iter()
                        .any(|tag| rename.renamed(tag).is_some())
                    {
                        return Ok(());
                    }
                    let skip = |reason: &str| SkippedNote {
                        path: path.to_owned(),
                        reason: reason.to_owned(),
                    };
                    if !self.access.can_write(path) {
                        skipped.push(skip("out_of_write_scope"));
                        return Ok(());
                    }
                    match plan_rename(source, &rename) {
                        Ok(edits) if edits.is_empty() => {}
                        Ok(edits) => {
                            let revision = note.revision().to_string();
                            let after = Note::from_source(apply(source, &edits));
                            revisions.push((path.to_owned(), after.revision().to_string()));
                            updates.extend(edits.into_iter().map(|edit| LinkUpdate {
                                path: path.to_owned(),
                                expected_revision: revision.clone(),
                                start_byte: edit.start_byte,
                                end_byte: edit.end_byte,
                                replacement: edit.replacement,
                            }));
                        }
                        Err(reason) => skipped.push(skip(reason)),
                    }
                    Ok(())
                },
            )
            .map_err(|error| item.failure(error))?;
        }
        updates.sort();
        revisions.sort();
        skipped.sort();
        if updates.is_empty() && skipped.is_empty() {
            return Err(BatchOutcome::Skipped {
                reason: "unchanged".into(),
                revision: None,
            });
        }
        let payload = serde_json::to_string(&(rename.from(), rename.to(), &updates, &skipped))
            .map_err(|error| item.failure(io::Error::other(error).into()))?;
        Ok(PlannedTagRename {
            plan: Note::from_source(payload).revision().to_string(),
            updates,
            revisions,
            skipped,
        })
    }

    /// Writes the planned updates note by note. Returns the notes not
    /// written because they changed after the plan was checked.
    pub(crate) fn apply_tag_rename(
        &self,
        updates: &[LinkUpdate],
        batch: (&str, &str),
        reason: Option<&str>,
    ) -> Result<Vec<String>, VaultError> {
        let mut grouped: BTreeMap<&str, Vec<&LinkUpdate>> = BTreeMap::new();
        for update in updates {
            grouped.entry(&update.path).or_default().push(update);
        }
        let mut conflicts = Vec::new();
        for (path, updates) in grouped {
            match self.apply_link_updates(path, &updates, Some(batch), reason, "tag_rename") {
                Ok(()) => {}
                Err(error) if error.is_sync_failed() => return Err(error),
                Err(_) => conflicts.push(path.to_owned()),
            }
            crate::crash_point("tag_rename_note");
        }
        Ok(conflicts)
    }
}
