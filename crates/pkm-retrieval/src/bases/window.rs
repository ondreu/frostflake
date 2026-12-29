//! A view of a base for a window that shows a few of its rows.
//!
//! The rows are filtered, sorted, grouped, counted, summed up and searched
//! here, and [`Views`] keeps which rows those were. The window gets the rows
//! it draws and asks for more of the same answer while it is scrolled
//! ([`Views::page`]); nothing is evaluated again for that. A question that was
//! withdrawn ends within a few milliseconds.

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::ops::Range;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value as Json;

use super::rows::{Chosen, Loaded, Needs, Shape, Shown, in_pieces, sort};
use super::{
    Base, Column, DAY_MS, Definition, Expr, Filter, Formulas, Group, MAX_CHOICE_CHARS, MAX_CHOICES,
    Parser, PropertyInfo, QueryResult, ResultRow, RowRef, Rows, Scope, Stopped, Summary, Value,
    View, ViewInfo, column_expr, column_name, equal, format_date, group_keys, is_wikilink,
    link_target, parse_date, sort_order, summary,
};

type Stop<'a> = &'a (dyn Fn() -> bool + Sync);

/// Rows looked at between two looks at whether to stop.
const PIECE: usize = 1024;
/// Most rows one answer carries.
const MOST: usize = 5_000;
/// Most paths one answer carries.
const MOST_PATHS: usize = 50_000;
/// Rows a view has at most, the first in its order. The total counts all.
const MOST_ROWS: usize = 50_000;

// ---------------------------------------------------------------------------
// Questions and answers

/// What is asked of a view.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Ask {
    pub view: usize,
    /// Only what the file says (its views and their settings), or how many
    /// notes match besides: no rows, summaries or formulas' results.
    pub only: Option<Only>,
    /// Rows with these words in their path or in a cell.
    pub search: String,
    /// How many rows to give: the first ones, over all groups.
    pub rows: usize,
    /// The first rows of each group, for a board.
    pub each: usize,
    /// How many groups to give; 0 is the usual number.
    pub groups: usize,
    /// More rows, those a window showed before it asked again.
    pub windows: Vec<Window>,
    /// The properties of the notes the base covers.
    pub properties: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Only {
    Views,
    Count,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
pub struct Span {
    pub from: usize,
    pub count: usize,
}

/// Some rows of one group.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
pub struct Window {
    pub group: usize,
    pub from: usize,
    pub count: usize,
}

/// More of a view that was asked for before; only what is named is given.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct PageAsk {
    pub windows: Vec<Window>,
    /// Rows by their place in the whole view, over its groups.
    pub rows: Option<Span>,
    /// More groups, each without its rows.
    pub groups: Option<Span>,
    /// The rows of these days (`YYYY-MM-DD`), for a calendar.
    pub days: Option<Days>,
    /// Rows with a date, for a timeline.
    pub dated: Option<Span>,
    pub undated: Option<Span>,
    /// The paths of all rows, for what is done to every one of them.
    pub paths: Option<Span>,
    /// The row of this file, and its group.
    pub row: Option<String>,
    /// The folders the rows are in, with those above them.
    pub folders: bool,
    /// How many rows have each column filled in, and how often each value is
    /// used.
    pub uses: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Days {
    pub from: String,
    pub to: String,
    /// The most rows of one day.
    pub each: usize,
}

/// A group, and those of its rows that were asked for.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Head {
    pub key: Json,
    pub count: usize,
    pub rows: Vec<ResultRow>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Rowset {
    #[serde(flatten)]
    pub window: Window,
    pub rows: Vec<ResultRow>,
}

/// The rows of one group that are in a span of the whole view.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Part {
    pub group: usize,
    pub from: usize,
    pub key: Json,
    pub rows: Vec<ResultRow>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Day {
    pub day: String,
    pub count: usize,
    pub rows: Vec<ResultRow>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Found {
    pub group: usize,
    /// Its place in the group.
    pub at: usize,
    pub row: ResultRow,
}

/// The dates of a calendar or a timeline.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Dates {
    pub dated: usize,
    pub undated: usize,
    pub first: Option<String>,
    pub last: Option<String>,
    /// Today when a row is in this month, else the nearest day with a row.
    pub nearest: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub windows: Vec<Rowset>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub rows: Vec<Part>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub groups: Vec<Head>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub days: Vec<Day>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub dated: Vec<ResultRow>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub undated: Vec<ResultRow>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub paths: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row: Option<Found>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub uses: Vec<Uses>,
}

/// What a column holds, over all rows of the view.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Uses {
    pub column: String,
    pub filled: usize,
    /// Each value as text, most used first. A row counts once for a value.
    pub values: Vec<(String, usize)>,
}

/// A view, without most of its rows.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    /// Names this answer in [`Views::page`]; none when no rows were asked for.
    pub id: Option<String>,
    pub views: Vec<ViewInfo>,
    pub view: usize,
    pub group_by: Option<String>,
    pub columns: Vec<Column>,
    /// The first groups.
    pub groups: Vec<Head>,
    /// How many groups there are.
    pub group_count: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub windows: Vec<Rowset>,
    pub summaries: Vec<Summary>,
    /// Matching notes before the view's limit and [`MOST_ROWS`].
    pub total: usize,
    /// Rows in the view: those within its limit that have the words searched for.
    /// A note that stands in several groups counts in each.
    pub shown: usize,
    /// The notes and files among those rows, each counted once.
    pub notes: usize,
    /// Another one when the rows are others or stand in another order; what
    /// was selected by its place is then no longer there.
    pub order: String,
    /// Notes may have changed since these rows were read: ask again, and
    /// have every file looked at.
    pub old: bool,
    pub unsupported: Vec<String>,
    pub definition: Definition,
    pub properties: Vec<PropertyInfo>,
    /// What each formula column gives, judged by its first value.
    pub kinds: BTreeMap<String, &'static str>,
    /// Whether every row is a note, not another file.
    pub notes_only: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dates: Option<Dates>,
}

/// Why there is no answer.
#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    Stopped,
    /// The base cannot be read, in words.
    Invalid(String),
}

impl From<Stopped> for Refused {
    fn from(_: Stopped) -> Self {
        Self::Stopped
    }
}

// ---------------------------------------------------------------------------
// What an expression reads

/// How long an answer is good for while the notes stay as they are.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
enum Lasts {
    #[default]
    Always,
    /// `today()`.
    Today,
    /// `now()` or chance.
    AMoment,
}

/// What the parts of a base need of a row, and whether they depend on more
/// than the row.
#[derive(Default)]
struct Reads {
    needs: Needs,
    /// How long the answer is good for.
    lasts: Lasts,
    formulas: BTreeSet<String>,
}

impl Reads {
    fn formula(&mut self, name: &str, formulas: &Formulas) {
        if self.formulas.insert(name.to_owned())
            && let Some(Ok(expr)) = formulas.get(name)
        {
            self.expr(expr, formulas);
        }
    }

    fn field(&mut self, name: &str) {
        match name {
            "tags" | "hasTag" => self.needs.tags = true,
            "links" | "hasLink" | "linksTo" => self.needs.links = true,
            "embeds" => self.needs.embeds = true,
            "properties" | "hasProperty" => self.needs.all = true,
            // A link may call the note by an alias.
            "backlinks" => {
                for key in ["aliases", "alias"] {
                    self.needs.names.insert(key.to_owned());
                }
            }
            "relative" => self.lasts = Lasts::AMoment,
            _ => {}
        }
    }

    fn expr(&mut self, expr: &Expr, formulas: &Formulas) {
        let scope = |expr: &Expr| match expr {
            Expr::Name(name) if name == "note" || name == "formula" => Some(name == "note"),
            _ => None,
        };
        match expr {
            Expr::Literal(_) => {}
            Expr::Name(name) => {
                self.needs.names.insert(name.clone());
            }
            Expr::Member(target, name) => match scope(target) {
                Some(true) => {
                    self.needs.names.insert(name.clone());
                }
                Some(false) => self.formula(name, formulas),
                None => {
                    self.field(name);
                    self.expr(target, formulas);
                }
            },
            Expr::Index(target, index) => {
                self.expr(index, formulas);
                match (scope(target), index.as_ref()) {
                    (Some(true), Expr::Literal(Value::Text(name))) => {
                        self.needs.names.insert(name.clone());
                    }
                    (Some(true), _) => self.needs.all = true,
                    (Some(false), Expr::Literal(Value::Text(name))) => self.formula(name, formulas),
                    (Some(false), _) => {
                        for name in formulas.keys() {
                            self.formula(name, formulas);
                        }
                    }
                    (None, _) => self.expr(target, formulas),
                }
            }
            Expr::Call(callee, args) => {
                if let Expr::Name(function) = callee.as_ref() {
                    self.lasts = self.lasts.max(match function.as_str() {
                        "now" | "random" => Lasts::AMoment,
                        "today" => Lasts::Today,
                        _ => Lasts::Always,
                    });
                } else {
                    self.expr(callee, formulas);
                }
                for arg in args {
                    self.expr(arg, formulas);
                }
            }
            Expr::Unary(_, inner) => self.expr(inner, formulas),
            Expr::Binary(_, left, right) => {
                self.expr(left, formulas);
                self.expr(right, formulas);
            }
            Expr::List(items) => {
                for item in items {
                    self.expr(item, formulas);
                }
            }
        }
    }

