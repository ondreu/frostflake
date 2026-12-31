//! One door to everything the apps ask about tasks, as JSON: the browser's
//! lazy module and the desktop app both call [`call`], so they cannot read
//! or plan a task differently. Nothing here touches a file. Every change
//! comes back as a byte patch the host writes at the note's revision.

use std::collections::{BTreeMap, HashMap};

use pkm_core::task_dates;
use pkm_core::tasks::TaskSettings;
use pkm_core::tasks_query::{self, QueryScope, QueryTask, Vault};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::metadata::{
    self, Task, TaskChanges, TaskEdit, TaskField, dataview_line, priority_of, trailing_block_id,
};
use crate::task_move;
use crate::task_objects;

/// A refusal: a stable code, and words when there is something to say.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TaskError {
    pub code: String,
    pub message: Option<String>,
}

impl From<&'static str> for TaskError {
    fn from(code: &'static str) -> Self {
        Self {
            code: code.to_owned(),
            message: None,
        }
    }
}

impl TaskError {
    fn new(code: &str, message: String) -> Self {
        Self {
            code: code.to_owned(),
            message: Some(message),
        }
    }

    pub fn json(&self) -> String {
        json!({ "code": self.code, "message": self.message }).to_string()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    /// The settings file's text (`source`; empty when it is missing).
    Settings {},
    /// The tasks of one note.
    List {
        path: String,
        #[serde(default)]
        filter: Option<String>,
    },
    /// Runs the query block in `source` over the vault's tasks.
    Query {
        today: String,
        tasks: Vec<QueryTask>,
        /// The settings file's text; empty when it is missing.
        #[serde(default)]
        settings: String,
        /// The note the block stands in.
        #[serde(default)]
        path: Option<String>,
        /// Frontmatter by note path, when the query reads properties.
        #[serde(default)]
        properties: HashMap<String, Map<String, Value>>,
    },
    /// Whether the block in `source` reads frontmatter properties.
    QueryNeeds {
        #[serde(default)]
        settings: String,
        #[serde(default)]
        path: Option<String>,
    },
    /// Plans one edit; see [`metadata::task_edit_json`].
    Edit { request: Value },
    /// Plans the line of a new task at the end of `source`.
    Add {
        text: String,
        #[serde(default)]
        fields: BTreeMap<String, Option<String>>,
        #[serde(default)]
        tags: Vec<String>,
        #[serde(default)]
        status: Option<String>,
        /// More text, kept indented under the line.
        #[serde(default)]
        under: String,
        filter: String,
        today: String,
    },
    /// Plans turning a task line into an object.
    Convert { request: Value },
    /// Plans moving the done tasks of one note to the end of another
    /// (`archive` is its text): the removals and the append.
    MoveDone {
        #[serde(default)]
        filter: Option<String>,
        #[serde(default)]
        archive: String,
    },
    /// Plans moving the task whose line starts at `start_byte`, with what is
    /// under it, into `target` (the text of another note; left out for the
    /// same note), at its end or under `heading`.
    Move {
        start_byte: usize,
        #[serde(default)]
        target: Option<String>,
        #[serde(default)]
        heading: Option<String>,
    },
    /// Reads dates, priority and tags out of quickly typed words.
    Quick { text: String, today: String },
    /// One date in words.
    Date { text: String, today: String },
}

/// Answers one request about `source`.
pub fn call(source: &str, request: &str) -> Result<String, TaskError> {
    let request: Request = pkm_core::request::by_op(request.as_bytes())
        .map_err(|error| TaskError::new("invalid_request", error.to_string()))?;
    match request {
        Request::Settings {} => {
            let settings = settings_of(source)?;
            Ok(serde_json::to_string(&settings).unwrap_or_default())
        }
        Request::List { path, filter } => {
            Ok(
                serde_json::to_string(&index_note(&path, source, filter.as_deref()))
                    .unwrap_or_default(),
            )
        }
        Request::Query {
            today,
            tasks,
            settings,
            path,
            properties,
        } => {
            let settings = settings_of(&settings)?;
            let query = parse_query(source, &settings, path.as_deref(), &properties)?;
            let result = tasks_query::evaluate_in(
                &query,
                &tasks,
                &today,
                &Vault {
                    settings: Some(&settings),
                    properties,
                },
            );
            if !result.error.is_empty() {
                return Err(TaskError::new("invalid_task_query", result.error));
            }
            Ok(serde_json::to_string(&result).unwrap_or_default())
        }
        Request::QueryNeeds { settings, path } => {
            // A `{{query.file.property…}}` cannot be filled in yet; that it
            // is asked for is the answer.
            let settings = settings_of(&settings)?;
            let mentions = source.contains("roperty")
                || settings.global_query.contains("roperty")
                || settings
                    .presets
                    .values()
                    .any(|text| text.contains("roperty"));
            if !mentions {
                parse_query(source, &settings, path.as_deref(), &HashMap::new())?;
            }
            Ok(json!({ "properties": mentions }).to_string())
        }
        Request::Edit { request } => Ok(metadata::task_edit_json(source, &request.to_string())?),
        Request::Convert { request } => {
            Ok(task_objects::convert_json(source, &request.to_string())?)
        }
        Request::Add {
            text,
            fields,
            tags,
            status,
            under,
            filter,
            today,
        } => {
            let line = new_task_line(&NewTask {
                text: &text,
                fields: &fields,
                tags: &tags,
                status: status.as_deref(),
                filter: &filter,
                today: &today,
            })?;
            let (start, replacement) = append(source, &with_under(&line, &under));
            Ok(json!({
                "start_byte": start,
                "end_byte": start,
                "replacement": replacement,
            })
            .to_string())
        }
        Request::MoveDone { filter, archive } => {
            let plan = task_move::plan_move_done(source, filter.as_deref());
            let (at, text) = task_move::append_moved(&archive, &plan.text);
            Ok(json!({
                "removals": plan.removals.iter().map(|(start, end)| json!({
                    "start_byte": start, "end_byte": end, "replacement": "",
                })).collect::<Vec<_>>(),
                "append": { "start_byte": at, "end_byte": at, "replacement": text },
                "moved": plan.moved,
                "kept": plan.kept,
            })
            .to_string())
        }
        Request::Move {
            start_byte,
            target,
            heading,
        } => {
            let plan = task_move::plan_move_one(
                source,
                start_byte,
                target.as_deref(),
                heading.as_deref(),
            )?;
            Ok(json!({
                "removal": { "start_byte": plan.removal.0, "end_byte": plan.removal.1, "replacement": "" },
                "insert": { "start_byte": plan.at, "end_byte": plan.at, "replacement": plan.text },
                "moved": plan.moved,
            })
            .to_string())
        }
        Request::Quick { text, today } => Ok(quick(&text, &today).to_string()),
        Request::Date { text, today } => Ok(json!({
            "date": task_dates::parse_natural_date(&text, &today),
        })
        .to_string()),
    }
}

fn settings_of(config: &str) -> Result<TaskSettings, TaskError> {
    pkm_core::tasks::task_settings((!config.trim().is_empty()).then_some(config))
        .map_err(|message| TaskError::new("invalid_task_settings", message))
}

fn parse_query(
    source: &str,
    settings: &TaskSettings,
    path: Option<&str>,
    properties: &HashMap<String, Map<String, Value>>,
) -> Result<tasks_query::Query, TaskError> {
    tasks_query::parse_in(
        source,
        QueryScope {
            settings: Some(settings),
            file: path,
            properties: path.and_then(|path| properties.get(path)),
        },
    )
    .map_err(|error| TaskError::new("invalid_task_query", error.to_string()))
}

/// The name of a note, from its path.
pub fn note_title(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.strip_suffix(".md")
        .or_else(|| name.strip_suffix(".MD"))
        .unwrap_or(name)
}

/// The tasks of one note under the filter tag (`None` or empty for every
/// checkbox): its task lines, and the note itself when it is a Task object.
pub fn note_tasks(path: &str, source: &str, filter: Option<&str>) -> Vec<Task> {
    let mut found: Vec<Task> = task_objects::object_task(source, note_title(path))
        .into_iter()
        .collect();
    found.extend(metadata::tasks_filtered(
        source,
        filter.filter(|filter| !filter.is_empty()),
    ));
    found
}

/// A note's task as the query and the apps read it.
pub fn query_task(path: &str, task: &Task, heading: Option<String>) -> QueryTask {
    QueryTask {
        path: path.to_owned(),
        line: task.line,
        start_byte: task.start_byte,
        end_byte: task.end_byte,
        status: task.state.clone(),
        text: task.text.clone(),
        title: task.title.clone(),
        due: task.due.clone(),
        scheduled: task.scheduled.clone(),
        start: task.start.clone(),
        time: task.time.clone(),
        created: task.created.clone(),
        completion: task.completion.clone(),
        cancelled: task.cancelled.clone(),
        priority: task.priority.clone(),
        repeat: task.repeat.clone(),
        id: task.id.clone(),
        depends_on: task.depends_on.clone(),
        on_completion: task.on_completion.clone(),
        invalid_dates: task.invalid_dates.clone(),
        indent: task.indent,
        object: task.object,
        twin: task.twin,
        detail: task.detail.clone(),
        detail_end: task.detail_end,
        tags: task.tags.clone(),
        heading,
    }
}

/// [`note_tasks`] with the heading above each task.
pub fn index_note(path: &str, source: &str, filter: Option<&str>) -> Vec<QueryTask> {
    let tasks = note_tasks(path, source, filter);
    if tasks.is_empty() {
        return Vec::new();
    }
    let headings: Vec<(usize, String)> = pkm_syntax::Parsed::new(source)
        .headings()
        .into_iter()
        .map(|heading| (heading.range.start, heading.text))
        .collect();
    tasks
        .iter()
        .map(|task| {
            let above = headings
                .iter()
                .rev()
                .find(|(start, _)| !task.object && *start <= task.start_byte)
                .map(|(_, text)| text.clone());
            query_task(path, task, above)
        })
        .collect()
}

/// What a new task line is made of. Date values may be words
/// (`tomorrow`); a field already written in `text` wins.
#[derive(Clone, Copy, Debug)]
pub struct NewTask<'a> {
    pub text: &'a str,
    pub fields: &'a BTreeMap<String, Option<String>>,
    pub tags: &'a [String],
    pub status: Option<&'a str>,
    pub filter: &'a str,
    pub today: &'a str,
}

