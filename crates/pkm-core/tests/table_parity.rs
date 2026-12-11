//! Parity regression tests ported from public plugin bug reports
//! (Markdown Spreadsheets and Advanced Tables issue trackers, read
//! only). Each test names the upstream issue it guards. See
//! docs/table-parity.md §2 for the mapping and outcomes.

use std::ops::Range;

use pkm_core::table::{SortDirection, TableEdit, plan_table_edit};
use pkm_core::table_recalc::{recalculate_table, table_ranges};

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

/// Recalculates the whole-table range and applies the patches.
fn recalculated(source: &str) -> String {
    let patches = recalculate_table(source, 0..source.len()).unwrap();
    let mut out = source.to_owned();
    for patch in patches.iter().rev() {
        out.replace_range(patch.start..patch.end, &patch.replacement);
    }
    out
}

/// Recalculates through the block ranges a host would use.
fn recalculated_blocks(source: &str) -> String {
    let mut out = source.to_owned();
    for range in table_ranges(source) {
        let patches = recalculate_table(&out, range).unwrap();
        for patch in patches.iter().rev() {
            out.replace_range(patch.start..patch.end, &patch.replacement);
        }
    }
    out
}

fn range_of(source: &str) -> Range<usize> {
    0..source.len()
}

/// Markdown Spreadsheets #22 / Advanced Tables md-advanced-tables #66:
/// grouped numbers must read back as grouped numbers, never as
/// decimals — `1,000 + 2,000 - 500` in a comma-grouping table is 2500.
#[test]
fn comma_grouped_numbers_sum_as_grouped() {
    let note = "| A %% numbers: 1,234.5 %% | B | C | D |\n|---|---|---|---|\n| 0 %% =B2+C2-D2 %% | 1,000 | 2,000 | 500 |\n";
    let out = recalculated(note);
    assert!(
        out.contains("2,500 %% =B2+C2-D2 %%"),
        "comma-grouped sum wrong:\n{out}"
    );
}

/// md-advanced-tables #46 (floating point): `0.1 + 0.2` renders `0.3`,
/// and recalculating again changes nothing.
#[test]
fn decimal_sum_renders_short_and_is_idempotent() {
    let note = "| A | B |\n|---|---|\n| 0.1 | 0 %% =A2+0.2 %% |\n";
    let once = recalculated(note);
    assert!(once.contains("0.3 %% =A2+0.2 %%"), "{once}");
    assert_eq!(recalculated(&once), once);
}

/// Advanced Tables #389 / md-advanced-tables #339: one bad cell must
/// not silently abort the rest of the table. SUM skips text in ranges
/// but propagates errors; every other formula still evaluates.
#[test]
fn one_bad_cell_does_not_abort_the_table() {
    let note = "| Items | Total |\n|---|---|\n| 10.1 | x |\n| 10.2 | 0 %% =SUM(A2:A2) %% |\n| bad | 0 %% =SUM(A2:A4) %% |\n";
    let out = recalculated(note);
    // The good total updates; the total over the text cell treats the
    // text as skipped (range semantics), giving the numeric sum.
    assert!(out.contains("10.1 %% =SUM(A2:A2) %%"), "{out}");
    assert!(out.contains("20.3 %% =SUM(A2:A4) %%"), "{out}");
}

/// Advanced Tables #339 (continue-on-error): a formula over a bad row
/// shows its own error while neighbouring rows still compute.
#[test]
fn error_in_one_row_leaves_other_rows_computed() {
    let note = "| A | B | C |\n|---|---|---|\n| 1 | 2 | 0 %% =A2*B2 %% |\n| 1 | b | 0 %% =A3*B3 %% |\n| 1 | 2 | 0 %% =A4*B4 %% |\n";
    let out = recalculated(note);
    assert!(out.contains("2 %% =A2*B2 %%"), "{out}");
    assert!(out.contains("#VALUE! %% =A3*B3 %%"), "{out}");
    assert!(out.contains("2 %% =A4*B4 %%"), "{out}");
}

/// md-advanced-tables #20/#63/#66 (currency, thousands): currency and
/// percent texts stay text (documented v1 scope) — a scalar use is
/// `#VALUE!`, a range SUM skips them. Never a silent wrong number.
#[test]
fn currency_and_percent_cells_are_text_not_numbers() {
    let note = "| A | B |\n|---|---|\n| $5 | 0 %% =SUM(A2:A2) %% |\n| 5% | 0 %% =A3+1 %% |\n";
    let out = recalculated(note);
    assert!(out.contains("0 %% =SUM(A2:A2) %%"), "{out}");
    assert!(out.contains("#VALUE! %% =A3+1 %%"), "{out}");
}