    fn test(&mut self, test: &Test, formulas: &Formulas) {
        match test {
            Test::Expr(_, Ok(expr)) => self.expr(expr, formulas),
            Test::Expr(_, Err(_)) => {}
            Test::And(items) | Test::Or(items) | Test::Not(items) => {
                for item in items {
                    self.test(item, formulas);
                }
            }
        }
    }
}

/// A filter whose expressions are parsed.
enum Test {
    Expr(String, Result<Expr, String>),
    And(Vec<Test>),
    Or(Vec<Test>),
    Not(Vec<Test>),
}

impl Test {
    fn of(filter: &Filter) -> Self {
        let all = |items: &[Filter]| items.iter().map(Self::of).collect();
        match filter {
            Filter::Expr(source) => Self::Expr(source.clone(), Parser::parse(source)),
            Filter::And(items) => Self::And(all(items)),
            Filter::Or(items) => Self::Or(all(items)),
            Filter::Not(items) => Self::Not(all(items)),
        }
    }

    fn holds(&self, scope: &Scope, said: &mut Said) -> bool {
        match self {
            Self::And(items) => items.iter().all(|item| item.holds(scope, said)),
            Self::Or(items) => items.iter().any(|item| item.holds(scope, said)),
            Self::Not(items) => !items.iter().any(|item| item.holds(scope, said)),
            Self::Expr(source, expr) => {
                match expr
                    .as_ref()
                    .map_err(String::clone)
                    .and_then(|expr| scope.eval(expr))
                {
                    Ok(value) => value.truthy(),
                    Err(error) => {
                        said.add(|| format!("filter {source}: {error}"));
                        false
                    }
                }
            }
        }
    }
}

/// What could not be done, each once and in the order it was met.
#[derive(Default, Clone)]
struct Said(Vec<String>);

impl Said {
    fn add(&mut self, message: impl FnOnce() -> String) {
        let message = message();
        if !self.0.contains(&message) {
            self.0.push(message);
        }
    }

    fn append(&mut self, other: Self) {
        for message in other.0 {
            self.add(|| message);
        }
    }
}

// ---------------------------------------------------------------------------
// A view, ready to be evaluated

/// The file `this` refers to.
struct This {
    path: String,
    size: u64,
    mtime: Option<i64>,
    ctime: Option<i64>,
    parts: Loaded,
}

impl This {
    fn row(&self) -> RowRef<'_> {
        RowRef {
            path: &self.path,
            size: self.size,
            mtime: self.mtime,
            ctime: self.ctime,
            properties: &self.parts.properties,
            tags: &self.parts.tags,
            links: &self.parts.links,
            embeds: &self.parts.embeds,
        }
    }

    fn of(path: &str, rows: &Rows, offset_ms: i64) -> Self {
        let mut this = Self {
            path: path.to_owned(),
            size: 0,
            mtime: None,
            ctime: None,
            parts: Loaded::default(),
        };
        if let Some(slot) = rows.slot(path) {
            let everything = Needs::everything();
            let row = rows.load(slot, &rows.choose(&everything), offset_ms, &mut this.parts);
            (this.size, this.mtime, this.ctime) = (row.size, row.mtime, row.ctime);
        }
        this
    }
}

struct Cell {
    id: String,
    expr: Expr,
}

impl Cell {
    fn of(id: &str) -> Self {
        Self {
            id: id.to_owned(),
            expr: column_expr(id),
        }
    }

    fn formula(&self) -> bool {
        matches!(&self.expr, Expr::Member(scope, _) if matches!(scope.as_ref(), Expr::Name(name) if name == "formula"))
    }

    /// Whether a value can be refused, so that every row has to be asked.
    fn may_fail(&self) -> bool {
        match &self.expr {
            Expr::Member(scope, field) => match scope.as_ref() {
                Expr::Name(scope) if scope == "note" => false,
                Expr::Name(scope) if scope == "file" => !matches!(
                    field.as_str(),
                    "name"
                        | "basename"
                        | "path"
                        | "folder"
                        | "ext"
                        | "size"
                        | "mtime"
                        | "ctime"
                        | "tags"
                        | "file"
                        | "embeds"
                        | "links"
                        | "backlinks"
                        | "properties"
                ),
                _ => true,
            },
            _ => true,
        }
    }
}

/// A view of a base over some rows at one moment.
struct Plan {
    base: Arc<Base>,
    index: usize,
    rows: Rows,
    moment: Moment,
    formulas: Formulas,
    this: Option<This>,
    columns: Vec<Cell>,
    /// The dates and the picture the layout needs and no column shows.
    hidden: Vec<Cell>,
    cells: Needs,
    lasts: Lasts,
}

/// What the filters left, and what they are sorted and grouped by.
#[derive(Default)]
struct Matching {
    slots: Vec<u32>,
    /// As many for each row as the view has sort keys.
    keys: Vec<Key>,
    groups: Vec<Value>,
    said: Said,
    problems: Said,
}

/// A value to sort by, with its text in small letters made once.
enum Key {
    Empty,
    Text {
        lower: Option<Box<str>>,
        text: Box<str>,
    },
    Other(Value),
}

impl Key {
    fn of(value: Value) -> Self {
        if value.is_empty() {
            return Self::Empty;
        }
        match value {
            Value::Text(text) => {
                let lower = text.to_lowercase();
                Self::Text {
                    lower: (lower != text).then(|| lower.into()),
                    text: text.into(),
                }
            }
            value => Self::Other(value),
        }
    }

    fn value(&self) -> Value {
        match self {
            Self::Empty => Value::Null,
            Self::Text { text, .. } => Value::Text(text.to_string()),
            Self::Other(value) => value.clone(),
        }
    }

    /// [`sort_order`], with the direction: empty ones are last in both.
    fn compare(&self, other: &Self, ascending: bool) -> std::cmp::Ordering {
        let order = match (self, other) {
            (Self::Empty, Self::Empty) => return std::cmp::Ordering::Equal,
            (Self::Empty, _) => return std::cmp::Ordering::Greater,
            (_, Self::Empty) => return std::cmp::Ordering::Less,
            (Self::Text { lower: a, text: x }, Self::Text { lower: b, text: y }) => a
                .as_ref()
                .unwrap_or(x)
                .cmp(b.as_ref().unwrap_or(y))
                .then_with(|| x.cmp(y)),
            (Self::Other(a), Self::Other(b)) => sort_order(a, b),
            _ => sort_order(&self.value(), &other.value()),
        };
        if ascending { order } else { order.reverse() }
    }
}

impl Plan {
    fn new(base: Arc<Base>, view: usize, rows: &Rows, moment: Moment) -> Self {
        let index = view.min(base.views.len().saturating_sub(1));
        let formulas: Formulas = base
            .formulas
            .iter()
            .map(|(name, source)| (name.clone(), Parser::parse(source)))
            .collect();
        let mut plan = Self {
            index,
            rows: rows.clone(),
            moment,
            this: base
                .path
                .as_deref()
                .map(|path| This::of(path, rows, moment.offset_ms)),
            formulas,
            columns: Vec::new(),
            hidden: Vec::new(),
            cells: Needs::default(),
            lasts: Lasts::default(),
            base,
        };
        let view = plan.view().clone();
        let columns: Vec<Cell> = if view.order.is_empty() {
            vec![Cell::of("file.name")]
        } else {
            view.order.iter().map(|id| Cell::of(id)).collect()
        };
        // A row has the whole value it is grouped by: with several links the
        // group's key is only one of them.
        let hidden: Vec<Cell> = [&view.date_field, &view.end_field, &view.cover_image]
            .into_iter()
            .flatten()
            .chain(view.group_by.iter().map(|(id, _)| id))
            .filter(|id| !columns.iter().any(|column| column.id == **id))
            .map(|id| Cell::of(id))
            .collect();
        let mut reads = Reads::default();
        for cell in columns.iter().chain(&hidden) {
            reads.expr(&cell.expr, &plan.formulas);
        }
        plan.cells = std::mem::take(&mut reads.needs);
        for filter in [&plan.base.filters, &view.filters].into_iter().flatten() {
            reads.test(&Test::of(filter), &plan.formulas);
        }
        let others = view.sort.iter().map(|(id, _)| id);
        let others = others.chain(view.group_by.iter().map(|(id, _)| id));
        for id in others.chain(view.summaries.keys()) {
            reads.expr(&column_expr(id), &plan.formulas);
        }
        for source in plan.base.summaries.values() {
            if let Ok(expr) = Parser::parse(source) {
                reads.expr(&expr, &plan.formulas);
            }
        }
        plan.lasts = reads.lasts;
        (plan.columns, plan.hidden) = (columns, hidden);
        plan
    }

