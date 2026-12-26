//! Tests added for public functions that had no direct test coverage:
//! path/config identity, pin eligibility, offset JSON, patch ordering,
//! comment-edit JSON, conflict-copy matching, folder/detection helpers,
//! canvas JSON conversion, table-edit JSON, and revision parsing.

use std::str::FromStr;

use pkm_core::canvas::{Change, ChangeRequest, NodeSpec, NodeType};
use pkm_core::comments::{CommentEdit, CommentError, comment_edit_json};
use pkm_core::compare::moved_candidate_path;
use pkm_core::conventions::{DetectionFiles, folder_of};
use pkm_core::paths::{is_config_path, is_resolved, path_key};
use pkm_core::pinned::is_pinnable_path;
use pkm_core::table::{TableEdit, table_cell_edit_json, table_edit_json};
use pkm_core::transaction::{Patch, PatchError, check_order};
use pkm_core::{FileKind, Note, Revision, classify_name, offset_json};

// --- paths::is_config_path -------------------------------------------------

#[test]
fn config_paths_are_only_under_the_frostflake_folder() {
    for path in [
        ".frostflake/settings.json",
        ".frostflake/types.json",
        ".frostflake/sub/folder/deep.json",
        ".frostflake/pinned.json",
    ] {
        assert!(is_config_path(path), "{path}");
    }
    for path in [
        "",
        ".frostflake",
        ".frostflake/",
        ".frostflake//a.json",
        ".frostflake/./a.json",
        ".frostflake/../a.json",
        ".frostflake/a/../b.json",
        ".frostflake/a\\b.json",
        "frostflake/a.json",
        "x/.frostflake/a.json",
        ".Frostflake/a.json",
        ".frostflake/a\u{0}b.json",
        ".obsidian/app.json",
        "Note.md",
    ] {
        assert!(!is_config_path(path), "{path}");
    }
}

// --- paths::is_resolved ----------------------------------------------------

#[test]
fn resolved_folder_matching_ignores_case_and_unicode_form() {
    for path in [
        "Conflicts/Resolved/Note.md",
        "conflicts/resolved/Note.md",
        "CONFLICTS/RESOLVED/a/b.md",
        "Conflicts/Resolved/",
    ] {
        assert!(is_resolved(path), "{path}");
    }
    for path in [
        "",
        "Conflicts/Resolved",
        "Conflicts/ResolvedNote.md",
        "Conflicts/Note.md",
        "Resolved/Note.md",
        "xConflicts/Resolved/Note.md",
    ] {
        assert!(!is_resolved(path), "{path}");
    }
    // Decomposed accent in a nested name still lands in the resolved folder.
    assert!(is_resolved("Conflicts/Resolved/Cafe\u{301}.md"));
}

// --- pinned::is_pinnable_path ----------------------------------------------

#[test]
fn only_plain_markdown_notes_may_be_pinned() {
    for path in [
        "Note.md",
        "Folder/Sub Note.md",
        "Café.md",
        "UPPER.MD",
        "a/b.Md",
        "emoji 😀.md",
    ] {
        assert!(is_pinnable_path(path), "{path}");
    }
    for path in [
        "",
        "Note.txt",
        "Note.md.txt",
        ".hidden.md",
        "Folder/.hidden/Note.md",
        ".frostflake/pinned.md",
        ".obsidian/Note.md",
        " leading-space.md",
        "Folder/ leading.md",
        "a\\b.md",
        "a/../b.md",
        "./Note.md",
        "CON.md",
        "Note.md ",
        "Note.",
    ] {
        assert!(!is_pinnable_path(path), "{path}");
    }
    // A trailing space before the extension is portable: only a segment
    // that starts with `.`/` ` or ends in `.`/` ` is refused.
    assert!(is_pinnable_path("Note .md"), "Note .md");
}

// --- lib::offset_json / Note::compose_patches / Note::into_source / Revision

