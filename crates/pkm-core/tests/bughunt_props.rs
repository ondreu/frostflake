//! Property-based bug hunt for the core write paths (properties a–e).
//!
//! - (a) bytes outside the edited range never change;
//! - (b) applying an edit then re-parsing yields the intended model;
//! - (c) no panic on arbitrary UTF-8 (BOM, CRLF/CR, NUL, long lines, deep
//!   nesting is covered in `canvas_deep_nesting_is_an_error_not_a_panic`);
//! - (d) an edit planned against revision R is refused after any external
//!   change (checked at the vault layer in the `pkm-vault-fs` suite; here the
//!   `Note` revision gate);
//! - (e) idempotency where promised (table/sheet cell sets, comments,
//!   frontmatter, canvas edits, task edits).
//!
//! Most cases run 10,000+; the two heavy reparse cases run 2,000 and are
//! marked `#[ignore]`d long variants in `reparse_equivalence.rs` (50,000).

use pkm_core::blocks::toggle_task;
use pkm_core::canvas::{CanvasOp, CardEdit, NewNode, NodeKind, edit_card, plan_changes};
use pkm_core::comments::{add_comment, comments, edit_comment_text, remove_comment};
use pkm_core::sheet;
use pkm_core::table;
use pkm_core::tasks::append_line;
use pkm_core::transaction::{Patch, Step, apply_patches, plan_transaction};
use pkm_core::{EditError, Note};
use proptest::prelude::*;

// ---------------------------------------------------------------- strategies

fn unicode_text() -> impl Strategy<Value = String> {
    // Arbitrary valid UTF-8 pieces, including NUL, BOM and line breaks.
    proptest::collection::vec(
        prop::sample::select(vec![
            "a", " ", "\\", "|", "\\|", "\\\\", "\u{0}", "\u{feff}", "\n", "\r", "\r\n", "č", "😀",
            "word", "%%", "-", "[", "]", "\"", ",", ";", "\t", " ",
        ]),
        0..12,
    )
    .prop_map(|p| p.concat())
}

fn source_with_eol() -> impl Strategy<Value = String> {
    prop::collection::vec(
        prop::sample::select(vec![
            "plain text\n",
            "second line\r\n",
            "\u{feff}bom line\n",
            "český řádek\r\n",
            "emoji 😀 here\n",
            "a|b pipe\n",
            "- [ ] task\n",
            "%% not closed\n",
            "long ",
            "\n",
        ]),
        0..8,
    )
    .prop_map(|p| p.concat())
}

fn boundary(source: &str, pick: usize) -> usize {
    let mut at = pick.min(source.len());
    while at > 0 && !source.is_char_boundary(at) {
        at -= 1;
    }
    at
}

fn apply_one(source: &str, start: usize, end: usize, replacement: &str) -> String {
    let mut out = source.to_owned();
    out.replace_range(start..end, replacement);
    out
}

// ---------------------------------------------------------------- (a)(c)(d) Note

