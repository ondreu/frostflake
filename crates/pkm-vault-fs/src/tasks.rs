//! Task queries across the vault for agents and the daily view.

use std::io;

use serde::Serialize;

use pkm_retrieval::metadata::{self, TagMatch, Task, tag_matches};

use crate::search::visit_notes;
use crate::{Vault, VaultError};

/// Tasks per page at most.
pub const MAX_TASK_LIMIT: usize = 100;

/// Which task states to return.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TaskStateFilter {
    #[default]
    Open,
    Done,
    /// Every state, including cancelled and custom marks.
    Any,
}

/// Filters for [`Vault::list_tasks`]. Every given filter must match.
#[derive(Debug, Default)]
pub struct TaskQuery<'a> {
    /// Vault-relative folder; `None` for the whole vault.
    pub folder: Option<&'a str>,
    pub state: TaskStateFilter,
    /// Inclusive bounds on the due date (`YYYY-MM-DD`). A bound excludes
    /// tasks without a due date.
    pub due_from: Option<&'a str>,
    pub due_to: Option<&'a str>,
    /// Tags required on the task line or on its note (normalized).
    pub tags: &'a [&'a str],
    /// How `tags` match: with [`TagMatch::Descendants`] a filter also matches
    /// tags below it.
    pub tag_match: TagMatch,
    /// The global filter tag (`#task`): only checkbox lines carrying that
    /// exact normalized tag are tasks, and the tag leaves their text and
    /// tag list. `None` (the default) keeps every checkbox. See
    /// [`metadata::tasks_filtered`].
    pub global_filter: Option<&'a str>,
}

#[derive(Debug, Serialize)]
pub struct TaskHit {
    pub path: String,
    /// Revision of the whole note; edit a task with it and the byte range.
    pub revision: String,
    #[serde(flatten)]
    pub task: Task,
}

#[derive(Debug, Serialize)]
pub struct TaskPage {
    pub tasks: Vec<TaskHit>,
    /// A position: tasks added or removed meanwhile do not expire it.
    pub next_cursor: Option<String>,
}

/// Sort key: due date (tasks without one last), path, then byte offset.
fn sort_key(path: &str, task: &Task) -> String {
    format!(
        "{}\t{path}\t{:012}",
        task.due.as_deref().unwrap_or("~"),
        task.start_byte
    )
}

