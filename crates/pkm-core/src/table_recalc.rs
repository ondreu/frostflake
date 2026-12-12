//! Table formulas as byte patches: reads a GFM table's formula cells
//! (`value %% =FORMULA %%`), evaluates them with `pkm-formula`, and returns
//! one patch per value part whose text changed. Every other byte of the
//! note stays as it was. See docs/table-formulas.md.

use std::ops::Range;

use pkm_formula::{Cell, NumberFormat, Table, Value};

use crate::sheet::Patch;
use crate::table::{TableError, escaped, lines, parse_row, shown};

/// A cell's content split at a trailing `%% … %%` comment.
struct Split {
    /// The text before the comment, without the spaces before `%%`.
    value: Range<usize>,
    /// Where the comment's opening `%%` starts.
    comment: usize,
    /// The comment's text between the markers.
    inner: Range<usize>,
}

/// The opening `%%` of the cell's trailing comment: the last `%%`
/// whose following text (after blanks) starts with `=`, so a `%%`
/// inside a formula string on the way there is not mistaken for the
/// comment's start; without a formula, the last `%%` (a plain trailing
/// comment). None when there is no trailing comment.
pub(crate) fn trailing_formula_open(body: &str) -> Option<usize> {
    body.match_indices("%%")
        .map(|(at, _)| at)
        .filter(|&open| {
            body[open + 2..]
                .trim_start_matches([' ', '\t', '\u{a0}'])
                .starts_with('=')
        })
        .last()
}

fn trailing_open(body: &str) -> Option<usize> {
    trailing_formula_open(body).or_else(|| body.rfind("%%"))
}

/// The trailing comment of the cell content at `content`, if it has one.
fn split(source: &str, content: Range<usize>) -> Option<Split> {
    let text = &source[content.clone()];
    let body = text.strip_suffix("%%")?;
    let open = trailing_open(body)?;
    let before = text[..open].trim_end_matches([' ', '\t', '\u{a0}']);
    Some(Split {
        value: content.start..content.start + before.len(),
        comment: content.start + open,
        inner: content.start + open + 2..content.start + body.len(),
    })
}

/// A formula cell's text after `=`, or None when the comment is not a
/// formula.
fn formula(source: &str, split: &Split) -> Option<String> {
    let inner = source[split.inner.clone()].trim_start_matches([' ', '\t', '\u{a0}']);
    inner
        .strip_prefix('=')
        .map(|rest| shown(rest).trim().to_owned())
}

/// A body cell that holds a formula, and where its value part is.
struct FormulaCell {
    row: usize,
    column: usize,
    value: Range<usize>,
    comment: usize,
}

/// The patches that bring every formula cell of the table at `range` (an
/// edit unit of kind `table`) up to date, sorted and non-overlapping.
/// Empty when every value is current.
pub fn recalculate_table(source: &str, range: Range<usize>) -> Result<Vec<Patch>, TableError> {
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
    let header_row = parse_row(source, all[0].clone());
    let mut header = Vec::with_capacity(header_row.contents.len());
    let mut format = None;
    for content in &header_row.contents {
        let text = match split(source, content.clone()) {
            Some(split) => {
                if format.is_none() {
                    format = pkm_formula::number::parse_override(&source[split.inner.clone()]);
                }
                &source[split.value.clone()]
            }
            None => &source[content.clone()],
        };
        header.push(shown(text.trim_start_matches('\u{feff}')));
    }
    let width = header.len();
    let mut rows = Vec::new();
    let mut cells = Vec::new();
    for (index, line) in all[2..].iter().enumerate() {
        if source[line.clone()].trim().is_empty() {
            break;
        }
        let row = parse_row(source, line.clone());
        let mut out = Vec::with_capacity(row.contents.len().min(width));
        for (column, content) in row.contents.iter().take(width).enumerate() {
            let parts = split(source, content.clone());
            let text = parts.as_ref().and_then(|parts| formula(source, parts));
            match (parts, text) {
                (Some(parts), Some(text)) => {
                    cells.push(FormulaCell {
                        row: index,
                        column,
                        value: parts.value,
                        comment: parts.comment,
                    });
                    out.push(Cell::Formula(text));
                }
                (Some(parts), None) => out.push(Cell::Plain(shown(&source[parts.value]))),
                (None, _) => out.push(Cell::Plain(shown(&source[content.clone()]))),
            }
        }
        rows.push(out);
    }
    let format = format.unwrap_or_else(|| {
        pkm_formula::number::infer(rows.iter().flatten().filter_map(|cell| match cell {
            Cell::Plain(text) => Some(text.as_str()),
            Cell::Formula(_) => None,
        }))
    });
    let table = Table {
        header,
        rows,
        format,
    };
    let results = pkm_formula::recalculate(&table);
    let mut patches = Vec::new();
    for cell in cells {
        let Some(value) = &results[cell.row][cell.column] else {
            continue;
        };
        let new = render(value, &table.format);
        let old = &source[cell.value.clone()];
        if old == new {
            continue;
        }
        patches.push(match (old.is_empty(), new.is_empty()) {
            (true, _) => Patch {
                start: cell.comment,
                end: cell.comment,
                replacement: format!("{new} "),
            },
            (false, true) => Patch {
                start: cell.value.start,
                end: cell.comment,
                replacement: String::new(),
            },
            (false, false) => Patch {
                start: cell.value.start,
                end: cell.value.end,
                replacement: new,
            },
        });
    }
    Ok(patches)
}