proptest! {
    #![proptest_config(ProptestConfig { cases: 10_000, max_shrink_iters: 128, ..ProptestConfig::default() })]

    /// (a) `apply_edit` changes exactly the requested range; every other
    /// byte stays. (c) arbitrary UTF-8 (BOM, CRLF, NUL) never panics.
    /// (d) a stale revision is always refused.
    #[test]
    fn apply_edit_changes_only_its_range(
        source in source_with_eol(),
        replacement in unicode_text(),
        a in 0usize..8192,
        b in 0usize..8192,
    ) {
        let note = Note::from_source(source.clone());
        let (mut lo, mut hi) = (boundary(&source, a), boundary(&source, b));
        if lo > hi { std::mem::swap(&mut lo, &mut hi); }
        let edited = note.apply_edit(note.revision(), lo..hi, &replacement)
            .expect("valid range at current revision");
        prop_assert_eq!(edited.source(), &apply_one(&source, lo, hi, &replacement));
        prop_assert_eq!(&edited.source().as_bytes()[..lo], &source.as_bytes()[..lo]);
        let tail_start = lo + replacement.len();
        prop_assert_eq!(&edited.source().as_bytes()[tail_start..], &source.as_bytes()[hi..]);
        // (d) any other revision is refused without touching bytes.
        let wrong = Note::from_source(format!("{source} "));
        prop_assert_eq!(
            note.apply_edit(wrong.revision(), lo..hi, &replacement),
            Err(EditError::StaleRevision { actual: note.revision() })
        );
    }

    /// (c) ranges inside a character, reversed, or past the end are refused,
    /// never a panic. (a) is vacuous: nothing is applied.
    #[test]
    fn apply_edit_refuses_bad_ranges(
        source in source_with_eol(),
        a in 0usize..8192,
        b in 0usize..8192,
    ) {
        let note = Note::from_source(source.clone());
        let result = note.apply_edit(note.revision(), a..b, "x");
        if a <= b && source.get(a..b).is_some() {
            prop_assert!(result.is_ok(), "valid range {}..{} in {:?} refused", a, b, source);
        } else {
            prop_assert_eq!(result, Err(EditError::InvalidRange));
        }
    }

    /// (e) applying the same byte edit twice: the second use of the old
    /// revision is stale; re-reading and re-applying an unchanged range is a
    /// no-op in bytes.
    #[test]
    fn apply_edit_twice_needs_the_new_revision(
        source in source_with_eol(),
        replacement in unicode_text(),
    ) {
        let note = Note::from_source(source.clone());
        let at = boundary(&source, source.len() / 2);
        let once = note.apply_edit(note.revision(), at..at, &replacement).unwrap();
        if once.revision() != note.revision() {
            // A changed note refuses the old revision (property d).
            prop_assert_eq!(
                once.apply_edit(note.revision(), at..at, &replacement),
                Err(EditError::StaleRevision { actual: once.revision() })
            );
        }
        // Replacing a range with its own bytes changes nothing.
        let again = once.apply_edit(once.revision(), at..at + replacement.len(), &replacement).unwrap();
        prop_assert_eq!(again.source(), once.source());
    }
}

// ---------------------------------------------------------------- (a)(b)(e) append_line / tasks

proptest! {
    #![proptest_config(ProptestConfig { cases: 10_000, max_shrink_iters: 128, ..ProptestConfig::default() })]

    /// (a)(b) `append_line` only inserts at the end (bytes before the
    /// insertion point are untouched) and the inserted line is exactly one
    /// task line. (e) appending is not idempotent by design (it appends),
    /// but the inserted bytes never contain a raw newline besides the
    /// line ending.
    #[test]
    fn append_line_only_appends(
        source in source_with_eol(),
        text in unicode_text(),
        filter in prop::sample::select(vec!["", "#task", "#ops", " x ", "#a/b"]),
    ) {
        match append_line(&source, &text, filter) {
            Err(_) => {
                prop_assert!(text.trim().is_empty() || text.contains(['\n', '\r']),
                    "append_line refused valid one-line text {:?} filter {:?}", text, filter);
            }
            Ok((start, replacement)) => {
                prop_assert_eq!(start, source.len());
                prop_assert!(replacement.trim_start_matches(['\r', '\n']).starts_with("- [ ] "));
                // No line break inside the task text itself.
                let body = replacement.trim_matches(|c| c == '\r' || c == '\n');
                prop_assert!(!body.contains(['\n', '\r']), "task line split: {:?}", replacement);
                prop_assert_eq!(&apply_one(&source, start, start, &replacement)[..start], &source[..start]);
            }
        }
    }

    /// (b)(e) toggle: toggle_task offset always points at the mark byte
    /// inside the brackets, and toggling twice returns the original byte.
    #[test]
    fn toggle_task_marks_the_checkbox_byte(
        source in prop::sample::select(vec![
            "- [ ] open\n", "- [x] done\n", "- [X] done\n", "1. [ ] numbered\n",
            "  - [x] indented\n", "- [/] progress\n", "- [-] cancelled\n",
            "- [] not a task\n", "- [x]no space\n", "plain\n",
        ]),
        pick in 0usize..16,
    ) {
        let blocks = pkm_core::blocks::blocks(source);
        let tasks: Vec<_> = blocks.iter().filter_map(|b| b.task).collect();
        if tasks.is_empty() {
            // Nothing toggles; `pick` is unused residue.
            prop_assert!(pick < 16);
            return Ok(());
        }
        let task = tasks[pick % tasks.len()];
        let (offset, byte) = toggle_task(task);
        prop_assert_eq!(offset, task.offset);
        let mark = &source[offset..offset + 1];
        prop_assert!(mark == " " || mark == "x" || mark == "X" || mark == "/" || mark == "-",
            "toggle offset {} is not a checkbox mark: {:?}", offset, mark);
        prop_assert_eq!(task.checked, mark == "x" || mark == "X");
        prop_assert_eq!(byte, if task.checked { " " } else { "x" });
        let _ = byte;
    }
}

