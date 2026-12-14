//! The Obsidian Tasks query subset: a pure parser and evaluator over the
//! task index, for live ```` ```tasks ```` blocks.
//!
//! The syntax follows the public Tasks plugin documentation (Quick
//! Reference): filters (`done`, `not done`, date filters with
//! `before`/`after`/`on`/`on or before`/`on or after`/`in`, `has`/`no` date,
//! `path includes`, `tags include`, `description includes`, `priority is`,
//! `heading includes`), boolean `AND`/`OR`/`NOT`/`XOR` with parentheses,
//! `sort by`, `group by`, `limit`, and `hide`/`show` lines. Anything else
//! is a typed [`QueryError`] naming the offending line; the block source
//! is never modified here.
//!
//! Dates are `YYYY-MM-DD` (the shape the core already stores) plus the
//! keywords `today`, `tomorrow`, `yesterday`, and the period forms
//! `this week|month|quarter|year` (also `last`/`next`), and explicit
//! ranges `in YYYY-MM-DD YYYY-MM-DD`. Today is injected by the caller;
//! this module reads no clock.
//!
//! Scope choices (documented in `docs/tasks-query.md`): one `group by`
//! and one `sort by` per block; each repeated `limit`/`group`/`sort`
//! line replaces the previous one. `description` is the task's display
//! text (fields stripped); `tags include` matches the exact normalized
//! tag; `heading` is the nearest preceding heading of the note.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

/// One task as the query reads it: the metadata task shape plus its path
/// and the heading above it in its note.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct QueryTask {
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
    #[serde(default)]
    pub due: Option<String>,
    #[serde(default)]
    pub scheduled: Option<String>,
    #[serde(default)]
    pub start: Option<String>,
    #[serde(default)]
    pub created: Option<String>,
    #[serde(default)]
    pub completion: Option<String>,
    #[serde(default)]
    pub priority: Option<String>,
    #[serde(default)]
    pub repeat: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    /// The nearest heading above the task in its note, if any.
    #[serde(default)]
    pub heading: Option<String>,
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

/// One filter term of a boolean expression.
#[derive(Clone, Debug, PartialEq)]
enum Term {
    Done,
    DateCmp {
        field: DateField,
        op: DateOp,
        range: (String, String),
    },
    HasDate(DateField),
    NoDate(DateField),
    PathIncludes(String),
    PathExcludes(String),
    TagIncludes(String),
    TagExcludes(String),
    DescriptionIncludes(String),
    DescriptionExcludes(String),
    PriorityIs(String),
    PriorityAbove(String),
    PriorityBelow(String),
    HeadingIncludes(String),
    HeadingExcludes(String),
    Recurring(bool),
    /// `happens <op> <date>`: the task's effective date (due, else
    /// scheduled, else start) satisfies the comparison - the plugin's
    /// way to ask "what is on today" across today's three date fields.
    Happens {
        op: DateOp,
        range: (String, String),
    },
    And(Box<Expr>, Box<Expr>),
    Or(Box<Expr>, Box<Expr>),
    Not(Box<Expr>),
    Xor(Box<Expr>, Box<Expr>),
}

type Expr = Term;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DateField {
    Due,
    Scheduled,
    Start,
    Created,
    Completion,
}

