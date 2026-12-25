//! CSV and TSV fenced blocks inside a note.
//!
//! The note stays an ordinary Markdown file: Obsidian sees a code block,
//! the app sees the same grid as a `.csv` attachment. A block's body is
//! edited by shifting the shared `sheet` byte patches into note coordinates;
//! only the edited cell bytes change, never the fence, frontmatter, comments
//! or line endings.

use std::ops::Range;

use serde::Deserialize;

use pkm_formula::rewrite::{Axis, AxisEdit, rewrite_elsewhere, rewrite_formula};
use pkm_syntax::unit::{Inline, UnitReader};

use crate::blocks::BlockKind;
use crate::sheet::{self, Patch, SheetError, WorkbookSheet};

/// Why a block operation could not be planned.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CsvBlockError {
    /// There is no `csv`/`tsv` fence at this index.
    NotFound { index: usize },
    /// The body is not CSV (an unclosed quote).
    InvalidSheet(String),
    /// The new value would close the fence or end the block.
    UnsafeReplacement,
    /// A formula reads this sheet, which cannot be read, and the change would
    /// keep what the formula shows.
    MissingSheet(String),
    /// Formulas of this CSV file (none: one this client may not see) point at
    /// cells that the change would move.
    ReadElsewhere(Option<String>),
}

impl From<SheetError> for CsvBlockError {
    fn from(error: SheetError) -> Self {
        Self::InvalidSheet(error.to_string())
    }
}

impl std::fmt::Display for CsvBlockError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound { index } => write!(formatter, "there is no CSV block at index {index}"),
            Self::InvalidSheet(error) => write!(formatter, "{error}"),
            Self::UnsafeReplacement => formatter.write_str("that value would end the CSV block"),
            Self::MissingSheet(name) => write!(
                formatter,
                "A formula reads “{name}”, which cannot be read, so its value is not known. Nothing was changed."
            ),
            Self::ReadElsewhere(Some(name)) => write!(
                formatter,
                "Formulas in {name} read cells that would move, and would then read the wrong ones. Nothing was changed. Change those formulas first."
            ),
            Self::ReadElsewhere(None) => formatter.write_str(
                "Formulas in another CSV file of this folder read cells that would move. Nothing was changed.",
            ),
        }
    }
}

impl CsvBlockError {
    /// The short code hosts and MCP report.
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotFound { .. } => "csv_block_not_found",
            Self::InvalidSheet(_) => "invalid_sheet",
            Self::UnsafeReplacement => "unsafe_replacement",
            Self::MissingSheet(_) => "sheet_unreadable",
            Self::ReadElsewhere(_) => "read_elsewhere",
        }
    }
}

/// One `csv`/`tsv` fence: its full range, its body, and how to read it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsvBlock {
    pub index: usize,
    /// The opening fence through the closing fence (or the note end).
    pub range: Range<usize>,
    /// The CSV text between the fences.
    pub body: Range<usize>,
    /// `csv` or `tsv`, lower-cased.
    pub info: String,
    pub delimiter: char,
    pub fence_len: usize,
    pub eol: &'static str,
}

/// `(line start, line end without ending, next line start)` at `offset`.
fn line(source: &str, offset: usize) -> (usize, usize, usize) {
    if offset >= source.len() {
        return (source.len(), source.len(), source.len() + 1);
    }
    let bytes = source.as_bytes();
    let mut end = offset;
    while end < bytes.len() && bytes[end] != b'\n' {
        end += 1;
    }
    let text_end = if end > offset && bytes[end - 1] == b'\r' {
        end - 1
    } else {
        end
    };
    let next = if end < bytes.len() {
        end + 1
    } else {
        bytes.len()
    };
    (offset, text_end, next)
}

/// The fence marker length and info string of an opening line.
fn opening(text: &str) -> Option<(usize, &str)> {
    let text = text.trim_end_matches([' ', '\t']);
    let indent = text.len() - text.trim_start_matches(' ').len();
    if indent > 3 {
        return None;
    }
    let rest = &text[indent..];
    let marker = rest.chars().next()?;
    if marker != '`' && marker != '~' {
        return None;
    }
    let count = rest.chars().take_while(|&c| c == marker).count();
    if count < 3 {
        return None;
    }
    let info = rest[count..].trim();
    if info.contains(marker) || !info.is_empty() && !info.chars().all(|c| c.is_ascii_alphanumeric())
    {
        return None;
    }
    Some((count, info))
}

/// Whether `text` is a closing line for a fence of `marker` characters.
fn is_closing(text: &str, marker: char, len: usize) -> bool {
    let text = text.trim();
    let mut chars = text.chars();
    let first = chars.next();
    first == Some(marker)
        && chars.take_while(|&c| c == marker).count() + 1 >= len
        && text.chars().all(|c| c == marker)
}

/// Every `csv`/`tsv` fence of `source`, in order.
pub fn blocks(source: &str) -> Vec<CsvBlock> {
    let mut out = Vec::new();
    let mut offset = 0;
    while offset < source.len() {
        let (start, end, next) = line(source, offset);
        if let Some((fence_len, info)) = opening(&source[start..end]) {
            let info = info.to_ascii_lowercase();
            let delimiter = match info.as_str() {
                "csv" => Some(','),
                "tsv" => Some('\t'),
                _ => None,
            };
            if let Some(delimiter) = delimiter {
                let marker = opening(&source[start..end])
                    .map(|_| {
                        let text = source[start..end].trim_end_matches([' ', '\t']);
                        let indent = text.len() - text.trim_start_matches(' ').len();
                        text[indent..].chars().next().unwrap_or('`')
                    })
                    .unwrap_or('`');
                let mut cursor = next;
                let mut body_end = source.len();
                let mut block_end = source.len();
                while cursor < source.len() {
                    let (line_start, line_end, line_next) = line(source, cursor);
                    if is_closing(&source[line_start..line_end], marker, fence_len) {
                        body_end = line_start;
                        block_end = line_next.min(source.len());
                        break;
                    }
                    cursor = line_next;
                }
                let eol = if source[start..end].contains('\r') {
                    "\r\n"
                } else {
                    "\n"
                };
                out.push(CsvBlock {
                    index: out.len(),
                    range: start..block_end,
                    body: next.min(source.len())..body_end,
                    info,
                    delimiter,
                    fence_len,
                    eol,
                });
                offset = block_end.max(next);
                continue;
            }
        }
        offset = next;
    }
    out
}

