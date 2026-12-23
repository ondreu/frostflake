//! The Inbox through the shared write path: capturing a note (the exact
//! bytes MCP `capture` has always written, planned by `pkm-inbox`), and
//! processing one capture — flag / replace (one frontmatter byte patch),
//! move (a previewed batch move that rewrites inbound links or refuses),
//! turn into a task (the existing `add_task` append), move into a note
//! (one append patch), archive (move, then flag). Every act is
//! revision-checked and leaves every other byte of every note it touches
//! alone; a refused act writes nothing.

use std::path::Path;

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
}

/// One capture of the Inbox listing: where it is, where it came from,
/// when it was captured, and its preview line.
#[derive(Debug, Serialize)]
pub struct InboxEntry {
    pub path: String,
    pub source: String,
    pub created: String,
    pub preview: String,
}

/// The captures grouped by source, newest first inside each group and
/// groups ordered by their newest note — the same order the Inbox view
/// shows, from the same core definition (`pkm_inbox::capture_source`),
/// so an MCP client and the app can never disagree about the list.
#[derive(Debug, Serialize)]
pub struct InboxGroup {
    pub source: String,
    pub notes: Vec<InboxEntry>,
}

impl Vault {
    /// Every unprocessed capture in the vault, grouped by source,
    /// newest first. Reads each note's frontmatter through the shared
    /// core; notes outside the read scope never appear.
    pub fn list_inbox(&self) -> Result<Vec<InboxGroup>, VaultError> {
        let mut by_source: std::collections::BTreeMap<String, Vec<InboxEntry>> =
            std::collections::BTreeMap::new();
        for path in self.list_paths()? {
            if !path.to_ascii_lowercase().ends_with(".md") {
                continue;
            }
            let note = match self.read_note(&path) {
                Ok(note) => note,
                Err(_) => continue,
            };
            let Some(block) = pkm_retrieval::metadata::frontmatter(note.source()) else {
                continue;
            };
            let Some(serde_json::Value::Object(fields)) = block.value else {
                continue;
            };
            let properties: Vec<(String, String)> = fields
                .iter()
                .map(|(key, value)| {
                    let text = match value {
                        serde_json::Value::String(text) => text.clone(),
                        serde_json::Value::Bool(flag) => flag.to_string(),
                        serde_json::Value::Number(number) => number.to_string(),
                        _ => String::new(),
                    };
                    (key.clone(), text)
                })
                .collect();
            let source = if fields.get("type").and_then(serde_json::Value::as_str)
                == Some("Inbox item")
                && fields.get("processed").and_then(serde_json::Value::as_bool) != Some(true)
                && path.starts_with("Inbox/")
            {
                fields
                    .get("source")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("capture")
                    .to_owned()
            } else if let Some(source) = pkm_inbox::capture_source(&properties) {
                source
            } else {
                continue;
            };
            let created = properties
                .iter()
                .find(|(key, _)| key == "created")
                .map(|(_, value)| value.clone())
                .unwrap_or_default();
            let preview = pkm_inbox::plan_turn_into_task(note.source()).unwrap_or_default();
            by_source
                .entry(source.clone())
                .or_default()
                .push(InboxEntry {
                    path: path.clone(),
                    source,
                    created,
                    preview,
                });
        }
        let mut groups: Vec<InboxGroup> = by_source
            .into_iter()
            .map(|(source, mut notes)| {
                notes.sort_by(|a, b| b.created.cmp(&a.created).then_with(|| b.path.cmp(&a.path)));
                InboxGroup { source, notes }
            })
            .collect();
        groups.sort_by(|a, b| {
            let newest_a = a.notes.first().map_or("", |note| note.created.as_str());
            let newest_b = b.notes.first().map_or("", |note| note.created.as_str());
            newest_b.cmp(newest_a).then_with(|| a.source.cmp(&b.source))
        });
        Ok(groups)
    }