impl DateField {
    fn get(self, task: &QueryTask) -> Option<&str> {
        match self {
            Self::Due => task.due.as_deref(),
            Self::Scheduled => task.scheduled.as_deref(),
            Self::Start => task.start.as_deref(),
            Self::Created => task.created.as_deref(),
            Self::Completion => task.completion.as_deref(),
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Due => "due",
            Self::Scheduled => "scheduled",
            Self::Start => "start",
            Self::Created => "created",
            Self::Completion => "completion",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DateOp {
    Before,
    After,
    On,
    OnOrBefore,
    OnOrAfter,
    In,
}

/// A parsed query block: the filter expression plus the presentation
/// instructions the UI refactor consumes.
#[derive(Clone, Debug, PartialEq)]
pub struct Query {
    filter: Option<Expr>,
    /// `due`, `scheduled`, `start`, `created`, `completion`, `done`,
    /// `priority`, `path`, `folder`, `filename`, `description`, `heading`,
    /// `status`, `tags`, or `recurrence` when `group by` is given.
    pub group_by: Option<String>,
    /// The `sort by` field, when given.
    pub sort_by: Option<String>,
    /// `desc` reverses the sort.
    pub sort_descending: bool,
    /// Maximum tasks returned, applied after sorting.
    pub limit: Option<usize>,
    /// `hide` line arguments, in block order.
    pub hide: Vec<String>,
    /// `show` line arguments, in block order.
    pub show: Vec<String>,
}

impl Query {
    fn new() -> Self {
        Self {
            filter: None,
            group_by: None,
            sort_by: None,
            sort_descending: false,
            limit: None,
            hide: Vec::new(),
            show: Vec::new(),
        }
    }
}

/// The result of running one query: the flat list (sorted, limited), the
/// groups when `group by` was given, and the display flags.
#[derive(Clone, Debug, Serialize)]
pub struct QueryResult {
    pub tasks: Vec<QueryTask>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub groups: Vec<QueryGroup>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hide: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub show: Vec<String>,
    /// Set when `today` was not a valid `YYYY-MM-DD` date.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub error: String,
}

/// One `group by` bucket, in display order.
#[derive(Clone, Debug, Serialize)]
pub struct QueryGroup {
    pub key: String,
    pub tasks: Vec<QueryTask>,
}

const DATE_FIELDS: [(&str, DateField); 6] = [
    ("due", DateField::Due),
    ("scheduled", DateField::Scheduled),
    ("starts", DateField::Start),
    ("start", DateField::Start),
    ("created", DateField::Created),
    ("done", DateField::Completion),
];

const SORT_FIELDS: &[&str] = &[
    "due",
    "scheduled",
    "start",
    "created",
    "done",
    "priority",
    "path",
    "folder",
    "filename",
    "description",
    "heading",
    "status",
    "tags",
];

const GROUP_FIELDS: &[&str] = &[
    "due",
    "scheduled",
    "start",
    "created",
    "done",
    "priority",
    "path",
    "folder",
    "filename",
    "description",
    "heading",
    "status",
    "tags",
    "recurrence",
];

fn err(source: &str, line: &str, message: impl Into<String>) -> QueryError {
    QueryError {
        line: line.trim().to_owned(),
        source: source.to_owned(),
        message: message.into(),
    }
}

/// Parses one `tasks` block's source (the lines between the fences).
pub fn parse(source: &str) -> Result<Query, QueryError> {
    let mut query = Query::new();
    let mut lines: Vec<&str> = Vec::new();
    for raw in source.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        // `sort by`/`group by`/`limit`/`hide`/`show` are block-level
        // instructions, never part of a boolean expression.
        if let Some(rest) = strip_word(line, "sort by") {
            let (field, descending) = parse_sort(rest, source, line)?;
            query.sort_by = Some(field);
            query.sort_descending = descending;
            continue;
        }
        if let Some(rest) = strip_word(line, "group by") {
            let field = rest.trim().to_lowercase();
            if !GROUP_FIELDS.contains(&field.as_str()) {
                return Err(err(
                    source,
                    line,
                    format!(
                        "unknown group field {field:?} in `{line}`; supported: {}",
                        GROUP_FIELDS.join(", ")
                    ),
                ));
            }
            query.group_by = Some(field);
            continue;
        }
        if let Some(rest) = strip_word(line, "limit") {
            let rest = strip_word(rest.trim(), "groups").unwrap_or(rest.trim());
            let rest = rest.trim();
            let count: usize = rest.parse().map_err(|_| {
                err(
                    source,
                    line,
                    format!("limit needs a number in `{line}`, got {rest:?}"),
                )
            })?;
            query.limit = Some(count);
            continue;
        }
        if let Some(rest) = strip_word(line, "hide") {
            query.hide.push(normalize_display(rest));
            continue;
        }
        if let Some(rest) = strip_word(line, "show") {
            query.show.push(normalize_display(rest));
            continue;
        }
        lines.push(line);
    }
    if !lines.is_empty() {
        let joined = lines.join(" ");
        let mut parser = Parser {
            tokens: tokenize(&joined),
            pos: 0,
            source: source.to_owned(),
            line: joined.clone(),
            depth: 0,
        };
        let expr = parser.parse_expression(source, &joined)?;
        if parser.pos != parser.tokens.len() {
            return Err(err(
                source,
                &joined,
                format!(
                    "unexpected trailing input {:?} in `{joined}`",
                    parser.tokens[parser.pos..].join(" ")
                ),
            ));
        }
        query.filter = Some(expr);
    }
    Ok(query)
}

/// Splits `line` after the case-insensitive `word` (a whole word), if present.
fn strip_word<'a>(line: &'a str, word: &str) -> Option<&'a str> {
    let mut chars = line.char_indices();
    let mut end = 0;
    for want in word.chars() {
        match chars.next() {
            Some((index, got)) if got.eq_ignore_ascii_case(&want) => end = index + got.len_utf8(),
            _ => return None,
        }
    }
    let rest = &line[end..];
    if !rest.is_empty() && !rest.starts_with(|c: char| c.is_whitespace() || c == '(') {
        return None;
    }
    Some(rest)
}

fn parse_sort(rest: &str, source: &str, line: &str) -> Result<(String, bool), QueryError> {
    let mut words = rest.trim().to_lowercase();
    let mut descending = false;
    if let Some(stripped) = strip_word(&words.clone(), "desc") {
        descending = true;
        words = stripped.trim().to_owned();
    }
    if let Some(stripped) = strip_word(&words.clone(), "asc") {
        words = stripped.trim().to_owned();
    }
    let field = words.trim().to_owned();
    if !SORT_FIELDS.contains(&field.as_str()) {
        return Err(err(
            source,
            line,
            format!(
                "unknown sort field {field:?} in `{line}`; supported: {}",
                SORT_FIELDS.join(", ")
            ),
        ));
    }
    Ok((field, descending))
}

