//! Task queries across the vault for agents and the daily view.

use std::collections::{BTreeMap, HashMap};
use std::io;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use pkm_core::tasks_query::{self, QueryScope, QueryTask};
use pkm_retrieval::metadata::{self, TagMatch, Task, tag_matches};
use pkm_retrieval::task_api::{self, query_task};
use pkm_retrieval::task_objects;

use crate::bases::is_template_file;
use crate::found_tasks::MOST_TASKS;
use crate::note_cache::{Need, NoteTasks};
use crate::object_transactions::TaskConversion;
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
        let templates = self.templates_folder();
        let mut found: Vec<(String, TaskHit)> = Vec::new();
        let filter = query.global_filter.filter(|filter| !filter.is_empty());
        let notes = self.scan_notes(Need::Tasks(filter), |path| {
            folder.is_none_or(|folder| {
                path.strip_prefix(folder)
                    .is_some_and(|rest| rest.starts_with('/'))
            }) && !is_template_file(path, &templates)
        })?;
        notes.each(|path, parsed| {
            let tasks = parsed.tasks_for(path, filter)?.tasks;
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
        })?;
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
#[derive(Clone, Debug, serde::Serialize)]
pub struct QueryTaskHit {
    pub revision: String,
    #[serde(flatten)]
    pub task: QueryTask,
}

/// One `group by` bucket of a query result, in display order.
#[derive(Debug, serde::Serialize)]
pub struct QueryTaskGroup {
    pub key: String,
    /// One key per `group by` line, outermost first.
    pub keys: Vec<String>,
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
    pub group_by: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hide: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub show: Vec<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub short: bool,
    /// How many tasks matched before a limit cut the list.
    pub total: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub explain: Vec<String>,
}

/// How many tasks a query looks at at a time.
const PART: usize = 100_000;