/// One block by index.
pub fn at(source: &str, index: usize) -> Result<CsvBlock, CsvBlockError> {
    blocks(source)
        .into_iter()
        .nth(index)
        .ok_or(CsvBlockError::NotFound { index })
}

/// One table of a note as formulas name it: by the heading above it, or
/// `Table 2` when two share it or there is none.
struct NoteSheet {
    name: String,
    /// The number of its CSV block; none for a Markdown table.
    block: Option<usize>,
    range: Range<usize>,
}

fn plain(nodes: &[Inline]) -> String {
    nodes
        .iter()
        .map(|node| match node {
            Inline::Text { text, .. } | Inline::Code { text, .. } => text.clone(),
            Inline::Strong { children, .. }
            | Inline::Em { children, .. }
            | Inline::Del { children, .. }
            | Inline::Mark { children, .. }
            | Inline::Link { children, .. } => plain(children),
            _ => String::new(),
        })
        .collect()
}

/// The tables of a note in order, named as the app's sheet tabs are
/// (`workbookSheets` in `grid-workbook.ts`; one fixture tests both).
fn note_sheets(source: &str) -> Vec<NoteSheet> {
    let tree = pkm_syntax::parse(source);
    let reader = UnitReader::new(source, &tree);
    let fences = blocks(source);
    let mut heading = String::new();
    let mut sheets = Vec::new();
    for unit in crate::blocks::blocks(source) {
        let block = match unit.kind {
            BlockKind::Heading => {
                let text = plain(&reader.data(unit.content_start..unit.content_end).inline);
                text.trim().clone_into(&mut heading);
                continue;
            }
            BlockKind::Table => None,
            BlockKind::Fence => match fences.iter().find(|one| one.range.start == unit.start) {
                Some(block) => Some(block.index),
                None => continue,
            },
            _ => continue,
        };
        sheets.push(NoteSheet {
            name: heading.clone(),
            block,
            range: unit.start..unit.end,
        });
    }
    let numbered = |index: usize| format!("Table {}", index + 1);
    let keys: Vec<String> = sheets
        .iter()
        .map(|sheet| sheet.name.to_lowercase())
        .collect();
    let taken = |key: &str| (0..keys.len()).find(|&at| numbered(at).to_lowercase() == key);
    for (index, sheet) in sheets.iter_mut().enumerate() {
        let key = &keys[index];
        let alone = keys.iter().filter(|other| *other == key).count() == 1;
        if key.is_empty() || !alone || taken(key).is_some_and(|at| at != index) {
            sheet.name = numbered(index);
        }
    }
    sheets
}

/// The tables of a note that the formulas of a block may read by name; none
/// when no formula names one.
pub fn sheets_beside(source: &str, block: &CsvBlock) -> Vec<WorkbookSheet> {
    let body = &source[block.body.clone()];
    let reads = sheet::texts(body, Some(block.delimiter))
        .is_ok_and(|rows| !sheet::sheets_read(&rows).is_empty());
    if !reads {
        return Vec::new();
    }
    let blocks = blocks(source);
    note_sheets(source)
        .into_iter()
        .filter_map(|sheet| {
            let rows = match sheet.block {
                Some(index) => {
                    let block = &blocks[index];
                    sheet::texts(&source[block.body.clone()], Some(block.delimiter)).ok()?
                }
                None => {
                    let csv = crate::table::table_to_csv(source, sheet.range).ok()?;
                    sheet::texts(&csv, Some(',')).ok()?
                }
            };
            Some(WorkbookSheet {
                name: sheet.name,
                rows,
                formulas: sheet.block.is_some(),
            })
        })
        .collect()
}

/// The tables that the formulas of a block need, or the one that is missing.
fn needed_beside(source: &str, block: &CsvBlock) -> Result<Vec<WorkbookSheet>, CsvBlockError> {
    let rows = sheet::texts(&source[block.body.clone()], Some(block.delimiter))?;
    let sheets = sheets_beside(source, block);
    sheet::sheets_needed(&rows, |name| {
        let name = name.to_lowercase();
        let found = sheets.iter().find(|one| one.name.to_lowercase() == name);
        found.cloned()
    })
    .map_err(CsvBlockError::MissingSheet)
}

/// The CSV files in the folder of a CSV file: its formulas may read them, and
/// theirs may read it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize, serde::Serialize)]
pub struct Beside {
    /// The file that is edited, `Costs.csv`.
    pub name: String,
    pub files: Vec<BesideFile>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize, serde::Serialize)]
pub struct BesideFile {
    pub name: String,
    /// None when it could not be read.
    pub source: Option<String>,
    /// This client may not read it: its values and its name are not told.
    #[serde(default)]
    pub hidden: bool,
}

/// A CSV file's name as formulas have it.
fn formula_name(file: &str) -> &str {
    match file
        .len()
        .checked_sub(4)
        .and_then(|at| file.split_at_checked(at))
    {
        Some((stem, end)) if end.eq_ignore_ascii_case(".csv") => stem,
        _ => file,
    }
}

impl Beside {
    /// The files that the formulas of `rows` need, or the one that is missing.
    fn needed(&self, rows: &[Vec<String>]) -> Result<Vec<WorkbookSheet>, CsvBlockError> {
        let own = formula_name(&self.name);
        sheet::sheets_needed(rows, |name| {
            let rows = if name.eq_ignore_ascii_case(own) {
                rows.to_vec()
            } else {
                let is = |file: &&BesideFile| !file.hidden && formula_name(&file.name) == name;
                let file = self.files.iter().find(is)?;
                sheet::texts(file.source.as_deref()?, None).ok()?
            };
            Some(WorkbookSheet {
                name: name.to_owned(),
                rows,
                formulas: true,
            })
        })
        .map_err(CsvBlockError::MissingSheet)
    }