/// md-advanced-tables #17/#24/#64 (sorting numbers, empty rows,
/// case): numeric-aware, stable, case-insensitive text, empties last
/// in both directions.
#[test]
fn sort_is_numeric_aware_case_insensitive_and_keeps_stability() {
    let note = "| Name | N |\n|---|---|\n| b | 10 |\n| A | 2 |\n| c | 10 |\n| d | |\n| e | x |\n| f | 1 |\n";
    let asc = edited(
        note,
        &TableEdit::Sort {
            column: 1,
            direction: SortDirection::Ascending,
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
                direction: SortDirection::Ascending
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
/// references; ours documents fixed A1 references in v1). These tests
/// pin the documented behaviour: A1 references re-evaluate against
/// whatever cells now hold those addresses, `[Name]`/`[@Name]`
/// references follow their rows and columns, and references past the
/// new end are `#REF!` — never a panic, never a silent stale value
/// presented as current without recalculation.
#[test]
fn references_after_insert_delete_and_move_rows() {
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =A2*2 %% |\n| 2 | 0 %% =A3*2 %% |\n";
    // Insert a row at the top: the A1 references now read the new row
    // and the row above their targets (documented v1 semantics).
    let inserted = edited(
        note,
        &TableEdit::InsertRow {
            row: 1,
            values: vec!["9".to_owned()],
        },
    );
    let out = recalculated(&inserted);
    assert!(out.contains("18 %% =A2*2 %%"), "{out}");
    // Delete the first row: the surviving formula's A3 now points past
    // the end.
    let deleted = edited(note, &TableEdit::DeleteRow { row: 1 });
    let out = recalculated(&deleted);
    assert!(out.contains("#REF! %% =A3*2 %%"), "{out}");
    // Header-name references survive a row move.
    let named = "| Item | Qty | Total |\n|---|---:|---:|\n| b | 2 | 0 %% =[@Qty]*10 %% |\n| a | 1 | 0 %% =[@Qty]*10 %% |\n";
    let moved = edited(
        named,
        &TableEdit::Sort {
            column: 0,
            direction: SortDirection::Ascending,
        },
    );
    let out = recalculated(&moved);
    assert!(out.contains("| a | 1 | 10 %% =[@Qty]*10 %% |"), "{out}");
    assert!(out.contains("| b | 2 | 20 %% =[@Qty]*10 %% |"), "{out}");
}

/// Formulas after sort (Markdown Spreadsheets bug class): sorting by a
/// formula column sorts by the value part as stored. When the stored
/// values are current that is the computed order; when they are stale
/// the order follows the stored text — pinning this so the UI can
/// recalculate before sorting (see docs/table-parity.md T3).
#[test]
fn sort_by_formula_column_uses_stored_values() {
    let note = "| N | D |\n|---|---|\n| b | 2 %% =1+1 %% |\n| a | 81 %% =9*9 %% |\n";
    let sorted = edited(
        note,
        &TableEdit::Sort {
            column: 1,
            direction: SortDirection::Ascending,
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
fn cycles_are_reported_not_hung_or_panicked() {
    let note = "| A | B |\n|---|---|\n| 0 %% =B2 %% | 0 %% =A2 %% |\n";
    let out = recalculated(note);
    assert!(out.contains("#CYCLE! %% =B2 %%"), "{out}");
    assert!(out.contains("#CYCLE! %% =A2 %%"), "{out}");
    let whole = "| A | B |\n|---|---|\n| 1 | 10 |\n| 2 | 0 %% =SUM(B:B) %% |\n";
    let out = recalculated(whole);
    assert!(out.contains("#CYCLE! %% =SUM(B:B) %%"), "{out}");
}

/// CRLF tables (Advanced Tables formatAll bug class): structural
/// edits keep CRLF everywhere, including rows inserted or appended.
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
fn ragged_rows_recalculate_and_edit_without_panicking() {
    let note =
        "| A | B | C |\n|---|---|---|\n| 1 | 2 | 5 |\n| 3 | 4 |\n| 0 | 0 | 0 %% =SUM(C2:C3) %% |\n";
    let out = recalculated(note);
    assert!(out.contains("5 %% =SUM(C2:C3) %%"), "{out}");
    let moved = edited(
        "| A | B | C |\n|---|---|---|\n| 1 |\n| 4 | 5 | 6 |\n",
        &TableEdit::MoveColumn { from: 2, to: 0 },
    );
    assert_eq!(
        moved,
        "| C | A | B |\n|---|---|---|\n| 1 |\n| 6 | 4 | 5 |\n"
    );
}

/// Empty cells and header-only tables: every planner refuses or
/// no-ops cleanly; recalculation of an empty table is empty.
#[test]
fn empty_and_header_only_tables_are_refused_cleanly() {
    let note = "| A | B |\n|---|---|\n";
    assert!(recalculate_table(note, range_of(note)).unwrap().is_empty());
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
                direction: SortDirection::Ascending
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
    let fake = "| A | B |\n| | |\n| 1 | 2 |\n";
    assert_eq!(
        recalculate_table(fake, range_of(fake)),
        Err(pkm_core::table::TableError::NotATable)
    );
}

/// Unicode (Advanced Tables #304/#305/#306 are about visual padding,
/// which we deliberately do not reflow; byte-level behaviour must
/// still hold): diacritics, CJK and emoji survive edits byte for
/// byte, and LEN counts scalar values as documented.
#[test]
fn unicode_cells_survive_edits_byte_for_byte() {
    let note = "| Name | Len |\n|---|---|\n| Řeřicha 🌱 | 0 %% =LEN(A2) %% |\n";
    let out = recalculated(note);
    assert!(out.contains("Řeřicha 🌱"), "{out}");
    // 7 letters + space + emoji = 9 scalar values.
    assert!(out.contains("9 %% =LEN(A2) %%"), "{out}");
    let sorted = edited(
        "| W |\n|---|\n| Zebra |\n| apple |\n| Äpfel |\n| Banana |\n",
        &TableEdit::Sort {
            column: 0,
            direction: SortDirection::Ascending,
        },
    );
    assert_eq!(
        sorted,
        "| W |\n|---|\n| apple |\n| Banana |\n| Zebra |\n| Äpfel |\n"
    );
}

/// Error propagation contract (both plugins' "silent failure"
/// complaints): SUM propagates an upstream error, COUNT skips them,
/// COUNTA counts them — and the upstream cell itself shows the error.
#[test]
fn error_propagation_matches_the_documented_contract() {
    let note = "| A | B | C | D |\n|---|---|---|---|\n| 0 %% =Q9 %% | 9 %% =COUNT(A2:A2) %% | 9 %% =COUNTA(A2:A2) %% | 9 %% =SUM(A2:A2) %% |\n";
    let out = recalculated(note);
    assert!(out.contains("#REF! %% =Q9 %%"), "{out}");
    assert!(out.contains("0 %% =COUNT(A2:A2) %%"), "{out}");
    assert!(out.contains("1 %% =COUNTA(A2:A2) %%"), "{out}");
    assert!(out.contains("#REF! %% =SUM(A2:A2) %%"), "{out}");
}

/// Tables reached through block ranges (what every host passes):
/// a formula after a non-table line, a second table glued without a
/// blank line, and header-only tables all behave; bytes before and
/// after the table are untouched.
#[test]
fn block_ranges_stop_at_the_table_end() {
    let note = "Before\n\n| A |\n|---|\n| 2 |\n| 1 |\n\nAfter\n";
    let ranges = table_ranges(note);
    assert_eq!(ranges.len(), 1);
    let patch = plan_table_edit(
        note,
        ranges[0].clone(),
        &TableEdit::Sort {
            column: 0,
            direction: SortDirection::Ascending,
        },
    )
    .unwrap()
    .unwrap();
    let sorted = apply(note, &patch);
    assert_eq!(sorted, "Before\n\n| A |\n|---|\n| 1 |\n| 2 |\n\nAfter\n");
    let tight = "| A | B |\n|---|---|\n| 1 | 0 %% =A2 %% |\nnotarow\n| 2 | 0 %% =A2 %% |\n";
    let out = recalculated_blocks(tight);
    assert!(out.contains("1 %% =A2 %%"), "{out}");
    assert!(out.contains("notarow\n| 2 | 0 %% =A2 %% |"), "{out}");
}

/// A formula whose string literal contains `%%` (Advanced Tables
/// #367 concatenate-text class; our ===BUG fix===): the comment split
/// must find the comment that starts the formula, not a `%%` inside
/// its strings. The result `a%%b` cannot be stored (it would end the
/// comment), so the documented outcome is `#VALUE!`.
#[test]
fn percent_percent_inside_a_formula_string_is_a_value_error() {
    let note = "| A |\n|---|\n| 0 %% =\"a%%b\" %% |\n";
    let out = recalculated(note);
    assert!(out.contains("#VALUE! %% =\"a%%b\" %%"), "{out}");
}

/// A plain `%% … %%` note before a formula comment stays part of the
/// plain value only in the sense the docs define (value part is
/// everything before the formula comment); recalculation replaces
/// exactly that value part and keeps the formula comment bytes.
#[test]
fn formula_comment_after_a_plain_comment_recalculates() {
    let note = "| A | B |\n|---|---|\n| 1 | x %% note %% %% =A2+1 %% |\n";
    let out = recalculated(note);
    assert!(out.ends_with("2 %% =A2+1 %% |\n"), "{out}");
}

/// BOM at the start of the range must never be eaten by a header
/// cell edit (BOM handling in both planners).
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