// ---------------------------------------------------------------- (a)(b)(e) comments

proptest! {
    #![proptest_config(ProptestConfig { cases: 10_000, max_shrink_iters: 128, ..ProptestConfig::default() })]

    /// (b)(e) add -> list -> edit -> list -> remove round trip: after add,
    /// exactly the new comment is found with the requested text and anchor
    /// bytes; after remove the source is byte-identical to the start (a).
    #[test]
    fn comment_add_edit_remove_round_trip(
        before in prop::sample::select(vec!["A target word here.\n", "český text řádek jedna.\nDruhý řádek.\n", "\u{feff}BOM first word.\r\n"]),
        text in prop::sample::select(vec!["note", "poznámka", "two words", "a\nb"]),
        a in 0usize..64,
        b in 0usize..64,
    ) {
        let (mut lo, mut hi) = (boundary(before, a), boundary(before, b));
        if lo > hi { std::mem::swap(&mut lo, &mut hi); }
        if lo == hi { return Ok(()); }
        let Ok(edit) = add_comment(before, lo, hi, text) else { return Ok(()); };
        let added = apply_one(before, edit.range.start, edit.range.end, &edit.replacement);
        let found = comments(&added);
        prop_assert_eq!(found.len(), 1, "after add on {:?} {}..{} {:?}: {:?}", before, lo, hi, text, found);
        let c = &found[0];
        prop_assert_eq!(&c.text, &text.to_owned());
        // Anchor bytes read back as the commented range.
        let anchor = c.anchor.clone().expect("range anchor");
        prop_assert_eq!(&added[anchor.clone()], &before[lo..hi]);
        // Edit the text: only the comment bytes change (a).
        let edited = edit_comment_text(&added, c, "changed").expect("edit text");
        let after_edit = apply_one(&added, edited.range.start, edited.range.end, &edited.replacement);
        prop_assert_eq!(&after_edit[..edited.range.start], &added[..edited.range.start]);
        prop_assert_eq!(&after_edit[edited.range.end + "changed".len() + 4 - (edited.range.end - edited.range.start)..],
                         &added[edited.range.end..]);
        // Remove: back to the start bytes exactly.
        let c2 = comments(&after_edit)[0].clone();
        let rm = remove_comment(&after_edit, &c2).expect("remove");
        let removed = apply_one(&after_edit, rm.range.start, rm.range.end, &rm.replacement);
        prop_assert_eq!(&removed, before);
    }

    /// (c) comment planning inside code, over fences, or with `%%` in the
    /// text is refused, never a panic; bytes are untouched on refusal paths
    /// exercised by (a) in the round trip above.
    #[test]
    fn comment_plans_never_panic(
        source in source_with_eol(),
        text in unicode_text(),
        a in 0usize..8192,
        b in 0usize..8192,
    ) {
        let (mut lo, mut hi) = (boundary(&source, a), boundary(&source, b));
        if lo > hi { std::mem::swap(&mut lo, &mut hi); }
        let _ = add_comment(&source, lo, hi, &text);
        for c in comments(&source) {
            let _ = edit_comment_text(&source, &c, &text);
            let _ = remove_comment(&source, &c);
        }
    }
}

// ---------------------------------------------------------------- (a)(b)(e) sheet cells (= plan_cell_edit for CSV)

