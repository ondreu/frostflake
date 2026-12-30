//! A task that is a note of its own: an object of type `Task`.
//!
//! One owner for a task's fields, always. A simple task owns them on its
//! line (`- [ ] … #task [due:: …]`); an object owns them in its
//! frontmatter, and a line that shows it holds only a wikilink. Nothing is
//! mirrored, so the two can never disagree. Converting moves the fields
//! from the line into a new note and leaves the link in the line's place.

use std::collections::{BTreeMap, HashSet};

use pkm_core::task_dates::parse_clock;
use pkm_objects::{ObjectTemplate, ObjectType, plan_object};
use serde::Deserialize;
use serde_json::{Map, Value};

use crate::metadata::{
    self, Task, TaskChanges, TaskField, TaskPatch, completion_action, date_at, edit_frontmatter,
    frontmatter, id_list, normalize_tag, priority_of, task_state, valid_field_value, valid_id,
};

/// The object type whose notes are tasks.
pub const TASK_TYPE: &str = "Task";

/// The status word written to an object's `status` property.
fn status_word(status: &str) -> &str {
    match status {
        "open" => "Todo",
        "in_progress" => "In progress",
        "done" => "Done",
        "cancelled" => "Cancelled",
        other => other,
    }
}

/// The task state a `status` property names; an unknown word stays itself.
fn status_of(word: &str) -> String {
    match word.trim().to_lowercase().replace(['_', '-'], " ").as_str() {
        "" | "todo" | "to do" | "open" => "open".into(),
        "in progress" | "doing" => "in_progress".into(),
        "done" | "completed" | "complete" => "done".into(),
        "cancelled" | "canceled" => "cancelled".into(),
        _ => word.trim().to_owned(),
    }
}

fn text_of(value: Option<&Value>) -> Option<String> {
    let text = match value? {
        Value::String(text) => text.trim().to_owned(),
        Value::Number(number) => number.to_string(),
        _ => return None,
    };
    (!text.is_empty()).then_some(text)
}

/// The task a note is, or `None` when it is not an object of type Task.
/// `title` is the note's name; the byte range is empty, because no line of
/// the note is the task.
pub fn object_task(source: &str, title: &str) -> Option<Task> {
    // Cheap refusal first: every note of a vault passes through here.
    if !source.trim_start_matches('\u{feff}').starts_with("---") {
        return None;
    }
    let Value::Object(fields) = frontmatter(source)?.value? else {
        return None;
    };
    if fields.get("type").and_then(Value::as_str) != Some(TASK_TYPE) {
        return None;
    }
    let text = |field: TaskField| text_of(fields.get(field.name()));
    let mut invalid_dates = Vec::new();
    let mut date = |field: TaskField| {
        let written = text(field)?;
        let date = date_at(&written);
        if date.is_none() {
            invalid_dates.push(field.name().to_owned());
        }
        date
    };
    let due = date(TaskField::Due);
    let scheduled = date(TaskField::Scheduled);
    let start = date(TaskField::Start);
    let created = date(TaskField::Created);
    let completion = date(TaskField::Completion);
    let cancelled = date(TaskField::Cancelled);
    let list = |key: &str| match fields.get(key) {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| text_of(Some(item)))
            .collect::<Vec<_>>()
            .join(","),
        other => text_of(other).unwrap_or_default(),
    };
    let mut tags: Vec<String> = list("tags")
        .split([',', ' '])
        .map(normalize_tag)
        .filter(|tag| !tag.is_empty())
        .collect();
    tags.sort();
    tags.dedup();
    Some(Task {
        line: 1,
        start_byte: 0,
        end_byte: 0,
        state: status_of(&text_of(fields.get("status")).unwrap_or_default()),
        text: title.to_owned(),
        due,
        scheduled,
        start,
        created,
        completion,
        time: text(TaskField::Time).as_deref().and_then(parse_clock),
        priority: text(TaskField::Priority).as_deref().and_then(priority_of),
        repeat: text(TaskField::Repeat),
        cancelled,
        id: text(TaskField::Id).filter(|id| valid_id(id)),
        depends_on: id_list(&list(TaskField::DependsOn.name())),
        on_completion: text(TaskField::OnCompletion)
            .as_deref()
            .and_then(completion_action),
        invalid_dates,
        indent: 0,
        object: true,
        twin: false,
        tags,
        detail: body_start(source),
        detail_end: 0,
    })
}

