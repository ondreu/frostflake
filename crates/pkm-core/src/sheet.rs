//! Sheets: CSV files as a grid whose every cell edit is one byte patch.
//!
//! Parsing follows RFC 4180 with the usual relaxations: the delimiter is
//! detected (comma, semicolon, or tab), lines may end in LF or CRLF, a quote
//! inside an unquoted field is kept as text, and a missing final newline is
//! fine. Each cell keeps the byte range of its raw text (quotes included),
//! so an edit replaces exactly that range and every other byte, the line
//! endings and the quoting style of untouched cells, stays as it was.

use pkm_formula::Cell as FormulaCell;

/// One cell: its value and the byte range of its raw text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cell {
    pub value: String,
    pub start: usize,
    pub end: usize,
}

/// One record: its cells and the byte offset where its line ends (before
/// the line ending).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub cells: Vec<Cell>,
    pub end: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sheet {
    pub delimiter: char,
    pub rows: Vec<Row>,
    /// The line ending new rows use: the file's first one, else LF.
    pub eol: &'static str,
}

/// Why a file cannot be shown as a grid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SheetError {
    /// A quoted field is not closed; the row starts on this line (1-based).
    UnclosedQuote { line: usize },
}

impl std::fmt::Display for SheetError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnclosedQuote { line } => {
                write!(
                    formatter,
                    "a quoted value that starts on line {line} is not closed"
                )
            }
        }
    }
}

/// The delimiter that splits the first line into the most fields, outside
/// quotes; comma when none appears.
fn detect(source: &str) -> char {
    let first = source.lines().next().unwrap_or("");
    let count = |delimiter: char| {
        let mut quoted = false;
        first
            .chars()
            .filter(|&c| {
                if c == '"' {
                    quoted = !quoted;
                }
                !quoted && c == delimiter
            })
            .count()
    };
    let mut best = (',', count(','));
    for delimiter in [';', '\t'] {
        let found = count(delimiter);
        if found > best.1 {
            best = (delimiter, found);
        }
    }
    best.0
}

pub fn parse(source: &str) -> Result<Sheet, SheetError> {
    parse_ex(source, None)
}

/// `parse` with an explicit delimiter: a `tsv` block keeps its tabs even
/// when its first row has more commas than tabs.
pub fn parse_ex(source: &str, delimiter: Option<char>) -> Result<Sheet, SheetError> {
    let delimiter = delimiter.unwrap_or_else(|| detect(source));
    let bytes = source.as_bytes();
    let start = if source.starts_with('\u{feff}') { 3 } else { 0 };
    let eol = match source.find('\n') {
        Some(at) if at > 0 && bytes[at - 1] == b'\r' => "\r\n",
        _ => "\n",
    };
    let mut rows = Vec::new();
    let mut cells = Vec::new();
    let mut at = start;
    let mut line = 1;
    let mut row_line = 1;
    let delimiter_byte = delimiter as u8;
    if at == bytes.len() {
        return Ok(Sheet {
            delimiter,
            rows,
            eol,
        });
    }
    loop {
        // One field from `at`.
        let field_start = at;
        let value;
        if bytes.get(at) == Some(&b'"') {
            let mut text = String::new();
            let mut index = at + 1;
            loop {
                let Some(offset) = source[index..].find('"') else {
                    return Err(SheetError::UnclosedQuote { line: row_line });
                };
                let part = &source[index..index + offset];
                line += part.matches('\n').count();
                text.push_str(part);
                index += offset + 1;
                if bytes.get(index) == Some(&b'"') {
                    text.push('"');
                    index += 1;
                } else {
                    break;
                }
            }
            // Text after the closing quote, up to the delimiter, is kept.
            let rest_end = source[index..]
                .find(|c: char| c as u32 == u32::from(delimiter_byte) || c == '\n' || c == '\r')
                .map_or(source.len(), |offset| index + offset);
            text.push_str(&source[index..rest_end]);
            value = text;
            at = rest_end;
        } else {
            let end = source[at..]
                .find([delimiter, '\n', '\r'])
                .map_or(source.len(), |offset| at + offset);
            value = source[at..end].to_owned();
            at = end;
        }
        cells.push(Cell {
            value,
            start: field_start,
            end: at,
        });
        match bytes.get(at) {
            Some(&byte) if byte == delimiter_byte => at += 1,
            Some(b'\r') if bytes.get(at + 1) == Some(&b'\n') => {
                rows.push(Row {
                    cells: std::mem::take(&mut cells),
                    end: at,
                });
                at += 2;
                line += 1;
                row_line = line;
            }
            Some(b'\n' | b'\r') => {
                rows.push(Row {
                    cells: std::mem::take(&mut cells),
                    end: at,
                });
                at += 1;
                line += 1;
                row_line = line;
            }
            _ => {
                rows.push(Row {
                    cells: std::mem::take(&mut cells),
                    end: at,
                });
                break;
            }
        }
        if at == bytes.len() {
            break;
        }
    }
    Ok(Sheet {
        delimiter,
        rows,
        eol,
    })
}

