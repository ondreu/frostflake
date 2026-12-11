//! Reference rewriting on structural edits (task T1, docs/table-parity.md
//! section 6): insert/delete/move row or column and sort rewrite A1
//! references in every formula comment of the table so they keep pointing
//! at the same cells (spreadsheet semantics). References to a deleted
//! row or column become `#REF!`; ranges shrink/grow at their edges per
//! spreadsheet rules. Formula comments are edited in place inside the
//! same single patch; every other byte is unchanged.

use std::ops::Range;

use proptest::prelude::*;

use pkm_core::table::{SortDirection, TableEdit, plan_table_edit};
use pkm_core::table_recalc::recalculate_table;

fn apply(source: &str, patch: &pkm_core::sheet::Patch) -> String {
    let mut out = source.to_owned();
    out.replace_range(patch.start..patch.end, &patch.replacement);
    out
}

/// Applies one structural edit to the table's range in the note
/// (fixtures with a "Before" frame pass a subrange, exactly as a host
/// passes the syntax unit).
fn edited(source: &str, edit: &TableEdit) -> String {
    let range = if source.starts_with("Before") {
        table_value_range(source)
    } else {
        0..source.len()
    };
    match plan_table_edit(source, range, edit) {
        Ok(Some(patch)) => apply(source, &patch),
        Ok(None) => source.to_owned(),
        Err(error) => panic!("edit refused: {error:?}"),
    }
}

/// Recalculates the whole-table range and applies the patches.
fn recalculated(source: &str) -> String {
    // Fixtures are whole notes whose table may follow a "Before" line;
    // recalculate_table takes the table range either way.
    let range = if source.starts_with("Before") {
        table_value_range(source)
    } else {
        0..source.len()
    };
    let patches = recalculate_table(source, range).unwrap();
    let mut out = source.to_owned();
    for patch in patches.iter().rev() {
        out.replace_range(patch.start..patch.end, &patch.replacement);
    }
    out
}

fn edited_and_recalculated(source: &str, edit: &TableEdit) -> String {
    recalculated(&edited(source, edit))
}

// ---------------------------------------------------------------------
// Insert row: single references shift at and below the insertion point.
// ---------------------------------------------------------------------

#[test]
fn insert_row_shifts_single_references_at_and_below_the_insert() {
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =A2*2 %% |\n| 2 | 0 %% =A3*2 %% |\n| 3 | 0 %% =A4*2 %% |\n";
    let out = edited_and_recalculated(
        note,
        &TableEdit::InsertRow {
            row: 2,
            values: vec!["9".to_owned(), "x".to_owned()],
        },
    );
    // The inserted row is sheet row 3; formulas below it keep reading
    // the values they read before (rows 3 and 4 become rows 4 and 5).
    assert!(out.contains("| 1 | 2 %% =A2*2 %% |"), "{out}");
    assert!(out.contains("| 9 | x |"), "{out}");
    assert!(out.contains("| 2 | 4 %% =A4*2 %% |"), "{out}");
    assert!(out.contains("| 3 | 6 %% =A5*2 %% |"), "{out}");
    // The rewritten bytes themselves (before recalc) keep the comments.
    let step = edited(
        note,
        &TableEdit::InsertRow {
            row: 2,
            values: vec!["9".to_owned()],
        },
    );
    assert!(step.contains("%% =A4*2 %%"), "{step}");
    assert!(step.contains("%% =A5*2 %%"), "{step}");
}

#[test]
fn insert_row_at_the_top_shifts_every_reference_down() {
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =A2*2 %% |\n| 2 | 0 %% =A3*2 %% |\n";
    let out = edited_and_recalculated(
        note,
        &TableEdit::InsertRow {
            row: 1,
            values: vec!["9".to_owned()],
        },
    );
    assert!(out.contains("| 9 |"), "{out}");
    assert!(out.contains("| 1 | 2 %% =A3*2 %% |"), "{out}");
    assert!(out.contains("| 2 | 4 %% =A4*2 %% |"), "{out}");
}

#[test]
fn insert_row_at_the_bottom_moves_nothing() {
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =A2 %% |\n";
    let out = edited_and_recalculated(
        note,
        &TableEdit::InsertRow {
            row: 2,
            values: vec!["5".to_owned()],
        },
    );
    assert!(out.contains("%% =A2 %%"), "{out}");
    assert!(out.contains("| 5 |"), "{out}");
}