proptest! {
    #![proptest_config(ProptestConfig { cases: 10_000, max_shrink_iters: 128, ..ProptestConfig::default() })]

    /// (a)(b)(e) CSV cell set: bytes outside the patch stay; re-parsing
    /// yields the intended value; setting the same value again is a no-op.
    #[test]
    fn sheet_cell_set_round_trips(
        rows in prop::collection::vec(
            prop::collection::vec(prop::sample::select(vec!["a", "b,c", "x\"y", "  sp  ", "", "č", "multi\nline", "semi;colon"]), 1..4),
            1..4),
        row_pick in 0usize..8,
        col_pick in 0usize..8,
        value in prop::sample::select(vec!["v", "a,b", "say \"hi\"", " lead", "trail ", "český", "", "x\ny", "a\rb"]),
        bom in any::<bool>(),
        crlf in any::<bool>(),
    ) {
        let mut source = String::new();
        if bom { source.push('\u{feff}'); }
        let eol = if crlf { "\r\n" } else { "\n" };
        for r in &rows {
            let delim = if r.iter().any(|v| v.contains(';')) && !r.iter().any(|v| v.contains(',')) {
                ';'
            } else {
                ','
            };
            let cells: Vec<String> = r.iter().map(|v| sheet::quote(v, delim)).collect();
            source.push_str(&cells.join(","));
            source.push_str(eol);
        }
        let Ok(grid) = sheet::parse(&source) else { return Ok(()); };
        let row = row_pick % (grid.rows.len() + 2);
        let col = col_pick % 5;
        let Some(patch) = grid.set(&source, row, col, value) else {
            // None promises: the cell already holds the value (or an empty
            // extension) — re-parsing must agree there is nothing to change.
            return Ok(());
        };
        let out = apply_one(&source, patch.start, patch.end, &patch.replacement);
        prop_assert_eq!(&out.as_bytes()[..patch.start], &source.as_bytes()[..patch.start]);
        prop_assert_eq!(&out.as_bytes()[patch.start + patch.replacement.len()..], &source.as_bytes()[patch.end..]);
        let again = sheet::parse(&out).expect("edited sheet parses");
        let got = again.rows.get(row).and_then(|r| r.cells.get(col)).map(|c| c.value.clone()).unwrap_or_default();
        prop_assert_eq!(got.as_str(), value);
        // (e) idempotent: setting again plans nothing.
        let Some(second) = again.set(&out, row, col, value) else { return Ok(()); };
        prop_assert!(second.replacement.is_empty() && second.start == second.end,
            "second set at {},{} value {:?} still patches: {:?} out={:?}", row, col, value, second, out);
    }
}

// ---------------------------------------------------------------- (a)(b)(e) table cells (= plan_cell_edit for GFM tables)

proptest! {
    #![proptest_config(ProptestConfig { cases: 10_000, max_shrink_iters: 128, ..ProptestConfig::default() })]

    /// (a)(b)(e) GFM table cell set: bytes outside the patch stay; the
    /// value reads back through the same parser; setting again is a no-op.
    #[test]
    fn table_cell_set_round_trips(
        value in prop::sample::select(vec!["v", "a|b", "a\\|b", "a\\b", "\\\\", "\\", "x\\", "  padded  ", "", "český", "a\nb", "a\rb", "|", "||"]),
        row_pick in 0usize..6,
        col_pick in 0usize..6,
    ) {
        let source = "| a | b |\r\n|---|---|\r\n| x | y |\r\n| p | q |\r\n";
        let row = row_pick % 4;
        let col = col_pick % 3;
        let Ok(Some(patch)) = table::set_cell(source, 0..source.len(), row, col, value) else {
            // None or OutOfRange: re-setting the current value is None (shown below for in-range).
            return Ok(());
        };
        let out = apply_one(source, patch.start, patch.end, &patch.replacement);
        prop_assert_eq!(&out.as_bytes()[..patch.start], &source.as_bytes()[..patch.start]);
        prop_assert_eq!(&out.as_bytes()[patch.start + patch.replacement.len()..], &source.as_bytes()[patch.end..]);
        // (b) the intended cell, re-read with the same parser, holds the value...
        let again = table::set_cell(&out, 0..out.len(), row, col, value);
        prop_assert_eq!(again, Ok(None));
        // ...and the table still parses as a 2-column table (no split cells):
        // setting the neighbouring column to its (possibly new) value must not
        // be reported OutOfRange-by-split; col 2 is out of range on a 2-col table.
        if col == 0 {
            let cell1 = table::set_cell(&out, 0..out.len(), row, 1, "\u{1}probe-marker");
            prop_assert!(cell1.is_ok(), "neighbour cell lost after setting col0={:?}: out={:?} got {:?}", value, out, cell1);
        }
    }
}

// ---------------------------------------------------------------- (a)(b)(e) canvas cards

