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

impl Row {
    /// Where the row's text starts. A quoted cell may hold line breaks, so
    /// this is not the start of the line its last cell ends on.
    fn start(&self) -> usize {
        self.cells.first().map_or(self.end, |cell| cell.start)
    }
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

/// The first row without its quoted cells; it goes on over the line breaks in
/// them. A quote opens a cell only at its start, and one that no other closes
/// is a plain character, so its line ends the row.
fn first_row(source: &str) -> String {
    let mut open = String::new();
    let mut quoted = false;
    let mut before = None;
    for c in source.chars() {
        match c {
            '"' if quoted => quoted = false,
            // Also the second quote of an escaped pair, which goes on.
            '"' if matches!(before, None | Some('"' | ',' | ';' | '\t' | '\u{feff}')) => {
                quoted = true;
            }
            '\n' if !quoted => return open,
            _ if !quoted => open.push(c),
            _ => {}
        }
        before = Some(c);
    }
    if quoted {
        source.lines().next().unwrap_or("").to_owned()
    } else {
        open
    }
}

/// The delimiter that splits the first row into the most fields, outside
/// quotes; comma when none appears.
fn detect(source: &str) -> char {
    let first = first_row(source);
    let count = |delimiter: char| first.chars().filter(|&c| c == delimiter).count();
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
            let start = self.rows[row].start();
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
        let mut start = record.start();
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

    /// The source with every row's cells laid out again: `line` gets the raw
    /// text of a row's cells, quotes included, and returns what stands there.
    /// Line endings stay as they are.
    fn relaid(&self, source: &str, line: impl Fn(Vec<&str>) -> Vec<&str>) -> String {
        let mut out = String::with_capacity(source.len() + self.rows.len());
        let mut at = 0;
        for row in &self.rows {
            out.push_str(&source[at..row.start()]);
            let cells = row.cells.iter().map(|cell| &source[cell.start..cell.end]);
            out.push_str(&line(cells.collect()).join(&self.delimiter.to_string()));
            at = row.end;
        }
        out.push_str(&source[at..]);
        out
    }

    /// The source with an empty column before `column`; a shorter row stays as it is.
    pub fn insert_column(&self, source: &str, column: usize) -> String {
        self.relaid(source, |mut cells| {
            // An empty line stays one: its cells are all empty anyway.
            if column <= cells.len() && cells != [""] {
                cells.insert(column, "");
            }
            cells
        })
    }

    /// The source without `column`, or None when it is the only one.
    pub fn delete_column(&self, source: &str, column: usize) -> Option<String> {
        if column >= self.width() || self.width() < 2 {
            return None;
        }
        Some(self.relaid(source, |mut cells| {
            if column < cells.len() {
                cells.remove(column);
            }
            cells
        }))
    }

    /// The source with column `from` standing at `to`.
    pub fn move_column(&self, source: &str, from: usize, to: usize) -> Option<String> {
        if from == to || from >= self.width() || to >= self.width() {
            return None;
        }
        Some(self.relaid(source, |mut cells| {
            if from.min(to) < cells.len() {
                cells.resize(cells.len().max(from.max(to) + 1), "");
                let cell = cells.remove(from);
                cells.insert(to, cell);
            }
            cells
        }))
    }

    /// The source with its rows in `order` (the old index of each new row), or
    /// None when that is not every row once. The line endings keep their places.
    pub fn reorder(&self, source: &str, order: &[usize]) -> Option<String> {
        let mut seen = vec![false; self.rows.len()];
        for &row in order {
            if std::mem::replace(seen.get_mut(row)?, true) {
                return None;
            }
        }
        if order.len() != self.rows.len() {
            return None;
        }
        let mut out = String::with_capacity(source.len());
        let mut at = 0;
        for (row, &old) in self.rows.iter().zip(order) {
            out.push_str(&source[at..row.start()]);
            out.push_str(&source[self.rows[old].start()..self.rows[old].end]);
            at = row.end;
        }
        out.push_str(&source[at..]);
        Some(out)
    }

    fn width(&self) -> usize {
        self.rows
            .iter()
            .map(|row| row.cells.len())
            .max()
            .unwrap_or(0)
    }
}

/// `source` with cells changed; of two for one cell the last counts.
pub fn set_cells(
    source: &str,
    delimiter: Option<char>,
    cells: &[(usize, usize, &str)],
) -> Result<String, SheetError> {
    let sheet = parse_ex(source, delimiter)?;
    let delimiter = Some(sheet.delimiter);
    let wanted: std::collections::BTreeMap<(usize, usize), &str> = cells
        .iter()
        .map(|&(row, column, value)| ((row, column), value))
        .collect();
    let exists = |row: usize, column: usize| {
        sheet
            .rows
            .get(row)
            .is_some_and(|row| column < row.cells.len())
    };
    let mut next = source.to_owned();
    // From the last cell back, so the ranges before it still hold.
    for (&(row, column), value) in wanted.iter().rev() {
        if exists(row, column)
            && let Some(patch) = sheet.set(source, row, column, value)
        {
            next.replace_range(patch.start..patch.end, &patch.replacement);
        }
    }
    // A new cell moves what is after it: each one is planned on the text so far.
    for (&(row, column), value) in &wanted {
        if exists(row, column) {
            continue;
        }
        if let Some(patch) = parse_ex(&next, delimiter)?.set(&next, row, column, value) {
            next.replace_range(patch.start..patch.end, &patch.replacement);
        }
    }
    Ok(next)
}

/// The one patch between two texts, None when they are alike.
pub fn between(before: &str, after: &str) -> Option<Patch> {
    if before == after {
        return None;
    }
    let mut start = before
        .bytes()
        .zip(after.bytes())
        .take_while(|(a, b)| a == b)
        .count();
    while !before.is_char_boundary(start) || !after.is_char_boundary(start) {
        start -= 1;
    }
    let mut tail = before[start..]
        .bytes()
        .rev()
        .zip(after[start..].bytes().rev())
        .take_while(|(a, b)| a == b)
        .count();
    while !before.is_char_boundary(before.len() - tail)
        || !after.is_char_boundary(after.len() - tail)
    {
        tail -= 1;
    }
    Some(Patch {
        start,
        end: before.len() - tail,
        replacement: after[start..after.len() - tail].to_owned(),
    })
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
    values_among(source, delimiter, Vec::new())
}

/// `recalculate_sheet` for a sheet whose formulas may read `others` by name.
pub fn values_among(
    source: &str,
    delimiter: Option<char>,
    others: Vec<WorkbookSheet>,
) -> Result<Vec<Vec<Option<String>>>, SheetError> {
    let table = formula_table(texts(source, delimiter)?, true);
    let values = recalculate_among(&table, others);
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

/// A formula cell as an assistant or MCP client reads it: where it is, what
/// was written and what it shows, with what to do when that is an error.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct ShownFormula {
    /// As formulas name it: the header is row 1, so the first row is `D2`.
    pub cell: String,
    pub formula: String,
    pub value: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<&'static str>,
}

/// Every formula cell of a sheet with its present value, row by row. `others`
/// are the sheets its formulas may name.
pub fn shown_formulas(
    source: &str,
    delimiter: Option<char>,
    others: Vec<WorkbookSheet>,
) -> Result<Vec<ShownFormula>, SheetError> {
    let rows = texts(source, delimiter)?;
    let table = formula_table(rows.clone(), true);
    let values = recalculate_among(&table, others);
    let body = rows.into_iter().skip(1).zip(values).enumerate();
    Ok(body
        .flat_map(|(row, (texts, values))| {
            let cells = texts.into_iter().zip(values).enumerate();
            cells
                .filter_map(|(column, (formula, value))| {
                    let value = value?;
                    let problem = match &value {
                        pkm_formula::Value::Error(error) => Some(error.about()),
                        _ => None,
                    };
                    Some(ShownFormula {
                        cell: format!("{}{}", column_letters(column), row + 2),
                        formula,
                        value: pkm_formula::render(&value, &table.format),
                        problem,
                    })
                })
                .collect::<Vec<_>>()
        })
        .collect())
}

/// The local time for `TODAY` and `NOW`; see [`pkm_formula::set_now`].
pub fn set_now(serial: f64) {
    pkm_formula::set_now(serial);
}

/// Where a program with a clock of its own reads that time from.
pub fn set_clock(clock: fn() -> f64) {
    pkm_formula::set_clock(clock);
}

/// A day as formulas count it.
pub fn day_number(year: i64, month: i64, day: i64) -> f64 {
    pkm_formula::date::serial(year, month, day)
}

/// The cells' texts, row by row.
pub fn texts(source: &str, delimiter: Option<char>) -> Result<Vec<Vec<String>>, SheetError> {
    Ok(parse_ex(source, delimiter)?
        .rows
        .into_iter()
        .map(|row| row.cells.into_iter().map(|cell| cell.value).collect())
        .collect())
}

/// The values of one sheet whose formulas may read the others by name.
fn recalculate_among(
    table: &pkm_formula::Table,
    others: Vec<WorkbookSheet>,
) -> Vec<Vec<Option<pkm_formula::Value>>> {
    let others: Vec<_> = others.into_iter().map(WorkbookSheet::table).collect();
    // One of the others may be this very sheet, by its name.
    let named: Vec<_> = std::iter::once(("", table))
        .chain(others.iter().map(|(name, table)| (name.as_str(), table)))
        .collect();
    pkm_formula::recalculate_workbook(&named).swap_remove(0)
}

/// The names of other sheets that the formulas of `rows` read, each once.
pub fn sheets_read(rows: &[Vec<String>]) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for cell in rows.iter().skip(1).flatten() {
        let Some(formula) = cell.strip_prefix('=').filter(|text| text.contains('!')) else {
            continue;
        };
        for name in pkm_formula::parser::sheets(formula) {
            if !names.iter().any(|known| known.eq_ignore_ascii_case(&name)) {
                names.push(name);
            }
        }
    }
    names
}

