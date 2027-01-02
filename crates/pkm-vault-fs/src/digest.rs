//! Change digests, link suggestions, past-batch narration, batch undo, and
//! the weekly review: reads and plans over the vault the hosts share, so
//! MCP, desktop, and web all answer the same way. Writes never go through
//! this module directly: every change is planned here and applied through
//! the batch journal (`apply_batch`), which previews, audits, and records
//! it. Undo restores the exact bytes a batch replaced and refuses — with a
//! typed error, never a partial write — when a note moved on since.

#![allow(clippy::result_large_err)]

use std::collections::{BTreeMap, HashSet};
use std::io;
use std::path::Path;

use pkm_core::Revision;
use pkm_core::blocks::{BlockKind, blocks};
use pkm_core::tasks_query::QueryTask;
use pkm_retrieval::link_update::target_span;
use pkm_retrieval::links::LinkResolver;
use pkm_retrieval::metadata::{self, LinkKind, Task, TaskChanges, TaskEdit, TaskField};
use pkm_retrieval::task_api::{note_tasks, query_task};
use pkm_retrieval::task_objects::plan_object_update;
use serde::Serialize;

use crate::audit::{AuditPhase, AuditRecord};
use crate::batch::{BatchItem, BatchOperation, BatchOutcome, inspected_batch_bytes};
use crate::search::{fold, visit_notes};
use crate::{Vault, VaultError};

/// Changes per `changes_since` page at most; the caller pages with `cursor`.
pub const MAX_CHANGE_LIMIT: usize = 100;
/// Suggestions per `suggest_links` result at most.
pub const MAX_SUGGEST_LIMIT: usize = 50;
/// Tasks listed per weekly-review bucket at most; longer ranges report
/// `truncated: true` instead of returning an unbounded digest.
pub const MAX_REVIEW_TASKS: usize = 100;

/// The kind of change one `changes_since` entry reports.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeKind {
    Created,
    Edited,
    Moved,
    Deleted,
}

/// One note that changed since the digest point.
#[derive(Debug, Serialize)]
pub struct ChangeEntry {
    pub path: String,
    pub kind: ChangeKind,
    /// The note's revision now, or the revision it had when it was deleted.
    pub revision: String,
    /// The first revision after the digest point when one is known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_revision: Option<String>,
    /// Writing device when a history source or the audit log knows one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device: Option<String>,
    /// When the change was recorded, milliseconds since the Unix epoch;
    /// absent for filesystem-only evidence (created/edited from stamps).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time_ms: Option<u64>,
    /// Where the note moved from, for `moved` entries.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_path: Option<String>,
    /// Where the note moved to, for `moved` entries.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to_path: Option<String>,
}

impl ChangeEntry {
    fn kind_name(&self) -> &'static str {
        match self.kind {
            ChangeKind::Created => "created",
            ChangeKind::Edited => "edited",
            ChangeKind::Moved => "moved",
            ChangeKind::Deleted => "deleted",
        }
    }
}

/// A page of `changes_since`. The cursor names a position (path plus kind);
/// entries added or removed meanwhile do not expire it.
#[derive(Debug, Serialize)]
pub struct ChangePage {
    pub changes: Vec<ChangeEntry>,
    pub next_cursor: Option<String>,
    /// True when a history source or the audit log was unavailable, so the
    /// digest may miss moves and deletes it could not see.
    pub partial: bool,
}

/// One unlinked mention found by `suggest_links`.
#[derive(Debug, Serialize)]
pub struct LinkSuggestion {
    /// The note whose text mentions the candidate without linking it.
    pub path: String,
    /// The candidate note the mention would link to.
    pub candidate: String,
    /// The matched title or alias text as written in the mention.
    pub mention: String,
    /// `title` or `alias`: which form matched.
    pub matched_on: String,
    pub start_byte: usize,
    pub end_byte: usize,
    /// 0.0-1.0: exact note title 1.0, file-name title 0.9, exact alias 0.8,
    /// folded (case/diacritic-insensitive) match 0.6.
    pub score: f64,
}

/// One item of a past batch, as `explain_change` narrates it.
#[derive(Debug, Serialize)]
pub struct ExplainedItem {
    pub item_id: String,
    pub path: String,
    pub kind: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after_revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_byte: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_byte: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub removed_bytes: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inserted_bytes: Option<usize>,
}

/// What one past batch did, from its journal and the audit log.
#[derive(Debug, Serialize)]
pub struct BatchExplanation {
    pub batch_id: String,
    pub items: Vec<ExplainedItem>,
    /// Whose writes these were, from the audit records.
    pub clients: Vec<String>,
    /// When the first write was recorded, milliseconds since the Unix epoch.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_time_ms: Option<u64>,
    /// True when no audit record names this batch (the writes were not
    /// audited, or the log is unavailable): reasons and ranges may be empty.
    pub audit_available: bool,
}

/// The plan `undo_batch` applies (or, with `dry_run`, only reports). The
/// plan names the batch it reverses and the restore edit of every item;
/// applying it needs the caller's `confirm` to be true. Refusals are typed:
/// `undo_not_found`, `undo_conflict` (a note changed since, named in the
/// error message), and `not_undoable` (the batch changed files this host
/// cannot restore byte-exactly).
#[derive(Debug, Serialize)]
pub struct UndoPlan {
    pub batch_id: String,
    /// The batch id the undo itself will be applied under (fresh unless the
    /// caller gave one).
    pub undo_batch_id: String,
    pub dry_run: bool,
    /// One entry per restored note: the path and the revisions involved.
    pub items: Vec<UndoItem>,
    /// True when the batch also changed files outside this host's restore
    /// path (a move's link updates elsewhere, a tag rename): undo still
    /// restores the item notes, and reports these paths.
    pub other_changed_paths: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct UndoItem {
    pub item_id: String,
    pub path: String,
    pub kind: String,
    /// The revision the note must still be at when the undo applies
    /// (empty for a re-create, where the note must still be absent).
    pub expected_revision: String,
    /// The revision the note returns to.
    pub restore_revision: String,
    /// `create` (remove the note), `edit` (restore its bytes), or `delete`
    /// (re-create it). A delete whose file still waits in the trash is
    /// restored by moving that file back, and names its trash path.
    /// `move` (bring a trashed file back to its original path).
    pub action: String,
    /// A delete undo that moves the trashed file back names where the
    /// file waited; absent for every other action.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trash_path: Option<String>,
}

/// The weekly review digest: tasks by bucket, notes touched in the range,
/// and the inbox count. All ranges are `YYYY-MM-DD`; `today` resolves
/// `overdue`, `upcoming`, and the default range.
#[derive(Debug, Serialize)]
pub struct WeeklyReview {
    pub range_start: String,
    pub range_end: String,
    pub today: String,
    pub done: Vec<ReviewTask>,
    pub overdue: Vec<ReviewTask>,
    pub upcoming: Vec<ReviewTask>,
    pub created: Vec<ChangeEntry>,
    pub edited: Vec<ChangeEntry>,
    pub inbox_count: usize,
    pub truncated: bool,
}

/// A task hit in a weekly review, with the note it lives in.
#[derive(Debug, Serialize)]
pub struct ReviewTask {
    pub path: String,
    pub revision: String,
    #[serde(flatten)]
    pub task: Task,
}

/// What `complete_task` did to one line.
#[derive(Debug, Serialize)]
pub struct CompleteTaskReceipt {
    pub path: String,
    pub revision: String,
    pub line: usize,
    pub start_byte: usize,
    pub end_byte: usize,
    /// The new line in full (without its line ending).
    pub replacement: String,
    /// The status the line now has.
    pub status: String,
    /// The due date the line now carries, when it has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due: Option<String>,
    /// The next occurrence's line, when completing a recurring task
    /// spawned one after this line (same text as written).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_line: Option<String>,
    /// Reopening left the next occurrence in the note: it is not as it was
    /// written, or not under this line.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub next_kept: bool,
}

/// The inspected form of one journaled batch (see `inspected_batch_bytes`).
pub struct InspectedBatchBytes {
    pub batch_id: String,
    pub items: Vec<crate::batch::InspectedItem>,
    pub has_request: bool,
}

/// What `complete_task` does to the addressed line.
#[derive(Clone, Debug)]
pub enum TaskAction {
    /// Mark done (with the planner's completion field).
    Done,
    /// Reopen (removing a completion field the planner added).
    Open,
    /// Set the due date (in the line's own form).
    Reschedule { date: String },
}

/// Parses a `YYYY-MM-DD` date that is a real calendar date.
fn valid_date(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    if bytes.len() != 10
        || !bytes.iter().enumerate().all(|(index, byte)| match index {
            4 | 7 => *byte == b'-',
            _ => byte.is_ascii_digit(),
        })
    {
        return None;
    }
    let (year, month, day) = (
        value[..4].parse::<i32>().ok()?,
        value[5..7].parse::<u32>().ok()?,
        value[8..10].parse::<u32>().ok()?,
    );
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        _ => return None,
    };
    (1..=max_day).contains(&day).then(|| value.to_owned())
}