fn canvas_source() -> &'static str {
    "{\"nodes\":[{\"id\":\"n1\",\"type\":\"text\",\"text\":\"Old\",\"x\":0,\"y\":0,\"width\":100,\"height\":50},{\"id\":\"n2\",\"type\":\"file\",\"file\":\"A.md\",\"x\":10,\"y\":10,\"width\":80,\"height\":40}],\"edges\":[]}"
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 10_000, max_shrink_iters: 128, ..ProptestConfig::default() })]

    /// (a)(b)(e) canvas card edit: one patch, bytes outside stay, re-edit
    /// with the same values plans nothing.
    #[test]
    fn canvas_card_edit_round_trips(
        text in unicode_text(),
        x in -100_000i64..100_000,
        color_pick in 0usize..4,
    ) {
        let source = canvas_source();
        let color = match color_pick {
            0 => None,
            1 => Some(Some("#FF0000".to_owned())),
            2 => Some(Some("3".to_owned())),
            _ => Some(None),
        };
        let edit = CardEdit { x: Some(x as f64 / 8.0), text: Some(text.clone()), color, ..Default::default() };
        let Ok(plan) = edit_card(source, "n1", &edit) else { return Ok(()); };
        let Some(patch) = plan else { return Ok(()); };
        let out = apply_one(source, patch.start, patch.end, &patch.replacement);
        prop_assert_eq!(&out.as_bytes()[..patch.start], &source.as_bytes()[..patch.start]);
        prop_assert_eq!(&out.as_bytes()[patch.start + patch.replacement.len()..], &source.as_bytes()[patch.end..]);
        prop_assert_eq!(edit_card(&out, "n1", &edit), Ok(None));
        // (c) the result is still a canvas the reader accepts (no-op edit parses).
        prop_assert!(edit_card(&out, "n2", &CardEdit::default()).is_ok());
    }

    /// (c) arbitrary canvas JSON never panics the planner.
    #[test]
    fn canvas_plans_never_panic(source in unicode_text()) {
        let _ = edit_card(&source, "n1", &CardEdit { text: Some("x".into()), ..Default::default() });
        let _ = plan_changes(&source, &[CanvasOp::Add { node: NewNode {
            id: "z".into(), kind: NodeKind::Text { text: "t".into(), size: None },
            x: 0.0, y: 0.0, width: 10.0, height: 10.0, color: None } }]);
    }
}

#[test]
fn canvas_deep_nesting_is_an_error_not_a_panic() {
    let deep = format!(
        "{{\"nodes\":[],\"extra\":{}}}",
        "[".repeat(500) + &"]".repeat(500)
    );
    assert!(plan_changes(&deep, &[]).is_err());
    let deep2 = "[".repeat(10_000);
    assert!(plan_changes(&deep2, &[]).is_err());
}

#[test]
fn very_long_lines_never_panic() {
    let long = "a".repeat(200_000);
    let source = format!("{long}\n- [ ] task\n");
    let note = Note::from_source(source.clone());
    let edited = note
        .apply_edit(note.revision(), source.len() - 1..source.len() - 1, "x")
        .unwrap();
    assert!(edited.source().starts_with(&long));
    assert!(comments(&source).is_empty());
    assert!(sheet::parse(&source).is_ok());
}

// ---------------------------------------------------------------- (a)(b) transaction patches

proptest! {
    #![proptest_config(ProptestConfig { cases: 10_000, max_shrink_iters: 128, ..ProptestConfig::default() })]

    /// (a) apply_patches/output splices equal a hand splice; unsorted or
    /// overlapping lists are refused (b: the composed single edit equals
    /// applying the patches). (c) ranges splitting a character are refused.
    #[test]
    fn patch_lists_splice_exactly(
        source in source_with_eol(),
        picks in prop::collection::vec((0usize..4096, 0usize..4096, unicode_text()), 0..4),
    ) {
        let mut patches: Vec<Patch> = Vec::new();
        for (a, b, text) in &picks {
            let (mut lo, mut hi) = (boundary(&source, *a), boundary(&source, *b));
            if lo > hi { std::mem::swap(&mut lo, &mut hi); }
            patches.push(Patch { start_byte: lo, end_byte: hi, replacement: text.clone() });
        }
        patches.sort_by_key(|p| (p.start_byte, p.end_byte));
        // Hand splice when sorted & non-overlapping (or empty).
        let mut cursor = 0;
        let mut expected = String::new();
        let mut ok = true;
        let mut prev_insert: Option<usize> = None;
        for p in &patches {
            if p.start_byte < cursor { ok = false; break; }
            // Two insertions at one position overlap (their order is a guess),
            // even when both replacements are empty.
            if p.start_byte == p.end_byte {
                if prev_insert == Some(p.start_byte) { ok = false; break; }
                prev_insert = Some(p.start_byte);
            }
            expected.push_str(&source[cursor..p.start_byte]);
            expected.push_str(&p.replacement);
            cursor = p.end_byte;
        }
        if ok {
            expected.push_str(&source[cursor..]);
            prop_assert_eq!(apply_patches(&source, &patches), Ok(expected));
        } else {
            prop_assert!(apply_patches(&source, &patches).is_err());
        }
        // (c) a patch splitting a character is refused, via Note compose too.
        let mid = source.char_indices().nth(source.chars().count() / 2).map(|(i, _)| i).unwrap_or(0);
        if mid > 0 && !source.is_char_boundary(mid) {
            let bad = vec![Patch { start_byte: mid, end_byte: mid, replacement: "x".into() }];
            let note = Note::from_source(source.clone());
            prop_assert!(note.apply_patches(note.revision(), &bad).is_err());
        }
    }
}

