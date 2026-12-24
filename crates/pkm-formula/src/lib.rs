//! A deterministic, offline formula engine for Markdown (GFM) tables.
//!
//! The language, number format, references, and error values are described
//! in `docs/table-formulas.md`. This crate knows nothing about Markdown
//! bytes: `pkm-core` reads a table into a [`Table`], calls [`recalculate`],
//! and turns changed values into byte patches.

pub mod ast;
mod eval;
pub mod functions;
pub mod number;
pub mod parser;
pub mod rewrite;
pub mod value;

pub use number::NumberFormat;
pub use value::{ErrorKind, Value};

/// One body cell as the engine sees it.
#[derive(Debug, Clone, PartialEq)]
pub enum Cell {
    /// A plain cell's shown text (comment removed, `\|` read as `|`,
    /// outer spaces trimmed). It is typed with [`number::read_plain`].
    Plain(String),
    /// A formula cell: the formula text after `=`.
    Formula(String),
}

/// A table: header texts (row 1) and body rows (row 2 onwards). The
/// table's width is the header's length; body cells past it are ignored
/// and missing ones are empty.
#[derive(Debug, Clone, PartialEq)]
pub struct Table {
    pub header: Vec<String>,
    pub rows: Vec<Vec<Cell>>,
    pub format: NumberFormat,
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

/// A value as cell text (before Markdown escaping): numbers in `format`,
/// booleans `TRUE`/`FALSE`, empty as `""`, errors as their text. A
/// non-finite number is `#VALUE!`.
pub fn render(value: &Value, format: &NumberFormat) -> String {
    match value {
        Value::Number(number) => {
            number::format(*number, format).unwrap_or_else(|| ErrorKind::Value.text().to_owned())
        }
        Value::Text(text) => text.clone(),
        Value::Bool(true) => "TRUE".to_owned(),
        Value::Bool(false) => "FALSE".to_owned(),
        Value::Empty => String::new(),
        Value::Error(kind) => kind.text().to_owned(),
    }
}
