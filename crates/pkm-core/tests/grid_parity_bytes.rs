//! Byte preservation for the full-tab Markdown grid. Every planner patch must
//! stay inside the table's own byte range: framing notes, frontmatter, other
//! tables, diacritics and line endings remain byte-for-byte identical.

use pkm_core::sheet::Patch;
use pkm_core::table::{SortDirection, TableEdit, plan_table_edit, table_ranges};

fn apply(source: &str, patch: &Patch) -> String {
    assert!(patch.end >= patch.start);
    let mut out = source.to_owned();
    out.replace_range(patch.start..patch.end, &patch.replacement);
    out
}

fn note() -> String {
    "---\r\ntitle: Řepa & chléb\r\n---\r\n\r\nBefore 😀\r\n\r\n\
     | Item | Qty | Note |\r\n| ---- | --- | ---- |\r\n\
     | Řepa | 2 | a\\|b |\r\n| Desk | 10 | x |\r\n| Book | 3 | y |\r\n\r\n\
     After ☕\r\n"
        .to_owned()
}

#[test]
fn keep_the_sorted_order_patches_only_the_table_byte_range() {
    let source = note();
    let range = table_ranges(&source).into_iter().next().expect("one table");
    let patch = plan_table_edit(
        &source,
        range.clone(),
        &TableEdit::Sort {
            column: 1,
            direction: SortDirection::Descending,
            keep_last: 0,
        },
    )
    .expect("sort plan")
    .expect("sort changes the table");
    assert!(
        patch.start >= range.start && patch.end <= range.end,
        "patch {patch:?} escapes {range:?}"
    );

    let next = apply(&source, &patch);
    assert!(
        next.starts_with(&source[..range.start]),
        "bytes before the table are identical"
    );
    assert!(
        next.ends_with(&source[range.end..]),
        "bytes after the table are identical"
    );
    assert!(next.starts_with("---\r\ntitle: Řepa & chléb\r\n---\r\n\r\nBefore 😀\r\n\r\n"));
    assert!(next.ends_with("\r\nAfter ☕\r\n"));

    let body = &next[range.start..range.end];
    assert!(body.find("| Desk | 10 |").unwrap() < body.find("| Book | 3 |").unwrap());
    assert!(body.find("| Book | 3 |").unwrap() < body.find("| Řepa | 2 |").unwrap());
    assert!(body.contains("a\\|b"), "an escaped pipe stays escaped");
    assert!(body.contains("\r\n"), "CRLF line endings survive");
}

#[test]
fn a_cell_write_keeps_the_header_the_escape_and_the_frame() {
    let source = note();
    let range = table_ranges(&source).into_iter().next().unwrap();
    let patch = plan_table_edit(
        &source,
        range.clone(),
        &TableEdit::SetCell {
            row: 1,
            column: 0,
            value: "Žluťoučký | kůň".to_owned(),
        },
    )
    .unwrap()
    .unwrap();
    assert!(patch.start >= range.start && patch.end <= range.end);
    let next = apply(&source, &patch);
    assert!(next.starts_with(&source[..range.start]));
    assert!(next.ends_with(&source[range.end..]));
    assert!(next.contains("| Žluťoučký \\| kůň |"));
    assert!(
        next.contains("| Item | Qty | Note |"),
        "header byte range untouched"
    );
    assert!(
        next.contains("| Desk | 10 | x |"),
        "other rows byte-identical"
    );
}

#[test]
fn a_sequence_of_grid_edits_keeps_the_frame_byte_for_byte() {
    let mut source = note();
    let frame_prefix = source[..table_ranges(&source)[0].start].to_owned();
    let frame_suffix = source[table_ranges(&source)[0].end..].to_owned();
    let edits = [
        TableEdit::DuplicateRow { row: 1 },
        TableEdit::InsertColumn {
            column: 1,
            header: Some("New".to_owned()),
            values: vec![
                "1".to_owned(),
                "2".to_owned(),
                "3".to_owned(),
                "4".to_owned(),
            ],
        },
        TableEdit::MoveRow { from: 1, to: 3 },
        TableEdit::SetAlignment {
            column: 1,
            alignment: pkm_core::table::ColumnAlignment::Right,
        },
        TableEdit::DeleteRow { row: 2 },
        TableEdit::Sort {
            column: 1,
            direction: SortDirection::Ascending,
            keep_last: 0,
        },
    ];
    for edit in edits {
        let range = table_ranges(&source)
            .into_iter()
            .next()
            .expect("still one table");
        let Some(patch) = plan_table_edit(&source, range.clone(), &edit).expect("plan") else {
            continue;
        };
        // A row deletion covers the last row's line ending too; that newline
        // is part of the table row, not of the note frame after it.
        let allowed_end = if source[range.end..].starts_with("\r\n") {
            range.end + 2
        } else if source[range.end..].starts_with('\n') {
            range.end + 1
        } else {
            range.end
        };
        assert!(
            patch.start >= range.start && patch.end <= allowed_end,
            "{edit:?}: {patch:?} in {range:?} + ending"
        );
        source = apply(&source, &patch);
        assert!(
            source.starts_with(&frame_prefix),
            "{edit:?} changed the prefix"
        );
        assert!(
            source.ends_with(&frame_suffix),
            "{edit:?} changed the suffix"
        );
    }
}