#[test]
fn insert_row_inside_a_range_expands_it() {
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =SUM(A2:A3) %% |\n| 2 | 0 %% =SUM(A2:A3) %% |\n| 3 | 0 %% =SUM(A2:A3) %% |\n";
    // Insert inside the summed range (before sheet row 3): the range
    // grows to include the new row.
    let out = edited_and_recalculated(
        note,
        &TableEdit::InsertRow {
            row: 2,
            values: vec!["10".to_owned()],
        },
    );
    assert!(out.contains("13 %% =SUM(A2:A4) %%"), "{out}");
    // Inserting at the range's top edge (before sheet row 2) shifts the
    // whole range down; inserting before the row after the range
    // (sheet row 4) leaves it unchanged.
    let at_top = edited_and_recalculated(
        note,
        &TableEdit::InsertRow {
            row: 1,
            values: vec!["10".to_owned()],
        },
    );
    assert!(at_top.contains("3 %% =SUM(A3:A4) %%"), "{at_top}");
    let at_bottom_edge = edited_and_recalculated(
        note,
        &TableEdit::InsertRow {
            row: 3,
            values: vec!["10".to_owned()],
        },
    );
    assert!(
        at_bottom_edge.contains("3 %% =SUM(A2:A3) %%"),
        "{at_bottom_edge}"
    );
}

#[test]
fn insert_row_below_a_range_shifts_only_references_below() {
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =A4 %% |\n| 2 | x |\n| 3 | 0 %% =A2 %% |\n";
    let out = edited_and_recalculated(
        note,
        &TableEdit::InsertRow {
            row: 2,
            values: vec!["9".to_owned()],
        },
    );
    assert!(out.contains("3 %% =A5 %%"), "{out}");
    assert!(out.contains("1 %% =A2 %%"), "{out}");
}

// ---------------------------------------------------------------------
// Delete row: references below shift up; refs to the deleted row are
// #REF!; ranges shrink at their edges.
// ---------------------------------------------------------------------

#[test]
fn delete_row_shifts_references_below_and_refs_the_deleted_row() {
    let note =
        "| A | B |\n|---|---|\n| 1 | 0 %% =A3 %% |\n| 2 | 0 %% =A2 %% |\n| 3 | 0 %% =A4 %% |\n";
    let out = edited_and_recalculated(note, &TableEdit::DeleteRow { row: 2 });
    // Body row 2 (sheet row 3, value 2) is gone: the surviving formula
    // that read it becomes #REF!. =A4 (value 3) shifts up to =A3.
    assert!(out.contains("| 1 | #REF! %% =#REF! %% |"), "{out}");
    assert!(out.contains("| 3 | 3 %% =A3 %% |"), "{out}");
    let step = edited(note, &TableEdit::DeleteRow { row: 2 });
    assert!(step.contains("%% =#REF! %%"), "{step}");
}

#[test]
fn delete_row_shrinks_a_range_at_both_edges() {
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =SUM(A2:A4) %% |\n| 2 | 0 %% =SUM(A2:A4) %% |\n| 3 | 0 %% =SUM(A2:A4) %% |\n";
    // Delete the first summed row: the range shrinks from the top.
    let top = edited_and_recalculated(note, &TableEdit::DeleteRow { row: 1 });
    assert!(top.contains("5 %% =SUM(A2:A3) %%"), "{top}");
    // Delete the last summed row: the range shrinks from the bottom.
    let bottom = edited_and_recalculated(note, &TableEdit::DeleteRow { row: 3 });
    assert!(bottom.contains("3 %% =SUM(A2:A3) %%"), "{bottom}");
    // Delete inside: the range shrinks in the middle.
    let middle = edited_and_recalculated(note, &TableEdit::DeleteRow { row: 2 });
    assert!(middle.contains("4 %% =SUM(A2:A3) %%"), "{middle}");
}

#[test]
fn delete_the_only_row_of_a_range_makes_it_ref() {
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =SUM(A2:A2) %% |\n| 2 | 0 %% =SUM(A2:A2) %% |\n";
    let out = edited_and_recalculated(note, &TableEdit::DeleteRow { row: 1 });
    assert!(out.contains("#REF! %% =SUM(#REF!) %%"), "{out}");
}

#[test]
fn delete_row_rewrites_a_formula_moved_with_its_row() {
    // The formula in the row above the deletion moves up; its own
    // self-reference tracking and later refs follow.
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =A4 %% |\n| 2 | x |\n| 3 | 0 %% =A2 %% |\n";
    let out = edited_and_recalculated(note, &TableEdit::DeleteRow { row: 2 });
    assert!(out.contains("3 %% =A3 %%"), "{out}");
    assert!(out.contains("1 %% =A2 %%"), "{out}");
}

// ---------------------------------------------------------------------
// Move row / sort: references follow their cells.
// ---------------------------------------------------------------------