/// The line of a new task, its fields in Dataview form.
pub fn new_task_line(new: &NewTask<'_>) -> Result<String, TaskError> {
    let bad = |message: String| TaskError::new("invalid_task_text", message);
    let text = new.text.trim();
    if text.is_empty() || text.contains(['\n', '\r']) {
        return Err(bad("task text must be one non-empty line".into()));
    }
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut line = dataview_line(&format!("- [ ] {text}"));
    let filter = metadata::normalize_tag(new.filter);
    let written = metadata::tasks(&line).into_iter().next();
    let written = written.ok_or_else(|| bad("this text cannot be a task".into()))?;
    let mut fields = Vec::new();
    for (name, value) in new.fields {
        let field = TaskField::from_name(name)
            .ok_or_else(|| bad(format!("{name:?} is not a task field")))?;
        let Some(value) = value.as_deref().map(str::trim).filter(|v| !v.is_empty()) else {
            continue;
        };
        if line.contains(&format!("[{name}::")) || line.contains(&format!("({name}::")) {
            continue;
        }
        let value = match field {
            TaskField::Due
            | TaskField::Scheduled
            | TaskField::Start
            | TaskField::Created
            | TaskField::Completion
            | TaskField::Cancelled => task_dates::parse_natural_date(value, new.today)
                .ok_or_else(|| {
                    bad(format!(
                        "the {name} date {value:?} is not a date (try 2026-12-20, tomorrow, or next friday)"
                    ))
                })?,
            TaskField::Time => task_dates::parse_clock(value)
                .ok_or_else(|| bad(format!("the time {value:?} is not a time (try 15:00)")))?,
            TaskField::Priority => priority_of(&value.to_lowercase()).ok_or_else(|| {
                bad(format!(
                    "the priority {value:?} is not one of highest, high, medium, low, lowest"
                ))
            })?,
            _ => value.to_owned(),
        };
        fields.push((field, Some(value)));
    }
    // The order a reader of the raw line expects, whatever order they came.
    fields.sort_by_key(|(field, _)| *field as usize);
    let mut added: Vec<String> = Vec::new();
    for tag in new.tags {
        let tag = tag.trim().trim_start_matches('#').to_owned();
        let name = metadata::normalize_tag(&tag);
        if name.is_empty() || name == filter || written.tags.contains(&name) || added.contains(&tag)
        {
            continue;
        }
        if tag.contains([' ', '\t', '\n', '\r', '[', ']']) {
            return Err(bad(format!("{tag:?} cannot be a tag")));
        }
        added.push(tag);
    }
    let block = trailing_block_id(&line).map(|at| line.split_off(at));
    line.truncate(line.trim_end().len());
    for tag in &added {
        line.push_str(&format!(" #{tag}"));
    }
    if !filter.is_empty() && !written.tags.contains(&filter) {
        line.push_str(&format!(" #{}", new.filter.trim().trim_start_matches('#')));
    }
    if let Some(block) = block {
        line.push_str(&format!(" {}", block.trim_start()));
    }
    let edit = TaskEdit::Update(Box::new(TaskChanges {
        status: new.status.map(str::to_owned),
        fields,
        today: new.today.to_owned(),
        filter: new.filter.to_owned(),
        ..TaskChanges::default()
    }));
    let end = line.len();
    // A new task never repeats itself on the spot, even one added as done.
    Ok(metadata::plan_task_edit(&line, 0, end, &edit)?.map_or(line, |patch| patch.replacement))
}

