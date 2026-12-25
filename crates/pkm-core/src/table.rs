//! Markdown (GFM) tables: one cell edit as one byte patch, every other byte
//! of the note kept, padding and alignment rows included.

use std::ops::Range;
use std::{cmp::Ordering, fmt};

use serde::Deserialize;

use crate::sheet::Patch;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TableError {
    /// The range is not a table: no header and delimiter rows, or not on
    /// character boundaries.
    NotATable,
    /// The row or column is outside the table.
    OutOfRange,
}

impl fmt::Display for TableError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::NotATable => "This is not a table any more.",
            Self::OutOfRange => "That cell is outside the table.",
        })
    }
}

impl TableError {
    /// The short code the JSON and MCP hosts report.
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotATable => "not_a_table",
            Self::OutOfRange => "out_of_range",
        }
    }
}

impl std::error::Error for TableError {}

/// A row's cells: each cell's whole segment between pipes, and its content
/// (the segment without surrounding spaces), as byte ranges of the note.
pub(crate) struct Row {
    pub(crate) segments: Vec<Range<usize>>,
    pub(crate) contents: Vec<Range<usize>>,
    /// Whether the row ends with a pipe; where new cells go.
    pub(crate) trailing_pipe: bool,
    pub(crate) end: usize,
}

pub(crate) fn parse_row(source: &str, line: Range<usize>) -> Row {
    let bytes = source.as_bytes();
    let mut start = line.start;
    // A BOM at the line's start is indent, not cell content (it sits
    // before the leading pipe); the row rebuilders keep it because
    // they copy `line.start..first segment start` verbatim.
    if source[line.start..line.end].starts_with('\u{feff}') {
        start += '\u{feff}'.len_utf8();
    }
    while start < line.end && matches!(bytes[start], b' ' | b'\t') {
        start += 1;
    }
    let mut end = line.end;
    while end > start && matches!(bytes[end - 1], b' ' | b'\t') {
        end -= 1;
    }
    // Unescaped pipes; a backslash escapes the next character.
    let mut pipes = Vec::new();
    let mut at = start;
    while at < end {
        match bytes[at] {
            b'\\' => at += 2,
            b'|' => {
                pipes.push(at);
                at += 1;
            }
            _ => at += 1,
        }
    }
    let leading = pipes.first() == Some(&start);
    let trailing =
        end > start && pipes.last() == Some(&(end - 1)) && !(leading && pipes.len() == 1);
    let mut bounds = vec![if leading { start + 1 } else { start }];
    for &pipe in &pipes {
        if (leading && pipe == start) || (trailing && pipe == end - 1) {
            continue;
        }
        bounds.push(pipe);
        bounds.push(pipe + 1);
    }
    bounds.push(if trailing { end - 1 } else { end });
    let segments: Vec<Range<usize>> = bounds.chunks(2).map(|pair| pair[0]..pair[1]).collect();
    let contents = segments
        .iter()
        .map(|segment| {
            let text = &source[segment.clone()];
            let from = segment.start + (text.len() - text.trim_start_matches([' ', '\t']).len());
            let to = segment.end - (text.len() - text.trim_end_matches([' ', '\t']).len());
            from..to.max(from)
        })
        .collect();
    Row {
        segments,
        contents,
        trailing_pipe: trailing,
        end,
    }
}

/// A cell's text as shown: an escaped backslash is one backslash and an
/// escaped pipe is a pipe. A backslash before anything else stays, as
/// written.
pub(crate) fn shown(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some(next @ ('\\' | '|')) => out.push(next),
                Some(next) => {
                    out.push('\\');
                    out.push(next);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// A value as cell text: backslashes and pipes escaped, line breaks as
/// spaces, outer spaces dropped. Backslashes go first, so a value holding
/// `\|` writes `\\\|` (an escaped backslash, then an escaped pipe) and
/// re-reads as one cell holding the same value.
pub(crate) fn escaped(value: &str) -> String {
    value
        .replace(['\r', '\n'], " ")
        .trim()
        .replace('\\', "\\\\")
        .replace('|', "\\|")
}

/// The lines of `range` in `source`, without line endings.
pub(crate) fn lines(source: &str, range: Range<usize>) -> Vec<Range<usize>> {
    let mut out = Vec::new();
    let mut start = range.start;
    for (offset, byte) in source.as_bytes()[range.clone()].iter().enumerate() {
        if *byte == b'\n' {
            let end = range.start + offset;
            let end = if end > start && source.as_bytes()[end - 1] == b'\r' {
                end - 1
            } else {
                end
            };
            out.push(start..end);
            start = range.start + offset + 1;
        }
    }
    if start < range.end {
        let end = range.end;
        let end = if end > start && source.as_bytes()[end - 1] == b'\r' {
            end - 1
        } else {
            end
        };
        out.push(start..end);
    }
    out
}

/// The patch that sets cell (`row`, `column`) of the table at `range` (an
/// edit unit of kind `table`) to `value`. Row 0 is the header and row 1
/// the first body row; the delimiter row is not a row. None when nothing
/// changes.
pub fn set_cell(
    source: &str,
    range: Range<usize>,
    row: usize,
    column: usize,
    value: &str,
) -> Result<Option<Patch>, TableError> {
    if range.start > range.end
        || range.end > source.len()
        || !source.is_char_boundary(range.start)
        || !source.is_char_boundary(range.end)
    {
        return Err(TableError::NotATable);
    }
    let all = lines(source, range);
    if all.len() < 2 || !source[all[1].clone()].contains('-') {
        return Err(TableError::NotATable);
    }
    let width = parse_row(source, all[0].clone()).segments.len();
    let line = match row {
        0 => all[0].clone(),
        _ => all
            .get(row.checked_add(1).ok_or(TableError::OutOfRange)?)
            .cloned()
            .ok_or(TableError::OutOfRange)?,
    };
    if column >= width {
        return Err(TableError::OutOfRange);
    }
    let parsed = parse_row(source, line);
    let text = escaped(value);
    if let Some(content) = parsed.contents.get(column) {
        if shown(&source[content.clone()]) == shown(&text) {
            return Ok(None);
        }
        let segment = parsed.segments[column].clone();
        if content.is_empty() && !text.is_empty() {
            // An empty cell: the value after one space, keeping the cell's
            // width when it has room, with at least one space after it.
            let fill = segment.len().saturating_sub(text.len() + 1).max(1);
            return Ok(Some(Patch {
                start: segment.start,
                end: segment.end,
                replacement: format!(" {text}{}", " ".repeat(fill)),
            }));
        }
        return Ok(Some(Patch {
            start: content.start,
            end: content.end,
            replacement: text,
        }));
    }
    if text.is_empty() {
        return Ok(None);
    }
    // Cells past the end of a short row are added after it.
    let missing = column + 1 - parsed.segments.len();
    let mut replacement = String::new();
    for index in 0..missing {
        let cell = if index + 1 == missing {
            text.as_str()
        } else {
            ""
        };
        if parsed.trailing_pipe {
            replacement.push_str(&if cell.is_empty() {
                " |".to_owned()
            } else {
                format!(" {cell} |")
            });
        } else {
            replacement.push_str(&if cell.is_empty() {
                " |".to_owned()
            } else {
                format!(" | {cell}")
            });
        }
    }
    Ok(Some(Patch {
        start: parsed.end,
        end: parsed.end,
        replacement,
    }))
}

/// [`set_cell`] as JSON for the apps: `{"start_byte", "end_byte",
/// "replacement"}`, `null` when nothing changes, or `{"error"}` in words.
pub fn table_cell_edit_json(
    source: &str,
    start: usize,
    end: usize,
    row: usize,
    column: usize,
    value: &str,
) -> String {
    match set_cell(source, start..end, row, column, value) {
        Ok(Some(patch)) => format!(
            "{{\"start_byte\":{},\"end_byte\":{},\"replacement\":{}}}",
            patch.start,
            patch.end,
            crate::sheet::json_string(&patch.replacement)
        ),
        Ok(None) => "null".to_owned(),
        Err(error) => format!(
            "{{\"error\":{}}}",
            crate::sheet::json_string(&error.to_string())
        ),
    }
}

/// The direction of a table sort.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Deserialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum SortDirection {
    /// Numbers and text ascending; empty cells last.
    #[default]
    Ascending,
    /// Numbers and text descending; empty cells still last.
    Descending,
}

/// One structural edit of a Markdown (GFM) table, as the JSON hosts send
/// it (tagged by `op`). Row 0 is the header and row 1 the first body row
/// (the delimiter row is not a row), exactly as [`set_cell`] counts; the
/// row and column operations below count body rows and all columns.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum TableEdit {
    /// Set one cell's text (pipes escaped); see [`set_cell`].
    SetCell {
        /// Row 0 is the header, row 1 the first body row.
        row: usize,
        /// Column from 0.
        column: usize,
        /// The new cell text, as shown (pipes are escaped for storage).
        value: String,
    },
    /// Insert a body row before body row `row` (1-based: `1` is before
    /// the first body row, one past the last appends). `values` are the
    /// shown cell texts in column order; missing trailing cells are
    /// empty, and more values than the table has columns is out of range.
    InsertRow {
        /// Body position to insert before, from 1 to one past the last
        /// body row.
        row: usize,
        /// The new row's cell texts, in column order.
        #[serde(default)]
        values: Vec<String>,
    },
    /// Delete body row `row` (1-based, like [`TableEdit::SetCell`]).
    DeleteRow {
        /// Body row to delete, from 1.
        row: usize,
    },
    /// Move body row `from` so it ends up at body row `to` (both 1-based,
    /// counted in the table as it is before the move); the rows between
    /// shift one place. Moving a row onto itself changes nothing.
    MoveRow {
        /// Body row to move, from 1.
        from: usize,
        /// Body row it becomes, from 1.
        to: usize,
    },
    /// Insert a column at `column` (0-based; `column` equal to the width
    /// appends at the right). `header` is the new header cell's shown
    /// text (empty when absent) and `values` the body cells top to
    /// bottom; missing values are empty, and more values than the table
    /// has body rows is out of range. The new delimiter cell copies the
    /// alignment style of the column to its left (or to its right when
    /// inserting at the left edge).
    InsertColumn {
        /// Column index the new column takes, from 0 to the width.
        column: usize,
        /// The new header cell's text.
        #[serde(default)]
        header: Option<String>,
        /// The new column's body cells, top to bottom.
        #[serde(default)]
        values: Vec<String>,
    },
    /// Delete column `column` (0-based); the last column cannot be
    /// deleted.
    DeleteColumn {
        /// Column to delete, from 0.
        column: usize,
    },
    /// Move column `from` so it ends up at column `to` (both 0-based,
    /// counted before the move); the columns between shift one place.
    /// Header, delimiter, and body cells move together, so a formula
    /// comment stays with its cell.
    MoveColumn {
        /// Column to move, from 0.
        from: usize,
        /// Column it becomes, from 0.
        to: usize,
    },
    /// Sort the body rows by `column` (0-based), stably: numbers come
    /// before text, numbers compare by value in the table's number
    /// format and text by its shown text ignoring letter case; empty
    /// cells are last in both directions. A formula cell sorts by its
    /// value part. Rows missing the cell sort as empty there.
    Sort {
        /// Column to sort by, from 0.
        column: usize,
        /// Ascending by default.
        #[serde(default)]
        direction: SortDirection,
        /// How many rows at the end stay where they are, such as a total.
        #[serde(default)]
        keep_last: usize,
    },
    /// Copy the cell at (`from_row`, `column`) into every body row down
    /// to `to_row` (all 1-based, like [`TableEdit::SetCell`]): each
    /// target cell receives the source cell's whole shown content --
    /// its value part and its trailing formula comment, if any. A
    /// relative A1 reference therefore copies verbatim and reads the
    /// same cell from every filled row, while a `[@Name]` reference
    /// follows the formula's own row, so each filled row computes from
    /// its own row. No references are rewritten (unlike the structural
    /// edits above); the source row itself is unchanged, and filling
    /// onto the source row alone changes nothing.
    FillDown {
        /// Column to copy, from 0.
        column: usize,
        /// Body row holding the source cell, from 1.
        from_row: usize,
        /// Last body row the value is copied into, from `from_row`.
        to_row: usize,
    },
    /// Insert a copy of body row `row` (1-based) right below it. The
    /// copy carries the original row's cells byte for byte, formula
    /// comments included; then, exactly like an insert at that point,
    /// A1 references of the surviving cells are rewritten so they keep
    /// pointing at the same cells (the copy's own formula text is
    /// left verbatim, so a relative A1 reference reads the same cell
    /// from both rows while `[@Name]` follows each row).
    DuplicateRow {
        /// Body row to duplicate, from 1.
        row: usize,
    },
    /// Insert a copy of `column` (0-based) right of it: header, body
    /// cells, and delimiter segment copy verbatim, except the copied
    /// header, which gains the next free numeric suffix (`" 2"`, then
    /// `" 3"`, …) so header names stay unique and `[Name]` keeps
    /// reading the original. References rewrite like an insert at the
    /// copy's position, and the copy's own formula text stays verbatim.
    DuplicateColumn {
        /// Column to duplicate, from 0.
        column: usize,
    },
    /// Set the alignment of `column` (0-based) by rewriting only its
    /// delimiter segment: the dash count and the segment's spacing
    /// style stay, only the colons change (`---`, `:--`, `:-:`, `--:`).
    /// Setting the alignment the column already has changes nothing.
    SetAlignment {
        /// Column whose delimiter segment is rewritten, from 0.
        column: usize,
        /// The alignment to write.
        alignment: ColumnAlignment,
    },
}