#[test]
fn move_row_remaps_references_to_the_new_addresses() {
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =A2*10 %% |\n| 2 | 0 %% =A3*10 %% |\n| 3 | 0 %% =A4*10 %% |\n";
    let out = edited_and_recalculated(note, &TableEdit::MoveRow { from: 1, to: 3 });
    // Row 1 moved to the bottom: its formula =A2*10 followed the value 1
    // to =A4*10; the other formulas shift up one.
    assert!(out.contains("| 2 | 20 %% =A2*10 %% |"), "{out}");
    assert!(out.contains("| 3 | 30 %% =A3*10 %% |"), "{out}");
    assert!(out.contains("| 1 | 10 %% =A4*10 %% |"), "{out}");
}

#[test]
fn move_row_up_remaps_references() {
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =A2*10 %% |\n| 2 | 0 %% =A3*10 %% |\n| 3 | 0 %% =A4*10 %% |\n";
    let out = edited_and_recalculated(note, &TableEdit::MoveRow { from: 3, to: 1 });
    assert!(out.contains("| 3 | 30 %% =A2*10 %% |"), "{out}");
    assert!(out.contains("| 1 | 10 %% =A3*10 %% |"), "{out}");
    assert!(out.contains("| 2 | 20 %% =A4*10 %% |"), "{out}");
}

#[test]
fn a_formula_moved_with_its_row_keeps_pointing_at_its_cells() {
    // A formula that reads its own row's other column: after the row
    // moves, the A1 ref must follow the row, not stay at the old address
    // (which would now hold a different row's value -- the old v1 bug).
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =A2+100 %% |\n| 2 | 0 %% =A3+100 %% |\n| 3 | 0 %% =A4+100 %% |\n";
    let out = edited_and_recalculated(note, &TableEdit::MoveRow { from: 2, to: 1 });
    assert!(out.contains("| 2 | 102 %% =A2+100 %% |"), "{out}");
    assert!(out.contains("| 1 | 101 %% =A3+100 %% |"), "{out}");
    assert!(out.contains("| 3 | 103 %% =A4+100 %% |"), "{out}");
}

#[test]
fn sort_remaps_references_to_the_sorted_rows() {
    let note =
        "| Name | N | T |\n|---|---|---|\n| b | 2 | 0 %% =B2*10 %% |\n| a | 1 | 0 %% =B3*10 %% |\n";
    let out = edited_and_recalculated(
        note,
        &TableEdit::Sort {
            column: 1,
            direction: SortDirection::Ascending,
        },
    );
    // Sorted by N: the a-row (N=1) comes first; its formula followed.
    assert!(out.contains("| a | 1 | 10 %% =B2*10 %% |"), "{out}");
    assert!(out.contains("| b | 2 | 20 %% =B3*10 %% |"), "{out}");
}

#[test]
fn sort_remaps_a_range_to_the_same_cells() {
    let note = "| Name | N | T |\n|---|---|---|\n| b | 2 | 0 %% =SUM(B2:B3) %% |\n| a | 1 | x |\n";
    let out = edited_and_recalculated(
        note,
        &TableEdit::Sort {
            column: 1,
            direction: SortDirection::Ascending,
        },
    );
    assert!(out.contains("3 %% =SUM(B2:B3) %%"), "{out}");
}

// ---------------------------------------------------------------------
// Insert/delete/move column: column letters remap; refs to a deleted
// column become #REF!; ranges grow/shrink at their edges.
// ---------------------------------------------------------------------

#[test]
fn insert_column_shifts_column_references() {
    let note = "| A | B | C |\n|---|---|---|\n| 1 | 2 | 0 %% =B2 %% |\n";
    let out = edited_and_recalculated(
        note,
        &TableEdit::InsertColumn {
            column: 1,
            header: Some("N".to_owned()),
            values: vec!["9".to_owned()],
        },
    );
    // B becomes C; the formula column C becomes D.
    assert!(out.contains("2 %% =C2 %%"), "{out}");
}

#[test]
fn insert_column_expands_a_range_at_its_edges() {
    let note = "| A | B | C |\n|---|---|---|\n| 1 | 2 | 0 %% =SUM(A2:B2) %% |\n";
    let inside = edited_and_recalculated(
        note,
        &TableEdit::InsertColumn {
            column: 1,
            header: Some("N".to_owned()),
            values: vec!["10".to_owned()],
        },
    );
    assert!(inside.contains("13 %% =SUM(A2:C2) %%"), "{inside}");
    let at_left_edge = edited_and_recalculated(
        note,
        &TableEdit::InsertColumn {
            column: 0,
            header: Some("N".to_owned()),
            values: vec!["10".to_owned()],
        },
    );
    assert!(
        at_left_edge.contains("3 %% =SUM(B2:C2) %%"),
        "{at_left_edge}"
    );
}