fn normalize_display(rest: &str) -> String {
    rest.trim()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Tokens of one filter line: words plus grouping punctuation. A word
/// stops at whitespace or a parenthesis, so `(not done)` tokenizes.
fn tokenize(line: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    for ch in line.chars() {
        if ch.is_whitespace() {
            if !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
        } else if ch == '(' || ch == ')' {
            if !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
            tokens.push(ch.to_string());
        } else {
            current.push(ch);
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

struct Parser {
    tokens: Vec<String>,
    pos: usize,
    source: String,
    line: String,
    /// Open-group depth; bounded so adversarial nesting refuses
    /// instead of overflowing the stack (fuzz-found, 2026-12-12).
    depth: usize,
}

/// Maximum group nesting the query parser accepts.
const MAX_DEPTH: usize = 128;

impl Parser {
    fn peek(&self) -> Option<&str> {
        self.tokens.get(self.pos).map(String::as_str)
    }

    fn next(&mut self) -> Option<String> {
        let token = self.tokens.get(self.pos).cloned();
        if token.is_some() {
            self.pos += 1;
        }
        token
    }

    fn fail(&self, message: impl Into<String>) -> QueryError {
        err(&self.source, &self.line, message)
    }

    /// `term (AND|OR|XOR term)*` — also the multi-line AND of separate
    /// filter lines, which the caller joined with spaces.
    fn parse_expression(&mut self, source: &str, line: &str) -> Result<Expr, QueryError> {
        // Implicit AND binds loosest: separate filter lines (joined with
        // spaces) are ANDed, and an explicit operator inside one line
        // applies to its own two terms first. So parse one explicit
        // chain, then fold following terms with implicit AND.
        let mut left = self.parse_chain(source, line)?;
        loop {
            match self.peek() {
                Some(token) if token != ")" => {
                    let right = self.parse_chain(source, line)?;
                    left = Term::And(Box::new(left), Box::new(right));
                }
                _ => break,
            }
        }
        Ok(left)
    }

    /// One `term ((AND|OR|XOR) term)*` chain, left-associative.
    fn parse_chain(&mut self, source: &str, line: &str) -> Result<Expr, QueryError> {
        let mut left = self.parse_unary(source, line)?;
        loop {
            match self.peek().map(str::to_lowercase) {
                Some(op) if op == "and" => {
                    self.next();
                    let right = self.parse_unary(source, line)?;
                    left = Term::And(Box::new(left), Box::new(right));
                }
                Some(op) if op == "or" => {
                    self.next();
                    let right = self.parse_unary(source, line)?;
                    left = Term::Or(Box::new(left), Box::new(right));
                }
                Some(op) if op == "xor" => {
                    self.next();
                    let right = self.parse_unary(source, line)?;
                    left = Term::Xor(Box::new(left), Box::new(right));
                }
                _ => break,
            }
        }
        Ok(left)
    }

    fn parse_unary(&mut self, source: &str, line: &str) -> Result<Expr, QueryError> {
        match self.peek().map(str::to_lowercase) {
            Some(op) if op == "not" => {
                // `NOT (…)` negates the group; `not done` is a term.
                let save = self.pos;
                self.next();
                if self.peek() == Some("(") {
                    let inner = self.parse_group(source, line)?;
                    return Ok(Term::Not(Box::new(inner)));
                }
                self.pos = save;
                self.parse_term(source, line)
            }
            _ => self.parse_term(source, line),
        }
    }

    fn parse_group(&mut self, source: &str, line: &str) -> Result<Expr, QueryError> {
        // Consumes `(`, the expression, and `)`.
        if self.next().as_deref() != Some("(") {
            return Err(self.fail("expected ("));
        }
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(self.fail("the filter groups nest too deeply"));
        }
        let inner = self.parse_expression(source, line);
        self.depth -= 1;
        let inner = inner?;
        if self.next().as_deref() != Some(")") {
            return Err(self.fail(format!("expected ) to close the group in `{}`", self.line)));
        }
        Ok(inner)
    }

    fn parse_term(&mut self, source: &str, line: &str) -> Result<Expr, QueryError> {
        let first = self.next().ok_or_else(|| self.fail("expected a filter"))?;
        let lower = first.to_lowercase();
        if first == "(" {
            self.pos -= 1;
            return self.parse_group(source, line);
        }
        // `done`, `not done`, and the completion-date filter
        // `done before <date>` (the plugin's `done` date field).
        if lower == "done" {
            match self.peek().map(str::to_lowercase).as_deref() {
                Some("before" | "after" | "on" | "in") => {
                    return self.parse_date_filter(DateField::Completion, source, line);
                }
                _ => return Ok(Term::Done),
            }
        }
        if lower == "not" {
            let next = self.next().unwrap_or_default();
            if next.eq_ignore_ascii_case("done") {
                return Ok(Term::Not(Box::new(Term::Done)));
            }
            return Err(self.fail(format!("unknown filter `not {next}`")));
        }
        // Date filters: `due before <date>`, `has due date`, `no due date`.
        if lower == "has" || lower == "no" {
            let field_word = self.next().unwrap_or_default();
            let is_has = lower == "has";
            if let Some((_, field)) = DATE_FIELDS
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case(&field_word))
            {
                let tail = self.next().unwrap_or_default();
                if !tail.eq_ignore_ascii_case("date") {
                    return Err(self.fail(format!("expected `date` after `{field_word}`")));
                }
                return Ok(if is_has {
                    Term::HasDate(*field)
                } else {
                    Term::NoDate(*field)
                });
            }
            if field_word.eq_ignore_ascii_case("tags") {
                return Ok(if is_has {
                    Term::TagIncludes(String::new())
                } else {
                    // No tags at all (the empty-tag match is "has any").
                    Term::Not(Box::new(Term::TagIncludes(String::new())))
                });
            }
            return Err(self.fail(format!("unknown filter `{lower} {field_word}`")));
        }
        if let Some((_, field)) = DATE_FIELDS
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(&lower))
        {
            return self.parse_date_filter(*field, source, line);
        }
        // Priority.
        if lower == "priority" {
            return self.parse_priority(source, line);
        }
        // `happens before|after|on|in <date>` over the effective date.
        if lower == "happens" {
            return self.parse_happens(source, line);
        }
        // Recurrence.
        if lower == "is" {
            let next = self.next().unwrap_or_default().to_lowercase();
            return match next.as_str() {
                "recurring" => Ok(Term::Recurring(true)),
                "not" => {
                    let tail = self.next().unwrap_or_default().to_lowercase();
                    if tail == "recurring" {
                        Ok(Term::Recurring(false))
                    } else {
                        Err(self.fail(format!("unknown filter `is not {tail}`")))
                    }
                }
                _ => Err(self.fail(format!("unknown filter `is {next}`"))),
            };
        }
        // Text filters.
        for (head, kind) in [
            ("path", TextKind::Path),
            ("description", TextKind::Description),
            ("heading", TextKind::Heading),
        ] {
            if lower == head {
                return self.parse_text_filter(kind, source, line);
            }
        }
        // Tag filters: `tag includes x`, `tags include x`, and negations.
        if lower == "tag" || lower == "tags" {
            return self.parse_tag_filter(source, line);
        }
        Err(self.fail(format!(
            "unknown instruction `{}`; supported filters are documented in docs/tasks-query.md",
            line.trim()
        )))
    }

    /// `happens <op> <date>`, sharing the date filters' operators and
    /// tails (`before`, `after`, `on`, `on or before/after`, `in`).
    fn parse_happens(&mut self, source: &str, line: &str) -> Result<Expr, QueryError> {
        let op_word = self.next().unwrap_or_default().to_lowercase();
        let (op, tail) = match op_word.as_str() {
            "before" => (DateOp::Before, self.take_date_tail()?),
            "after" => (DateOp::After, self.take_date_tail()?),
            "on" => {
                let save = self.pos;
                let next = self.next().unwrap_or_default().to_lowercase();
                if next == "or" {
                    let dir = self.next().unwrap_or_default().to_lowercase();
                    let op = match dir.as_str() {
                        "before" => DateOp::OnOrBefore,
                        "after" => DateOp::OnOrAfter,
                        _ => {
                            return Err(self.fail(format!(
                                "expected `before` or `after` after `happens on or`, got `{dir}`"
                            )));
                        }
                    };
                    (op, self.take_date_tail()?)
                } else {
                    self.pos = save;
                    (DateOp::On, self.take_date_tail()?)
                }
            }
            "in" => (DateOp::In, self.take_period_tail()?),
            other => {
                return Err(self.fail(format!(
                    "expected before/after/on/in after `happens`, got `{other}`"
                )));
            }
        };
        let _ = (source, line);
        Ok(Term::Happens { op, range: tail })
    }

    fn parse_date_filter(
        &mut self,
        field: DateField,
        _source: &str,
        _line: &str,
    ) -> Result<Expr, QueryError> {
        let op_word = self.next().unwrap_or_default().to_lowercase();
        let (op, tail) = match op_word.as_str() {
            "before" => (DateOp::Before, self.take_date_tail()?),
            "after" => (DateOp::After, self.take_date_tail()?),
            "on" => {
                // `on or before …` / `on or after …` / plain `on …`.
                let save = self.pos;
                let next = self.next().unwrap_or_default().to_lowercase();
                if next == "or" {
                    let dir = self.next().unwrap_or_default().to_lowercase();
                    let op = match dir.as_str() {
                        "before" => DateOp::OnOrBefore,
                        "after" => DateOp::OnOrAfter,
                        _ => {
                            return Err(self.fail(format!(
                                "expected `before` or `after` after `on or`, got `{dir}`"
                            )));
                        }
                    };
                    (op, self.take_date_tail()?)
                } else {
                    self.pos = save;
                    (DateOp::On, self.take_date_tail()?)
                }
            }
            "in" => (DateOp::In, self.take_period_tail()?),
            other => {
                return Err(self.fail(format!(
                    "expected before/after/on/in after `{}`, got `{}`",
                    field.name(),
                    other
                )));
            }
        };
        Ok(Term::DateCmp {
            field,
            op,
            range: tail,
        })
    }

    /// One date value: `YYYY-MM-DD`, `today`, `tomorrow`, `yesterday`, or
    /// a period (`this week`, …) — `due before in this week` and
    /// `due before this week` both name the period. Kept symbolic;
    /// resolved against the injected today at evaluation.
    fn take_date_tail(&mut self) -> Result<(String, String), QueryError> {
        let word = self.next().ok_or_else(|| self.fail("expected a date"))?;
        // `due before in this week` — the plugin spells the period with
        // an `in` after before/after/on; skip it.
        let word = if word.eq_ignore_ascii_case("in") {
            self.next()
                .ok_or_else(|| self.fail("expected a date after `in`"))?
        } else {
            word
        };
        let lower = word.to_lowercase();
        if is_date_shape(&word) {
            return Ok((word.clone(), word));
        }
        match lower.as_str() {
            "today" | "tomorrow" | "yesterday" => Ok((lower.clone(), lower)),
            "this" | "last" | "next" => {
                let unit = self.next().unwrap_or_default().to_lowercase();
                if !matches!(unit.as_str(), "week" | "month" | "quarter" | "year") {
                    return Err(self.fail(format!("unknown period `{lower} {unit}`")));
                }
                let period = format!("{lower} {unit}");
                Ok((period.clone(), period))
            }
            other => Err(self.fail(format!("unknown date `{other}` in `{}`", self.line))),
        }
    }

    /// A period: `this week`, an explicit `YYYY-MM-DD YYYY-MM-DD` range,
    /// or a single `YYYY-MM-DD` (the whole day).
    fn take_period_tail(&mut self) -> Result<(String, String), QueryError> {
        let word = self.next().ok_or_else(|| self.fail("expected a period"))?;
        let lower = word.to_lowercase();
        if lower == "this" || lower == "last" || lower == "next" {
            let unit = self.next().unwrap_or_default().to_lowercase();
            if !matches!(unit.as_str(), "week" | "month" | "quarter" | "year") {
                return Err(self.fail(format!("unknown period `{lower} {unit}`")));
            }
            return Ok((format!("{lower} {unit}"), format!("{lower} {unit}")));
        }
        if is_date_shape(&word) {
            let second = self
                .next()
                .ok_or_else(|| self.fail("expected a second date in the range"))?;
            if !is_date_shape(&second) {
                return Err(self.fail(format!("unknown date `{second}`")));
            }
            return Ok((word.clone(), second));
        }
        match lower.as_str() {
            "today" | "tomorrow" | "yesterday" => {
                let same = lower.clone();
                Ok((same.clone(), same))
            }
            other => Err(self.fail(format!("unknown period `{other}`"))),
        }
    }

    fn parse_priority(&mut self, _source: &str, _line: &str) -> Result<Expr, QueryError> {
        let word = self.next().unwrap_or_default().to_lowercase();
        if word != "is" {
            return Err(self.fail(format!("expected `is` after `priority`, got `{word}`")));
        }
        let first = self.next().unwrap_or_default().to_lowercase();
        match first.as_str() {
            "above" | "below" => {
                let value = self
                    .next()
                    .ok_or_else(|| self.fail("expected a priority"))?
                    .to_lowercase();
                check_priority(&value, self)?;
                Ok(if first == "above" {
                    Term::PriorityAbove(value)
                } else {
                    Term::PriorityBelow(value)
                })
            }
            "not" => {
                let value = self
                    .next()
                    .ok_or_else(|| self.fail("expected a priority"))?
                    .to_lowercase();
                check_priority(&value, self)?;
                Ok(Term::Not(Box::new(Term::PriorityIs(value))))
            }
            value => {
                check_priority(value, self)?;
                Ok(Term::PriorityIs(value.to_owned()))
            }
        }
    }

    fn parse_text_filter(
        &mut self,
        kind: TextKind,
        _source: &str,
        _line: &str,
    ) -> Result<Expr, QueryError> {
        let (negated, ()) = self.take_includes()?;
        let text = self.take_phrase()?;
        Ok(kind.to_term(text, negated))
    }

    fn parse_tag_filter(&mut self, _source: &str, _line: &str) -> Result<Expr, QueryError> {
        let (negated, _) = self.take_includes()?;
        let raw = self.take_phrase()?;
        let tag = raw.trim_start_matches('#').to_lowercase();
        Ok(if negated {
            Term::TagExcludes(tag)
        } else {
            Term::TagIncludes(tag)
        })
    }

    /// Consumes `includes`/`include` (or their negations) and returns
    /// whether the filter is negated.
    fn take_includes(&mut self) -> Result<(bool, ()), QueryError> {
        let first = self.next().unwrap_or_default().to_lowercase();
        match first.as_str() {
            "includes" | "include" => Ok((false, ())),
            "does" => {
                let second = self.next().unwrap_or_default().to_lowercase();
                if second == "not" {
                    let third = self.next().unwrap_or_default().to_lowercase();
                    if third == "include" || third == "includes" {
                        return Ok((true, ()));
                    }
                    return Err(self.fail(format!(
                        "expected `include` after `does not`, got `{third}`"
                    )));
                }
                Err(self.fail(format!("expected `not` after `does`, got `{second}`")))
            }
            "is" => {
                // `is not included` is not Tasks syntax, but `does not include` is.
                Err(self.fail("expected `includes` or `does not include`"))
            }
            other => Err(self.fail(format!(
                "expected `includes` or `does not include`, got `{other}`"
            ))),
        }
    }

    /// The remaining words of the filter, up to a boolean operator or a
    /// closing parenthesis.
    fn take_phrase(&mut self) -> Result<String, QueryError> {
        let mut words = Vec::new();
        while let Some(token) = self.peek() {
            let lower = token.to_lowercase();
            if matches!(lower.as_str(), "and" | "or" | "xor") || token == ")" {
                break;
            }
            words.push(self.next().unwrap());
        }
        if words.is_empty() {
            return Err(self.fail("expected text after the filter"));
        }
        Ok(words.join(" "))
    }
}

#[derive(Clone, Copy, PartialEq)]
enum TextKind {
    Path,
    Description,
    Heading,
}

impl TextKind {
    fn to_term(self, text: String, negated: bool) -> Term {
        match (self, negated) {
            (Self::Path, false) => Term::PathIncludes(text),
            (Self::Path, true) => Term::PathExcludes(text),
            (Self::Description, false) => Term::DescriptionIncludes(text),
            (Self::Description, true) => Term::DescriptionExcludes(text),
            (Self::Heading, false) => Term::HeadingIncludes(text),
            (Self::Heading, true) => Term::HeadingExcludes(text),
        }
    }
}

fn check_priority(value: &str, parser: &Parser) -> Result<(), QueryError> {
    if matches!(
        value,
        "highest" | "high" | "medium" | "low" | "lowest" | "none"
    ) {
        Ok(())
    } else {
        Err(parser.fail(format!("unknown priority `{value}`")))
    }
}

fn is_date_shape(text: &str) -> bool {
    date_parts(text).is_some()
}

/// A real `YYYY-MM-DD` calendar date as `(year, month, day)`.
fn date_parts(text: &str) -> Option<(i32, u32, u32)> {
    let bytes = text.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year: i32 = text[..4].parse().ok()?;
    let month: u32 = text[5..7].parse().ok()?;
    let day: u32 = text[8..10].parse().ok()?;
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        _ => return None,
    };
    (1..=max_day).contains(&day).then_some((year, month, day))
}

