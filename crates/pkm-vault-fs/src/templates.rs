//! Vault templates: listing the templates folder, creating a note from a
//! template, and inserting one into an existing note — all through the
//! shared core planner and write path, so desktop, web, and MCP agree
//! byte for byte.

use std::io;

use pkm_core::Revision;
use serde::Serialize;

use crate::{Vault, VaultError, typed::local_time};

/// What an insert plan reports: the patches against the noted revision and
/// the final caret byte.
#[derive(Debug, Serialize)]
pub struct TemplateInsertPlan {
    pub revision: String,
    pub patches: Vec<pkm_core::transaction::Patch>,
    pub cursor_byte: usize,
}

/// One template note in the templates folder.
#[derive(Debug, Serialize)]
pub struct TemplateEntry {
    /// Vault-relative path, e.g. `Templates/Person.md`.
    pub path: String,
    /// File name without the `.md` extension.
    pub name: String,
}

/// The templates a vault offers: the detected templates folder (Obsidian
/// core Templates, then Templater) when configured, else a root
/// `Templates/` folder when one exists. Notes directly in that folder,
/// sorted by path. An unconfigured vault lists `templates_folder: null`
/// with whatever a root `Templates/` holds (usually nothing).
#[derive(Debug, Serialize)]
pub struct TemplateList {
    pub templates_folder: Option<String>,
    pub templates: Vec<TemplateEntry>,
}

/// What creating from a template reports (the UI and MCP share the shape).
#[derive(Debug, Serialize)]
pub struct TemplateCreateReceipt {
    pub path: String,
    pub revision: String,
    /// Byte offset of `{{cursor}}` in the created note, when written.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor_byte: Option<usize>,
}

/// One insert-template write: the target, the template, the range to
/// replace, the revision it was planned against, and its render time.
pub struct TemplateInsert<'a> {
    pub path: &'a str,
    pub template_path: &'a str,
    pub expected_revision: Revision,
    pub at_byte: usize,
    pub replace_len: usize,
    pub now: &'a str,
    pub reason: Option<&'a str>,
}

/// What inserting a template reports.
#[derive(Debug, Serialize)]
pub struct TemplateInsertReceipt {
    pub path: String,
    pub revision: String,
    /// Final caret byte after the insert.
    pub cursor_byte: usize,
}

fn template_error(code: &'static str, message: impl Into<String>) -> VaultError {
    VaultError::NoteType {
        item_id: "template".to_owned(),
        code,
        message: message.into(),
    }
}

/// The note title a template renders with: the file name without `.md`, or
/// the running head when the note opens with one.
fn note_title(source: &str, path: &str) -> String {
    for line in source.lines() {
        let line = line.trim();
        if let Some(heading) = line.strip_prefix("# ") {
            let heading = heading.trim();
            if !heading.is_empty() {
                return heading.to_owned();
            }
        }
        if !line.is_empty() && line != "---" {
            break;
        }
    }
    path.rsplit('/')
        .next()
        .unwrap_or(path)
        .strip_suffix(".md")
        .unwrap_or(path)
        .to_owned()
}

/// The frontmatter `type` of a note, for `{{type}}` (empty when unset or
/// unreadable).
fn note_type(source: &str) -> String {
    let Some(frontmatter) = pkm_retrieval::metadata::frontmatter(source) else {
        return String::new();
    };
    frontmatter
        .value
        .as_ref()
        .and_then(|value| value.get("type"))
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .to_owned()
}