/// How a task's own note starts, for a list: its text without the
/// properties and a heading over all of it, at most [`BODY_SHOWN`] letters.
fn body_start(source: &str) -> String {
    let body = frontmatter(source).map_or(source, |own| &source[own.end_byte..]);
    let mut body = body.trim_start_matches(['\r', '\n']);
    if body.starts_with("# ") {
        body = body.split_once('\n').map_or("", |(_, rest)| rest);
    }
    let body = body.trim_matches(['\r', '\n']).trim_end();
    let shown: String = body.chars().take(BODY_SHOWN).collect();
    let shown = shown.replace("\r\n", "\n");
    if body.chars().nth(BODY_SHOWN).is_some() {
        shown.trim_end().to_owned() + "…"
    } else {
        shown
    }
}

const BODY_SHOWN: usize = 400;

fn field_value(field: TaskField, value: &str) -> Value {
    if field == TaskField::DependsOn {
        Value::Array(id_list(value).into_iter().map(Value::String).collect())
    } else {
        Value::String(value.to_owned())
    }
}

/// Plans one save on a task object as one patch inside its frontmatter;
/// `None` when nothing changes. Its words are the note's name, so a text
/// change is refused (`object_title`): renaming the note is a move, which
/// also updates the links to it. Completing a recurring object moves the
/// same note to its next dates and stamps the completion, so the folder
/// does not fill with copies.
pub fn plan_object_update(
    source: &str,
    changes: &TaskChanges,
) -> Result<Option<TaskPatch>, &'static str> {
    let task = object_task(source, "").ok_or("invalid_task")?;
    if changes.text.is_some() {
        return Err("object_title");
    }
    if changes.detail.is_some() {
        // The text of a task with a page is that page.
        return Err("object_detail");
    }
    let mut set = Map::new();
    let mut remove: Vec<String> = Vec::new();
    // Values as they will read after this save, for the recurrence.
    let mut dates = [task.due.clone(), task.scheduled.clone(), task.start.clone()];
    let mut repeat = task.repeat.clone();
    for (field, value) in &changes.fields {
        let value = value
            .as_deref()
            .map(|value| valid_field_value(*field, value))
            .transpose()?;
        match field {
            TaskField::Due => dates[0] = value.clone(),
            TaskField::Scheduled => dates[1] = value.clone(),
            TaskField::Start => dates[2] = value.clone(),
            TaskField::Repeat => repeat = value.clone(),
            _ => {}
        }
        match value {
            Some(value) => {
                set.insert(field.name().to_owned(), field_value(*field, &value));
            }
            None => remove.push(field.name().to_owned()),
        }
    }
    if let Some(tags) = &changes.tags {
        let tags: Vec<Value> = tags
            .iter()
            .map(|tag| tag.trim().trim_start_matches('#').to_owned())
            .filter(|tag| !tag.is_empty())
            .map(Value::String)
            .collect();
        if tags.is_empty() {
            remove.push("tags".into());
        } else {
            set.insert("tags".into(), Value::Array(tags));
        }
    }
    if let Some(status) = &changes.status
        && *status != task.state
    {
        let named = matches!(
            status.as_str(),
            "open" | "in_progress" | "done" | "cancelled"
        );
        if !named && (status.trim().is_empty() || status.contains(['\n', '\r'])) {
            return Err("invalid_status");
        }
        let today = || {
            date_at(&changes.today)
                .filter(|date| *date == changes.today)
                .ok_or("invalid_date")
        };
        let next = (status == "done")
            .then(|| next_dates(repeat.as_deref(), &dates, &changes.today))
            .flatten();
        let written = if next.is_some() { "open" } else { status };
        set.insert("status".into(), Value::String(status_word(written).into()));
        for (state, field) in [
            ("done", TaskField::Completion),
            ("cancelled", TaskField::Cancelled),
        ] {
            let key = field.name().to_owned();
            if status == state {
                if next.is_some() || !set.contains_key(&key) {
                    set.insert(key, Value::String(today()?));
                }
            } else if task.state == state && !set.contains_key(&key) {
                remove.push(key);
            }
        }
        if let Some(next) = next {
            for (field, value) in [
                (TaskField::Due, next.due),
                (TaskField::Scheduled, next.scheduled),
                (TaskField::Start, next.start),
            ] {
                if let Some(value) = value {
                    set.insert(field.name().to_owned(), Value::String(value));
                }
            }
        }
    }
    remove.retain(|key| !set.contains_key(key));
    Ok(edit_frontmatter(source, &set, &remove)?
        .map(|edit| TaskPatch::new(edit.start_byte, edit.end_byte, edit.replacement)))
}