/// Days since 1970-01-01 for a civil date (Howard Hinnant's algorithm).
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let yoe = year - era * 400;
    let mp = if month > 2 { month - 3 } else { month + 9 } as i64;
    let doy = (153 * mp + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// `YYYY-MM-DD` a whole number of days after `date` (negative moves back).
fn days_after(date: &str, days: i64) -> String {
    let civil_from_days = |days: i64| -> (i64, u32, u32) {
        let days = days + 719_468;
        let era = if days >= 0 { days } else { days - 146_096 } / 146_097;
        let doe = days - era * 146_097;
        let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
        let year = yoe + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let day = doy - (153 * mp + 2) / 5 + 1;
        let month = if mp < 10 { mp + 3 } else { mp - 9 };
        (
            if month <= 2 { year + 1 } else { year },
            month as u32,
            day as u32,
        )
    };
    let (year, month, day) = (
        date[..4].parse::<i64>().unwrap_or(0),
        date[5..7].parse::<u32>().unwrap_or(1),
        date[8..10].parse::<u32>().unwrap_or(1),
    );
    let (year, month, day) = civil_from_days(days_from_civil(year, month, day) + days);
    format!("{year:04}-{month:02}-{day:02}")
}

/// Milliseconds since the Unix epoch for the start (00:00 UTC) of `date`.
fn start_of_day_ms(date: &str) -> Option<u64> {
    let valid = valid_date(date)?;
    let (year, month, day) = (
        valid[..4].parse::<i64>().ok()?,
        valid[5..7].parse::<u32>().ok()?,
        valid[8..10].parse::<u32>().ok()?,
    );
    u64::try_from(days_from_civil(year, month, day).checked_mul(86_400_000)?).ok()
}

/// The local `today` (`YYYY-MM-DD`) from a resolved `now`, or the system
/// date when no `now` is given. Invalid `now` is `invalid_now`.
/// The digest's `today` (`YYYY-MM-DD`). A `YYYY-MM-DD` value is taken
/// as-is (validated as a real date); an RFC 3339 value resolves through
/// the vault's clock; omitted means the vault's local date.
fn today_of(now: Option<&str>) -> Result<String, VaultError> {
    match now {
        Some(value) if valid_date(value).is_some() => Ok(value.to_owned()),
        Some(value) => {
            let resolved = crate::typed::resolve_now(Some(value), None)?;
            let clock = crate::typed::local_time(&resolved)?;
            Ok(format!(
                "{:04}-{:02}-{:02}",
                clock.year, clock.month, clock.day
            ))
        }
        None => {
            let resolved = crate::typed::resolve_now(None, None)?;
            let clock = crate::typed::local_time(&resolved)?;
            Ok(format!(
                "{:04}-{:02}-{:02}",
                clock.year, clock.month, clock.day
            ))
        }
    }
}

/// One scanned note for the digest queries: its path, revision, stamps,
/// source, and task lines under the vault's filter.
struct ScannedNote {
    path: String,
    revision: String,
    created_ms: Option<u64>,
    modified_ms: Option<u64>,
    source: std::sync::Arc<str>,
    tasks: Vec<Task>,
}

impl Vault {
    /// Sets the audit log file this vault's reads consult (in addition to
    /// any sink for writing), so `changes_since` and `explain_change` can
    /// read past writes even when this handle did not write them. MCP
    /// hosts set it from `PKM_AUDIT_LOG`; desktop hosts from their audit
    /// store. Records of other vaults are filtered by vault id.
    pub fn set_audit_log_path(&mut self, path: impl Into<std::path::PathBuf>) {
        self.audit_log_path = Some(path.into());
    }

    /// The audit records of this vault's log, when the vault is audited and
    /// the log can be read; `None` otherwise. Records of other vaults are
    /// filtered by the vault id the host recorded.
    fn audit_records(&self) -> Option<Vec<AuditRecord>> {
        let path = self.audit_log_path.clone().or_else(|| {
            self.audit
                .as_ref()
                .and_then(|audit| audit.sink_path().map(|p| p.to_path_buf()))
        })?;
        let vault = crate::audit::vault_id(&self.root_path);
        let records = crate::read_audit_log(&path).ok()?;
        Some(
            records
                .into_iter()
                .filter(|record| record.vault_id == vault)
                .collect(),
        )
    }

    fn scanned(&self) -> Result<Vec<ScannedNote>, VaultError> {
        let filter = self.task_filter()?;
        let mut notes = Vec::new();
        let mut visited: Vec<String> = Vec::new();
        self.read_ahead(&format!("tasks {filter}"), |path, note| {
            let _ = note.tasks_for(path, Some(&filter));
        });
        visit_notes(
            &self.root,
            "",
            &self.access,
            &mut |directory, name, path| {
                visited.push(path.to_owned());
                if let Some(parsed) = self.cached_note(directory, name.as_ref(), path)? {
                    let tasks = parsed
                        .tasks_for(path, Some(&filter))?
                        .tasks
                        .iter()
                        .cloned()
                        .collect();
                    notes.push(ScannedNote {
                        path: path.to_owned(),
                        revision: parsed.revision.to_string(),
                        created_ms: parsed.stamp.created_ms(),
                        modified_ms: parsed.stamp.modified_ms(),
                        source: parsed.source().clone(),
                        tasks,
                    });
                }
                Ok(())
            },
        )?;
        self.evict_note_cache(&visited)?;
        notes.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(notes)
    }

    /// Notes created or edited since a date (`YYYY-MM-DD`, inclusive) or
    /// since a revision point, with moves and deletes from the audit log
    /// and history when available. `folder` restricts to one subtree.
    /// Filesystem evidence (creation/modification stamps) covers created
    /// and edited; the audit log adds moves, deletes, devices, and times.
    /// `partial` says when a source was missing.
    pub fn changes_since(
        &self,
        since_date: Option<&str>,
        since_revision_point: Option<&str>,
        folder: Option<&str>,
        cursor: Option<&str>,
        limit: usize,
        history: Option<&dyn crate::versions::HistorySource>,
    ) -> Result<ChangePage, VaultError> {
        let limit = limit.clamp(1, MAX_CHANGE_LIMIT);
        if since_date.is_some() && since_revision_point.is_some() {
            return Err(VaultError::InvalidSearchCriteria);
        }
        let since_ms = match since_date {
            Some(date) => start_of_day_ms(date).ok_or(VaultError::InvalidSearchCriteria)?,
            None => 0,
        };
        let folder_owned: Option<String> = folder
            .map(|folder| folder.trim_matches('/').to_owned())
            .filter(|folder| !folder.is_empty());
        let in_folder = |path: &str| match &folder_owned {
            None => true,
            Some(folder) => path == folder || path.starts_with(&format!("{folder}/")),
        };
        let records = self.audit_records();
        let mut partial = records.is_none();
        let mut entries: BTreeMap<String, ChangeEntry> = BTreeMap::new();
        // Filesystem evidence (date mode only; a revision point is ordered
        // by the audit log alone).
        if since_revision_point.is_none() {
            for note in self.scanned()? {
                if !in_folder(&note.path) {
                    continue;
                }
                // A note created before the point but edited after it is
                // `edited`; one created after it is `created`. With no
                // usable creation stamp, modification alone decides.
                let created = note.created_ms.is_some_and(|ms| ms > since_ms);
                let edited = note.modified_ms.is_some_and(|ms| ms > since_ms);
                if created {
                    entries.insert(
                        note.path.clone(),
                        ChangeEntry {
                            path: note.path,
                            kind: ChangeKind::Created,
                            revision: note.revision,
                            previous_revision: None,
                            device: None,
                            time_ms: note.created_ms,
                            from_path: None,
                            to_path: None,
                        },
                    );
                } else if edited {
                    entries.insert(
                        note.path.clone(),
                        ChangeEntry {
                            path: note.path,
                            kind: ChangeKind::Edited,
                            revision: note.revision,
                            previous_revision: None,
                            device: None,
                            time_ms: note.modified_ms,
                            from_path: None,
                            to_path: None,
                        },
                    );
                }
            }
        }
        // Audit evidence: moves, deletes, devices, times, and (for a
        // revision point) everything after the write that produced it.
        if let Some(records) = &records {
            let point_ms = since_revision_point.and_then(|point| {
                records
                    .iter()
                    .filter(|record| record.planned_revision == point)
                    .map(|record| record.time_ms)
                    .max()
            });
            if since_revision_point.is_some() && point_ms.is_none() {
                partial = true;
            }
            for record in records {
                if record.phase != AuditPhase::Result {
                    continue;
                }
                let after = match point_ms {
                    Some(ms) => record.time_ms > ms,
                    None => since_revision_point.is_none(),
                };
                if !after {
                    continue;
                }
                if since_date.is_some() && record.time_ms <= since_ms {
                    continue;
                }
                let path = record.path.clone();
                match record.kind.as_str() {
                    "move" => {
                        let to = record.new_path.clone().unwrap_or_else(|| path.clone());
                        if !in_folder(&to) && !in_folder(&path) {
                            continue;
                        }
                        entries.insert(
                            to.clone(),
                            ChangeEntry {
                                path: to.clone(),
                                kind: ChangeKind::Moved,
                                revision: record.planned_revision.clone(),
                                previous_revision: record.base_revision.clone(),
                                device: Some(record.client.clone()),
                                time_ms: Some(record.time_ms),
                                from_path: Some(path),
                                to_path: Some(to),
                            },
                        );
                    }
                    "delete" => {
                        if !in_folder(&path) {
                            continue;
                        }
                        entries.insert(
                            path.clone(),
                            ChangeEntry {
                                path: path.clone(),
                                kind: ChangeKind::Deleted,
                                revision: record
                                    .base_revision
                                    .clone()
                                    .unwrap_or_else(|| record.planned_revision.clone()),
                                previous_revision: record.base_revision.clone(),
                                device: Some(record.client.clone()),
                                time_ms: Some(record.time_ms),
                                from_path: None,
                                to_path: None,
                            },
                        );
                    }
                    _ => {
                        if !in_folder(&path) {
                            continue;
                        }
                        if matches!(
                            entries.get(&path),
                            Some(entry) if entry.kind == ChangeKind::Created
                        ) {
                            // A create followed by edits in range stays
                            // `created`; refresh its revision/time only.
                            if let Some(entry) = entries.get_mut(&path) {
                                entry.revision = record.planned_revision.clone();
                                if entry.device.is_none() {
                                    entry.device = Some(record.client.clone());
                                }
                            }
                            continue;
                        }
                        let entry = entries.entry(path.clone()).or_insert_with(|| ChangeEntry {
                            path: path.clone(),
                            kind: if record.base_revision.is_none() {
                                ChangeKind::Created
                            } else {
                                ChangeKind::Edited
                            },
                            revision: record.planned_revision.clone(),
                            previous_revision: record.base_revision.clone(),
                            device: Some(record.client.clone()),
                            time_ms: Some(record.time_ms),
                            from_path: None,
                            to_path: None,
                        });
                        if entry.time_ms.is_none_or(|ms| record.time_ms >= ms) {
                            entry.revision = record.planned_revision.clone();
                            entry.device = Some(record.client.clone());
                            entry.time_ms = Some(record.time_ms);
                        }
                    }
                }
            }
        }
        // History devices enrich filesystem entries when a source is given.
        if let Some(source) = history {
            for entry in entries.values_mut() {
                if entry.kind == ChangeKind::Deleted {
                    continue;
                }
                let Ok(versions) = source.versions(&entry.path) else {
                    continue;
                };
                if let Some(version) = versions.first() {
                    if entry.device.is_none() && !version.device.is_empty() {
                        entry.device = Some(version.device.clone());
                    }
                    if entry.previous_revision.is_none() && versions.len() > 1 {
                        entry.previous_revision =
                            Some(versions[versions.len() - 1].revision.clone());
                    }
                }
            }
        } else if history.is_none() && since_revision_point.is_some() {
            partial = true;
        }
        let mut all: Vec<ChangeEntry> = entries.into_values().collect();
        all.sort_by(|a, b| {
            a.path
                .cmp(&b.path)
                .then_with(|| (a.kind as u8).cmp(&(b.kind as u8)))
        });
        let mut page = Vec::new();
        for entry in all {
            let key = format!("{}\t{}", entry.path, entry.kind_name());
            if cursor.is_some_and(|cursor| key.as_str() <= cursor) {
                continue;
            }
            page.push(entry);
            if page.len() > limit {
                break;
            }
        }
        let more = page.len() > limit;
        page.truncate(limit);
        let next_cursor = if more {
            page.last()
                .map(|entry| format!("{}\t{}", entry.path, entry.kind_name()))
        } else {
            None
        };
        Ok(ChangePage {
            changes: page,
            next_cursor,
            partial,
        })
    }

    /// Unlinked mentions of other notes' titles and aliases in `path`, and
    /// notes that mention this one without linking it. Read-only and
    /// bounded: at most `limit` suggestions, ranked exact title first.
    /// Mentions inside links, code, comments, frontmatter, or the note's
    /// own title heading are not reported.
    pub fn suggest_links(
        &self,
        path: &str,
        limit: usize,
    ) -> Result<Vec<LinkSuggestion>, VaultError> {
        let limit = limit.clamp(1, MAX_SUGGEST_LIMIT);
        let note = self.read_note(path)?;
        let notes = self.scanned()?;
        let paths: Vec<String> = notes.iter().map(|n| n.path.clone()).collect();
        let resolver = LinkResolver::new(paths.clone());
        // Candidate names per note: file-name title, note title, aliases.
        let mut candidates: Candidates = Vec::new();
        for other in &notes {
            if other.path == path {
                continue;
            }
            candidates.push((
                other.path.clone(),
                candidate_names(&other.path, &other.source),
            ));
        }
        // Candidates this note already links to are not re-reported for
        // this note (they are linked); reverse mentions still count.
        let linked: HashSet<String> = metadata::links(note.source())
            .iter()
            .filter_map(|link| resolver.resolve(path, link))
            .collect();
        let mut found: Vec<LinkSuggestion> = Vec::new();
        collect_mentions(path, note.source(), &candidates, &linked, &mut found);
        // Reverse: notes mentioning this one without linking it.
        let target = vec![(path.to_owned(), candidate_names(path, note.source()))];
        for other in &notes {
            if other.path == path {
                continue;
            }
            // A note's own mention of itself is not reported twice: only
            // other notes' unlinked mentions of `path` count here. The
            // forward pass above already covered `path`'s own text.
            let is_linked = metadata::links(&other.source)
                .iter()
                .any(|link| resolver.resolve(&other.path, link).as_deref() == Some(path));
            if is_linked {
                continue;
            }
            collect_mentions(
                &other.path,
                &other.source,
                &target,
                &HashSet::new(),
                &mut found,
            );
        }
        // Deduplicate identical mentions (same note, candidate, range):
        // a title that is also an alias yields one suggestion, the
        // highest-scored form.
        found.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.path.cmp(&b.path))
                .then_with(|| a.start_byte.cmp(&b.start_byte))
        });
        found.dedup_by(|a, b| {
            a.path == b.path
                && a.candidate == b.candidate
                && a.start_byte == b.start_byte
                && a.end_byte == b.end_byte
        });
        found.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.path.cmp(&b.path))
                .then_with(|| a.start_byte.cmp(&b.start_byte))
        });
        found.truncate(limit);
        Ok(found)
    }

    /// Narrates a past batch from its journal (what it wrote, at which
    /// revisions) and the audit log (who, why, and the byte ranges).
    pub fn explain_change(&self, batch_id: &str) -> Result<BatchExplanation, VaultError> {
        let inspected = inspected_batch_bytes(self, batch_id)?;
        let records = self.audit_records();
        let mut clients: Vec<String> = Vec::new();
        let mut first_time_ms: Option<u64> = None;
        let mut by_item: BTreeMap<String, (String, usize, usize, usize, usize)> = BTreeMap::new();
        if let Some(records) = &records {
            for record in records
                .iter()
                .filter(|record| record.batch_id.as_deref() == Some(batch_id))
            {
                if !clients.contains(&record.client) {
                    clients.push(record.client.clone());
                }
                first_time_ms =
                    Some(first_time_ms.map_or(record.time_ms, |min| min.min(record.time_ms)));
                if record.phase == AuditPhase::Result
                    && let Some(item_id) = &record.item_id
                {
                    by_item.insert(
                        item_id.clone(),
                        (
                            record.reason.clone().unwrap_or_default(),
                            record.start_byte,
                            record.end_byte,
                            record.removed_bytes,
                            record.inserted_bytes,
                        ),
                    );
                }
            }
        }
        let items = inspected
            .items
            .into_iter()
            .map(|item| {
                let (reason, start, end, removed, inserted) =
                    by_item.get(&item.item_id).cloned().unwrap_or_default();
                ExplainedItem {
                    item_id: item.item_id,
                    path: item.path,
                    kind: item.kind,
                    status: item.status,
                    reason: if reason.is_empty() {
                        None
                    } else {
                        Some(reason)
                    },
                    after_revision: item.after_revision,
                    base_revision: item.base_revision,
                    new_path: item.new_path,
                    start_byte: if removed == 0 && inserted == 0 {
                        None
                    } else {
                        Some(start)
                    },
                    end_byte: if removed == 0 && inserted == 0 {
                        None
                    } else {
                        Some(end)
                    },
                    removed_bytes: if removed == 0 && inserted == 0 {
                        None
                    } else {
                        Some(removed)
                    },
                    inserted_bytes: if removed == 0 && inserted == 0 {
                        None
                    } else {
                        Some(inserted)
                    },
                }
            })
            .collect();
        Ok(BatchExplanation {
            batch_id: batch_id.to_owned(),
            items,
            clients,
            first_time_ms,
            audit_available: records.is_some(),
        })
    }

    /// Plans or applies the undo of one applied batch: every note it
    /// created is removed, every note it edited returns to the exact bytes
    /// it had, and every note it deleted is re-created — but only while
    /// still at the revision the batch left. A batch that also changed
    /// other files (a move's link updates elsewhere) is reported in
    /// `other_changed_paths` and its item notes are still restored; a
    /// batch whose journal does not hold the replaced bytes (written
    /// before they were kept, or a move/tag rename) is `not_undoable`
    /// for those items. The undo itself is one new batch through the
    /// journal, so it is audited and replayable; resending the same undo
    /// batch id reports the first outcome.
    pub fn undo_batch(
        &self,
        batch_id: &str,
        undo_batch_id: Option<&str>,
        dry_run: bool,
        reason: Option<&str>,
    ) -> Result<UndoPlan, VaultError> {
        crate::audit::valid_reason(reason)?;
        let inspected = inspected_batch_bytes(self, batch_id)?;
        if !inspected.has_request {
            return Err(VaultError::NotUndoable(vec![batch_id.to_owned()]));
        }
        let mut items: Vec<UndoItem> = Vec::new();
        let mut other: Vec<String> = Vec::new();
        let mut changed: Vec<String> = Vec::new();
        let mut not_undoable: Vec<String> = Vec::new();
        for item in &inspected.items {
            if item.status != "applied" {
                continue;
            }
            for path in &item.other_paths {
                if !other.contains(path) {
                    other.push(path.clone());
                }
            }
            match item.kind.as_str() {
                "create" => {
                    let after = item.after_revision.clone().unwrap_or_default();
                    match self.read_note(&item.path) {
                        Ok(note) if note.revision().to_string() == after => {
                            items.push(UndoItem {
                                item_id: item.item_id.clone(),
                                path: item.path.clone(),
                                kind: "create".to_owned(),
                                expected_revision: after,
                                restore_revision: String::new(),
                                action: "delete".to_owned(),
                                trash_path: None,
                            });
                        }
                        Ok(_) => changed.push(item.path.clone()),
                        Err(error) if error.code() == "note_not_found" => {}
                        Err(error) => return Err(error),
                    }
                }
                "edit" | "append_task" | "set_frontmatter" => {
                    let base = item.base_revision.clone().unwrap_or_default();
                    let after = item.after_revision.clone().unwrap_or_default();
                    if item.before_bytes.is_none() {
                        not_undoable.push(item.path.clone());
                        continue;
                    }
                    match self.read_note(&item.path) {
                        Ok(note) if note.revision().to_string() == after => {
                            items.push(UndoItem {
                                item_id: item.item_id.clone(),
                                path: item.path.clone(),
                                kind: item.kind.clone(),
                                expected_revision: after,
                                restore_revision: base,
                                action: "edit".to_owned(),
                                trash_path: None,
                            });
                        }
                        Ok(_) => changed.push(item.path.clone()),
                        Err(_) => changed.push(item.path.clone()),
                    }
                }
                "delete" => match &item.before_bytes {
                    Some(bytes) => match self.read_note(&item.path) {
                        Ok(_) => changed.push(item.path.clone()),
                        Err(error) if error.code() == "note_not_found" => {
                            // A deleted file waits in the trash with its
                            // exact bytes: undo moves that file back
                            // instead of writing a second copy, so the
                            // vault never holds the note twice. Without
                            // a matching entry (deleted forever, or a
                            // journal from before the trash), fall back
                            // to re-creating the bytes in the journal.
                            let moved = self.list_trash().ok().and_then(|entries| {
                                entries.into_iter().find(|entry| {
                                    entry.original_path == item.path
                                        && std::fs::read(self.root_path.join(&entry.trash_path))
                                            .map(|held| Revision::of(&held) == Revision::of(bytes))
                                            .unwrap_or(false)
                                })
                            });
                            if let Some(entry) = moved {
                                items.push(UndoItem {
                                    item_id: item.item_id.clone(),
                                    path: item.path.clone(),
                                    kind: "delete".to_owned(),
                                    expected_revision: String::new(),
                                    restore_revision: Revision::of(bytes).to_string(),
                                    action: "move".to_owned(),
                                    trash_path: Some(entry.trash_path),
                                });
                            } else {
                                items.push(UndoItem {
                                    item_id: item.item_id.clone(),
                                    path: item.path.clone(),
                                    kind: "delete".to_owned(),
                                    expected_revision: String::new(),
                                    restore_revision: Revision::of(bytes).to_string(),
                                    action: "create".to_owned(),
                                    trash_path: None,
                                });
                            }
                        }
                        Err(error) => return Err(error),
                    },
                    None => not_undoable.push(item.path.clone()),
                },
                "move" | "tag_rename" => {
                    // The moved note itself could return by an inverse
                    // move; this host reports it instead of guessing at
                    // its links. Other notes a move updated are in
                    // `other_paths` above.
                    not_undoable.push(item.path.clone());
                }
                _ => not_undoable.push(item.path.clone()),
            }
        }
        if !changed.is_empty() {
            return Err(VaultError::UndoConflict(changed));
        }
        if !not_undoable.is_empty() && items.is_empty() {
            return Err(VaultError::NotUndoable(not_undoable));
        }
        if !not_undoable.is_empty() {
            // Restore what can be restored and report the rest: the
            // caller sees both lists in the plan.
            other.extend(not_undoable);
            other.sort();
            other.dedup();
        }
        let undo_id = undo_batch_id
            .map(str::to_owned)
            .unwrap_or_else(|| format!("undo-{batch_id}"));
        let plan = UndoPlan {
            batch_id: batch_id.to_owned(),
            undo_batch_id: undo_id.clone(),
            dry_run,
            items: items.clone(),
            other_changed_paths: other,
        };
        if dry_run {
            return Ok(plan);
        }
        let reason = reason.unwrap_or("undo batch");
        let by_path: BTreeMap<&str, &crate::batch::InspectedItem> = inspected
            .items
            .iter()
            .map(|item| (item.path.as_str(), item))
            .collect();
        let mut edits: Vec<BatchItem> = Vec::new();
        let mut recreates: Vec<BatchItem> = Vec::new();
        let mut deletes: Vec<BatchItem> = Vec::new();
        for (index, undo) in items.iter().enumerate() {
            let item = by_path.get(undo.path.as_str()).expect("planned above");
            match undo.action.as_str() {
                "edit" => {
                    let bytes = item.before_bytes.as_ref().expect("checked above");
                    let text = String::from_utf8(bytes.clone()).map_err(|_| {
                        VaultError::Io(io::Error::new(
                            io::ErrorKind::InvalidData,
                            "the bytes this batch replaced are not UTF-8 text",
                        ))
                    })?;
                    let current = self.read_note(&undo.path)?;
                    edits.push(BatchItem {
                        item_id: format!("undo-{index}"),
                        path: undo.path.clone(),
                        operation: BatchOperation::Edit {
                            expected_revision: undo.expected_revision.clone(),
                            start_byte: 0,
                            end_byte: current.source().len(),
                            replacement: text,
                        },
                    });
                }
                "create" => {
                    let bytes = item.before_bytes.clone();
                    let text = bytes
                        .and_then(|bytes| String::from_utf8(bytes).ok())
                        .ok_or_else(|| VaultError::NotUndoable(vec![undo.path.clone()]))?;
                    recreates.push(BatchItem {
                        item_id: format!("undo-{index}"),
                        path: undo.path.clone(),
                        operation: BatchOperation::Create {
                            source: text,
                            create_folders: false,
                        },
                    });
                }
                "move" => {
                    // Undo of a delete whose file still waits in the
                    // trash: move that exact file back (applied below,
                    // after the edits), never a second copy beside it.
                }
                "delete" => {
                    deletes.push(BatchItem {
                        item_id: format!("undo-{index}"),
                        path: undo.path.clone(),
                        operation: BatchOperation::Delete {
                            expected_revision: undo.expected_revision.clone(),
                        },
                    });
                }
                _ => {}
            }
        }
        let apply = |items: Vec<BatchItem>, id: &str| -> Result<(), VaultError> {
            if items.is_empty() {
                return Ok(());
            }
            let request = crate::batch::BatchRequest {
                batch_id: id.to_owned(),
                items,
                reason: Some(reason.to_owned()),
                now: None,
                time_zone: None,
            };
            let result = self.apply_batch(request)?;
            for item in &result.items {
                if let BatchOutcome::Rejected { reason, .. } = &item.outcome {
                    if reason == "conflict" {
                        return Err(VaultError::UndoConflict(vec![item.path.clone()]));
                    }
                    return Err(VaultError::Io(io::Error::other(format!(
                        "undo item {} rejected: {reason}",
                        item.item_id
                    ))));
                }
            }
            Ok(())
        };
        // Edits and re-creates in chunks of six (the batch limit), deletes
        // alone, each under its own derived id from the undo id.
        let mut rest: Vec<BatchItem> = edits.into_iter().chain(recreates).collect();
        let mut chunk = 0;
        while !rest.is_empty() {
            let take = rest.len().min(6);
            let part: Vec<BatchItem> = rest.drain(..take).collect();
            apply(part, &format!("{undo_id}-{chunk}"))?;
            chunk += 1;
        }
        for (index, item) in deletes.into_iter().enumerate() {
            apply(vec![item], &format!("{undo_id}-del-{index}"))?;
        }
        for undo in items.iter().filter(|undo| undo.action == "move") {
            let trash_path = undo
                .trash_path
                .as_ref()
                .expect("move names its trash entry");
            self.restore_from_trash(trash_path).map_err(|error| {
                if error.code() == "conflict" {
                    VaultError::UndoConflict(vec![undo.path.clone()])
                } else {
                    error
                }
            })?;
        }
        Ok(plan)
    }

    /// The weekly review: tasks done in the range (by completion date, or
    /// due date when none is recorded), overdue open tasks, upcoming open
    /// tasks in the range, notes created or edited in the range, and the
    /// inbox count. `range_end` defaults to `today` and `range_start` to
    /// six days before it. Buckets are capped; `truncated` says so.
    pub fn weekly_review(
        &self,
        range_start: Option<&str>,
        range_end: Option<&str>,
        today: Option<&str>,
    ) -> Result<WeeklyReview, VaultError> {
        let today = today_of(today)?;
        let range_end = match range_end {
            Some(end) => valid_date(end).ok_or(VaultError::InvalidSearchCriteria)?,
            None => today.clone(),
        };
        let range_start = match range_start {
            Some(start) => valid_date(start).ok_or(VaultError::InvalidSearchCriteria)?,
            None => days_after(&range_end, -6),
        };
        if range_start > range_end {
            return Err(VaultError::InvalidSearchCriteria);
        }
        let start_ms = start_of_day_ms(&range_start).ok_or(VaultError::InvalidSearchCriteria)?;
        let end_ms =
            start_of_day_ms(&days_after(&range_end, 1)).ok_or(VaultError::InvalidSearchCriteria)?;
        let notes = self.scanned()?;
        let mut done: Vec<ReviewTask> = Vec::new();
        let mut overdue: Vec<ReviewTask> = Vec::new();
        let mut upcoming: Vec<ReviewTask> = Vec::new();
        let mut created: Vec<ChangeEntry> = Vec::new();
        let mut edited: Vec<ChangeEntry> = Vec::new();
        let mut truncated = false;
        for note in &notes {
            let in_range = |ms: Option<u64>| ms.is_some_and(|ms| (start_ms..end_ms).contains(&ms));
            if in_range(note.created_ms) {
                created.push(ChangeEntry {
                    path: note.path.clone(),
                    kind: ChangeKind::Created,
                    revision: note.revision.clone(),
                    previous_revision: None,
                    device: None,
                    time_ms: note.created_ms,
                    from_path: None,
                    to_path: None,
                });
            } else if in_range(note.modified_ms) {
                edited.push(ChangeEntry {
                    path: note.path.clone(),
                    kind: ChangeKind::Edited,
                    revision: note.revision.clone(),
                    previous_revision: None,
                    device: None,
                    time_ms: note.modified_ms,
                    from_path: None,
                    to_path: None,
                });
            }
            for task in &note.tasks {
                let hit = ReviewTask {
                    path: note.path.clone(),
                    revision: note.revision.clone(),
                    task: task.clone(),
                };
                if task.state == "done" {
                    let when = task.completion.as_deref().or(task.due.as_deref());
                    if when.is_some_and(|date| {
                        date >= range_start.as_str() && date <= range_end.as_str()
                    }) {
                        done.push(hit);
                    }
                    continue;
                }
                if task.state != "open" && task.state != "in_progress" {
                    continue;
                }
                match task.due.as_deref() {
                    Some(due) if due < today.as_str() => overdue.push(hit),
                    Some(due) if due >= range_start.as_str() && due <= range_end.as_str() => {
                        upcoming.push(hit)
                    }
                    _ => {}
                }
            }
        }
        let cap = |tasks: &mut Vec<ReviewTask>, truncated: &mut bool| {
            if tasks.len() > MAX_REVIEW_TASKS {
                *truncated = true;
                tasks.truncate(MAX_REVIEW_TASKS);
            }
        };
        cap(&mut done, &mut truncated);
        cap(&mut overdue, &mut truncated);
        cap(&mut upcoming, &mut truncated);
        let sort_tasks = |tasks: &mut Vec<ReviewTask>| {
            tasks.sort_by(|a, b| {
                (
                    a.task.due.as_deref().unwrap_or("~"),
                    a.path.as_str(),
                    a.task.start_byte,
                )
                    .cmp(&(
                        b.task.due.as_deref().unwrap_or("~"),
                        b.path.as_str(),
                        b.task.start_byte,
                    ))
            });
        };
        sort_tasks(&mut done);
        sort_tasks(&mut overdue);
        sort_tasks(&mut upcoming);
        let inbox_count = if self.rules()?.inbox.rule.is_some() {
            self.inbox_entries()?.len()
        } else {
            notes
                .iter()
                .filter(|note| note.path == "Inbox.md" || note.path.starts_with("Inbox/"))
                .count()
        };
        Ok(WeeklyReview {
            range_start,
            range_end,
            today,
            done,
            overdue,
            upcoming,
            created,
            edited,
            inbox_count,
            truncated,
        })
    }

    /// Completes, reopens, or reschedules one task line, byte-exactly: the
    /// patch comes from the shared task planner, so the line keeps its own
    /// form (Dataview fields, Tasks-plugin emoji dates, or a plain due
    /// date) and every other byte of the note stays. `line` is 1-based (as
    /// `list_tasks` reports); a trailing block id (`^id`) also addresses
    /// the line. The write goes through `edit_note_with_reason`, which is
    /// audit-recorded when the vault is audited.
    pub fn complete_task(
        &self,
        path: &str,
        line: Option<usize>,
        task_id: Option<&str>,
        action: TaskAction,
        reason: Option<&str>,
    ) -> Result<CompleteTaskReceipt, VaultError> {
        self.complete_task_inner(path, line, task_id, action, reason, false)
    }
}

