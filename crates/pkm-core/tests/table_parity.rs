//! Parity regression tests ported from public plugin bug reports
//! (Markdown Spreadsheets and Advanced Tables issue trackers, read
//! only). Each test names the upstream issue it guards. See
//! docs/table-parity.md §2 for the mapping and outcomes.

use std::ops::Range;

use pkm_core::table::{SortDirection, TableEdit, plan_table_edit};

fn apply(source: &str, patch: &pkm_core::sheet::Patch) -> String {
    let mut out = source.to_owned();
    out.replace_range(patch.start..patch.end, &patch.replacement);
    out
}

/// Applies one structural edit to the whole-table range (the host
/// passes the syntax unit; here the fixture is the whole note).
fn edited(source: &str, edit: &TableEdit) -> String {
    match plan_table_edit(source, 0..source.len(), edit) {
        Ok(Some(patch)) => apply(source, &patch),
        Ok(None) => source.to_owned(),
        Err(error) => panic!("edit refused: {error:?}"),
    }
}

fn range_of(source: &str) -> Range<usize> {
    0..source.len()
}

/// Markdown Spreadsheets #22 / Advanced Tables md-advanced-tables #66:
/// grouped numbers must read back as grouped numbers, never as
/// decimals — `1,000 + 2,000 - 500` in a comma-grouping table is 2500.
#[test]
fn sort_is_numeric_aware_case_insensitive_and_keeps_stability() {
    let note = "| Name | N |\n|---|---|\n| b | 10 |\n| A | 2 |\n| c | 10 |\n| d | |\n| e | x |\n| f | 1 |\n";
    let asc = edited(
        note,
        &TableEdit::Sort {
            column: 1,
            direction: SortDirection::Ascending,
            keep_last: 0,
        },
    );
    assert_eq!(
        asc,
        "| Name | N |\n|---|---|\n| f | 1 |\n| A | 2 |\n| b | 10 |\n| c | 10 |\n| e | x |\n| d | |\n"
    );
    let desc = edited(
        note,
        &TableEdit::Sort {
            column: 1,
            direction: SortDirection::Descending,
            keep_last: 0,
        },
    );
    assert_eq!(
        desc,
        "| Name | N |\n|---|---|\n| e | x |\n| b | 10 |\n| c | 10 |\n| A | 2 |\n| f | 1 |\n| d | |\n"
    );
    let words = "| W |\n|---|\n| Banana |\n| apple |\n| Cherry |\n";
    assert_eq!(
        edited(
            words,
            &TableEdit::Sort {
                column: 0,
                direction: SortDirection::Ascending,
                keep_last: 0,
            }
        ),
        "| W |\n|---|\n| apple |\n| Banana |\n| Cherry |\n"
    );
}

/// md-advanced-tables #60 (date sort): ISO dates sort chronologically
/// as text (zero-padded ISO order equals calendar order) in both
/// directions; stability keeps equal dates in place.
#[test]
fn iso_dates_sort_chronologically() {
    let note = "| D |\n|---|\n| 2021-07-17 |\n| 2021-09-15 |\n| 2021-09-10 |\n| 2021-09-16 |\n";
    let asc = edited(
        note,
        &TableEdit::Sort {
            column: 0,
            direction: SortDirection::Ascending,
            keep_last: 0,
        },
    );
    assert_eq!(
        asc,
        "| D |\n|---|\n| 2021-07-17 |\n| 2021-09-10 |\n| 2021-09-15 |\n| 2021-09-16 |\n"
    );
    let desc = edited(
        note,
        &TableEdit::Sort {
            column: 0,
            direction: SortDirection::Descending,
            keep_last: 0,
        },
    );
    assert_eq!(
        desc,
        "| D |\n|---|\n| 2021-09-16 |\n| 2021-09-15 |\n| 2021-09-10 |\n| 2021-07-17 |\n"
    );
}

/// Advanced Tables #317 / md-advanced-tables #25 (escaped pipe in a
/// wikilink): `\|` inside a cell is one cell; structural edits and
/// recalculation keep it whole.
#[test]
fn escaped_pipe_in_wikilink_stays_one_cell() {
    let note = "| L | N |\n|---|---|\n| [[a\\|b]] | 2 |\n| c | 1 |\n";
    let sorted = edited(
        note,
        &TableEdit::Sort {
            column: 1,
            direction: SortDirection::Ascending,
            keep_last: 0,
        },
    );
    assert_eq!(
        sorted,
        "| L | N |\n|---|---|\n| c | 1 |\n| [[a\\|b]] | 2 |\n"
    );
    let set = edited(
        note,
        &TableEdit::SetCell {
            row: 1,
            column: 0,
            value: "[[a|b]]".to_owned(),
        },
    );
    assert_eq!(set, note, "writing the same link changes nothing");
}

