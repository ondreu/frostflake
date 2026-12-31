//! The Obsidian Tasks query language: a pure parser and evaluator over the
//! task index, for live ```` ```tasks ```` blocks.
//!
//! The syntax follows the public Tasks plugin documentation (Quick
//! Reference). One instruction per line; a line ending in `\` continues on
//! the next. A line is a filter (filters are ANDed), a `sort by`, `group
//! by`, `limit`, `hide`/`show` line, a layout word, `preset`, or
//! `explain`. Anything else is a typed [`QueryError`] naming the line; the
//! block source is never modified here. See `docs/tasks-query.md`.
//!
//! Today is injected by the caller; this module reads no clock. The `by
//! function` lines run in [`crate::task_script`], which can reach nothing
//! but the values handed to it.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as Json};

use crate::task_dates::{
    date_from_number, date_parts, day_number, format_date, parse_natural_date,
};
use crate::task_script::{self as script, Pattern, Script, Value, day_of, iso_week, period};
use crate::tasks::{TaskSettings, status_info};

/// The values one group row stands for (each with its words), and its tasks.
type Bucket = (Vec<(Value, String)>, Vec<QueryTask>);

/// One task as the query reads it: the metadata task shape plus its path
/// and the heading above it in its note.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct QueryTask {
    #[serde(default)]
    pub path: String,
    /// 1-based line number in its note.
    pub line: usize,
    #[serde(default)]
    pub start_byte: usize,
    #[serde(default)]
    pub end_byte: usize,
    /// `open`, `done`, `in_progress`, `cancelled`, or a custom mark.
    pub status: String,
    /// Display text with the recognized fields removed.
    pub text: String,
    /// The text as plain words, when that is something else.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scheduled: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
    /// `HH:MM` on the day of those dates.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completion: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub depends_on: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_completion: Option<String>,
    /// Date fields whose written value is not a real date, by name.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub invalid_dates: Vec<String>,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub indent: usize,
    /// Whether the note itself is the task (an object of type Task).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub object: bool,
    /// Whether another task of its note says exactly the same.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub twin: bool,
    /// The text indented under the line, or how an object's note starts.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub detail: String,
    /// Where that text ends in the note; 0 when there is none.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub detail_end: usize,
    #[serde(default)]
    pub tags: Vec<String>,
    /// The nearest heading above the task in its note, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heading: Option<String>,
}

fn is_zero(value: &usize) -> bool {
    *value == 0
}

/// A typed refusal of a query block: the exact source line and why.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QueryError {
    /// The offending line, verbatim (trimmed of surrounding whitespace).
    pub line: String,
    /// The whole block source, unchanged.
    pub source: String,
    pub message: String,
}

impl std::fmt::Display for QueryError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.line, self.message)
    }
}

impl std::error::Error for QueryError {}

/// What a query may know besides its own text: the vault's task settings,
/// and the note the block stands in (for `{{query.file…}}`).
#[derive(Clone, Copy, Default)]
pub struct QueryScope<'a> {
    pub settings: Option<&'a TaskSettings>,
    pub file: Option<&'a str>,
    /// The frontmatter of that note.
    pub properties: Option<&'a Map<String, Json>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DateField {
    Due,
    Scheduled,
    Start,
    Created,
    Completion,
    Cancelled,
    Happens,
}

impl DateField {
    fn values(self, task: &QueryTask) -> Vec<i64> {
        let fields: &[&Option<String>] = match self {
            Self::Due => &[&task.due],
            Self::Scheduled => &[&task.scheduled],
            Self::Start => &[&task.start],
            Self::Created => &[&task.created],
            Self::Completion => &[&task.completion],
            Self::Cancelled => &[&task.cancelled],
            Self::Happens => &[&task.start, &task.scheduled, &task.due],
        };
        fields
            .iter()
            .filter_map(|value| value.as_deref().and_then(day_of))
            .collect()
    }

    /// The one date to sort and group by: the earliest.
    fn day(self, task: &QueryTask) -> Option<i64> {
        self.values(task).into_iter().min()
    }

    fn keys(self) -> &'static [&'static str] {
        match self {
            Self::Due => &["due"],
            Self::Scheduled => &["scheduled"],
            Self::Start => &["start"],
            Self::Created => &["created"],
            Self::Completion => &["completion"],
            Self::Cancelled => &["cancelled"],
            Self::Happens => &["start", "scheduled", "due"],
        }
    }
}

const DATE_FIELDS: [(&str, DateField); 8] = [
    ("due", DateField::Due),
    ("scheduled", DateField::Scheduled),
    ("starts", DateField::Start),
    ("start", DateField::Start),
    ("created", DateField::Created),
    ("done", DateField::Completion),
    ("cancelled", DateField::Cancelled),
    ("happens", DateField::Happens),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DateOp {
    Before,
    After,
    On,
    OnOrBefore,
    OnOrAfter,
}

/// A text a filter can look into.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TextField {
    Path,
    Root,
    Folder,
    Filename,
    Heading,
    Description,
    Tags,
    Recurrence,
    StatusName,
    Id,
}

const TEXT_FIELDS: [(&str, TextField); 11] = [
    ("path", TextField::Path),
    ("root", TextField::Root),
    ("folder", TextField::Folder),
    ("filename", TextField::Filename),
    ("heading", TextField::Heading),
    ("description", TextField::Description),
    ("tags", TextField::Tags),
    ("tag", TextField::Tags),
    ("recurrence", TextField::Recurrence),
    ("status.name", TextField::StatusName),
    ("id", TextField::Id),
];

#[derive(Clone, Debug)]
enum Term {
    Done,
    /// The day range is `Query::dates[index]`, resolved against today.
    Date(DateField, DateOp, usize),
    HasDate(DateField),
    InvalidDate(DateField),
    Includes(TextField, String),
    Matches(TextField, Rc<Pattern>),
    HasTags,
    HasId,
    HasDependsOn,
    Blocked,
    Blocking,
    Recurring,
    /// Not an indented item.
    TopLevel,
    StatusType(String),
    /// The priority's rank against the wanted one, higher first.
    Priority(Ordering, i32),
    Function(Script),
    And(Box<Term>, Box<Term>),
    Or(Box<Term>, Box<Term>),
    Xor(Box<Term>, Box<Term>),
    Not(Box<Term>),
}

#[derive(Clone, Debug)]
enum SortKey {
    Date(DateField),
    Status,
    StatusName,
    StatusType,
    Description,
    Path,
    Folder,
    Filename,
    Heading,
    Priority,
    Urgency,
    Recurring,
    Tag(usize),
    Id,
    Random,
    Function(Script),
}

#[derive(Clone, Debug)]
enum GroupKey {
    /// A named field; the answer's `by` says which, so the UI can word it.
    Field(String),
    Function(Script),
}

/// A parsed query block.
#[derive(Clone, Debug, Default)]
pub struct Query {
    /// One filter per line, with the line for `explain`.
    filters: Vec<(String, Term)>,
    /// Date texts the filters name, in order of appearance.
    dates: Vec<String>,
    sorts: Vec<(SortKey, bool)>,
    groups: Vec<(GroupKey, bool)>,
    /// Maximum tasks returned, applied after sorting.
    pub limit: Option<usize>,
    /// Maximum tasks in each group.
    pub limit_groups: Option<usize>,
    /// `hide` line arguments, in block order.
    pub hide: Vec<String>,
    /// `show` line arguments, in block order.
    pub show: Vec<String>,
    /// `short mode`: fields as icons only.
    pub short: bool,
    pub explain: bool,
    /// The block's own note, for `query.file`.
    file: Option<String>,
    /// Whether a function reads frontmatter, so the host must supply it.
    pub needs_properties: bool,
    /// A function reads `query.allTasks`.
    pub all_tasks: bool,
    /// Which tasks wait for which may matter: see [`Links`].
    pub needs_links: bool,
}