    fn order_of(&self, slots: &[u32], starts: &[u32], stop: Stop) -> Result<u64, Stopped> {
        let parts = in_pieces(slots.len(), PIECE, stop, |range| {
            let mut hasher = DefaultHasher::new();
            for slot in &slots[range] {
                self.rows.path(*slot).hash(&mut hasher);
            }
            hasher.finish()
        })?;
        let mut hasher = DefaultHasher::new();
        (parts, starts).hash(&mut hasher);
        Ok(hasher.finish())
    }

    /// The time that is in the answer, if it is another one later.
    fn until(&self) -> Option<i64> {
        match self.lasts {
            Lasts::Always => None,
            Lasts::Today => Some(self.moment.now_ms.div_euclid(DAY_MS)),
            Lasts::AMoment => Some(self.moment.now_ms),
        }
    }

    fn view(&self) -> &View {
        static NONE: std::sync::LazyLock<View> = std::sync::LazyLock::new(View::default);
        self.base.views.get(self.index).unwrap_or(&NONE)
    }

    fn needs(&self, of: impl IntoIterator<Item = Expr>) -> Needs {
        let mut reads = Reads::default();
        for expr in of {
            reads.expr(&expr, &self.formulas);
        }
        reads.needs
    }

    /// Looks at each row of `slots`, with the parts in `needs`.
    fn each(&self, slots: &[u32], needs: &Chosen, mut look: impl FnMut(usize, &Scope)) {
        let files = Shown {
            rows: &self.rows,
            offset_ms: self.moment.offset_ms,
        };
        let this = self.this.as_ref().map(This::row);
        let mut loaded = Loaded::default();
        for (at, slot) in slots.iter().enumerate() {
            let row = self
                .rows
                .load(*slot, needs, self.moment.offset_ms, &mut loaded);
            look(
                at,
                &Scope {
                    row: &row,
                    files: &files,
                    this: this.as_ref(),
                    formulas: &self.formulas,
                    now_ms: self.moment.now_ms,
                    depth: 0,
                    lambda: None,
                    values: None,
                },
            );
        }
    }

    fn filter(&self, sorts: bool, stop: Stop) -> Result<Matching, Stopped> {
        let view = self.view();
        let base_test = self.base.filters.as_ref().map(Test::of);
        let view_test = view.filters.as_ref().map(Test::of);
        // For a count alone nothing is sorted.
        let group = view.group_by.as_ref().filter(|_| sorts);
        let group = group.map(|(id, _)| Cell::of(id));
        let sorts: Vec<Cell> = match by_name(view) {
            None if sorts => view.sort.iter().map(|(id, _)| Cell::of(id)).collect(),
            _ => Vec::new(),
        };
        let mut reads = Reads::default();
        for test in base_test.iter().chain(&view_test) {
            reads.test(test, &self.formulas);
        }
        for cell in sorts.iter().chain(&group) {
            reads.expr(&cell.expr, &self.formulas);
        }
        let needs = self.rows.choose(&reads.needs);
        let order = self.rows.order();
        let parts = in_pieces(order.len(), PIECE, stop, |range| {
            let mut kept = Matching::default();
            let slots = &order[range];
            self.each(slots, &needs, |at, scope| {
                if !base_test
                    .as_ref()
                    .is_none_or(|test| test.holds(scope, &mut kept.said))
                {
                    return;
                }
                if !view_test
                    .as_ref()
                    .is_none_or(|test| test.holds(scope, &mut kept.said))
                {
                    return;
                }
                kept.slots.push(slots[at]);
                for cell in &sorts {
                    let value = value_of(cell, scope, &mut kept.problems);
                    kept.keys.push(Key::of(value));
                }
                if let Some(cell) = &group {
                    let value = value_of(cell, scope, &mut kept.problems);
                    kept.groups
                        .push(if value.is_empty() { Value::Null } else { value });
                }
            });
            kept
        })?;
        let mut all = Matching::default();
        for mut part in parts {
            all.slots.append(&mut part.slots);
            all.keys.append(&mut part.keys);
            all.groups.append(&mut part.groups);
            all.said.append(part.said);
            all.problems.append(part.problems);
        }
        Ok(all)
    }

    /// The rows that the base's own filters choose.
    fn covered(&self, stop: Stop) -> Result<Vec<u32>, Stopped> {
        let Some(test) = self.base.filters.as_ref().map(Test::of) else {
            return Ok(self.rows.order().to_vec());
        };
        let mut reads = Reads::default();
        reads.test(&test, &self.formulas);
        let needs = self.rows.choose(&reads.needs);
        let order = self.rows.order();
        let parts = in_pieces(order.len(), PIECE, stop, |range| {
            let slots = &order[range];
            let mut covered = Vec::new();
            self.each(slots, &needs, |at, scope| {
                if test.holds(scope, &mut Said::default()) {
                    covered.push(slots[at]);
                }
            });
            covered
        })?;
        Ok(parts.concat())
    }

    /// The rows in `slots` by group: the groups' values, where each begins,
    /// and the rows in the order of the groups. `order` says where in
    /// `matching` each of them is.
    fn grouped(
        &self,
        matching: &Matching,
        order: &[u32],
        slots: Vec<u32>,
    ) -> (Vec<Json>, Vec<u32>, Vec<u32>) {
        let view = self.view();
        let Some((_, ascending)) = &view.group_by else {
            return if slots.is_empty() {
                (Vec::new(), vec![0], slots)
            } else {
                (vec![Json::Null], vec![0, slots.len() as u32], slots)
            };
        };
        let mut groups: Vec<(&Value, Vec<u32>)> = Vec::new();
        let mut marks: HashMap<u64, Vec<usize>> = HashMap::new();
        for (at, slot) in order.iter().zip(slots) {
            for key in group_keys(&matching.groups[*at as usize]) {
                let alike = marks.entry(group_mark(key)).or_default();
                match alike.iter().find(|at| equal(groups[**at].0, key)) {
                    // Someone who is named twice in one note has it once.
                    Some(at) if groups[*at].1.last() == Some(&slot) => {}
                    Some(at) => groups[*at].1.push(slot),
                    None => {
                        alike.push(groups.len());
                        groups.push((key, vec![slot]));
                    }
                }
            }
        }
        groups.sort_by(|(a, _), (b, _)| {
            let order = sort_order(a, b);
            if *ascending || a.is_empty() || b.is_empty() {
                order
            } else {
                order.reverse()
            }
        });
        let same = |item: &Value, key: &Value| {
            (item.is_empty() && key.is_empty())
                || equal(item, key)
                || (!key.is_empty() && item.text() == key.text())
        };
        let mut shown: Vec<(Value, Vec<u32>)> = Vec::new();
        if let Some(wanted) = &view.group_order {
            // Only the groups listed are shown, in that order; one that has no
            // notes is shown empty, as in Obsidian.
            for item in wanted.iter().map(Value::from_json) {
                match groups.iter().position(|(key, _)| same(&item, key)) {
                    Some(at) => {
                        let (key, slots) = groups.remove(at);
                        shown.push((key.clone(), slots));
                    }
                    None if !shown.iter().any(|(key, _)| same(&item, key)) => {
                        shown.push((item, Vec::new()));
                    }
                    None => {}
                }
            }
        } else {
            if !view.board_order.is_empty() {
                let wanted: Vec<Value> = view.board_order.iter().map(Value::from_json).collect();
                groups.sort_by_cached_key(|(key, _)| {
                    let place = wanted.iter().position(|item| same(item, key));
                    place.unwrap_or(usize::MAX)
                });
            }
            shown.extend(groups.into_iter().map(|(key, slots)| (key.clone(), slots)));
        }
        let (mut keys, mut starts, mut slots) = (Vec::new(), vec![0], Vec::new());
        for (key, mut group) in shown {
            keys.push(key.to_json());
            slots.append(&mut group);
            starts.push(slots.len() as u32);
        }
        (keys, starts, slots)
    }

    fn notes_only(&self, slots: &[u32]) -> bool {
        slots.iter().all(|slot| {
            let path = self.rows.path(*slot).as_bytes();
            path.len() >= 3 && path[path.len() - 3..].eq_ignore_ascii_case(b".md")
        })
    }

    /// The days of the rows, for a layout that shows them by date.
    fn calendar(&self, slots: &[u32], stop: Stop) -> Result<Option<Calendar>, Stopped> {
        let view = self.view();
        let ends = view.layout == "timeline";
        let Some(field) = &view.date_field else {
            return Ok(None);
        };
        if !ends && view.layout != "calendar" {
            return Ok(None);
        }
        let mut problems = Said::default();
        let mut days = |id: &str| -> Result<Vec<Option<i32>>, Stopped> {
            let values = self.values(&Cell::of(id), slots, &mut problems, stop)?;
            Ok(values
                .iter()
                .map(|value| day_of(&value.to_json()))
                .collect())
        };
        let starts = days(field)?;
        let ends = match &view.end_field {
            Some(field) if ends => days(field)?,
            _ => vec![None; slots.len()],
        };
        let mut calendar = Calendar::default();
        for (place, (start, end)) in (0..).zip(starts.into_iter().zip(ends)) {
            match start.or(end) {
                Some(start) => {
                    let end = end.filter(|end| *end > start).unwrap_or(start);
                    calendar.dated.push((place, start, end));
                }
                None => calendar.undated.push(place),
            }
        }
        Ok(Some(calendar))
    }

