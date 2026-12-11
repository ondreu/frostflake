//! Markdown (GFM) tables: one cell edit as one byte patch, every other byte
//! of the note kept, padding and alignment rows included.

use std::fmt;
use std::ops::Range;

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

impl std::error::Error for TableError {}

/// A row's cells: each cell's whole segment between pipes, and its content
/// (the segment without surrounding spaces), as byte ranges of the note.
pub(crate) struct Row {
    pub(crate) segments: Vec<Range<usize>>,
    pub(crate) contents: Vec<Range<usize>>,
    /// Whether the row ends with a pipe; where new cells go.
    trailing_pipe: bool,
    end: usize,
}

pub(crate) fn parse_row(source: &str, line: Range<usize>) -> Row {
    let bytes = source.as_bytes();
    let mut start = line.start;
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
        _ => all.get(row + 1).cloned().ok_or(TableError::OutOfRange)?,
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
}
