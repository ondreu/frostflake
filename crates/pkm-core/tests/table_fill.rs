//! Fill down, duplicate row/column, and set alignment (table-parity tasks
//! T2 and T5, docs/table-parity.md section 6): `FillDown` copies one body
//! cell's value part and its trailing formula comment into the rows below
//! it (relative A1 references copy verbatim; `[@Name]` follows the row);
//! `DuplicateRow` and `DuplicateColumn` insert a copy of a row/column
//! right below/to the right, with the table's references rewritten in the
//! same patch; `SetAlignment` rewrites only one delimiter segment. Every
//! other byte of the note stays as it was.

use std::ops::Range;

use pkm_core::table::{TableEdit, plan_table_edit};
use pkm_core::table_recalc::recalculate_table;

fn apply(source: &str, patch: &pkm_core::sheet::Patch) -> String {
    let mut out = source.to_owned();
    out.replace_range(patch.start..patch.end, &patch.replacement);
    out
}

/// Applies one structural edit to the whole-table range (fixtures carry a
/// "Before" frame line; the table starts at the first line with a pipe).
fn edited(source: &str, edit: &TableEdit) -> String {
    match plan_table_edit(source, range_of(source), edit) {
        Ok(Some(patch)) => apply(source, &patch),
        Ok(None) => source.to_owned(),
        Err(error) => panic!("edit refused: {error:?}"),
    }
}

fn edited_and_recalculated(source: &str, edit: &TableEdit) -> String {
    recalculated(&edited(source, edit))
}

fn recalculated(source: &str) -> String {
    let patches = recalculate_table(source, range_of(source)).unwrap();
    let mut out = source.to_owned();
    for patch in patches.iter().rev() {
        out.replace_range(patch.start..patch.end, &patch.replacement);
    }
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
    table_start..source.len()
}

fn range_of(source: &str) -> Range<usize> {
    if source.starts_with("Before") {
        table_value_range(source)
    } else {
        0..source.len()
    }
}

// ---------------------------------------------------------------------
// FillDown
// ---------------------------------------------------------------------

#[test]
fn fill_down_copies_a_plain_value_over_existing_rows() {
    let note = "| Item | Qty |\n|---|---|\n| Pump | 2 |\n| Valve | 5 |\n| Bolt | 7 |\n";
    let out = edited(
        note,
        &TableEdit::FillDown {
            column: 1,
            from_row: 1,
            to_row: 3,
        },
    );
    assert_eq!(
        out,
        "| Item | Qty |\n|---|---|\n| Pump | 2 |\n| Valve | 2 |\n| Bolt | 2 |\n"
    );
}

#[test]
fn fill_down_over_a_named_row_formula_recomputes_per_row() {
    // [@Qty] follows the formula's own row, so each filled cell reads
    // its own row's quantity after the copy.
    let note = "| Item | Qty | Total |\n|---|---|---|\n\
                | Pump | 2 | 0 %% =[@Qty]*10 %% |\n\
                | Valve | 3 | 0 |\n\
                | Bolt | 4 | 0 |\n";
    let out = edited_and_recalculated(
        note,
        &TableEdit::FillDown {
            column: 2,
            from_row: 1,
            to_row: 3,
        },
    );
    assert_eq!(
        out,
        "| Item | Qty | Total |\n|---|---|---|\n\
         | Pump | 2 | 20 %% =[@Qty]*10 %% |\n\
         | Valve | 3 | 30 %% =[@Qty]*10 %% |\n\
         | Bolt | 4 | 40 %% =[@Qty]*10 %% |\n"
    );
}

#[test]
fn fill_down_copies_relative_a1_references_verbatim() {
    // Decision (documented in docs/table-formulas.md): a relative A1
    // reference copies character for character, so every filled row
    // reads the same source cell -- unlike a structural insert, fill
    // down performs no reference rewriting at all.
    let note = "| Item | Qty | Total |\n|---|---|---|\n\
                | Pump | 2 | 0 %% =B2*10 %% |\n\
                | Valve | 3 | 0 |\n\
                | Bolt | 4 | 0 |\n";
    let out = edited_and_recalculated(
        note,
        &TableEdit::FillDown {
            column: 2,
            from_row: 1,
            to_row: 3,
        },
    );
    assert_eq!(
        out,
        "| Item | Qty | Total |\n|---|---|---|\n\
         | Pump | 2 | 20 %% =B2*10 %% |\n\
         | Valve | 3 | 20 %% =B2*10 %% |\n\
         | Bolt | 4 | 20 %% =B2*10 %% |\n"
    );
}

