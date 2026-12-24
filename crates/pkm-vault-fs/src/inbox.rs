//! The Inbox through the shared write path: capturing a note (the exact
//! bytes MCP `capture` has always written, planned by `pkm-inbox`), and
//! dealing with one: a property (one frontmatter byte patch), a move (a
//! previewed batch move that rewrites inbound links or refuses), the Trash,
//! or a combination. What a capture is and where a new one goes is decided
//! by `pkm-rules`. Every act is revision-checked and leaves every other byte
//! of every note it touches alone; a refused act writes nothing.

use std::path::Path;

use pkm_rules::{Done, DoneTo};
use serde::Serialize;

use crate::batch::{BatchItem, BatchOperation, BatchOutcome, BatchRequest};
use crate::{Vault, VaultError};

/// What one processing act did: where the capture is now, and whether it
/// is processed (the flag/replace/archive and task/move-into-note acts
/// process it; a plain move leaves it a capture at its new path).
#[derive(Debug, Serialize)]
pub struct ProcessedReceipt {
    pub path: String,
    pub revision: String,
    pub processed: bool,
    /// Where it waits when it went to the Trash.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trash_path: Option<String>,
}

/// The file name of a capture made at `now` (a resolved time): its local
/// minute. A time in UTC (`…Z`) does not say what the clock on the wall was,
/// so it is read in this system's zone; any other is in its own offset.
pub fn capture_name(now: &str) -> Result<String, VaultError> {
    capture_name_in(now, &jiff::tz::TimeZone::system())
}

fn capture_name_in(now: &str, zone: &jiff::tz::TimeZone) -> Result<String, VaultError> {
    let invalid = |message: String| VaultError::NoteType {
        item_id: "inbox".into(),
        code: "invalid_now",
        message,
    };
    let pieces = jiff::fmt::temporal::Pieces::parse(now)
        .map_err(|error| invalid(format!("now must be RFC 3339 with an offset: {error}")))?;
    let local = if matches!(
        pieces.offset(),
        Some(jiff::fmt::temporal::PiecesOffset::Zulu)
    ) {
        now.parse::<jiff::Timestamp>()
            .map_err(|error| invalid(error.to_string()))?
            .to_zoned_datetime(zone.clone())
            .datetime()
    } else {
        pieces.date().to_datetime(pieces.time().unwrap_or_default())
    };
    pkm_inbox::capture_file_name(&local.to_string())
        .ok_or_else(|| invalid("now has no year of four digits".into()))
}

impl Vault {
    /// Every note in the Inbox, grouped by source, newest first: the vault's
    /// own rule, or an unprocessed capture without one. Notes outside the
    /// read scope never appear.
    pub fn list_inbox(&self) -> Result<Vec<pkm_rules::InboxGroup>, VaultError> {
        Ok(pkm_rules::group(self.inbox_entries()?))
    }

    /// Where a capture goes and its text, by the vault's rule. Rules nobody
    /// can read must not cost the user a thought: it is then kept as in a
    /// vault without any, and the Inbox itself says what is wrong.
    pub fn plan_capture(
        &self,
        folder: Option<&str>,
        new: &pkm_rules::NewCapture<'_>,
    ) -> Result<pkm_rules::CapturePlan, VaultError> {
        let inbox = self.rules_or_none()?.inbox;
        pkm_rules::capture(&inbox, self.is_object_notebook()?, folder, new)
            .map_err(VaultError::Capture)
    }

    /// Creates one capture: `folder/YYYYMMDDHHmm.md` (see [`capture_name`];
    /// without a folder where the vault's rule says, else `Inbox`; created
    /// when missing) with `title`,
    /// its source, `created`, and `tags` when given, what the rule asks for,
    /// then the body — planned by [`Vault::plan_capture`], the same bytes
    /// MCP `capture` writes, through the batch create path. A name collision takes the next
    /// free name (` 2`, ` 3`, …); nothing is ever overwritten. `writable`
    /// is the host's permission: without it the capture is refused with
    /// `read_only` and nothing is written. This is a fresh user action,
    /// never a replay: a second capture in the same minute lands beside
    /// the first.
    pub fn capture_note(
        &self,
        folder: Option<&str>,
        title: &str,
        body: &str,
        source: &str,
        now: Option<&str>,
        tags: &[String],
    ) -> Result<crate::NoteReceipt, VaultError> {
        let now = crate::typed::resolve_now(now, None)?;
        let plan = self.plan_capture(
            folder,
            &pkm_rules::NewCapture {
                title,
                body,
                source,
                created: &now,
                tags,
            },
        )?;
        let name = capture_name(&now)?;
        let text = self.with_new_dates(plan.source, &now)?;
        self.create_numbered(
            &plan.folder,
            &name,
            &text,
            &now,
            "capture",
            &format!("capture from {source}"),
        )
    }