    /// The places in `kept.slots`, sorted as the view says; then by file name
    /// and path, so that ties are always the same way round.
    fn sorted(&self, kept: &Matching, stop: Stop) -> Result<Vec<u32>, Stopped> {
        let view = self.view();
        let names = self.rows.by_name();
        let by_name_only = by_name(view);
        if view.sort.is_empty() || by_name_only.is_some() {
            const NONE: u32 = u32::MAX;
            let mut places = vec![NONE; self.rows.slots()];
            for (at, slot) in kept.slots.iter().enumerate() {
                places[*slot as usize] = at as u32;
            }
            let slots: Vec<u32> = names
                .order
                .iter()
                .copied()
                .filter(|slot| places[*slot as usize] != NONE)
                .collect();
            let slots = match by_name_only {
                Some(ascending) => self.names_apart(slots, ascending),
                None => slots,
            };
            return Ok(slots
                .into_iter()
                .map(|slot| places[slot as usize])
                .collect());
        }
        let count = view.sort.len();
        let mut order: Vec<u32> = (0..kept.slots.len() as u32).collect();
        let keys = |at: u32| &kept.keys[at as usize * count..][..count];
        let rank = |at: u32| names.rank[kept.slots[at as usize] as usize];
        sort(&mut order, stop, |a, b| {
            keys(*a)
                .iter()
                .zip(keys(*b))
                .zip(&view.sort)
                .map(|((a, b), (_, ascending))| a.compare(b, *ascending))
                .find(|order| order.is_ne())
                .unwrap_or_else(|| rank(*a).cmp(&rank(*b)))
        })?;
        Ok(order)
    }

    /// Slots in the order of their names, which leaves names that differ in
    /// capitals only by path: a view sorted by name tells those apart.
    fn names_apart(&self, slots: Vec<u32>, ascending: bool) -> Vec<u32> {
        let name = |slot: u32| {
            let path = self.rows.path(slot);
            path.rsplit('/').next().unwrap_or(path)
        };
        let same = |a: u32, b: u32| {
            let (a, b) = (name(a), name(b));
            a.eq_ignore_ascii_case(b)
                || (!(a.is_ascii() && b.is_ascii()) && a.to_lowercase() == b.to_lowercase())
        };
        let mut runs: Vec<std::ops::Range<usize>> = Vec::new();
        let mut from = 0;
        for at in 1..=slots.len() {
            if at == slots.len() || !same(slots[at - 1], slots[at]) {
                runs.push(from..at);
                from = at;
            }
        }
        let mut out = Vec::with_capacity(slots.len());
        let mut add = |run: std::ops::Range<usize>| {
            if run.len() == 1 {
                return out.push(slots[run.start]);
            }
            let mut run = slots[run].to_vec();
            run.sort_by(|a, b| {
                let order = name(*a).cmp(name(*b));
                if ascending { order } else { order.reverse() }
            });
            out.extend(run);
        };
        if ascending {
            runs.into_iter().for_each(&mut add);
        } else {
            runs.into_iter().rev().for_each(&mut add);
        }
        out
    }

    fn row(&self, scope: &Scope, problems: &mut Said) -> ResultRow {
        ResultRow {
            path: scope.row.path.to_owned(),
            cells: self
                .columns
                .iter()
                .map(|cell| value_of(cell, scope, problems).to_json())
                .collect(),
            fields: self
                .hidden
                .iter()
                .map(|cell| (cell.id.clone(), value_of(cell, scope, problems).to_json()))
                .collect(),
        }
    }

    fn rows_of(&self, slots: &[u32]) -> Vec<ResultRow> {
        let mut rows = Vec::with_capacity(slots.len());
        self.each(slots, &self.rows.choose(&self.cells), |_, scope| {
            rows.push(self.row(scope, &mut Said::default()));
        });
        rows
    }

    /// The values of `cell` for all of `slots`, in their order.
    fn values(
        &self,
        cell: &Cell,
        slots: &[u32],
        problems: &mut Said,
        stop: Stop,
    ) -> Result<Vec<Value>, Stopped> {
        let needs = self.needs([cell.expr.clone()]);
        let needs = self.rows.choose(&needs);
        let parts = in_pieces(slots.len(), PIECE, stop, |range| {
            let mut values = Vec::with_capacity(range.len());
            let mut problems = Said::default();
            self.each(&slots[range], &needs, |_, scope| {
                values.push(value_of(cell, scope, &mut problems));
            });
            (values, problems)
        })?;
        let mut all = Vec::with_capacity(slots.len());
        for (mut values, said) in parts {
            all.append(&mut values);
            problems.append(said);
        }
        Ok(all)
    }

    fn summaries(
        &self,
        slots: &[u32],
        said: &mut Said,
        problems: &mut Said,
        stop: Stop,
    ) -> Result<Vec<Summary>, Stopped> {
        let mut summaries = Vec::new();
        for (column, name) in &self.view().summaries {
            let values = self.values(&Cell::of(column), slots, problems, stop)?;
            let value = match (self.base.summaries.get(name), self.rows.order().first()) {
                (Some(source), Some(first)) => {
                    let mut value = Ok(Value::Null);
                    self.each(
                        &[*first],
                        &self.rows.choose(&Needs::everything()),
                        |_, scope| {
                            let scope = Scope {
                                values: Some(&values),
                                ..*scope
                            };
                            value = Parser::parse(source).and_then(|expr| scope.eval(&expr));
                        },
                    );
                    match value {
                        Ok(value) => value,
                        Err(error) => {
                            said.add(|| format!("summary {name}: {error}"));
                            continue;
                        }
                    }
                }
                (Some(_), None) => Value::Null,
                (None, _) => match summary(name, &values) {
                    Some(value) => value,
                    None => {
                        said.add(|| format!("the summary {name}"));
                        continue;
                    }
                },
            };
            summaries.push(Summary {
                column: column.clone(),
                name: name.clone(),
                value: value.to_json(),
            });
        }
        Ok(summaries)
    }

    /// Asks every row for the columns that can refuse one, and says what the
    /// formulas give.
    fn check(
        &self,
        slots: &[u32],
        problems: &mut Said,
        stop: Stop,
    ) -> Result<BTreeMap<String, &'static str>, Stopped> {
        let cells: Vec<&Cell> = self
            .columns
            .iter()
            .chain(&self.hidden)
            .filter(|cell| cell.may_fail())
            .collect();
        let mut kinds = BTreeMap::new();
        if cells.is_empty() {
            return Ok(kinds);
        }
        let needs = self.needs(cells.iter().map(|cell| cell.expr.clone()));
        let needs = self.rows.choose(&needs);
        let parts = in_pieces(slots.len(), PIECE, stop, |range| {
            let mut problems = Said::default();
            let mut kinds: Vec<Option<&'static str>> = vec![None; cells.len()];
            self.each(&slots[range], &needs, |_, scope| {
                for (cell, kind) in cells.iter().zip(&mut kinds) {
                    let value = value_of(cell, scope, &mut problems);
                    if kind.is_none() {
                        *kind = shown_kind(&value.to_json());
                    }
                }
            });
            (problems, kinds)
        })?;
        for (said, found) in parts {
            problems.append(said);
            for (cell, kind) in cells.iter().zip(found) {
                if let Some(kind) = kind.filter(|_| cell.formula()) {
                    kinds.entry(cell.id.clone()).or_insert(kind);
                }
            }
        }
        Ok(kinds)
    }

    fn definition(&self) -> Definition {
        let json = |filter: &Option<Filter>| filter.as_ref().map_or(Json::Null, Filter::to_json);
        let view = self.view();
        Definition {
            base_filters: json(&self.base.filters),
            filters: json(&view.filters),
            sort: view.sort.clone(),
            limit: view.limit,
            group_by: view.group_by.as_ref().map(|(property, _)| property.clone()),
            group_ascending: view
                .group_by
                .as_ref()
                .is_none_or(|(_, ascending)| *ascending),
            group_order: view.group_order.clone(),
            date_field: view.date_field.clone(),
            end_field: view.end_field.clone(),
            cover_image: view.cover_image.clone(),
            image_fit: view.image_fit.clone(),
            column_size: view.column_size.clone(),
            formulas: self.base.formulas.clone(),
            custom_summaries: self.base.summaries.keys().cloned().collect(),
        }
    }

    fn views(&self) -> Vec<ViewInfo> {
        self.base
            .views
            .iter()
            .map(|view| ViewInfo {
                name: view.name.clone(),
                kind: view.kind.clone(),
                layout: view.layout.clone(),
            })
            .collect()
    }

    fn named_columns(&self) -> Vec<Column> {
        self.columns
            .iter()
            .map(|cell| Column {
                id: cell.id.clone(),
                name: column_name(&cell.id, &self.base.display),
            })
            .collect()
    }

    /// Whether the text a person sees of the row has `wanted` in it, which is
    /// in small letters.
    fn says(&self, scope: &Scope, wanted: &str) -> bool {
        let has = |text: &str| text.to_lowercase().contains(wanted);
        has(scope.row.path)
            || self.columns.iter().any(|cell| {
                scope
                    .eval(&cell.expr)
                    .is_ok_and(|value| has(&seen(&value.to_json(), scope)))
            })
    }
}