impl Vault {
    /// Lists the template notes of the vault's templates folder (see
    /// [`TemplateList`]). Read-only; respects the read scope.
    pub fn list_templates(&self) -> Result<TemplateList, VaultError> {
        let folder = self.detect_conventions().templates_folder;
        let (reported, listed) = match folder {
            Some(folder) => (Some(folder.clone()), Some(folder)),
            None => (None, Some("Templates".to_owned())),
        };
        let Some(folder) = listed else {
            return Ok(TemplateList {
                templates_folder: reported,
                templates: Vec::new(),
            });
        };
        if !self.daily_folder_exists(&folder)? {
            return Ok(TemplateList {
                templates_folder: reported,
                templates: Vec::new(),
            });
        }
        let mut templates = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let page = self.list_notes_tagged(
                &folder,
                crate::ListKind::Notes,
                &[],
                pkm_retrieval::metadata::TagMatch::Exact,
                cursor.as_deref(),
                crate::MAX_LIST_LIMIT,
            )?;
            for entry in page.entries {
                if let crate::ListEntry::Note { path, .. } = entry {
                    let name = path
                        .rsplit('/')
                        .next()
                        .unwrap_or(&path)
                        .strip_suffix(".md")
                        .or_else(|| path.rsplit('/').next().unwrap_or(&path).strip_suffix(".MD"))
                        .unwrap_or(&path)
                        .to_owned();
                    templates.push(TemplateEntry { path, name });
                }
            }
            match page.next_cursor {
                Some(next) => cursor = Some(next),
                None => break,
            }
        }
        templates.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(TemplateList {
            templates_folder: reported,
            templates,
        })
    }

    /// Reads one template note by vault path, with the daily-note refusals
    /// (`template_missing`, `template_folder_missing`).
    fn template_source(&self, template_path: &str) -> Result<String, VaultError> {
        let parent = template_path.rsplit_once('/').map_or("", |(p, _)| p);
        if !self.daily_folder_exists(parent)? {
            return Err(VaultError::Daily(
                pkm_daily::DailyError::TemplateFolderMissing(parent.to_owned()),
            ));
        }
        match self.read_note(template_path) {
            Ok(note) => Ok(note.into_source()),
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => {
                Err(VaultError::Daily(
                    pkm_daily::DailyError::TemplateFileMissing(template_path.to_owned()),
                ))
            }
            Err(VaultError::NotRegularFile) => Err(VaultError::Daily(
                pkm_daily::DailyError::TemplateFileMissing(template_path.to_owned()),
            )),
            Err(error) => Err(error),
        }
    }

    /// Creates a note from `template_path` through the shared planner and
    /// batch write path (the same bytes as the desktop dialog). `now` is a
    /// resolved RFC 3339 time. Returns the receipt with the caret offset.
    pub fn create_from_template(
        &self,
        title: &str,
        folder: Option<&str>,
        body: &str,
        template_path: &str,
        now: &str,
    ) -> Result<TemplateCreateReceipt, VaultError> {
        let plan = self.plan_template_note(title, folder, body, template_path, "", now)?;
        let length = plan.source.len();
        let source = self.with_new_dates(plan.source, now)?;
        // The dates go into the frontmatter, before any cursor.
        let cursor_byte = plan.cursor_byte.map(|byte| byte + source.len() - length);
        let stamp = format!(
            "template-{}-{}",
            crate::batch::batch_fingerprint(&(title, folder, body, template_path, now))?,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        );
        let request = crate::batch::BatchRequest {
            batch_id: stamp.clone(),
            items: vec![crate::batch::BatchItem {
                item_id: "note".into(),
                path: plan.path.clone(),
                operation: crate::batch::BatchOperation::Create {
                    source,
                    create_folders: true,
                },
            }],
            reason: Some("New note from template".into()),
            now: Some(now.to_owned()),
            time_zone: None,
        };
        let result = self.apply_batch_with_fingerprint(request, &stamp)?;
        let item = result
            .items
            .into_iter()
            .next()
            .ok_or(VaultError::InvalidBatch)?;
        match item.outcome {
            crate::batch::BatchOutcome::Applied { revision, .. } => Ok(TemplateCreateReceipt {
                path: plan.path,
                revision,
                cursor_byte,
            }),
            crate::batch::BatchOutcome::Rejected {
                reason,
                related_path,
                ..
            } => {
                let code: &'static str = if reason == "equivalent_exists"
                    && related_path.as_deref() == Some(plan.path.as_str())
                {
                    "exists"
                } else {
                    match reason.as_str() {
                        "exists" => "exists",
                        "equivalent_exists" => "equivalent_exists",
                        "equivalent_folder_exists" => "equivalent_folder_exists",
                        "case_collision" => "exists",
                        "out_of_scope" => "out_of_scope",
                        "unportable_path" | "invalid_note_path" => "unsafe_path",
                        _ => "not_created",
                    }
                };
                Err(template_error(
                    code,
                    format!("the note was not created: {reason}"),
                ))
            }
            crate::batch::BatchOutcome::Skipped { reason, .. } => Err(template_error(
                "not_created",
                format!("the note was not created: {reason}"),
            )),
        }
    }

    /// Plans inserting `template_path` into the note at `path`, replacing
    /// `at_byte..at_byte + replace_len` (the whole note's end by default at
    /// the callers that omit a range). Nothing is written. The plan carries
    /// the patches and the final caret byte.
    pub fn plan_insert_template(
        &self,
        path: &str,
        template_path: &str,
        at_byte: usize,
        replace_len: usize,
        now: &str,
    ) -> Result<crate::TemplateInsertPlan, VaultError> {
        let note = self.read_note(path)?;
        let source = note.source();
        let revision = note.revision();
        let template = self.template_source(template_path)?;
        let clock = local_time(now)?;
        let date = format!("{:04}-{:02}-{:02}", clock.year, clock.month, clock.day);
        let time = format!("{:02}:{:02}", clock.hour, clock.minute);
        let title = note_title(source, path);
        let kind = note_type(source);
        let rendered = pkm_daily::render_note(&template, &title, &kind, &time, &date)
            .map_err(VaultError::Daily)?;
        let plan = pkm_daily::plan_insert_template(source, &rendered, at_byte, replace_len)
            .map_err(VaultError::Daily)?;
        Ok(crate::TemplateInsertPlan {
            revision: revision.to_string(),
            patches: plan
                .patches
                .into_iter()
                .map(|patch| pkm_core::transaction::Patch {
                    start_byte: patch.start_byte,
                    end_byte: patch.end_byte,
                    replacement: patch.replacement,
                })
                .collect(),
            cursor_byte: plan.cursor_byte,
        })
    }

    /// Inserts `template_path` into the note at `path` as one
    /// revision-checked write (an `edit_note_patches` of the planned
    /// patches). A stale `expected_revision` writes nothing.
    pub fn insert_template(
        &self,
        request: TemplateInsert,
    ) -> Result<TemplateInsertReceipt, VaultError> {
        let TemplateInsert {
            path,
            template_path,
            expected_revision,
            at_byte,
            replace_len,
            now,
            reason,
        } = request;
        let plan = self.plan_insert_template(path, template_path, at_byte, replace_len, now)?;
        if plan.revision != expected_revision.to_string() {
            return Err(VaultError::NoteType {
                item_id: "template".to_owned(),
                code: "conflict",
                message: format!("the note changed; current revision is {}", plan.revision),
            });
        }
        let receipt = self.edit_note_patches(path, expected_revision, &plan.patches, reason)?;
        Ok(TemplateInsertReceipt {
            path: path.to_owned(),
            revision: receipt.note.revision().to_string(),
            cursor_byte: receipt.saved_at(plan.cursor_byte),
        })
    }
}