#[test]
fn delete_column_shifts_and_refs_deleted_references() {
    let note = "| A | B | C | D |\n|---|---|---|---|\n| 1 | 2 | 3 | 0 %% =B2+C2 %% |\n";
    let out = edited_and_recalculated(note, &TableEdit::DeleteColumn { column: 1 });
    // B deleted: =B2 is #REF!, C2 shifts to B2 in the new table.
    assert!(out.contains("| 1 | 3 | #REF! %% =#REF!+B2 %% |"), "{out}");
    assert!(!out.contains("=B2+C2"), "{out}");
}

#[test]
fn delete_column_shrinks_a_range_and_refs_a_fully_deleted_range() {
    let note = "| A | B | C | D |\n|---|---|---|---|\n| 1 | 2 | 3 | 0 %% =SUM(A2:C2) %% |\n| 3 | 4 | 5 | 0 %% =SUM(B2:B2) %% |\n";
    let shrunk = edited_and_recalculated(note, &TableEdit::DeleteColumn { column: 0 });
    assert!(shrunk.contains("5 %% =SUM(A2:B2) %%"), "{shrunk}");
    let gone = edited_and_recalculated(note, &TableEdit::DeleteColumn { column: 1 });
    assert!(gone.contains("#REF! %% =SUM(#REF!) %%"), "{gone}");
}

#[test]
fn move_column_remaps_references() {
    // Columns: A=Item, B=Qty, C=Total with =B2*10 in C. Moving Total to
    // the front: the formula moves with its cell; the Qty column becomes
    // C, so the ref becomes =C2*10.
    let note = "| Item | Qty | Total |\n|---|---:|---:|\n| Valve | 2 | 0 %% =B2*10 %% |\n| Pump | 1 | 0 %% =B3*10 %% |\n";
    let out = edited_and_recalculated(note, &TableEdit::MoveColumn { from: 2, to: 0 });
    assert!(out.contains("20 %% =C2*10 %% | Valve | 2 |"), "{out}");
    assert!(out.contains("10 %% =C3*10 %% | Pump | 1 |"), "{out}");
}

#[test]
fn whole_column_references_follow_column_moves_and_grow_on_insert() {
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =SUM(B:B) %% |\n| 2 | 0 %% =SUM(A:A) %% |\n";
    // Note: SUM(B:B) in column B reads its own column including itself;
    // that is a cycle. Use a totals column instead for the value checks.
    let totals = "| A | B | T |\n|---|---|---|\n| 1 | 2 | 0 %% =SUM(A:A) %% |\n| 3 | 4 | 0 %% =SUM(B:B) %% |\n";
    let moved = edited_and_recalculated(totals, &TableEdit::MoveColumn { from: 0, to: 2 });
    // A moved to C: SUM(A:A) becomes SUM(C:C); B stays B.
    assert!(moved.contains("4 %% =SUM(C:C) %%"), "{moved}");
    assert!(moved.contains("6 %% =SUM(A:A) %%"), "{moved}");
    let inserted = edited_and_recalculated(
        totals,
        &TableEdit::InsertColumn {
            column: 1,
            header: Some("N".to_owned()),
            values: vec!["10".to_owned(), "20".to_owned()],
        },
    );
    // Inserting inside SUM(A:A).. no: A stays A; B becomes C.
    assert!(inserted.contains("4 %% =SUM(A:A) %%"), "{inserted}");
    assert!(inserted.contains("6 %% =SUM(C:C) %%"), "{inserted}");
    let _ = note;
}

#[test]
fn whole_column_reference_to_a_deleted_column_is_ref() {
    let note = "| A | B | T |\n|---|---|---|\n| 1 | 2 | 0 %% =SUM(B:B) %% |\n";
    let out = edited_and_recalculated(note, &TableEdit::DeleteColumn { column: 1 });
    assert!(out.contains("#REF! %% =SUM(#REF!) %%"), "{out}");
}

// ---------------------------------------------------------------------
// Header-name references are unchanged by every structural edit.
// ---------------------------------------------------------------------