/// `Some(ascending)` for a view sorted by the file name alone.
fn by_name(view: &View) -> Option<bool> {
    match &view.sort[..] {
        [(id, ascending)] if id == "file.name" => Some(*ascending),
        _ => None,
    }
}

fn value_of(cell: &Cell, scope: &Scope, problems: &mut Said) -> Value {
    scope.eval(&cell.expr).unwrap_or_else(|error| {
        problems.add(|| format!("{}: {error}", cell.id));
        Value::Null
    })
}

fn text_of_link(text: &str) -> Option<&str> {
    let inner = text.trim().strip_prefix("[[")?.strip_suffix("]]")?;
    (!inner.is_empty() && !inner.contains(['[', ']'])).then_some(inner)
}

/// A capture's file is named by its time: `202612240905.md`, with ` 2` or
/// ` (2)` after it when there are more.
fn is_capture(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    let Some(stem) = name
        .len()
        .checked_sub(3)
        .filter(|end| name.is_char_boundary(*end) && name[*end..].eq_ignore_ascii_case(".md"))
        .map(|end| &name[..end])
    else {
        return false;
    };
    let mut words = stem.split(' ');
    if !words
        .next()
        .is_some_and(|word| word.len() == 12 && digits(word))
    {
        return false;
    }
    let mut next = words.next();
    if next.is_some_and(digits) {
        next = words.next();
    }
    let copy = |word: &str| {
        word.strip_prefix('(')
            .and_then(|word| word.strip_suffix(')'))
            .is_some_and(digits)
    };
    next.is_none_or(copy) && words.next().is_none()
}

/// A cell in the words a person reads: a link by what it shows.
fn seen(value: &Json, scope: &Scope) -> String {
    match value {
        Json::Null => String::new(),
        Json::Array(items) => {
            let items: Vec<String> = items.iter().map(|item| seen(item, scope)).collect();
            items.join(", ")
        }
        Json::String(text) => {
            let Some(inner) = text_of_link(text) else {
                return text.clone();
            };
            if let Some((_, shown)) = inner.split_once('|') {
                return shown.trim().to_owned();
            }
            let target = inner.split('#').next().unwrap_or(inner);
            let plain = target.trim_end_matches(".md");
            let file = format!("{plain}.md");
            if is_capture(&file) {
                let mut title = None;
                scope.files.named(&file, &mut |row| {
                    title = row.properties.get("title").and_then(|title| match title {
                        Json::String(text) => Some(text.trim().to_owned()),
                        Json::Number(number) => Some(number.to_string()),
                        _ => None,
                    });
                });
                if let Some(title) = title.filter(|title| !title.is_empty()) {
                    return title;
                }
            }
            plain
                .rsplit('/')
                .find(|part| !part.is_empty())
                .unwrap_or(plain)
                .to_owned()
        }
        other => other.to_string(),
    }
}

/// What kind of value a formula gave; None for nothing.
fn shown_kind(value: &Json) -> Option<&'static str> {
    Some(match value {
        Json::Null | Json::Object(_) => return None,
        Json::Bool(_) => "checkbox",
        Json::Number(_) => "number",
        Json::Array(_) => "list",
        Json::String(text) if text.is_empty() => return None,
        Json::String(text) => {
            let shape: String = text
                .chars()
                .take(20)
                .map(|c| if c.is_ascii_digit() { '0' } else { c })
                .collect();
            match shape.as_str() {
                "0000-00-00" => "date",
                "0000-00-00T00:00" | "0000-00-00T00:00:00" => "datetime",
                _ if text_of_link(text).is_some() => "link",
                _ => "text",
            }
        }
    })
}

/// The day a cell shows, counted from 1970.
fn day_of(value: &Json) -> Option<i32> {
    let text = value.as_str()?;
    let day = text.get(..10)?;
    if !matches!(text.as_bytes().get(10), None | Some(b'T')) {
        return None;
    }
    match parse_date(day)? {
        Value::Date { ms, .. } => i32::try_from(ms.div_euclid(DAY_MS)).ok(),
        _ => None,
    }
}

fn day_text(day: i32) -> String {
    format_date(i64::from(day) * DAY_MS, false)
}

/// Values that are [`equal`] have the same mark; others may too. So only
/// groups of one mark have to be compared.
pub(super) fn group_mark(value: &Value) -> u64 {
    use std::hash::{DefaultHasher, Hash, Hasher};
    /// The name at the end of a link or a path; a day by its date.
    fn name(text: &str, hasher: &mut DefaultHasher) {
        let last = text.trim().rsplit('/').next().unwrap_or_default();
        let last = last.to_uppercase();
        let last = last.trim_end_matches(".MD");
        match parse_date(last) {
            Some(Value::Date { ms, .. }) => ms.hash(hasher),
            _ => last.hash(hasher),
        }
    }
    fn mark(value: &Value, hasher: &mut DefaultHasher) {
        match value {
            Value::Null => 0u8.hash(hasher),
            Value::Bool(value) => value.hash(hasher),
            // Zero has two signs and is one number.
            Value::Number(number) => (number + 0.0).to_bits().hash(hasher),
            Value::Date { ms, .. } => ms.hash(hasher),
            Value::Text(text) => name(link_target(text), hasher),
            Value::File(path) => name(path, hasher),
            Value::List(items) => {
                for item in items {
                    mark(item, hasher);
                }
            }
            Value::Object(object) => object.len().hash(hasher),
            Value::Pattern { source, .. } => source.hash(hasher),
        }
    }
    let mut hasher = DefaultHasher::new();
    mark(value, &mut hasher);
    hasher.finish()
}

// ---------------------------------------------------------------------------
// The properties of the notes

/// Different values of one property that are told apart. Past it there are
/// "at least" this many, and the most used are those among the first.
const MAX_DISTINCT: usize = 50_000;

/// Rows read into one tally before it is added to the others.
const BATCH: usize = 64 * PIECE;

#[derive(Default)]
struct Seen<'r> {
    kinds: BTreeMap<&'static str, usize>,
    values: HashMap<&'r str, usize>,
}

/// What kind of value a property holds, judged by one note.
fn packed_kind(tags: bool, shape: &Shape) -> Option<&'static str> {
    if tags {
        return Some("tags");
    }
    Some(match shape {
        Shape::Nothing | Shape::Object => return None,
        Shape::Bool => "checkbox",
        Shape::Number => "number",
        Shape::List => "list",
        Shape::Text("") => return None,
        Shape::Text(text) => match parse_date(text) {
            Some(Value::Date { time: true, .. }) => "datetime",
            Some(_) => "date",
            None if is_wikilink(text) => "link",
            None => "text",
        },
    })
}

/// The properties of the rows in `slots`, most used first.
fn inventory(
    rows: &Rows,
    slots: &[u32],
    display: &BTreeMap<String, String>,
    stop: Stop,
) -> Result<Vec<PropertyInfo>, Stopped> {
    let mut all: HashMap<&str, Seen> = HashMap::new();
    for batch in slots.chunks(BATCH) {
        let parts = in_pieces(batch.len(), PIECE, stop, |range| {
            let mut found: HashMap<&str, Seen> = HashMap::new();
            for slot in &batch[range] {
                let names = rows.names_at(*slot);
                rows.each_property(*slot, |name, value| {
                    let Some(name) = names.get(name).filter(|name| ***name != *"frostflake") else {
                        return;
                    };
                    let seen = found.entry(name).or_default();
                    let tags =
                        name.eq_ignore_ascii_case("tags") || name.eq_ignore_ascii_case("tag");
                    if let Some(kind) = packed_kind(tags, &value.shape()) {
                        *seen.kinds.entry(kind).or_default() += 1;
                    }
                    value.texts(&mut |text| {
                        if !text.is_empty() && text.chars().count() <= MAX_CHOICE_CHARS {
                            *seen.values.entry(text).or_default() += 1;
                        }
                    });
                });
            }
            found
        })?;
        for (name, part) in parts.into_iter().flatten() {
            let seen = all.entry(name).or_default();
            for (kind, count) in part.kinds {
                *seen.kinds.entry(kind).or_default() += count;
            }
            for (text, count) in part.values {
                if let Some(known) = seen.values.get_mut(text) {
                    *known += count;
                } else if seen.values.len() < MAX_DISTINCT {
                    seen.values.insert(text, count);
                }
            }
        }
    }
    let mut found: Vec<PropertyInfo> = all
        .into_iter()
        .map(|(name, seen)| {
            let kind = seen
                .kinds
                .iter()
                .max_by_key(|(_, count)| **count)
                .map_or("text", |(kind, _)| *kind);
            let mut values: Vec<(&str, usize)> =
                if matches!(kind, "text" | "list" | "tags" | "link") {
                    seen.values.into_iter().collect()
                } else {
                    Vec::new()
                };
            values.sort_unstable_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
            let id = format!("note.{name}");
            PropertyInfo {
                name: column_name(&id, display),
                id,
                kind,
                count: seen.kinds.values().sum(),
                distinct: values.len(),
                values: values
                    .into_iter()
                    .take(MAX_CHOICES)
                    .map(|(text, _)| text.to_owned())
                    .collect(),
            }
        })
        .collect();
    found.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.id.cmp(&b.id)));
    Ok(found)
}