/// What [`Vault::edit_task`] takes: the note, the task's line or block id
/// (neither for a note that is a Task object itself), what changes, the
/// audit reason, and whether to only plan.
#[derive(Clone, Copy, Debug)]
pub struct EditTaskRequest<'a> {
    pub path: &'a str,
    pub line: Option<usize>,
    pub task_id: Option<&'a str>,
    /// Date values may be natural words, resolved against today; `today`
    /// and `filter` are filled in here.
    pub changes: &'a TaskChanges,
    pub reason: Option<&'a str>,
    pub dry_run: bool,
}

/// A task as a list showed it, to find it again in the note as it is now.
#[derive(Clone, Debug, PartialEq, serde::Deserialize, Serialize)]
pub struct SeenTask {
    /// The note's revision when the list was made.
    pub revision: String,
    pub task: QueryTask,
}

impl SeenTask {
    /// Which of a note's tasks this one is for certain. In the version it was
    /// read from, its place says so. After a change only its words do, so one
    /// of several that said the same is lost (`sameTask` in the app's
    /// `task-actions.ts` is the same rule).
    pub fn position_in(&self, tasks: &[QueryTask], revision: &str) -> Option<usize> {
        let wanted = said(&self.task);
        let mut found = tasks
            .iter()
            .enumerate()
            .filter(|(_, task)| said(task) == wanted);
        if revision == self.revision {
            return found
                .find(|(_, task)| task.start_byte == self.task.start_byte)
                .map(|(at, _)| at);
        }
        match (found.next(), found.next()) {
            (Some((at, _)), None) if !self.task.twin => Some(at),
            _ => None,
        }
    }
}