#[test]
fn fill_down_carries_the_source_value_part_with_the_formula() {
    // The copied text is the source cell's whole shown content (value
    // part plus trailing formula comment); recalculation then refreshes
    // each row's value part.
    let note = "| A | B |\n|---|---|\n| 1 | 9 %% =A2+1 %% |\n| 5 | 0 |\n| 6 | 0 |\n";
    let out = edited_and_recalculated(
        note,
        &TableEdit::FillDown {
            column: 1,
            from_row: 1,
            to_row: 3,
        },
    );
    assert_eq!(
        out,
        "| A | B |\n|---|---|\n| 1 | 2 %% =A2+1 %% |\n| 5 | 2 %% =A2+1 %% |\n| 6 | 2 %% =A2+1 %% |\n"
    );
}

#[test]
fn fill_down_over_an_empty_target_cell_keeps_the_segment_padding() {
    // An empty target cell is one space segment; the copied content is
    // written with one leading space and keeps at least one space
    // before the pipe.
    let note = "| Item | Note |\n|---|---|\n| Pump | x |\n| Valve |  |\n";
    let out = edited(
        note,
        &TableEdit::FillDown {
            column: 1,
            from_row: 1,
            to_row: 2,
        },
    );
    assert_eq!(
        out,
        "| Item | Note |\n|---|---|\n| Pump | x |\n| Valve | x |\n"
    );
}

#[test]
fn fill_down_from_an_empty_cell_clears_the_rows_below() {
    let note = "| Item | Note |\n|---|---|\n| Pump |  |\n| Valve | x |\n| Bolt | y |\n";
    let out = edited(
        note,
        &TableEdit::FillDown {
            column: 1,
            from_row: 1,
            to_row: 3,
        },
    );
    assert_eq!(
        out,
        "| Item | Note |\n|---|---|\n| Pump |  |\n| Valve |  |\n| Bolt |  |\n"
    );
}

#[test]
fn fill_down_into_a_short_row_appends_the_cell() {
    // A ragged target row gains the missing cell after its last pipe
    // (as set_cell appends), not a refusal.
    let note = "| A | B |\n|---|---|\n| 1 | x |\n| 2 |\n";
    let out = edited(
        note,
        &TableEdit::FillDown {
            column: 1,
            from_row: 1,
            to_row: 2,
        },
    );
    assert_eq!(out, "| A | B |\n|---|---|\n| 1 | x |\n| 2 | x |\n");
}

#[test]
fn fill_down_keeps_the_target_segment_padding() {
    // Padding of untouched cells and of the target segment's outer
    // spaces survives; only the content range between the spaces is
    // replaced.
    let note = "Before\n| A |   B   |\n|---|---|\n| 1 | x |\n| 2 |     y     |\nAfter\n";
    let out = edited(
        note,
        &TableEdit::FillDown {
            column: 1,
            from_row: 1,
            to_row: 2,
        },
    );
    assert_eq!(
        out,
        "Before\n| A |   B   |\n|---|---|\n| 1 | x |\n| 2 |     x     |\nAfter\n"
    );
}

#[test]
fn fill_down_is_a_noop_when_from_row_equals_to_row() {
    let note = "| A | B |\n|---|---|\n| 1 | x |\n| 2 | y |\n";
    let patch = plan_table_edit(
        note,
        0..note.len(),
        &TableEdit::FillDown {
            column: 1,
            from_row: 2,
            to_row: 2,
        },
    )
    .unwrap();
    assert_eq!(patch, None);
    assert_eq!(
        edited(
            note,
            &TableEdit::FillDown {
                column: 1,
                from_row: 2,
                to_row: 2
            }
        ),
        note
    );
}