/// The most files one CSV file's formulas are followed into.
const FILES_READ: usize = 16;

/// The CSV files the formulas of a file read, and those they read in turn:
/// `'Costs'!B2` is `Costs.csv` beside it. `read` gives the text of one.
pub fn files_read(
    source: &str,
    mut read: impl FnMut(&str) -> Option<String>,
) -> Vec<WorkbookSheet> {
    let rows = texts(source, None).unwrap_or_default();
    let read = |name: &str| {
        Some(WorkbookSheet {
            name: name.to_owned(),
            rows: texts(&read(name)?, None).ok()?,
            formulas: true,
        })
    };
    follow_sheets(&rows, FILES_READ, read).0
}

/// The sheets that the formulas of `rows` read, and those they read in turn;
/// the name of the first that is missing is an error, for a change that keeps
/// what the formulas show.
pub fn sheets_needed(
    rows: &[Vec<String>],
    read: impl FnMut(&str) -> Option<WorkbookSheet>,
) -> Result<Vec<WorkbookSheet>, String> {
    let (found, missing) = follow_sheets(rows, usize::MAX, read);
    missing.map_or(Ok(found), Err)
}

/// The sheets found, at most `most`, and the first that was not.
fn follow_sheets(
    rows: &[Vec<String>],
    most: usize,
    mut read: impl FnMut(&str) -> Option<WorkbookSheet>,
) -> (Vec<WorkbookSheet>, Option<String>) {
    let mut found: Vec<WorkbookSheet> = Vec::new();
    let mut missing = None;
    let mut wanted = sheets_read(rows);
    let mut asked = 0;
    while asked < wanted.len() && found.len() < most {
        let name = wanted[asked].clone();
        asked += 1;
        let Some(sheet) = read(&name) else {
            missing.get_or_insert(name);
            continue;
        };
        if sheet.formulas {
            for next in sheets_read(&sheet.rows) {
                if !wanted.iter().any(|known| known.eq_ignore_ascii_case(&next)) {
                    wanted.push(next);
                }
            }
        }
        found.push(sheet);
    }
    (found, missing)
}