    /// Creates `folder/name.md`, or the next free name; never over a file.
    fn create_numbered(
        &self,
        folder: &str,
        name: &str,
        text: &str,
        now: &str,
        kind: &str,
        reason: &str,
    ) -> Result<crate::NoteReceipt, VaultError> {
        let mut number = 1usize;
        loop {
            let path = pkm_inbox::capture_path(folder, name, number);
            if pkm_core::portable::check_relative_path(&path).is_err() {
                return Err(VaultError::InvalidNotePath);
            }
            self.check_write(Path::new(&path))?;
            let hash = pkm_core::Note::from_source(format!("{path}\n{text}"))
                .revision()
                .to_string();
            let request = BatchRequest {
                batch_id: format!("{kind}-{}-{number}", &hash[..24.min(hash.len())]),
                items: vec![BatchItem {
                    item_id: kind.to_owned(),
                    path: path.clone(),
                    operation: BatchOperation::Create {
                        source: text.to_owned(),
                        create_folders: true,
                    },
                }],
                reason: Some(reason.to_owned()),
                now: Some(now.to_owned()),
                time_zone: None,
            };
            let result = self.apply_batch(request)?;
            let item = result
                .items
                .into_iter()
                .next()
                .ok_or(VaultError::InvalidBatch)?;
            match &item.outcome {
                BatchOutcome::Applied { revision, .. } => {
                    return Ok(crate::NoteReceipt {
                        path,
                        revision: revision.clone(),
                    });
                }
                BatchOutcome::Rejected { reason, .. }
                    if matches!(
                        reason.as_str(),
                        "exists" | "equivalent_exists" | "case_collision"
                    ) =>
                {
                    number += 1;
                    if number > 999 {
                        return Err(VaultError::InvalidNotePath);
                    }
                }
                BatchOutcome::Rejected { reason, .. } => {
                    return Err(VaultError::DailyRejected(format!(
                        "the note was not written: {reason}"
                    )));
                }
                BatchOutcome::Skipped { reason, .. } => {
                    return Err(VaultError::DailyRejected(format!(
                        "the note was not written: {reason}"
                    )));
                }
            }
        }
    }

    /// Deals with one capture at `path`, still at `expected_revision`.
    /// `done` does what the vault's own setting says (without one: adds
    /// `processed: true`). The named modes do one thing each: `flag` adds
    /// `processed: true`, `replace` sets `inbox: processed`, `move` moves it
    /// to `folder` (links rewritten, or nothing is written), `archive` moves
    /// it and then flags it, `trash` moves it to the Trash. A capture that
    /// stays in the vault gets its title as its file name on the way, links
    /// included (see [`Vault::finished_path`]). `writable`
    /// without it refuses with `read_only`.
    pub fn process_inbox_note(
        &self,
        path: &str,
        expected_revision: &str,
        mode: &str,
        folder: &str,
        writable: bool,
    ) -> Result<ProcessedReceipt, VaultError> {
        if !writable {
            return Err(VaultError::InboxReadOnly);
        }
        let own = mode == "done";
        let inbox = if own {
            self.rules()?.inbox
        } else {
            pkm_rules::InboxRules::default()
        };
        let done = Done::chosen(&inbox, mode, folder)
            .ok_or_else(|| VaultError::InvalidInboxMode(mode.to_owned()))?;
        let mut receipt = self.finish_capture(path, expected_revision, &done)?;
        receipt.processed |= own;
        Ok(receipt)
    }