impl Vault {
    /// Lists checkbox tasks that match `query`, sorted by due date, path, and
    /// position, `limit` per page (1-100).
    pub fn list_tasks(
        &self,
        query: &TaskQuery<'_>,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<TaskPage, VaultError> {
        let limit = limit.clamp(1, MAX_TASK_LIMIT);
        if cursor.is_some_and(|cursor| cursor.split('\t').count() != 3) {
            return Err(VaultError::InvalidCursor);
        }
        let folder = query
            .folder
            .map(|folder| folder.trim_matches('/'))
            .filter(|folder| !folder.is_empty());
        let required: Vec<String> = query
            .tags
            .iter()
            .map(|tag| metadata::normalize_tag(tag))
            .filter(|tag| !tag.is_empty())
            .collect();
        let mut found: Vec<(String, TaskHit)> = Vec::new();
        let mut visited: Vec<String> = Vec::new();
        visit_notes(
            &self.root,
            "",
            &self.access,
            &mut |directory, name, path| {
                if folder.is_some_and(|folder| {
                    !path
                        .strip_prefix(folder)
                        .is_some_and(|rest| rest.starts_with('/'))
                }) {
                    return Ok(());
                }
                let Some(parsed) = self.cached_note(directory, name.as_ref(), path)? else {
                    return Ok(());
                };
                visited.push(path.to_owned());
                // The unfiltered task lines are cached; a global filter is
                // rarer and re-derives from the cached source.
                let cached_tasks;
                let tasks: &[Task] = match query.global_filter {
                    None => parsed.tasks(),
                    Some(filter) => {
                        cached_tasks = metadata::tasks_filtered(&parsed.source, Some(filter));
                        &cached_tasks
                    }
                };
                let revision = parsed.revision.as_ref();
                for task in tasks.iter().cloned() {
                    let state_ok = match query.state {
                        TaskStateFilter::Open => task.state == "open",
                        TaskStateFilter::Done => task.state == "done",
                        TaskStateFilter::Any => true,
                    };
                    let due = task.due.as_deref();
                    let due_ok = query
                        .due_from
                        .is_none_or(|from| due.is_some_and(|due| due >= from))
                        && query
                            .due_to
                            .is_none_or(|to| due.is_some_and(|due| due <= to));
                    let tags_ok = required.iter().all(|filter| {
                        task.tags
                            .iter()
                            .chain(parsed.tags().iter())
                            .any(|tag| tag_matches(tag, filter, query.tag_match))
                    });
                    if !(state_ok && due_ok && tags_ok) {
                        continue;
                    }
                    let key = sort_key(path, &task);
                    if cursor.is_some_and(|cursor| key.as_str() <= cursor) {
                        continue;
                    }
                    found.push((
                        key,
                        TaskHit {
                            path: path.to_owned(),
                            revision: revision.to_owned(),
                            task,
                        },
                    ));
                }
                Ok(())
            },
        )?;
        self.evict_note_cache(&visited)?;
        found.sort_by(|a, b| a.0.cmp(&b.0));
        let more = found.len() > limit;
        found.truncate(limit);
        let next_cursor = more
            .then(|| found.last().map(|(key, _)| key.clone()))
            .flatten();
        Ok(TaskPage {
            tasks: found.into_iter().map(|(_, hit)| hit).collect(),
            next_cursor,
        })
    }
}

pub use pkm_core::tasks::{DEFAULT_GLOBAL_FILTER, TASKS_SETTINGS_PATH};

/// One task of a `tasks` query result, with its note revision for edits.
#[derive(Debug, serde::Serialize)]
pub struct QueryTaskHit {
    pub path: String,
    pub revision: String,
    #[serde(flatten)]
    pub task: pkm_core::tasks_query::QueryTask,
}

/// One `group by` bucket of a query result, in display order.
#[derive(Debug, serde::Serialize)]
pub struct QueryTaskGroup {
    pub key: String,
    pub tasks: Vec<QueryTaskHit>,
}

/// The outcome of one `tasks` query: the flat list, the groups, and the
/// display flags of the block.
#[derive(Debug, serde::Serialize)]
pub struct TaskQueryResult {
    pub tasks: Vec<QueryTaskHit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub groups: Vec<QueryTaskGroup>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hide: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub show: Vec<String>,
}