impl Base {
    /// An automatic base for a vault: one table of every note, and one per
    /// value of `type`, each with the properties its notes use most.
    pub fn automatic(rows: &Rows) -> Self {
        // It cannot be stopped, so there is one.
        Self::automatic_until(rows, &|| false).unwrap_or_default()
    }

    fn automatic_until(rows: &Rows, stop: Stop) -> Result<Self, Stopped> {
        type Counts<'r> = HashMap<&'r str, usize>;
        let columns = |counts: &Counts| {
            let mut keys: Vec<(&str, usize)> = counts
                .iter()
                .map(|(key, count)| (*key, *count))
                .filter(|(key, _)| *key != "type" && *key != "frostflake")
                .collect();
            keys.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
            let mut order = vec!["file.name".to_owned()];
            order.extend(
                keys.into_iter()
                    .take(8)
                    .map(|(key, _)| format!("note.{key}")),
            );
            order
        };
        // By type; the notes without one are under the empty name.
        let mut types: BTreeMap<&str, Counts> = BTreeMap::new();
        for batch in rows.order().chunks(BATCH) {
            let parts = in_pieces(batch.len(), PIECE, stop, |range| {
                let mut found: BTreeMap<&str, Counts> = BTreeMap::new();
                for slot in &batch[range] {
                    let names = rows.names_at(*slot);
                    let mut kind = "";
                    rows.each_property(*slot, |name, value| {
                        if names.get(name).is_some_and(|name| **name == *"type")
                            && let Shape::Text(text) = value.shape()
                            && !text.trim().is_empty()
                        {
                            kind = text;
                        }
                    });
                    let counts = found.entry(kind).or_default();
                    rows.each_property(*slot, |name, _| {
                        if let Some(name) = names.get(name) {
                            *counts.entry(name).or_default() += 1;
                        }
                    });
                }
                found
            })?;
            for (kind, part) in parts.into_iter().flatten() {
                let counts = types.entry(kind).or_default();
                for (name, count) in part {
                    *counts.entry(name).or_default() += count;
                }
            }
        }
        let mut all = Counts::new();
        for (name, count) in types.values().flatten() {
            *all.entry(name).or_default() += count;
        }
        types.remove("");
        let view = |name: &str, order: Vec<String>| View {
            kind: "table".into(),
            layout: "table".into(),
            name: name.to_owned(),
            order,
            sort: vec![("file.name".into(), true)],
            ..View::default()
        };
        let mut every = view("All notes", columns(&all));
        if !types.is_empty() {
            every.order.insert(1, "note.type".into());
        }
        let mut views = vec![every];
        views.extend(types.iter().map(|(kind, counts)| View {
            filters: Some(Filter::Expr(format!("type == {}", Json::from(*kind)))),
            ..view(kind, columns(counts))
        }));
        Ok(Self {
            // The automatic base is of notes; a `.base` file sees every file.
            filters: Some(Filter::Expr("file.ext.lower() == \"md\"".into())),
            views,
            ..Self::default()
        })
    }

    /// Evaluates view `view` over `rows`, and gives every row. For who writes
    /// all of them out, or has few; a window asks [`Views`].
    pub fn query_rows(&self, view: usize, rows: &Rows, now_ms: i64, offset_ms: i64) -> QueryResult {
        let views = Views::default();
        let moment = Moment { now_ms, offset_ms };
        let base = Arc::new(self.clone());
        let plan = Plan::new(base, view, rows, moment);
        let nothing_stops: Stop = &|| false;
        let question = Question::default();
        // It cannot be stopped, so there is a shot.
        let shot = match views.evaluate(plan, question, nothing_stops) {
            Ok(shot) => shot,
            Err(Stopped) => unreachable!("nothing stopped it"),
        };
        let properties = views
            .properties(&shot.plan, nothing_stops)
            .unwrap_or_default();
        let plan = &shot.plan;
        let all = in_pieces(shot.slots.len(), PIECE, nothing_stops, |range| {
            plan.rows_of(&shot.slots[range])
        })
        .unwrap_or_default();
        let mut all = all.into_iter().flatten();
        QueryResult {
            views: plan.views(),
            view: plan.index,
            group_by: plan.view().group_by.as_ref().map(|(id, _)| id.clone()),
            columns: plan.named_columns(),
            groups: shot
                .keys
                .iter()
                .enumerate()
                .map(|(at, key)| Group {
                    key: key.clone(),
                    rows: all.by_ref().take(shot.group(at).len()).collect(),
                })
                .collect(),
            summaries: shot.summaries.clone(),
            total: shot.total,
            unsupported: shot.unsupported.clone(),
            definition: plan.definition(),
            properties: Arc::unwrap_or_clone(properties),
        }
    }
}

// ---------------------------------------------------------------------------
// The answer that is kept

/// Which rows a view shows, in which order and groups: what [`Views`] keeps.
struct Shot {
    id: String,
    question: Question,
    plan: Arc<Plan>,
    keys: Vec<Json>,
    /// Where each group begins in `slots`, and where the last one ends.
    starts: Vec<u32>,
    slots: Vec<u32>,
    /// See [`Answer::order`].
    order: u64,
    total: usize,
    summaries: Vec<Summary>,
    unsupported: Vec<String>,
    kinds: BTreeMap<String, &'static str>,
    notes_only: bool,
    calendar: Option<Calendar>,
}

/// The rows, each one time: a note stands in the group of every object that a
/// list of links in it names.
fn once(slots: &[u32]) -> Vec<u32> {
    let mut seen = std::collections::HashSet::with_capacity(slots.len());
    slots
        .iter()
        .copied()
        .filter(|slot| seen.insert(*slot))
        .collect()
}

/// The days of the rows of a calendar or a timeline.
#[derive(Default)]
struct Calendar {
    /// The place in the view of each row that has a date, with its first and last day.
    dated: Vec<(u32, i32, i32)>,
    undated: Vec<u32>,
}

/// What an answer was given to; the same again needs no new one.
#[derive(Debug, Clone, Default, PartialEq)]
struct Question {
    source: Option<String>,
    this: Option<String>,
    view: usize,
    search: String,
    offset_ms: i64,
    /// See [`Plan::until`].
    until: Option<i64>,
    version: u64,
}

/// The caller's clock.
#[derive(Debug, Clone, Copy, Default)]
pub struct Moment {
    /// Local wall-clock time, for `now()` and `today()`.
    pub now_ms: i64,
    /// What is added to the rows' times to make them local.
    pub offset_ms: i64,
}

/// The base that is asked: its text, or none for the automatic one, and the
/// path `this` is in it.
#[derive(Debug, Clone, Copy, Default)]
pub struct Asked<'a> {
    pub source: Option<&'a str>,
    pub this: Option<&'a str>,
}

impl Shot {
    fn group(&self, at: usize) -> Range<usize> {
        match (self.starts.get(at), self.starts.get(at + 1)) {
            (Some(from), Some(to)) => *from as usize..*to as usize,
            _ => 0..0,
        }
    }

    fn slots_at(&self, places: impl IntoIterator<Item = u32>) -> Vec<u32> {
        places
            .into_iter()
            .map(|place| self.slots[place as usize])
            .collect()
    }

    /// The rows of `windows`, as many as one answer carries.
    fn windows(&self, windows: &[Window]) -> Vec<Rowset> {
        let mut left = MOST;
        windows
            .iter()
            .map(|window| {
                let group = self.group(window.group);
                let from = window.from.min(group.len());
                let count = window.count.min(group.len() - from).min(left);
                left -= count;
                let rows = &self.slots[group.start + from..][..count];
                Rowset {
                    window: Window {
                        group: window.group,
                        from,
                        count,
                    },
                    rows: self.plan.rows_of(rows),
                }
            })
            .collect()
    }

    fn parts(&self, span: Span) -> Vec<Part> {
        let from = span.from.min(self.slots.len());
        let to = from + span.count.min(MOST).min(self.slots.len() - from);
        let first = self.starts.partition_point(|start| *start as usize <= from);
        (first.saturating_sub(1)..self.keys.len())
            .take_while(|at| self.group(*at).start < to)
            .filter_map(|group| {
                let whole = self.group(group);
                let rows = whole.start.max(from)..whole.end.min(to);
                (!rows.is_empty()).then(|| Part {
                    group,
                    from: rows.start - whole.start,
                    key: self.keys[group].clone(),
                    rows: self.plan.rows_of(&self.slots[rows]),
                })
            })
            .collect()
    }