fn format_date((year, month, day): (i32, u32, u32)) -> String {
    format!("{year:04}-{month:02}-{day:02}")
}

/// Days since an epoch (Howard Hinnant's civil algorithm), so `today`
/// arithmetic needs no date library.
fn day_number((year, month, day): (i32, u32, u32)) -> i64 {
    let year_adj = if month <= 2 { year - 1 } else { year };
    let era = if year_adj >= 0 {
        year_adj
    } else {
        year_adj - 399
    } / 400;
    let yoe = year_adj - era * 400;
    let mp = if month > 2 { month - 3 } else { month + 9 } as i64;
    let doy = (153 * mp + 2) / 5 + day as i64 - 1;
    let doe = yoe as i64 * 365 + yoe as i64 / 4 - yoe as i64 / 100 + doy;
    era as i64 * 146097 + doe - 719468
}

fn date_from_number(number: i64) -> (i32, u32, u32) {
    let z = number + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { year + 1 } else { year };
    (year as i32, month as u32, day as u32)
}

/// Resolves a stored date word against today, to an inclusive range.
fn resolve_range(word: &str, today: (i32, u32, u32)) -> Option<(String, String)> {
    if let Some(parts) = date_parts(word) {
        let text = format_date(parts);
        return Some((text.clone(), text));
    }
    let base = day_number(today);
    match word {
        "today" => {
            let text = format_date(today);
            Some((text.clone(), text))
        }
        "tomorrow" => {
            let text = format_date(date_from_number(base + 1));
            Some((text.clone(), text))
        }
        "yesterday" => {
            let text = format_date(date_from_number(base - 1));
            Some((text.clone(), text))
        }
        _ => {
            let (which, unit) = word.split_once(' ')?;
            let shift: i64 = match which {
                "this" => 0,
                "last" => -1,
                "next" => 1,
                _ => return None,
            };
            let (start, end) = period_bounds(today, unit, shift)?;
            Some((format_date(start), format_date(end)))
        }
    }
}

