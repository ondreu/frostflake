//! CSV and TSV fenced blocks inside a note.
//!
//! The note stays an ordinary Markdown file: Obsidian sees a code block,
//! the app sees the same grid as a `.csv` attachment. A block's body is
//! edited by shifting the shared `sheet` byte patches into note coordinates;
//! only the edited cell bytes change, never the fence, frontmatter, comments
//! or line endings.

use std::ops::Range;

use serde::Deserialize;

use crate::sheet::{self, Patch};

/// Why a block operation could not be planned.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CsvBlockError {
    /// There is no `csv`/`tsv` fence at this index.
    NotFound { index: usize },
    /// The body is not CSV (an unclosed quote).
    InvalidSheet(String),
    /// The new value would close the fence or end the block.
    UnsafeReplacement,
}

impl std::fmt::Display for CsvBlockError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound { index } => write!(formatter, "there is no CSV block at index {index}"),
            Self::InvalidSheet(error) => write!(formatter, "{error}"),
            Self::UnsafeReplacement => formatter.write_str("that value would end the CSV block"),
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

/// A block as one JSON object for apps: its range, info, delimiter, grid
/// and display values (formula values are shown, never written).
pub fn csv_block_json(source: &str, index: usize) -> Result<String, CsvBlockError> {
    let block = at(source, index)?;
    let body = &source[block.body.clone()];
    let grid: serde_json::Value =
        serde_json::from_str(&sheet::sheet_json_ex(body, Some(block.delimiter)))
            .unwrap_or(serde_json::Value::Null);
    let values: serde_json::Value =
        serde_json::from_str(&sheet::sheet_formulas_json_ex(body, Some(block.delimiter)))
            .unwrap_or(serde_json::Value::Null);
    let values = values
        .get("values")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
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
    ReplaceRows {
        rows: Vec<Vec<String>>,
    },
}

/// Plans one edit inside a block as a note-level byte patch. `None` when
/// nothing changes. The replacement is refused when it would introduce a
/// line that closes the fence.
pub fn edit(
    source: &str,
    index: usize,
    edit: &CsvBlockEdit,
) -> Result<Option<Patch>, CsvBlockError> {
    let block = at(source, index)?;
    let body = &source[block.body.clone()];
    let sheet = sheet::parse_ex(body, Some(block.delimiter))
        .map_err(|error| CsvBlockError::InvalidSheet(error.to_string()))?;
    let patch = match edit {
        CsvBlockEdit::SetCell { row, column, value } => sheet.set(body, *row, *column, value),
        CsvBlockEdit::InsertRow { row, values } => {
            let values: Vec<&str> = values.iter().map(String::as_str).collect();
            sheet.insert_row(body, *row, &values)
        }
        CsvBlockEdit::DeleteRow { row } => sheet.delete_row(body, *row),
        CsvBlockEdit::ReplaceRows { rows } => {
            let delimiter = block.delimiter.to_string();
            let replacement: String = rows
                .iter()
                .map(|row| {
                    let record = if row.len() == 1 && row[0].is_empty() {
                        "\"\"".to_owned()
                    } else {
                        row.iter()
                            .map(|value| sheet::quote(value, block.delimiter))
                            .collect::<Vec<_>>()
                            .join(&delimiter)
                    };
                    record + block.eol
                })
                .collect();
            Some(Patch {
                start: 0,
                end: body.len(),
                replacement,
            })
        }
    };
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
    Ok(Some(Patch {
        start: block.body.start + patch.start,
        end: block.body.start + patch.end,
        replacement: patch.replacement,
    }))
}

/// `edit` as JSON: a byte patch, `null`, or `{"error"}`.
pub fn edit_json(source: &str, index: usize, request: &str) -> String {
    let request_edit: CsvBlockEdit = match serde_json::from_str(request) {
        Ok(edit) => edit,
        Err(_) => return "{\"error\":\"invalid_request\"}".to_owned(),
    };
    match edit(source, index, &request_edit) {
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
/// formulas, as one note-level patch.
pub fn block_to_table(source: &str, index: usize) -> Result<Patch, CsvBlockError> {
    let block = at(source, index)?;
    let body = &source[block.body.clone()];
    let markdown = crate::table::csv_to_markdown_table(body, Some(block.delimiter));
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
}