/// The raw text for a value: quoted when it holds the delimiter, a quote, a
/// line break, or space at either end.
pub fn quote(value: &str, delimiter: char) -> String {
    let needs = value.contains([delimiter, '"', '\n', '\r'])
        || value.starts_with(char::is_whitespace)
        || value.ends_with(char::is_whitespace);
    if needs {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_owned()
    }
}

/// A byte patch: replace `start..end` with `replacement`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Patch {
    pub start: usize,
    pub end: usize,
    pub replacement: String,
}

impl Sheet {
    /// The patch that sets cell (`row`, `column`) to `value`. A cell past
    /// the end of its row adds the delimiters before it; a row past the
    /// end adds rows. None when nothing changes.
    pub fn set(&self, source: &str, row: usize, column: usize, value: &str) -> Option<Patch> {
        // Row and column arrive from host JSON: a value near `usize::MAX`
        // would overflow the padding arithmetic below and a merely huge
        // one would allocate megabytes of delimiters from a tiny request.
        // The vault layer refuses the same bounds; mirror them here so
        // every host is safe. An existing cell is still found first.
        let known = self
            .rows
            .get(row)
            .is_some_and(|record| record.cells.get(column).is_some());
        if !known && (row > 1_000_000 || column > 10_000) {
            return None;
        }
        let raw = quote(value, self.delimiter);
        let delimiter = self.delimiter.to_string();
        if let Some(record) = self.rows.get(row) {
            if let Some(cell) = record.cells.get(column) {
                if cell.value == value {
                    return None;
                }
                return Some(Patch {
                    start: cell.start,
                    end: cell.end,
                    replacement: raw,
                });
            }
            if value.is_empty() {
                return None;
            }
            let missing = column + 1 - record.cells.len();
            return Some(Patch {
                start: record.end,
                end: record.end,
                replacement: delimiter.repeat(missing) + &raw,
            });
        }
        if value.is_empty() {
            return None;
        }
        // New rows at the end; the file's last line gets its line ending.
        // A file with no rows yet (empty, or a lone BOM) has no last line
        // to close: the first new row starts right at the end.
        let end = source.len();
        let mut replacement = String::new();
        if !self.rows.is_empty() && !source.ends_with('\n') {
            replacement.push_str(self.eol);
        }
        for _ in self.rows.len()..row {
            replacement.push_str(self.eol);
        }
        replacement.push_str(&delimiter.repeat(column));
        replacement.push_str(&raw);
        replacement.push_str(self.eol);
        Some(Patch {
            start: end,
            end,
            replacement,
        })
    }