/// The alignment of one table column, as its delimiter segment's colons
/// write it in GFM.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Deserialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ColumnAlignment {
    /// No colons (`---`): the renderer decides.
    #[default]
    None,
    /// A leading colon (`:--`).
    Left,
    /// Colons both sides (`:-:`).
    Center,
    /// A trailing colon (`--:`).
    Right,
}

/// The line ending at `at` in `source` (`"\r\n"`, `"\n"`, or `""`).
fn ending_at(source: &str, at: usize) -> &'static str {
    let bytes = source.as_bytes();
    if bytes.get(at) == Some(&b'\r') && bytes.get(at + 1) == Some(&b'\n') {
        "\r\n"
    } else if bytes.get(at) == Some(&b'\n') {
        "\n"
    } else {
        ""
    }
}

/// The first line ending used inside `range`, or LF.
fn table_eol(source: &str, range: &Range<usize>) -> &'static str {
    let text = &source[range.clone()];
    if text.contains("\r\n") { "\r\n" } else { "\n" }
}

/// A parsed table: its lines (without endings), the header width, and
/// how many body rows it has (lines stop at the first blank line).
struct Parsed {
    lines: Vec<Range<usize>>,
    width: usize,
    body: usize,
}

fn parse_table(source: &str, range: Range<usize>) -> Result<Parsed, TableError> {
    if range.start > range.end
        || range.end > source.len()
        || !source.is_char_boundary(range.start)
        || !source.is_char_boundary(range.end)
    {
        return Err(TableError::NotATable);
    }
    let all = lines(source, range.clone());
    if all.len() < 2 || !source[all[1].clone()].contains('-') {
        return Err(TableError::NotATable);
    }
    let width = parse_row(source, all[0].clone()).segments.len();
    let mut body = 0;
    for line in &all[2..] {
        if source[line.clone()].trim().is_empty() {
            break;
        }
        body += 1;
    }
    Ok(Parsed {
        lines: all,
        width,
        body,
    })
}

/// The shown value of one cell content. `%% … %%` is ordinary cell text:
/// Markdown tables hold no formulas (CSV does).
fn cell_value(source: &str, content: &Range<usize>) -> String {
    shown(&source[content.clone()])
}

/// Numeric sort format, inferred from the body cells. A `%% … %%` cell is
/// text, not a number-format directive.
fn number_format(source: &str, parsed: &Parsed) -> pkm_formula::NumberFormat {
    let mut plain: Vec<String> = Vec::new();
    for line in parsed.lines[2..2 + parsed.body].iter() {
        let row = parse_row(source, line.clone());
        for content in &row.contents {
            plain.push(cell_value(source, content));
        }
    }
    pkm_formula::number::infer(plain.iter().map(String::as_str))
}

/// One sort key: a number, text (lowercased for comparison), or empty.
pub(crate) enum SortKey {
    Number(f64),
    Text(String),
    Empty,
}

fn sort_key(
    source: &str,
    content: Option<&Range<usize>>,
    format: &pkm_formula::NumberFormat,
) -> SortKey {
    let Some(content) = content else {
        return SortKey::Empty;
    };
    text_sort_key(&cell_value(source, content), format)
}

/// The sort key of a shown cell text.
pub(crate) fn text_sort_key(text: &str, format: &pkm_formula::NumberFormat) -> SortKey {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return SortKey::Empty;
    }
    match pkm_formula::number::parse(trimmed, format) {
        Some(number) => SortKey::Number(number),
        None => SortKey::Text(trimmed.to_lowercase()),
    }
}