impl Query {
    /// The `group by` fields, outermost first; `function` for a function.
    pub fn group_names(&self) -> Vec<String> {
        self.groups
            .iter()
            .map(|(key, _)| match key {
                GroupKey::Field(name) => name.clone(),
                GroupKey::Function(_) => "function".into(),
            })
            .collect()
    }
}

/// The result of running one query.
#[derive(Clone, Debug, Default, Serialize)]
pub struct QueryResult {
    pub tasks: Vec<QueryTask>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub groups: Vec<QueryGroup>,
    /// What each level of the groups' `keys` is.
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
    /// The query in words, when the block says `explain`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub explain: Vec<String>,
    /// Why the query could not run: `invalid_today`, or a function's error.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub error: String,
}

/// One `group by` bucket, in display order.
#[derive(Clone, Debug, Serialize)]
pub struct QueryGroup {
    /// The innermost level's key; empty when a task has no such value.
    pub key: String,
    /// One key per `group by` line, outermost first.
    pub keys: Vec<String>,
    pub tasks: Vec<QueryTask>,
}

/// The names `hide` and `show` accept.
const DISPLAY: &[&str] = &[
    "tree",
    "tags",
    "id",
    "depends on",
    "priority",
    "recurrence rule",
    "on completion",
    "created date",
    "start date",
    "scheduled date",
    "due date",
    "cancelled date",
    "done date",
    "backlink",
    "backlinks",
    "edit button",
    "postpone button",
    "urgency",
    "task count",
    "toolbar",
];

const GROUP_FIELDS: &[&str] = &[
    "backlink",
    "cancelled",
    "created",
    "description",
    "done",
    "due",
    "filename",
    "folder",
    "happens",
    "heading",
    "id",
    "path",
    "priority",
    "recurrence",
    "recurring",
    "root",
    "scheduled",
    "start",
    "status",
    "status.name",
    "status.type",
    "tags",
    "urgency",
];

/// Named groups of instructions every vault has, as the plugin ships them.
const PRESETS: [(&str, &str); 8] = [
    ("this_file", "path includes {{query.file.path}}"),
    ("this_folder", "folder includes {{query.file.folder}}"),
    (
        "this_folder_only",
        "filter by function task.file.folder === query.file.folder",
    ),
    ("this_root", "root includes {{query.file.root}}"),
    (
        "hide_date_fields",
        "hide due date\nhide scheduled date\nhide start date\nhide created date\nhide done date\nhide cancelled date",
    ),
    (
        "hide_non_date_fields",
        "hide id\nhide depends on\nhide recurrence rule\nhide on completion\nhide tags\nhide priority",
    ),
    (
        "hide_query_elements",
        "hide toolbar\nhide postpone button\nhide edit button\nhide task count\nhide backlink",
    ),
    (
        "hide_everything",
        "preset hide_date_fields\npreset hide_non_date_fields\npreset hide_query_elements",
    ),
];

/// The deepest nesting a filter, or a chain of presets, may have.
const MAX_DEPTH: usize = 48;

/// Parses one `tasks` block's source (the lines between the fences).
pub fn parse(source: &str) -> Result<Query, QueryError> {
    parse_in(source, QueryScope::default())
}

/// [`parse`] with the vault's settings and the block's own note.
pub fn parse_in(source: &str, scope: QueryScope<'_>) -> Result<Query, QueryError> {
    let mut parser = Parser {
        scope,
        query: Query {
            file: scope.file.map(str::to_owned),
            ..Query::default()
        },
    };
    let fail = |line: String, message: String| QueryError {
        line,
        source: source.to_owned(),
        message,
    };
    let lines = logical_lines(source);
    let ignored = |line: &String| line.eq_ignore_ascii_case("ignore global query");
    if let Some(settings) = scope.settings
        && !lines.iter().any(ignored)
    {
        for line in logical_lines(&settings.global_query) {
            parser.line(&line, 0).map_err(|message| {
                fail(
                    line.clone(),
                    format!("in the vault's global query: {message}"),
                )
            })?;
        }
    }
    for line in lines.iter().filter(|line| !ignored(line)) {
        parser
            .line(line, 0)
            .map_err(|message| fail(line.clone(), message))?;
    }
    let mut query = parser.query;
    query.needs_links |= query.filters.iter().any(|(_, term)| reads_links(term));
    Ok(query)
}

fn reads_links(term: &Term) -> bool {
    match term {
        Term::Blocked | Term::Blocking => true,
        Term::Not(inner) => reads_links(inner),
        Term::And(left, right) | Term::Or(left, right) | Term::Xor(left, right) => {
            reads_links(left) || reads_links(right)
        }
        _ => false,
    }
}

/// Instructions without comments and blank lines, continued lines joined.
fn logical_lines(source: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut held = String::new();
    for raw in source.lines() {
        let line = raw.trim();
        if held.is_empty() && line.starts_with('#') {
            continue;
        }
        // An even number of closing backslashes is text, not a join.
        let slashes = line.len() - line.trim_end_matches('\\').len();
        if slashes % 2 == 1 {
            held.push_str(line[..line.len() - 1].trim_end());
            held.push(' ');
            continue;
        }
        held.push_str(line);
        let whole = std::mem::take(&mut held).trim().to_owned();
        if !whole.is_empty() {
            found.push(whole);
        }
    }
    let rest = held.trim();
    if !rest.is_empty() {
        found.push(rest.to_owned());
    }
    found
}

/// The rest of `line` after the case-insensitive `word`, when the word ends
/// there.
fn after<'a>(line: &'a str, word: &str) -> Option<&'a str> {
    let head = line.get(..word.len())?;
    let rest = &line[word.len()..];
    (head.eq_ignore_ascii_case(word) && (rest.is_empty() || rest.starts_with(char::is_whitespace)))
        .then(|| rest.trim_start())
}

struct Parser<'a> {
    scope: QueryScope<'a>,
    query: Query,
}

