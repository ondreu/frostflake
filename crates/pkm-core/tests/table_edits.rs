//! Random sequences of table structural edits: whatever the planner
//! accepts keeps the table a table, every byte outside the edited lines
//! is kept, and recalculation still parses the result.

use std::ops::Range;

use proptest::prelude::*;

use pkm_core::sheet::Patch;
use pkm_core::table::{TableEdit, plan_table_edit};

fn apply(source: &str, patch: &Patch) -> String {
    let mut out = source.to_owned();
    out.replace_range(patch.start..patch.end, &patch.replacement);
    out
}

/// The wrapped table's byte range in `source` (the unit the host would
/// pass: the table sits alone between the framing lines).
fn table_range(source: &str) -> Range<usize> {
    let start = source.find('\n').unwrap() + 1;
    let mut end = source.len();
    // The trailing framing line starts after the table's last newline.
    if let Some(at) = source[start..].rfind("\n\n") {
        end = start + at + 1;
    }
    start..end
}

fn cell() -> impl Strategy<Value = String> {
    prop_oneof![
        Just(String::new()),
        Just("1".to_owned()),
        Just("2".to_owned()),
        Just("10".to_owned()),
        Just("x".to_owned()),
        Just("a|b".to_owned()),
        Just("Řepa".to_owned()),
        Just("2,5".to_owned()),
        Just("0 %% =A2 %%".to_owned()),
    ]
}

fn edit() -> impl Strategy<Value = TableEdit> {
    prop_oneof![
        (0usize..4, proptest::collection::vec(cell(), 0..4)).prop_map(|(row, values)| {
            TableEdit::InsertRow {
                row: row + 1,
                values,
            }
        }),
        (0usize..4).prop_map(|row| TableEdit::DeleteRow { row: row + 1 }),
        (0usize..4, 0usize..4).prop_map(|(from, to)| TableEdit::MoveRow {
            from: from + 1,
            to: to + 1,
        }),
        (
            0usize..5,
            prop::option::of(cell()),
            proptest::collection::vec(cell(), 0..4)
        )
            .prop_map(|(column, header, values)| TableEdit::InsertColumn {
                column,
                header,
                values,
            }),
        (0usize..5).prop_map(|column| TableEdit::DeleteColumn { column }),
        (0usize..5, 0usize..5).prop_map(|(from, to)| TableEdit::MoveColumn { from, to }),
        (0usize..5, prop::bool::ANY).prop_map(|(column, descending)| TableEdit::Sort {
            column,
            direction: if descending {
                pkm_core::table::SortDirection::Descending
            } else {
                pkm_core::table::SortDirection::Ascending
            },
        }),
        (0usize..4, 0usize..4, cell()).prop_map(|(row, column, value)| TableEdit::SetCell {
            row,
            column,
            value,
        }),
    ]
}

fn table(eol: &str, width: usize, rows: &[Vec<String>]) -> String {
    let escaped = |value: &str| value.replace('|', "\\|");
    let mut out = format!("Before{eol}{eol}");
    let header: Vec<String> = (0..width)
        .map(|column| format!(" H{} ", column + 1))
        .collect();
    out.push_str(&format!("|{}|{eol}", header.join("|")));
    let delimiter: Vec<String> = (0..width).map(|_| "---".to_owned()).collect();
    out.push_str(&format!("|{}|{eol}", delimiter.join("|")));
    for row in rows {
        let cells: Vec<String> = (0..width)
            .map(|column| format!(" {} ", escaped(row.get(column).map_or("", String::as_str))))
            .collect();
        out.push_str(&format!("|{}|{eol}", cells.join("|")));
    }
    out.push_str(&format!("{eol}After{eol}"));
    out
}

proptest! {
    #[test]
    fn random_edit_sequences_keep_the_table_and_its_frame(
        width in 1usize..5,
        rows in proptest::collection::vec(
            proptest::collection::vec(cell(), 0..5), 0..4),
        eol in prop_oneof![Just("\n"), Just("\r\n")],
        edits in proptest::collection::vec(edit(), 0..8),
    ) {
        let mut source = table(eol, width, &rows);
        for edit in &edits {
            let range = table_range(&source);
            let Ok(Some(patch)) = plan_table_edit(&source, range.clone(), edit) else {
                continue;
            };
            prop_assert!(patch.start >= range.start && patch.end <= range.end,
                "patch escapes the table: {patch:?} in {range:?} for {edit:?}");
            let next = apply(&source, &patch);
            // The framing bytes outside the table are untouched.
            prop_assert!(next.starts_with("Before"), "{next:?}");
            prop_assert!(next.ends_with("After{eol}"), "{next:?}");
            // Still a table the recalculator can read.
            let next_range = table_range(&next);
            let _ = pkm_core::table_recalc::recalculate_table(&next, next_range)
                .expect("the edited table must still parse");
            source = next;
        }
    }
}