    /// The patch that inserts a row before `row` (`row == rows.len()`
    /// appends). Values are plain text, quoted where needed. Only the new
    /// line's bytes are added; every other byte stays.
    pub fn insert_row(&self, source: &str, row: usize, values: &[&str]) -> Option<Patch> {
        if row > self.rows.len() || row > 1_000_000 || values.len() > 10_000 {
            return None;
        }
        let text = values
            .iter()
            .map(|value| quote(value, self.delimiter))
            .collect::<Vec<_>>()
            .join(&self.delimiter.to_string());
        if row < self.rows.len() {
            let start = line_start(source, self.rows[row].end);
            return Some(Patch {
                start,
                end: start,
                replacement: format!("{text}{}", self.eol),
            });
        }
        let start = source.len();
        let mut replacement = String::new();
        if !self.rows.is_empty() && !source.ends_with('\n') {
            replacement.push_str(self.eol);
        }
        replacement.push_str(&text);
        replacement.push_str(self.eol);
        Some(Patch {
            start,
            end: start,
            replacement,
        })
    }

    /// The patch that removes row `row`, including its line ending. A last
    /// row without an ending also takes the preceding ending with it.
    pub fn delete_row(&self, source: &str, row: usize) -> Option<Patch> {
        let record = self.rows.get(row)?;
        let mut start = line_start(source, record.end);
        let end = row_end(source, record.end);
        if end == record.end && row > 0 {
            start = self.rows[row - 1].end;
        }
        Some(Patch {
            start,
            end,
            replacement: String::new(),
        })
    }
}

/// Where the line containing `at` starts.
fn line_start(source: &str, at: usize) -> usize {
    source[..at].rfind('\n').map_or(0, |offset| offset + 1)
}

/// `at` plus its line ending, when it has one.
fn row_end(source: &str, at: usize) -> usize {
    if source[at..].starts_with("\r\n") {
        at + 2
    } else if source[at..].starts_with('\n') || source[at..].starts_with('\r') {
        at + 1
    } else {
        at
    }
}