fn next_dates(
    repeat: Option<&str>,
    [due, scheduled, start]: &[Option<String>; 3],
    today: &str,
) -> Option<pkm_core::task_dates::NextDates> {
    let rule = pkm_core::task_dates::parse_repeat(repeat?)?;
    pkm_core::task_dates::next_dates_owned(
        &rule,
        pkm_core::task_dates::TaskDates {
            due: due.as_deref(),
            scheduled: scheduled.as_deref(),
            start: start.as_deref(),
        },
        today,
    )
}

/// Everything one conversion writes: a new note, and one line's patch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConvertPlan {
    pub path: String,
    pub source: String,
    pub patch: TaskPatch,
}

/// The words of a task as a note name: links keep their label, and
/// emphasis marks go.
pub fn plain_title(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(open) = rest.find("[[") {
        let Some(close) = rest[open..].find("]]") else {
            break;
        };
        out.push_str(&rest[..open]);
        let inner = &rest[open + 2..open + close];
        out.push_str(inner.rsplit(['|', '/']).next().unwrap_or(inner));
        rest = &rest[open + close + 2..];
    }
    out.push_str(rest);
    out.replace(['*', '`', '[', ']'], "")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Plans turning the task line at `start_byte..end_byte` into an object:
/// the type's own folder, file name and template, the line's fields as
/// properties, and a wikilink (with the line's indentation, list marker and
/// block id) in the line's place. The task's detail becomes the text of the
/// new note, and leaves this one. `taken` are the vault's paths; a name in
/// use gets a number, also when the note with it is in another folder: links
/// by that name keep leading there, and the name alone leads to the new note. Tasks under the task stay where they are.
#[allow(clippy::too_many_arguments)]
pub fn plan_convert(
    source: &str,
    start_byte: usize,
    end_byte: usize,
    filter: &str,
    kind: &ObjectType,
    template: &str,
    now: pkm_objects::LocalTime,
    taken: &[String],
) -> Result<ConvertPlan, &'static str> {
    let task = metadata::tasks_filtered(source, (!filter.is_empty()).then_some(filter))
        .into_iter()
        .find(|task| task.start_byte == start_byte && task.end_byte == end_byte)
        .ok_or("invalid_task")?;
    if !task.invalid_dates.is_empty() {
        // A property cannot hold the unreadable text, and dropping it
        // would lose what the user wrote.
        return Err("invalid_date");
    }
    let (words, tags) = metadata::split_trailing_tags(&task.text);
    let (words, block) = match words.rsplit_once(' ') {
        Some((head, id)) if id.starts_with('^') && id.len() > 1 => {
            (head.trim_end().to_owned(), Some(id.to_owned()))
        }
        _ => (words, None),
    };
    // Tags before a block id are closing tags too.
    let (words, tags) = if block.is_some() {
        metadata::split_trailing_tags(&words)
    } else {
        (words, tags)
    };
    let title = plain_title(&words);
    let used: HashSet<String> = taken.iter().map(|path| path.to_lowercase()).collect();
    // What is in the Trash or another hidden folder is no note a link leads to.
    let names: HashSet<String> = taken
        .iter()
        .filter(|path| !path.split('/').any(|part| part.starts_with('.')))
        .map(|path| crate::links::stem(path))
        .collect();
    let mut planned = None;
    for number in 1..=200 {
        let name = if number == 1 {
            title.clone()
        } else {
            format!("{title} {number}")
        };
        let next = plan_object(
            ObjectTemplate {
                kind,
                source: template,
            },
            &name,
            now,
            &BTreeMap::new(),
        )
        .map_err(|error| error.code())?;
        if !used.contains(&next.path.to_lowercase())
            && !names.contains(&crate::links::stem(&next.path))
        {
            planned = Some((name, next));
            break;
        }
    }
    let (name, planned) = planned.ok_or("exists")?;

    let mut set = Map::new();
    set.insert(
        "status".into(),
        Value::String(status_word(&task.state).into()),
    );
    let mut put = |field: TaskField, value: &Option<String>| {
        if let Some(value) = value {
            set.insert(field.name().to_owned(), field_value(field, value));
        }
    };
    put(TaskField::Due, &task.due);
    put(TaskField::Scheduled, &task.scheduled);
    put(TaskField::Start, &task.start);
    put(TaskField::Time, &task.time);
    put(TaskField::Created, &task.created);
    put(TaskField::Completion, &task.completion);
    put(TaskField::Cancelled, &task.cancelled);
    put(TaskField::Priority, &task.priority);
    put(TaskField::Repeat, &task.repeat);
    put(TaskField::Id, &task.id);
    put(TaskField::OnCompletion, &task.on_completion);
    if !task.depends_on.is_empty() {
        put(TaskField::DependsOn, &Some(task.depends_on.join(",")));
    }
    if !tags.is_empty() {
        set.insert(
            "tags".into(),
            Value::Array(tags.into_iter().map(Value::String).collect()),
        );
    }
    let mut object = planned.source;
    if let Some(edit) = edit_frontmatter(&object, &set, &[])? {
        object.replace_range(edit.start_byte..edit.end_byte, &edit.replacement);
    }
    // Words the file name cannot say (links, emphasis) stay in the note.
    if words != name && words != title {
        if !object.ends_with('\n') {
            object.push('\n');
        }
        object.push_str(&format!("\n{words}\n"));
    }
    let object = with_body(object, &task.detail);

    let line = &source[start_byte..end_byte];
    let mark = line.find('[').ok_or("invalid_task")?;
    let file = planned.path.rsplit('/').next().unwrap_or(&planned.path);
    let target = file.strip_suffix(".md").unwrap_or(file);
    let label: String = name.replace(['|', '[', ']'], "");
    let link = if label == target {
        format!("[[{target}]]")
    } else {
        format!("[[{target}|{label}]]")
    };
    let block = block.map(|id| format!(" {id}")).unwrap_or_default();
    let patch = TaskPatch::new(
        start_byte,
        task.whole_end(),
        format!("{}{link}{block}", &line[..mark]),
    );
    Ok(ConvertPlan {
        path: planned.path,
        source: object,
        patch,
    })
}