impl Vault {
    /// Runs one `tasks` query block over this vault's task index: every
    /// note's tasks (any state, under the vault's global filter) with the
    /// nearest preceding heading, evaluated by the pure core against
    /// `today` (`YYYY-MM-DD`; the vault's local date when omitted). An
    /// unsupported instruction is `invalid_task_query`, naming the line;
    /// the block source is never modified.
    pub fn query_tasks(
        &self,
        source: &str,
        today: Option<&str>,
    ) -> Result<TaskQueryResult, VaultError> {
        let query = pkm_core::tasks_query::parse(source)
            .map_err(|error| VaultError::InvalidTaskQuery(error.to_string()))?;
        let global_filter = self.task_filter()?;
        let filter = (!global_filter.is_empty()).then_some(global_filter.as_str());
        let mut tasks: Vec<pkm_core::tasks_query::QueryTask> = Vec::new();
        let mut revisions: Vec<String> = Vec::new();
        let mut visited: Vec<String> = Vec::new();
        visit_notes(
            &self.root,
            "",
            &self.access,
            &mut |directory, name, path| {
                let Some(parsed) = self.cached_note(directory, name.as_ref(), path)? else {
                    return Ok(());
                };
                visited.push(path.to_owned());
                // Task lines and their heading rows come from the parse
                // cache under the vault's global filter: a repeat scan
                // re-derives neither (the unfiltered lines are a clone of
                // the cached Arc slice's contents).
                let task_rows = parsed.tasks_for(filter)?;
                let heading_rows = parsed.task_headings_for(filter.unwrap_or(""), &task_rows)?;
                let revision = parsed.revision.as_ref();
                for (task, (_, heading)) in task_rows.iter().zip(heading_rows.iter()) {
                    revisions.push(revision.to_owned());
                    tasks.push(pkm_core::tasks_query::QueryTask {
                        path: path.to_owned(),
                        line: task.line,
                        start_byte: task.start_byte,
                        end_byte: task.end_byte,
                        status: task.state.clone(),
                        text: task.text.clone(),
                        due: task.due.clone(),
                        scheduled: task.scheduled.clone(),
                        start: task.start.clone(),
                        created: task.created.clone(),
                        completion: task.completion.clone(),
                        priority: task.priority.clone(),
                        repeat: task.repeat.clone(),
                        tags: task.tags.clone(),
                        heading: heading.clone(),
                    });
                }
                Ok(())
            },
        )?;
        self.evict_note_cache(&visited)?;
        let today_owned;
        let today = match today {
            Some(today) => today.to_owned(),
            None => {
                let now = crate::typed::resolve_now(None, None)?;
                let clock = crate::typed::local_time(&now)?;
                today_owned = format!("{:04}-{:02}-{:02}", clock.year, clock.month, clock.day);
                today_owned
            }
        };
        let result = pkm_core::tasks_query::evaluate(&query, &tasks, &today);
        if !result.error.is_empty() {
            return Err(VaultError::InvalidTaskQuery(format!(
                "invalid_today: {today:?} is not a YYYY-MM-DD date"
            )));
        }
        let by_position: std::collections::HashMap<(String, usize), String> = tasks
            .iter()
            .zip(revisions.iter())
            .map(|(task, revision)| ((task.path.clone(), task.line), revision.clone()))
            .collect();
        let mut convert = |task: pkm_core::tasks_query::QueryTask| QueryTaskHit {
            revision: by_position
                .get(&(task.path.clone(), task.line))
                .cloned()
                .unwrap_or_default(),
            path: task.path.clone(),
            task,
        };
        Ok(TaskQueryResult {
            tasks: result.tasks.into_iter().map(&mut convert).collect(),
            groups: result
                .groups
                .into_iter()
                .map(|group| QueryTaskGroup {
                    key: group.key,
                    tasks: group.tasks.into_iter().map(&mut convert).collect(),
                })
                .collect(),
            hide: result.hide,
            show: result.show,
        })
    }
}

/// Structured fields [`Vault::add_task_fields`] composes into a task
/// line. Dates may be `YYYY-MM-DD` or natural words; see that method.
#[derive(Clone, Copy, Debug, Default)]
pub struct AddTaskFields<'a> {
    pub due: Option<&'a str>,
    pub scheduled: Option<&'a str>,
    pub start: Option<&'a str>,
    pub priority: Option<&'a str>,
    pub repeat: Option<&'a str>,
    pub tags: &'a [&'a str],
}