/// `A`, `B`, … `Z`, `AA` for a column counted from 0.
fn column_letters(column: usize) -> String {
    let mut letters = String::new();
    let mut left = column + 1;
    while left > 0 {
        left -= 1;
        letters.insert(0, char::from(b'A' + (left % 26) as u8));
        left /= 26;
    }
    letters
}

/// What a formula may contain, from the engine's own list of functions.
pub fn formula_help() -> String {
    pkm_formula::functions::help()
}

/// Refuses the text of a cell below the header when it is a formula that
/// cannot work whatever the sheet holds, in words that say what to write.
pub fn check_cell(value: &str) -> Result<(), String> {
    match value.strip_prefix('=') {
        Some(formula) => pkm_formula::functions::check(formula.trim())
            .map_err(|problem| format!("{value} cannot be used. {problem}")),
        None => Ok(()),
    }
}

/// `check_cell` for the apps: what is wrong as a JSON string, or `null`.
pub fn check_cell_json(value: &str) -> String {
    serde_json::json!(check_cell(value).err()).to_string()
}

/// One named sheet: a table of a note, or a CSV file.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
pub struct WorkbookSheet {
    pub name: String,
    pub rows: Vec<Vec<String>>,
    /// Whether `=` begins a formula, as in CSV; not in a Markdown table.
    pub formulas: bool,
}