/// A new note with more text below what it has.
pub fn with_body(mut source: String, body: &str) -> String {
    let body = body.replace("\r\n", "\n");
    let body = body.trim_matches('\n').trim_end();
    if body.is_empty() {
        return source;
    }
    let eol = if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    if !source.is_empty() {
        if !source.ends_with('\n') {
            source.push_str(eol);
        }
        source.push_str(eol);
    }
    source.push_str(&body.replace('\n', eol));
    source.push_str(eol);
    source
}

/// [`plan_convert`] from the host's JSON: `{start_byte, end_byte, filter,
/// type, template, now, paths}` and optional text for the new note (`under`), where `type` is the vault's Task type (or
/// null for the built-in one) and `now` is `YYYY-MM-DDTHH:MM`. Answers
/// `{path, source, patch}`.
pub fn convert_json(source: &str, request: &str) -> Result<String, &'static str> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Request {
        start_byte: usize,
        end_byte: usize,
        filter: String,
        #[serde(rename = "type")]
        kind: Option<ObjectType>,
        template: Option<String>,
        now: String,
        paths: Vec<String>,
        #[serde(default)]
        under: String,
    }
    let request: Request = serde_json::from_str(request).map_err(|_| "invalid_request")?;
    let kind = match request.kind {
        Some(kind) => kind,
        None => default_task_type(),
    };
    let template = request
        .template
        .or_else(|| pkm_objects::default_template(TASK_TYPE).map(str::to_owned))
        .ok_or("missing_template")?;
    let now = local_time(&request.now).ok_or("invalid_request")?;
    let plan = plan_convert(
        source,
        request.start_byte,
        request.end_byte,
        &request.filter,
        &kind,
        &template,
        now,
        &request.paths,
    )?;
    Ok(serde_json::json!({
        "path": plan.path,
        "source": with_body(plan.source, &request.under),
        "patch": {
            "start_byte": plan.patch.start_byte,
            "end_byte": plan.patch.end_byte,
            "replacement": plan.patch.replacement,
        },
    })
    .to_string())
}