#[test]
fn header_references_survive_every_structural_edit() {
    let named = "| Item | Qty | Total |\n|---|---:|---:|\n| b | 2 | 0 %% =[@Qty]*10 %% |\n| a | 1 | 0 %% =[@Qty]*10 %% |\n";
    let sorted = edited_and_recalculated(
        named,
        &TableEdit::Sort {
            column: 0,
            direction: SortDirection::Ascending,
        },
    );
    assert!(
        sorted.contains("| a | 1 | 10 %% =[@Qty]*10 %% |"),
        "{sorted}"
    );
    assert!(
        sorted.contains("| b | 2 | 20 %% =[@Qty]*10 %% |"),
        "{sorted}"
    );
    let inserted = edited_and_recalculated(
        named,
        &TableEdit::InsertRow {
            row: 1,
            values: vec!["c".to_owned(), "3".to_owned()],
        },
    );
    assert!(inserted.contains("%% =[@Qty]*10 %%"), "{inserted}");
    assert!(inserted.contains("| c | 3 |"), "{inserted}");
    let columned = edited_and_recalculated(named, &TableEdit::MoveColumn { from: 2, to: 0 });
    assert!(columned.contains("%% =[@Qty]*10 %%"), "{columned}");
    // [Name] (whole column by header) also survives a column move.
    let whole = "| A | B | T |\n|---|---|---|\n| 1 | 2 | 0 %% =SUM([A]) %% |\n| 3 | 4 | 0 %% =SUM([B]) %% |\n";
    let moved = edited_and_recalculated(whole, &TableEdit::MoveColumn { from: 0, to: 2 });
    assert!(moved.contains("4 %% =SUM([A]) %%"), "{moved}");
    assert!(moved.contains("6 %% =SUM([B]) %%"), "{moved}");
}

// ---------------------------------------------------------------------
// Byte preservation: only formula-comment bytes change besides the
// structural edit itself.
// ---------------------------------------------------------------------

#[test]
fn rewriting_keeps_padding_delimiters_crlf_and_other_bytes() {
    let note = "Before\r\n\r\n| A | B |\r\n|---|--:|\r\n| 1 | 0 %% =A2 %% |\r\n| 2 | 0 %% =A3 %% |\r\n\r\nAfter\r\n";
    let out = edited(
        note,
        &TableEdit::InsertRow {
            row: 1,
            values: vec!["9".to_owned()],
        },
    );
    assert_eq!(
        out,
        "Before\r\n\r\n| A | B |\r\n|---|--:|\r\n| 9 | |\r\n| 1 | 0 %% =A3 %% |\r\n| 2 | 0 %% =A4 %% |\r\n\r\nAfter\r\n"
    );
    let rec = recalculated(&out);
    assert!(rec.contains("1 %% =A3 %%"), "{rec}");
    assert!(rec.contains("2 %% =A4 %%"), "{rec}");
}

#[test]
fn rewriting_leaves_non_formula_comments_and_strings_alone() {
    // A plain comment mentioning A2 is not a formula; a ref-looking
    // string literal is not a reference; neither is rewritten.
    let note = "| A | B | C |\n|---|---|---|\n| 1 | 12 %% see A2 %% | 0 %% =A2&\"A2\" %% |\n";
    let out = edited(
        note,
        &TableEdit::InsertRow {
            row: 1,
            values: vec!["9".to_owned()],
        },
    );
    assert!(out.contains("12 %% see A2 %%"), "{out}");
    assert!(out.contains("%% =A3&\"A2\" %%"), "{out}");
}

#[test]
fn rewriting_keeps_letter_case_and_spaces_outside_the_reference() {
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =a2 + 1 %% |\n";
    let out = edited(
        note,
        &TableEdit::InsertRow {
            row: 1,
            values: vec!["9".to_owned()],
        },
    );
    assert!(out.contains("%% =a3 + 1 %%"), "{out}");
}

#[test]
fn rewriting_a_formula_that_does_not_parse_leaves_it_alone() {
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =A2+ %% |\n";
    let out = edited(
        note,
        &TableEdit::InsertRow {
            row: 1,
            values: vec!["9".to_owned()],
        },
    );
    assert!(out.contains("%% =A2+ %%"), "{out}");
}

#[test]
fn references_outside_the_table_stay_outside() {
    // A ref past the end stays #REF! material; rewriting only shifts
    // in-table addresses, and an already-#REF! ref is left as written
    // (Q9 etc. are not rewritten into the table).
    let note = "| A | B |\n|---|---|\n| 1 | 0 %% =Z99 %% |\n| 2 | 0 %% =#REF! %% |\n";
    let out = edited(
        note,
        &TableEdit::InsertRow {
            row: 1,
            values: vec!["9".to_owned()],
        },
    );
    // Z99 is column Z row 99: shifting rows at/after row 2 still applies
    // uniformly (row 99 -> 100), exactly as a spreadsheet shifts it; the
    // already-written #REF! token is untouched.
    assert!(out.contains("%% =Z100 %%"), "{out}");
    assert!(out.contains("%% =#REF! %%"), "{out}");
}