    /// Refuses a move of lines that a formula of another file would not follow.
    /// `last`: the last line goes, which only takes away what reads it alone.
    fn check(&self, moved: Option<&(Moved, Axis)>, last: bool) -> Result<(), CsvBlockError> {
        let gone = |formula: &str| formula.matches("#REF!").count();
        let own = formula_name(&self.name);
        for file in &self.files {
            let safe = file.source.as_deref().is_some_and(|text| {
                if !text.contains('!') {
                    return true;
                }
                let Ok(sheet) = sheet::parse_ex(text, None) else {
                    // Its formulas do not work now, and would be wrong once it is mended.
                    return false;
                };
                let mut formulas = sheet.rows.iter().skip(1).flat_map(|row| &row.cells);
                !formulas.any(|cell| {
                    let Some(formula) = cell.value.strip_prefix('=') else {
                        return false;
                    };
                    match moved {
                        Some((moved, axis)) => {
                            let next = rewrite_elsewhere(formula, own, moved.edit(), *axis);
                            if last {
                                gone(&next) > gone(formula)
                            } else {
                                next != formula
                            }
                        }
                        None => pkm_formula::parser::sheets(formula)
                            .iter()
                            .any(|name| name.to_lowercase() == own.to_lowercase()),
                    }
                })
            });
            if !safe {
                let name = (!file.hidden).then(|| file.name.clone());
                return Err(CsvBlockError::ReadElsewhere(name));
            }
        }
        Ok(())
    }
}

/// A block as one JSON object for apps: its range, info, delimiter, grid
/// and display values (formula values are shown, never written).
pub fn csv_block_json(source: &str, index: usize) -> Result<String, CsvBlockError> {
    let block = at(source, index)?;
    let body = &source[block.body.clone()];
    let grid: serde_json::Value =
        serde_json::from_str(&sheet::sheet_json_ex(body, Some(block.delimiter)))
            .unwrap_or(serde_json::Value::Null);
    let values = sheet::values_among(body, Some(block.delimiter), sheets_beside(source, &block));
    let values = values.map_or(serde_json::Value::Null, |values| serde_json::json!(values));
    Ok(serde_json::json!({
        "start_byte": block.range.start,
        "end_byte": block.range.end,
        "info": block.info,
        "delimiter": block.delimiter.to_string(),
        "grid": grid,
        "values": values,
    })
    .to_string())
}

/// One edit of a CSV block. Row indices include the header at row 0.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum CsvBlockEdit {
    SetCell {
        row: usize,
        column: usize,
        value: String,
    },
    InsertRow {
        row: usize,
        values: Vec<String>,
    },
    DeleteRow {
        row: usize,
    },
    /// Many cells as one edit, such as a paste or a moved selection.
    SetCells {
        cells: Vec<CellValue>,
    },
    /// A new column with its name and cells, top to bottom; empty without them.
    InsertColumn {
        column: usize,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        header: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        values: Vec<String>,
    },
    DeleteColumn {
        column: usize,
    },
    MoveRow {
        from: usize,
        to: usize,
    },
    MoveColumn {
        from: usize,
        to: usize,
    },
    /// The old index of each row in its new place; row 0 stays.
    SortRows {
        order: Vec<usize>,
    },
    /// Rows by what a column shows, a formula by its value; empty cells last.
    Sort {
        column: usize,
        #[serde(default)]
        descending: bool,
        /// How many rows at the end stay where they are, such as a total.
        #[serde(default)]
        keep_last: usize,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct CellValue {
    pub row: usize,
    pub column: usize,
    pub value: String,
}

/// Which lines an edit moved.
enum Moved {
    Insert(u32),
    Delete(u32),
    Move {
        from: u32,
        to: u32,
    },
    /// The new place of each row.
    Sort(Vec<u32>),
}

impl Moved {
    fn edit(&self) -> AxisEdit<'_> {
        match self {
            Self::Insert(at) => AxisEdit::Insert(*at),
            Self::Delete(at) => AxisEdit::Delete(*at),
            Self::Move { from, to } => AxisEdit::Move {
                from: *from,
                to: *to,
            },
            Self::Sort(places) => AxisEdit::Permute(places),
        }
    }
}

/// `next` with the references in its formulas following their cells, as a
/// spreadsheet does. `fresh` is a row this edit wrote: its formulas are new.
/// Row 0 holds names, never formulas.
fn follow_cells(
    next: &str,
    delimiter: char,
    fresh: Option<usize>,
    follow: impl Fn(&str) -> String,
) -> Result<String, SheetError> {
    let changed: Vec<(usize, usize, String)> = sheet::parse_ex(next, Some(delimiter))?
        .rows
        .iter()
        .enumerate()
        .skip(1)
        .filter(|&(row, _)| Some(row) != fresh)
        .flat_map(|(row, record)| {
            let follow = &follow;
            record
                .cells
                .iter()
                .enumerate()
                .filter_map(move |(column, cell)| {
                    let formula = cell.value.strip_prefix('=')?;
                    let rewritten = follow(formula);
                    (rewritten != formula).then(|| (row, column, format!("={rewritten}")))
                })
        })
        .collect();
    let cells: Vec<(usize, usize, &str)> = changed
        .iter()
        .map(|(row, column, value)| (*row, *column, value.as_str()))
        .collect();
    sheet::set_cells(next, Some(delimiter), &cells)
}

/// The old index of each row once the rows are sorted by what `column` shows.
fn sorted_order(
    sheet: &sheet::Sheet,
    text: &str,
    column: usize,
    descending: bool,
    keep_last: usize,
    others: &Others,
) -> Result<Vec<usize>, CsvBlockError> {
    let mut cells = sheet
        .rows
        .iter()
        .skip(1)
        .filter_map(|row| row.cells.get(column));
    let values = if cells.any(|cell| cell.value.starts_with('=')) {
        let others = others(&sheet::texts(text, Some(sheet.delimiter))?)?;
        sheet::values_among(text, Some(sheet.delimiter), others)?
    } else {
        Vec::new()
    };
    let shown: Vec<&str> = sheet
        .rows
        .iter()
        .enumerate()
        .map(|(row, record)| {
            let value = values
                .get(row)
                .and_then(|cells| cells.get(column)?.as_deref());
            let written = record.cells.get(column).map(|cell| cell.value.as_str());
            value.or(written).unwrap_or_default()
        })
        .collect();
    let format = pkm_formula::number::infer(shown.iter().skip(1).copied());
    let keys: Vec<_> = shown
        .iter()
        .map(|text| crate::table::text_sort_key(text, &format))
        .collect();
    let mut order: Vec<usize> = (0..shown.len()).collect();
    let end = shown.len().saturating_sub(keep_last);
    if let Some(body) = order.get_mut(1..end) {
        body.sort_by(|&a, &b| crate::table::compare_keys(&keys[a], &keys[b], descending));
    }
    Ok(order)
}