#[test]
fn fill_down_refuses_bad_ranges_with_a_typed_error() {
    let note = "| A | B |\n|---|---|\n| 1 | x |\n| 2 | y |\n";
    for edit in [
        // from_row > to_row
        TableEdit::FillDown {
            column: 0,
            from_row: 3,
            to_row: 2,
        },
        // from_row 0 is the header, not a body row
        TableEdit::FillDown {
            column: 0,
            from_row: 0,
            to_row: 2,
        },
        // to_row past the last body row
        TableEdit::FillDown {
            column: 0,
            from_row: 1,
            to_row: 3,
        },
        // column past the header width
        TableEdit::FillDown {
            column: 2,
            from_row: 1,
            to_row: 2,
        },
        // empty range: from_row == to_row == 0
        TableEdit::FillDown {
            column: 0,
            from_row: 0,
            to_row: 0,
        },
    ] {
        assert_eq!(
            plan_table_edit(note, 0..note.len(), &edit),
            Err(pkm_core::table::TableError::OutOfRange),
            "{edit:?}"
        );
    }
    // A body-less table refuses every fill.
    let bare = "| A | B |\n|---|---|\n";
    assert_eq!(
        plan_table_edit(
            bare,
            0..bare.len(),
            &TableEdit::FillDown {
                column: 0,
                from_row: 1,
                to_row: 1
            }
        ),
        Err(pkm_core::table::TableError::OutOfRange)
    );
}

#[test]
fn fill_down_on_crlf_keeps_crlf_and_other_lines_byte_for_byte() {
    let note = "Before\r\n| A | B |\r\n|---|---|\r\n| 1 | x |\r\n| 2 | y |\r\nAfter\r\n";
    let out = edited(
        note,
        &TableEdit::FillDown {
            column: 1,
            from_row: 1,
            to_row: 2,
        },
    );
    assert_eq!(
        out,
        "Before\r\n| A | B |\r\n|---|---|\r\n| 1 | x |\r\n| 2 | x |\r\nAfter\r\n"
    );
    // Idempotent recalc: nothing left to patch after the fill.
    assert!(recalculate_table(&out, range_of(&out)).unwrap().is_empty());
}

// ---------------------------------------------------------------------
// DuplicateRow
// ---------------------------------------------------------------------

#[test]
fn duplicate_row_inserts_a_copy_right_below() {
    let note = "| A | B |\n|---|---|\n| 1 | x |\n| 2 | y |\n| 3 | z |\n";
    let out = edited(note, &TableEdit::DuplicateRow { row: 1 });
    assert_eq!(
        out,
        "| A | B |\n|---|---|\n| 1 | x |\n| 1 | x |\n| 2 | y |\n| 3 | z |\n"
    );
}

#[test]
fn duplicate_row_of_the_last_row_and_of_a_short_row() {
    let note = "| A | B |\n|---|---|\n| 1 | x |\n| 2 |\n";
    let last = edited(note, &TableEdit::DuplicateRow { row: 2 });
    assert_eq!(last, "| A | B |\n|---|---|\n| 1 | x |\n| 2 |\n| 2 |\n");
    // Duplicating at EOF without a trailing newline: the new line's
    // ending follows the table's own (LF here stays LF by default).
    let eof = "| A | B |\n|---|---|\n| 1 | x |";
    let out = edited(eof, &TableEdit::DuplicateRow { row: 1 });
    assert_eq!(out, "| A | B |\n|---|---|\n| 1 | x |\n| 1 | x |");
}

#[test]
fn duplicate_row_rewrites_references_like_an_insert_then_keeps_the_formula_text() {
    // The copy lands in a new row, so the T1 insert rewrite shifts the
    // references of cells at and below the copy (and of formulas above
    // that read them); the copy itself keeps the original's formula
    // text verbatim, so a relative A1 reference reads the same cell
    // from both rows, while [@Name] follows each copy's own row.
    let note = "| A | B | C |\n|---|---|---|\n\
                | 1 | 2 | 0 %% =A2 %% |\n\
                | 3 | 4 | 0 %% =[@A] %% |\n";
    let out = edited_and_recalculated(note, &TableEdit::DuplicateRow { row: 1 });
    assert_eq!(
        out,
        "| A | B | C |\n|---|---|---|\n\
         | 1 | 2 | 1 %% =A2 %% |\n\
         | 1 | 2 | 1 %% =A2 %% |\n\
         | 3 | 4 | 3 %% =[@A] %% |\n"
    );
    // Idempotent recalc after the edit.
    assert!(recalculate_table(&out, range_of(&out)).unwrap().is_empty());
}