impl Vault {
    /// Every task of the vault under `global_filter` (`None` or empty for
    /// every checkbox), in any state, with the heading above it: task
    /// lines, and notes that are Task objects. By path and position.
    pub fn index_tasks(
        &self,
        global_filter: Option<&str>,
    ) -> Result<Vec<QueryTaskHit>, VaultError> {
        let filter = global_filter.filter(|filter| !filter.is_empty());
        let templates = self.templates_folder();
        let mut hits: Vec<QueryTaskHit> = Vec::new();
        let notes = self.scan_notes(Need::Tasks(filter), |path| {
            !is_template_file(path, &templates)
        })?;
        notes.each(|path, parsed| {
            // Tasks and their heading rows come from the parse cache:
            // a repeat scan re-derives neither.
            let NoteTasks { tasks, headings } = parsed.tasks_for(path, filter)?;
            for (task, (_, heading)) in tasks.iter().zip(headings.iter()) {
                hits.push(QueryTaskHit {
                    revision: parsed.revision.as_ref().to_owned(),
                    task: query_task(path, task, heading.clone()),
                });
            }
            Ok(())
        })?;
        Ok(hits)
    }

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
        self.query_tasks_in(source, today, None)
    }

    /// [`Vault::query_tasks`] for a block that stands in the note `path`,
    /// so `{{query.file.path}}` and `query.file` mean that note.
    pub fn query_tasks_in(
        &self,
        source: &str,
        today: Option<&str>,
        path: Option<&str>,
    ) -> Result<TaskQueryResult, VaultError> {
        let settings = self.task_settings()?;
        let own = path.map(|path| self.read_note(path)).transpose()?;
        let own = own.map(|note| match metadata::frontmatter(note.source()) {
            Some(metadata::Frontmatter {
                value: Some(Value::Object(fields)),
                ..
            }) => fields,
            _ => Map::new(),
        });
        let mut query = tasks_query::parse_in(
            source,
            QueryScope {
                settings: Some(&settings),
                file: path,
                properties: own.as_ref(),
            },
        )
        .map_err(|error| VaultError::InvalidTaskQuery(error.to_string()))?;
        // No window shows more; `total` says how many there are.
        query.limit = Some(
            query
                .limit
                .map_or(MOST_TASKS, |limit| limit.min(MOST_TASKS)),
        );
        let today = match today {
            Some(today) => today.to_owned(),
            None => self.local_today(None)?,
        };
        // One after another: each has many tasks in its hands.
        let _alone = self.known_tasks.query.lock();
        let (result, revisions) = self.run_query(&query, &settings, &today, PART)?;
        if !result.error.is_empty() {
            let message = if result.error == "invalid_today" {
                format!("invalid_today: {today:?} is not a YYYY-MM-DD date")
            } else {
                result.error
            };
            return Err(VaultError::InvalidTaskQuery(message));
        }
        let convert = |task: QueryTask| QueryTaskHit {
            revision: revisions.get(&task.path).cloned().unwrap_or_default(),
            task,
        };
        Ok(TaskQueryResult {
            tasks: result.tasks.into_iter().map(convert).collect(),
            groups: result
                .groups
                .into_iter()
                .map(|group| QueryTaskGroup {
                    key: group.key,
                    keys: group.keys,
                    tasks: group.tasks.into_iter().map(convert).collect(),
                })
                .collect(),
            group_by: result.group_by,
            hide: result.hide,
            show: result.show,
            short: result.short,
            total: result.total,
            explain: result.explain,
        })
    }

    /// Looks at `part` tasks at a time and keeps those that can be shown. A
    /// query that reads all tasks at once is refused when there are too many.
    fn run_query(
        &self,
        query: &tasks_query::Query,
        settings: &pkm_core::tasks::TaskSettings,
        today: &str,
        part: usize,
    ) -> Result<(tasks_query::QueryResult, HashMap<String, String>), VaultError> {
        let filter = Some(settings.filter.as_str()).filter(|filter| !filter.is_empty());
        let templates = self.templates_folder();
        let notes = self.scan_notes(Need::Tasks(filter), |path| {
            !is_template_file(path, &templates)
        })?;
        let mut links = tasks_query::Links::default();
        if query.needs_links {
            notes.each(|path, parsed| {
                for task in parsed.tasks_for(path, filter)?.tasks.iter() {
                    links.add(&query_task(path, task, None), Some(settings));
                }
                Ok(())
            })?;
        }
        let mut vault = tasks_query::Vault {
            settings: Some(settings),
            properties: HashMap::new(),
        };
        let mut revisions: HashMap<String, String> = HashMap::new();
        let (mut next, mut best) = (Vec::new(), Vec::new());
        let (mut total, mut problem) = (0, None);
        let mut take = |next: &mut Vec<QueryTask>,
                        best: &mut Vec<QueryTask>,
                        vault: &mut tasks_query::Vault<'_>,
                        revisions: &mut HashMap<String, String>| {
            let next = std::mem::take(next);
            match tasks_query::choose(query, next, best, today, vault, &links) {
                Ok(matched) => total += matched,
                Err(error) => problem = Some(error),
            }
            let shown: std::collections::HashSet<&str> = best
                .iter()
                .map(|task: &QueryTask| task.path.as_str())
                .collect();
            revisions.retain(|path, _| shown.contains(path.as_str()));
            vault
                .properties
                .retain(|path, _| shown.contains(path.as_str()));
        };
        let mut seen = 0;
        notes.each(|path, parsed| {
            let NoteTasks { tasks, headings } = parsed.tasks_for(path, filter)?;
            if tasks.is_empty() {
                return Ok(());
            }
            seen += tasks.len();
            if query.all_tasks && seen > part {
                return Err(VaultError::InvalidTaskQuery(format!(
                    "a function that reads `allTasks` works with up to {part} tasks, and this vault has more"
                )));
            }
            for (task, (_, heading)) in tasks.iter().zip(headings.iter()) {
                next.push(query_task(path, task, heading.clone()));
            }
            revisions.insert(path.to_owned(), parsed.revision.as_ref().to_owned());
            if query.needs_properties {
                let properties = parsed.properties().as_ref().clone();
                vault.properties.insert(path.to_owned(), properties);
            }
            if next.len() >= part && !query.all_tasks {
                take(&mut next, &mut best, &mut vault, &mut revisions);
            }
            Ok(())
        })?;
        if query.all_tasks {
            let result = tasks_query::evaluate_in(query, &next, today, &vault);
            return Ok((result, revisions));
        }
        take(&mut next, &mut best, &mut vault, &mut revisions);
        let result = match problem {
            Some(error) => tasks_query::QueryResult {
                error,
                ..Default::default()
            },
            None => tasks_query::evaluate_chosen(query, &best, total, today, &vault, &links),
        };
        Ok((result, revisions))
    }

    pub(crate) fn local_today(&self, now: Option<&str>) -> Result<String, VaultError> {
        let now = crate::typed::resolve_now(now, None)?;
        let clock = crate::typed::local_time(&now)?;
        Ok(format!(
            "{:04}-{:02}-{:02}",
            clock.year, clock.month, clock.day
        ))
    }
}