    /// Does what `done` says. The property is planned before anything is
    /// written, so a note whose properties cannot be edited stays where it is.
    fn finish_capture(
        &self,
        path: &str,
        expected_revision: &str,
        done: &Done,
    ) -> Result<ProcessedReceipt, VaultError> {
        let before = self.read_note(path)?;
        if before.revision().to_string() != expected_revision {
            return Err(VaultError::NoteType {
                item_id: "inbox".into(),
                code: "conflict",
                message: format!(
                    "the capture changed: read it again (now at {})",
                    before.revision()
                ),
            });
        }
        let set: serde_json::Map<_, _> = done.property().into_iter().collect();
        let plan = |source: &str| {
            pkm_retrieval::metadata::edit_frontmatter(source, &set, &[]).map_err(|code| {
                VaultError::NoteType {
                    item_id: "inbox".into(),
                    code,
                    message: "the capture's properties could not be edited".into(),
                }
            })
        };
        plan(before.source())?;
        let mut path = path.to_owned();
        if done.to != DoneTo::Trash {
            let target = self.finished_path(&path, before.source(), done.folder().as_deref())?;
            if target != path {
                self.move_note_previewed(&path, expected_revision, &target)?;
                path = target;
            }
        }
        let mut note = self.read_note(&path)?;
        if let Some(edit) = plan(note.source())? {
            note = self
                .edit_note_with_reason(
                    &path,
                    note.revision(),
                    edit.start_byte..edit.end_byte,
                    &edit.replacement,
                    Some("Inbox: processed"),
                )?
                .note;
        }
        let mut receipt = ProcessedReceipt {
            path,
            revision: note.revision().to_string(),
            processed: !set.is_empty() || done.to == DoneTo::Trash,
            trash_path: None,
        };
        if done.to == DoneTo::Trash {
            match self.trash_note(&receipt.path, &receipt.revision) {
                Ok(trash_path) => receipt.trash_path = trash_path,
                Err(error) => {
                    // Not in the Trash: then not marked as dealt with either.
                    let all = 0..note.source().len();
                    let _ = self.edit_note(&receipt.path, note.revision(), all, before.source());
                    return Err(error);
                }
            }
        }
        Ok(receipt)
    }

    /// Where a finished capture goes: `folder`, or where it is, under its
    /// title when it still has the name it was captured with and the title
    /// gives one. A name in use gets a number, as links are by name anywhere
    /// in the vault.
    fn finished_path(
        &self,
        path: &str,
        source: &str,
        folder: Option<&str>,
    ) -> Result<String, VaultError> {
        let title = pkm_rules::NoteFacts::new(path, source).text("title");
        let name = pkm_inbox::title_file_name(&title).filter(|_| pkm_inbox::has_capture_name(path));
        let kept = folder.map_or_else(
            || path.to_owned(),
            |folder| pkm_inbox::move_target(path, folder),
        );
        let Some(name) = name else {
            return Ok(kept);
        };
        let place = kept.rsplit_once('/').map_or("", |(folder, _)| folder);
        for number in 1..=999 {
            let target = pkm_inbox::capture_path(place, &name, number);
            let file = target.rsplit('/').next().unwrap_or(&target);
            if self
                .equivalent_path_except(file.as_ref(), Some(path))?
                .is_none()
            {
                return Ok(target);
            }
        }
        Err(VaultError::InvalidNotePath)
    }

    /// Moves a note to the Trash at its revision; the place it waits in.
    fn trash_note(&self, path: &str, revision: &str) -> Result<Option<String>, VaultError> {
        let result = self.apply_batch(BatchRequest {
            batch_id: format!("inbox-trash-{}", crate::tasks::convert_batch_id()),
            items: vec![BatchItem {
                item_id: "inbox-trash".into(),
                path: path.to_owned(),
                operation: BatchOperation::Delete {
                    expected_revision: revision.to_owned(),
                },
            }],
            reason: Some("Inbox: to Trash".into()),
            now: None,
            time_zone: None,
        })?;
        match result.items.into_iter().next().map(|item| item.outcome) {
            Some(BatchOutcome::Applied { trash_path, .. }) => Ok(trash_path),
            Some(BatchOutcome::Rejected { reason, .. } | BatchOutcome::Skipped { reason, .. }) => {
                Err(VaultError::NoteType {
                    item_id: "inbox".into(),
                    code: "delete_refused",
                    message: format!("the capture was not moved to the Trash: {reason}"),
                })
            }
            None => Err(VaultError::InvalidBatch),
        }
    }