pub(crate) fn compare_keys(left: &SortKey, right: &SortKey, descending: bool) -> Ordering {
    let order = |a: &SortKey, b: &SortKey| match (a, b) {
        (SortKey::Empty, SortKey::Empty) => Ordering::Equal,
        (SortKey::Empty, _) => Ordering::Greater,
        (_, SortKey::Empty) => Ordering::Less,
        (SortKey::Number(x), SortKey::Number(y)) => x.partial_cmp(y).unwrap_or(Ordering::Equal),
        (SortKey::Number(_), SortKey::Text(_)) => Ordering::Less,
        (SortKey::Text(_), SortKey::Number(_)) => Ordering::Greater,
        (SortKey::Text(x), SortKey::Text(y)) => x.cmp(y),
    };
    // Empty cells stay last either way; everything else reverses.
    if matches!(left, SortKey::Empty) || matches!(right, SortKey::Empty) {
        order(left, right)
    } else if descending {
        order(right, left)
    } else {
        order(left, right)
    }
}

/// The byte patch replacing the line texts of `span` (each line's ending
/// kept at its own position), or None when the texts are unchanged.
fn line_patch(source: &str, span: &[Range<usize>], texts: &[String]) -> Option<Patch> {
    debug_assert_eq!(span.len(), texts.len());
    let current: Vec<&str> = span.iter().map(|line| &source[line.clone()]).collect();
    if current.iter().copied().eq(texts.iter().map(String::as_str)) {
        return None;
    }
    let mut replacement = String::new();
    for (index, text) in texts.iter().enumerate() {
        if index > 0 {
            replacement.push_str(ending_at(source, span[index - 1].end));
        }
        replacement.push_str(text);
    }
    Some(Patch {
        start: span[0].start,
        end: span[span.len() - 1].end,
        replacement,
    })
}

/// One row rebuilt from its cell segments: the leading indent, the
/// segments joined by pipes, the trailing pipe when the row had one,
/// and the trailing spaces, all as they were.
fn rebuild_row(source: &str, line: &Range<usize>, segments: &[String]) -> String {
    let row = parse_row(source, line.clone());
    let first = row
        .segments
        .first()
        .map_or(line.start, |segment| segment.start);
    let mut out = source[line.start..first].to_owned();
    for (index, segment) in segments.iter().enumerate() {
        if index > 0 {
            out.push('|');
        }
        out.push_str(segment);
    }
    if row.trailing_pipe {
        out.push('|');
    }
    let last_end = row
        .segments
        .last()
        .map_or(line.start, |segment| segment.end);
    out.push_str(&source[row.end.max(last_end)..line.end]);
    out
}

/// The segments of one row as their source texts (missing cells of a
/// short row are absent, not invented).
fn row_segments(source: &str, line: &Range<usize>) -> Vec<String> {
    parse_row(source, line.clone())
        .segments
        .iter()
        .map(|segment| source[segment.clone()].to_owned())
        .collect()
}

/// A delimiter segment in the style of `neighbour` (its spaces, colons,
/// and dash count), or ` --- ` when there is none.
fn delimiter_segment(neighbour: Option<&str>) -> String {
    let Some(neighbour) = neighbour else {
        return " --- ".to_owned();
    };
    let lead = neighbour.len() - neighbour.trim_start_matches([' ', '\t']).len();
    let (left_colon, rest) = match neighbour[lead..].strip_prefix(':') {
        Some(rest) => (true, rest),
        None => (false, &neighbour[lead..]),
    };
    let dashes = rest.bytes().take_while(|&b| b == b'-').count().max(1);
    let after = &rest[dashes.min(rest.len())..];
    let right_colon = after.trim_start_matches([' ', '\t']).starts_with(':');
    let trail = neighbour.len() - neighbour.trim_end_matches([' ', '\t']).len();
    format!(
        "{}{}{}{}{}",
        &neighbour[..lead],
        if left_colon { ":" } else { "" },
        "-".repeat(dashes),
        if right_colon { ":" } else { "" },
        &neighbour[neighbour.len() - trail.min(neighbour.len())..],
    )
}

/// A new row's line text in the header row's pipe style.
fn new_row_text(source: &str, parsed: &Parsed, values: &[String]) -> String {
    let header = parse_row(source, parsed.lines[0].clone());
    let mut out = String::new();
    let first_start = header
        .segments
        .first()
        .map_or(parsed.lines[0].start, |segment| segment.start);
    out.push_str(&source[parsed.lines[0].start..first_start]);
    for column in 0..parsed.width {
        if column > 0 {
            out.push('|');
        }
        let value = values.get(column).map_or("", String::as_str);
        if value.is_empty() {
            out.push(' ');
        } else {
            out.push(' ');
            out.push_str(&escaped(value));
            out.push(' ');
        }
    }
    if header.trailing_pipe {
        out.push('|');
    }
    out
}

/// Markdown tables have no formula cells, so no span is ever found. The
/// rewrite helpers stay as identity over plain text: a `%% … %%` cell moves
/// and sorts as the text it is.
fn formula_span(source: &str, content: &Range<usize>) -> Option<(String, Range<usize>)> {
    let _ = (source, content);
    None
}

/// Rewrites one cell segment's formula comment for `edit` on `axis`
/// (0-based line index on that axis; rows count body rows). Segments
/// without a formula, or whose formula does not change, come back
/// byte-identical.
fn rewrite_segment(
    segment: &str,
    content: &Range<usize>,
    segment_start: usize,
    edit: pkm_formula::rewrite::AxisEdit,
    axis: pkm_formula::rewrite::Axis,
    source: &str,
) -> String {
    let local_content = (content.start - segment_start)..(content.end - segment_start);
    let Some((formula, span)) = formula_span(source, content) else {
        return segment.to_owned();
    };
    let rewritten = pkm_formula::rewrite::rewrite_formula(&formula, edit, axis);
    if rewritten == formula {
        return segment.to_owned();
    }
    let _ = local_content;
    let mut out = String::with_capacity(segment.len());
    out.push_str(&segment[..span.start - segment_start]);
    // A rewritten reference never contains a pipe, but the rest of the
    // formula may hold a shown pipe (from \\| in a string); re-escape
    // so the spliced bytes read back as the same shown text.
    out.push_str(&rewritten.replace('|', "\\|"));
    out.push_str(&segment[span.end - segment_start..]);
    out
}

/// The segments of `line` with every formula comment rewritten for
/// `edit`, then with `mutate` applied (insert/delete/move of segments
/// for a column edit, by the caller).
fn rewritten_row_segments(
    source: &str,
    line: &Range<usize>,
    edit: pkm_formula::rewrite::AxisEdit,
    axis: pkm_formula::rewrite::Axis,
) -> Vec<String> {
    let segments = row_segments(source, line);
    rewrite_segments(&segments, line, source, edit, axis)
}

/// Rewrites the formula comments of one row's segments for `edit`.
fn rewrite_segments(
    segments: &[String],
    line: &Range<usize>,
    source: &str,
    edit: pkm_formula::rewrite::AxisEdit,
    axis: pkm_formula::rewrite::Axis,
) -> Vec<String> {
    let row = parse_row(source, line.clone());
    segments
        .iter()
        .enumerate()
        .map(|(index, segment)| {
            row.contents.get(index).map_or_else(
                || segment.clone(),
                |content| {
                    rewrite_segment(
                        segment,
                        content,
                        row.segments[index].start,
                        edit,
                        axis,
                        source,
                    )
                },
            )
        })
        .collect()
}

/// A delimiter segment carrying `alignment` in the segment's own
/// style: its leading/trailing blanks and its dash count stay, only
/// the colons are rewritten (`---`, `:--`, `:-:`, `--:`).
fn aligned_segment(segment: &str, alignment: ColumnAlignment) -> String {
    let lead = segment.len() - segment.trim_start_matches([' ', '\t']).len();
    let trail = segment.len() - segment.trim_end_matches([' ', '\t']).len();
    let core_end = (segment.len() - trail).max(lead);
    let core = &segment[lead..core_end];
    let after_left = core.strip_prefix(':').unwrap_or(core);
    let dashes = after_left
        .trim_end_matches(':')
        .bytes()
        .take_while(|&b| b == b'-')
        .count()
        .max(1);
    let (left, right) = match alignment {
        ColumnAlignment::None => ("", ""),
        ColumnAlignment::Left => (":", ""),
        ColumnAlignment::Center => (":", ":"),
        ColumnAlignment::Right => ("", ":"),
    };
    format!(
        "{}{}{}{}{}",
        &segment[..lead],
        left,
        "-".repeat(dashes),
        right,
        &segment[core_end..],
    )
}

/// The shown content of one cell segment: its text without the outer
/// spaces, escaped pipes aside (the segment's own bytes).
fn segment_content(segment: &str) -> &str {
    segment.trim_matches([' ', '\t'])
}