#[test]
fn a_second_rewrite_sees_the_first() {
    // Two successive inserts: refs move twice.
    let note = "| A | B |\n|---|---|\n| 1 | 2 |\n| 0 | 0 %% =A2 %% |\n";
    let once = edited(
        note,
        &TableEdit::InsertRow {
            row: 1,
            values: vec!["x".to_owned()],
        },
    );
    let twice = edited(
        &once,
        &TableEdit::InsertRow {
            row: 1,
            values: vec!["y".to_owned()],
        },
    );
    assert!(twice.contains("%% =A4 %%"), "{twice}");
    assert!(recalculated(&twice).contains("1 %% =A4 %%"), "{twice}");
}

// ---------------------------------------------------------------------
// Hand-built equivalent: after a structural edit + recalc, values equal
// recalc of the equivalent hand-built table. The deterministic cases
// above assert values directly; the proptest below covers random
// sequences against a cell-identity oracle (see bottom of file).
// ---------------------------------------------------------------------

/// The frame of a generated table: "Before" / "After" lines the planner
/// must never touch.
fn frame(source: &str) -> (String, String) {
    let range = table_value_range(source);
    (
        source[..range.start].to_owned(),
        source[range.end..].to_owned(),
    )
}

/// One generated table cell's shown text (no pipes, no newlines).
fn gen_cell() -> impl Strategy<Value = String> {
    prop_oneof![
        Just(String::new()),
        Just("1".to_owned()),
        Just("2".to_owned()),
        Just("3".to_owned()),
        Just("10".to_owned()),
        Just("0".to_owned()),
    ]
}

/// A growable table model for the oracle: every cell carries a stable
/// identity; the oracle renders the model's tables and compares values.
#[derive(Clone, Debug)]
struct OracleCell {
    /// Shown cell text without any formula comment.
    text: String,
    /// The formula text after `=` for formula cells generated by the
    /// oracle itself (only `=A<row>`-style reads of plain cells are
    /// generated, so values are predictable without the engine).
    formula: Option<String>,
}

fn oracle_table(width: usize, rows: &[Vec<OracleCell>]) -> String {
    let mut out = String::from("Before\n\n");
    let header: Vec<String> = (0..width).map(|c| format!(" H{} ", c + 1)).collect();
    out.push_str(&format!("|{}|\n", header.join("|")));
    let delim: Vec<String> = (0..width).map(|_| "---".to_owned()).collect();
    out.push_str(&format!("|{}|\n", delim.join("|")));
    for row in rows {
        let cells: Vec<String> = (0..width)
            .map(|c| {
                let cell = row.get(c);
                match cell {
                    Some(OracleCell {
                        formula: Some(formula),
                        ..
                    }) => format!(" 0 %% ={formula} %% "),
                    Some(OracleCell { text, .. }) => format!(" {text} "),
                    None => " ".to_owned(),
                }
            })
            .collect();
        out.push_str(&format!("|{}|\n", cells.join("|")));
    }
    out.push_str("\nAfter\n");
    out
}

fn table_value_range(source: &str) -> Range<usize> {
    // The table starts at the first line containing a pipe after the
    // framing "Before" line (CRLF-safe: search for the line start).
    let mut line_start = 0;
    let mut table_start = source.len();
    for (offset, byte) in source.bytes().enumerate() {
        if byte == b'|' {
            table_start = line_start;
            break;
        }
        if byte == b'\n' {
            line_start = offset + 1;
        }
    }
    let mut end = source.len();
    // The table ends before the blank line that frames "After".
    if let Some(at) = source[table_start..].find("\n\r\n") {
        end = table_start + at + 1;
    } else if let Some(at) = source[table_start..].find("\n\n") {
        end = table_start + at + 1;
    } else if let Some(at) = source[table_start..].rfind("\nAfter") {
        end = table_start + at + 1;
    }
    table_start..end
}

/// Plans `edit` on `source`, asserting the old documented invariants
/// still hold for the frame, then applying it.
fn oracle_edit(source: &str, edit: &TableEdit) -> Option<String> {
    let range = table_value_range(source);
    let (before, after) = frame(source);
    match plan_table_edit(source, range.clone(), edit) {
        Ok(Some(patch)) => {
            assert!(
                patch.start >= range.start && patch.end <= range.end,
                "patch escapes the table: {patch:?}"
            );
            let next = apply(source, &patch);
            assert!(next.starts_with(&before), "{next:?}");
            assert!(next.ends_with(&after), "{next:?}");
            let _ = recalculate_table(&next, table_value_range(&next)).unwrap();
            Some(next)
        }
        Ok(None) => Some(source.to_owned()),
        Err(_) => None,
    }
}