#[test]
fn duplicate_row_keeps_crlf_and_the_copied_lines_padding() {
    let note = "| A |   B   |\r\n|---|---|\r\n| 1 | x |\r\n| 2 |     y     |\r\n";
    let out = edited(note, &TableEdit::DuplicateRow { row: 2 });
    assert_eq!(
        out,
        "| A |   B   |\r\n|---|---|\r\n| 1 | x |\r\n| 2 |     y     |\r\n| 2 |     y     |\r\n"
    );
}

#[test]
fn duplicate_row_refuses_out_of_range() {
    let note = "| A | B |\n|---|---|\n| 1 | x |\n";
    for row in [0, 2, 99] {
        assert_eq!(
            plan_table_edit(note, 0..note.len(), &TableEdit::DuplicateRow { row }),
            Err(pkm_core::table::TableError::OutOfRange),
            "row {row}"
        );
    }
    let bare = "| A | B |\n|---|---|\n";
    assert_eq!(
        plan_table_edit(bare, 0..bare.len(), &TableEdit::DuplicateRow { row: 1 }),
        Err(pkm_core::table::TableError::OutOfRange)
    );
}

// ---------------------------------------------------------------------
// DuplicateColumn
// ---------------------------------------------------------------------

#[test]
fn duplicate_column_copies_to_the_right_with_a_unique_header() {
    let note = "| Item | Qty |\n|---|---|\n| Pump | 2 |\n| Valve | 3 |\n";
    let out = edited(note, &TableEdit::DuplicateColumn { column: 1 });
    assert_eq!(
        out,
        "| Item | Qty | Qty 2 |\n|---|---|---|\n| Pump | 2 | 2 |\n| Valve | 3 | 3 |\n"
    );
    // A second duplication of the original column picks the next free
    // suffix and lands right of the original again.
    let twice = edited(&out, &TableEdit::DuplicateColumn { column: 1 });
    assert_eq!(
        twice,
        "| Item | Qty | Qty 3 | Qty 2 |\n|---|---|---|---|\n| Pump | 2 | 2 | 2 |\n| Valve | 3 | 3 | 3 |\n"
    );
}

#[test]
fn duplicate_column_of_an_empty_header_uses_the_trimmed_name() {
    let note = "| A |  |\n|---|---|\n| 1 | x |\n";
    let out = edited(note, &TableEdit::DuplicateColumn { column: 1 });
    assert_eq!(out, "| A |  |  2  |\n|---|---|---|\n| 1 | x | x |\n");
}

#[test]
fn duplicate_column_copies_the_delimiter_segment_verbatim() {
    // The copied delimiter keeps its exact spacing and colons.
    let note = "| A | B |\n|---| :-: |\n| 1 | x |\n";
    let out = edited(note, &TableEdit::DuplicateColumn { column: 1 });
    assert_eq!(out, "| A | B | B 2 |\n|---| :-: | :-: |\n| 1 | x | x |\n");
}

#[test]
fn duplicate_column_rewrites_references_like_an_insert() {
    // The copy is inserted to the right; references at and right of the
    // insertion shift (T1), and the copy keeps the original's formula
    // text, so [Name] now resolves by header name: the copy's header is
    // unique ("B 2"), formulas naming [B] still read the original.
    let note = "| A | B | C |\n|---|---|---|\n| 2 | 3 | 0 %% =B2 %% |\n";
    let out = edited_and_recalculated(note, &TableEdit::DuplicateColumn { column: 1 });
    assert_eq!(
        out,
        "| A | B | B 2 | C |\n|---|---|---|---|\n| 2 | 3 | 3 | 3 %% =B2 %% |\n"
    );
    assert!(recalculate_table(&out, range_of(&out)).unwrap().is_empty());
}

#[test]
fn duplicate_column_of_a_formula_column_keeps_the_formula_in_the_copy() {
    let note = "| A | F |\n|---|---|\n| 5 | 0 %% =A2*2 %% |\n";
    let out = edited_and_recalculated(note, &TableEdit::DuplicateColumn { column: 1 });
    assert_eq!(
        out,
        "| A | F | F 2 |\n|---|---|---|\n| 5 | 10 %% =A2*2 %% | 10 %% =A2*2 %% |\n"
    );
}