/// Composes structured fields into `text` (see [`Vault::add_task_fields`]).
fn compose_fields(
    text: &str,
    fields: &AddTaskFields<'_>,
    today: &str,
) -> Result<String, VaultError> {
    let mut parts: Vec<String> = vec![text.to_owned()];
    let date = |name: &str, value: Option<&str>| -> Result<Option<String>, VaultError> {
        match value {
            None => Ok(None),
            Some(value) => pkm_core::task_dates::parse_natural_date(value, today)
                .map(Some)
                .ok_or_else(|| {
                    VaultError::InvalidTaskText(format!(
                        "the {name} date {value:?} is not a date (try 2026-12-20, tomorrow, or next friday)"
                    ))
                }),
        }
    };
    let has = |emoji: &str, key: &str| {
        text.contains(emoji)
            || text.contains(&format!("[{key}::"))
            || text.contains(&format!("({key}::"))
    };
    if let Some(due) = date("due", fields.due)?
        && !has("\u{1f4c5}", "due")
    {
        parts.push(format!("\u{1f4c5} {due}"));
    }
    if let Some(scheduled) = date("scheduled", fields.scheduled)?
        && !has("\u{23f3}", "scheduled")
    {
        parts.push(format!("\u{23f3} {scheduled}"));
    }
    if let Some(start) = date("start", fields.start)?
        && !has("\u{1f6eb}", "start")
    {
        parts.push(format!("\u{1f6eb} {start}"));
    }
    if let Some(priority) = fields.priority {
        let emoji = match priority.trim().to_lowercase().as_str() {
            "highest" => "\u{1f53a}",
            "high" => "\u{23eb}",
            "medium" => "\u{1f53c}",
            "low" => "\u{23ec}",
            "lowest" => "\u{1f53d}",
            other => {
                return Err(VaultError::InvalidTaskText(format!(
                    "the priority {other:?} is not one of highest, high, medium, low, lowest"
                )));
            }
        };
        let any_priority = [
            "\u{1f53a}",
            "\u{23eb}",
            "\u{1f53c}",
            "\u{23ec}",
            "\u{1f53d}",
        ]
        .iter()
        .any(|e| text.contains(*e));
        if !any_priority && !text.contains("[priority::") && !text.contains("(priority::") {
            parts.push(emoji.to_owned());
        }
    }
    if let Some(repeat) = fields.repeat {
        let repeat = repeat.trim();
        if !repeat.is_empty()
            && !text.contains("\u{1f501}")
            && !text.contains("[repeat::")
            && !text.contains("(repeat::")
        {
            parts.push(format!("\u{1f501} {repeat}"));
        }
    }
    for tag in fields.tags {
        let tag = tag.trim();
        if !tag.is_empty() {
            let normalized = tag.strip_prefix('#').unwrap_or(tag);
            if !text
                .split_whitespace()
                .any(|word| word.trim_start_matches('#') == normalized)
            {
                parts.push(format!("#{normalized}"));
            }
        }
    }
    Ok(parts.join(" "))
}

/// What [`Vault::add_task`] wrote.
#[derive(Debug, Serialize)]
pub struct AddTaskReceipt {
    pub path: String,
    pub revision: String,
    pub start_byte: usize,
    pub end_byte: usize,
}

impl Vault {
    /// The global filter tag of this vault: `#task` when it has no setting,
    /// or the `filter` string of `.frostflake/tasks.json`. An empty filter
    /// makes every checkbox a task. Config files are outside folder scopes.
    pub fn task_filter(&self) -> Result<String, VaultError> {
        pkm_core::tasks::task_filter(self.read_config(TASKS_SETTINGS_PATH)?.as_deref())
            .map_err(VaultError::InvalidTaskSettings)
    }

    /// Appends one checkbox line to `target`, or to today's daily note when
    /// no target is given. A missing daily note is created through the daily
    /// notes path; the append is one revision-checked patch through the
    /// shared write path, so every other byte of the note stays.
    ///
    /// `daily_settings` names where today's note lives when no `target` is
    /// given. The app UI always passes the settings the Daily view uses
    /// (the device's, or the vault convention only after the user chose
    /// "Use them"), so a UI task lands in the same file the Daily view
    /// shows. MCP passes the vault's detected convention when its caller
    /// omits settings — the documented behaviour for following an external
    /// vault's own structure, and the only remaining silent fallback.
    pub fn add_task(
        &self,
        text: &str,
        target: Option<&str>,
        now: Option<&str>,
        writable: bool,
        daily_settings: Option<&pkm_daily::DailySettings>,
    ) -> Result<AddTaskReceipt, VaultError> {
        self.add_task_fields(text, target, now, writable, None, daily_settings)
    }