#[test]
fn offset_json_converts_between_utf16_and_bytes() {
    // "é" is 2 bytes / 1 UTF-16 unit; "😀" is 4 bytes / 2 UTF-16 units.
    // utf16 offsets: a=0, é=1, 😀=2..4, b=4, end=5.
    // byte offsets:   a=0, é=1..3, 😀=3..7, b=7, end=8.
    let source = "aé😀b";
    assert_eq!(offset_json(source, r#"{"utf16":0}"#), r#"{"offset":0}"#);
    assert_eq!(offset_json(source, r#"{"utf16":1}"#), r#"{"offset":1}"#);
    assert_eq!(offset_json(source, r#"{"utf16":2}"#), r#"{"offset":3}"#);
    assert_eq!(offset_json(source, r#"{"utf16":4}"#), r#"{"offset":7}"#);
    assert_eq!(offset_json(source, r#"{"utf16":5}"#), r#"{"offset":8}"#);
    assert_eq!(offset_json(source, r#"{"byte":0}"#), r#"{"offset":0}"#);
    assert_eq!(offset_json(source, r#"{"byte":1}"#), r#"{"offset":1}"#);
    assert_eq!(offset_json(source, r#"{"byte":3}"#), r#"{"offset":2}"#);
    assert_eq!(offset_json(source, r#"{"byte":7}"#), r#"{"offset":4}"#);
    assert_eq!(offset_json(source, r#"{"byte":8}"#), r#"{"offset":5}"#);
    // CRLF counts as one visible character (1 UTF-16 unit, 2 bytes).
    // "a\r\nb": utf16 a=0, CRLF=1, b=2, end=3; bytes a=0, b=3, end=4.
    let crlf = "a\r\nb";
    assert_eq!(offset_json(crlf, r#"{"utf16":1}"#), r#"{"offset":1}"#);
    assert_eq!(offset_json(crlf, r#"{"utf16":2}"#), r#"{"offset":3}"#);
    assert_eq!(offset_json(crlf, r#"{"utf16":3}"#), r#"{"offset":4}"#);
    assert_eq!(offset_json(crlf, r#"{"byte":1}"#), r#"{"offset":1}"#);
    assert_eq!(offset_json(crlf, r#"{"byte":3}"#), r#"{"offset":2}"#);
    assert_eq!(offset_json(crlf, r#"{"byte":4}"#), r#"{"offset":3}"#);
    // Inside the CRLF pair is refused.
    assert_eq!(
        offset_json(crlf, r#"{"utf16":1}"#),
        r#"{"offset":1}"#,
        "utf16 1 is the start of the CRLF pair"
    );
    assert_eq!(
        offset_json(crlf, r#"{"byte":2}"#),
        r#"{"error":"invalid_offset"}"#,
        "byte 2 splits the CRLF pair"
    );
}

#[test]
fn offset_json_reports_bad_requests_and_offsets() {
    let source = "ab";
    for request in [
        "",
        "not json",
        "{}",
        r#"{"utf16":"x"}"#,
        r#"{"byte":-1}"#,
        "[]",
    ] {
        assert_eq!(
            offset_json(source, request),
            r#"{"error":"invalid_request"}"#,
            "{request}"
        );
    }
    // Past the end.
    assert_eq!(
        offset_json(source, r#"{"utf16":99}"#),
        r#"{"error":"out_of_bounds"}"#
    );
    assert_eq!(
        offset_json(source, r#"{"byte":99}"#),
        r#"{"error":"out_of_bounds"}"#
    );
    // Inside the emoji's surrogate pair / inside a multi-byte char.
    let source = "😀";
    assert_eq!(
        offset_json(source, r#"{"utf16":1}"#),
        r#"{"error":"invalid_offset"}"#
    );
    assert_eq!(
        offset_json("é", r#"{"byte":1}"#),
        r#"{"error":"invalid_offset"}"#
    );
}

#[test]
fn note_compose_patches_and_into_source_round_trip() {
    let note = Note::from_source("hello world".into());
    let revision = note.revision();
    assert_eq!(
        note.compose_patches(revision, &[]).unwrap(),
        None,
        "empty patch list composes to nothing"
    );
    let patches = vec![
        Patch {
            start_byte: 0,
            end_byte: 5,
            replacement: "goodbye".into(),
        },
        Patch {
            start_byte: 6,
            end_byte: 11,
            replacement: "moon".into(),
        },
    ];
    let (range, text) = note.compose_patches(revision, &patches).unwrap().unwrap();
    assert_eq!(range, 0..11);
    assert_eq!(text, "goodbye moon");
    assert_eq!(
        note.apply_patches(revision, &patches).unwrap().source(),
        "goodbye moon"
    );
    // Stale revision and bad ranges are refused.
    let stale = Revision::of(b"other");
    assert!(matches!(
        note.compose_patches(stale, &patches),
        Err(pkm_core::EditError::StaleRevision { .. })
    ));
    assert_eq!(note.into_source(), "hello world");
}

#[test]
fn revision_parses_only_64_hex_digits() {
    let text = "a".repeat(64);
    let revision = Revision::from_str(&text).unwrap();
    assert_eq!(revision.to_string(), text);
    assert_eq!(Revision::of(b"hello").to_string().len(), 64);
    for bad in [
        "",
        "abc",
        &"a".repeat(63),
        &"a".repeat(65),
        &"g".repeat(64),
        &"a".repeat(63),
        "é",
    ] {
        assert!(Revision::from_str(bad).is_err(), "{bad:?}");
    }
    let upper = "A".repeat(64);
    assert_eq!(
        Revision::from_str(&upper).unwrap().to_string(),
        "a".repeat(64),
        "display lowercases hexadecimal"
    );
}

// --- transaction::check_order ----------------------------------------------

fn patch(start: usize, end: usize) -> Patch {
    Patch {
        start_byte: start,
        end_byte: end,
        replacement: String::new(),
    }
}

#[test]
fn check_order_accepts_sorted_adjacent_patches() {
    assert_eq!(check_order(&[]), Ok(()));
    assert_eq!(check_order(&[patch(0, 0)]), Ok(()));
    assert_eq!(check_order(&[patch(0, 5), patch(5, 9)]), Ok(()));
    assert_eq!(check_order(&[patch(3, 3), patch(3, 8)]), Ok(()));
    assert_eq!(
        check_order(&[patch(0, 2), patch(5, 5), patch(9, 12)]),
        Ok(())
    );
}

#[test]
fn check_order_refuses_overlap_unsorted_and_double_insert() {
    for patches in [
        vec![patch(0, 5), patch(4, 9)],
        vec![patch(5, 9), patch(0, 2)],
        vec![patch(3, 3), patch(3, 3)],
    ] {
        assert_eq!(
            check_order(&patches),
            Err(PatchError::Overlap),
            "{patches:?}"
        );
    }
    // An insertion at the end of the previous patch, then a patch starting
    // at the same byte, is ordered: (0,10) -(10,10) -(10,12) pairwise passes.
    assert_eq!(
        check_order(&[patch(0, 10), patch(10, 10), patch(10, 12)]),
        Ok(())
    );
    // An insertion before a patch that starts at the same byte is ordered.
    assert_eq!(check_order(&[patch(3, 3), patch(3, 8)]), Ok(()));
    // check_order only compares starts/ends: an inverted range (9,7) still
    // sorts after (5,9) by (start,end) and starts at the previous end, so
    // it passes here; compose/apply reject it as InvalidRange instead.
    // (Documented behaviour of check_order alone; do not rely on it.)
}

// --- comments::comment_edit_json --------------------------------------------

#[test]
fn comment_edit_json_renders_patch_and_escaped_replacement() {
    let edit = CommentEdit {
        range: 2..5,
        replacement: "café %%x%% \"q\"".into(),
    };
    let json = comment_edit_json(&Ok(edit));
    let value: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(value["start_byte"], 2);
    assert_eq!(value["end_byte"], 5);
    assert_eq!(value["replacement"], "café %%x%% \"q\"");
}

#[test]
fn comment_edit_json_renders_error_codes_and_messages() {
    for (error, code) in [
        (CommentError::InvalidRange, "comment_invalid_range"),
        (
            CommentError::InvalidTarget("the range sits in code"),
            "comment_invalid_target",
        ),
        (
            CommentError::InvalidText("text holds %%"),
            "comment_invalid_text",
        ),
    ] {
        let json = comment_edit_json(&Err(error));
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["error"], code);
        assert!(!value["message"].as_str().unwrap().is_empty());
    }
    // End-to-end: a real refused edit renders as JSON too.
    let result = pkm_core::comments::add_comment("hello world", 0, 5, "has %% inside");
    let json = comment_edit_json(&result);
    assert!(json.contains("comment_invalid_text"), "{json}");
}

// --- compare::moved_candidate_path ------------------------------------------

#[test]
fn moved_candidate_path_matches_same_extension_only() {
    let copy = "Pump (conflict 3f9edc47).md";
    assert!(moved_candidate_path(copy, "Work/Pump service.md"));
    assert!(
        moved_candidate_path(copy, "PUMP2.MD"),
        "extension case ignored"
    );
    assert!(moved_candidate_path(
        "Data (conflict, X13 2026-12-06 14.03).csv",
        "Data/Parts.csv"
    ));
    assert!(!moved_candidate_path(copy, copy));
    assert!(!moved_candidate_path(copy, "Pump.canvas"));
    assert!(!moved_candidate_path(copy, "no-extension"));
    assert!(!moved_candidate_path(copy, "Old (conflict 1a2b3c4d).md"));
    assert!(!moved_candidate_path(copy, "Conflicts/Resolved/Pump.md"));
    assert!(!moved_candidate_path(copy, "Conflicts/Resolved/Pump.MD"));
}

// --- conventions::folder_of (+ NoteFacts::folder via folder_of) -------------

#[test]
fn folder_of_takes_everything_before_the_last_slash() {
    assert_eq!(folder_of("Note.md"), "");
    assert_eq!(folder_of(""), "");
    assert_eq!(folder_of("a/b.md"), "a");
    assert_eq!(folder_of("a/b/c.md"), "a/b");
    assert_eq!(folder_of("/Note.md"), "");
    assert_eq!(folder_of("a/"), "a");
    assert_eq!(folder_of("a//b.md"), "a/");
    assert_eq!(folder_of("Café/Plan.md"), "Café");
    let facts = pkm_core::conventions::NoteFacts {
        path: "Daily/2026-12-01.md".into(),
        properties: Vec::new(),
        tasks: Default::default(),
    };
    assert_eq!(facts.folder(), "Daily");
}

// --- conventions::detect_from_files -----------------------------------------

#[test]
fn detect_from_files_reports_daily_inference_bases_and_skips() {
    let input = DetectionFiles {
        files: vec![
            (".obsidian/daily-notes.json".into(), "{not json".into()),
            ("Daily/2026-12-01.md".into(), "# Day\n".into()),
            ("Daily/2026-12-02.md".into(), "# Day\n".into()),
            ("Views/All.base".into(), "filters: []\n".into()),
            ("Notes/Plain.md".into(), "# Plain\n- [ ] task\n".into()),
        ],
        note_names: vec!["Other.md".into()],
        skipped: vec![pkm_core::conventions::SkippedFile {
            path: "Unreadable.md".into(),
            reason: "unreadable".into(),
        }],
    };
    let found = pkm_core::conventions::detect_from_files(input);
    // Malformed config is both read and reported skipped; never an error.
    assert!(
        found
            .skipped_files
            .iter()
            .any(|f| f.path == ".obsidian/daily-notes.json" && f.reason == "invalid_json")
    );
    assert!(
        found
            .skipped_files
            .iter()
            .any(|f| f.path == "Unreadable.md" && f.reason == "unreadable")
    );
    assert!(
        found
            .read_files
            .contains(&".obsidian/daily-notes.json".to_string())
    );
    // Two date-named notes infer the daily folder.
    let daily = found
        .daily
        .expect("two dated notes infer a daily convention");
    assert_eq!(daily.folder, "Daily");
    assert_eq!(daily.date_format, "YYYY-MM-DD");
    assert_eq!(found.bases, ["Views/All.base"]);
    assert_eq!(found.tasks.checkboxes, 1);
    assert!(found.read_files.contains(&"Notes/Plain.md".to_string()));
}

#[test]
fn detect_from_files_empty_input_is_empty_conventions() {
    let found = pkm_core::conventions::detect_from_files(DetectionFiles::default());
    assert!(found.daily.is_none());
    assert!(found.bases.is_empty());
    assert!(found.read_files.is_empty());
    assert!(found.skipped_files.is_empty());
    assert_eq!(found.tasks.checkboxes, 0);
}

// --- canvas::ChangeRequest::into_ops / NodeSpec::into_node ------------------

fn node_spec(kind: NodeType) -> NodeSpec {
    NodeSpec {
        id: "n1".into(),
        kind,
        x: 10.0,
        y: 20.0,
        width: 100.0,
        height: 50.0,
        text: Some("hello".into()),
        text_size: None,
        file: None,
        subpath: None,
        url: None,
        label: None,
        color: Some("1".into()),
    }
}

#[test]
fn node_spec_into_node_validates_fields_per_type() {
    let node = node_spec(NodeType::Text).into_node().unwrap();
    assert_eq!(
        node.kind,
        pkm_core::canvas::NodeKind::Text {
            text: "hello".into(),
            size: None,
        }
    );
    assert_eq!(node.color.as_deref(), Some("1"));

    // Text card missing its text.
    let mut spec = node_spec(NodeType::Text);
    spec.text = None;
    assert!(matches!(
        spec.into_node(),
        Err(pkm_core::canvas::CanvasError::InvalidValue("text"))
    ));
    // File field on a text card is not allowed.
    let mut spec = node_spec(NodeType::Text);
    spec.file = Some("A.md".into());
    assert!(matches!(
        spec.into_node(),
        Err(pkm_core::canvas::CanvasError::InvalidValue("file"))
    ));
    // File card needs `file`; subpath alone is not enough.
    let mut spec = node_spec(NodeType::File);
    spec.text = None;
    spec.subpath = Some("#Head".into());
    assert!(matches!(
        spec.into_node(),
        Err(pkm_core::canvas::CanvasError::InvalidValue("file"))
    ));
    // Link card needs `url`.
    let mut spec = node_spec(NodeType::Link);
    spec.text = None;
    assert!(matches!(
        spec.into_node(),
        Err(pkm_core::canvas::CanvasError::InvalidValue("url"))
    ));
    // Group card carries only an optional label.
    let mut spec = node_spec(NodeType::Group);
    spec.text = None;
    let node = spec.into_node().unwrap();
    assert_eq!(node.kind, pkm_core::canvas::NodeKind::Group { label: None });
}

#[test]
fn change_request_into_ops_maps_every_change_kind() {
    // Deserialize the JSON hosts send, then convert to ops.
    let request: ChangeRequest = serde_json::from_str(
        r##"{"ops":[
            {"op":"edit","id":"a","x":1.5,"color":null},
            {"op":"move","ids":["a","b"],"dx":2.0,"dy":-3.0},
            {"op":"remove","id":"a"},
            {"op":"disconnect","id":"e1"},
            {"op":"edit_edge","id":"e2","label":null,"color":"#FF0000"}
        ]}"##,
    )
    .unwrap();
    let ops = request.into_ops().unwrap();
    assert_eq!(ops.len(), 5);
    assert!(matches!(ops[0], pkm_core::canvas::CanvasOp::Edit { .. }));
    assert!(matches!(ops[1], pkm_core::canvas::CanvasOp::Move { .. }));
    assert!(matches!(ops[2], pkm_core::canvas::CanvasOp::Remove { .. }));
    assert!(matches!(
        ops[3],
        pkm_core::canvas::CanvasOp::Disconnect { .. }
    ));
    assert!(matches!(
        ops[4],
        pkm_core::canvas::CanvasOp::EdgeEdit { .. }
    ));
    // A programmatically built edit maps with its color tri-state intact.
    let edit = Change::Edit {
        id: "z".into(),
        x: Some(1.0),
        y: None,
        width: None,
        height: None,
        text: None,
        text_size: None,
        label: None,
        color: Some(None),
    };
    match edit.into_op().unwrap() {
        pkm_core::canvas::CanvasOp::Edit { id, edit } => {
            assert_eq!(id, "z");
            assert_eq!(edit.color, Some(None));
        }
        other => panic!("expected Edit, got {other:?}"),
    }
    // An invalid added node fails the whole request conversion.
    let bad: ChangeRequest = serde_json::from_str(
        r#"{"ops":[{"op":"add","node":{"id":"n","type":"text","x":0,"y":0,"width":10,"height":10}}]}"#,
    )
    .unwrap();
    assert!(bad.into_ops().is_err());
}

// --- table::table_cell_edit_json / table_edit_json ---------------------------

const TABLE: &str = "| A | B |\n|---|---|\n| 1 | 2 |\n";

#[test]
fn table_cell_edit_json_patches_nulls_and_errors() {
    let patched = table_cell_edit_json(TABLE, 0, TABLE.len(), 1, 1, "3");
    let value: serde_json::Value = serde_json::from_str(&patched).unwrap();
    assert!(value["start_byte"].is_number(), "{patched}");
    assert_eq!(value["replacement"], "3");
    // No change -> null.
    assert_eq!(
        table_cell_edit_json(TABLE, 0, TABLE.len(), 1, 1, "2"),
        "null"
    );
    // Out of range and not-a-table are worded errors, never patches.
    let err = table_cell_edit_json(TABLE, 0, TABLE.len(), 9, 0, "x");
    let value: serde_json::Value = serde_json::from_str(&err).unwrap();
    assert_eq!(value["error"], "That cell is outside the table.");
    let err = table_cell_edit_json("plain text", 0, 10, 0, 0, "x");
    let value: serde_json::Value = serde_json::from_str(&err).unwrap();
    assert!(
        value["error"].as_str().unwrap().contains("not a table"),
        "{err}"
    );
    // A reversed range is refused too.
    let err = table_cell_edit_json(TABLE, 10, 2, 0, 0, "x");
    assert!(err.contains("error"), "{err}");
}

#[test]
fn table_edit_json_plans_structural_edits() {
    let edit = TableEdit::SetCell {
        row: 0,
        column: 0,
        value: "Head".into(),
    };
    let patched = table_edit_json(TABLE, 0, TABLE.len(), &edit);
    let value: serde_json::Value = serde_json::from_str(&patched).unwrap();
    assert_eq!(value["replacement"], "Head");
    // Setting the same value changes nothing.
    let same = TableEdit::SetCell {
        row: 1,
        column: 0,
        value: "1".into(),
    };
    assert_eq!(table_edit_json(TABLE, 0, TABLE.len(), &same), "null");
    // Out-of-range row is a worded error.
    let out = TableEdit::DeleteRow { row: 99 };
    let err = table_edit_json(TABLE, 0, TABLE.len(), &out);
    assert!(err.contains("error"), "{err}");
}

// --- merge::PendingConflict::dissolved_by ------------------------------------

// --- paths::path_key ---------------------------------------------------------

#[test]
fn path_key_folds_case_and_unicode_form() {
    assert_eq!(path_key("Note.MD"), "note.md");
    assert_eq!(path_key("CAFÉ.md"), path_key("cafe\u{301}.md"));
    assert_eq!(path_key(""), "");
    assert_eq!(path_key("İ.md"), path_key("i̇.md"));
    assert_ne!(path_key("A/b.md"), path_key("AB.md"));
}

// --- file_kind::classify_name (name-only boundary) ---------------------------

#[test]
fn classify_name_uses_only_the_last_segment_extension() {
    assert_eq!(classify_name("a/b.md"), FileKind::Note);
    assert_eq!(
        classify_name("a.b/c"),
        FileKind::Other {
            mime: "application/octet-stream".into()
        }
    );
    assert_eq!(
        classify_name(".gitignore"),
        FileKind::Other {
            mime: "application/octet-stream".into()
        }
    );
    assert_eq!(classify_name("Sheet.TSV"), FileKind::Sheet);
    assert_eq!(classify_name("x.PDF"), FileKind::Pdf);
    assert_eq!(
        classify_name("x.unknown"),
        FileKind::Other {
            mime: "application/octet-stream".into()
        }
    );
    assert_eq!(
        classify_name("noext"),
        FileKind::Other {
            mime: "application/octet-stream".into()
        }
    );
}

// --- conventions date helpers (no direct integration test before) ------------

#[test]
fn date_format_of_recognizes_only_whole_date_stems() {
    use pkm_core::conventions::date_format_of;
    assert_eq!(date_format_of("2026-12-01.md"), Some("YYYY-MM-DD"));
    assert_eq!(date_format_of("2026_12_01.md"), Some("YYYY_MM_DD"));
    assert_eq!(date_format_of("20261201.md"), Some("YYYYMMDD"));
    assert_eq!(date_format_of("2026-13-01.md"), None);
    assert_eq!(date_format_of("2026-02-30.md"), None);
    assert_eq!(date_format_of("Plan 2026-12-01.md"), None);
    assert_eq!(date_format_of(""), None);
    assert_eq!(date_format_of("2026-12-01"), Some("YYYY-MM-DD"));
}

#[test]
fn daily_and_templates_config_helpers_merge_without_panicking() {
    use pkm_core::conventions::{daily_from_configs, templates_from_configs};
    let daily = daily_from_configs(
        Some(r#"{"folder":"Daily","format":"YYYY-MM-DD"}"#),
        Some(r#"{"daily":{"enabled":false,"folder":"Nope"}}"#),
    )
    .unwrap();
    assert_eq!(daily.folder, "Daily");
    assert_eq!(daily.date_format, "YYYY-MM-DD");
    assert_eq!(
        templates_from_configs(None, Some(r#"{"templates_folder":"Tpl"}"#)).as_deref(),
        Some("Tpl")
    );
    assert_eq!(templates_from_configs(Some("{bad"), None), None);
    assert_eq!(daily_from_configs(Some("{bad"), None), None);
}

#[test]
fn pending_conflict_dissolves_only_when_the_other_side_is_shown() {
    let conflict = pkm_core::merge::PendingConflict {
        path: "Note.md".into(),
        base: Some("base".into()),
        shown: "ours text".into(),
        other: "theirs text".into(),
        ranges: Vec::new(),
        kind: pkm_core::merge::ConflictKindHead::SameWords,
        heads: Vec::new(),
        binary: false,
    };
    assert!(conflict.dissolved_by("theirs text"));
    assert!(!conflict.dissolved_by("ours text"));
    assert!(!conflict.dissolved_by(""));
    assert!(!conflict.dissolved_by("theirs text with an edit"));
}