/// Resolves a stored range pair against today: an explicit
/// `YYYY-MM-DD YYYY-MM-DD` pair is used directly, a period word gives
/// its bounds, and a single date word gives that day.
fn resolve_pair(a: &str, b: &str, today: (i32, u32, u32)) -> Option<(String, String)> {
    if a == b {
        return resolve_range(a, today);
    }
    let start = resolve_range(a, today)?.0;
    let end = resolve_range(b, today)?.1;
    Some((start, end))
}

type DateParts = (i32, u32, u32);

fn period_bounds(today: DateParts, unit: &str, shift: i64) -> Option<(DateParts, DateParts)> {
    let base = day_number(today);
    match unit {
        "week" => {
            // Monday is day 0 of the week (day_number 0 = 1970-01-01, Thursday).
            let weekday = (base + 3).rem_euclid(7); // Mon=0 .. Sun=6
            let monday = base - weekday + shift * 7;
            Some((date_from_number(monday), date_from_number(monday + 6)))
        }
        "month" => {
            let (year, month, _) = today;
            let total = year as i64 * 12 + (month as i64 - 1) + shift;
            let y = total.div_euclid(12) as i32;
            let m = total.rem_euclid(12) as u32 + 1;
            let end_day = match m {
                1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
                4 | 6 | 9 | 11 => 30,
                2 if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
                _ => 28,
            };
            Some(((y, m, 1), (y, m, end_day)))
        }
        "quarter" => {
            let (year, month, _) = today;
            let quarter = (month - 1) / 3;
            let total = year as i64 * 4 + quarter as i64 + shift;
            let y = total.div_euclid(4) as i32;
            let q = total.rem_euclid(4) as u32;
            let (start_month, end_month, end_day) = match q {
                0 => (1, 3, 31),
                1 => (4, 6, 30),
                2 => (7, 9, 30),
                _ => (10, 12, 31),
            };
            Some(((y, start_month, 1), (y, end_month, end_day)))
        }
        "year" => {
            let y = today.0 + shift as i32;
            Some(((y, 1, 1), (y, 12, 31)))
        }
        _ => None,
    }
}