    /// Like [`Vault::add_task`], with structured fields composed into the
    /// line in Obsidian Tasks syntax (emoji dates/priority/repeat, as
    /// [`pkm_core::tasks::append_line`] writes the filter tag): `due`,
    /// `scheduled`, `start` accept `YYYY-MM-DD` or natural words
    /// (`tomorrow`, `fri`, `next week`) resolved against today; `priority`
    /// is a priority name; `repeat` is the rule text (`every week`); `tags`
    /// are extra `#tag`s. A field already written in `text` wins and is
    /// not duplicated; fields are appended in due, scheduled, start,
    /// priority, repeat, tags order before the filter tag. An unparseable
    /// date or priority is `InvalidTaskText` naming the field.
    pub fn add_task_fields(
        &self,
        text: &str,
        target: Option<&str>,
        now: Option<&str>,
        writable: bool,
        fields: Option<&AddTaskFields<'_>>,
        daily_settings: Option<&pkm_daily::DailySettings>,
    ) -> Result<AddTaskReceipt, VaultError> {
        if !writable {
            return Err(VaultError::ReadOnly);
        }
        let text = text.trim();
        if text.is_empty() || text.contains(['\n', '\r']) {
            return Err(VaultError::InvalidTaskText(
                "task text must be one non-empty line".to_owned(),
            ));
        }
        let now = crate::typed::resolve_now(now, None)?;
        let clock = crate::typed::local_time(&now)?;
        let today = format!("{:04}-{:02}-{:02}", clock.year, clock.month, clock.day);
        // Today's daily note under the caller's settings (the app UI's
        // effective settings, or MCP's vault convention); the defaults
        // when none are given — never a silent detected convention here.
        let settings = daily_settings.cloned().unwrap_or_default();
        let daily_path = pkm_daily::daily_path(&today, &settings).map_err(VaultError::Daily)?;
        let path = target
            .map(str::to_owned)
            .unwrap_or_else(|| daily_path.clone());
        let (source, revision) = match self.read_note(&path) {
            Ok(note) => (note.source().to_owned(), note.revision()),
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => {
                if target.is_some() && path != daily_path {
                    return Err(VaultError::Io(error));
                }
                let receipt = self.daily_note(&today, &settings, Some(&now), writable)?;
                let note = self.read_note(&receipt.path)?;
                (note.source().to_owned(), note.revision())
            }
            Err(error) => return Err(error),
        };
        let text = match fields {
            Some(fields) => compose_fields(text, fields, &today)?,
            None => text.to_owned(),
        };
        let filter = self.task_filter()?;
        let (start, replacement) = pkm_core::tasks::append_line(&source, &text, &filter)
            .map_err(|message| VaultError::InvalidTaskText(message.to_owned()))?;
        let note = self.edit_note(&path, revision, start..start, &replacement)?;
        Ok(AddTaskReceipt {
            path,
            revision: note.revision().to_string(),
            start_byte: start,
            end_byte: start + replacement.len(),
        })
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn filters_sort_and_paginate_tasks() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("Daily")).unwrap();
        fs::write(
            root.path().join("Daily/2026-12-06.md"),
            "---\ntags: [daily]\n---\n- [ ] Late [due:: 2026-12-20]\n- [ ] Soon [due:: 2026-12-07] #ops\n- [x] Done [due:: 2026-12-01]\n- [ ] Someday\n",
        )
        .unwrap();
        fs::write(
            root.path().join("Ops.md"),
            "- [ ] Pump [due:: 2026-12-07] #ops\n",
        )
        .unwrap();
        let vault = Vault::open(root.path()).unwrap();