/// A task line with more text under it, indented so that it stays part of
/// the task. Every word is kept.
pub fn with_under(line: &str, under: &str) -> String {
    let under = under.replace("\r\n", "\n");
    let mut text = line.to_owned();
    let rows = under.trim_matches('\n').trim_end();
    // Directly under the task a line of dashes would make it a heading.
    let rule = |row: &str| {
        let row = row.trim();
        !row.is_empty() && (row.chars().all(|c| c == '-') || row.chars().all(|c| c == '='))
    };
    if rows.lines().next().is_some_and(rule) {
        text.push('\n');
    }
    for row in rows.lines() {
        text.push('\n');
        if !row.trim().is_empty() {
            text.push_str("  ");
            text.push_str(row);
        }
    }
    text
}

/// Where a line goes at the end of a note, in the note's line endings.
pub fn append(source: &str, line: &str) -> (usize, String) {
    let eol = if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let line = line.replace('\n', eol);
    if source.is_empty() || source.ends_with('\n') {
        (source.len(), format!("{line}{eol}"))
    } else {
        (source.len(), format!("{eol}{line}{eol}"))
    }
}

/// Reads quickly typed words: `Call Ada tomorrow !high #phone every week`
/// is the text `Call Ada`, a due date, a priority, a tag and a repeat rule.
/// Words that mean nothing stay in the text, as written.
fn quick(text: &str, today: &str) -> Value {
    let words: Vec<&str> = text.split_whitespace().collect();
    let mut kept: Vec<&str> = Vec::new();
    let mut fields: BTreeMap<&str, String> = BTreeMap::new();
    let mut tags: Vec<String> = Vec::new();
    let mut at = 0;
    'words: while at < words.len() {
        let word = words[at];
        let lower = word.to_lowercase();
        if let Some(name) = lower.strip_prefix('!')
            && let Some(priority) = priority_of(name)
        {
            fields.insert("priority", priority);
            at += 1;
            continue;
        }
        if let Some(tag) = word.strip_prefix('#')
            && !tag.is_empty()
            && !tag.contains(['#', '[', ']', '(', ')'])
        {
            tags.push(tag.to_owned());
            at += 1;
            continue;
        }
        if lower == "every" && !fields.contains_key("repeat") {
            for end in ((at + 2)..=words.len().min(at + 9)).rev() {
                let rule = words[at..end].join(" ");
                if task_dates::parse_repeat(&rule).is_some() {
                    fields.insert("repeat", rule.to_lowercase());
                    at = end;
                    continue 'words;
                }
            }
        }
        // `due friday`, `by friday`, `on friday`; `scheduled` and `start`
        // say which date is meant.
        let (field, from) = match lower.trim_end_matches(':') {
            "due" | "by" | "on" => ("due", at + 1),
            "scheduled" => ("scheduled", at + 1),
            "start" | "starts" | "starting" | "from" => ("start", at + 1),
            _ => ("due", at),
        };
        if !fields.contains_key(field) {
            for end in ((from + 1)..=words.len().min(from + 3)).rev() {
                if end > from + 1 && task_dates::parse_clock(words[end - 1]).is_some() {
                    // `2026-12-24 15:00`: the time is read after the day.
                    continue;
                }
                let phrase = words[from..end].join(" ");
                // `sat` or `sun` alone is an English word before it is a day.
                if from == at && end == from + 1 && phrase.chars().count() < 5 {
                    continue;
                }
                if let Some(date) = task_dates::parse_natural_date(&phrase, today) {
                    fields.insert(field, date);
                    at = end;
                    // `tomorrow 15:00`, `friday at 3pm`.
                    let said_at = words
                        .get(at)
                        .is_some_and(|word| word.eq_ignore_ascii_case("at"));
                    let clock = at + usize::from(said_at);
                    if !fields.contains_key("time")
                        && let Some(time) = words
                            .get(clock)
                            .and_then(|word| task_dates::parse_clock(word))
                    {
                        fields.insert("time", time);
                        at = clock + 1;
                    }
                    continue 'words;
                }
            }
        }
        kept.push(word);
        at += 1;
    }
    // `important` closes the words, as in `Call Ada tomorrow important`;
    // inside them (`Read the important letter`) it is part of the name.
    if kept.len() > 1 && !fields.contains_key("priority") {
        let priority = match kept[kept.len() - 1].to_lowercase().as_str() {
            "important" => Some("high"),
            "urgent" => Some("highest"),
            _ => None,
        };
        if let Some(priority) = priority {
            fields.insert("priority", priority.to_owned());
            kept.pop();
        }
    }
    json!({ "text": kept.join(" "), "fields": fields, "tags": tags })
}

