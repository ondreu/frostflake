//! A deterministic, offline formula engine for Markdown (GFM) tables.
//!
//! The language, number format, references, and error values are described
//! in `docs/table-formulas.md`. This crate knows nothing about Markdown
//! bytes: `pkm-core` reads a table into a [`Table`], calls [`recalculate`],
//! and turns changed values into byte patches.

pub mod ast;
mod criteria;
pub mod date;
mod dates;
mod eval;
pub mod excel;
mod finance;
pub mod functions;
mod lookup;
mod maths;
pub mod number;
pub mod parser;
pub mod rewrite;
mod stats;
mod text_format;
mod texts;
pub mod value;

pub use number::NumberFormat;
pub use value::{ErrorKind, Show, Value};

use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};

/// One body cell as the engine sees it.
#[derive(Debug, Clone, PartialEq)]
pub enum Cell {
    /// A plain cell's shown text (comment removed, `\|` read as `|`,
    /// outer spaces trimmed). It is typed with [`number::read_plain`].
    Plain(String),
    /// A formula cell: the formula text after `=`.
    Formula(String),
}

/// A table: header texts (row 1) and body rows (row 2 onwards). It is as
/// wide as its longest row; missing cells are empty.
#[derive(Debug, Clone, PartialEq)]
pub struct Table {
    pub header: Vec<String>,
    pub rows: Vec<Vec<Cell>>,
    pub format: NumberFormat,
}

impl Table {
    pub(crate) fn width(&self) -> usize {
        let longest = self.rows.iter().map(Vec::len).max().unwrap_or(0);
        self.header.len().max(longest)
    }
}

thread_local! {
    static AT: std::cell::Cell<Option<f64>> = const { std::cell::Cell::new(None) };
}

/// What `work` gives when the time is `serial`, whatever the clock says.
pub fn at_time<T>(serial: f64, work: impl FnOnce() -> T) -> T {
    AT.set(Some(serial));
    let out = work();
    AT.set(None);
    out
}

thread_local! {
    static PLAIN: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// What `work` gives when a text is made from numbers as Excel does it:
/// `"Due "&B2` has the number of the day there, and here the date.
pub fn joined_plain<T>(work: impl FnOnce() -> T) -> T {
    PLAIN.set(true);
    let out = work();
    PLAIN.set(false);
    out
}

pub(crate) fn joins_plain() -> bool {
    PLAIN.get()
}

static NOW: AtomicU64 = AtomicU64::new(0);
static CLOCK: OnceLock<fn() -> f64> = OnceLock::new();

/// Tells the engine the local time for `TODAY` and `NOW`, as a spreadsheet
/// counts it (see [`date::serial`]). A browser module has no clock of its
/// own, so its host does this before it asks for values.
pub fn set_now(serial: f64) {
    NOW.store(serial.to_bits(), Ordering::Relaxed);
}

/// Where a program with a clock of its own reads the local time from.
pub fn set_clock(clock: fn() -> f64) {
    let _ = CLOCK.set(clock);
}

/// The local time; None when nobody told it.
pub(crate) fn now() -> Option<f64> {
    if let Some(serial) = AT.get() {
        return Some(serial);
    }
    let serial = CLOCK.get().map_or_else(
        || f64::from_bits(NOW.load(Ordering::Relaxed)),
        |clock| clock(),
    );
    (serial >= 1.0).then_some(serial)
}

/// Evaluates every formula cell. The result has one entry per body row and
/// per cell of that row as given (not padded to the width): `Some(value)`
/// for formula cells, `None` for plain cells.
pub fn recalculate(table: &Table) -> Vec<Vec<Option<Value>>> {
    recalculate_workbook(&[("", table)])
        .pop()
        .unwrap_or_default()
}

/// Evaluates named sheets together, with dependencies and cycles across sheets.
pub fn recalculate_workbook(sheets: &[(&str, &Table)]) -> Vec<Vec<Vec<Option<Value>>>> {
    eval::recalculate_workbook(sheets)
}

/// A value as cell text: numbers in `format` and in the look they have,
/// booleans `TRUE`/`FALSE`, empty as `""`, errors as their text. A
/// non-finite number is `#NUM!`; one past the calendar is a plain number.
pub fn render(value: &Value, format: &NumberFormat) -> String {
    match value {
        Value::Number(number) => {
            number::format(*number, format).unwrap_or_else(|| ErrorKind::Num.text().to_owned())
        }
        Value::Shown(number, show) => number::format_shown(*number, *show, format)
            .unwrap_or_else(|| render(&Value::Number(*number), format)),
        Value::Text(text) => text.clone(),
        Value::Bool(true) => "TRUE".to_owned(),
        Value::Bool(false) => "FALSE".to_owned(),
        Value::Empty => String::new(),
        Value::Error(kind) => kind.text().to_owned(),
    }
}