    fn heads(&self, span: Span) -> Vec<Head> {
        let from = span.from.min(self.keys.len());
        let to = from + span.count.min(MOST).min(self.keys.len() - from);
        (from..to)
            .map(|at| Head {
                key: self.keys[at].clone(),
                count: self.group(at).len(),
                rows: Vec::new(),
            })
            .collect()
    }

    fn dates(&self, today: i32) -> Option<Dates> {
        let calendar = self.calendar.as_ref()?;
        let first = calendar.dated.iter().map(|(_, day, _)| *day).min();
        let last = calendar.dated.iter().map(|(_, _, day)| *day).max();
        let month = |day: i32| {
            super::civil_from_days(i64::from(day)).0 * 12 + super::civil_from_days(i64::from(day)).1
        };
        let nearest = if calendar
            .dated
            .iter()
            .any(|(_, day, _)| month(*day) == month(today))
        {
            Some(today)
        } else {
            let days = calendar.dated.iter().map(|(_, day, _)| *day);
            days.min_by_key(|day| (i64::from(*day) - i64::from(today)).abs())
        };
        Some(Dates {
            dated: calendar.dated.len(),
            undated: calendar.undated.len(),
            first: first.map(day_text),
            last: last.map(day_text),
            nearest: nearest.map(day_text),
        })
    }

    fn page(&self, ask: &PageAsk) -> Page {
        fn part<T: Copy>(list: &[T], span: Span, most: usize) -> &[T] {
            let from = span.from.min(list.len());
            &list[from..from + span.count.min(most).min(list.len() - from)]
        }
        let mut page = Page {
            windows: self.windows(&ask.windows),
            groups: ask.groups.map_or(Vec::new(), |span| self.heads(span)),
            ..Page::default()
        };
        if let Some(span) = ask.rows {
            page.rows = self.parts(span);
        }
        let none = Calendar::default();
        let calendar = self.calendar.as_ref().unwrap_or(&none);
        if let Some(days) = &ask.days {
            page.days = self.days(calendar, days);
        }
        if let Some(span) = ask.dated {
            let places = part(&calendar.dated, span, MOST);
            page.dated = self
                .plan
                .rows_of(&self.slots_at(places.iter().map(|(place, _, _)| *place)));
        }
        if let Some(span) = ask.undated {
            let places = part(&calendar.undated, span, MOST);
            page.undated = self.plan.rows_of(&self.slots_at(places.iter().copied()));
        }
        let rows = &self.plan.rows;
        if let Some(span) = ask.paths {
            page.paths = part(&self.slots, span, MOST_PATHS)
                .iter()
                .map(|slot| rows.path(*slot).to_owned())
                .collect();
        }
        if let Some(path) = &ask.row
            && let Some(slot) = rows.slot(path)
            && let Some(place) = self.slots.iter().position(|other| *other == slot)
            && let Some(row) = self.plan.rows_of(&[slot]).pop()
        {
            // Of empty groups that begin at the same place, the last is not empty.
            let group = self
                .starts
                .partition_point(|start| *start as usize <= place)
                - 1;
            page.row = Some(Found {
                group,
                at: place - self.starts[group] as usize,
                row,
            });
        }
        if ask.folders {
            let mut folders: BTreeSet<&str> = BTreeSet::new();
            for slot in &self.slots {
                let mut path = rows.path(*slot);
                while let Some((folder, _)) = path.rsplit_once('/') {
                    if !folders.insert(folder) {
                        break;
                    }
                    path = folder;
                }
            }
            page.folders = folders.into_iter().map(str::to_owned).collect();
        }
        if ask.uses {
            page.uses = self.uses();
        }
        page
    }

    fn uses(&self) -> Vec<Uses> {
        type Counts = Vec<(usize, HashMap<String, usize>)>;
        let columns = &self.plan.columns;
        // The property a cell shows, as text; null and "" are no value.
        fn text(value: &Json) -> String {
            match value {
                Json::String(text) => text.clone(),
                other => other.to_string(),
            }
        }
        let count = |range: Range<usize>| -> Counts {
            let mut found: Counts = vec![Default::default(); columns.len()];
            for row in self.plan.rows_of(&self.slots[range]) {
                for ((filled, values), cell) in found.iter_mut().zip(&row.cells) {
                    let texts: BTreeSet<String> = match cell {
                        Json::Null => continue,
                        Json::String(text) if text.is_empty() => continue,
                        Json::Array(items) if items.is_empty() => continue,
                        Json::Array(items) => items.iter().map(text).collect(),
                        value => BTreeSet::from([text(value)]),
                    };
                    *filled += 1;
                    for text in texts {
                        if let Some(count) = values.get_mut(&text) {
                            *count += 1;
                        } else if values.len() < MAX_DISTINCT {
                            values.insert(text, 1);
                        }
                    }
                }
            }
            found
        };
        let mut all: Counts = vec![Default::default(); columns.len()];
        // It is not stopped, so there is an answer.
        for part in in_pieces(self.slots.len(), PIECE, &|| false, count).unwrap_or_default() {
            for ((filled, values), (more, others)) in all.iter_mut().zip(part) {
                *filled += more;
                for (text, count) in others {
                    if let Some(known) = values.get_mut(&text) {
                        *known += count;
                    } else if values.len() < MAX_DISTINCT {
                        values.insert(text, count);
                    }
                }
            }
        }
        columns
            .iter()
            .zip(all)
            .map(|(column, (filled, values))| {
                let mut values: Vec<_> = values.into_iter().collect();
                values.sort_unstable_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
                values.truncate(MOST);
                Uses {
                    column: column.id.clone(),
                    filled,
                    values,
                }
            })
            .collect()
    }

    fn days(&self, calendar: &Calendar, ask: &Days) -> Vec<Day> {
        let day = |text: &str| day_of(&Json::from(text));
        let (Some(from), Some(to)) = (day(&ask.from), day(&ask.to)) else {
            return Vec::new();
        };
        let mut found: BTreeMap<i32, (usize, Vec<u32>)> = BTreeMap::new();
        for (place, day, _) in &calendar.dated {
            if (from..=to).contains(day) {
                let (count, places) = found.entry(*day).or_default();
                *count += 1;
                if places.len() < ask.each {
                    places.push(*place);
                }
            }
        }
        let mut left = MOST;
        found
            .into_iter()
            .map(|(day, (count, mut places))| {
                places.truncate(left);
                left -= places.len();
                Day {
                    day: day_text(day),
                    count,
                    rows: self.plan.rows_of(&self.slots_at(places)),
                }
            })
            .collect()
    }
}

/// Answers kept at one time: each open view has one, and one before it.
const KEPT: usize = 12;
/// Groups given when nobody says how many.
const GROUPS: usize = 200;

type Properties = Arc<Vec<PropertyInfo>>;

/// The views of the bases of one vault that are open, and the rows they
/// showed. One for each [`Rows`] that is kept up to date.
#[derive(Default)]
pub struct Views {
    /// One question is worked on at a time: it takes the whole machine, and
    /// the next is often the same one.
    turn: Mutex<()>,
    kept: Mutex<Kept>,
}