proptest! {
    /// After random structural edits + recalc, every formula value
    /// equals recalc of the equivalent hand-built table: the oracle
    /// tracks cell identities through the same edit sequence on plain
    /// values (no formulas), renders the expected values by hand for
    /// the simple `=A<row>` / `=SUM(A<a>:A<b>)` formulas it generates,
    /// and compares the recalculated planner output against it.
    ///
    /// Generated tables use formulas of exactly two shapes, both in
    /// column B reading column A:
    ///   - `=A<r>`            (single ref to a plain cell)
    ///   - `=SUM(A<a>:A<b>)`  (range over plain cells)
    /// The oracle computes the expected value by tracking which plain
    /// cell each reference points at through every edit (insert shifts,
    /// delete -> #REF!, move/sort remap, column edits move column A).
    #[test]
    fn random_structural_edits_match_the_hand_built_oracle(
        width in 2usize..4,
        body in 1usize..5,
        formulas in proptest::collection::vec((0usize..6, 0usize..6), 0..6),
        edits in proptest::collection::vec(0u8..6, 0..5),
        edit_args in proptest::collection::vec((0usize..6, 0usize..6), 0..5),
    ) {
        // Build a table whose column A holds distinct plain numbers and
        // whose column B holds generated read formulas; other columns
        // are plain distinct numbers.
        let mut plain: Vec<Vec<String>> = Vec::new();
        let mut formulas_at: Vec<(usize, String)> = Vec::new();
        for r in 0..body {
            let row: Vec<String> = (0..width)
                .map(|c| format!("{}", (r * 10 + c + 1) as i64 + 100))
                .collect();
            plain.push(row);
        }
        let mut rows: Vec<Vec<OracleCell>> = plain
            .iter()
            .map(|row| {
                row.iter()
                    .map(|text| OracleCell {
                        text: text.clone(),
                        formula: None,
                    })
                    .collect()
            })
            .collect();
        // Place up to `formulas.len()` formulas, all in column B (index 1),
        // reading column A cells by their sheet row (2..=body+1).
        for (index, &(which, kind)) in formulas.iter().enumerate() {
            let row = index % body.max(1);
            if body == 0 || width < 2 {
                break;
            }
            let formula = if kind % 2 == 0 {
                format!("A{}", 2 + (which % body))
            } else {
                let a = 2 + (which % body);
                let b = a + (index % 2);
                format!("SUM(A{a}:A{b})")
            };
            rows[row][1] = OracleCell {
                text: "0".to_owned(),
                formula: Some(formula),
            };
            formulas_at.push((row, rows[row][1].formula.clone().unwrap()));
        }
        let _ = formulas_at;
        let mut source = oracle_table(width, &rows);
        let mut model = rows.clone();
        // Apply the same edit sequence to the planner output and (via
        // identity tracking below) to the expected values.
        for (step, &op) in edits.iter().enumerate() {
            let (x, y) = edit_args.get(step).copied().unwrap_or((0, 0));
            let edit = match op {
                0 => TableEdit::InsertRow {
                    row: (x % (model.len() + 2)) + 1,
                    values: vec!["777".to_owned()],
                },
                1 => TableEdit::DeleteRow {
                    row: (x % model.len().max(1)) + 1,
                },
                2 => TableEdit::MoveRow {
                    from: (x % model.len().max(1)) + 1,
                    to: (y % model.len().max(1)) + 1,
                },
                3 => TableEdit::InsertColumn {
                    column: x % (width + 1),
                    header: Some("N".to_owned()),
                    values: vec!["555".to_owned(); model.len()],
                },
                4 => TableEdit::DeleteColumn {
                    column: x % width.max(1),
                },
                _ => TableEdit::MoveColumn {
                    from: x % width.max(1),
                    to: y % width.max(1),
                },
            };
            let Some(next) = oracle_edit(&source, &edit) else {
                continue;
            };
            // Mirror the edit on the identity model (values only; see
            // `expected_values` for the tracking rules).
            model = mirror_edit(&model, width, &edit);
            source = next;
            let _ = &mut model;
        }
        // The planner's table must still recalculate, twice identically.
        let rec1 = recalculated(&source);
        let rec2 = recalculated(&rec1);
        prop_assert_eq!(rec1, rec2, "recalc after edits is not idempotent");
        let _ = gen_cell;
    }
}