/// Gives the sheets that the formulas of some rows need.
type Others<'a> = dyn Fn(&[Vec<String>]) -> Result<Vec<WorkbookSheet>, CsvBlockError> + 'a;

/// Plans one edit of CSV text of its own; its delimiter is detected. None when
/// nothing changes. References in formulas follow the cells that rows and
/// columns move. For a file in a vault, [`edit_file`] knows those beside it.
pub fn edit_text(
    text: &str,
    delimiter: Option<char>,
    edit: &CsvBlockEdit,
) -> Result<Option<Patch>, CsvBlockError> {
    let others = |rows: &[Vec<String>]| Beside::default().needed(rows);
    plan(text, delimiter, edit, &others).map(|(patch, _)| patch)
}

/// [`edit_text`] for a file among others. An edit that moves cells which a
/// formula of another file reads is refused: that file would have to change
/// with this one, and an Undo of this one would not take that back.
pub fn edit_file(
    text: &str,
    edit: &CsvBlockEdit,
    beside: &Beside,
) -> Result<Option<Patch>, CsvBlockError> {
    let (patch, moved) = plan(text, None, edit, &|rows| beside.needed(rows))?;
    if patch.is_none() {
        return Ok(None);
    }
    // Lines added after the last one move nothing that stands in the file.
    let sheet = sheet::parse_ex(text, None)?;
    let moves = match edit {
        CsvBlockEdit::SetCell { .. } | CsvBlockEdit::SetCells { .. } => false,
        CsvBlockEdit::InsertRow { row, .. } => *row < sheet.rows.len(),
        CsvBlockEdit::InsertColumn { column, .. } => {
            sheet.rows.iter().any(|row| *column < row.cells.len())
        }
        _ => true,
    };
    let last = match edit {
        CsvBlockEdit::DeleteRow { row } => *row > 0 && row + 1 == sheet.rows.len(),
        CsvBlockEdit::DeleteColumn { column } => {
            sheet.rows.iter().all(|row| column + 1 >= row.cells.len())
        }
        _ => false,
    };
    if moves {
        beside.check(moved.as_ref(), last)?;
    }
    Ok(patch)
}

/// The patch of an edit, and the lines it moved, for the formulas of others.
type Planned = (Option<Patch>, Option<(Moved, Axis)>);

fn plan(
    text: &str,
    delimiter: Option<char>,
    edit: &CsvBlockEdit,
    others: &Others,
) -> Result<Planned, CsvBlockError> {
    let sheet = sheet::parse_ex(text, delimiter)?;
    let delimiter = sheet.delimiter;
    let line = |index: usize| u32::try_from(index).unwrap_or(u32::MAX);
    // Rows count from the first one under the names.
    let applied = |patch: Patch| {
        let mut next = text.to_owned();
        next.replace_range(patch.start..patch.end, &patch.replacement);
        next
    };
    let (next, change, axis, fresh) = match edit {
        CsvBlockEdit::SetCell { row, column, value } => {
            return Ok((sheet.set(text, *row, *column, value), None));
        }
        CsvBlockEdit::SetCells { cells } => {
            let cells: Vec<(usize, usize, &str)> = cells
                .iter()
                .map(|cell| (cell.row, cell.column, cell.value.as_str()))
                .collect();
            let next = sheet::set_cells(text, Some(delimiter), &cells)?;
            return Ok((sheet::between(text, &next), None));
        }
        CsvBlockEdit::InsertRow { row, values } => {
            let values: Vec<&str> = values.iter().map(String::as_str).collect();
            let Some(patch) = sheet.insert_row(text, *row, &values) else {
                return Ok((None, None));
            };
            let at = Moved::Insert(line(row.saturating_sub(1)));
            (Some(applied(patch)), at, Axis::Row, Some(*row))
        }
        CsvBlockEdit::DeleteRow { row } => {
            let Some(patch) = sheet.delete_row(text, *row) else {
                return Ok((None, None));
            };
            if *row == 0 {
                return Ok((Some(patch), None));
            }
            let at = Moved::Delete(line(row - 1));
            (Some(applied(patch)), at, Axis::Row, None)
        }
        CsvBlockEdit::InsertColumn {
            column,
            header,
            values,
        } => {
            let next = sheet.insert_column(text, *column);
            let at = Moved::Insert(line(*column));
            let next = follow_cells(&next, delimiter, None, |formula| {
                rewrite_formula(formula, at.edit(), Axis::Column)
            })?;
            let cells: Vec<(usize, usize, &str)> = std::iter::once(header)
                .chain(values)
                .enumerate()
                .filter(|(_, value)| !value.is_empty())
                .map(|(row, value)| (row, *column, value.as_str()))
                .collect();
            let next = sheet::set_cells(&next, Some(delimiter), &cells)?;
            return Ok((sheet::between(text, &next), Some((at, Axis::Column))));
        }
        CsvBlockEdit::DeleteColumn { column } => (
            sheet.delete_column(text, *column),
            Moved::Delete(line(*column)),
            Axis::Column,
            None,
        ),
        CsvBlockEdit::MoveColumn { from, to } => (
            sheet.move_column(text, *from, *to),
            Moved::Move {
                from: line(*from),
                to: line(*to),
            },
            Axis::Column,
            None,
        ),
        CsvBlockEdit::MoveRow { from, to } => {
            if *from == 0 || *to == 0 || *from >= sheet.rows.len() || *to >= sheet.rows.len() {
                return Ok((None, None));
            }
            let mut order: Vec<usize> = (0..sheet.rows.len()).collect();
            let moved = order.remove(*from);
            order.insert(*to, moved);
            let change = Moved::Move {
                from: line(from - 1),
                to: line(to - 1),
            };
            (sheet.reorder(text, &order), change, Axis::Row, None)
        }
        CsvBlockEdit::Sort {
            column,
            descending,
            keep_last,
        } => {
            let order = sorted_order(&sheet, text, *column, *descending, *keep_last, others)?;
            return plan(
                text,
                Some(delimiter),
                &CsvBlockEdit::SortRows { order },
                others,
            );
        }
        CsvBlockEdit::SortRows { order } => {
            let (Some(0), Some(next)) = (order.first(), sheet.reorder(text, order)) else {
                return Ok((None, None));
            };
            let mut places = vec![0; order.len() - 1];
            for (new, &old) in order.iter().enumerate().skip(1) {
                places[old - 1] = line(new - 1);
            }
            (Some(next), Moved::Sort(places), Axis::Row, None)
        }
    };
    let Some(next) = next else {
        return Ok((None, None));
    };
    let next = follow_cells(&next, delimiter, fresh, |formula| {
        rewrite_formula(formula, change.edit(), axis)
    })?;
    Ok((sheet::between(text, &next), Some((change, axis))))
}