#[test]
fn duplicate_column_refuses_out_of_range() {
    let note = "| A | B |\n|---|---|\n| 1 | x |\n";
    assert_eq!(
        plan_table_edit(
            note,
            0..note.len(),
            &TableEdit::DuplicateColumn { column: 2 }
        ),
        Err(pkm_core::table::TableError::OutOfRange)
    );
    let bare = "| A | B |\n|---|---|\n| 1 | x |\n";
    assert_eq!(
        plan_table_edit(
            bare,
            0..bare.len(),
            &TableEdit::DuplicateColumn { column: 99 }
        ),
        Err(pkm_core::table::TableError::OutOfRange)
    );
}

#[test]
fn duplicate_column_on_crlf_and_header_only_tables() {
    let note = "| A | B |\r\n|---|---|\r\n| 1 | x |\r\n";
    let out = edited(note, &TableEdit::DuplicateColumn { column: 0 });
    assert_eq!(out, "| A | A 2 | B |\r\n|---|---|---|\r\n| 1 | 1 | x |\r\n");
    let bare = "| A | B |\n|---|---|\n";
    let out = edited(bare, &TableEdit::DuplicateColumn { column: 1 });
    assert_eq!(out, "| A | B | B 2 |\n|---|---|---|\n");
}

// ---------------------------------------------------------------------
// SetAlignment
// ---------------------------------------------------------------------

#[test]
fn set_alignment_rewrites_only_the_delimiter_segment() {
    let note = "| A | B | C | D |\n|---|---|---|---|\n| 1 | 2 | 3 | 4 |\n";
    let out = edited(
        note,
        &TableEdit::SetAlignment {
            column: 1,
            alignment: pkm_core::table::ColumnAlignment::Center,
        },
    );
    assert_eq!(
        out,
        "| A | B | C | D |\n|---|:---:|---|---|\n| 1 | 2 | 3 | 4 |\n"
    );
    let out = edited(
        note,
        &TableEdit::SetAlignment {
            column: 2,
            alignment: pkm_core::table::ColumnAlignment::Right,
        },
    );
    assert_eq!(
        out,
        "| A | B | C | D |\n|---|---|---:|---|\n| 1 | 2 | 3 | 4 |\n"
    );
    let out = edited(
        note,
        &TableEdit::SetAlignment {
            column: 0,
            alignment: pkm_core::table::ColumnAlignment::Left,
        },
    );
    assert_eq!(
        out,
        "| A | B | C | D |\n|:---|---|---|---|\n| 1 | 2 | 3 | 4 |\n"
    );
    let out = edited(
        note,
        &TableEdit::SetAlignment {
            column: 3,
            alignment: pkm_core::table::ColumnAlignment::None,
        },
    );
    assert_eq!(out, note);
}

#[test]
fn set_alignment_preserves_dash_count_and_spacing_style() {
    // Tight delimiters stay tight; spaced ones keep their spaces.
    let tight = "|A|B|\n|-|-:|\n|1|2|\n";
    let out = edited(
        tight,
        &TableEdit::SetAlignment {
            column: 0,
            alignment: pkm_core::table::ColumnAlignment::Center,
        },
    );
    assert_eq!(out, "|A|B|\n|:-:|-:|\n|1|2|\n");
    let spaced = "| A | B |\n| :--- | ---: |\n| 1 | 2 |\n";
    let out = edited(
        spaced,
        &TableEdit::SetAlignment {
            column: 1,
            alignment: pkm_core::table::ColumnAlignment::Left,
        },
    );
    assert_eq!(out, "| A | B |\n| :--- | :--- |\n| 1 | 2 |\n");
    let wide = "| A | B |\n| ----- | ----- |\n| 1 | 2 |\n";
    let out = edited(
        wide,
        &TableEdit::SetAlignment {
            column: 0,
            alignment: pkm_core::table::ColumnAlignment::Right,
        },
    );
    assert_eq!(out, "| A | B |\n| -----: | ----- |\n| 1 | 2 |\n");
}