#[cfg(test)]
mod tests {
    use super::*;

    const TODAY: &str = "2026-12-22";

    fn ask(source: &str, request: Value) -> Value {
        let answer = call(source, &request.to_string()).unwrap_or_else(|error| panic!("{error:?}"));
        serde_json::from_str(&answer).unwrap()
    }

    #[test]
    fn quick_words_become_fields_and_other_words_stay() {
        let read = |text: &str| ask("", json!({ "op": "quick", "text": text, "today": TODAY }));
        let found = read("Call Ada tomorrow !high #phone every 2 weeks when done");
        assert_eq!(found["text"], "Call Ada");
        assert_eq!(found["fields"]["due"], "2026-12-23");
        assert_eq!(found["fields"]["priority"], "high");
        assert_eq!(found["fields"]["repeat"], "every 2 weeks when done");
        assert_eq!(found["tags"], json!(["phone"]));
        let found = read("Report due in 3 days scheduled friday start 2026-12-24");
        assert_eq!(found["text"], "Report");
        assert_eq!(found["fields"]["due"], "2026-12-25");
        assert_eq!(found["fields"]["scheduled"], "2026-12-25");
        assert_eq!(found["fields"]["start"], "2026-12-24");
        let found = read("Call Ada tomorrow important #phone");
        assert_eq!(found["text"], "Call Ada");
        assert_eq!(found["fields"]["priority"], "high");
        for (words, date, time) in [
            ("Call Ada tomorrow 15:00", "2026-12-23", "15:00"),
            ("Call Ada tomorrow at 3pm", "2026-12-23", "15:00"),
            ("Call Ada 2026-12-24 9:30", "2026-12-24", "09:30"),
            ("Call in 3 days at 08:00 Ada", "2026-12-25", "08:00"),
        ] {
            let found = read(words);
            assert_eq!(found["text"], "Call Ada", "{words}");
            assert_eq!(
                found["fields"],
                json!({ "due": date, "time": time }),
                "{words}"
            );
        }
        assert_eq!(read("Meet tomorrow at noon")["text"], "Meet at noon");
        for plain in [
            "Train 15:00",
            "Read the important letter",
            "Urgent",
            "The cat sat on the mat",
            "Read every page",
            "Wow!",
            "Reply by email",
            "Sort today's mail",
        ] {
            let found = read(plain);
            assert_eq!(found["text"], plain);
            assert_eq!(found["fields"], json!({}));
        }
    }