impl WorkbookSheet {
    pub(crate) fn table(self) -> (String, pkm_formula::Table) {
        (self.name, formula_table(self.rows, self.formulas))
    }
}

/// Recalculates a whole note workbook using the same evaluator as standalone sheets.
pub fn workbook_formulas_json(workbook: Vec<WorkbookSheet>) -> String {
    let tables: Vec<_> = workbook.into_iter().map(WorkbookSheet::table).collect();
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
    fn a_row_edit_keeps_a_neighbour_that_spans_lines() {
        let source = "a,b\n1,\"two\nlines\"\n3,4\n";
        let sheet = parse(source).unwrap();
        let before = apply(source, &sheet.insert_row(source, 1, &["x", "y"]).unwrap());
        assert_eq!(before, "a,b\nx,y\n1,\"two\nlines\"\n3,4\n");
        let gone = apply(source, &sheet.delete_row(source, 1).unwrap());
        assert_eq!(gone, "a,b\n3,4\n");
    }

    #[test]
    fn many_cells_are_one_change_and_keep_the_rest() {
        let source = "a;\"b\"\r\n1;2";
        assert_eq!(
            set_cells(
                source,
                None,
                &[(1, 0, "x;y"), (3, 1, "new"), (0, 0, "A"), (1, 3, "far")]
            )
            .unwrap(),
            "A;\"b\"\r\n\"x;y\";2;;far\r\n\r\n;new\r\n"
        );
        assert_eq!(
            set_cells(source, None, &[(1, 0, "3"), (1, 0, "1")]).unwrap(),
            source
        );
        assert_eq!(between(source, source), None);
        let patch = between("aéb", "aèb").unwrap();
        assert_eq!(
            (patch.start, patch.end, patch.replacement.as_str()),
            (1, 3, "è")
        );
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

    #[test]
    fn the_delimiter_is_found_past_a_quoted_line_break() {
        assert_eq!(detect("\"a\nb\";Qty\r\n1;2\r\n"), ';');
        assert_eq!(detect("\u{feff}\"a\n, b\"\tQty\n1\t2\n"), '\t');
        assert_eq!(detect("\"say \"\"a\nb\"\"\";Qty;c\n1,2,3,4\n"), ';');
        // A quote inside a word, or one never closed, opens nothing.
        assert_eq!(detect("5\" pipe;Qty\na,b,c\n"), ';');
        assert_eq!(detect("\"pipe;Qty\na,b,c,d\n"), ';');
        let source = "\"a\nb\";Qty\r\n1;2\r\n";
        let text = parse(source).unwrap().insert_column(source, 1);
        assert_eq!(text, "\"a\nb\";;Qty\r\n1;;2\r\n");
    }
}