/// What a task says, without where it stands.
fn said(task: &QueryTask) -> QueryTask {
    QueryTask {
        line: 0,
        start_byte: 0,
        end_byte: 0,
        detail_end: 0,
        indent: 0,
        twin: false,
        invalid_dates: Vec::new(),
        title: String::new(),
        tags: Vec::new(),
        heading: None,
        ..task.clone()
    }
}

impl Vault {
    /// Changes one task as one revision-checked patch through the shared
    /// planner: its status, words, tags and any field. The line keeps its
    /// marker and block id, and every other byte of the note stays; a Task
    /// object changes in its frontmatter only. With `dry_run` the planned
    /// line is reported without writing.
    pub fn edit_task(
        &self,
        request: EditTaskRequest<'_>,
    ) -> Result<CompleteTaskReceipt, VaultError> {
        let EditTaskRequest {
            path,
            line,
            task_id,
            changes,
            reason,
            dry_run,
        } = request;
        crate::audit::valid_reason(reason)?;
        let today = today_of(None)?;
        let filter = self.task_filter()?;
        let mut changes = changes.clone();
        for (field, value) in &mut changes.fields {
            let is_date = matches!(
                field,
                TaskField::Due
                    | TaskField::Scheduled
                    | TaskField::Start
                    | TaskField::Created
                    | TaskField::Completion
                    | TaskField::Cancelled
            );
            if let (true, Some(text)) = (is_date, value.as_mut()) {
                *text = pkm_core::task_dates::parse_natural_date(text, &today).ok_or_else(
                    || {
                        VaultError::InvalidTaskText(format!(
                            "the {} date {text:?} is not a date (try 2026-12-20, tomorrow, or next friday)",
                            field.name()
                        ))
                    },
                )?;
            }
        }
        changes.today = today;
        changes.filter = filter.clone();
        let note = self.read_note(path)?;
        let tasks = note_tasks(path, note.source(), Some(&filter));
        let task = match (line, task_id) {
            (None, None) => tasks.iter().find(|task| task.object),
            _ => find_task(&tasks, line, task_id),
        }
        .ok_or_else(|| {
            VaultError::InvalidTaskText("no such task line or id in this note".to_owned())
        })?;
        self.write_task(path, &note, task, changes, reason, dry_run)
    }