    #[test]
    fn a_new_task_is_written_in_dataview_form() {
        let add = |source: &str, more: Value| {
            let mut request = json!({ "op": "add", "filter": "#task", "today": TODAY });
            for (key, value) in more.as_object().unwrap() {
                request[key] = value.clone();
            }
            let patch = ask(source, request);
            let at = patch["start_byte"].as_u64().unwrap() as usize;
            assert_eq!(at, source.len());
            format!("{source}{}", patch["replacement"].as_str().unwrap())
        };
        assert_eq!(
            add(
                "# Day\r\ntext",
                json!({ "text": "Call Ada", "tags": ["phone"], "fields":
                    { "repeat": "every week", "due": "tomorrow", "priority": "high" } })
            ),
            "# Day\r\ntext\r\n- [ ] Call Ada #phone #task [due:: 2026-12-23] [priority:: high] [repeat:: every week]\r\n"
        );
        // A field in the words wins, and emoji fields become Dataview ones.
        assert_eq!(
            add(
                "",
                json!({ "text": "Buy stamps \u{1f4c5} 2026-12-01 #task", "fields": { "due": "2027-01-01" } })
            ),
            "- [ ] Buy stamps [due:: 2026-12-01] #task\n"
        );
        assert_eq!(
            add(
                "",
                json!({ "text": "Done already", "status": "done", "fields": { "repeat": "every day", "due": TODAY } })
            ),
            "- [x] Done already #task [completion:: 2026-12-22] [due:: 2026-12-22] [repeat:: every day]\n"
        );
        // The time stands before the fields the Tasks plugin reads.
        assert_eq!(
            add(
                "",
                json!({ "text": "Call", "fields": { "time": "3pm", "due": "tomorrow", "repeat": "every day" } })
            ),
            "- [ ] Call #task [time:: 15:00] [due:: 2026-12-23] [repeat:: every day]\n"
        );
        let refused = call(
            "",
            &json!({ "op": "add", "filter": "#task", "today": TODAY, "text": "a", "fields": { "due": "whenever" } }).to_string(),
        )
        .unwrap_err();
        assert_eq!(refused.code, "invalid_task_text");
        assert!(refused.message.unwrap().contains("whenever"));
    }

