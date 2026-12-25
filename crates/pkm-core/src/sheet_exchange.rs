//! Cells on their way to and from an `.xlsx` file. The apps read and write
//! the file itself; what a cell means there and here is decided in this one
//! place: its type, its number format and its formula, and what the other
//! side cannot hold. Nothing here writes to a vault.
//!
//! The request is `{"op": "export" | "import", "sheets": [...]}`; the answer
//! has the sheets for the other side and `issues`, what does not survive.

use crate::sheet::WorkbookSheet;
use pkm_formula::Cell as FormulaCell;
use pkm_formula::parser::column_letters;
use pkm_formula::{ErrorKind, NumberFormat, Table, Value, excel, functions, number};
use serde::{Deserialize, Serialize};

/// A cell as an `.xlsx` file has it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FileCell {
    /// `n` a number, `b` a truth value, `e` an error, `s` a text; none when
    /// the cell is empty or its formula was never worked out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub t: Option<char>,
    #[serde(default, skip_serializing_if = "serde_json::Value::is_null")]
    pub v: serde_json::Value,
    /// The number format, when it is not `General`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub z: Option<String>,
    /// The formula, without `=`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub f: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FileSheet {
    pub name: String,
    pub cells: Vec<Vec<FileCell>>,
}

/// What one cell loses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Loss {
    /// Export: a formula that works out to nothing here is written as text.
    FormulaText,
    /// Export: a number of more than 15 digits is written as text.
    LongNumber,
    /// Export: `[Header]` is written as cell addresses.
    ColumnNames,
    /// Export: thousands and decimals are written as Excel is set, not with
    /// this sheet's own signs. Told once for a sheet.
    Separators,
    /// Export: `LOOKUP` may find another row in Excel.
    Lookup,
    /// Both: a text made from a date, a percentage or money has the plain
    /// number in Excel.
    Joined,
    /// Import: a formula that is not known here, or that comes to another
    /// value than in the file, gives way to the value in the file.
    FormulaValue,
    /// Import: the number's format does not stand, or its last digits: times
    /// are written to the second.
    Look,
    /// Import: a text that is read as a number, a date or a truth value here.
    TextNumber,
    /// Import: a text that begins with `=` gets a space before it, or it would
    /// be a formula here.
    TextFormula,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Issue {
    pub kind: Loss,
    /// The sheet, counted from 0.
    pub sheet: usize,
    /// `B2`
    pub cell: String,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Request {
    Export { sheets: Vec<WorkbookSheet> },
    Import { sheets: Vec<FileSheet> },
}

/// The answer to a request as JSON, or what is wrong with it.
pub fn exchange_json(request: &[u8]) -> Result<String, String> {
    let request = serde_json::from_slice(request).map_err(|error| error.to_string())?;
    let answer = match request {
        Request::Export { sheets } => {
            let (sheets, issues) = export(sheets);
            serde_json::json!({ "sheets": sheets, "issues": issues })
        }
        Request::Import { sheets } => {
            let (sheets, issues) = import(&sheets);
            let sheets: Vec<_> = sheets
                .into_iter()
                .map(|sheet| serde_json::json!({ "name": sheet.name, "rows": sheet.rows }))
                .collect();
            serde_json::json!({ "sheets": sheets, "issues": issues })
        }
    };
    Ok(answer.to_string())
}

fn address(row: usize, column: usize) -> String {
    format!("{}{}", column_letters(column as u32), row + 1)
}

/// The most digits a number of an `.xlsx` file keeps.
const DIGITS: usize = 15;

fn is_long(text: &str) -> bool {
    let digits: String = text.chars().filter(char::is_ascii_digit).collect();
    digits
        .trim_start_matches('0')
        .trim_end_matches(|c| c == '0' && text.contains(['.', ',']))
        .len()
        > DIGITS
}

/// A value as the file has it. `text` is what the cell shows.
fn typed(value: &Value, text: &str, format: &NumberFormat) -> FileCell {
    let (t, v) = match value {
        Value::Empty => return FileCell::default(),
        Value::Number(count) | Value::Shown(count, _) => ('n', serde_json::json!(count)),
        Value::Bool(truth) => ('b', serde_json::json!(truth)),
        Value::Error(kind) => ('e', serde_json::json!(kind.text())),
        Value::Text(text) => ('s', serde_json::json!(text)),
    };
    let z = (t == 'n').then(|| excel::code(value, text, format));
    FileCell {
        t: Some(t),
        v,
        z: z.filter(|code| code != "General"),
        f: None,
    }
}

/// Sheets as an `.xlsx` file holds them. Texts keep their Markdown: the app
/// turns it into the file's own bold and links.
pub fn export(sheets: Vec<WorkbookSheet>) -> (Vec<FileSheet>, Vec<Issue>) {
    let tables: Vec<(String, Table)> = sheets.into_iter().map(WorkbookSheet::table).collect();
    let named: Vec<_> = tables
        .iter()
        .map(|(name, table)| (name.as_str(), table))
        .collect();
    let values = pkm_formula::recalculate_workbook(&named);
    let joined = pkm_formula::joined_plain(|| pkm_formula::recalculate_workbook(&named));
    // A header's column and the last row of its sheet, as formulas find them.
    let column = |sheet: &Table, name: &str| {
        let is = |header: &String| header.trim().to_lowercase() == name.trim().to_lowercase();
        let mut found = (0..).zip(&sheet.header).filter(|(_, header)| is(header));
        let (at, _) = found.next()?;
        found
            .next()
            .is_none()
            .then_some((at, sheet.rows.len() as u32 + 1))
    };
    let find = |name: &str| {
        let name = name.to_lowercase();
        named.iter().find(|(other, _)| other.to_lowercase() == name)
    };
    let mut issues = Vec::new();
    let mut out = Vec::new();
    for (sheet, (name, table)) in named.iter().enumerate() {
        let header = table.header.iter().map(|text| {
            let value = number::read_plain(text, &table.format);
            let cell = typed(&value, text, &table.format);
            if cell.t == Some('n') && cell.z.is_none() && !is_long(text) {
                cell
            } else {
                typed(&Value::Text(text.clone()), text, &table.format)
            }
        });
        let mut cells: Vec<Vec<FileCell>> = vec![header.collect()];
        for (at, row) in table.rows.iter().enumerate() {
            let row = row.iter().enumerate().map(|(place, cell)| {
                let mut lost = |kind| {
                    issues.push(Issue {
                        kind,
                        sheet,
                        cell: address(at + 1, place),
                    });
                };
                let as_text = |text: &str| FileCell {
                    t: Some('s'),
                    v: serde_json::json!(text),
                    ..FileCell::default()
                };
                match cell {
                    FormulaCell::Plain(text) => {
                        let value = number::read_plain(text, &table.format);
                        if value.as_number().is_some() && is_long(text) {
                            lost(Loss::LongNumber);
                            return as_text(text);
                        }
                        // A text keeps the spaces around it.
                        match value {
                            Value::Text(_) => as_text(text),
                            value => typed(&value, text, &table.format),
                        }
                    }
                    FormulaCell::Formula(formula) => {
                        let value = values[sheet][at][place].clone().unwrap_or(Value::Empty);
                        let unknown = functions::check(formula).is_err()
                            || pkm_formula::parser::sheets(formula)
                                .iter()
                                .any(|name| find(name).is_none())
                            || matches!(value, Value::Error(ErrorKind::Cycle | ErrorKind::Error));
                        if unknown {
                            lost(Loss::FormulaText);
                            return as_text(&format!("={formula}"));
                        }
                        if excel::names_columns(formula) {
                            lost(Loss::ColumnNames);
                        }
                        if excel::looks_up(formula) {
                            lost(Loss::Lookup);
                        }
                        if joined[sheet][at][place] != values[sheet][at][place] {
                            lost(Loss::Joined);
                        }
                        let text = pkm_formula::render(&value, &table.format);
                        let formula = excel::to_excel(formula, at as u32 + 2, |other, name| {
                            let table = match other {
                                Some(other) => find(other)?.1,
                                None => table,
                            };
                            column(table, name)
                        });
                        let mut cell = typed(&value, &text, &table.format);
                        if cell.t.is_none() {
                            // A formula that reads an empty cell is 0 there.
                            (cell.t, cell.v) = (Some('n'), serde_json::json!(0));
                        }
                        cell.f = Some(formula);
                        cell
                    }
                }
            });
            cells.push(row.collect());
        }
        let own_signs = |text: &String| {
            number::read_plain(text, &table.format)
                .as_number()
                .is_some()
                && (table.format.decimal == ',' && text.contains(',')
                    || table
                        .format
                        .group
                        .is_some_and(|group| group != ',' && text.trim().contains(group)))
        };
        let plain =
            |cell: &FormulaCell| matches!(cell, FormulaCell::Plain(text) if own_signs(text));
        if let Some(at) = table.rows.iter().position(|row| row.iter().any(plain)) {
            issues.push(Issue {
                kind: Loss::Separators,
                sheet,
                cell: address(at + 1, table.rows[at].iter().position(plain).unwrap_or(0)),
            });
        }
        out.push(FileSheet {
            name: (*name).to_owned(),
            cells,
        });
    }
    (out, issues)
}

/// The text of a cell that is no formula. `grouped`: thousands are apart.
fn cell_text(cell: &FileCell, grouped: bool) -> String {
    match (cell.t, &cell.v) {
        (Some('n'), v) => v.as_f64().map_or_else(String::new, |count| {
            let look = excel::look(cell.z.as_deref().unwrap_or("General"));
            excel::write(count, &look, grouped)
        }),
        (Some('b'), v) => if v.as_bool() == Some(true) {
            "TRUE"
        } else {
            "FALSE"
        }
        .to_owned(),
        (_, serde_json::Value::String(text)) => text.clone(),
        _ => String::new(),
    }
}

/// Whether the file has a text here that would be a formula.
fn begins_formula(cell: &FileCell) -> bool {
    matches!(&cell.v, serde_json::Value::String(text) if text.starts_with('='))
}

/// Whether the number read here is the one in the file. A file keeps 15 digits,
/// and a time in it is right to the millisecond.
fn same_number(cell: &FileCell, ours: &Value) -> bool {
    let (Some(ours), Some(theirs)) = (ours.as_number(), cell.v.as_f64()) else {
        return false;
    };
    let timed = cell.z.as_deref().is_some_and(excel::is_time);
    let rounding = if timed { 0.001 / 86_400.0 } else { 0.0 };
    (ours - theirs).abs() <= rounding + 1e-14 * ours.abs().max(theirs.abs())
}

/// A text that a formula would begin gets a space before it.
fn no_formula(text: String) -> String {
    if text.starts_with('=') {
        format!(" {text}")
    } else {
        text
    }
}

fn alike(ours: &Value, theirs: &Value) -> bool {
    let number = |value: &Value| match value {
        Value::Empty => Some(0.0),
        value => value.as_number(),
    };
    if let (Some(a), Some(b)) = (number(ours), number(theirs)) {
        return (a - b).abs() <= 1e-9 * a.abs().max(b.abs()).max(1.0);
    }
    match (ours, theirs) {
        (Value::Empty, Value::Text(text)) | (Value::Text(text), Value::Empty) => text.is_empty(),
        (ours, theirs) => ours == theirs,
    }
}

/// The value a cell of the file has.
fn file_value(cell: &FileCell) -> Value {
    match (cell.t, &cell.v) {
        (Some('n'), v) => Value::Number(v.as_f64().unwrap_or(0.0)),
        (Some('b'), v) => Value::Bool(v.as_bool() == Some(true)),
        (Some('e'), v) => v
            .as_str()
            .and_then(ErrorKind::written)
            .map_or(Value::Error(ErrorKind::Value), Value::Error),
        (_, serde_json::Value::String(text)) => Value::Text(text.clone()),
        _ => Value::Empty,
    }
}

/// Sheets of an `.xlsx` file as CSV cells. A formula stays when it comes to
/// the value the file has for it; otherwise that value does. Texts are taken
/// as they are.
pub fn import(sheets: &[FileSheet]) -> (Vec<WorkbookSheet>, Vec<Issue>) {
    let formulas: Vec<Vec<Vec<Option<String>>>> = sheets
        .iter()
        .map(|sheet| {
            sheet
                .cells
                .iter()
                .map(|row| {
                    row.iter()
                        .map(|cell| cell.f.as_deref().map(excel::from_excel))
                        .collect()
                })
                .collect()
        })
        .collect();
    // Each sheet with the values of the file.
    let mut texts: Vec<Vec<Vec<String>>> = Vec::new();
    let mut formats = Vec::new();
    for sheet in sheets {
        let (cells, format) = plain_texts(sheet);
        texts.push(cells);
        formats.push(format);
    }
    let kept = kept_formulas(sheets, &formulas, &texts, &formats);

    let mut issues = Vec::new();
    for (sheet, file) in sheets.iter().enumerate() {
        for (row, cells) in file.cells.iter().enumerate() {
            for (column, cell) in cells.iter().enumerate() {
                let mut lost = |kind| {
                    issues.push(Issue {
                        kind,
                        sheet,
                        cell: address(row, column),
                    });
                };
                let text = &mut texts[sheet][row][column];
                let value = number::read_plain(text, &formats[sheet]);
                if row > 0 && cell.t == Some('s') && cell.f.is_none() {
                    if !matches!(value, Value::Text(_) | Value::Empty) {
                        lost(Loss::TextNumber);
                    }
                } else if cell.t == Some('n')
                    && kept[sheet][row][column] == Kept::No
                    && !(looks_alike(cell, text) && same_number(cell, &value))
                {
                    lost(Loss::Look);
                }
                if let Some(formula) = &formulas[sheet][row][column] {
                    match kept[sheet][row][column] {
                        Kept::No => lost(Loss::FormulaValue),
                        Kept::Yes => {}
                        Kept::Joined => lost(Loss::Joined),
                    }
                    if kept[sheet][row][column] != Kept::No {
                        *text = format!("={formula}");
                        continue;
                    }
                }
                if row > 0 && begins_formula(cell) {
                    lost(Loss::TextFormula);
                }
            }
        }
    }
    let made = sheets.iter().zip(texts).map(|(sheet, rows)| WorkbookSheet {
        name: sheet.name.clone(),
        rows,
        formulas: true,
    });
    let made: Vec<_> = made.collect();
    formula_looks(sheets, &made, &mut issues);
    (made, issues)
}

/// Notes the formulas whose value does not look here as it does in the file.
fn formula_looks(files: &[FileSheet], made: &[WorkbookSheet], issues: &mut Vec<Issue>) {
    let tables: Vec<_> = made.iter().cloned().map(WorkbookSheet::table).collect();
    let named = tables.iter().map(|(name, table)| (name.as_str(), table));
    let named: Vec<_> = named.collect();
    let values = pkm_formula::recalculate_workbook(&named);
    for (sheet, rows) in values.iter().enumerate() {
        for (row, value) in (1..).zip(rows).flat_map(|(at, row)| {
            let row = row.iter().enumerate();
            row.filter_map(move |(place, value)| Some(((at, place), value.as_ref()?)))
        }) {
            let cell = &files[sheet].cells[row.0][row.1];
            // What the time decides is another number by now.
            if cell.t == Some('n')
                && alike(value, &file_value(cell))
                && !looks_alike(cell, &pkm_formula::render(value, &tables[sheet].1.format))
            {
                issues.push(Issue {
                    kind: Loss::Look,
                    sheet,
                    cell: address(row.0, row.1),
                });
            }
        }
    }
}

/// Whether the text says what the file shows, but for zeros and spaces.
fn looks_alike(cell: &FileCell, text: &str) -> bool {
    let bare = |text: &str| -> String {
        let mut bare = String::new();
        for c in text.chars().filter(|c| !matches!(c, ' ' | '\u{a0}')) {
            // Digits after a zero that begins a number: `09:30` is `9:30`.
            if c.is_ascii_digit() && bare.ends_with('0') {
                let before = bare.chars().rev().nth(1);
                if !before.is_some_and(|c| c.is_ascii_digit() || c == '.') {
                    bare.pop();
                }
            }
            bare.push(c);
        }
        bare
    };
    let (Some(code), Some(count)) = (&cell.z, cell.v.as_f64()) else {
        return true;
    };
    excel::shown(count, code).is_some_and(|shown| bare(&shown) == bare(text))
}

/// The cells' texts, and the number format they are read with.
fn plain_texts(sheet: &FileSheet) -> (Vec<Vec<String>>, NumberFormat) {
    let write = |grouped: bool| -> Vec<Vec<String>> {
        sheet
            .cells
            .iter()
            .enumerate()
            .map(|(row, cells)| {
                cells
                    .iter()
                    .map(|cell| {
                        let text = cell_text(cell, grouped);
                        if row == 0 { text } else { no_formula(text) }
                    })
                    .collect()
            })
            .collect()
    };
    let mut tried = Vec::new();
    // `1,234` alone would be read as a little over 1: then it is `1234`.
    for grouped in [true, false] {
        let texts = write(grouped);
        // The format comes from the cells that stay plain.
        let plain = texts.iter().zip(&sheet.cells).skip(1);
        let format = number::infer(plain.flat_map(|(texts, cells)| {
            let cells = texts.iter().zip(cells);
            cells
                .filter(|(_, cell)| cell.f.is_none())
                .map(|(text, _)| text.as_str())
        }));
        let read = texts
            .iter()
            .zip(&sheet.cells)
            .skip(1)
            .all(|(texts, cells)| {
                texts.iter().zip(cells).all(|(text, cell)| {
                    cell.t != Some('n')
                        || alike(&number::read_plain(text, &format), &file_value(cell))
                })
            });
        tried.push((texts, format));
        if read {
            break;
        }
    }
    tried.pop().unwrap_or_default()
}

/// Whether a formula of a file stays one.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kept {
    No,
    Yes,
    /// It does, and shows another text for a date, a percentage or money.
    Joined,
}