/// One row's rebuilt text with segment `column` holding `content`
/// (the cell's shown text, without outer spaces): the target segment
/// keeps its own outer spaces around the new content, an empty target
/// segment gains one leading space and keeps at least one trailing
/// space (as [`set_cell`]), and a row missing the segment grows it
/// after its last pipe (missing cells padded with one space).
fn filled_row(source: &str, line: &Range<usize>, column: usize, content: &str) -> String {
    let mut segments = row_segments(source, line);
    while segments.len() <= column {
        segments.push(" ".to_owned());
    }
    let target = &mut segments[column];
    if segment_content(target).is_empty() && !content.is_empty() {
        let fill = target.len().saturating_sub(content.len() + 1).max(1);
        *target = format!(" {content}{}", " ".repeat(fill));
    } else {
        let lead = target.len() - target.trim_start_matches([' ', '\t']).len();
        let trail = target.len() - target.trim_end_matches([' ', '\t']).len();
        *target = format!(
            "{}{}{}",
            &target[..lead],
            content,
            &target[target.len() - trail.min(target.len())..]
        );
    }
    rebuild_row(source, line, &segments)
}

/// Plans one structural edit of the table at `range` (an edit unit of
/// kind `table`) as one byte patch, or None when nothing changes. Only
/// bytes of the affected lines change; the delimiter row keeps its
/// alignment markers (moving with its column), line endings stay the
/// table's own, and a formula comment moves with its cell -- with its
/// A1 references rewritten in the same patch so they keep pointing at
/// the same cells (spreadsheet semantics; see
/// docs/table-formulas.md).
pub fn plan_table_edit(
    source: &str,
    range: Range<usize>,
    edit: &TableEdit,
) -> Result<Option<Patch>, TableError> {
    let parsed = parse_table(source, range.clone())?;
    let lines = &parsed.lines;
    let body_lines = &lines[2..2 + parsed.body];
    match edit {
        TableEdit::SetCell { row, column, value } => set_cell(source, range, *row, *column, value),
        TableEdit::InsertRow { row, values } => {
            if *row == 0 || *row > parsed.body + 1 || values.len() > parsed.width {
                return Err(TableError::OutOfRange);
            }
            let text = new_row_text(source, &parsed, values);
            let eol = table_eol(source, &range);
            if *row == parsed.body + 1 {
                // Append after the last body line (or the delimiter row
                // when the table has no body lines yet).
                let anchor = if parsed.body > 0 {
                    lines[1 + parsed.body].clone()
                } else {
                    lines[1].clone()
                };
                let at = anchor.end;
                let ending = ending_at(source, at);
                if ending.is_empty() {
                    return Ok(Some(Patch {
                        start: at,
                        end: at,
                        replacement: format!("{eol}{text}"),
                    }));
                }
                return Ok(Some(Patch {
                    start: at + ending.len(),
                    end: at + ending.len(),
                    replacement: format!("{text}{eol}"),
                }));
            }
            // References at and below the insert shift down one row; the
            // new row's own cells carry no formulas. The patch then
            // covers the inserted line plus every shifted line, so the
            // rewritten comments land in the same patch.
            let edit = pkm_formula::rewrite::AxisEdit::Insert((*row - 1) as u32);
            // Every body line is rewritten: lines below the insert
            // shift, and lines above may reference a shifted cell.
            let mut rewritten: Vec<String> = Vec::with_capacity(parsed.body);
            for line in &lines[2..2 + parsed.body] {
                let segments =
                    rewritten_row_segments(source, line, edit, pkm_formula::rewrite::Axis::Row);
                rewritten.push(rebuild_row(source, line, &segments));
            }
            let above_changed = rewritten[..*row - 1]
                .iter()
                .enumerate()
                .any(|(i, text)| text != &source[lines[2 + i].clone()]);
            let target = lines[1 + *row].clone();
            let end = lines[1 + parsed.body].end;
            if above_changed {
                let replacement = format!("{text}{eol}");
                // Lines above the insert (rewritten), then the new
                // line, then the shifted lines below.
                let mut full = String::new();
                for (index, line_text) in rewritten.iter().enumerate() {
                    if index == *row - 1 {
                        full.push_str(&replacement);
                    }
                    full.push_str(line_text);
                    full.push_str(ending_at(source, lines[2 + index].end));
                }
                if *row - 1 == parsed.body {
                    full.push_str(&replacement);
                }
                // Drop the final line's ending: the patch ends at the
                // last line's end and the ending after it stays.
                let last_ending = ending_at(source, lines[1 + parsed.body].end);
                if !last_ending.is_empty() && full.ends_with(last_ending) {
                    full.truncate(full.len() - last_ending.len());
                }
                return Ok(Some(Patch {
                    start: lines[2].start,
                    end,
                    replacement: full,
                }));
            }
            let mut replacement = format!("{text}{eol}");
            for (offset, rewritten_line) in rewritten[*row - 1..].iter().enumerate() {
                if offset > 0 {
                    replacement.push_str(ending_at(source, lines[1 + *row + offset - 1].end));
                }
                replacement.push_str(rewritten_line);
            }
            Ok(Some(Patch {
                start: target.start,
                end,
                replacement,
            }))
        }
        TableEdit::DeleteRow { row } => {
            if *row == 0 || *row > parsed.body {
                return Err(TableError::OutOfRange);
            }
            let edit = pkm_formula::rewrite::AxisEdit::Delete((*row - 1) as u32);
            let line = lines[1 + *row].clone();
            if *row < parsed.body {
                // The line and its ending go. Every surviving body
                // line is rewritten (lines above may reference the
                // deleted row; lines below shift up) and covered by
                // the same patch, from the first surviving line above
                // the deletion... the patch must start at the deleted
                // line for the deletion itself, so lines above are
                // only included when at least one of them changes.
                let mut texts: Vec<String> = Vec::with_capacity(parsed.body - 1);
                for index in 1..=parsed.body {
                    if index == *row {
                        continue;
                    }
                    let kept = &lines[1 + index];
                    let segments =
                        rewritten_row_segments(source, kept, edit, pkm_formula::rewrite::Axis::Row);
                    texts.push(rebuild_row(source, kept, &segments));
                }
                let above_changed = texts[..*row - 1]
                    .iter()
                    .enumerate()
                    .any(|(i, text)| text != &source[lines[2 + i].clone()]);
                let full_end = lines[1 + parsed.body].end
                    + ending_at(source, lines[1 + parsed.body].end).len();
                let _ = line;
                if above_changed {
                    // Patch starts at the first body line so the
                    // rewritten lines above ride in the same patch;
                    // the deleted line simply contributes no text.
                    let mut replacement = String::new();
                    for (index, text) in texts.iter().enumerate() {
                        if index > 0 {
                            replacement.push_str(ending_at(source, lines[2 + index].end));
                        }
                        replacement.push_str(text);
                    }
                    replacement.push_str(ending_at(source, lines[1 + parsed.body].end));
                    return Ok(Some(Patch {
                        start: lines[2].start,
                        end: full_end,
                        replacement,
                    }));
                }
                let mut replacement = String::new();
                for (slot, text) in texts[*row - 1..].iter().enumerate() {
                    if slot > 0 {
                        replacement.push_str(ending_at(source, lines[1 + *row + slot].end));
                    }
                    replacement.push_str(text);
                }
                // The patch ends after the last kept line's ending, so
                // the replacement carries it.
                replacement.push_str(ending_at(source, lines[1 + parsed.body].end));
                return Ok(Some(Patch {
                    start: lines[1 + *row].start,
                    end: full_end,
                    replacement,
                }));
            }
            // The last body line: the ending before it goes with it, so
            // the previous line keeps its own (or none, at EOF). Lines
            // above may reference the deleted row, so every body line
            // is rewritten and the patch covers them all.
            let mut texts: Vec<String> = Vec::with_capacity(parsed.body);
            for above in &lines[2..1 + parsed.body] {
                let segments =
                    rewritten_row_segments(source, above, edit, pkm_formula::rewrite::Axis::Row);
                texts.push(rebuild_row(source, above, &segments));
            }
            let any_changed = texts
                .iter()
                .enumerate()
                .any(|(i, text)| text != &source[lines[2 + i].clone()]);
            if !any_changed {
                // Byte-identical to the unrewritten deletion: the
                // ending before the deleted line goes with it.
                let previous = lines[*row].clone();
                let full_end = line.end + ending_at(source, line.end).len();
                return Ok(Some(Patch {
                    start: previous.end,
                    end: full_end,
                    replacement: String::new(),
                }));
            }
            let first = lines[2].clone();
            let last = line.clone();
            let full_end = last.end + ending_at(source, last.end).len();
            let mut replacement = String::new();
            for (index, text) in texts.iter().enumerate() {
                if index > 0 {
                    replacement.push_str(ending_at(source, lines[1 + index].end));
                }
                replacement.push_str(text);
                let _ = &first;
            }
            // The ending before the deleted line stays with the new
            // last line (it is inside the patch span now), unless the
            // table has no surviving body line at all.
            if !texts.is_empty() {
                replacement.push_str(ending_at(source, lines[parsed.body].end));
            }
            // The deleted last line contributes nothing beyond the
            // ending kept above; the patch ends after its ending.
            Ok(Some(Patch {
                start: first.start,
                end: full_end,
                replacement,
            }))
        }
        TableEdit::MoveRow { from, to } => {
            if *from == 0 || *to == 0 || *from > parsed.body || *to > parsed.body {
                return Err(TableError::OutOfRange);
            }
            if from == to || parsed.body < 2 {
                return Ok(None);
            }
            let from = *from - 1;
            let to = *to - 1;
            let mut order: Vec<usize> = (0..parsed.body).collect();
            let moved = order.remove(from);
            order.insert(to, moved);
            let edit = pkm_formula::rewrite::AxisEdit::Move {
                from: from as u32,
                to: to as u32,
            };
            let texts: Vec<String> = order
                .iter()
                .map(|&index| {
                    let line = &body_lines[index];
                    let segments =
                        rewritten_row_segments(source, line, edit, pkm_formula::rewrite::Axis::Row);
                    rebuild_row(source, line, &segments)
                })
                .collect();
            Ok(line_patch(source, body_lines, &texts))
        }
        TableEdit::InsertColumn {
            column,
            header,
            values,
        } => {
            if *column > parsed.width || values.len() > parsed.body {
                return Err(TableError::OutOfRange);
            }
            let mut texts: Vec<String> = Vec::with_capacity(lines.len().min(2 + parsed.body));
            // Header.
            {
                let line = &lines[0];
                let mut segments = row_segments(source, line);
                while segments.len() < *column {
                    segments.push(" ".to_owned());
                }
                let value = header.as_deref().map_or_else(String::new, escaped);
                let cell = if value.is_empty() {
                    " ".to_owned()
                } else {
                    format!(" {value} ")
                };
                segments.insert(*column, cell);
                texts.push(rebuild_row(source, line, &segments));
            }
            // Delimiter: copy the neighbour's alignment style.
            {
                let line = &lines[1];
                let mut segments = row_segments(source, line);
                let neighbour = if *column > 0 {
                    segments.get(column - 1).cloned()
                } else {
                    segments.first().cloned()
                };
                while segments.len() < *column {
                    segments.push(delimiter_segment(None));
                }
                segments.insert(*column, delimiter_segment(neighbour.as_deref()));
                texts.push(rebuild_row(source, line, &segments));
            }
            // Body rows. Existing formulas shift at/after the new
            // column; the inserted cells themselves carry plain values.
            let column_edit = pkm_formula::rewrite::AxisEdit::Insert(*column as u32);
            for (index, line) in body_lines.iter().enumerate() {
                let mut segments = rewritten_row_segments(
                    source,
                    line,
                    column_edit,
                    pkm_formula::rewrite::Axis::Column,
                );
                while segments.len() < *column {
                    segments.push(" ".to_owned());
                }
                let value = values.get(index).map_or("", String::as_str);
                let cell = if value.is_empty() {
                    " ".to_owned()
                } else {
                    format!(" {} ", escaped(value))
                };
                segments.insert(*column, cell);
                texts.push(rebuild_row(source, line, &segments));
            }
            Ok(line_patch(source, &lines[..2 + parsed.body], &texts))
        }
        TableEdit::DeleteColumn { column } => {
            if *column >= parsed.width || parsed.width < 2 {
                return Err(TableError::OutOfRange);
            }
            let column_edit = pkm_formula::rewrite::AxisEdit::Delete(*column as u32);
            let texts: Vec<String> = lines[..2 + parsed.body]
                .iter()
                .map(|line| {
                    let mut segments = rewritten_row_segments(
                        source,
                        line,
                        column_edit,
                        pkm_formula::rewrite::Axis::Column,
                    );
                    if *column < segments.len() {
                        segments.remove(*column);
                    }
                    rebuild_row(source, line, &segments)
                })
                .collect();
            Ok(line_patch(source, &lines[..2 + parsed.body], &texts))
        }
        TableEdit::MoveColumn { from, to } => {
            if *from >= parsed.width || *to >= parsed.width {
                return Err(TableError::OutOfRange);
            }
            if from == to {
                return Ok(None);
            }
            let column_edit = pkm_formula::rewrite::AxisEdit::Move {
                from: *from as u32,
                to: *to as u32,
            };
            let texts: Vec<String> = lines[..2 + parsed.body]
                .iter()
                .map(|line| {
                    let mut segments = rewritten_row_segments(
                        source,
                        line,
                        column_edit,
                        pkm_formula::rewrite::Axis::Column,
                    );
                    if *from < segments.len() {
                        let moved = segments.remove(*from);
                        let at = (*to).min(segments.len());
                        segments.insert(at, moved);
                    }
                    rebuild_row(source, line, &segments)
                })
                .collect();
            Ok(line_patch(source, &lines[..2 + parsed.body], &texts))
        }
        TableEdit::Sort {
            column,
            direction,
            keep_last,
        } => {
            if *column >= parsed.width {
                return Err(TableError::OutOfRange);
            }
            let sorted = parsed.body.saturating_sub(*keep_last);
            if sorted < 2 {
                return Ok(None);
            }
            let format = number_format(source, &parsed);
            let keys: Vec<SortKey> = body_lines
                .iter()
                .map(|line| {
                    let row = parse_row(source, line.clone());
                    sort_key(source, row.contents.get(*column), &format)
                })
                .collect();
            let mut order: Vec<usize> = (0..parsed.body).collect();
            order[..sorted].sort_by(|&a, &b| {
                compare_keys(&keys[a], &keys[b], *direction == SortDirection::Descending)
            });
            if order.iter().enumerate().all(|(index, &row)| index == row) {
                return Ok(None);
            }
            // References follow their cells to the sorted addresses:
            // the permutation maps each old body row to its new one.
            let mut map: Vec<u32> = vec![0; parsed.body];
            for (new_row, &old_row) in order.iter().enumerate() {
                map[old_row] = new_row as u32;
            }
            let leaked: &'static [u32] = Box::leak(map.into_boxed_slice());
            let edit = pkm_formula::rewrite::AxisEdit::Permute(leaked);
            let texts: Vec<String> = order
                .iter()
                .map(|&index| {
                    let line = &body_lines[index];
                    let segments =
                        rewritten_row_segments(source, line, edit, pkm_formula::rewrite::Axis::Row);
                    rebuild_row(source, line, &segments)
                })
                .collect();
            Ok(line_patch(source, body_lines, &texts))
        }
        TableEdit::FillDown {
            column,
            from_row,
            to_row,
        } => {
            if *from_row == 0
                || *from_row > *to_row
                || *to_row > parsed.body
                || *column >= parsed.width
            {
                return Err(TableError::OutOfRange);
            }
            if from_row == to_row {
                return Ok(None);
            }
            // The source cell's shown content, value part and trailing
            // formula comment alike (escaped pipes stay as written).
            let source_row = parse_row(source, lines[1 + *from_row].clone());
            let content = source_row
                .segments
                .get(*column)
                .map_or("", |segment| segment_content(&source[segment.clone()]))
                .to_owned();
            let span = &body_lines[*from_row - 1..*to_row];
            let texts: Vec<String> = span
                .iter()
                .enumerate()
                .map(|(index, line)| {
                    if index == 0 {
                        source[line.clone()].to_owned()
                    } else {
                        filled_row(source, line, *column, &content)
                    }
                })
                .collect();
            Ok(line_patch(source, span, &texts))
        }
        TableEdit::DuplicateRow { row } => {
            if *row == 0 || *row > parsed.body {
                return Err(TableError::OutOfRange);
            }
            // The copy is an insert before body row `row + 1`: every
            // surviving formula is rewritten for that insert, then the
            // copy (the original row's rebuilt text, edited only by
            // that same insert rewrite when the original itself refers
            // at/after the point -- which it cannot below the insert,
            // and above it keeps reading the same cells) is spliced in
            // right below the original. The copy keeps the original's
            // formula text verbatim: it is rebuilt from the original
            // line's segments rewritten for the insert, exactly like
            // every surviving line, so a relative A1 reference reads
            // the same cell from both rows.
            let edit = pkm_formula::rewrite::AxisEdit::Insert(*row as u32);
            let original = &lines[1 + *row];
            let copy_segments =
                rewritten_row_segments(source, original, edit, pkm_formula::rewrite::Axis::Row);
            let copy = rebuild_row(source, original, &copy_segments);
            let eol = table_eol(source, &range);
            let ending = ending_at(source, original.end);
            if *row < parsed.body {
                // Every body line is rewritten for the insert; the
                // patch covers the copied line plus, when a line above
                // the copy changed, every line from the first body line.
                let mut rewritten: Vec<String> = Vec::with_capacity(parsed.body);
                for line in body_lines.iter() {
                    let segments =
                        rewritten_row_segments(source, line, edit, pkm_formula::rewrite::Axis::Row);
                    rewritten.push(rebuild_row(source, line, &segments));
                }
                let above_changed = rewritten[..*row - 1]
                    .iter()
                    .enumerate()
                    .any(|(i, text)| text != &source[lines[2 + i].clone()]);
                if above_changed {
                    let mut full = String::new();
                    for (index, line_text) in rewritten.iter().enumerate() {
                        full.push_str(line_text);
                        full.push_str(ending_at(source, body_lines[index].end));
                        if index == *row - 1 {
                            full.push_str(&copy);
                            full.push_str(eol);
                        }
                    }
                    let last_ending = ending_at(source, lines[1 + parsed.body].end);
                    if !last_ending.is_empty() && full.ends_with(last_ending) {
                        full.truncate(full.len() - last_ending.len());
                    }
                    return Ok(Some(Patch {
                        start: lines[2].start,
                        end: lines[1 + parsed.body].end,
                        replacement: full,
                    }));
                }
                let mut replacement = String::new();
                replacement.push_str(&rewritten[*row - 1]);
                replacement.push_str(ending);
                replacement.push_str(&copy);
                replacement.push_str(eol);
                for (offset, rewritten_line) in rewritten[*row..].iter().enumerate() {
                    if offset > 0 {
                        replacement.push_str(ending_at(source, lines[1 + *row + offset].end));
                    }
                    replacement.push_str(rewritten_line);
                }
                return Ok(Some(Patch {
                    start: original.start,
                    end: lines[1 + parsed.body].end,
                    replacement,
                }));
            }
            // Duplicating the last body row: the copy is appended after
            // it. Formulas above may reference the last row, so when
            // any of them is rewritten the patch widens to the first
            // body line.
            let mut texts: Vec<String> = Vec::with_capacity(parsed.body);
            for line in body_lines.iter() {
                let segments =
                    rewritten_row_segments(source, line, edit, pkm_formula::rewrite::Axis::Row);
                texts.push(rebuild_row(source, line, &segments));
            }
            let any_changed = texts
                .iter()
                .enumerate()
                .any(|(i, text)| text != &source[body_lines[i].clone()]);
            if !any_changed {
                let at = original.end;
                if ending.is_empty() {
                    return Ok(Some(Patch {
                        start: at,
                        end: at,
                        replacement: format!("{eol}{copy}"),
                    }));
                }
                return Ok(Some(Patch {
                    start: at + ending.len(),
                    end: at + ending.len(),
                    replacement: format!("{copy}{eol}"),
                }));
            }
            let mut full = String::new();
            for (index, text) in texts.iter().enumerate() {
                if index > 0 {
                    full.push_str(ending_at(source, body_lines[index - 1].end));
                }
                full.push_str(text);
            }
            full.push_str(ending);
            full.push_str(&copy);
            Ok(Some(Patch {
                start: lines[2].start,
                end: original.end,
                replacement: full,
            }))
        }
        TableEdit::DuplicateColumn { column } => {
            if *column >= parsed.width {
                return Err(TableError::OutOfRange);
            }
            let column_edit = pkm_formula::rewrite::AxisEdit::Insert((*column + 1) as u32);
            let mut texts: Vec<String> = Vec::with_capacity(lines.len().min(2 + parsed.body));
            // Header: the copy's name is the source name plus the next
            // free numeric suffix, so `[Name]` keeps reading the
            // original. Names compare as shown text.
            {
                let line = &lines[0];
                let header_row = parse_row(source, line.clone());
                let names: Vec<String> = header_row
                    .contents
                    .iter()
                    .map(|content| shown(&source[content.clone()]))
                    .collect();
                let base = names[*column].clone();
                let mut suffix = 2u32;
                while names.iter().any(|name| name == &format!("{base} {suffix}")) {
                    suffix += 1;
                }
                let copied = format!("{base} {suffix}");
                let mut segments = rewritten_row_segments(
                    source,
                    line,
                    column_edit,
                    pkm_formula::rewrite::Axis::Column,
                );
                let copy_segment = {
                    let source_segment = segments[*column].clone();
                    let lead =
                        source_segment.len() - source_segment.trim_start_matches([' ', '\t']).len();
                    let trail =
                        source_segment.len() - source_segment.trim_end_matches([' ', '\t']).len();
                    let opens = if lead == 0 {
                        " ".to_owned()
                    } else {
                        source_segment[..lead].to_owned()
                    };
                    let closes = if trail == 0 {
                        " ".to_owned()
                    } else {
                        source_segment[source_segment.len() - trail.min(source_segment.len())..]
                            .to_owned()
                    };
                    format!("{opens}{}{closes}", escaped(&copied))
                };
                segments.insert(*column + 1, copy_segment);
                texts.push(rebuild_row(source, line, &segments));
            }
            // Delimiter: the source segment verbatim (alignment style
            // and spacing travel with the column).
            {
                let line = &lines[1];
                let mut segments = row_segments(source, line);
                let source_segment = segments.get(*column).cloned().unwrap_or_default();
                while segments.len() <= *column {
                    segments.push(" ".to_owned());
                }
                segments.insert(*column + 1, source_segment);
                texts.push(rebuild_row(source, line, &segments));
            }
            // Body rows: survivors rewritten for the insert. The copy's
            // cells are taken from the *unedited* source row (the same
            // segments the unrewritten row holds), so the copy keeps
            // the original's formula text verbatim; only the surviving
            // cells' references shift.
            for line in body_lines.iter() {
                let mut segments = rewritten_row_segments(
                    source,
                    line,
                    column_edit,
                    pkm_formula::rewrite::Axis::Column,
                );
                let source_segment = row_segments(source, line)
                    .get(*column)
                    .cloned()
                    .unwrap_or_else(|| " ".to_owned());
                let at = (*column + 1).min(segments.len());
                segments.insert(at, source_segment);
                texts.push(rebuild_row(source, line, &segments));
            }
            Ok(line_patch(source, &lines[..2 + parsed.body], &texts))
        }
        TableEdit::SetAlignment { column, alignment } => {
            if *column >= parsed.width {
                return Err(TableError::OutOfRange);
            }
            let line = &lines[1];
            let mut segments = row_segments(source, line);
            let Some(segment) = segments.get(*column).cloned() else {
                return Err(TableError::OutOfRange);
            };
            segments[*column] = aligned_segment(&segment, *alignment);
            if segments[*column] == segment {
                return Ok(None);
            }
            let text = rebuild_row(source, line, &segments);
            Ok(line_patch(source, &lines[1..2], &[text]))
        }
    }
}