    #[test]
    fn an_object_and_its_lines_are_listed_and_queried_together() {
        let object = "---\ntype: Task\nstatus: In progress\ndue: 2026-12-23\nproject: Boat\n---\n# Steps\n- [ ] plain step\n- [ ] real step #task\n";
        let tasks = ask(
            object,
            json!({ "op": "list", "path": "Tasks/Sand hull.md", "filter": "#task" }),
        );
        assert_eq!(tasks.as_array().unwrap().len(), 2);
        assert_eq!(tasks[0]["text"], "Sand hull");
        assert_eq!(tasks[0]["object"], true);
        assert_eq!(tasks[0]["status"], "in_progress");
        assert_eq!(tasks[1]["heading"], "Steps");
        let found = ask(
            "filter by function task.file.property('project') === 'Boat'\ndue before next week",
            json!({ "op": "query", "today": TODAY, "tasks": tasks, "path": "Home.md",
                "properties": { "Tasks/Sand hull.md": { "project": "Boat" } } }),
        );
        assert_eq!(found["tasks"][0]["text"], "Sand hull");
        assert_eq!(found["total"], 1);
        let error = call(
            "frobnicate",
            &json!({ "op": "query", "today": TODAY, "tasks": [] }).to_string(),
        )
        .unwrap_err();
        assert_eq!(error.code, "invalid_task_query");
        assert!(error.message.unwrap().contains("frobnicate"));
    }
}