    /// Changes the status of a task that a list showed a while ago (the home
    /// screen widget's), through the same planner and the same
    /// revision-checked write as [`Vault::edit_task`]. `None` when the note no
    /// longer holds that task for certain: then nothing is written. `today`
    /// is the device's own day.
    pub fn edit_seen_task(
        &self,
        seen: &SeenTask,
        status: &str,
        today: &str,
    ) -> Result<Option<CompleteTaskReceipt>, VaultError> {
        let changes = TaskChanges {
            status: Some(status.to_owned()),
            today: today_of(Some(today))?,
            filter: self.task_filter()?,
            ..TaskChanges::default()
        };
        let path = &seen.task.path;
        let note = match self.read_note(path) {
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(None);
            }
            other => other?,
        };
        let revision = note.revision().to_string();
        let tasks = note_tasks(path, note.source(), Some(&changes.filter));
        let now: Vec<_> = tasks
            .iter()
            .map(|task| query_task(path, task, None))
            .collect();
        match seen.position_in(&now, &revision) {
            Some(at) => self
                .write_task(path, &note, &tasks[at], changes, None, false)
                .map(Some),
            None => Ok(None),
        }
    }

    /// Ticks a checkbox as a list showed it, or takes the tick back. One that
    /// is a task of the vault goes the way of [`Vault::edit_seen_task`]; of an
    /// ordinary one only the character in its brackets changes. `None`: it is
    /// not certain any more which one is meant, and nothing was written.
    /// Otherwise where its line starts now.
    pub fn check_seen(
        &self,
        seen: &SeenTask,
        done: bool,
        today: &str,
    ) -> Result<Option<usize>, VaultError> {
        let path = &seen.task.path;
        let note = match self.read_note(path) {
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(None);
            }
            other => other?,
        };
        let now: Vec<_> = note_tasks(path, note.source(), None)
            .iter()
            .map(|task| query_task(path, task, None))
            .collect();
        let Some(at) = seen.position_in(&now, &note.revision().to_string()) else {
            return Ok(None);
        };
        let (start, end) = (now[at].start_byte, now[at].end_byte);
        let filter = self.task_filter()?;
        let own = note_tasks(path, note.source(), Some(&filter))
            .into_iter()
            .find(|task| task.object == now[at].object && task.start_byte == start);
        if let Some(task) = own {
            let changes = TaskChanges {
                status: Some(if done { "done" } else { "open" }.to_owned()),
                today: today_of(Some(today))?,
                filter,
                ..TaskChanges::default()
            };
            return self
                .write_task(path, &note, &task, changes, None, false)
                .map(|receipt| Some(receipt.start_byte));
        }
        let patch = metadata::plan_task_edit(note.source(), start, end, &TaskEdit::Check { done })
            .map_err(|code| {
                VaultError::InvalidTaskText(format!("the task edit was refused: {code}"))
            })?;
        let Some(patch) = patch else {
            return Ok(Some(start));
        };
        let written = self.edit_note_with_reason(
            path,
            note.revision(),
            patch.start_byte..patch.end_byte,
            &patch.replacement,
            None,
        )?;
        Ok(Some(written.saved_at(patch.start_byte)))
    }

    /// The one way a task is written, for a note just read and a task in it.
    fn write_task(
        &self,
        path: &str,
        note: &pkm_core::Note,
        task: &Task,
        changes: TaskChanges,
        reason: Option<&str>,
        dry_run: bool,
    ) -> Result<CompleteTaskReceipt, VaultError> {
        let refused = |code: &str| {
            VaultError::InvalidTaskText(match code {
                "object_title" => {
                    "this task is a note; its words are the note's name, so move the note"
                        .to_owned()
                }
                "object_detail" => {
                    "this task is a note; its detail is the note's own text, so edit the note"
                        .to_owned()
                }
                code => format!("the task edit was refused: {code}"),
            })
        };
        let filter = changes.filter.clone();
        let expected = note.revision();
        let source = note.source().to_owned();
        let patch = if task.object {
            plan_object_update(&source, &changes)
        } else {
            metadata::plan_task_edit(
                &source,
                task.start_byte,
                task.end_byte,
                &TaskEdit::Update(Box::new(changes)),
            )
        }
        .map_err(refused)?;
        let mut receipt = CompleteTaskReceipt {
            path: path.to_owned(),
            revision: expected.to_string(),
            line: task.line,
            start_byte: task.start_byte,
            end_byte: task.end_byte,
            replacement: source[task.start_byte..task.end_byte].to_owned(),
            status: task.state.clone(),
            due: task.due.clone(),
            next_line: None,
            next_kept: false,
        };
        // Nothing would change: report the task as it is.
        let Some(patch) = patch else {
            return Ok(receipt);
        };
        // One write: the changed line, plus the next occurrence's line
        // directly after it when the task recurs, in the note's own line
        // endings.
        let eol = if source.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        let replacement = match &patch.next_line {
            Some(next) => format!("{}{eol}{next}", patch.replacement),
            None => patch.replacement.clone(),
        };
        let planned = format!(
            "{}{replacement}{}",
            &source[..patch.start_byte],
            &source[patch.end_byte..]
        );
        receipt.start_byte = patch.start_byte;
        if !dry_run {
            let written = self.edit_note_with_reason(
                path,
                expected,
                patch.start_byte..patch.end_byte,
                &replacement,
                reason,
            )?;
            receipt.revision = written.note.revision().to_string();
            receipt.start_byte = written.saved_at(patch.start_byte);
            if !task.object {
                let line = |text: &str, at: usize| text[..at].matches('\n').count();
                receipt.line += line(written.note.source(), receipt.start_byte);
                receipt.line -= line(&source, patch.start_byte);
            }
        }
        let after = note_tasks(path, &planned, Some(&filter));
        if let Some(updated) = after
            .iter()
            .find(|candidate| candidate.line == task.line && candidate.object == task.object)
        {
            receipt.status = updated.state.clone();
            receipt.due = updated.due.clone();
        }
        receipt.end_byte = receipt.start_byte + patch.replacement.len();
        receipt.replacement = patch.replacement;
        receipt.next_line = patch.next_line;
        receipt.next_kept = patch.next_kept;
        Ok(receipt)
    }

    /// Like [`Vault::complete_task`] but plans only: the receipt names the
    /// line as it would become, with the note's current revision, and
    /// nothing is written (works without write permission).
    pub fn plan_complete_task(
        &self,
        path: &str,
        line: Option<usize>,
        task_id: Option<&str>,
        action: TaskAction,
    ) -> Result<CompleteTaskReceipt, VaultError> {
        self.complete_task_inner(path, line, task_id, action, None, true)
    }

    fn complete_task_inner(
        &self,
        path: &str,
        line: Option<usize>,
        task_id: Option<&str>,
        action: TaskAction,
        reason: Option<&str>,
        dry_run: bool,
    ) -> Result<CompleteTaskReceipt, VaultError> {
        let mut changes = TaskChanges::default();
        match action {
            TaskAction::Done => changes.status = Some("done".into()),
            TaskAction::Open => changes.status = Some("open".into()),
            TaskAction::Reschedule { date } => {
                changes.fields = vec![(TaskField::Due, Some(date))];
            }
        }
        self.edit_task(EditTaskRequest {
            path,
            line,
            task_id,
            changes: &changes,
            reason,
            dry_run,
        })
    }
}