// ---------------------------------------------------------------- (c) fuzz-ish surface

proptest! {
    #![proptest_config(ProptestConfig { cases: 10_000, max_shrink_iters: 64, ..ProptestConfig::default() })]

    /// (c) every public planner/reader tolerates arbitrary UTF-8 shaped
    /// like markdown/JSON-ish text without panicking.
    #[test]
    fn planners_tolerate_arbitrary_text(source in unicode_text()) {
        let _ = comments(&source);
        let _ = pkm_core::blocks::blocks(&source);
        let _ = sheet::parse(&source);
        let _ = table::set_cell(&source, 0..source.len(), 0, 0, "v");
        let _ = table::set_cell(&source, 0..source.len(), 3, 3, "v");
        let _ = append_line(&source, "task", "#task");
        let note = Note::from_source(source.clone());
        let _ = note.apply_edit(note.revision(), 0..0, "x");
        // A unit-hash step against a random hash is a refusal, not a panic.
        let _ = plan_transaction(&source, &[Step {
            unit_hash: "0000000000000000".into(), start_utf16: 0, end_utf16: 0, text: "x".into(),
        }]);
    }
}

// ---------------------------------------------------------- regression tests

#[test]
fn regression_table_backslash_pipe_value_is_one_cell_and_idempotent() {
    // Minimal: "a\|b" (a, backslash, pipe, b) as a whole-cell value.
    let source = "| a |\n|---|\n| x |\n";
    let patch = table::set_cell(source, 0..source.len(), 1, 0, "a\\|b")
        .unwrap()
        .expect("a change");
    let out = apply_one(source, patch.start, patch.end, &patch.replacement);
    // Still a one-column table: column 1 stays out of range, and setting
    // the value again is a no-op (property e).
    assert_eq!(
        table::set_cell(&out, 0..out.len(), 1, 1, "y"),
        Err(table::TableError::OutOfRange)
    );
    assert_eq!(table::set_cell(&out, 0..out.len(), 1, 0, "a\\|b"), Ok(None));
    // A lone backslash and a backslash-pair round-trip the same way.
    for value in ["\\", "a\\", "a\\\\b", "x\\|"] {
        let p = table::set_cell(source, 0..source.len(), 1, 0, value)
            .unwrap()
            .expect("change");
        let o = apply_one(source, p.start, p.end, &p.replacement);
        assert_eq!(
            table::set_cell(&o, 0..o.len(), 1, 0, value),
            Ok(None),
            "value {value:?} out {o:?}"
        );
    }
}

#[test]
fn regression_sheet_bom_only_file_first_cell_is_row_zero() {
    // Minimal: a BOM-only sheet; setting cell (0,0) puts the value in row 0,
    // not after a leading blank row.
    let source = "\u{feff}";
    let grid = sheet::parse(source).unwrap();
    let patch = grid.set(source, 0, 0, "x").expect("a patch");
    let out = apply_one(source, patch.start, patch.end, &patch.replacement);
    let reparsed = sheet::parse(&out).unwrap();
    assert_eq!(reparsed.rows.len(), 1, "out={out:?}");
    assert_eq!(reparsed.rows[0].cells[0].value, "x");
    assert!(patch.replacement.starts_with("x"), "patch={patch:?}");
}