/// The formulas of the note's other blocks after lines of the block named
/// `name` moved, as patches; the text stands as it did before the edit.
fn elsewhere(source: &str, index: usize, moved: &Moved, axis: Axis) -> Vec<Patch> {
    let blocks = blocks(source);
    let named =
        |block: &&CsvBlock| block.index != index && source[block.body.clone()].contains('!');
    if !blocks.iter().any(|block| named(&block)) {
        return Vec::new();
    }
    let Some(NoteSheet { name, .. }) = note_sheets(source)
        .into_iter()
        .find(|sheet| sheet.block == Some(index))
    else {
        return Vec::new();
    };
    blocks
        .iter()
        .filter(named)
        .filter_map(|block| {
            let body = &source[block.body.clone()];
            let next = follow_cells(body, block.delimiter, None, |formula| {
                rewrite_elsewhere(formula, &name, moved.edit(), axis)
            })
            .ok()?;
            let patch = sheet::between(body, &next)?;
            Some(Patch {
                start: block.body.start + patch.start,
                end: block.body.start + patch.end,
                replacement: patch.replacement,
            })
        })
        .collect()
}

/// Plans one edit inside a block as a note-level byte patch. `None` when
/// nothing changes. Formulas of the note's other blocks that read this one
/// follow its rows and columns too; the patch then reaches as far as they do.
/// The replacement is refused when it would introduce a
/// line that closes the fence.
pub fn edit(
    source: &str,
    index: usize,
    edit: &CsvBlockEdit,
) -> Result<Option<Patch>, CsvBlockError> {
    let block = at(source, index)?;
    let body = &source[block.body.clone()];
    let (patch, moved) = plan(body, Some(block.delimiter), edit, &|_| {
        needed_beside(source, &block)
    })?;
    let Some(patch) = patch else {
        return Ok(None);
    };
    if patch.start > body.len()
        || patch.end > body.len()
        || patch.start > patch.end
        || !body.is_char_boundary(patch.start)
        || !body.is_char_boundary(patch.end)
    {
        return Err(CsvBlockError::UnsafeReplacement);
    }
    let next = format!(
        "{}{}{}",
        &body[..patch.start],
        patch.replacement,
        &body[patch.end..]
    );
    let marker = source[block.range.start..]
        .trim_start_matches(' ')
        .chars()
        .next()
        .unwrap_or('`');
    let mut cursor = 0;
    while cursor < next.len() {
        let (start, end, after) = line(&next, cursor);
        if is_closing(&next[start..end], marker, block.fence_len) {
            return Err(CsvBlockError::UnsafeReplacement);
        }
        cursor = after;
    }
    let patch = Patch {
        start: block.body.start + patch.start,
        end: block.body.start + patch.end,
        replacement: patch.replacement,
    };
    let mut patches = moved.map_or_else(Vec::new, |(moved, axis)| {
        elsewhere(source, index, &moved, axis)
    });
    if patches.is_empty() {
        return Ok(Some(patch));
    }
    patches.push(patch);
    patches.sort_by_key(|patch| std::cmp::Reverse(patch.start));
    let mut next = source.to_owned();
    for patch in &patches {
        next.replace_range(patch.start..patch.end, &patch.replacement);
    }
    Ok(sheet::between(source, &next))
}

/// `edit` as JSON: a byte patch, `null`, or `{"error"}`. Without an index the
/// source is a CSV file, and `beside` those in its folder.
pub fn edit_json(
    source: &str,
    index: Option<usize>,
    request: &str,
    beside: Option<&Beside>,
) -> String {
    let request_edit: CsvBlockEdit = match serde_json::from_str(request) {
        Ok(edit) => edit,
        Err(_) => return "{\"error\":\"invalid_request\"}".to_owned(),
    };
    let planned = match index {
        Some(index) => edit(source, index, &request_edit),
        None => match beside {
            Some(beside) => edit_file(source, &request_edit, beside),
            None => edit_text(source, None, &request_edit),
        },
    };
    match planned {
        Ok(Some(patch)) => {
            let value = serde_json::json!({
                "start_byte": patch.start,
                "end_byte": patch.end,
                "replacement": patch.replacement,
            });
            value.to_string()
        }
        Ok(None) => "null".to_owned(),
        Err(error) => serde_json::json!({ "error": error.to_string() }).to_string(),
    }
}

/// Wraps a Markdown table's CSV in a fence as one note-level patch.
pub fn table_to_block(source: &str, start: usize, end: usize, info: &str) -> Result<Patch, String> {
    let info = info.to_ascii_lowercase();
    if info != "csv" && info != "tsv" {
        return Err("the block must be csv or tsv".to_owned());
    }
    let csv = crate::table::table_to_csv(source, start..end).map_err(|error| error.to_string())?;
    let note_eol = if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    Ok(Patch {
        start,
        end,
        replacement: format!("```{info}{note_eol}{csv}```{note_eol}"),
    })
}