#[derive(Default)]
struct Kept {
    count: u64,
    shots: VecDeque<Arc<Shot>>,
    /// The properties of the notes a base covers, by what chooses the notes.
    properties: VecDeque<(String, u64, Properties)>,
    automatic: Option<(u64, Arc<Base>)>,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Views {
    fn wait_turn(&self, stop: Stop) -> Result<MutexGuard<'_, ()>, Stopped> {
        loop {
            match self.turn.try_lock() {
                Ok(turn) => return Ok(turn),
                Err(TryLockError::Poisoned(turn)) => return Ok(turn.into_inner()),
                Err(TryLockError::WouldBlock) if stop() => return Err(Stopped),
                Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(3)),
            }
        }
    }

    /// Asks a view of the base for what a window shows of it. `stop` is
    /// looked at every few milliseconds.
    pub fn ask(
        &self,
        base: Asked,
        rows: &Rows,
        ask: &Ask,
        moment: Moment,
        stop: Stop,
    ) -> Result<Answer, Refused> {
        let parsed = base
            .source
            .map(Base::parse)
            .transpose()
            .map_err(Refused::Invalid)?;
        let _turn = self.wait_turn(stop)?;
        let parsed = match parsed {
            Some(parsed) => Arc::new(match base.this {
                Some(path) => parsed.with_path(path),
                None => parsed,
            }),
            None => self.automatic(rows, stop)?,
        };
        let plan = Plan::new(parsed, ask.view, rows, moment);
        if let Some(only) = ask.only {
            let total = match only {
                Only::Views => 0,
                Only::Count => plan.filter(false, stop)?.slots.len(),
            };
            let properties = self.asked_properties(ask, &plan, stop)?;
            let mut answer = Answer::of(&plan, properties);
            (answer.total, answer.shown, answer.notes) = (total, total, total);
            return Ok(answer);
        }
        let question = Question {
            source: base.source.map(str::to_owned),
            this: base.this.map(str::to_owned),
            view: plan.index,
            search: String::new(),
            offset_ms: moment.offset_ms,
            until: plan.until(),
            version: rows.version(),
        };
        let today = i32::try_from(moment.now_ms.div_euclid(DAY_MS)).unwrap_or_default();
        let wanted = ask.search.trim().to_lowercase();
        let mut shot = match self.known(&question) {
            Some(shot) => shot,
            None => self.keep(self.evaluate(plan, question.clone(), stop)?),
        };
        if !wanted.is_empty() {
            let question = Question {
                search: wanted,
                ..question
            };
            shot = match self.known(&question) {
                Some(shot) => shot,
                None => self.keep(search(&shot, question, stop)?),
            };
        }
        let properties = self.asked_properties(ask, &shot.plan, stop)?;
        let mut answer = Answer::of(&shot.plan, properties);
        let count = if ask.groups == 0 { GROUPS } else { ask.groups };
        answer.groups = shot.heads(Span { from: 0, count });
        let mut left = ask.rows.min(MOST);
        let windows: Vec<Window> = answer
            .groups
            .iter()
            .enumerate()
            .map(|(group, head)| {
                let count = head.count.min(left.max(ask.each));
                left -= count.min(left);
                Window {
                    group,
                    from: 0,
                    count,
                }
            })
            .collect();
        for (head, rows) in answer.groups.iter_mut().zip(shot.windows(&windows)) {
            head.rows = rows.rows;
        }
        answer.windows = shot.windows(&ask.windows);
        answer.group_count = shot.keys.len();
        answer.total = shot.total;
        answer.shown = shot.slots.len();
        answer.notes = once(&shot.slots).len();
        answer.order = format!("{:x}", shot.order);
        answer.summaries.clone_from(&shot.summaries);
        answer.unsupported.clone_from(&shot.unsupported);
        answer.kinds.clone_from(&shot.kinds);
        answer.notes_only = shot.notes_only;
        answer.dates = shot.dates(today);
        answer.id = Some(shot.id.clone());
        Ok(answer)
    }

    /// More of the answer named `id`; None when it is not kept any more, and
    /// the view has to be asked for again.
    pub fn page(&self, id: &str, ask: &PageAsk) -> Option<Page> {
        let shot = {
            let mut kept = locked(&self.kept);
            let at = kept.shots.iter().position(|shot| shot.id == id)?;
            let shot = kept.shots.remove(at)?;
            kept.shots.push_back(Arc::clone(&shot));
            shot
        };
        Some(shot.page(ask))
    }

    fn known(&self, question: &Question) -> Option<Arc<Shot>> {
        let mut kept = locked(&self.kept);
        let at = kept
            .shots
            .iter()
            .position(|shot| shot.question == *question)?;
        let shot = kept.shots.remove(at)?;
        kept.shots.push_back(Arc::clone(&shot));
        Some(shot)
    }

    fn keep(&self, mut shot: Shot) -> Arc<Shot> {
        let mut kept = locked(&self.kept);
        kept.count += 1;
        shot.id = kept.count.to_string();
        let shot = Arc::new(shot);
        kept.shots.push_back(Arc::clone(&shot));
        if kept.shots.len() > KEPT {
            kept.shots.pop_front();
        }
        shot
    }

    fn automatic(&self, rows: &Rows, stop: Stop) -> Result<Arc<Base>, Stopped> {
        if let Some((version, base)) = &locked(&self.kept).automatic
            && *version == rows.version()
        {
            return Ok(Arc::clone(base));
        }
        let base = Arc::new(Base::automatic_until(rows, stop)?);
        locked(&self.kept).automatic = Some((rows.version(), Arc::clone(&base)));
        Ok(base)
    }

    fn asked_properties(
        &self,
        ask: &Ask,
        plan: &Plan,
        stop: Stop,
    ) -> Result<Vec<PropertyInfo>, Stopped> {
        if !ask.properties {
            return Ok(Vec::new());
        }
        Ok(Arc::unwrap_or_clone(self.properties(plan, stop)?))
    }

    fn properties(&self, plan: &Plan, stop: Stop) -> Result<Properties, Stopped> {
        let base = &plan.base;
        let version = plan.rows.version();
        // The names a filter is written with are in the formulas; the clock
        // makes another choice of notes later.
        let key = format!(
            "{:?}",
            (
                &base.filters,
                &base.formulas,
                &base.display,
                &base.path,
                plan.until(),
                plan.moment.offset_ms,
            )
        );
        let known = |kept: &Kept| {
            let mut all = kept.properties.iter();
            all.find(|(other, at, _)| *other == key && *at == version)
                .map(|(_, _, found)| Arc::clone(found))
        };
        if let Some(found) = known(&locked(&self.kept)) {
            return Ok(found);
        }
        let covered = plan.covered(stop)?;
        let found = Arc::new(inventory(&plan.rows, &covered, &base.display, stop)?);
        let mut kept = locked(&self.kept);
        kept.properties
            .push_back((key, version, Arc::clone(&found)));
        if kept.properties.len() > KEPT {
            kept.properties.pop_front();
        }
        Ok(found)
    }

    fn evaluate(&self, plan: Plan, question: Question, stop: Stop) -> Result<Shot, Stopped> {
        let view = plan.view().clone();
        let mut matching = plan.filter(true, stop)?;
        let order = plan.sorted(&matching, stop)?;
        let total = order.len();
        let order = &order[..total.min(view.limit.unwrap_or(MOST_ROWS)).min(MOST_ROWS)];
        let slots: Vec<u32> = order
            .iter()
            .map(|at| matching.slots[*at as usize])
            .collect();
        let mut problems = std::mem::take(&mut matching.problems);
        let kinds = plan.check(&slots, &mut problems, stop)?;
        let (keys, starts, slots) = plan.grouped(&matching, order, slots);
        let mut said = Said::default();
        let unsupported = plan.base.unsupported.iter().chain(&view.unsupported);
        said.0 = unsupported.cloned().collect();
        said.append(matching.said);
        let summaries = plan.summaries(&once(&slots), &mut said, &mut problems, stop)?;
        said.append(problems);
        let calendar = plan.calendar(&slots, stop)?;
        let order = plan.order_of(&slots, &starts, stop)?;
        Ok(Shot {
            id: String::new(),
            question,
            keys,
            starts,
            order,
            total,
            summaries,
            unsupported: said.0,
            kinds,
            notes_only: plan.notes_only(&slots),
            calendar,
            slots,
            plan: Arc::new(plan),
        })
    }
}

/// The rows of `shot` that have the words in `question`; the summaries stay
/// those of the view.
fn search(shot: &Shot, question: Question, stop: Stop) -> Result<Shot, Stopped> {
    let plan = &shot.plan;
    let needs = plan.rows.choose(&plan.cells);
    let parts = in_pieces(shot.slots.len(), PIECE, stop, |range| {
        let mut found = Vec::new();
        plan.each(&shot.slots[range.clone()], &needs, |at, scope| {
            if plan.says(scope, &question.search) {
                found.push(range.start + at);
            }
        });
        found
    })?;
    let mut places = parts.into_iter().flatten().peekable();
    let (mut keys, mut starts, mut slots) = (Vec::new(), vec![0], Vec::new());
    for (at, key) in shot.keys.iter().enumerate() {
        let end = shot.group(at).end;
        let before = slots.len();
        while let Some(place) = places.next_if(|place| *place < end) {
            slots.push(shot.slots[place]);
        }
        if slots.len() > before {
            keys.push(key.clone());
            starts.push(slots.len() as u32);
        }
    }
    Ok(Shot {
        id: String::new(),
        question,
        order: plan.order_of(&slots, &starts, stop)?,
        plan: Arc::clone(plan),
        keys,
        starts,
        total: shot.total,
        summaries: shot.summaries.clone(),
        unsupported: shot.unsupported.clone(),
        kinds: shot.kinds.clone(),
        notes_only: plan.notes_only(&slots),
        calendar: plan.calendar(&slots, stop)?,
        slots,
    })
}

impl Answer {
    /// What the base says of itself, without a row.
    fn of(plan: &Plan, properties: Vec<PropertyInfo>) -> Self {
        let view = plan.view();
        Self {
            id: None,
            views: plan.views(),
            view: plan.index,
            group_by: view.group_by.as_ref().map(|(id, _)| id.clone()),
            columns: plan.named_columns(),
            groups: Vec::new(),
            group_count: 0,
            windows: Vec::new(),
            summaries: Vec::new(),
            total: 0,
            shown: 0,
            notes: 0,
            order: String::new(),
            old: false,
            unsupported: [&plan.base.unsupported[..], &view.unsupported[..]].concat(),
            definition: plan.definition(),
            properties,
            kinds: BTreeMap::new(),
            notes_only: false,
            dates: None,
        }
    }
}