        let open = vault.list_tasks(&TaskQuery::default(), None, 2).unwrap();
        let texts: Vec<_> = open
            .tasks
            .iter()
            .map(|hit| hit.task.text.as_str())
            .collect();
        assert_eq!(texts, ["Soon #ops", "Pump #ops"]);
        let next = vault
            .list_tasks(&TaskQuery::default(), open.next_cursor.as_deref(), 10)
            .unwrap();
        let texts: Vec<_> = next
            .tasks
            .iter()
            .map(|hit| hit.task.text.as_str())
            .collect();
        assert_eq!(texts, ["Late", "Someday"]);
        assert!(next.next_cursor.is_none());

        let ranged = TaskQuery {
            due_from: Some("2026-12-07"),
            due_to: Some("2026-12-10"),
            folder: Some("Daily"),
            ..TaskQuery::default()
        };
        let hits = vault.list_tasks(&ranged, None, 10).unwrap();
        assert_eq!(hits.tasks.len(), 1);
        assert_eq!(hits.tasks[0].path, "Daily/2026-12-06.md");
        let source = fs::read_to_string(root.path().join("Daily/2026-12-06.md")).unwrap();
        let task = &hits.tasks[0].task;
        assert_eq!(
            &source[task.start_byte..task.end_byte],
            "- [ ] Soon [due:: 2026-12-07] #ops"
        );

        let tagged = TaskQuery {
            tags: &["daily"],
            state: TaskStateFilter::Any,
            ..TaskQuery::default()
        };
        assert_eq!(vault.list_tasks(&tagged, None, 10).unwrap().tasks.len(), 4);
        let done = TaskQuery {
            state: TaskStateFilter::Done,
            ..TaskQuery::default()
        };
        assert_eq!(vault.list_tasks(&done, None, 10).unwrap().tasks.len(), 1);
        assert!(matches!(
            vault.list_tasks(&TaskQuery::default(), Some("bogus"), 10),
            Err(VaultError::InvalidCursor)
        ));

        // The global filter keeps only lines carrying that exact tag, and
        // the tag leaves their display text.
        let filtered = TaskQuery {
            state: TaskStateFilter::Any,
            global_filter: Some("#ops"),
            ..TaskQuery::default()
        };
        let hits = vault.list_tasks(&filtered, None, 10).unwrap();
        let texts: Vec<_> = hits
            .tasks
            .iter()
            .map(|hit| hit.task.text.as_str())
            .collect();
        assert_eq!(texts, ["Soon", "Pump"]);
        assert!(hits.tasks[0].task.tags.is_empty());
        let none_filtered = TaskQuery {
            state: TaskStateFilter::Any,
            global_filter: Some("#task"),
            ..TaskQuery::default()
        };
        assert_eq!(
            vault
                .list_tasks(&none_filtered, None, 10)
                .unwrap()
                .tasks
                .len(),
            0
        );
    }

    #[test]
    fn tag_filter_matches_descendants_unless_exact() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("Home.md"), "#area/home\n- [ ] Fix sink\n").unwrap();
        let vault = Vault::open(root.path()).unwrap();
        let by_tags = |tags: &'static [&'static str], tag_match| TaskQuery {
            tags,
            tag_match,
            ..TaskQuery::default()
        };
        let found = |query: &TaskQuery<'_>| vault.list_tasks(query, None, 10).unwrap().tasks.len();

        assert_eq!(found(&by_tags(&["area"], TagMatch::Descendants)), 1);
        assert_eq!(found(&by_tags(&["area"], TagMatch::Exact)), 0);
        assert_eq!(found(&by_tags(&["area/home"], TagMatch::Exact)), 1);
        assert_eq!(found(&by_tags(&["area/home"], TagMatch::Descendants)), 1);
        assert_eq!(found(&by_tags(&["are"], TagMatch::Descendants)), 0);
    }
}