/// A value as cell text: rendered, then escaped as any table cell.
fn render(value: &Value, format: &NumberFormat) -> String {
    escaped(&pkm_formula::render(value, format))
}

/// The byte ranges of the note's tables, in order: the ranges
/// [`recalculate_table`] takes.
pub fn table_ranges(source: &str) -> Vec<Range<usize>> {
    crate::blocks::blocks(source)
        .into_iter()
        .filter(|block| block.kind == crate::blocks::BlockKind::Table)
        .map(|block| block.start..block.end)
        .collect()
}

/// One patch with the same effect as `patches` (sorted, non-overlapping):
/// from the first one's start to the last one's end, the bytes between
/// them copied. None for no patches.
pub fn covering_patch(source: &str, patches: &[Patch]) -> Option<Patch> {
    let first = patches.first()?;
    let last = patches.last()?;
    let mut replacement = String::new();
    let mut at = first.start;
    for patch in patches {
        replacement.push_str(&source[at..patch.start]);
        replacement.push_str(&patch.replacement);
        at = patch.end;
    }
    Some(Patch {
        start: first.start,
        end: last.end,
        replacement,
    })
}

/// [`recalculate_table`] as JSON for the apps: `{"patches": [{"start_byte",
/// "end_byte", "replacement"}]}` (empty when nothing changes) or
/// `{"error"}` in words.
pub fn recalculate_table_json(source: &str, start: usize, end: usize) -> String {
    match recalculate_table(source, start..end) {
        Ok(patches) => serde_json::json!({
            "patches": patches
                .iter()
                .map(|patch| serde_json::json!({
                    "start_byte": patch.start,
                    "end_byte": patch.end,
                    "replacement": patch.replacement,
                }))
                .collect::<Vec<_>>(),
        })
        .to_string(),
        Err(error) => serde_json::json!({ "error": error.to_string() }).to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apply(source: &str, patches: &[Patch]) -> String {
        let mut out = source.to_owned();
        for patch in patches.iter().rev() {
            out.replace_range(patch.start..patch.end, &patch.replacement);
        }
        out
    }

    /// Recalculates the first table, checks that bytes outside the patches
    /// are kept, that the covering patch writes the same bytes, and that a
    /// second recalculation changes nothing; returns the new note.
    fn recalc(source: &str) -> String {
        let range = table_ranges(source)[0].clone();
        let patches = recalculate_table(source, range.clone()).unwrap();
        let mut at = 0;
        for patch in &patches {
            assert!(patch.start >= at && patch.end >= patch.start, "{patches:?}");
            assert!(range.contains(&patch.start) || patch.start == range.end);
            at = patch.end;
        }
        let out = apply(source, &patches);
        // Every byte outside the patches is kept: compare the gaps.
        let mut old_at = 0;
        let mut new_at = 0;
        for patch in &patches {
            let gap = patch.start - old_at;
            assert_eq!(&source[old_at..patch.start], &out[new_at..new_at + gap]);
            old_at = patch.end;
            new_at += gap + patch.replacement.len();
        }
        assert_eq!(&source[old_at..], &out[new_at..]);
        if let Some(covering) = covering_patch(source, &patches) {
            assert_eq!(apply(source, &[covering]), out);
        }
        let again = table_ranges(&out)[0].clone();
        assert_eq!(recalculate_table(&out, again).unwrap(), vec![]);
        out
    }

    #[test]
    fn values_change_and_everything_else_stays() {
        let note = "\u{feff}| Item %% numbers: 1 234,5 %% | Qty | Price | Total |\r\n\
                    |:-----|----:|------:|------:|\r\n\
                    | Valve | 2 | 1 250,5 | 0 %% =B2*C2 %% |\r\n\
                    | Pump |  1  |  19 638  |   %% =B3*C3 %%   |\r\n\
                    |Sum|||x%%=SUM(D2:D3)%%|\r\n\
                    \r\nAfter the table.\r\n";
        let out = recalc(note);
        assert_eq!(
            out,
            "\u{feff}| Item %% numbers: 1 234,5 %% | Qty | Price | Total |\r\n\
             |:-----|----:|------:|------:|\r\n\
             | Valve | 2 | 1 250,5 | 2 501 %% =B2*C2 %% |\r\n\
             | Pump |  1  |  19 638  |   19 638 %% =B3*C3 %%   |\r\n\
             |Sum|||22 139%%=SUM(D2:D3)%%|\r\n\
             \r\nAfter the table.\r\n"
        );
    }

    #[test]
    fn the_format_is_inferred_from_plain_cells_only() {
        let note = "| A | B |\n|---|---|\n| 1 250,5 | 1250.5 %% =A2 %% |\n| 2,5 | |\n";
        assert_eq!(
            recalc(note),
            "| A | B |\n|---|---|\n| 1 250,5 | 1 250,5 %% =A2 %% |\n| 2,5 | |\n"
        );
        // Without evidence: a point and no grouping.
        let plain = "| A | B |\n|---|---|\n| 3 | %% =A2/2 %% |\n";
        assert_eq!(
            recalc(plain),
            "| A | B |\n|---|---|\n| 3 | 1.5 %% =A2/2 %% |\n"
        );
    }

    #[test]
    fn escaped_pipes_code_diacritics_and_emoji_are_kept() {
        let note = "Intro `a|b` text\n\n\
                    | Name | Code | Len | Join |\n\
                    | --- | --- | --- | --- |\n\
                    | Řeřicha 🌱 | `x \\| y` | 9 %% =LEN(A2) %% | %% =A2&\"\\|\"&B2 %% |\n\
                    | Žluťoučký | `p\\|q` | 0 %% =LEN(A3) %% | old %% =CONCAT(A3, \"!\") %% |\n";
        let out = recalc(note);
        assert_eq!(
            out,
            "Intro `a|b` text\n\n\
             | Name | Code | Len | Join |\n\
             | --- | --- | --- | --- |\n\
             | Řeřicha 🌱 | `x \\| y` | 9 %% =LEN(A2) %% | Řeřicha 🌱\\|`x \\| y` %% =A2&\"\\|\"&B2 %% |\n\
             | Žluťoučký | `p\\|q` | 9 %% =LEN(A3) %% | Žluťoučký! %% =CONCAT(A3, \"!\") %% |\n"
        );
    }

    #[test]
    fn empty_results_remove_the_value_and_errors_are_written() {
        let note = "| A | B | C |\n|---|---|---|\n|  | 5   %% =A2 %% | x %% =1/0 %% |\n| y | %% =Q9 %% | %% note %% |\n";
        assert_eq!(
            recalc(note),
            "| A | B | C |\n|---|---|---|\n|  | %% =A2 %% | #DIV/0! %% =1/0 %% |\n| y | #REF! %% =Q9 %% | %% note %% |\n"
        );
    }

    #[test]
    fn current_tables_give_no_patches_and_bad_ranges_are_refused() {
        let note = "| A | B |\n|---|---|\n| 2 | 4 %% =A2*2 %% |\n";
        assert_eq!(recalculate_table(note, 0..note.len()).unwrap(), vec![]);
        assert_eq!(
            recalculate_table("just text\n", 0..10),
            Err(TableError::NotATable)
        );
        assert_eq!(
            recalculate_table("é|a\n-|-\n", 1..8),
            Err(TableError::NotATable)
        );
        assert_eq!(
            recalculate_table_json("| A |\n|---|\n| %% =1+1 %% |\n", 0, 27),
            r#"{"patches":[{"end_byte":14,"replacement":"2 ","start_byte":14}]}"#
        );
    }

    #[test]
    fn table_ranges_lists_every_table() {
        let note = "| a |\n|---|\n| 1 |\n\ntext\n\n| b |\n|---|\n";
        let ranges = table_ranges(note);
        assert_eq!(ranges.len(), 2);
        assert!(note[ranges[1].clone()].starts_with("| b |"));
    }
}