/// The built-in Task type, for a vault that declares none.
pub fn default_task_type() -> ObjectType {
    pkm_objects::default_types()
        .get(TASK_TYPE)
        .expect("the default types include Task")
        .clone()
}

/// `YYYY-MM-DDTHH:MM…` as a local time.
fn local_time(text: &str) -> Option<pkm_objects::LocalTime> {
    let date = date_at(text)?;
    let clock = text.get(11..16).unwrap_or("00:00");
    let (hour, minute) = clock.split_once(':')?;
    Some(pkm_objects::LocalTime {
        year: date[..4].parse().ok()?,
        month: date[5..7].parse().ok()?,
        day: date[8..10].parse().ok()?,
        hour: hour.parse().ok()?,
        minute: minute.parse().ok()?,
    })
}

/// Whether a status character or word is one of the four the app names.
pub fn is_named_status(status: &str) -> bool {
    [' ', 'x', '-', '/']
        .into_iter()
        .any(|mark| task_state(mark) == status)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: pkm_objects::LocalTime = pkm_objects::LocalTime {
        year: 2026,
        month: 12,
        day: 22,
        hour: 9,
        minute: 5,
    };

    fn convert(source: &str, taken: &[&str]) -> Result<ConvertPlan, &'static str> {
        let task = metadata::tasks_filtered(source, Some("#task")).remove(0);
        plan_convert(
            source,
            task.start_byte,
            task.end_byte,
            "#task",
            &default_task_type(),
            pkm_objects::default_template(TASK_TYPE).unwrap(),
            NOW,
            &taken
                .iter()
                .map(|path| (*path).to_owned())
                .collect::<Vec<_>>(),
        )
    }

    #[test]
    fn converting_moves_every_field_and_leaves_only_a_link() {
        let source = "Before\r\n  - [/] Ship it #web #task [due:: 2026-12-30] ⏫ [id:: ship] [dependsOn:: a, b] ^ref\r\n    detail\r\n";
        let plan = convert(source, &[]).unwrap();
        assert_eq!(plan.path, "Tasks/Ship it.md");
        assert_eq!(plan.patch.replacement, "  - [[Ship it]] ^ref");
        let mut after = source.to_owned();
        after.replace_range(
            plan.patch.start_byte..plan.patch.end_byte,
            &plan.patch.replacement,
        );
        assert_eq!(
            after, "Before\r\n  - [[Ship it]] ^ref\r\n",
            "the detail moved into the note"
        );
        assert!(plan.source.ends_with("\n\ndetail\n"), "{:?}", plan.source);
        let task = object_task(&plan.source, "Ship it").unwrap();
        assert!(task.object);
        assert_eq!(task.state, "in_progress");
        assert_eq!(task.due.as_deref(), Some("2026-12-30"));
        assert_eq!(task.priority.as_deref(), Some("high"));
        assert_eq!(task.id.as_deref(), Some("ship"));
        assert_eq!(task.depends_on, ["a", "b"]);
        assert_eq!(task.tags, ["web"]);
        assert!(!plan.source.contains("#task"), "{}", plan.source);
    }

    #[test]
    fn converting_leaves_a_name_of_another_folder_to_its_note() {
        let source = "- [ ] Call Ada #task\n";
        // Links by name to `People/Call Ada.md` keep leading there.
        let plan = convert(source, &["People/call ada.md"]).unwrap();
        assert_eq!(plan.path, "Tasks/Call Ada 2.md");
        assert_eq!(plan.patch.replacement, "- [[Call Ada 2]]");
        // The Trash holds no name.
        let plan = convert(source, &[".trash/Call Ada.md"]).unwrap();
        assert_eq!(plan.path, "Tasks/Call Ada.md");
    }

    #[test]
    fn converting_never_reuses_a_name_and_keeps_what_a_name_cannot_say() {
        let plan = convert(
            "- [ ] Call [[People/Ada|Ada]] **now** #task\n",
            &["tasks/call ada now.md"],
        )
        .unwrap();
        assert_eq!(plan.path, "Tasks/Call Ada now 2.md");
        assert!(plan.source.contains("Call [[People/Ada|Ada]] **now**"));
        assert_eq!(
            convert("- [ ] X #task [due:: someday]\n", &[]),
            Err("invalid_date")
        );
    }

    #[test]
    fn an_object_update_touches_only_its_frontmatter() {
        let source =
            "---\ntype: Task\nstatus: Todo # mine\ncustom: keep\n---\n# Title\n\n- [ ] sub\n";
        let changes = TaskChanges {
            status: Some("done".into()),
            fields: vec![(TaskField::Due, Some("2026-12-24".into()))],
            today: "2026-12-22".into(),
            ..TaskChanges::default()
        };
        let patch = plan_object_update(source, &changes).unwrap().unwrap();
        let mut after = source.to_owned();
        after.replace_range(patch.start_byte..patch.end_byte, &patch.replacement);
        assert!(after.contains("\ncustom: keep\n"));
        assert!(after.ends_with("---\n# Title\n\n- [ ] sub\n"));
        assert!(after.contains("# mine"));
        let task = object_task(&after, "Title").unwrap();
        assert_eq!(task.state, "done");
        assert_eq!(task.completion.as_deref(), Some("2026-12-22"));
        let reopened = TaskChanges {
            status: Some("open".into()),
            today: "2026-12-23".into(),
            ..TaskChanges::default()
        };
        let patch = plan_object_update(&after, &reopened).unwrap().unwrap();
        after.replace_range(patch.start_byte..patch.end_byte, &patch.replacement);
        let task = object_task(&after, "Title").unwrap();
        assert_eq!((task.state.as_str(), task.completion), ("open", None));
    }

    #[test]
    fn a_recurring_object_moves_to_its_next_date_in_place() {
        let source = "---\ntype: Task\nstatus: Todo\ndue: 2026-12-20\nrepeat: every month\n---\n";
        let changes = TaskChanges {
            status: Some("done".into()),
            today: "2026-12-22".into(),
            ..TaskChanges::default()
        };
        let patch = plan_object_update(source, &changes).unwrap().unwrap();
        let mut after = source.to_owned();
        after.replace_range(patch.start_byte..patch.end_byte, &patch.replacement);
        let task = object_task(&after, "Rent").unwrap();
        assert_eq!(task.state, "open");
        assert_eq!(task.due.as_deref(), Some("2027-01-20"));
        assert_eq!(task.completion.as_deref(), Some("2026-12-22"));
    }

    #[test]
    fn only_a_note_of_type_task_is_a_task_object() {
        assert!(object_task("---\ntype: Book\n---\n", "x").is_none());
        assert!(object_task("# type: Task\n", "x").is_none());
        let task = object_task("---\ntype: Task\ndue: soon\nstatus: Waiting\n---\n", "x").unwrap();
        assert_eq!(task.invalid_dates, ["due"]);
        assert_eq!(task.state, "Waiting");
    }

    #[test]
    fn the_time_of_a_task_with_a_page_is_a_property() {
        let source = "---\ntype: Task\ndue: 2026-12-24\ntime: 9:00\n---\n";
        assert_eq!(
            object_task(source, "Call").unwrap().time.as_deref(),
            Some("09:00")
        );
        let changes = TaskChanges {
            fields: vec![(TaskField::Time, Some("3pm".into()))],
            ..TaskChanges::default()
        };
        let patch = plan_object_update(source, &changes).unwrap().unwrap();
        let mut changed = source.to_owned();
        changed.replace_range(patch.start_byte..patch.end_byte, &patch.replacement);
        assert_eq!(
            object_task(&changed, "Call").unwrap().time.as_deref(),
            Some("15:00")
        );
    }
}