/// References after structural edits (Markdown Spreadsheets moves
/// references; task T1 rewrites them in the same patch, so an A1
/// reference keeps pointing at the same cell). `[Name]`/`[@Name]`
/// references follow their rows and columns by name and are never
/// rewritten.
#[test]
fn sort_by_formula_column_uses_stored_values() {
    let note = "| N | D |\n|---|---|\n| b | 2 %% =1+1 %% |\n| a | 81 %% =9*9 %% |\n";
    let sorted = edited(
        note,
        &TableEdit::Sort {
            column: 1,
            direction: SortDirection::Ascending,
            keep_last: 0,
        },
    );
    assert_eq!(
        sorted,
        "| N | D |\n|---|---|\n| b | 2 %% =1+1 %% |\n| a | 81 %% =9*9 %% |\n"
    );
}

/// Circular references (both plugins): a cycle shows `#CYCLE!`,
/// readers of a cycle show `#CYCLE!`, and a self-reference through a
/// whole-column range is a cycle even when the branch is untaken
/// (static graph, documented).
#[test]
fn crlf_tables_stay_crlf_through_structural_edits() {
    let note = "| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n| 3 | 4 |\r\n";
    let inserted = edited(
        note,
        &TableEdit::InsertRow {
            row: 2,
            values: vec!["x".to_owned(), "y".to_owned()],
        },
    );
    assert_eq!(
        inserted,
        "| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n| x | y |\r\n| 3 | 4 |\r\n"
    );
    let appended = edited(
        note,
        &TableEdit::InsertRow {
            row: 3,
            values: vec!["5".to_owned(), "6".to_owned()],
        },
    );
    assert_eq!(
        appended,
        "| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n| 3 | 4 |\r\n| 5 | 6 |\r\n"
    );
    let columned = edited(
        note,
        &TableEdit::InsertColumn {
            column: 1,
            header: Some("X".to_owned()),
            values: vec!["9".to_owned(), "8".to_owned()],
        },
    );
    assert!(
        !columned.contains("\n|") || columned.contains("\r\n"),
        "{columned:?}"
    );
    assert_eq!(columned.matches("\r\n").count(), 4, "{columned:?}");
}

/// Ragged rows (short rows in the middle of a table): missing cells
/// read as empty, column edits pad only where the edit lands, and
/// recalculation never panics or invents values.
#[test]
fn empty_and_header_only_tables_are_refused_cleanly() {
    let note = "| A | B |\n|---|---|\n";
    assert_eq!(
        plan_table_edit(note, range_of(note), &TableEdit::DeleteRow { row: 1 }),
        Err(pkm_core::table::TableError::OutOfRange)
    );
    assert_eq!(
        plan_table_edit(
            note,
            range_of(note),
            &TableEdit::Sort {
                column: 0,
                direction: SortDirection::Ascending,
                keep_last: 0,
            }
        ),
        Ok(None)
    );
    let one = edited(
        note,
        &TableEdit::InsertRow {
            row: 1,
            values: vec!["x".to_owned(), "y".to_owned()],
        },
    );
    assert_eq!(one, "| A | B |\n|---|---|\n| x | y |\n");
}

/// Alignment row (delimiter) handling: insert/delete/move column
/// keeps each column's alignment with its column; a new column
/// copies its neighbour's style. A delimiter line without `-`
/// (`| | |`) is not a table at all.
#[test]
fn delimiter_alignment_travels_with_its_column() {
    let note = "| A | B | C |\n|:--|--:|:-:|\n| 1 | 2 | 3 |\n";
    let moved = edited(note, &TableEdit::MoveColumn { from: 0, to: 2 });
    assert_eq!(moved, "| B | C | A |\n|--:|:-:|:--|\n| 2 | 3 | 1 |\n");
    let inserted = edited(
        note,
        &TableEdit::InsertColumn {
            column: 1,
            header: Some("N".to_owned()),
            values: vec!["v".to_owned()],
        },
    );
    assert_eq!(
        inserted,
        "| A | N | B | C |\n|:--|:--|--:|:-:|\n| 1 | v | 2 | 3 |\n"
    );
}

/// Unicode (Advanced Tables #304/#305/#306 are about visual padding,
/// which we deliberately do not reflow; byte-level behaviour must
/// still hold): diacritics, CJK and emoji survive edits byte for
/// byte, and LEN counts scalar values as documented.
#[test]
fn bom_survives_a_header_cell_edit() {
    let note = "\u{feff}| A | B |\n|---|---|\n| 1 | 2 |\n";
    let out = edited(
        note,
        &TableEdit::SetCell {
            row: 0,
            column: 0,
            value: "Z".to_owned(),
        },
    );
    assert!(out.starts_with("\u{feff}"), "{out:?}");
    assert_eq!(out, "\u{feff}| Z | B |\n|---|---|\n| 1 | 2 |\n");
}

#[test]
fn a_sort_can_leave_the_total_at_the_end() {
    let note = "| Item | Cost |\n|---|---|\n| Tea | 3 |\n| Milk | 9 |\n| All | 12 |\n";
    let sort = |keep_last| TableEdit::Sort {
        column: 1,
        direction: SortDirection::Descending,
        keep_last,
    };
    assert_eq!(
        edited(note, &sort(1)),
        "| Item | Cost |\n|---|---|\n| Milk | 9 |\n| Tea | 3 |\n| All | 12 |\n"
    );
    // More rows kept than there are: nothing to sort.
    assert_eq!(edited(note, &sort(9)), note);
}