fn priority_rank(priority: Option<&str>) -> i32 {
    match priority {
        Some("highest") => 5,
        Some("high") => 4,
        Some("medium") => 3,
        Some("low") => 2,
        Some("lowest") => 1,
        _ => 0,
    }
}

fn eval(term: &Term, task: &QueryTask, today: (i32, u32, u32)) -> bool {
    match term {
        Term::Done => task.status == "done",
        Term::Not(inner) => !eval(inner, task, today),
        Term::And(left, right) => eval(left, task, today) && eval(right, task, today),
        Term::Or(left, right) => eval(left, task, today) || eval(right, task, today),
        Term::Xor(left, right) => eval(left, task, today) ^ eval(right, task, today),
        Term::HasDate(field) => field.get(task).is_some(),
        Term::NoDate(field) => field.get(task).is_none(),
        Term::DateCmp { field, op, range } => {
            let Some(value) = field.get(task) else {
                return false;
            };
            let Some((from, to)) = resolve_pair(&range.0, &range.1, today) else {
                return false;
            };
            match op {
                DateOp::Before => value < from.as_str(),
                DateOp::After => value > to.as_str(),
                DateOp::On => value >= from.as_str() && value <= to.as_str(),
                DateOp::OnOrBefore => value <= to.as_str(),
                DateOp::OnOrAfter => value >= from.as_str(),
                DateOp::In => value >= from.as_str() && value <= to.as_str(),
            }
        }
        Term::PathIncludes(text) => contains_ci(&task.path, text),
        Term::PathExcludes(text) => !contains_ci(&task.path, text),
        Term::TagIncludes(tag) => tag.is_empty() || task.tags.iter().any(|value| value == tag),
        Term::TagExcludes(tag) => !task.tags.iter().any(|value| value == tag),
        Term::DescriptionIncludes(text) => contains_ci(&task.text, text),
        Term::DescriptionExcludes(text) => !contains_ci(&task.text, text),
        Term::PriorityIs(value) => {
            let expected = (value != "none").then_some(value.as_str());
            task.priority.as_deref() == expected
        }
        Term::PriorityAbove(value) => {
            priority_rank(task.priority.as_deref()) > priority_rank(Some(value))
        }
        Term::PriorityBelow(value) => {
            task.priority.is_some()
                && priority_rank(task.priority.as_deref()) < priority_rank(Some(value))
        }
        Term::HeadingIncludes(text) => task
            .heading
            .as_deref()
            .is_some_and(|h| contains_ci(h, text)),
        Term::HeadingExcludes(text) => !task
            .heading
            .as_deref()
            .is_some_and(|h| contains_ci(h, text)),
        Term::Recurring(want) => task.repeat.is_some() == *want,
        Term::Happens { op, range } => {
            // The plugin's effective date: due, else scheduled, else start.
            let Some(value) = task
                .due
                .as_deref()
                .or(task.scheduled.as_deref())
                .or(task.start.as_deref())
            else {
                return false;
            };
            let Some((from, to)) = resolve_pair(&range.0, &range.1, today) else {
                return false;
            };
            match op {
                DateOp::Before => value < from.as_str(),
                DateOp::After => value > to.as_str(),
                DateOp::On | DateOp::In => value >= from.as_str() && value <= to.as_str(),
                DateOp::OnOrBefore => value <= to.as_str(),
                DateOp::OnOrAfter => value >= from.as_str(),
            }
        }
    }
}