pub(crate) fn find_task<'a>(
    tasks: &'a [Task],
    line: Option<usize>,
    task_id: Option<&str>,
) -> Option<&'a Task> {
    if let Some(line) = line {
        return tasks.iter().find(|task| task.line == line);
    }
    let id = task_id?;
    let bare = id.trim_start_matches('^');
    tasks.iter().find(|task| {
        task.text
            .split_whitespace()
            .any(|word| word == id || word.strip_prefix('^') == Some(bare))
    })
}

fn file_stem(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.strip_suffix(".md")
        .or_else(|| name.strip_suffix(".MD"))
        .unwrap_or(name)
        .to_owned()
}

/// `(name, matched_on, exact score)` candidates for one note: file-name
/// title, note title (first H1), and frontmatter aliases.
fn candidate_names(path: &str, source: &str) -> Vec<CandidateName> {
    let mut names = vec![(file_stem(path), "title".to_owned(), 0.9)];
    let meta = pkm_retrieval::parse_note(path, source);
    if !meta.meta.title.is_empty() && meta.meta.title != file_stem(path) {
        names.push((meta.meta.title, "title".to_owned(), 1.0));
    }
    for alias in frontmatter_aliases(source) {
        names.push((alias, "alias".to_owned(), 0.8));
    }
    names
}

/// One suggestible name of a candidate note: the name as written in
/// prose, whether it matched as a title or an alias, and the score an
/// exact match earns.
type CandidateName = (String, String, f64);

/// Candidate notes for `suggest_links`: each note's path with its
/// suggestible names.
type Candidates = Vec<(String, Vec<CandidateName>)>;