    /// Makes a task as a note of its own: the vault's Task type (or the
    /// built-in one), its fields as properties, and `under` below. A name in
    /// use gets a number.
    pub fn add_task_note(
        &self,
        text: &str,
        fields: &crate::AddTaskFields,
        now: Option<&str>,
    ) -> Result<crate::NoteReceipt, VaultError> {
        use pkm_retrieval::{task_api, task_objects};
        let now = crate::typed::resolve_now(now, None)?;
        let filter = self.task_filter()?;
        let bad = |message: String| VaultError::InvalidTaskText(message);
        let line = task_api::new_task_line(&task_api::NewTask {
            text,
            fields: &fields.fields,
            tags: &fields.tags,
            status: fields.status.as_deref(),
            filter: &filter,
            today: &self.local_today(Some(&now))?,
        })
        .map_err(|error| bad(error.message.unwrap_or(error.code)))?;
        let kind = self
            .object_types()
            .ok()
            .and_then(|types| types.get(task_objects::TASK_TYPE).cloned())
            .unwrap_or_else(task_objects::default_task_type);
        let template = self.read_template(&kind)?;
        let plan = task_objects::plan_convert(
            &line,
            0,
            line.len(),
            &filter,
            &kind,
            &template,
            crate::typed::local_time(&now)?,
            &self.list_paths()?,
        )
        .map_err(|code| bad(format!("the task cannot become a note: {code}")))?;
        let source = task_objects::with_body(plan.source, fields.under.as_deref().unwrap_or(""));
        let source = self.with_new_dates(source, &now)?;
        let (folder, name) = plan.path.rsplit_once('/').unwrap_or(("", &plan.path));
        let name = name.strip_suffix(".md").unwrap_or(name);
        self.create_numbered(folder, name, &source, &now, "task-note", "New task")
    }

    /// The previewed batch move every host uses: preview first (links
    /// planned); a refusal writes nothing. Returns the new path and the
    /// moved note's revision.
    fn move_note_previewed(
        &self,
        path: &str,
        expected_revision: &str,
        new_path: &str,
    ) -> Result<(String, String), VaultError> {
        let stamp = format!("inbox-move-{}", crate::tasks::convert_batch_id());
        // The folder is made when it is missing, as the settings promise.
        self.check_write(Path::new(new_path))?;
        if let Some(related) = self.new_note_folders(Path::new(new_path), true)? {
            return Err(VaultError::NoteType {
                item_id: "inbox".into(),
                code: "equivalent_folder_exists",
                message: format!("a folder named like this exists: {related}"),
            });
        }
        let request = |link_updates: Vec<crate::moves::LinkUpdate>| BatchRequest {
            batch_id: stamp.clone(),
            items: vec![BatchItem {
                item_id: "inbox-move".into(),
                path: path.to_owned(),
                operation: BatchOperation::Move {
                    expected_revision: expected_revision.to_owned(),
                    new_path: new_path.to_owned(),
                    link_updates,
                },
            }],
            reason: Some("Inbox: filed".into()),
            now: None,
            time_zone: None,
        };
        let preview = self.preview_batch(&request(Vec::new()))?;
        let item = preview
            .items
            .into_iter()
            .next()
            .ok_or(VaultError::InvalidBatch)?;
        let link_updates = match item.outcome {
            crate::batch::PreviewOutcome::WouldApply { link_updates, .. } => link_updates,
            crate::batch::PreviewOutcome::WouldSkip { reason, .. } => {
                return Err(VaultError::NoteType {
                    item_id: "inbox".into(),
                    code: "link_problems",
                    message: format!("the capture was not moved: {reason}"),
                });
            }
            crate::batch::PreviewOutcome::Rejected { reason, .. } => {
                return Err(VaultError::NoteType {
                    item_id: "inbox".into(),
                    code: "link_problems",
                    message: format!("the capture was not moved: {reason}"),
                });
            }
        };
        let result = self.apply_batch(request(link_updates))?;
        let item = result
            .items
            .into_iter()
            .next()
            .ok_or(VaultError::InvalidBatch)?;
        match &item.outcome {
            BatchOutcome::Applied { revision, .. } => Ok((new_path.to_owned(), revision.clone())),
            BatchOutcome::Rejected { reason, .. } => Err(VaultError::NoteType {
                item_id: "inbox".into(),
                code: "move_refused",
                message: format!("the capture was not moved: {reason}"),
            }),
            BatchOutcome::Skipped { reason, .. } => Err(VaultError::DailyRejected(format!(
                "the capture was not moved: {reason}"
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_capture_is_named_by_the_clock_on_the_wall() {
        let prague = jiff::tz::TimeZone::get("Europe/Prague").unwrap();
        for (now, name) in [
            ("2026-12-24T09:05:59+01:00", "202612240905"),
            ("2026-12-24T09:05:59-08:00", "202612240905"),
            ("2026-07-01T00:00:00+02:00[Europe/Prague]", "202607010000"),
            // Only the moment is known: the zone says what the clock showed.
            ("2026-12-31T23:30:00Z", "202701010030"),
        ] {
            assert_eq!(capture_name_in(now, &prague).unwrap(), name, "{now}");
        }
        assert_eq!(
            capture_name_in("yesterday", &prague).unwrap_err().code(),
            "invalid_now"
        );
    }
}