fn contains_ci(haystack: &str, needle: &str) -> bool {
    haystack.to_lowercase().contains(&needle.to_lowercase())
}

/// Runs a parsed query over the task index, preserving input order when
/// no `sort by` is given (the sort is stable, so equal keys keep their
/// relative order), then applies `limit`, then groups.
pub fn evaluate(query: &Query, tasks: &[QueryTask], today: &str) -> QueryResult {
    let Some(today_parts) = date_parts(today) else {
        return QueryResult {
            tasks: Vec::new(),
            groups: Vec::new(),
            hide: query.hide.clone(),
            show: query.show.clone(),
            error: "invalid_today".into(),
        };
    };
    let mut found: Vec<QueryTask> = tasks
        .iter()
        .filter(|task| {
            query
                .filter
                .as_ref()
                .is_none_or(|expr| eval(expr, task, today_parts))
        })
        .cloned()
        .collect();
    if let Some(field) = &query.sort_by {
        sort_tasks(&mut found, field, query.sort_descending);
    }
    if let Some(limit) = query.limit {
        found.truncate(limit);
    }
    let groups = match &query.group_by {
        Some(field) => group_tasks(&found, field),
        None => Vec::new(),
    };
    QueryResult {
        tasks: found,
        groups,
        hide: query.hide.clone(),
        show: query.show.clone(),
        error: String::new(),
    }
}