/// Frontmatter `aliases` (string or list) of a note.
fn frontmatter_aliases(source: &str) -> Vec<String> {
    let Some(frontmatter) = metadata::frontmatter(source) else {
        return Vec::new();
    };
    let Some(serde_json::Value::Object(map)) = frontmatter.value else {
        return Vec::new();
    };
    let mut aliases = Vec::new();
    for key in ["aliases", "alias"] {
        match map.get(key) {
            Some(serde_json::Value::String(text)) if !text.trim().is_empty() => {
                aliases.push(text.trim().to_owned());
            }
            Some(serde_json::Value::Array(items)) => {
                for item in items {
                    if let serde_json::Value::String(text) = item
                        && !text.trim().is_empty()
                    {
                        aliases.push(text.trim().to_owned());
                    }
                }
            }
            _ => {}
        }
    }
    aliases
}

/// Appends unlinked mentions of `candidates` in `source` (the note at
/// `source_path`) to `found`. Mentions inside an existing link span, a
/// code span, a comment, frontmatter, a fenced block, or the note's own
/// first heading line are skipped. Matching is by folded text (case and
/// diacritics ignored) with offsets mapped back to the original bytes by
/// walking both strings in lockstep (folding can change byte lengths).
fn collect_mentions(
    source_path: &str,
    source: &str,
    candidates: &Candidates,
    linked_candidates: &HashSet<String>,
    found: &mut Vec<LinkSuggestion>,
) {
    let link_spans: Vec<(usize, usize)> = metadata::links(source)
        .iter()
        .map(|link| (link.start_byte, link.end_byte))
        .collect();
    let prose = prose_ranges_of(source);
    let in_prose = |at: usize, end: usize| {
        prose
            .iter()
            .any(|(start, stop)| at >= *start && end <= *stop)
    };
    let inside_link = |at: usize, end: usize| {
        link_spans
            .iter()
            .any(|(start, stop)| at >= *start && end <= *stop)
    };
    // Fold-map: for each folded byte offset, the original span of the
    // character that produced it. Built once per note.
    let map = fold_map(source);
    let folded = fold(source);
    for (candidate, names) in candidates {
        if linked_candidates.contains(candidate) {
            continue;
        }
        for (name, matched_on, exact_score) in names {
            let needle = fold(name);
            if needle.is_empty() || needle.len() < 2 {
                continue;
            }
            let mut from = 0;
            while let Some(at) = folded[from..].find(&needle) {
                let start_f = from + at;
                let end_f = start_f + needle.len();
                from = start_f + 1;
                if !word_boundary(&folded, start_f, end_f) {
                    continue;
                }
                if end_f == 0 || end_f > map.len() || start_f >= map.len() {
                    continue;
                }
                let (start, _) = map[start_f];
                let (_, end) = map[end_f - 1];
                if inside_link(start, end) || !in_prose(start, end) {
                    continue;
                }
                let exact = &source[start..end] == name.as_str();
                let score = if exact { *exact_score } else { 0.6 };
                found.push(LinkSuggestion {
                    path: source_path.to_owned(),
                    candidate: candidate.clone(),
                    mention: source[start..end].to_owned(),
                    matched_on: matched_on.clone(),
                    start_byte: start,
                    end_byte: end,
                    score,
                });
                break;
            }
        }
    }
}

/// The folded text's per-byte map back to original byte spans:
/// `map[i]` is the `(start, end)` of the original character that folded
/// into folded byte `i`. Folding lowercases and strips combining marks,
/// so one original char can produce zero or more folded bytes; every
/// produced byte maps to the whole original char.
fn fold_map(source: &str) -> Vec<(usize, usize)> {
    use unicode_normalization::UnicodeNormalization;
    let mut map = Vec::with_capacity(source.len());
    for (start, ch) in source.char_indices() {
        let end = start + ch.len_utf8();
        for folded_char in ch.to_string().nfkd() {
            if unicode_normalization::char::is_combining_mark(folded_char) {
                continue;
            }
            for lowered in folded_char.to_lowercase() {
                let len = lowered.len_utf8();
                for _ in 0..len {
                    map.push((start, end));
                }
            }
        }
    }
    map
}

fn word_boundary(folded: &str, start: usize, end: usize) -> bool {
    let before_ok = start == 0
        || !folded[..start]
            .chars()
            .next_back()
            .is_some_and(|c| c.is_alphanumeric() || c == '_');
    let after_ok = end >= folded.len()
        || !folded[end..]
            .chars()
            .next()
            .is_some_and(|c| c.is_alphanumeric() || c == '_');
    before_ok && after_ok
}

/// Byte ranges of prose (outside frontmatter, fences, indented code,
/// comments, and code spans), computed from the block tree. The note's
/// first level-1 heading line is excluded (its own title is not a
/// mention of another note).
fn prose_ranges_of(source: &str) -> Vec<(usize, usize)> {
    let all = blocks(source);
    let first_title = all
        .iter()
        .find(|block| block.kind == BlockKind::Heading && block.level == 1)
        .map(|block| (block.start, block.end));
    let mut ranges = Vec::new();
    for block in &all {
        match block.kind {
            BlockKind::Frontmatter
            | BlockKind::Fence
            | BlockKind::IndentedCode
            | BlockKind::Bom => {
                continue;
            }
            _ => {}
        }
        if Some((block.start, block.end)) == first_title {
            continue;
        }
        let text = &source[block.start..block.end];
        let mut segment = block.start;
        let mut index = 0;
        while index < text.len() {
            if text[index..].starts_with("%%") {
                if let Some(close) = text[index + 2..].find("%%") {
                    let stop = index + 2 + close + 2;
                    if segment < block.start + index {
                        ranges.push((segment, block.start + index));
                    }
                    segment = block.start + stop;
                    index = stop;
                    continue;
                }
                break;
            }
            if text.as_bytes()[index] == b'`' {
                let ticks = text[index..].bytes().take_while(|&b| b == b'`').count();
                if let Some(close) = text[index + ticks..].find(&"`".repeat(ticks)) {
                    let stop = index + ticks + close + ticks;
                    if segment < block.start + index {
                        ranges.push((segment, block.start + index));
                    }
                    segment = block.start + stop;
                    index = stop;
                    continue;
                }
            }
            index += text[index..].chars().next().map_or(1, |c| c.len_utf8());
        }
        if segment < block.end {
            ranges.push((segment, block.end));
        }
    }
    ranges
}

/// The plan `extract_section` applies (or, with `dry_run`, only reports):
/// the section's bytes, both notes' new texts, and every link edit that
/// keeps inbound heading links resolving. The plan is applied as one
/// reviewed batch; with `dry_run` nothing is written.
#[derive(Debug, Serialize)]
pub struct ExtractPlan {
    pub path: String,
    pub heading: String,
    pub new_path: String,
    pub dry_run: bool,
    /// The moved section as written into the new note.
    pub section: String,
    /// What stays in the source note, in its place.
    pub source_after: String,
    /// The new note before any link edits inside the section.
    pub new_note_before: String,
    /// The new note after link edits inside the section.
    pub new_note_after: String,
    /// Link edits in other notes (inbound heading links retargeted).
    pub link_updates: Vec<crate::moves::LinkUpdate>,
    /// Link problems that block the extraction (typed refusals).
    pub problems: Vec<ExtractProblem>,
}

/// One link that cannot keep its meaning when its section moves.
#[derive(Clone, Debug, Serialize)]
pub struct ExtractProblem {
    pub path: String,
    pub start_byte: usize,
    pub end_byte: usize,
    /// `outside_write_scope` or `unrepresentable`.
    pub reason: String,
}

impl Vault {
    /// Plans extracting the section under `heading` in `path` into the new
    /// note `new_path`, leaving a `[[stem]]` link in its place. The
    /// section is the heading line and everything under it until a heading
    /// of the same or higher level. Links into the moved section from
    /// other notes are retargeted to the new note (keeping anchor and
    /// alias); links inside the section are rewritten for the new note's
    /// folder. The whole change is one batch: create the new note, edit
    /// the source, edit every retargeted note. With `dry_run` nothing is
    /// written. Refusals are typed: heading not found, the new note
    /// exists, `link_problems`, and the batch journal's own refusals.
    #[allow(clippy::too_many_arguments)]
    pub fn extract_section(
        &self,
        path: &str,
        heading: &str,
        new_path: &str,
        dry_run: bool,
        reason: Option<&str>,
        batch_id: Option<&str>,
    ) -> Result<ExtractPlan, VaultError> {
        crate::audit::valid_reason(reason)?;
        let heading = heading.trim().trim_start_matches('#').trim();
        if heading.is_empty()
            || crate::sheets::is_not_markdown_path(new_path)
            || crate::sheets::is_sheet_path(new_path)
            || !new_path.to_ascii_lowercase().ends_with(".md")
            || pkm_core::portable::check_relative_path(new_path).is_err()
            || new_path
                .split('/')
                .any(|segment| segment.starts_with('.') && segment != "." && segment != "..")
            || new_path == path
        {
            return Err(VaultError::InvalidNotePath);
        }
        self.check_write(Path::new(path))?;
        self.check_write(Path::new(new_path))?;
        if self.read_note(new_path).is_ok() {
            return Err(VaultError::Io(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "the new note already exists",
            )));
        }
        let note = self.read_note(path)?;
        let source = note.source();
        let nl = if source.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        let all = blocks(source);
        let heading_text = |block: &pkm_core::blocks::Block| -> String {
            source[block.content_start..block.content_end]
                .trim()
                .to_owned()
        };
        let start_block = all
            .iter()
            .position(|block| {
                block.kind == BlockKind::Heading
                    && heading_text(block).eq_ignore_ascii_case(heading)
            })
            .ok_or_else(|| VaultError::Attachment {
                code: "heading_not_found",
                message: format!("{path} has no heading {heading:?}"),
            })?;
        let level = all[start_block].level;
        let mut end = source.len();
        for block in &all[start_block + 1..] {
            if block.kind == BlockKind::Heading && block.level <= level {
                end = block.start;
                break;
            }
        }
        let section_start = all[start_block].start;
        let section = &source[section_start..end];
        let stem = new_path
            .rsplit('/')
            .next()
            .unwrap_or(new_path)
            .strip_suffix(".md")
            .unwrap_or(new_path);
        let link_line = format!("[[{stem}]]");
        let mut source_after = String::with_capacity(source.len());
        source_after.push_str(&source[..section_start]);
        source_after.push_str(&link_line);
        if end < source.len() {
            source_after.push_str(nl);
        }
        source_after.push_str(&source[end..]);