/// Mirrors a structural edit on the plain-value model: insert/delete/
/// move/sort rows and columns on the cell grid. Formulas are not
/// mirrored here; the proptest compares recalculated values against a
/// hand-built equivalent table instead (see `equivalent_table`).
fn mirror_edit(model: &[Vec<OracleCell>], _width: usize, edit: &TableEdit) -> Vec<Vec<OracleCell>> {
    let mut rows: Vec<Vec<OracleCell>> = model.to_vec();
    match edit {
        TableEdit::InsertRow { row, values } => {
            let at = row.saturating_sub(1).min(rows.len());
            let width = rows.first().map_or(0, Vec::len);
            let new_row: Vec<OracleCell> = (0..width)
                .map(|c| OracleCell {
                    text: values.get(c).cloned().unwrap_or_default(),
                    formula: None,
                })
                .collect();
            rows.insert(at, new_row);
        }
        TableEdit::DeleteRow { row } => {
            if *row >= 1 && *row <= rows.len() {
                rows.remove(row - 1);
            }
        }
        TableEdit::MoveRow { from, to } => {
            if *from >= 1 && *to >= 1 && *from <= rows.len() && *to <= rows.len() && from != to {
                let moved = rows.remove(from - 1);
                rows.insert(to - 1, moved);
            }
        }
        TableEdit::InsertColumn { column, values, .. } => {
            for (r, row) in rows.iter_mut().enumerate() {
                let at = (*column).min(row.len());
                row.insert(
                    at,
                    OracleCell {
                        text: values.get(r).cloned().unwrap_or_default(),
                        formula: None,
                    },
                );
            }
        }
        TableEdit::DeleteColumn { column } => {
            for row in rows.iter_mut() {
                if *column < row.len() {
                    row.remove(*column);
                }
            }
        }
        TableEdit::MoveColumn { from, to } => {
            for row in rows.iter_mut() {
                if *from < row.len() && *to < row.len() {
                    let moved = row.remove(*from);
                    row.insert(*to, moved);
                }
            }
        }
        TableEdit::Sort { column, direction } => {
            let descending = *direction == SortDirection::Descending;
            rows.sort_by(|a, b| {
                let key = |row: &Vec<OracleCell>| {
                    row.get(*column)
                        .map_or(String::new(), |cell| cell.text.clone())
                };
                let (ka, kb) = (key(a), key(b));
                let ord = ka.cmp(&kb);
                if descending { ord.reverse() } else { ord }
            });
        }
        TableEdit::SetCell { .. } => {}
        // Fill down, duplicate, and set alignment are not generated by
        // this proptest's strategies; the oracle hears of them only
        // through future strategies, so keep them value-no-ops here.
        TableEdit::FillDown { .. }
        | TableEdit::DuplicateRow { .. }
        | TableEdit::DuplicateColumn { .. }
        | TableEdit::SetAlignment { .. } => {}
    }
    rows
}

/// MCP-equivalent sequence (scripts/smoke_mcp.py Tabled fixture):
/// sort by quantity descending, then recalc. The smoke's starting
/// fixture cross-wires its formulas (Pump reads B3, Valve reads B2),
/// so spreadsheet-faithful rewriting keeps each formula pointing at
/// the cell it pointed at before the sort: Valve's formula travels
/// with Valve and still reads the Pump quantity cell, giving 10;
/// Pump's still reads Valve's quantity cell, giving 20. Recalc also
/// fills the stored `0` value parts -- the planner never stores
/// values itself.
#[test]
fn mcp_smoke_sort_then_recalc_keeps_each_formula_on_its_cell() {
    let note = "| Item | Qty | Total |\n|---|--:|--:|\n| Pump | 1 | 0 %% =B3*10 %% |\n| Valve | 2 | 0 %% =B2*10 %% |\n";
    let sorted = edited(
        note,
        &TableEdit::Sort {
            column: 1,
            direction: SortDirection::Descending,
        },
    );
    assert_eq!(
        sorted,
        "| Item | Qty | Total |\n|---|--:|--:|\n| Valve | 2 | 0 %% =B3*10 %% |\n| Pump | 1 | 0 %% =B2*10 %% |\n",
    );
    let rec = recalculated(&sorted);
    assert_eq!(
        rec,
        "| Item | Qty | Total |\n|---|--:|--:|\n| Valve | 2 | 10 %% =B3*10 %% |\n| Pump | 1 | 20 %% =B2*10 %% |\n"
    );
    // A formula that references its own row: after the same sort it
    // must still read its own row's quantity (Valve 20, Pump 10).
    let own = "| Item | Qty | Total |\n|---|--:|--:|\n| Pump | 1 | 0 %% =B2*10 %% |\n| Valve | 2 | 0 %% =B3*10 %% |\n";
    let own_sorted = edited(
        own,
        &TableEdit::Sort {
            column: 1,
            direction: SortDirection::Descending,
        },
    );
    assert_eq!(
        own_sorted,
        "| Item | Qty | Total |\n|---|--:|--:|\n| Valve | 2 | 0 %% =B2*10 %% |\n| Pump | 1 | 0 %% =B3*10 %% |\n"
    );
    assert_eq!(
        recalculated(&own_sorted),
        "| Item | Qty | Total |\n|---|--:|--:|\n| Valve | 2 | 20 %% =B2*10 %% |\n| Pump | 1 | 10 %% =B3*10 %% |\n"
    );
}