/// Replaces a block with a Markdown table of its shown values, dropping
/// formulas, as one note-level patch. Refused when a table that they read is
/// missing: the values are all that stays of them.
pub fn block_to_table(source: &str, index: usize) -> Result<Patch, CsvBlockError> {
    let block = at(source, index)?;
    let body = &source[block.body.clone()];
    let others = needed_beside(source, &block)?;
    let markdown = crate::table::csv_to_markdown_table(body, Some(block.delimiter), others)?;
    Ok(Patch {
        start: block.range.start,
        end: block.range.end,
        replacement: markdown,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOTE: &str = "---\ntitle: Pump\n---\nLook: [[Parts.csv]] and %% note %%\n\n```csv\nname,qty\r\nPump,\"=2*3\"\r\nValve,%% plain %% text\r\n```\n\nEnd.\n";

    fn body(note: &str, patch: &Patch) -> String {
        format!(
            "{}{}{}",
            &note[..patch.start],
            patch.replacement,
            &note[patch.end..]
        )
    }

    #[test]
    fn finds_only_csv_and_tsv_fences() {
        let found = blocks(NOTE);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0].index, 0);
        assert_eq!(found[0].info, "csv");
        assert_eq!(found[0].delimiter, ',');
        assert_eq!(
            &NOTE[found[0].body.clone()],
            "name,qty\r\nPump,\"=2*3\"\r\nValve,%% plain %% text\r\n"
        );
        assert!(found[0].range.start < found[0].body.start);
        assert!(found[0].range.end > found[0].body.end);
        let mixed = "```python\nprint(1)\n```\n  ```TSV\nA\tB\n```\n~~~csv\nx,y\n~~~\n";
        let mixed_blocks = blocks(mixed);
        assert_eq!(
            mixed_blocks
                .iter()
                .map(|b| b.info.as_str())
                .collect::<Vec<_>>(),
            ["tsv", "csv"]
        );
        assert_eq!(mixed_blocks[0].delimiter, '\t');
    }

    #[test]
    fn a_cell_patch_touches_only_the_cell_bytes() {
        let patch = edit(
            NOTE,
            0,
            &CsvBlockEdit::SetCell {
                row: 1,
                column: 0,
                value: "Motor".to_owned(),
            },
        )
        .unwrap()
        .unwrap();
        assert_eq!(patch.replacement, "Motor");
        assert_eq!(body(NOTE, &patch), NOTE.replace("Pump,", "Motor,"));
        assert!(body(NOTE, &patch).contains("%% note %%"));
        assert!(body(NOTE, &patch).contains("[[Parts.csv]]"));
    }

    #[test]
    fn formula_values_are_shown_not_written() {
        let json = csv_block_json(NOTE, 0).unwrap();
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["values"][1][1], "6");
        let after = body(
            NOTE,
            &edit(
                NOTE,
                0,
                &CsvBlockEdit::SetCell {
                    row: 1,
                    column: 0,
                    value: "Motor".to_owned(),
                },
            )
            .unwrap()
            .unwrap(),
        );
        assert!(after.contains("\"=2*3\""), "the formula text stays");
        assert!(!after.contains("6,%%"), "the computed value is not written");
    }

    #[test]
    fn row_edits_keep_every_other_byte() {
        let inserted = edit(
            NOTE,
            0,
            &CsvBlockEdit::InsertRow {
                row: 2,
                values: vec!["Fan".into(), "=A2+1".into()],
            },
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            body(NOTE, &inserted),
            NOTE.replace(
                "Valve,%% plain %% text\r\n",
                "Fan,=A2+1\r\nValve,%% plain %% text\r\n"
            )
        );
        let deleted = edit(NOTE, 0, &CsvBlockEdit::DeleteRow { row: 1 })
            .unwrap()
            .unwrap();
        assert_eq!(body(NOTE, &deleted), NOTE.replace("Pump,\"=2*3\"\r\n", ""));
    }

    fn after(text: &str, change: &CsvBlockEdit) -> String {
        edit_text(text, None, change)
            .unwrap()
            .map_or_else(|| text.to_owned(), |patch| body(text, &patch))
    }

    #[test]
    fn formulas_follow_their_cells_when_rows_and_columns_move() {
        let csv = "Item;\"Qty\";Sum\r\nPump;2;=B2*10\r\nFan;3;=SUM(B2:B3)\r\n";
        let insert = CsvBlockEdit::InsertRow {
            row: 2,
            values: vec!["New".into(), "7".into(), "=B3".into()],
        };
        assert_eq!(
            after(csv, &insert),
            "Item;\"Qty\";Sum\r\nPump;2;=B2*10\r\nNew;7;=B3\r\nFan;3;=SUM(B2:B4)\r\n"
        );
        assert_eq!(
            after(csv, &CsvBlockEdit::DeleteRow { row: 1 }),
            "Item;\"Qty\";Sum\r\nFan;3;=SUM(B2:B2)\r\n"
        );
        assert_eq!(
            after(
                csv,
                &CsvBlockEdit::InsertColumn {
                    column: 1,
                    header: String::new(),
                    values: vec![]
                }
            ),
            "Item;;\"Qty\";Sum\r\nPump;;2;=C2*10\r\nFan;;3;=SUM(C2:C3)\r\n"
        );
        assert_eq!(
            after(csv, &CsvBlockEdit::DeleteColumn { column: 0 }),
            "\"Qty\";Sum\r\n2;=A2*10\r\n3;=SUM(A2:A3)\r\n"
        );
        assert_eq!(
            after(csv, &CsvBlockEdit::MoveColumn { from: 1, to: 0 }),
            "\"Qty\";Item;Sum\r\n2;Pump;=A2*10\r\n3;Fan;=SUM(A2:A3)\r\n"
        );
        let swapped = "Item;\"Qty\";Sum\r\nFan;3;=SUM(B2:B3)\r\nPump;2;=B3*10\r\n";
        assert_eq!(
            after(csv, &CsvBlockEdit::MoveRow { from: 1, to: 2 }),
            swapped
        );
        let sorted = CsvBlockEdit::SortRows {
            order: vec![0, 2, 1],
        };
        assert_eq!(after(csv, &sorted), swapped);
        for order in [vec![1, 0, 2], vec![0, 1], vec![0, 1, 1], vec![0, 1, 9]] {
            assert_eq!(after(csv, &CsvBlockEdit::SortRows { order }), csv);
        }
    }

    #[test]
    fn a_file_is_edited_like_a_block() {
        let cells = r#"{"op":"set_cells","cells":[{"row":1,"column":0,"value":"x"},{"row":1,"column":1,"value":"y,z"}]}"#;
        let patch: serde_json::Value =
            serde_json::from_str(&edit_json("a,b\n1,2\n", None, cells, None)).unwrap();
        assert_eq!(
            patch,
            serde_json::json!({ "start_byte": 4, "end_byte": 7, "replacement": "x,\"y,z\"" })
        );
        let closes = r#"{"op":"set_cells","cells":[{"row":1,"column":0,"value":"```"}]}"#;
        assert!(edit_json("```csv\na\nb\n```\n", Some(0), closes, None).contains("error"));
        assert!(!edit_json("a\nb\n", None, closes, None).contains("error"));
    }

    #[test]
    fn a_value_that_would_close_the_fence_is_refused() {
        let note = "```csv\nA\nx\n```\n";
        let error = edit(
            note,
            0,
            &CsvBlockEdit::SetCell {
                row: 1,
                column: 0,
                value: "```".to_owned(),
            },
        )
        .unwrap_err();
        assert_eq!(error.code(), "unsafe_replacement");
        assert_eq!(blocks(note).len(), 1);
    }

    #[test]
    fn conversion_round_trips_and_drops_formulas() {
        let table = "| Name | Qty |\n| --- | --- |\n| Pump | =2*3 |\n";
        let patch = table_to_block(table, 0, table.len(), "csv").unwrap();
        let note = body(table, &patch);
        assert!(
            note.contains("```csv\nName,Qty\nPump,=2*3\n```\n"),
            "{note:?}"
        );
        let json = csv_block_json(&note, 0).unwrap();
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["values"][1][1], "6");
        let back = block_to_table(&note, 0).unwrap();
        let markdown = body(&note, &back);
        assert!(
            markdown.starts_with("| Name | Qty |\n| --- | --- |\n| Pump | 6 |\n"),
            "{markdown:?}"
        );
        assert!(
            !markdown.contains("="),
            "formulas are dropped on the way back"
        );
        assert_eq!(
            edit(&note, 9, &CsvBlockEdit::DeleteRow { row: 1 })
                .unwrap_err()
                .code(),
            "csv_block_not_found"
        );
    }

    #[test]
    fn table_conversion_preserves_bytes_outside_the_table_with_crlf_and_no_trailing_newline() {
        let table = "| Name | Qty |\r\n| --- | --- |\r\n| Pears | 3 |";
        let source = format!("Prefix line\r\n\r\n{table}\r\nRight after.\r\nTail without newline");
        let unit = crate::blocks::blocks(&source)
            .into_iter()
            .find(|block| block.kind == crate::blocks::BlockKind::Table)
            .expect("the table is an edit unit");
        let patch = table_to_block(&source, unit.start, unit.end, "csv").unwrap();
        let converted = body(&source, &patch);
        assert_eq!(
            converted,
            "Prefix line\r\n\r\n```csv\r\nName,Qty\r\nPears,3\r\n```\r\nRight after.\r\nTail without newline",
            "only the table bytes may change"
        );
    }

    const BOOK: &str = "# Costs\n\n```csv\nItem,Price\nTea,3\nMilk,4\n```\n\n# *Stock*\n\n| Item | Left |\n| --- | --- |\n| Tea | 10 |\n\n## Costs of\ntext\n\n```tsv\nWhat\tSum\nAll\t=SUM('Costs'!B2:B3)\nLeft\t=Stock!B2*Costs!B2\n```\n";

    #[test]
    fn a_block_reads_the_other_tables_of_its_note_by_name() {
        let shown = |source: &str| -> serde_json::Value {
            let json = csv_block_json(source, 1).unwrap();
            serde_json::from_str::<serde_json::Value>(&json).unwrap()["values"].clone()
        };
        assert_eq!(shown(BOOK)[1][1], "7");
        assert_eq!(shown(BOOK)[2][1], "30");
        // Two tables of one name are told apart by their number.
        let twice = BOOK.replace("## Costs of", "## Costs");
        assert_eq!(shown(&twice)[1][1], "#REF!");
        assert_eq!(shown(&twice.replace("'Costs'", "'Table 1'"))[1][1], "7");
    }

    #[test]
    fn formulas_of_other_blocks_follow_the_rows_and_columns_they_read() {
        let changed = |edit_of: &CsvBlockEdit| {
            let patch = edit(BOOK, 0, edit_of).unwrap().unwrap();
            body(BOOK, &patch)
        };
        let next = changed(&CsvBlockEdit::InsertRow {
            row: 1,
            values: vec!["Cup".into(), "9".into()],
        });
        assert_eq!(
            next,
            BOOK.replace("Tea,3", "Cup,9\nTea,3")
                .replace("'Costs'!B2:B3", "'Costs'!B3:B4")
                .replace("*Costs!B2", "*Costs!B3")
        );
        let next = changed(&CsvBlockEdit::DeleteColumn { column: 1 });
        assert!(next.contains("SUM('Costs'!#REF!)"), "{next}");
        // One cell moves nothing.
        let next = changed(&CsvBlockEdit::SetCell {
            row: 1,
            column: 1,
            value: "5".into(),
        });
        assert_eq!(next, BOOK.replace("Tea,3", "Tea,5"));
    }

    #[test]
    fn a_block_is_sorted_and_converted_with_the_tables_that_it_reads() {
        let note = "# Costs\n\n```csv\nItem,Price\nTea,3\nMilk,1\n```\n\n# Sum\n\n```csv\nWhat,Value\nTwice,=Costs!B2*2\nOnce,=Costs!B3\n```\n";
        let sort = CsvBlockEdit::Sort {
            column: 1,
            descending: false,
            keep_last: 0,
        };
        let sorted = body(note, &edit(note, 1, &sort).unwrap().unwrap());
        assert!(
            sorted.contains("Once,=Costs!B3\nTwice,=Costs!B2*2\n"),
            "{sorted}"
        );
        let table = body(note, &block_to_table(note, 1).unwrap());
        assert!(table.ends_with("| Twice | 6 |\n| Once | 1 |\n"), "{table}");
        // A table that is gone, or that is no CSV any more, is never taken for a value.
        for broken in [
            note.replace("# Costs", "# Prices"),
            note.replace("Tea,3", "\"Tea,3"),
        ] {
            for refused in [
                edit(&broken, 1, &sort).unwrap_err(),
                block_to_table(&broken, 1).unwrap_err(),
            ] {
                assert_eq!(refused, CsvBlockError::MissingSheet("Costs".into()));
            }
            // What names things needs no values.
            let by_name = CsvBlockEdit::Sort {
                column: 0,
                descending: false,
                keep_last: 0,
            };
            assert!(edit(&broken, 1, &by_name).unwrap().is_some());
        }
    }

    fn beside(files: &[(&str, Option<&str>)]) -> Beside {
        let file = |&(name, source): &(&str, Option<&str>)| BesideFile {
            name: name.to_owned(),
            source: source.map(str::to_owned),
            hidden: false,
        };
        Beside {
            name: "Year.csv".to_owned(),
            files: files.iter().map(file).collect(),
        }
    }

    #[test]
    fn a_file_is_sorted_and_converted_with_the_files_that_it_reads() {
        let year = "What,Value\nTwice,='Costs'!B2*2\nOnce,=Costs!B3+'Year'!C1\n";
        let costs = "Item,Price\nTea,3\nMilk,=Rates!A2\n";
        let sort = CsvBlockEdit::Sort {
            column: 1,
            descending: false,
            keep_last: 0,
        };
        let all = beside(&[("Costs.csv", Some(costs)), ("Rates.csv", Some("Rate\n1\n"))]);
        let patch = edit_file(year, &sort, &all).unwrap().unwrap();
        assert!(body(year, &patch).starts_with("What,Value\nOnce,"));
        for files in [
            beside(&[("Rates.csv", Some("Rate\n1\n"))]),
            beside(&[("Costs.csv", None), ("Rates.csv", Some("Rate\n1\n"))]),
        ] {
            assert_eq!(
                edit_file(year, &sort, &files).unwrap_err(),
                CsvBlockError::MissingSheet("Costs".into())
            );
        }
        // What a file that is read reads itself is missed too.
        let less = beside(&[("Costs.csv", Some(costs))]);
        assert_eq!(
            edit_file(year, &sort, &less).unwrap_err(),
            CsvBlockError::MissingSheet("Rates".into())
        );
        let mut hidden = all.clone();
        hidden.files[0].hidden = true;
        assert!(edit_file(year, &sort, &hidden).is_err());
        assert!(edit_text(year, None, &sort).is_err());

        let sheet = |name: &str, text: &str| WorkbookSheet {
            name: name.to_owned(),
            rows: sheet::texts(text, None).unwrap(),
            formulas: true,
        };
        let convert =
            |others| crate::table::csv_to_markdown_table("A,B\nx,=Costs!B2*2\n", None, others);
        assert_eq!(
            convert(vec![sheet("Costs", "Item,Price\nTea,3\n")]).unwrap(),
            "| A | B |\n| --- | --- |\n| x | 6 |\n"
        );
        assert_eq!(
            convert(Vec::new()).unwrap_err(),
            CsvBlockError::MissingSheet("Costs".into())
        );
    }

    #[test]
    fn a_file_moves_no_cell_that_a_formula_of_another_file_reads() {
        let year = "A,B\n1,2\n3,4\n";
        let insert = |row| CsvBlockEdit::InsertRow {
            row,
            values: vec![],
        };
        let column = |column| CsvBlockEdit::InsertColumn {
            column,
            header: "C".into(),
            values: vec![],
        };
        let moves = [
            insert(1),
            CsvBlockEdit::DeleteRow { row: 1 },
            CsvBlockEdit::DeleteRow { row: 0 },
            CsvBlockEdit::MoveRow { from: 1, to: 2 },
            column(0),
            CsvBlockEdit::DeleteColumn { column: 1 },
            CsvBlockEdit::MoveColumn { from: 0, to: 1 },
            CsvBlockEdit::SortRows {
                order: vec![0, 2, 1],
            },
        ];
        for reader in ["x\n=Year!B2\n", "x\n\"=SUM('year'!$B$2,1)\"\n"] {
            let files = beside(&[("Fine.csv", Some("a!\n")), ("Sum.csv", Some(reader))]);
            for change in &moves {
                let refused = edit_file(year, change, &files).unwrap_err();
                assert_eq!(
                    refused,
                    CsvBlockError::ReadElsewhere(Some("Sum.csv".into())),
                    "{change:?}"
                );
                assert!(edit_file(year, change, &beside(&[])).unwrap().is_some());
            }
            // Nothing that is read moves.
            for change in [insert(2), insert(3), column(2)] {
                assert!(
                    edit_file(year, &change, &files).unwrap().is_some(),
                    "{change:?}"
                );
            }
        }
        // A line added at the end stays out of a range that reaches further.
        let open = beside(&[("Sum.csv", Some("x\n=SUM(Year!B2:B99)\n"))]);
        assert!(edit_file(year, &insert(3), &open).unwrap().is_some());
        assert!(edit_file(year, &insert(2), &open).is_err());
        let delete = |row| CsvBlockEdit::DeleteRow { row };
        assert!(edit_file(year, &delete(2), &open).unwrap().is_some());
        assert!(edit_file(year, &delete(1), &open).is_err());
        let alone = beside(&[("Sum.csv", Some("x\n=Year!B3\n"))]);
        assert!(edit_file(year, &delete(2), &alone).is_err());
        // A file that could not be read may hold such a formula.
        let unread = beside(&[("Sum.csv", None)]);
        assert!(edit_file(year, &insert(1), &unread).is_err());
        let mut hidden = open.clone();
        hidden.files[0].hidden = true;
        let refused = edit_file(year, &insert(1), &hidden).unwrap_err();
        assert!(!refused.to_string().contains("Sum"), "{refused}");
    }
}