impl Parser<'_> {
    fn line(&mut self, line: &str, depth: usize) -> Result<(), String> {
        if depth > MAX_DEPTH {
            return Err("the presets use each other without end".into());
        }
        let expanded;
        let line = if line.contains("{{") {
            expanded = self.placeholders(line, depth)?;
            if expanded.contains('\n') {
                for part in logical_lines(&expanded) {
                    self.line(&part, depth + 1)?;
                }
                return Ok(());
            }
            expanded.as_str()
        } else {
            line
        };
        if let Some(rest) = after(line, "sort by") {
            let sort = self.sort(rest)?;
            self.query.sorts.push(sort);
        } else if let Some(rest) = after(line, "group by") {
            let group = self.group(rest)?;
            self.query.groups.push(group);
        } else if let Some(rest) = after(line, "limit") {
            let (groups, rest) = match after(rest, "groups") {
                Some(rest) => (true, rest),
                None => (false, rest),
            };
            let rest = after(rest, "to").unwrap_or(rest);
            let mut words = rest.split_whitespace();
            let count = words
                .next()
                .and_then(|word| word.parse::<usize>().ok())
                .filter(|_| {
                    let tail = words.next();
                    tail.is_none_or(|word| {
                        word.eq_ignore_ascii_case("task") || word.eq_ignore_ascii_case("tasks")
                    }) && words.next().is_none()
                })
                .ok_or_else(|| format!("a limit needs a number in `{line}`"))?;
            if groups {
                self.query.limit_groups = Some(count);
            } else {
                self.query.limit = Some(count);
            }
        } else if let Some((rest, hide)) = after(line, "hide")
            .map(|rest| (rest, true))
            .or_else(|| after(line, "show").map(|rest| (rest, false)))
        {
            let name = rest
                .to_lowercase()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if !DISPLAY.contains(&name.as_str()) {
                return Err(format!(
                    "`{rest}` cannot be shown or hidden; known: {}",
                    DISPLAY.join(", ")
                ));
            }
            // The last word on a field wins.
            self.query.hide.retain(|known| *known != name);
            self.query.show.retain(|known| *known != name);
            if hide {
                self.query.hide.push(name);
            } else {
                self.query.show.push(name);
            }
        } else if let Some(name) = after(line, "preset") {
            let text = self.preset(name)?;
            for part in logical_lines(&text) {
                self.line(&part, depth + 1)?;
            }
        } else {
            match line.to_lowercase().as_str() {
                "short" | "short mode" => self.query.short = true,
                "full" | "full mode" => self.query.short = false,
                "explain" => self.query.explain = true,
                _ => {
                    let term = self.filter(line)?;
                    self.query.filters.push((line.to_owned(), term));
                }
            }
        }
        Ok(())
    }

    fn preset(&self, name: &str) -> Result<String, String> {
        if let Some(text) = self
            .scope
            .settings
            .and_then(|settings| settings.presets.get(name))
        {
            return Ok(text.clone());
        }
        PRESETS
            .iter()
            .find(|(known, _)| *known == name)
            .map(|(_, text)| (*text).to_owned())
            .ok_or_else(|| format!("there is no preset called `{name}`"))
    }

    /// Fills `{{query.file.…}}` and `{{preset.…}}`.
    fn placeholders(&self, line: &str, depth: usize) -> Result<String, String> {
        if depth > MAX_DEPTH {
            return Err("the presets use each other without end".into());
        }
        let mut out = String::new();
        let mut rest = line;
        while let Some(open) = rest.find("{{") {
            let close = rest[open..]
                .find("}}")
                .ok_or_else(|| format!("a {{{{…}}}} is not closed in `{line}`"))?;
            out.push_str(&rest[..open]);
            let name = rest[open + 2..open + close].trim();
            rest = &rest[open + close + 2..];
            if name.starts_with('!') {
                continue;
            }
            if let Some(preset) = name.strip_prefix("preset.") {
                let text = self.preset(preset)?;
                let text = if text.contains("{{") {
                    self.placeholders(&text, depth + 1)?
                } else {
                    text
                };
                out.push_str(&text);
                continue;
            }
            let path = self
                .scope
                .file
                .ok_or_else(|| format!("`{{{{{name}}}}}` needs the note this query stands in"))?;
            let name = name
                .strip_prefix("query.file.")
                .ok_or_else(|| format!("`{{{{{name}}}}}` is not known"))?;
            let property = name
                .strip_prefix("property(")
                .and_then(|rest| rest.strip_suffix(')'))
                .map(|key| key.trim_matches(['\'', '"', ' ']));
            out.push_str(&match (name, property) {
                ("path", _) => path.to_owned(),
                ("pathWithoutExtension", _) => without_extension(path).to_owned(),
                ("folder", _) => folder_of(path),
                ("root", _) => root_of(path),
                ("filename", _) => filename_of(path).to_owned(),
                ("filenameWithoutExtension", _) => without_extension(filename_of(path)).to_owned(),
                (_, Some(key)) => {
                    let value = self.scope.properties.and_then(|fields| {
                        fields
                            .iter()
                            .find(|(known, _)| known.eq_ignore_ascii_case(key))
                            .map(|(_, value)| value)
                    });
                    match value {
                        None | Some(Json::Null) => {
                            return Err(format!("this note has no property `{key}`"));
                        }
                        Some(Json::String(text)) => text.clone(),
                        Some(other) => other.to_string(),
                    }
                }
                _ => return Err(format!("`{{{{query.file.{name}}}}}` is not known")),
            });
        }
        out.push_str(rest);
        Ok(out)
    }

    fn function(&mut self, source: &str) -> Result<Script, String> {
        if source.contains("roperty") {
            self.query.needs_properties = true;
        }
        self.query.all_tasks |= source.contains("allTasks");
        self.query.needs_links |= source.contains("lock");
        script::parse(source).map_err(|message| format!("{message} in the function `{source}`"))
    }

    fn sort(&mut self, rest: &str) -> Result<(SortKey, bool), String> {
        if let Some(source) = after(rest, "function") {
            let (reverse, source) = match after(source, "reverse") {
                Some(source) => (true, source),
                None => (false, source),
            };
            return Ok((SortKey::Function(self.function(source)?), reverse));
        }
        let mut words: Vec<String> = rest
            .split_whitespace()
            .map(|word| word.to_lowercase())
            .collect();
        let name = if words.is_empty() {
            String::new()
        } else {
            words.remove(0)
        };
        let mut reverse = false;
        let mut number = None;
        for word in &words {
            match word.as_str() {
                "reverse" | "desc" => reverse = true,
                "asc" => {}
                word => match word.parse::<usize>() {
                    Ok(value) if value > 0 && matches!(name.as_str(), "tag" | "tags") => {
                        number = Some(value - 1);
                    }
                    _ => return Err(format!("`{word}` is not understood in `sort by {rest}`")),
                },
            }
        }
        let key = match name.as_str() {
            "status" => SortKey::Status,
            "status.name" => SortKey::StatusName,
            "status.type" => SortKey::StatusType,
            "description" => SortKey::Description,
            "path" | "backlink" => SortKey::Path,
            "folder" => SortKey::Folder,
            "filename" => SortKey::Filename,
            "heading" => SortKey::Heading,
            "priority" => SortKey::Priority,
            "urgency" => SortKey::Urgency,
            "recurring" => SortKey::Recurring,
            "tag" | "tags" => SortKey::Tag(number.unwrap_or(0)),
            "id" => SortKey::Id,
            "random" => SortKey::Random,
            other => DATE_FIELDS
                .iter()
                .find(|(known, _)| *known == other)
                .map(|(_, field)| SortKey::Date(*field))
                .ok_or_else(|| format!("tasks cannot be sorted by `{rest}` in `sort by {rest}`"))?,
        };
        Ok((key, reverse))
    }

    fn group(&mut self, rest: &str) -> Result<(GroupKey, bool), String> {
        if let Some(source) = after(rest, "function") {
            let (reverse, source) = match after(source, "reverse") {
                Some(source) => (true, source),
                None => (false, source),
            };
            return Ok((GroupKey::Function(self.function(source)?), reverse));
        }
        let lower = rest.to_lowercase();
        let (name, reverse) = match lower.split_once(char::is_whitespace) {
            Some((name, tail)) if tail.trim() == "reverse" => (name, true),
            _ => (lower.as_str(), false),
        };
        let name = if name == "tag" { "tags" } else { name };
        if !GROUP_FIELDS.contains(&name) {
            return Err(format!(
                "tasks cannot be grouped by `{rest}`; known: {}",
                GROUP_FIELDS.join(", ")
            ));
        }
        Ok((GroupKey::Field(name.to_owned()), reverse))
    }

    fn filter(&mut self, line: &str) -> Result<Term, String> {
        let dates = self.query.dates.len();
        self.boolean(line, 0, false).or_else(|error| {
            // Operators are written in capitals; a line that means nothing
            // that way may still read with small ones.
            self.query.dates.truncate(dates);
            self.boolean(line, 0, true).map_err(|_| error)
        })
    }

    /// `NOT` binds tightest, then `XOR`, `AND`, `OR`.
    fn boolean(&mut self, line: &str, depth: usize, any_case: bool) -> Result<Term, String> {
        if depth > MAX_DEPTH {
            return Err("the filter groups nest too deeply".into());
        }
        let line = line.trim();
        if let Some(source) = after(line, "filter by function") {
            return Ok(Term::Function(self.function(source)?));
        }
        for (operator, join) in [
            ("OR", Term::Or as fn(Box<Term>, Box<Term>) -> Term),
            ("AND", Term::And),
            ("XOR", Term::Xor),
        ] {
            let parts = split_top(line, operator, any_case);
            if parts.len() > 1 {
                let mut left = None;
                for part in parts {
                    let right = self.boolean(part, depth + 1, any_case)?;
                    left = Some(match left {
                        None => right,
                        Some(left) => join(Box::new(left), Box::new(right)),
                    });
                }
                return left.ok_or_else(|| format!("nothing to combine in `{line}`"));
            }
        }
        if let Some(rest) = line.get(3..)
            && (line.starts_with("NOT") || (any_case && line[..3].eq_ignore_ascii_case("not")))
            && rest.trim_start().starts_with(['(', '[', '{', '"'])
        {
            return Ok(Term::Not(Box::new(self.boolean(
                rest,
                depth + 1,
                any_case,
            )?)));
        }
        if let Some(inner) = unwrapped(line) {
            return self.boolean(inner, depth + 1, any_case);
        }
        self.simple(line)
    }

    fn simple(&mut self, line: &str) -> Result<Term, String> {
        let not = |term| Term::Not(Box::new(term));
        let lower = line
            .to_lowercase()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        match lower.as_str() {
            "done" => return Ok(Term::Done),
            "not done" => return Ok(not(Term::Done)),
            "is recurring" => return Ok(Term::Recurring),
            "is not recurring" => return Ok(not(Term::Recurring)),
            "is blocked" => return Ok(Term::Blocked),
            "is not blocked" => return Ok(not(Term::Blocked)),
            "is blocking" => return Ok(Term::Blocking),
            "is not blocking" => return Ok(not(Term::Blocking)),
            "has tags" | "has tag" => return Ok(Term::HasTags),
            "no tags" | "no tag" => return Ok(not(Term::HasTags)),
            "has id" => return Ok(Term::HasId),
            "no id" => return Ok(not(Term::HasId)),
            "has depends on" => return Ok(Term::HasDependsOn),
            "no depends on" => return Ok(not(Term::HasDependsOn)),
            "exclude sub-items" => return Ok(Term::TopLevel),
            _ => {}
        }
        if let Some(rest) = after(line, "status.type") {
            let (negated, name) = match (after(rest, "is not"), after(rest, "is")) {
                (Some(name), _) => (true, name),
                (_, Some(name)) => (false, name),
                _ => return Err(format!("expected `is` or `is not` in `{line}`")),
            };
            let name = name.to_uppercase();
            if !STATUS_TYPES.contains(&name.as_str()) {
                return Err(format!(
                    "`{name}` is not a status type; known: {}",
                    STATUS_TYPES.join(", ")
                ));
            }
            let term = Term::StatusType(name);
            return Ok(if negated { not(term) } else { term });
        }
        if let Some(rest) = after(line, "priority is") {
            let (ordering, negated, name) = if let Some(name) = after(rest, "above") {
                (Ordering::Greater, false, name)
            } else if let Some(name) = after(rest, "below") {
                (Ordering::Less, false, name)
            } else if let Some(name) = after(rest, "not") {
                (Ordering::Equal, true, name)
            } else {
                (Ordering::Equal, false, rest)
            };
            let name = name.to_lowercase();
            let rank = PRIORITIES
                .iter()
                .find(|(known, _)| *known == name)
                .map(|(_, rank)| *rank)
                .ok_or_else(|| format!("`{name}` is not a priority in `{line}`"))?;
            let term = Term::Priority(ordering, rank);
            return Ok(if negated { not(term) } else { term });
        }
        for (name, field) in DATE_FIELDS {
            for (prefix, negated) in [("has", false), ("no", true)] {
                if lower == format!("{prefix} {name} date") {
                    let term = Term::HasDate(field);
                    return Ok(if negated { not(term) } else { term });
                }
            }
            if lower == format!("{name} date is invalid") {
                return Ok(Term::InvalidDate(field));
            }
        }
        for (name, field) in TEXT_FIELDS {
            if let Some(rest) = after(line, name) {
                return self.text_filter(field, rest, line);
            }
        }
        for (name, field) in DATE_FIELDS {
            if let Some(rest) = after(line, name) {
                return self.date_filter(field, rest, line);
            }
        }
        Err(format!(
            "`{line}` is not a filter this query language knows; see docs/tasks-query.md"
        ))
    }

    fn text_filter(&mut self, field: TextField, rest: &str, line: &str) -> Result<Term, String> {
        for (words, negated) in [
            ("includes", false),
            ("include", false),
            ("does not include", true),
            ("do not include", true),
            ("does not includes", true),
        ] {
            if let Some(wanted) = after(rest, words) {
                if wanted.is_empty() {
                    return Err(format!("expected a text after `{line}`"));
                }
                let term = Term::Includes(field, wanted.to_lowercase());
                return Ok(if negated {
                    Term::Not(Box::new(term))
                } else {
                    term
                });
            }
        }
        for (words, negated) in [("regex matches", false), ("regex does not match", true)] {
            if let Some(wanted) = after(rest, words) {
                let (pattern, flags) = wanted
                    .strip_prefix('/')
                    .and_then(|rest| rest.rsplit_once('/'))
                    .ok_or_else(|| {
                        format!("a regular expression is written /like this/ in `{line}`")
                    })?;
                let pattern = script::regex(&pattern.replace("\\/", "/"), flags.trim())?;
                let term = Term::Matches(field, Rc::new(pattern));
                return Ok(if negated {
                    Term::Not(Box::new(term))
                } else {
                    term
                });
            }
        }
        Err(format!(
            "expected `includes`, `does not include`, `regex matches` or `regex does not match` in `{line}`"
        ))
    }

    fn date_filter(&mut self, field: DateField, rest: &str, line: &str) -> Result<Term, String> {
        let mut op = DateOp::On;
        let mut wanted = rest;
        for (words, known) in [
            ("on or before", DateOp::OnOrBefore),
            ("in or before", DateOp::OnOrBefore),
            ("on or after", DateOp::OnOrAfter),
            ("in or after", DateOp::OnOrAfter),
            ("before", DateOp::Before),
            ("after", DateOp::After),
            ("on", DateOp::On),
        ] {
            if let Some(date) = after(rest, words) {
                op = known;
                wanted = date;
                break;
            }
        }
        // `in <range>`; but `in 3 days` is itself a date.
        let known = |text: &str| resolve(text, day_number((2026, 1, 1))).is_some();
        if !known(wanted)
            && let Some(range) = after(wanted, "in")
        {
            wanted = range;
        }
        if !known(wanted) {
            return Err(format!("`{wanted}` is not a date or a period in `{line}`"));
        }
        self.query.dates.push(wanted.to_owned());
        Ok(Term::Date(field, op, self.query.dates.len() - 1))
    }
}