pub(crate) fn json_string(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The grid as JSON for the apps: `{"delimiter", "rows": [[value, ...]]}`,
/// or `{"error"}` in words.
pub fn sheet_json(source: &str) -> String {
    sheet_json_ex(source, None)
}

/// `sheet_json` with an explicit delimiter.
pub fn sheet_json_ex(source: &str, delimiter: Option<char>) -> String {
    match parse_ex(source, delimiter) {
        Ok(sheet) => {
            let rows: Vec<String> = sheet
                .rows
                .iter()
                .map(|row| {
                    let cells: Vec<String> = row
                        .cells
                        .iter()
                        .map(|cell| json_string(&cell.value))
                        .collect();
                    format!("[{}]", cells.join(","))
                })
                .collect();
            format!(
                "{{\"delimiter\":{},\"rows\":[{}]}}",
                json_string(&sheet.delimiter.to_string()),
                rows.join(",")
            )
        }
        Err(error) => format!("{{\"error\":{}}}", json_string(&error.to_string())),
    }
}

/// The computed display values of a CSV sheet's formula cells, row by row.
///
/// Row 1 is the header. A body cell whose text starts with `=` holds a
/// formula; every other cell is plain. The same engine, number format and
/// error values as the CSV formula engine uses (docs/table-formulas.md).
/// `None` marks a plain cell. Values are display-only: the CSV is never
/// changed and a cell edit still writes the formula text, not the number.
pub fn recalculate_sheet(source: &str) -> Result<Vec<Vec<Option<String>>>, SheetError> {
    recalculate_sheet_ex(source, None)
}

/// `recalculate_sheet` with an explicit delimiter.
pub fn recalculate_sheet_ex(
    source: &str,
    delimiter: Option<char>,
) -> Result<Vec<Vec<Option<String>>>, SheetError> {
    let sheet = parse_ex(source, delimiter)?;
    let table = formula_table(
        sheet
            .rows
            .into_iter()
            .map(|row| row.cells.into_iter().map(|cell| cell.value).collect())
            .collect(),
        true,
    );
    let values = pkm_formula::recalculate(&table);
    Ok(formula_values(&table, values))
}

fn formula_table(rows: Vec<Vec<String>>, formulas: bool) -> pkm_formula::Table {
    let mut rows = rows.into_iter();
    let header = rows.next().unwrap_or_default();
    let rows: Vec<Vec<FormulaCell>> = rows
        .map(|row| {
            row.into_iter()
                .map(|value| {
                    if formulas && let Some(formula) = value.strip_prefix('=') {
                        FormulaCell::Formula(formula.trim().to_owned())
                    } else {
                        FormulaCell::Plain(value)
                    }
                })
                .collect()
        })
        .collect();
    let format = pkm_formula::number::infer(rows.iter().flatten().filter_map(|cell| match cell {
        FormulaCell::Plain(text) => Some(text.as_str()),
        FormulaCell::Formula(_) => None,
    }));
    pkm_formula::Table {
        header,
        rows,
        format,
    }
}

fn formula_values(
    table: &pkm_formula::Table,
    results: Vec<Vec<Option<pkm_formula::Value>>>,
) -> Vec<Vec<Option<String>>> {
    // The header has no formula values. Keep its row index aligned with the grid.
    let mut values = vec![vec![None; table.header.len()]];
    values.extend(results.into_iter().map(|row| {
        row.into_iter()
            .map(|value| value.map(|value| pkm_formula::render(&value, &table.format)))
            .collect()
    }));
    values
}

/// One named sheet as sent by the workbook view.
#[derive(serde::Deserialize)]
pub struct WorkbookSheet {
    name: String,
    rows: Vec<Vec<String>>,
    formulas: bool,
}

/// Recalculates a whole note workbook using the same evaluator as standalone sheets.
pub fn workbook_formulas_json(workbook: Vec<WorkbookSheet>) -> String {
    let tables: Vec<_> = workbook
        .into_iter()
        .map(|sheet| (sheet.name, formula_table(sheet.rows, sheet.formulas)))
        .collect();
    let named: Vec<_> = tables
        .iter()
        .map(|(name, table)| (name.as_str(), table))
        .collect();
    let results = pkm_formula::recalculate_workbook(&named);
    let values: Vec<_> = tables
        .iter()
        .zip(results)
        .map(|((_, table), results)| formula_values(table, results))
        .collect();
    serde_json::json!({ "values": values }).to_string()
}

/// Sheet formula values as JSON: `{"values": [[null|"shown", ...], ...]}`
/// (one row per body row, one entry per cell of that row), or `{"error"}`.
pub fn sheet_formulas_json(source: &str) -> String {
    sheet_formulas_json_ex(source, None)
}

/// `sheet_formulas_json` with an explicit delimiter.
pub fn sheet_formulas_json_ex(source: &str, delimiter: Option<char>) -> String {
    match recalculate_sheet_ex(source, delimiter) {
        Ok(values) => serde_json::json!({ "values": values }).to_string(),
        Err(error) => serde_json::json!({ "error": error.to_string() }).to_string(),
    }
}

/// The patch for one cell edit as JSON `{"start_byte", "end_byte",
/// "replacement"}`, `null` when nothing changes, or `{"error"}`.
pub fn cell_edit_json(source: &str, row: usize, column: usize, value: &str) -> String {
    cell_edit_json_ex(source, None, row, column, value)
}

/// `cell_edit_json` with an explicit delimiter.
pub fn cell_edit_json_ex(
    source: &str,
    delimiter: Option<char>,
    row: usize,
    column: usize,
    value: &str,
) -> String {
    match parse_ex(source, delimiter) {
        Ok(sheet) => match sheet.set(source, row, column, value) {
            Some(patch) => format!(
                "{{\"start_byte\":{},\"end_byte\":{},\"replacement\":{}}}",
                patch.start,
                patch.end,
                json_string(&patch.replacement)
            ),
            None => "null".to_owned(),
        },
        Err(error) => format!("{{\"error\":{}}}", json_string(&error.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn values(source: &str) -> Vec<Vec<String>> {
        parse(source)
            .unwrap()
            .rows
            .into_iter()
            .map(|row| row.cells.into_iter().map(|cell| cell.value).collect())
            .collect()
    }

    fn apply(source: &str, patch: &Patch) -> String {
        format!(
            "{}{}{}",
            &source[..patch.start],
            patch.replacement,
            &source[patch.end..]
        )
    }

    #[test]
    fn parses_quotes_delimiters_and_line_endings() {
        let source = "\u{feff}name,note,count\r\nPump,\"says \"\"hi\"\", ok\",3\r\nValve,\"two\r\nlines\",\r\n";
        assert_eq!(
            values(source),
            [
                vec!["name", "note", "count"],
                vec!["Pump", "says \"hi\", ok", "3"],
                vec!["Valve", "two\r\nlines", ""],
            ]
        );
        assert_eq!(parse(source).unwrap().eol, "\r\n");
        assert_eq!(values("a;b\n1;2"), [["a", "b"], ["1", "2"]]);
        assert_eq!(values("a\tb\tc,d\n"), [vec!["a", "b", "c,d"]]);
        assert_eq!(values("x\n\ny\n"), [vec!["x"], vec![""], vec!["y"]]);
        assert_eq!(values(""), Vec::<Vec<String>>::new());
        assert_eq!(values("say \"hi\",b\n"), [["say \"hi\"", "b"]]);
        assert_eq!(
            parse("a,b\n\"open\n").unwrap_err(),
            SheetError::UnclosedQuote { line: 2 }
        );
    }

    #[test]
    fn a_cell_edit_is_one_patch_that_keeps_every_other_byte() {
        let source = "\u{feff}name,note,count\r\nPump,\"says \"\"hi\"\"\",3\r\nValve,,7";
        let sheet = parse(source).unwrap();
        let edit = |row, column, value: &str| {
            apply(source, &sheet.set(source, row, column, value).unwrap())
        };
        assert_eq!(edit(1, 2, "4"), source.replace(",3\r\n", ",4\r\n"));
        assert_eq!(
            edit(2, 1, "a, b"),
            source.replace("Valve,,7", "Valve,\"a, b\",7")
        );
        assert_eq!(
            edit(1, 1, "plain"),
            source.replace("\"says \"\"hi\"\"\"", "plain")
        );
        assert_eq!(edit(2, 2, " padded"), source.replace(",7", ",\" padded\""));
        // Past the end of a row, and past the last row.
        assert_eq!(edit(2, 4, "x"), format!("{source},,x"));
        assert_eq!(edit(4, 1, "new"), format!("{source}\r\n\r\n,new\r\n"));
        assert_eq!(sheet.set(source, 1, 2, "3"), None);
        assert_eq!(sheet.set(source, 9, 9, ""), None);
        // Absurd indices from host JSON change nothing (and allocate
        // nothing) instead of overflowing or padding without bound.
        assert_eq!(sheet.set(source, 0, usize::MAX, "x"), None);
        assert_eq!(sheet.set(source, usize::MAX, 0, "x"), None);
        assert_eq!(cell_edit_json(source, 0, usize::MAX, "x"), "null");
        // Every edit reads back as the value it wrote.
        for value in ["a\"b", "line\nbreak", "", "x;y", "end "] {
            let edited = edit(1, 1, value);
            assert_eq!(values(&edited)[1][1], value, "{value:?}");
            assert_eq!(values(&edited)[2], ["Valve", "", "7"]);
        }
    }

    #[test]
    fn json_for_the_apps() {
        assert_eq!(
            sheet_json("a,\"b\"\"\"\n1,2\n"),
            r#"{"delimiter":",","rows":[["a","b\""],["1","2"]]}"#
        );
        assert_eq!(
            sheet_json("\"x"),
            r#"{"error":"a quoted value that starts on line 1 is not closed"}"#
        );
        assert_eq!(
            cell_edit_json("a,b\n", 0, 1, "c d"),
            r#"{"start_byte":2,"end_byte":3,"replacement":"c d"}"#
        );
        assert_eq!(cell_edit_json("a,b\n", 0, 1, "b"), "null");
    }
}