/// What a new task holds besides its words, for [`Vault::add_task_fields`].
#[derive(Clone, Debug, Default)]
pub struct AddTaskFields {
    /// Field values by Dataview name (`due`, `priority`, `dependsOn`, …).
    /// Dates may be `YYYY-MM-DD` or natural words.
    pub fields: BTreeMap<String, Option<String>>,
    pub tags: Vec<String>,
    /// `open` when omitted.
    pub status: Option<String>,
    /// More text, kept under the task: indented below its line, or below the
    /// properties of a task that is a note of its own.
    pub under: Option<String>,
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
        self.task_settings().map(|settings| settings.filter)
    }

    /// The whole of `.frostflake/tasks.json`: the filter tag, the vault's
    /// own statuses, query presets and the global query.
    pub fn task_settings(&self) -> Result<pkm_core::tasks::TaskSettings, VaultError> {
        pkm_core::tasks::task_settings(self.read_config(TASKS_SETTINGS_PATH)?.as_deref())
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

    /// Like [`Vault::add_task`], with structured fields: dates accept
    /// `YYYY-MM-DD` or natural words (`tomorrow`, `fri`, `next week`)
    /// resolved against today. The line is written in Dataview form, tags
    /// after the words and fields last. A field already written in `text`
    /// wins and is not duplicated. An unparseable date or priority is
    /// `InvalidTaskText` naming the field.
    pub fn add_task_fields(
        &self,
        text: &str,
        target: Option<&str>,
        now: Option<&str>,
        writable: bool,
        fields: Option<&AddTaskFields>,
        daily_settings: Option<&pkm_daily::DailySettings>,
    ) -> Result<AddTaskReceipt, VaultError> {
        if !writable {
            return Err(VaultError::ReadOnly);
        }
        let now = crate::typed::resolve_now(now, None)?;
        let today = self.local_today(Some(&now))?;
        // The line first: a refused one must not leave a new daily note.
        let none = AddTaskFields::default();
        let fields = fields.unwrap_or(&none);
        let line = task_api::new_task_line(&task_api::NewTask {
            text,
            fields: &fields.fields,
            tags: &fields.tags,
            status: fields.status.as_deref(),
            filter: &self.task_filter()?,
            today: &today,
        })
        .map_err(|error| VaultError::InvalidTaskText(error.message.unwrap_or(error.code)))?;
        // Today's daily note under the caller's settings (the app UI's
        // effective settings, or MCP's vault convention); the defaults
        // when none are given — never a silent detected convention here.
        let settings = daily_settings.cloned().unwrap_or_default();
        let daily_path = self.daily_note_path(&today, &settings)?;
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
        let (start, replacement) = task_api::append(
            &source,
            &task_api::with_under(&line, fields.under.as_deref().unwrap_or("")),
        );
        let saved = self.edit_note_with_receipt(&path, revision, start..start, &replacement)?;
        let start = saved.saved_at(start);
        Ok(AddTaskReceipt {
            path,
            revision: saved.note.revision().to_string(),
            start_byte: start,
            end_byte: start + replacement.len(),
        })
    }
}

/// A batch id for one conversion, unique on this machine.
pub fn convert_batch_id() -> String {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |time| time.as_nanos());
    format!("task-object-{stamp}")
}

/// What [`Vault::convert_task`] wrote.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct ConvertTaskReceipt {
    /// The new object, and its revision.
    pub path: String,
    pub revision: String,
    /// The note that held the task line, its revision now, and the range
    /// the link took.
    pub note: String,
    pub note_revision: String,
    pub start_byte: usize,
    pub end_byte: usize,
}

impl Vault {
    /// Turns the task at `line` (1-based) or at a trailing block id into an
    /// object: a new note of the vault's Task type that owns the task's
    /// fields as properties, and a wikilink where the line was. Both are
    /// written or neither, also through a crash (see
    /// [`Vault::recover_object_operations`]). A retry with the same
    /// `batch_id` answers for the first attempt instead of converting again.
    pub fn convert_task(
        &self,
        batch_id: &str,
        path: &str,
        expected_revision: Option<&str>,
        line: Option<usize>,
        task_id: Option<&str>,
        now: Option<&str>,
    ) -> Result<ConvertTaskReceipt, VaultError> {
        let refused = |code: &str| {
            VaultError::InvalidTaskText(match code {
                "invalid_task" => "no such task line or id in this note".to_owned(),
                "invalid_date" => "a date of this task cannot be read; correct it first".to_owned(),
                code => format!("the task cannot become a note: {code}"),
            })
        };
        let types = self.object_types()?;
        let kind = types
            .get(task_objects::TASK_TYPE)
            .cloned()
            .unwrap_or_else(task_objects::default_task_type);
        let template = self.read_template(&kind)?;
        let now = crate::typed::resolve_now(now, None)?;
        let filter = self.task_filter()?;
        let inputs = crate::batch::batch_fingerprint(&(path, expected_revision, line, task_id))?;
        self.run_task_conversion(batch_id, inputs, || {
            let note = self.read_note(path)?;
            if expected_revision.is_some_and(|expected| expected != note.revision().to_string()) {
                return Err(VaultError::Edit(pkm_core::EditError::StaleRevision {
                    actual: note.revision(),
                }));
            }
            let tasks = metadata::tasks_filtered(
                note.source(),
                (!filter.is_empty()).then_some(filter.as_str()),
            );
            let task = crate::digest::find_task(&tasks, line, task_id)
                .ok_or_else(|| refused("invalid_task"))?;
            let mut taken = Vec::new();
            // Every note, also those this client may not read: the name alone
            // must lead to the new note.
            visit_notes(
                &self.root,
                "",
                &crate::access::Access::default(),
                &mut |_, _, path| {
                    taken.push(path.to_owned());
                    Ok(())
                },
            )?;
            let plan = task_objects::plan_convert(
                note.source(),
                task.start_byte,
                task.end_byte,
                &filter,
                &kind,
                &template,
                crate::typed::local_time(&now)?,
                &taken,
            )
            .map_err(refused)?;
            Ok(TaskConversion {
                path: plan.path,
                source: self.with_new_dates(plan.source, &now)?,
                note_path: path.to_owned(),
                start_byte: plan.patch.start_byte,
                end_byte: plan.patch.end_byte,
                replacement: plan.patch.replacement,
                note,
            })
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