    /// Creates one capture: `folder/title.md` (folder default `Inbox`,
    /// created when missing) with frontmatter `title`, `inbox: <source>`,
    /// `created`, and `tags` when given, then the body — planned by
    /// `pkm_inbox::render_capture`, the same bytes MCP `capture` writes,
    /// through the batch create path. A name collision takes the next
    /// free name (` 2`, ` 3`, …); nothing is ever overwritten. `writable`
    /// is the host's permission: without it the capture is refused with
    /// `read_only` and nothing is written. This is a fresh user action,
    /// never a replay: a second capture of the same title lands beside
    /// the first.
    pub fn capture_note(
        &self,
        folder: &str,
        title: &str,
        body: &str,
        source: &str,
        now: Option<&str>,
        tags: &[String],
    ) -> Result<crate::NoteReceipt, VaultError> {
        let now = crate::typed::resolve_now(now, None)?;
        let text = pkm_inbox::render_capture(title, body, source, &now, tags)
            .map_err(VaultError::Capture)?;
        let name = pkm_inbox::capture_file_name(title);
        let notebook = self.notebook_kind()?;
        let (folder, text) = if notebook == pkm_objects::notebook::NotebookKind::Objects {
            ("Inbox", pkm_objects::notebook::object_capture(&text))
        } else {
            (folder.trim().trim_matches('/'), text)
        };
        let text = self.with_new_dates(text, &now)?;
        let mut number = 1usize;
        loop {
            let path = pkm_inbox::capture_path(folder, &name, number);
            if pkm_core::portable::check_relative_path(&path).is_err() {
                return Err(VaultError::InvalidNotePath);
            }
            self.check_write(Path::new(&path))?;
            let hash = pkm_core::Note::from_source(format!("{path}\n{text}"))
                .revision()
                .to_string();
            let request = BatchRequest {
                batch_id: format!("capture-{}-{number}", &hash[..24.min(hash.len())]),
                items: vec![BatchItem {
                    item_id: "capture".into(),
                    path: path.clone(),
                    operation: BatchOperation::Create {
                        source: text.clone(),
                        create_folders: true,
                    },
                }],
                reason: Some(format!("capture from {source}")),
                now: Some(now.clone()),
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
                        "the capture was not written: {reason}"
                    )));
                }
                BatchOutcome::Skipped { reason, .. } => {
                    return Err(VaultError::DailyRejected(format!(
                        "the capture was not written: {reason}"
                    )));
                }
            }
        }
    }

    /// Processes one capture at `path`, still at `expected_revision`:
    /// `flag` adds `processed: true`, `replace` sets `inbox: processed`,
    /// `move` moves it to `folder` (links rewritten, or the move refuses
    /// with `links_changed`/`link_problems` and nothing is written),
    /// `archive` moves it to `folder` and only then flags it. The front
    /// matter edits are the core's planned byte patches; the move is the
    /// previewed-then-applied batch move every host already uses.
    /// `writable` without it refuses with `read_only`.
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
        let plan = pkm_inbox::plan_process(mode, path, folder);
        match plan {
            pkm_inbox::ProcessPlan::Flag | pkm_inbox::ProcessPlan::Replace => {
                let edit = if matches!(plan, pkm_inbox::ProcessPlan::Flag) {
                    serde_json::json!({ "set": { "processed": true } })
                } else {
                    serde_json::json!({ "set": { "inbox": "processed" } })
                };
                let request = edit.to_string();
                let current = self.read_note(path)?;
                if current.revision().to_string() != expected_revision {
                    return Err(VaultError::NoteType {
                        item_id: "inbox".into(),
                        code: "conflict",
                        message: format!(
                            "the capture changed: read it again (now at {})",
                            current.revision()
                        ),
                    });
                }
                let patch =
                    pkm_retrieval::metadata::frontmatter_edit_json(current.source(), &request)
                        .map_err(|code| VaultError::NoteType {
                            item_id: "inbox".into(),
                            code,
                            message: "the capture frontmatter could not be edited".into(),
                        })?;
                let patch: serde_json::Value =
                    serde_json::from_str(&patch).map_err(|_| VaultError::InvalidBatch)?;
                let patches = parse_patch_list(&patch)?;
                let edited = self.edit_note_patches(
                    path,
                    current.revision(),
                    &patches,
                    Some("Inbox: processed"),
                )?;
                Ok(ProcessedReceipt {
                    path: path.to_owned(),
                    revision: edited.note.revision().to_string(),
                    processed: true,
                })
            }
            pkm_inbox::ProcessPlan::Move(new_path) => {
                let moved = self.move_note_previewed(path, expected_revision, &new_path)?;
                Ok(ProcessedReceipt {
                    path: new_path,
                    revision: moved.1,
                    processed: false,
                })
            }
            pkm_inbox::ProcessPlan::Archive(new_path) => {
                self.move_note_previewed(path, expected_revision, &new_path)?;
                let current = self.read_note(&new_path)?;
                let patch = pkm_retrieval::metadata::frontmatter_edit_json(
                    current.source(),
                    "{\"set\":{\"processed\":true}}",
                )
                .map_err(|code| VaultError::NoteType {
                    item_id: "inbox".into(),
                    code,
                    message: "the capture frontmatter could not be edited".into(),
                })?;
                let patch: serde_json::Value =
                    serde_json::from_str(&patch).map_err(|_| VaultError::InvalidBatch)?;
                let patches = parse_patch_list(&patch)?;
                let edited = self.edit_note_patches(
                    &new_path,
                    current.revision(),
                    &patches,
                    Some("Inbox: archived"),
                )?;
                Ok(ProcessedReceipt {
                    path: new_path,
                    revision: edited.note.revision().to_string(),
                    processed: true,
                })
            }
            pkm_inbox::ProcessPlan::Invalid => Err(VaultError::InvalidInboxMode(mode.to_owned())),
        }
    }

    /// Turns one capture into a task: composes the task text from the
    /// capture's first body line (planned by `pkm_inbox`), appends it
    /// through [`Vault::add_task`] (today's daily note, or `target`),
    /// and only then flags the capture processed. A capture with no
    /// usable line refuses with `empty_capture_body` and nothing is
    /// written anywhere. `daily_settings` is the caller's effective
    /// daily settings (see [`Vault::add_task`]); the app UI always
    /// passes them so the task lands where the Daily view shows it.
    pub fn turn_capture_into_task(
        &self,
        path: &str,
        expected_revision: &str,
        target: Option<&str>,
        now: Option<&str>,
        writable: bool,
        daily_settings: Option<&pkm_daily::DailySettings>,
    ) -> Result<ProcessedReceipt, VaultError> {
        if !writable {
            return Err(VaultError::InboxReadOnly);
        }
        let current = self.read_note(path)?;
        if current.revision().to_string() != expected_revision {
            return Err(VaultError::NoteType {
                item_id: "inbox".into(),
                code: "conflict",
                message: format!(
                    "the capture changed: read it again (now at {})",
                    current.revision()
                ),
            });
        }
        let text = pkm_inbox::plan_turn_into_task(current.source())
            .map_err(|_| VaultError::EmptyCaptureBody)?;
        self.add_task(&text, target, now, writable, daily_settings)?;
        self.flag_capture(path)?;
        let after = self.read_note(path)?;
        Ok(ProcessedReceipt {
            path: path.to_owned(),
            revision: after.revision().to_string(),
            processed: true,
        })
    }

    /// Moves one capture's body into an existing note: appends the body
    /// (frontmatter stripped) to the end of `target_path` as one
    /// append patch at the target's current revision, and only then
    /// flags the capture processed. A stale target refuses with a
    /// conflict and the capture stays unprocessed.
    pub fn move_capture_into_note(
        &self,
        path: &str,
        expected_revision: &str,
        target_path: &str,
        writable: bool,
    ) -> Result<ProcessedReceipt, VaultError> {
        if !writable {
            return Err(VaultError::InboxReadOnly);
        }
        let current = self.read_note(path)?;
        if current.revision().to_string() != expected_revision {
            return Err(VaultError::NoteType {
                item_id: "inbox".into(),
                code: "conflict",
                message: format!(
                    "the capture changed: read it again (now at {})",
                    current.revision()
                ),
            });
        }
        if pkm_inbox::body_of(current.source()).trim().is_empty() {
            return Err(VaultError::EmptyCaptureBody);
        }
        let target = self.read_note(target_path)?;
        let append = pkm_inbox::plan_move_into_note(target_path, target.source(), current.source())
            .map_err(VaultError::Capture)?;
        self.edit_note_with_reason(
            target_path,
            target.revision(),
            append.start_byte..append.end_byte,
            &append.replacement,
            Some("Inbox: capture moved in"),
        )?;
        self.flag_capture(path)?;
        let after = self.read_note(path)?;
        Ok(ProcessedReceipt {
            path: path.to_owned(),
            revision: after.revision().to_string(),
            processed: true,
        })
    }

    /// Flags one capture processed (the flag-mode edit), revision-checked
    /// against its current bytes.
    fn flag_capture(&self, path: &str) -> Result<(), VaultError> {
        let current = self.read_note(path)?;
        let patch = pkm_retrieval::metadata::frontmatter_edit_json(
            current.source(),
            "{\"set\":{\"processed\":true}}",
        )
        .map_err(|code| VaultError::NoteType {
            item_id: "inbox".into(),
            code,
            message: "the capture frontmatter could not be edited".into(),
        })?;
        let patch: serde_json::Value =
            serde_json::from_str(&patch).map_err(|_| VaultError::InvalidBatch)?;
        let patches = parse_patch_list(&patch)?;
        self.edit_note_patches(path, current.revision(), &patches, Some("Inbox: processed"))?;
        Ok(())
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
        let stamp = format!(
            "inbox-move-{}",
            &pkm_core::Note::from_source(format!("{path}\n{new_path}\n{expected_revision}"))
                .revision()
                .to_string()[..24]
        );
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

/// The core's frontmatter-edit JSON (one patch or a list) as the typed
/// patches `edit_note_patches` applies.
fn parse_patch_list(
    value: &serde_json::Value,
) -> Result<Vec<pkm_core::transaction::Patch>, VaultError> {
    let one = |value: &serde_json::Value| -> Result<pkm_core::transaction::Patch, VaultError> {
        let start = value
            .get("start_byte")
            .and_then(serde_json::Value::as_u64)
            .ok_or(VaultError::InvalidBatch)? as usize;
        let end = value
            .get("end_byte")
            .and_then(serde_json::Value::as_u64)
            .ok_or(VaultError::InvalidBatch)? as usize;
        let replacement = value
            .get("replacement")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_owned();
        Ok(pkm_core::transaction::Patch {
            start_byte: start,
            end_byte: end,
            replacement,
        })
    };
    match value {
        serde_json::Value::Array(items) => items.iter().map(one).collect(),
        other => Ok(vec![one(other)?]),
    }
}