fn sort_tasks(tasks: &mut [QueryTask], field: &str, descending: bool) {
    // Rust's sort is stable, which is exactly the plugin's tie behaviour.
    tasks.sort_by(|left, right| {
        let ordering = sort_key(left, field).cmp(&sort_key(right, field));
        if descending {
            ordering.reverse()
        } else {
            ordering
        }
    });
}

fn sort_key(task: &QueryTask, field: &str) -> String {
    match field {
        "due" => task.due.clone().unwrap_or_else(|| "~".into()),
        "scheduled" => task.scheduled.clone().unwrap_or_else(|| "~".into()),
        "start" => task.start.clone().unwrap_or_else(|| "~".into()),
        "created" => task.created.clone().unwrap_or_else(|| "~".into()),
        "done" => task.completion.clone().unwrap_or_else(|| "~".into()),
        "priority" => format!("{:02}", 6 - priority_rank(task.priority.as_deref())),
        "path" => task.path.clone(),
        "folder" => folder_of(&task.path),
        "filename" => filename_of(&task.path),
        "description" => task.text.to_lowercase(),
        "heading" => task.heading.clone().unwrap_or_default(),
        "status" => task.status.clone(),
        "tags" => task.tags.join(" "),
        _ => String::new(),
    }
}

fn folder_of(path: &str) -> String {
    path.rsplit_once('/')
        .map(|(folder, _)| folder.to_owned())
        .unwrap_or_default()
}

fn filename_of(path: &str) -> String {
    path.rsplit('/').next().unwrap_or(path).to_owned()
}

fn group_key(task: &QueryTask, field: &str) -> String {
    match field {
        "due" => task.due.clone().unwrap_or_default(),
        "scheduled" => task.scheduled.clone().unwrap_or_default(),
        "start" => task.start.clone().unwrap_or_default(),
        "created" => task.created.clone().unwrap_or_default(),
        "done" => task.completion.clone().unwrap_or_default(),
        "priority" => task.priority.clone().unwrap_or_default(),
        "path" => task.path.clone(),
        "folder" => folder_of(&task.path),
        "filename" => filename_of(&task.path),
        "description" => task.text.clone(),
        "heading" => task.heading.clone().unwrap_or_default(),
        "status" => task.status.clone(),
        "tags" => task.tags.first().cloned().unwrap_or_default(),
        "recurrence" => task.repeat.clone().unwrap_or_default(),
        _ => String::new(),
    }
}

fn group_tasks(tasks: &[QueryTask], field: &str) -> Vec<QueryGroup> {
    let mut order: Vec<String> = Vec::new();
    let mut buckets: HashMap<String, Vec<QueryTask>> = HashMap::new();
    for task in tasks {
        let key = group_key(task, field);
        if !buckets.contains_key(&key) {
            order.push(key.clone());
        }
        buckets.entry(key).or_default().push(task.clone());
    }
    // Date and priority groups read in their natural order; the empty
    // (no value) bucket always comes last.
    order.sort_by(|left, right| cmp_group_keys(left, right, field));
    order
        .into_iter()
        .map(|key| QueryGroup {
            tasks: buckets.remove(&key).unwrap_or_default(),
            key,
        })
        .collect()
}

fn cmp_group_keys(left: &str, right: &str, field: &str) -> std::cmp::Ordering {
    match (left.is_empty(), right.is_empty()) {
        (true, true) => std::cmp::Ordering::Equal,
        (true, false) => std::cmp::Ordering::Greater,
        (false, true) => std::cmp::Ordering::Less,
        (false, false) => {
            if field == "priority" {
                priority_rank(Some(right)).cmp(&priority_rank(Some(left)))
            } else {
                left.cmp(right)
            }
        }
    }
}