/// Splits on an operator that stands outside every group, quote and
/// regular expression; one part when there is none.
fn split_top<'a>(line: &'a str, operator: &str, any_case: bool) -> Vec<&'a str> {
    let bytes = line.as_bytes();
    let mut parts = Vec::new();
    let mut depth = 0_i32;
    let mut start = 0;
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth -= 1,
            b'"' => {
                if let Some(close) = line[at + 1..].find('"') {
                    at += close + 2;
                    continue;
                }
            }
            b'/' if depth == 0 && line[..at].trim_end().to_lowercase().ends_with("match")
                || bytes[at] == b'/'
                    && line[..at].trim_end().to_lowercase().ends_with("matches") =>
            {
                let mut end = at + 1;
                while end < bytes.len() && bytes[end] != b'/' {
                    end += if bytes[end] == b'\\' { 2 } else { 1 };
                }
                at = (end + 1).min(bytes.len());
                continue;
            }
            _ if depth == 0 => {
                let end = at + operator.len();
                let open =
                    at > 0 && matches!(bytes[at - 1], b' ' | b'\t' | b')' | b']' | b'}' | b'"');
                let closed = bytes
                    .get(end)
                    .is_some_and(|byte| matches!(byte, b' ' | b'\t' | b'(' | b'[' | b'{' | b'"'));
                if open
                    && closed
                    && line.get(at..end).is_some_and(|word| {
                        word == operator || (any_case && word.eq_ignore_ascii_case(operator))
                    })
                {
                    parts.push(&line[start..at]);
                    start = end;
                    at = end;
                    continue;
                }
            }
            _ => {}
        }
        at += 1;
    }
    parts.push(&line[start..]);
    parts
}

