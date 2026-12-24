//! Moving a note's done tasks to another note, planned by
//! [`pkm_retrieval::task_move`]. The other note is written first and the
//! tasks are removed second, each at the revision that was read, so a
//! failure between the two leaves them in both places and never loses one.

use std::path::Path;

use pkm_core::transaction::Patch;
use pkm_core::{EditError, Note, Revision};
use pkm_retrieval::task_move::{append_moved, plan_move_done};
use serde::Serialize;

use crate::{BatchItem, BatchOperation, BatchOutcome, BatchRequest, Vault, VaultError};

/// What to move where; see [`Vault::move_done_tasks`].
#[derive(Debug)]
pub struct MoveDoneRequest<'a> {
    /// The note the done tasks leave.
    pub path: &'a str,
    /// The note they go to the end of; created when missing.
    pub archive_path: &'a str,
    pub expected_revision: &'a str,
    /// When given, the other note must still be at this revision.
    pub expected_archive_revision: Option<&'a str>,
    pub reason: Option<&'a str>,
    /// Plan only.
    pub dry_run: bool,
}

#[derive(Debug, Serialize)]
pub struct MoveDoneReceipt {
    pub path: String,
    pub archive_path: String,
    /// Done tasks that moved (or would move).
    pub moved: usize,
    /// Done tasks that stay because an open task is above or below them.
    pub kept: usize,
    /// Whether anything was written.
    pub changed: bool,
    pub dry_run: bool,
    /// The lines that moved, as they are in the other note.
    pub text: String,
    pub archive_created: bool,
    /// The note's revision afterwards.
    pub revision: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub archive_revision: Option<String>,
}

fn refused(code: &'static str, message: String) -> VaultError {
    VaultError::Attachment { code, message }
}

fn stale(actual: Revision) -> VaultError {
    VaultError::Edit(EditError::StaleRevision { actual })
}

impl Vault {
    /// Takes the done tasks out of one note and appends them to another,
    /// each with everything indented under it. The vault's task filter says
    /// which checkboxes are tasks. A done task with open work above or
    /// below it stays.
    pub fn move_done_tasks(
        &self,
        request: MoveDoneRequest<'_>,
    ) -> Result<MoveDoneReceipt, VaultError> {
        let MoveDoneRequest {
            path,
            archive_path,
            expected_revision,
            expected_archive_revision,
            reason,
            dry_run,
        } = request;
        crate::audit::valid_reason(reason)?;
        for path in [path, archive_path] {
            if !path.to_ascii_lowercase().ends_with(".md") {
                return Err(refused(
                    "not_a_note",
                    format!("{path:?} is not a note path: both are .md files"),
                ));
            }
        }
        if pkm_core::paths::path_key(path) == pkm_core::paths::path_key(archive_path) {
            return Err(refused(
                "invalid_request",
                format!("{path} and {archive_path} are the same note"),
            ));
        }
        let note = self.read_note(path)?;
        if expected_revision != note.revision().to_string() {
            return Err(stale(note.revision()));
        }
        // Both are checked before the first write: a copy without the
        // removal would leave the tasks twice.
        if !dry_run {
            self.check_write(Path::new(path))?;
            self.check_write(Path::new(archive_path))?;
        }
        let archive = match self.read_note(archive_path) {
            Ok(archive) => Some(archive),
            Err(error) if error.code() == "note_not_found" => None,
            Err(error) => return Err(error),
        };
        if let Some(expected) = expected_archive_revision {
            match &archive {
                Some(archive) if expected == archive.revision().to_string() => {}
                Some(archive) => {
                    return Err(refused(
                        "conflict",
                        format!(
                            "{archive_path} changed since revision {expected}; it is now {}. \
                             Nothing was written.",
                            archive.revision()
                        ),
                    ));
                }
                None => {
                    return Err(refused(
                        "note_not_found",
                        format!("there is no note at {archive_path}"),
                    ));
                }
            }
        }
        let filter = self.task_filter()?;
        let plan = plan_move_done(note.source(), Some(&filter));
        let mut receipt = MoveDoneReceipt {
            path: path.to_owned(),
            archive_path: archive_path.to_owned(),
            moved: plan.moved,
            kept: plan.kept,
            changed: false,
            dry_run,
            text: String::new(),
            archive_created: false,
            revision: note.revision().to_string(),
            archive_revision: archive.as_ref().map(|note| note.revision().to_string()),
        };
        if plan.moved == 0 {
            return Ok(receipt);
        }
        let (at, text) = append_moved(
            archive.as_ref().map_or("", |archive| archive.source()),
            &plan.text,
        );
        receipt.archive_created = archive.is_none();
        receipt.text = text.trim_start_matches(['\r', '\n']).to_owned();
        if dry_run {
            return Ok(receipt);
        }
        let archive_revision = match &archive {
            Some(archive) => self
                .edit_note_patches(
                    archive_path,
                    archive.revision(),
                    &[Patch {
                        start_byte: at,
                        end_byte: at,
                        replacement: text,
                    }],
                    reason,
                )?
                .note
                .revision()
                .to_string(),
            None => self.create_archive(archive_path, &text, reason)?,
        };
        let removals: Vec<Patch> = plan
            .removals
            .iter()
            .map(|(start, end)| Patch {
                start_byte: *start,
                end_byte: *end,
                replacement: String::new(),
            })
            .collect();
        let written = self
            .edit_note_patches(path, note.revision(), &removals, reason)
            .map_err(|error| {
                refused(
                    "tasks_copied_not_removed",
                    format!(
                        "the done tasks were added to {archive_path} but not removed from \
                         {path}: {error}. They are now in both notes and nothing is lost."
                    ),
                )
            })?;
        receipt.changed = true;
        receipt.revision = written.note.revision().to_string();
        receipt.archive_revision = Some(archive_revision);
        Ok(receipt)
    }

    /// Creates the note the done tasks go to, with its folders, through the
    /// batch journal; returns its revision.
    fn create_archive(
        &self,
        path: &str,
        text: &str,
        reason: Option<&str>,
    ) -> Result<String, VaultError> {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |since| since.as_nanos());
        let result = self.apply_batch(BatchRequest {
            batch_id: format!("done-tasks-{nanos}"),
            items: vec![BatchItem {
                item_id: "archive".into(),
                path: path.to_owned(),
                operation: BatchOperation::Create {
                    source: text.to_owned(),
                    create_folders: true,
                },
            }],
            reason: reason.map(str::to_owned),
            now: None,
            time_zone: None,
        })?;
        match result.items.first().map(|item| &item.outcome) {
            Some(BatchOutcome::Applied { .. }) => {
                Ok(Note::from_source(text.to_owned()).revision().to_string())
            }
            Some(BatchOutcome::Rejected {
                reason,
                related_path,
                ..
            }) => {
                let related = related_path
                    .as_ref()
                    .map_or_else(String::new, |related| format!(", see {related}"));
                Err(refused(
                    "not_created",
                    format!("{path} could not be created ({reason}{related}); nothing was written"),
                ))
            }
            _ => Err(refused(
                "not_created",
                format!("{path} could not be created; nothing was written"),
            )),
        }
    }
}