/// Which formulas come to the value the file has. Each is worked out by
/// itself, from the values of the file, so one that is not known here does
/// not take those along that read it.
fn kept_formulas(
    sheets: &[FileSheet],
    formulas: &[Vec<Vec<Option<String>>>],
    texts: &[Vec<Vec<String>>],
    formats: &[NumberFormat],
) -> Vec<Vec<Vec<Kept>>> {
    let known = |formula: &str| functions::check(formula).is_ok();
    let mut tables: Vec<(String, Table)> = Vec::new();
    let mut checks: Vec<(String, Table)> = Vec::new();
    for (sheet, file) in sheets.iter().enumerate() {
        let table = |check: bool| {
            let rows = file.cells.iter().enumerate().skip(1).map(|(row, cells)| {
                let cells = cells.iter().enumerate().map(|(column, cell)| {
                    let formula = formulas[sheet][row][column]
                        .as_deref()
                        .filter(|formula| known(formula));
                    match formula {
                        Some(formula) if check => {
                            FormulaCell::Formula(excel::of_sheet(formula, &file.name))
                        }
                        _ if check => FormulaCell::Plain(String::new()),
                        // Without a value there is only the formula; and
                        // SUBTOTAL has to see the others of its kind.
                        Some(formula)
                            if cell.t.is_none() || formula.to_uppercase().contains("SUBTOTAL(") =>
                        {
                            FormulaCell::Formula(formula.to_owned())
                        }
                        _ => FormulaCell::Plain(texts[sheet][row][column].clone()),
                    }
                });
                cells.collect()
            });
            Table {
                header: texts[sheet].first().cloned().unwrap_or_default(),
                rows: rows.collect(),
                format: formats[sheet],
            }
        };
        tables.push((file.name.clone(), table(false)));
        checks.push((format!("\u{1}{sheet}"), table(true)));
    }
    let all: Vec<_> = tables
        .iter()
        .chain(&checks)
        .map(|(name, table)| (name.as_str(), table))
        .collect();
    // What the time decides has another value today than in the file.
    let results = pkm_formula::at_time(40_000.25, || pkm_formula::recalculate_workbook(&all));
    let joined = pkm_formula::at_time(40_000.25, || {
        pkm_formula::joined_plain(|| pkm_formula::recalculate_workbook(&all))
    });
    let later = formulas
        .iter()
        .flatten()
        .flatten()
        .flatten()
        .map(|formula| formula.to_uppercase())
        .any(|formula| formula.contains("TODAY(") || formula.contains("NOW("))
        .then(|| pkm_formula::at_time(46_000.75, || pkm_formula::recalculate_workbook(&all)));
    let keep = |sheet: usize, row: usize, column: usize| {
        let Some(formula) = &formulas[sheet][row][column] else {
            return Kept::No;
        };
        if row == 0 || !known(formula) {
            return Kept::No;
        }
        let at = sheets.len() + sheet;
        let value = &results[at][row - 1][column];
        if later
            .as_ref()
            .is_some_and(|later| later[at][row - 1][column] != *value)
        {
            return Kept::Yes;
        }
        let cell = &sheets[sheet].cells[row][column];
        let is_file = |value: &Option<Value>| {
            value
                .as_ref()
                .is_some_and(|value| alike(value, &file_value(cell)))
        };
        if cell.t.is_none() || is_file(value) {
            Kept::Yes
        } else if is_file(&joined[at][row - 1][column]) {
            Kept::Joined
        } else {
            Kept::No
        }
    };
    let sheet = |(sheet, file): (usize, &FileSheet)| {
        let row = |(row, cells): (usize, &Vec<FileCell>)| {
            (0..cells.len())
                .map(|column| keep(sheet, row, column))
                .collect()
        };
        file.cells.iter().enumerate().map(row).collect()
    };
    sheets.iter().enumerate().map(sheet).collect()
}