/// The inside of a line wholly wrapped in one pair of delimiters.
fn unwrapped(line: &str) -> Option<&str> {
    let open = line.chars().next()?;
    let close = match open {
        '(' => ')',
        '[' => ']',
        '{' => '}',
        '"' => '"',
        _ => return None,
    };
    if line.len() < 2 || !line.ends_with(close) {
        return None;
    }
    if open != '"' {
        let mut depth = 0;
        for (at, character) in line.char_indices() {
            if character == open {
                depth += 1;
            } else if character == close {
                depth -= 1;
                if depth == 0 && at + 1 != line.len() {
                    return None;
                }
            }
        }
        if depth != 0 {
            return None;
        }
    }
    Some(&line[1..line.len() - 1])
}

const STATUS_TYPES: [&str; 6] = [
    "TODO",
    "IN_PROGRESS",
    "ON_HOLD",
    "DONE",
    "CANCELLED",
    "NON_TASK",
];

/// Priorities by rank; a task without one sits between medium and low.
const PRIORITIES: [(&str, i32); 6] = [
    ("highest", 5),
    ("high", 4),
    ("medium", 3),
    ("none", 2),
    ("low", 1),
    ("lowest", 0),
];

fn priority_rank(priority: Option<&str>) -> i32 {
    PRIORITIES
        .iter()
        .find(|(name, _)| Some(*name) == priority)
        .map_or(2, |(_, rank)| *rank)
}

/// The first and last day a date text names, against today.
fn resolve(text: &str, today: i64) -> Option<(i64, i64)> {
    let text = text.trim().to_lowercase();
    let words: Vec<&str> = text.split_whitespace().collect();
    if let [first, second] = words[..] {
        if let (Some(from), Some(to)) = (whole_day(first), whole_day(second)) {
            return Some((from.min(to), from.max(to)));
        }
        let shift = match first {
            "this" => Some(0),
            "last" => Some(-1),
            "next" => Some(1),
            _ => None,
        };
        if let Some(shift) = shift
            && matches!(second, "week" | "month" | "quarter" | "year")
        {
            let (start, end) = period(today, second).ok()?;
            return match shift {
                0 => Some((start, end)),
                1 => period(end + 1, second).ok(),
                _ => period(start - 1, second).ok(),
            };
        }
    }
    if let [word] = words[..]
        && let Some(range) = numbered(word)
    {
        return Some(range);
    }
    let day = day_of(&parse_natural_date(
        &text,
        &format_date(date_from_number(today)),
    )?)?;
    Some((day, day))
}

fn whole_day(text: &str) -> Option<i64> {
    (text.len() == 10)
        .then(|| date_parts(text))
        .flatten()
        .map(day_number)
}

/// `2026`, `2026-12`, `2026-Q4`, or `2026-W52` (lowercased).
fn numbered(text: &str) -> Option<(i64, i64)> {
    let digits = |text: &str, length: usize| {
        (text.len() == length && text.bytes().all(|byte| byte.is_ascii_digit()))
            .then(|| text.parse::<u32>().ok())
            .flatten()
    };
    let (year, rest) = match text.split_once('-') {
        Some((year, rest)) => (year, Some(rest)),
        None => (text, None),
    };
    let year = digits(year, 4)? as i32;
    let first = |month: u32| day_number((year, month, 1));
    match rest {
        None => period(first(1), "year").ok(),
        Some(rest) => {
            if let Some(quarter) = rest.strip_prefix('q') {
                let quarter = digits(quarter, 1).filter(|quarter| (1..=4).contains(quarter))?;
                return period(first(quarter * 3 - 2), "quarter").ok();
            }
            if let Some(week) = rest.strip_prefix('w') {
                let week = i64::from(digits(week, 2).filter(|week| *week >= 1)?);
                let monday = period(day_number((year, 1, 4)), "week").ok()?.0 + (week - 1) * 7;
                return (iso_week(monday) == (year, week)).then_some((monday, monday + 6));
            }
            let month = digits(rest, 2).filter(|month| (1..=12).contains(month))?;
            period(first(month), "month").ok()
        }
    }
}

/// How pressing a task is: the plugin's documented sum of due, scheduled,
/// start and priority.
pub fn urgency(task: &QueryTask, today: i64) -> f64 {
    let due = DateField::Due.day(task).map_or(0.0, |due| {
        let late = (today - due) as f64;
        12.0 * if late >= 7.0 {
            1.0
        } else if late >= -14.0 {
            (late + 14.0) * 0.8 / 21.0 + 0.2
        } else {
            0.2
        }
    });
    let scheduled = DateField::Scheduled
        .day(task)
        .map_or(0.0, |day| if day <= today { 5.0 } else { 0.0 });
    let start = DateField::Start
        .day(task)
        .map_or(0.0, |day| if day > today { -3.0 } else { 0.0 });
    let priority = match task.priority.as_deref() {
        Some("highest") => 9.0,
        Some("high") => 6.0,
        Some("medium") => 3.9,
        Some("low") => 0.0,
        Some("lowest") => -1.8,
        _ => 1.95,
    };
    due + scheduled + start + priority
}

fn root_of(path: &str) -> String {
    match path.split_once('/') {
        Some((root, _)) => format!("{root}/"),
        None => "/".into(),
    }
}

fn folder_of(path: &str) -> String {
    match path.rsplit_once('/') {
        Some((folder, _)) => format!("{folder}/"),
        None => "/".into(),
    }
}

fn filename_of(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn without_extension(path: &str) -> &str {
    path.strip_suffix(".md").unwrap_or(path)
}

/// What an evaluation knows about the vault besides the tasks.
#[derive(Default)]
pub struct Vault<'a> {
    pub settings: Option<&'a TaskSettings>,
    /// Frontmatter by note path, when [`Query::needs_properties`].
    pub properties: HashMap<String, Map<String, Json>>,
}

struct Run<'a> {
    query: &'a Query,
    vault: &'a Vault<'a>,
    today: i64,
    ranges: Vec<(i64, i64)>,
    links: &'a Links,
    query_value: Value,
}

/// Which tasks wait for which, over the whole vault.
#[derive(Default)]
pub struct Links {
    /// Ids of tasks still to do.
    open_ids: HashSet<String>,
    /// Ids that a task still to do waits for.
    awaited: HashSet<String>,
}

impl Links {
    pub fn add(&mut self, task: &QueryTask, settings: Option<&TaskSettings>) {
        if (task.id.is_none() && task.depends_on.is_empty()) || is_done(task, settings) {
            return;
        }
        self.open_ids.extend(task.id.clone());
        self.awaited.extend(task.depends_on.iter().cloned());
    }
}

fn is_done(task: &QueryTask, settings: Option<&TaskSettings>) -> bool {
    matches!(
        status_info(&task.status, settings).1.as_str(),
        "DONE" | "CANCELLED" | "NON_TASK"
    )
}