        let notes = self.scanned()?;
        let files: Vec<String> = {
            let mut all_files = self.list_files()?;
            all_files.retain(|p| p != new_path);
            all_files.push(new_path.to_owned());
            all_files.sort();
            all_files
        };
        // Outgoing links of the section, rewritten for the new folder.
        let section_edits = rewrite_section_links(path, new_path, section, &files);
        let section_refs: Vec<&pkm_retrieval::link_update::LinkEdit> =
            section_edits.iter().collect();
        let new_note_after = pkm_retrieval::link_update::apply_link_edits(section, &section_refs);

        // Inbound heading links from other notes.
        let mut problems: Vec<ExtractProblem> = Vec::new();
        let mut link_updates: Vec<crate::moves::LinkUpdate> = Vec::new();
        let resolver_paths: Vec<String> = notes.iter().map(|n| n.path.clone()).collect();
        let resolver = LinkResolver::new(resolver_paths);
        for other in &notes {
            if other.path == path {
                continue;
            }
            let mut edits_here: Vec<(usize, usize, String)> = Vec::new();
            for link in metadata::links_to(&other.source, &["md"]) {
                if link.heading.as_deref() != Some(heading) {
                    continue;
                }
                if resolver.resolve(&other.path, &link).as_deref() != Some(path) {
                    continue;
                }
                match rewrite_heading_link(&other.path, &other.source, &link, new_path) {
                    Some(edit) => edits_here.push(edit),
                    None => problems.push(ExtractProblem {
                        path: other.path.clone(),
                        start_byte: link.start_byte,
                        end_byte: link.end_byte,
                        reason: "unrepresentable".to_owned(),
                    }),
                }
            }
            if !edits_here.is_empty() {
                if !self.can_write_path(&other.path) {
                    for (start, end, _) in &edits_here {
                        problems.push(ExtractProblem {
                            path: other.path.clone(),
                            start_byte: *start,
                            end_byte: *end,
                            reason: "outside_write_scope".to_owned(),
                        });
                    }
                    continue;
                }
                for (start, end, inserted) in edits_here {
                    link_updates.push(crate::moves::LinkUpdate {
                        path: other.path.clone(),
                        expected_revision: other.revision.clone(),
                        start_byte: start,
                        end_byte: end,
                        replacement: inserted,
                    });
                }
            }
        }
        link_updates.sort();
        let plan = ExtractPlan {
            path: path.to_owned(),
            heading: heading.to_owned(),
            new_path: new_path.to_owned(),
            dry_run,
            section: section.to_owned(),
            source_after: source_after.clone(),
            new_note_before: section.to_owned(),
            new_note_after: new_note_after.clone(),
            link_updates: link_updates.clone(),
            problems: problems.clone(),
        };
        if !problems.is_empty() {
            return Err(VaultError::Io(io::Error::new(
                io::ErrorKind::InvalidData,
                format!(
                    "link_problems: {} link(s) cannot be retargeted",
                    problems.len()
                ),
            )));
        }
        if dry_run {
            return Ok(plan);
        }
        let total = 2 + link_updates.len();
        if total > 6 {
            return Err(VaultError::Io(io::Error::new(
                io::ErrorKind::InvalidData,
                format!(
                    "too many items ({total} > 6): apply through preview_batch and apply_batch with this plan"
                ),
            )));
        }
        let batch_id_owned = batch_id
            .map(str::to_owned)
            .unwrap_or_else(|| format!("extract-{path}-{heading}"));
        let mut items: Vec<BatchItem> = Vec::new();
        items.push(BatchItem {
            item_id: "new-note".to_owned(),
            path: new_path.to_owned(),
            operation: BatchOperation::Create {
                source: new_note_after.clone(),
                create_folders: true,
            },
        });
        let mut source_replacement = link_line.clone();
        if end < source.len() {
            source_replacement.push_str(nl);
        }
        items.push(BatchItem {
            item_id: "source".to_owned(),
            path: path.to_owned(),
            operation: BatchOperation::Edit {
                expected_revision: note.revision().to_string(),
                start_byte: section_start,
                end_byte: end,
                replacement: source_replacement,
            },
        });
        for (index, update) in link_updates.iter().enumerate() {
            items.push(BatchItem {
                item_id: format!("link-{index}"),
                path: update.path.clone(),
                operation: BatchOperation::Edit {
                    expected_revision: update.expected_revision.clone(),
                    start_byte: update.start_byte,
                    end_byte: update.end_byte,
                    replacement: update.replacement.clone(),
                },
            });
        }
        let result = self.apply_batch(crate::batch::BatchRequest {
            batch_id: batch_id_owned,
            items,
            reason: reason.map(str::to_owned),
            now: None,
            time_zone: None,
        })?;
        for item in &result.items {
            if let BatchOutcome::Rejected { reason, .. } = &item.outcome {
                return Err(VaultError::Io(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("extract item {} rejected: {reason}", item.item_id),
                )));
            }
        }
        Ok(plan)
    }
}

/// The folder a note is in; "" at the top of the vault.
fn folder_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

fn encode_path(path: &str) -> String {
    let mut encoded = String::with_capacity(path.len());
    for ch in path.chars() {
        match ch {
            ' ' => encoded.push_str("%20"),
            '%' => encoded.push_str("%25"),
            '#' => encoded.push_str("%23"),
            '<' => encoded.push_str("%3C"),
            '>' => encoded.push_str("%3E"),
            other => encoded.push(other),
        }
    }
    encoded
}

/// Rewrites the section's outgoing links so each keeps resolving to the
/// same file from `new_path`'s folder. Edits are in section coordinates.
fn rewrite_section_links(
    from_path: &str,
    new_path: &str,
    section: &str,
    files: &[String],
) -> Vec<pkm_retrieval::link_update::LinkEdit> {
    let resolver = LinkResolver::new(files.iter().cloned());
    let mut edits = Vec::new();
    for link in metadata::links_to(section, pkm_retrieval::link_update::MOVABLE_EXTENSIONS) {
        let Some(target) = resolver.resolve(from_path, &link) else {
            continue;
        };
        let inserted = match link.kind {
            LinkKind::Wikilink | LinkKind::Embed => wikilink_target(&link, &target),
            LinkKind::Markdown => {
                let rel = pkm_retrieval::link_update::relative_to(folder_of(new_path), &target);
                encode_path(&rel)
            }
        };
        let Some((start, end, _)) = target_span(section, &link) else {
            continue;
        };
        if &section[start..end] == inserted.as_str() {
            continue;
        }
        edits.push(pkm_retrieval::link_update::LinkEdit {
            path: new_path.to_owned(),
            start_byte: start,
            end_byte: end,
            removed: section[start..end].to_owned(),
            inserted,
        });
    }
    edits
}

fn wikilink_target(link: &pkm_retrieval::metadata::Link, target: &str) -> String {
    let keep_md = link.target.to_ascii_lowercase().ends_with(".md");
    if link.target.contains('/') {
        // Path-styled stays path-styled with the full vault path.
        if keep_md {
            target.to_owned()
        } else {
            target.strip_suffix(".md").unwrap_or(target).to_owned()
        }
    } else {
        let stem = target
            .rsplit('/')
            .next()
            .unwrap_or(target)
            .strip_suffix(".md")
            .unwrap_or(target);
        if keep_md {
            format!("{stem}.md")
        } else {
            stem.to_owned()
        }
    }
}

/// Rewrites one inbound heading link's file part to `new_path`, keeping
/// heading, alias, and style. `source_path` is the linking note.
fn rewrite_heading_link(
    source_path: &str,
    source: &str,
    link: &pkm_retrieval::metadata::Link,
    new_path: &str,
) -> Option<(usize, usize, String)> {
    let (start, end, _angle) = target_span(source, link)?;
    let inserted = match link.kind {
        LinkKind::Wikilink | LinkKind::Embed => wikilink_target(link, new_path),
        LinkKind::Markdown => encode_path(&pkm_retrieval::link_update::relative_to(
            folder_of(source_path),
            new_path,
        )),
    };
    Some((start, end, inserted))
}