#[test]
fn set_alignment_none_removes_both_colons() {
    let note = "| A | B | C |\n| :---: | ---: | :--- |\n| 1 | 2 | 3 |\n";
    let out = edited(
        note,
        &TableEdit::SetAlignment {
            column: 0,
            alignment: pkm_core::table::ColumnAlignment::None,
        },
    );
    assert_eq!(out, "| A | B | C |\n| --- | ---: | :--- |\n| 1 | 2 | 3 |\n");
    let out = edited(
        note,
        &TableEdit::SetAlignment {
            column: 1,
            alignment: pkm_core::table::ColumnAlignment::Left,
        },
    );
    assert_eq!(
        out,
        "| A | B | C |\n| :---: | :--- | :--- |\n| 1 | 2 | 3 |\n"
    );
}

#[test]
fn set_alignment_is_a_noop_when_already_aligned() {
    let note = "| A | B |\n| :---: | ---: |\n| 1 | 2 |\n";
    let patch = plan_table_edit(
        note,
        0..note.len(),
        &TableEdit::SetAlignment {
            column: 0,
            alignment: pkm_core::table::ColumnAlignment::Center,
        },
    )
    .unwrap();
    assert_eq!(patch, None);
    assert_eq!(
        plan_table_edit(
            note,
            0..note.len(),
            &TableEdit::SetAlignment {
                column: 1,
                alignment: pkm_core::table::ColumnAlignment::Right,
            },
        )
        .unwrap(),
        None
    );
}

#[test]
fn set_alignment_refuses_out_of_range_and_keeps_insert_neighbour_copy() {
    let note = "| A | B |\n|---|---|\n| 1 | 2 |\n";
    assert_eq!(
        plan_table_edit(
            note,
            0..note.len(),
            &TableEdit::SetAlignment {
                column: 2,
                alignment: pkm_core::table::ColumnAlignment::Center,
            },
        ),
        Err(pkm_core::table::TableError::OutOfRange)
    );
    // InsertColumn still copies the (now changed) neighbour style, and
    // a duplicated column's delimiter copies its source verbatim.
    let centered = edited(
        note,
        &TableEdit::SetAlignment {
            column: 0,
            alignment: pkm_core::table::ColumnAlignment::Center,
        },
    );
    let inserted = edited(
        &centered,
        &TableEdit::InsertColumn {
            column: 1,
            header: Some("X".to_owned()),
            values: vec!["9".to_owned()],
        },
    );
    assert_eq!(
        inserted,
        "| A | X | B |\n|:---:|:---:|---|\n| 1 | 9 | 2 |\n"
    );
}

#[test]
fn set_alignment_on_crlf_keeps_every_other_byte() {
    let note = "Before\r\n| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\nAfter\r\n";
    let out = edited(
        note,
        &TableEdit::SetAlignment {
            column: 1,
            alignment: pkm_core::table::ColumnAlignment::Center,
        },
    );
    assert_eq!(
        out,
        "Before\r\n| A | B |\r\n|---|:---:|\r\n| 1 | 2 |\r\nAfter\r\n"
    );
    assert!(recalculate_table(&out, range_of(&out)).unwrap().is_empty());
}

#[test]
fn alignment_json_names_are_left_center_right_none() {
    // The JSON hosts send: snake_case, exactly these words.
    for (word, alignment) in [
        ("left", pkm_core::table::ColumnAlignment::Left),
        ("center", pkm_core::table::ColumnAlignment::Center),
        ("right", pkm_core::table::ColumnAlignment::Right),
        ("none", pkm_core::table::ColumnAlignment::None),
    ] {
        let request = format!("{{\"op\":\"set_alignment\",\"column\":0,\"alignment\":\"{word}\"}}");
        let patched =
            pkm_core::table::table_edit_request_json("| A |\n|---|\n| 1 |\n", 0, 11, &request);
        assert!(!patched.contains("error"), "{word}: {patched}");
        let edit: TableEdit = serde_json::from_str(&request).unwrap();
        assert_eq!(
            edit,
            TableEdit::SetAlignment {
                column: 0,
                alignment
            }
        );
    }
    // An unknown alignment word is an invalid request, not a default.
    let bad = pkm_core::table::table_edit_request_json(
        "| A |\n|---|\n| 1 |\n",
        0,
        11,
        "{\"op\":\"set_alignment\",\"column\":0,\"alignment\":\"justify\"}",
    );
    assert_eq!(bad, "{\"error\":\"invalid_request\"}");
}