/// Runs a parsed query over the task index.
pub fn evaluate(query: &Query, tasks: &[QueryTask], today: &str) -> QueryResult {
    evaluate_in(query, tasks, today, &Vault::default())
}

/// [`evaluate`] with the vault's settings and the notes' frontmatter.
/// Without a `sort by`, and to break ties, tasks come in the plugin's
/// order: status type, urgency, due date, priority, path.
pub fn evaluate_in(
    query: &Query,
    tasks: &[QueryTask],
    today: &str,
    vault: &Vault<'_>,
) -> QueryResult {
    let mut links = Links::default();
    for task in tasks {
        links.add(task, vault.settings);
    }
    evaluate_part(query, tasks, None, today, vault, &links)
}

/// [`evaluate_in`] over what [`choose`] left of more tasks than fit in memory:
/// `total` of them matched.
pub fn evaluate_chosen(
    query: &Query,
    best: &[QueryTask],
    total: usize,
    today: &str,
    vault: &Vault<'_>,
    links: &Links,
) -> QueryResult {
    evaluate_part(query, best, Some(total), today, vault, links)
}

fn evaluate_part(
    query: &Query,
    tasks: &[QueryTask],
    total: Option<usize>,
    today: &str,
    vault: &Vault<'_>,
    links: &Links,
) -> QueryResult {
    Run::new(query, tasks, today, vault, links)
        .and_then(|run| run.finish(tasks, total))
        .unwrap_or_else(|error| QueryResult {
            hide: query.hide.clone(),
            show: query.show.clone(),
            short: query.short,
            error,
            ..QueryResult::default()
        })
}

/// Takes the next tasks of the vault, in its order, and leaves in `best` those
/// that [`evaluate_chosen`] can still show: no more than the query's limit.
/// Answers how many of them matched. Not for a query that reads all tasks.
pub fn choose(
    query: &Query,
    next: Vec<QueryTask>,
    best: &mut Vec<QueryTask>,
    today: &str,
    vault: &Vault<'_>,
    links: &Links,
) -> Result<usize, String> {
    let run = Run::new(query, &[], today, vault, links)?;
    let before = best.len();
    for task in next {
        if run.fits(&task)? {
            best.push(task);
        }
    }
    let matched = best.len() - before;
    if let Some(limit) = query.limit.filter(|limit| best.len() > *limit) {
        let mut order: Vec<&QueryTask> = best.iter().collect();
        run.sort(&mut order)?;
        order.truncate(limit);
        // In the order of the vault, which decides between equal ones.
        let kept: HashSet<*const QueryTask> = order.into_iter().map(std::ptr::from_ref).collect();
        let keep: Vec<bool> = best
            .iter()
            .map(|task| kept.contains(&std::ptr::from_ref(task)))
            .collect();
        let mut keep = keep.into_iter();
        best.retain(|_| keep.next().unwrap_or(false));
    }
    Ok(matched)
}

impl<'a> Run<'a> {
    fn new(
        query: &'a Query,
        tasks: &[QueryTask],
        today: &str,
        vault: &'a Vault<'a>,
        links: &'a Links,
    ) -> Result<Self, String> {
        let today = date_parts(today)
            .map(day_number)
            .ok_or_else(|| "invalid_today".to_owned())?;
        let ranges = query
            .dates
            .iter()
            .map(|text| resolve(text, today))
            .collect::<Option<Vec<_>>>()
            .ok_or_else(|| "a date in this query cannot be worked out".to_owned())?;
        let mut run = Self {
            query,
            vault,
            today,
            ranges,
            links,
            query_value: Value::Undefined,
        };
        run.query_value = run.query_object(tasks);
        Ok(run)
    }
}