/// The byte ranges of every Markdown table of `source`, for hosts that
/// choose a table by index.
pub fn table_ranges(source: &str) -> Vec<Range<usize>> {
    let all = lines(source, 0..source.len());
    let mut out = Vec::new();
    let mut index = 0;
    while index + 1 < all.len() {
        let first = &source[all[index].clone()];
        let second = &source[all[index + 1].clone()];
        if first.contains('|') && second.contains('|') && second.contains('-') {
            let mut end = all[index + 1].end;
            let mut next = index + 2;
            while next < all.len()
                && !source[all[next].clone()].trim().is_empty()
                && source[all[next].clone()].contains('|')
            {
                end = all[next].end;
                next += 1;
            }
            out.push(all[index].start..end);
            index = next;
        } else {
            index += 1;
        }
    }
    out
}

/// A Markdown table as CSV text: the same shown cell texts, quoted where
/// CSV needs it, with the note's line ending. Formulas are not part of a
/// Markdown table, so nothing is dropped here.
pub fn table_to_csv(source: &str, range: Range<usize>) -> Result<String, TableError> {
    let parsed = parse_table(source, range)?;
    let eol = if source[parsed.lines[0].end..].starts_with("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let mut out = String::new();
    for (index, line) in parsed.lines.iter().enumerate() {
        if index == 1 {
            continue; // the alignment row is Markdown syntax, not data
        }
        let row = parse_row(source, line.clone());
        let cells = row
            .contents
            .iter()
            .map(|content| crate::sheet::quote(&shown(&source[content.clone()]), ','))
            .collect::<Vec<_>>();
        out.push_str(&cells.join(","));
        out.push_str(eol);
    }
    Ok(out)
}

/// CSV text as a Markdown table: every cell is escaped for pipes and the
/// shown values of formula cells are written, never the formulas. The
/// caller replaces a table with this text through one revision-checked edit.
/// `others` are the sheets that the formulas read; without one of them the
/// text would hold an error for good, so that is refused.
pub fn csv_to_markdown_table(
    csv: &str,
    delimiter: Option<char>,
    others: Vec<crate::sheet::WorkbookSheet>,
) -> Result<String, crate::csv_block::CsvBlockError> {
    let rows = crate::sheet::texts(csv, delimiter)?;
    let others = crate::sheet::sheets_needed(&rows, |name| {
        let name = name.to_lowercase();
        let found = others.iter().find(|one| one.name.to_lowercase() == name);
        found.cloned()
    })
    .map_err(crate::csv_block::CsvBlockError::MissingSheet)?;
    let values = crate::sheet::values_among(csv, delimiter, others).ok();
    let sheet = crate::sheet::parse_ex(csv, delimiter).ok();
    let width = sheet
        .as_ref()
        .map(|sheet| {
            sheet
                .rows
                .iter()
                .map(|row| row.cells.len())
                .max()
                .unwrap_or(0)
        })
        .unwrap_or(0);
    if width == 0 {
        return Ok(String::new());
    }
    let text = |row: usize, column: usize| -> String {
        let raw = sheet
            .as_ref()
            .and_then(|sheet| sheet.rows.get(row))
            .and_then(|record| record.cells.get(column))
            .map(|cell| cell.value.clone())
            .unwrap_or_default();
        let computed = values
            .as_ref()
            .and_then(|values| values.get(row))
            .and_then(|values| values.get(column))
            .and_then(|value| value.clone());
        escaped(&computed.unwrap_or(raw))
    };
    let mut out = String::new();
    out.push('|');
    for column in 0..width {
        out.push(' ');
        out.push_str(&text(0, column));
        out.push_str(" |");
    }
    out.push('\n');
    out.push('|');
    for _ in 0..width {
        out.push_str(" --- |");
    }
    out.push('\n');
    if let Some(sheet) = sheet.as_ref() {
        for row in 1..sheet.rows.len() {
            out.push('|');
            for column in 0..width {
                out.push(' ');
                out.push_str(&text(row, column));
                out.push_str(" |");
            }
            out.push('\n');
        }
    }
    Ok(out)
}

/// [`plan_table_edit`] as JSON for the apps: `{"start_byte", "end_byte",
/// "replacement"}`, `null` when nothing changes, or `{"error"}` in words.
pub fn table_edit_json(source: &str, start: usize, end: usize, edit: &TableEdit) -> String {
    match plan_table_edit(source, start..end, edit) {
        Ok(Some(patch)) => format!(
            "{{\"start_byte\":{},\"end_byte\":{},\"replacement\":{}}}",
            patch.start,
            patch.end,
            crate::sheet::json_string(&patch.replacement)
        ),
        Ok(None) => "null".to_owned(),
        Err(error) => format!(
            "{{\"error\":{}}}",
            crate::sheet::json_string(&error.to_string())
        ),
    }
}

/// [`plan_table_edit`] from its JSON form (`{"op": …}` as hosts send):
/// the patch JSON, `null`, `{"error"}` in words, or `{"error":
/// "invalid_request"}` when the JSON is not a table edit.
pub fn table_edit_request_json(source: &str, start: usize, end: usize, request: &str) -> String {
    match serde_json::from_str::<TableEdit>(request) {
        Ok(edit) => table_edit_json(source, start, end, &edit),
        Err(_) => "{\"error\":\"invalid_request\"}".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edit(source: &str, row: usize, column: usize, value: &str) -> Result<String, TableError> {
        let start = source
            .find('|')
            .map_or(0, |pipe| source[..pipe].rfind('\n').map_or(0, |n| n + 1));
        let end = source.len();
        Ok(match set_cell(source, start..end, row, column, value)? {
            Some(patch) => format!(
                "{}{}{}",
                &source[..patch.start],
                patch.replacement,
                &source[patch.end..]
            ),
            None => source.to_owned(),
        })
    }

    #[test]
    fn a_cell_edit_keeps_padding_alignment_and_line_endings() {
        let table = "Intro\r\n\r\n| Part  | Qty |\r\n|:------|----:|\r\n| Valve |   2 |\r\n| Pump  |     |\r\n";
        assert_eq!(
            edit(table, 1, 1, "3").unwrap(),
            table.replace("|   2 |", "|   3 |")
        );
        // An empty cell with padding takes the value inside it.
        assert_eq!(
            edit(table, 2, 1, "1").unwrap(),
            table.replace("| Pump  |     |", "| Pump  | 1   |")
        );
        assert_eq!(
            edit(table, 0, 0, "Item").unwrap(),
            table.replace("| Part  |", "| Item  |")
        );
        // Unchanged values change nothing; the delimiter row is not a row.
        assert_eq!(edit(table, 1, 0, " Valve ").unwrap(), table);
        assert_eq!(edit(table, 3, 0, "x"), Err(TableError::OutOfRange));
        assert_eq!(edit(table, 1, 2, "x"), Err(TableError::OutOfRange));
        // A row index at the top of the range (from host JSON) is out of
        // range, never an overflowed lookup of the header row.
        assert_eq!(edit(table, usize::MAX, 0, "x"), Err(TableError::OutOfRange));
    }

    #[test]
    fn pipes_are_escaped_and_rows_without_outer_pipes_work() {
        let table = "a | b\n--|--\nx | y\n";
        assert_eq!(
            edit(table, 1, 1, "c|d").unwrap(),
            "a | b\n--|--\nx | c\\|d\n"
        );
        // An escaped pipe in a cell is one cell; editing the next keeps it.
        let escaped = "| a | b |\n|---|---|\n| x \\| y | z |\n";
        assert_eq!(
            edit(escaped, 1, 1, "w").unwrap(),
            "| a | b |\n|---|---|\n| x \\| y | w |\n"
        );
        assert_eq!(edit(escaped, 1, 0, "x | y").unwrap(), escaped);
        // Line breaks become spaces.
        assert_eq!(
            edit(table, 1, 0, "p\nq").unwrap(),
            "a | b\n--|--\np q | y\n"
        );
    }

    #[test]
    fn short_rows_and_tight_cells_grow() {
        let short = "| a | b | c |\n|---|---|---|\n| x |\n";
        assert_eq!(
            edit(short, 1, 2, "z").unwrap(),
            "| a | b | c |\n|---|---|---|\n| x | | z |\n"
        );
        let tight = "|a|b|\n|-|-|\n|x||\n";
        assert_eq!(edit(tight, 1, 1, "y").unwrap(), "|a|b|\n|-|-|\n|x| y |\n");
        assert_eq!(edit(tight, 1, 0, "").unwrap(), "|a|b|\n|-|-|\n|||\n");
        let open = "a | b\n--|--\nx\n";
        assert_eq!(edit(open, 1, 1, "y").unwrap(), "a | b\n--|--\nx | y\n");
        // Not a table, or a range that splits a character.
        assert_eq!(
            set_cell("just text\n", 0..10, 0, 0, "x"),
            Err(TableError::NotATable)
        );
        assert_eq!(
            set_cell("é|a\n-|-\n", 1..8, 0, 0, "x"),
            Err(TableError::NotATable)
        );
    }
    fn apply_edit(source: &str, edit: &TableEdit) -> Result<String, TableError> {
        let start = source
            .find('|')
            .map_or(0, |pipe| source[..pipe].rfind('\n').map_or(0, |n| n + 1));
        let patch = plan_table_edit(source, start..source.len(), edit)?;
        Ok(match patch {
            Some(patch) => format!(
                "{}{}{}",
                &source[..patch.start],
                patch.replacement,
                &source[patch.end..]
            ),
            None => source.to_owned(),
        })
    }

    fn ins_row(row: usize, values: &[&str]) -> TableEdit {
        TableEdit::InsertRow {
            row,
            values: values.iter().map(|value| value.to_string()).collect(),
        }
    }

    #[test]
    fn insert_and_delete_rows_keep_every_other_byte() {
        let table =
            "Before\r\n\r\n| A | B |\r\n|---|--:|\r\n| 1 | 2 |\r\n| 3 | 4 |\r\n\r\nAfter\r\n";
        assert_eq!(
            apply_edit(table, &ins_row(2, &["x", "y"])).unwrap(),
            "Before\r\n\r\n| A | B |\r\n|---|--:|\r\n| 1 | 2 |\r\n| x | y |\r\n| 3 | 4 |\r\n\r\nAfter\r\n"
        );
        assert_eq!(
            apply_edit(table, &ins_row(1, &["only"])).unwrap(),
            table.replace("| 1 | 2 |\r\n", "| only | |\r\n| 1 | 2 |\r\n")
        );
        // Appending, values escaped, and a missing trailing cell empty.
        assert_eq!(
            apply_edit(table, &ins_row(3, &["a|b"])).unwrap(),
            table.replace("| 3 | 4 |\r\n", "| 3 | 4 |\r\n| a\\|b | |\r\n")
        );
        assert_eq!(
            apply_edit(table, &TableEdit::DeleteRow { row: 1 }).unwrap(),
            table.replace("| 1 | 2 |\r\n", "")
        );
        // Deleting a ragged row and the last row at EOF without newline.
        let ragged = "| a | b | c |\n|---|---|---|\n| x |\n| y | z |\n";
        assert_eq!(
            apply_edit(ragged, &TableEdit::DeleteRow { row: 1 }).unwrap(),
            "| a | b | c |\n|---|---|---|\n| y | z |\n"
        );
        let eof = "| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |";
        assert_eq!(
            apply_edit(eof, &TableEdit::DeleteRow { row: 2 }).unwrap(),
            "| a | b |\n|---|---|\n| 1 | 2 |"
        );
        assert_eq!(
            apply_edit(eof, &ins_row(3, &["5", "6"])).unwrap(),
            "| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n| 5 | 6 |"
        );
        assert_eq!(
            apply_edit(table, &ins_row(0, &[])),
            Err(TableError::OutOfRange)
        );
        assert_eq!(
            apply_edit(table, &ins_row(4, &[])),
            Err(TableError::OutOfRange)
        );
        assert_eq!(
            apply_edit(table, &ins_row(1, &["a", "b", "c"])),
            Err(TableError::OutOfRange)
        );
        assert_eq!(
            apply_edit(table, &TableEdit::DeleteRow { row: 3 }),
            Err(TableError::OutOfRange)
        );
    }

    #[test]
    fn move_row_and_insert_delete_move_column() {
        let table = "| A | B | C |\n|:--|--:|:-:|\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n| 7 | 8 | 9 |\n";
        assert_eq!(
            apply_edit(table, &TableEdit::MoveRow { from: 1, to: 3 }).unwrap(),
            "| A | B | C |\n|:--|--:|:-:|\n| 4 | 5 | 6 |\n| 7 | 8 | 9 |\n| 1 | 2 | 3 |\n"
        );
        assert_eq!(
            apply_edit(table, &TableEdit::MoveRow { from: 3, to: 1 }).unwrap(),
            "| A | B | C |\n|:--|--:|:-:|\n| 7 | 8 | 9 |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n"
        );
        assert_eq!(
            apply_edit(table, &TableEdit::MoveRow { from: 2, to: 2 }).unwrap(),
            table
        );
        assert_eq!(
            apply_edit(
                table,
                &TableEdit::InsertColumn {
                    column: 1,
                    header: Some("New".to_owned()),
                    values: vec!["a".to_owned(), "b".to_owned()],
                },
            )
            .unwrap(),
            "| A | New | B | C |\n|:--|:--|--:|:-:|\n| 1 | a | 2 | 3 |\n| 4 | b | 5 | 6 |\n| 7 | | 8 | 9 |\n"
        );
        assert_eq!(
            apply_edit(table, &TableEdit::DeleteColumn { column: 0 }).unwrap(),
            "| B | C |\n|--:|:-:|\n| 2 | 3 |\n| 5 | 6 |\n| 8 | 9 |\n"
        );
        assert_eq!(
            apply_edit(table, &TableEdit::MoveColumn { from: 0, to: 2 }).unwrap(),
            "| B | C | A |\n|--:|:-:|:--|\n| 2 | 3 | 1 |\n| 5 | 6 | 4 |\n| 8 | 9 | 7 |\n"
        );
        // Appending a column, and refusing to delete the last one.
        assert_eq!(
            apply_edit(
                table,
                &TableEdit::InsertColumn {
                    column: 3,
                    header: None,
                    values: vec![],
                },
            )
            .unwrap(),
            "| A | B | C | |\n|:--|--:|:-:|:-:|\n| 1 | 2 | 3 | |\n| 4 | 5 | 6 | |\n| 7 | 8 | 9 | |\n"
        );
        let one = "| A |\n|---|\n| 1 |\n";
        assert_eq!(
            apply_edit(one, &TableEdit::DeleteColumn { column: 0 }),
            Err(TableError::OutOfRange)
        );
        assert_eq!(
            apply_edit(
                table,
                &TableEdit::InsertColumn {
                    column: 4,
                    header: None,
                    values: vec![],
                },
            ),
            Err(TableError::OutOfRange)
        );
    }

    #[test]
    fn column_edits_keep_cell_text_verbatim() {
        let table = "| Item | Qty | Total |\n|---|--:|--:|\n| Valve | 2 | 0 %% =B2*10 %% |\n| Pump | 1 | 0 %% =B3*10 %% |\n";
        let moved = apply_edit(table, &TableEdit::MoveColumn { from: 2, to: 0 }).unwrap();
        // Markdown cells are plain text: a `%% … %%` cell moves verbatim and
        // no references are rewritten (formulas live only in CSV).
        assert_eq!(
            moved,
            "| Total | Item | Qty |\n|--:|---|--:|\n| 0 %% =B2*10 %% | Valve | 2 |\n| 0 %% =B3*10 %% | Pump | 1 |\n"
        );
        assert!(moved.contains("%% =B2*10 %% | Valve"));
    }

    #[test]
    fn sort_is_numeric_aware_stable_and_keeps_empties_last() {
        let table = "| Name | N |\n|---|---|\n| b | 10 |\n| a | 2 |\n| c | 10 |\n| d | |\n| e | x |\n| f | 1 |\n";
        let asc = TableEdit::Sort {
            column: 1,
            direction: SortDirection::Ascending,
            keep_last: 0,
        };
        assert_eq!(
            apply_edit(table, &asc).unwrap(),
            "| Name | N |\n|---|---|\n| f | 1 |\n| a | 2 |\n| b | 10 |\n| c | 10 |\n| e | x |\n| d | |\n"
        );
        let desc = TableEdit::Sort {
            column: 1,
            direction: SortDirection::Descending,
            keep_last: 0,
        };
        assert_eq!(
            apply_edit(table, &desc).unwrap(),
            "| Name | N |\n|---|---|\n| e | x |\n| b | 10 |\n| c | 10 |\n| a | 2 |\n| f | 1 |\n| d | |\n"
        );
        // Text ignores case; equal keys keep their order (b before c above).
        let words = "| W |\n|---|\n| Banana |\n| apple |\n| Cherry |\n";
        assert_eq!(
            apply_edit(
                words,
                &TableEdit::Sort {
                    column: 0,
                    direction: SortDirection::Ascending,
                    keep_last: 0,
                },
            )
            .unwrap(),
            "| W |\n|---|\n| apple |\n| Banana |\n| Cherry |\n"
        );
        // Decimal-comma numbers sort by value, not as text.
        let commas = "| N |\n|---|\n| 2,5 |\n| 10,1 |\n| 1,9 |\n";
        assert_eq!(
            apply_edit(commas, &asc_column()).unwrap(),
            "| N |\n|---|\n| 1,9 |\n| 2,5 |\n| 10,1 |\n"
        );
        // Already sorted changes nothing.
        let sorted = "| N |\n|---|\n| 1 |\n| 2 |\n";
        assert_eq!(apply_edit(sorted, &asc_column()).unwrap(), sorted);
        assert_eq!(
            apply_edit(
                sorted,
                &TableEdit::Sort {
                    column: 5,
                    direction: SortDirection::Ascending,
                    keep_last: 0,
                }
            ),
            Err(TableError::OutOfRange)
        );
    }

    fn asc_column() -> TableEdit {
        TableEdit::Sort {
            column: 0,
            direction: SortDirection::Ascending,
            keep_last: 0,
        }
    }

    #[test]
    fn set_cell_through_the_planner_and_bad_tables() {
        let table = "| A | B |\n|---|---|\n| x \\| y | 2 |\n";
        assert_eq!(
            apply_edit(
                table,
                &TableEdit::SetCell {
                    row: 1,
                    column: 0,
                    value: "p|q".to_owned(),
                },
            )
            .unwrap(),
            "| A | B |\n|---|---|\n| p\\|q | 2 |\n"
        );
        assert_eq!(
            plan_table_edit("just text\n", 0..10, &ins_row(1, &[])),
            Err(TableError::NotATable)
        );
        // JSON in, patch JSON out; unknown ops are invalid requests.
        let json = table_edit_request_json(table, 0, table.len(), r#"{"op":"delete_row","row":1}"#);
        assert_eq!(
            json,
            format!(
                "{{\"start_byte\":{},\"end_byte\":{},\"replacement\":\"\"}}",
                table.find("| x").unwrap() - 1,
                table.len()
            )
        );
        assert_eq!(
            table_edit_request_json(table, 0, table.len(), r#"{"op":"warp"}"#),
            "{\"error\":\"invalid_request\"}"
        );
        assert_eq!(
            table_edit_request_json(table, 0, table.len(), r#"{"op":"sort","column":1}"#),
            "null"
        );
    }
}