impl Run<'_> {
    fn status_type(&self, task: &QueryTask) -> String {
        status_info(&task.status, self.vault.settings).1
    }

    fn is_done(&self, task: &QueryTask) -> bool {
        is_done(task, self.vault.settings)
    }

    fn blocked(&self, task: &QueryTask) -> bool {
        !self.is_done(task)
            && task
                .depends_on
                .iter()
                .any(|id| self.links.open_ids.contains(id))
    }

    fn blocking(&self, task: &QueryTask) -> bool {
        !self.is_done(task)
            && task
                .id
                .as_deref()
                .is_some_and(|id| self.links.awaited.contains(id))
    }

    fn fits(&self, task: &QueryTask) -> Result<bool, String> {
        for (_, term) in &self.query.filters {
            if !self.eval(term, task)? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn finish(&self, tasks: &[QueryTask], total: Option<usize>) -> Result<QueryResult, String> {
        let query = self.query;
        let mut found: Vec<&QueryTask> = Vec::new();
        for task in tasks {
            if self.fits(task)? {
                found.push(task);
            }
        }
        let total = total.unwrap_or(found.len());
        self.sort(&mut found)?;
        found.truncate(query.limit.unwrap_or(usize::MAX));
        let mut groups = Vec::new();
        if !query.groups.is_empty() {
            groups = self.group(&found)?;
            if let Some(limit) = query.limit_groups {
                for group in &mut groups {
                    group.tasks.truncate(limit);
                }
                // The flat list is what the groups still show.
                let kept: HashSet<(&str, usize)> = groups
                    .iter()
                    .flat_map(|group| &group.tasks)
                    .map(|task| (task.path.as_str(), task.line))
                    .collect();
                found.retain(|task| kept.contains(&(task.path.as_str(), task.line)));
            }
        }
        Ok(QueryResult {
            tasks: found.into_iter().cloned().collect(),
            groups,
            group_by: query.group_names(),
            hide: query.hide.clone(),
            show: query.show.clone(),
            short: query.short,
            total,
            explain: if query.explain {
                self.explain()
            } else {
                Vec::new()
            },
            error: String::new(),
        })
    }

    /// Each filter line, with the days its date words mean today.
    fn explain(&self) -> Vec<String> {
        fn dates(term: &Term, found: &mut Vec<usize>) {
            match term {
                Term::Date(_, _, index) => found.push(*index),
                Term::Not(inner) => dates(inner, found),
                Term::And(left, right) | Term::Or(left, right) | Term::Xor(left, right) => {
                    dates(left, found);
                    dates(right, found);
                }
                _ => {}
            }
        }
        self.query
            .filters
            .iter()
            .map(|(line, term)| {
                let mut found = Vec::new();
                dates(term, &mut found);
                let days: Vec<String> = found
                    .into_iter()
                    .map(|index| {
                        let (from, to) = self.ranges[index];
                        let day = |day: i64| format_date(date_from_number(day));
                        if from == to {
                            format!("{} = {}", self.query.dates[index], day(from))
                        } else {
                            format!("{} = {} – {}", self.query.dates[index], day(from), day(to))
                        }
                    })
                    .collect();
                if days.is_empty() {
                    line.clone()
                } else {
                    format!("{line} ({})", days.join("; "))
                }
            })
            .collect()
    }

    fn eval(&self, term: &Term, task: &QueryTask) -> Result<bool, String> {
        Ok(match term {
            Term::And(left, right) => self.eval(left, task)? && self.eval(right, task)?,
            Term::Or(left, right) => self.eval(left, task)? || self.eval(right, task)?,
            Term::Xor(left, right) => self.eval(left, task)? != self.eval(right, task)?,
            Term::Not(inner) => !self.eval(inner, task)?,
            Term::Done => self.is_done(task),
            Term::HasDate(field) => {
                !field.values(task).is_empty()
                    || field
                        .keys()
                        .iter()
                        .any(|key| task.invalid_dates.iter().any(|name| name == key))
            }
            Term::InvalidDate(field) => field
                .keys()
                .iter()
                .any(|key| task.invalid_dates.iter().any(|name| name == key)),
            Term::Date(field, op, index) => {
                let (from, to) = self.ranges[*index];
                field.values(task).into_iter().any(|day| match op {
                    DateOp::Before => day < from,
                    DateOp::After => day > to,
                    DateOp::On => (from..=to).contains(&day),
                    DateOp::OnOrBefore => day <= to,
                    DateOp::OnOrAfter => day >= from,
                })
            }
            Term::Includes(TextField::Tags, wanted) => task
                .tags
                .iter()
                .any(|tag| format!("#{}", tag.to_lowercase()).contains(wanted)),
            Term::Includes(field, wanted) => {
                self.text(*field, task).to_lowercase().contains(wanted)
            }
            Term::Matches(TextField::Tags, pattern) => task
                .tags
                .iter()
                .any(|tag| pattern.is_match(&format!("#{tag}"))),
            Term::Matches(field, pattern) => pattern.is_match(&self.text(*field, task)),
            Term::HasTags => !task.tags.is_empty(),
            Term::HasId => task.id.is_some(),
            Term::HasDependsOn => !task.depends_on.is_empty(),
            Term::Blocked => self.blocked(task),
            Term::Blocking => self.blocking(task),
            Term::Recurring => task.repeat.is_some(),
            Term::TopLevel => task.indent == 0,
            Term::StatusType(name) => self.status_type(task) == *name,
            Term::Priority(ordering, rank) => {
                priority_rank(task.priority.as_deref()).cmp(rank) == *ordering
            }
            Term::Function(function) => match self.call(function, task)? {
                Value::Bool(value) => value,
                other => {
                    return Err(format!(
                        "a filter function must answer true or false, not `{}`",
                        script::show(&other)
                    ));
                }
            },
        })
    }

    fn text(&self, field: TextField, task: &QueryTask) -> String {
        match field {
            TextField::Path => task.path.clone(),
            TextField::Root => root_of(&task.path),
            TextField::Folder => folder_of(&task.path),
            TextField::Filename => filename_of(&task.path).to_owned(),
            TextField::Heading => task.heading.clone().unwrap_or_default(),
            TextField::Description => task.text.clone(),
            TextField::Tags => String::new(),
            TextField::Recurrence => task.repeat.clone().unwrap_or_default(),
            TextField::StatusName => status_info(&task.status, self.vault.settings).0,
            TextField::Id => task.id.clone().unwrap_or_default(),
        }
    }

    fn sort(&self, tasks: &mut Vec<&QueryTask>) -> Result<(), String> {
        let defaults = [
            (SortKey::StatusType, false),
            (SortKey::Urgency, false),
            (SortKey::Date(DateField::Due), false),
            (SortKey::Priority, false),
            (SortKey::Path, false),
        ];
        let keys: Vec<&(SortKey, bool)> = self.query.sorts.iter().chain(&defaults).collect();
        let mut rows = Vec::with_capacity(tasks.len());
        for task in tasks.iter() {
            let row = keys
                .iter()
                .map(|(key, _)| self.sort_value(key, task))
                .collect::<Result<Vec<Value>, String>>()?;
            rows.push((row, *task));
        }
        // Stable, so tasks equal in every key keep the vault's order.
        rows.sort_by(|(left, _), (right, _)| {
            keys.iter()
                .zip(left.iter().zip(right))
                .map(|((_, reverse), (left, right))| {
                    let ordering = script::compare(left, right);
                    if *reverse {
                        ordering.reverse()
                    } else {
                        ordering
                    }
                })
                .find(|ordering| ordering.is_ne())
                .unwrap_or(Ordering::Equal)
        });
        *tasks = rows.into_iter().map(|(_, task)| task).collect();
        Ok(())
    }

    fn sort_value(&self, key: &SortKey, task: &QueryTask) -> Result<Value, String> {
        let flag = |value: bool| Value::Num(f64::from(u8::from(value)));
        Ok(match key {
            SortKey::Date(field) => field
                .day(task)
                .map_or(Value::Null, |day| Value::Num(day as f64)),
            SortKey::Status => flag(self.is_done(task)),
            SortKey::StatusName => script::text(&self.text(TextField::StatusName, task)),
            SortKey::StatusType => Value::Num(f64::from(type_order(&self.status_type(task)))),
            SortKey::Description => script::text(
                task.text
                    .trim_start_matches(|character: char| !character.is_alphanumeric()),
            ),
            SortKey::Path => script::text(&task.path),
            SortKey::Folder => script::text(&folder_of(&task.path)),
            SortKey::Filename => script::text(filename_of(&task.path)),
            SortKey::Heading => script::optional(task.heading.as_deref()),
            SortKey::Priority => Value::Num(-f64::from(priority_rank(task.priority.as_deref()))),
            SortKey::Urgency => Value::Num(-urgency(task, self.today)),
            SortKey::Recurring => flag(task.repeat.is_none()),
            SortKey::Tag(index) => script::optional(task.tags.get(*index).map(String::as_str)),
            SortKey::Id => script::optional(task.id.as_deref()),
            SortKey::Random => {
                // Shuffled, but the same all day long.
                let seed = format!("{} {} {}", self.today, task.path, task.line);
                let hash = seed.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
                    (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
                });
                Value::Num((hash >> 12) as f64)
            }
            SortKey::Function(function) => self.call(function, task)?,
        })
    }

    fn group(&self, tasks: &[&QueryTask]) -> Result<Vec<QueryGroup>, String> {
        let mut buckets: Vec<Bucket> = Vec::new();
        let mut index: HashMap<Vec<String>, usize> = HashMap::new();
        for task in tasks {
            // A task with several values at a level stands in each group.
            let mut rows: Vec<Vec<(Value, String)>> = vec![Vec::new()];
            for (key, _) in &self.query.groups {
                let values = self.group_values(key, task)?;
                rows = rows
                    .into_iter()
                    .flat_map(|row| {
                        values.iter().map(move |value| {
                            let mut row = row.clone();
                            row.push(value.clone());
                            row
                        })
                    })
                    .collect();
            }
            for row in rows {
                let names: Vec<String> = row.iter().map(|(_, name)| name.clone()).collect();
                let at = *index.entry(names).or_insert_with(|| {
                    buckets.push((row, Vec::new()));
                    buckets.len() - 1
                });
                buckets[at].1.push((*task).clone());
            }
        }
        buckets.sort_by(|(left, _), (right, _)| {
            self.query
                .groups
                .iter()
                .zip(left.iter().zip(right))
                .map(|((_, reverse), ((left, _), (right, _)))| {
                    let ordering = script::compare(left, right);
                    // A group without a value stays last either way.
                    if *reverse && !matches!(left, Value::Null) && !matches!(right, Value::Null) {
                        ordering.reverse()
                    } else {
                        ordering
                    }
                })
                .find(|ordering| ordering.is_ne())
                .unwrap_or(Ordering::Equal)
        });
        Ok(buckets
            .into_iter()
            .map(|(row, tasks)| {
                let keys: Vec<String> = row.into_iter().map(|(_, name)| name).collect();
                QueryGroup {
                    key: keys.last().cloned().unwrap_or_default(),
                    keys,
                    tasks,
                }
            })
            .collect())
    }

    /// The groups a task belongs to: what each sorts by, and its name.
    fn group_values(
        &self,
        key: &GroupKey,
        task: &QueryTask,
    ) -> Result<Vec<(Value, String)>, String> {
        let named = |name: String| {
            if name.is_empty() {
                (Value::Null, name)
            } else {
                (script::text(&name), name)
            }
        };
        let name = match key {
            GroupKey::Function(function) => {
                let value = self.call(function, task)?;
                return Ok(match value {
                    Value::List(items) if items.is_empty() => vec![named(String::new())],
                    Value::List(items) => {
                        items.iter().map(|item| named(group_text(item))).collect()
                    }
                    Value::Num(number) => vec![(Value::Num(number), group_text(&value))],
                    other => vec![named(group_text(&other))],
                });
            }
            GroupKey::Field(name) => name.as_str(),
        };
        if let Some((_, field)) = DATE_FIELDS.iter().find(|(known, _)| *known == name) {
            return Ok(vec![match field.day(task) {
                Some(day) => (Value::Num(day as f64), format_date(date_from_number(day))),
                None => named(String::new()),
            }]);
        }
        Ok(vec![match name {
            "tags" if task.tags.is_empty() => named(String::new()),
            "tags" => return Ok(task.tags.iter().cloned().map(named).collect()),
            "priority" => (
                Value::Num(-f64::from(priority_rank(task.priority.as_deref()))),
                task.priority.clone().unwrap_or_default(),
            ),
            "status" => (
                Value::Num(f64::from(type_order(&self.status_type(task)))),
                task.status.clone(),
            ),
            "status.name" => named(self.text(TextField::StatusName, task)),
            "status.type" => {
                let name = self.status_type(task);
                (Value::Num(f64::from(type_order(&name))), name)
            }
            "urgency" => {
                let urgency = urgency(task, self.today);
                (Value::Num(-urgency), format!("{urgency:.2}"))
            }
            "recurring" => {
                let recurring = task.repeat.is_some();
                let name = if recurring {
                    "recurring"
                } else {
                    "not recurring"
                };
                (Value::Num(f64::from(u8::from(!recurring))), name.to_owned())
            }
            "recurrence" => named(self.text(TextField::Recurrence, task)),
            "path" => named(without_extension(&task.path).to_owned()),
            "root" => named(root_of(&task.path)),
            "folder" => named(folder_of(&task.path)),
            "filename" => named(without_extension(filename_of(&task.path)).to_owned()),
            "heading" => named(task.heading.clone().unwrap_or_default()),
            "id" => named(task.id.clone().unwrap_or_default()),
            "description" => named(task.text.clone()),
            _ => {
                let note = without_extension(filename_of(&task.path));
                named(match &task.heading {
                    Some(heading) => format!("{note} › {heading}"),
                    None => note.to_owned(),
                })
            }
        }])
    }

    fn call(&self, function: &Script, task: &QueryTask) -> Result<Value, String> {
        script::run(
            function,
            &[
                ("task", self.task_object(task)),
                ("query", self.query_value.clone()),
            ],
            self.today,
        )
        .map_err(|message| format!("{message} (task “{}”)", task.text))
    }

    fn query_object(&self, tasks: &[QueryTask]) -> Value {
        let file = self.query.file.as_deref().unwrap_or("");
        let mut query = BTreeMap::from([("file", self.file_object(file))]);
        if self.query.all_tasks {
            let all = tasks.iter().map(|task| self.task_object(task)).collect();
            query.insert("allTasks", script::list(all));
        }
        Value::Object(Rc::new(query))
    }

    fn file_object(&self, path: &str) -> Value {
        let properties = self
            .vault
            .properties
            .get(path)
            .map(|fields| {
                fields
                    .iter()
                    .map(|(key, value)| script::list(vec![script::text(key), from_json(value)]))
                    .collect()
            })
            .unwrap_or_default();
        Value::Object(Rc::new(BTreeMap::from([
            ("path", script::text(path)),
            (
                "pathWithoutExtension",
                script::text(without_extension(path)),
            ),
            ("root", script::text(&root_of(path))),
            ("folder", script::text(&folder_of(path))),
            ("filename", script::text(filename_of(path))),
            (
                "filenameWithoutExtension",
                script::text(without_extension(filename_of(path))),
            ),
            ("properties", script::list(properties)),
        ])))
    }

    fn task_object(&self, task: &QueryTask) -> Value {
        let date = |field: DateField| Value::Date(field.day(task));
        let tags = script::list(
            task.tags
                .iter()
                .map(|tag| script::text(&format!("#{tag}")))
                .collect(),
        );
        let words: Vec<&str> = task
            .text
            .split_whitespace()
            .filter(|word| !word.starts_with('#') || word.len() == 1)
            .collect();
        let (status_name, status_type, symbol, next) =
            status_info(&task.status, self.vault.settings);
        let rank = priority_rank(task.priority.as_deref());
        let priority = match task.priority.as_deref() {
            Some("highest") => "Highest",
            Some("high") => "High",
            Some("medium") => "Medium",
            Some("low") => "Low",
            Some("lowest") => "Lowest",
            _ => "Normal",
        };
        Value::Object(Rc::new(BTreeMap::from([
            ("description", script::text(&task.text)),
            ("descriptionWithoutTags", script::text(&words.join(" "))),
            ("isDone", Value::Bool(self.is_done(task))),
            (
                "status",
                Value::Object(Rc::new(BTreeMap::from([
                    ("name", script::text(&status_name)),
                    ("type", script::text(&status_type)),
                    ("symbol", script::text(&symbol)),
                    ("nextSymbol", script::text(&next)),
                    (
                        "typeGroupText",
                        script::text(&format!("%%{}%%{status_type}", type_order(&status_type))),
                    ),
                ]))),
            ),
            ("due", date(DateField::Due)),
            ("scheduled", date(DateField::Scheduled)),
            ("start", date(DateField::Start)),
            ("created", date(DateField::Created)),
            ("done", date(DateField::Completion)),
            ("cancelled", date(DateField::Cancelled)),
            ("happens", date(DateField::Happens)),
            ("tags", tags),
            ("priorityName", script::text(priority)),
            ("priorityNumber", Value::Num(f64::from(5 - rank))),
            (
                "priorityNameGroupText",
                script::text(&format!("%%{}%%{priority} priority", 5 - rank)),
            ),
            ("urgency", Value::Num(urgency(task, self.today))),
            ("isRecurring", Value::Bool(task.repeat.is_some())),
            (
                "recurrenceRule",
                script::text(task.repeat.as_deref().unwrap_or("")),
            ),
            ("id", script::text(task.id.as_deref().unwrap_or(""))),
            (
                "dependsOn",
                script::list(task.depends_on.iter().map(|id| script::text(id)).collect()),
            ),
            (
                "onCompletion",
                script::text(task.on_completion.as_deref().unwrap_or("")),
            ),
            ("blocked", Value::Bool(self.blocked(task))),
            ("blocking", Value::Bool(self.blocking(task))),
            ("heading", script::optional(task.heading.as_deref())),
            ("hasHeading", Value::Bool(task.heading.is_some())),
            ("lineNumber", Value::Num(task.line.saturating_sub(1) as f64)),
            ("file", self.file_object(&task.path)),
        ])))
    }
}

/// A group name from a function: `%%…%%` parts only order the groups, so
/// the name shown leaves them to the caller.
fn group_text(value: &Value) -> String {
    match value {
        Value::Null | Value::Undefined => String::new(),
        other => script::show(other),
    }
}

fn type_order(name: &str) -> i32 {
    match name {
        "IN_PROGRESS" => 1,
        "TODO" => 2,
        "ON_HOLD" => 3,
        "DONE" => 4,
        "CANCELLED" => 5,
        _ => 6,
    }
}

fn from_json(value: &Json) -> Value {
    match value {
        Json::Null => Value::Null,
        Json::Bool(value) => Value::Bool(*value),
        Json::Number(number) => Value::Num(number.as_f64().unwrap_or(f64::NAN)),
        Json::String(value) => script::text(value),
        Json::Array(items) => script::list(items.iter().map(from_json).collect()),
        Json::Object(_) => script::text(&value.to_string()),
    }
}
