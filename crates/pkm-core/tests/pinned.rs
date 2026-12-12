//! Pinned notes: the pure planner for `.frostflake/pinned.json`.
//!
//! Format: `{"pinned": ["path/a.md", ...]}` in display order. A missing file
//! is an empty list; unknown top-level fields survive every rewrite; a path
//! that no longer exists is reported missing by the caller, never dropped
//! silently by a rewrite. Formatting is byte-stable: 2-space indent, keys in
//! the stored order (pinned first, then the unknown fields as read), one
//! trailing newline.

use pkm_core::pinned::{PinError, PinOp, Pinned, plan};

fn code(error: &PinError) -> &'static str {
    error.code()
}

#[test]
fn missing_file_is_an_empty_list() {
    let pinned = Pinned::parse(None).unwrap();
    assert_eq!(pinned.paths(), &[] as &[String]);
    assert_eq!(pinned.to_json(), "{\"pinned\": []}\n");
}

#[test]
fn order_is_kept_and_pin_appends_at_a_position() {
    let mut pinned = Pinned::parse(Some("{\"pinned\": [\"a.md\", \"b.md\"]}\n")).unwrap();
    assert_eq!(pinned.paths(), ["a.md", "b.md"]);
    pinned.pin("c.md", None).unwrap();
    assert_eq!(pinned.paths(), ["a.md", "b.md", "c.md"]);
    pinned.pin("d.md", Some(1)).unwrap();
    assert_eq!(pinned.paths(), ["a.md", "d.md", "b.md", "c.md"]);
    // One past the end appends.
    pinned.pin("e.md", Some(4)).unwrap();
    assert_eq!(pinned.paths(), ["a.md", "d.md", "b.md", "c.md", "e.md"]);
}

#[test]
fn duplicates_are_refused() {
    let mut pinned = Pinned::parse(Some("{\"pinned\": [\"a.md\"]}\n")).unwrap();
    let error = pinned.pin("a.md", None).unwrap_err();
    assert_eq!(code(&error), "already_pinned");
    assert_eq!(pinned.paths(), ["a.md"], "a refused pin changes nothing");
    // A duplicate inside the stored file is malformed, never silently kept.
    let error = Pinned::parse(Some("{\"pinned\": [\"a.md\", \"a.md\"]}\n")).unwrap_err();
    assert_eq!(code(&error), "invalid_pinned");
}

#[test]
fn unpin_and_move_keep_the_rest_in_order() {
    let mut pinned = Pinned::parse(Some("{\"pinned\": [\"a.md\", \"b.md\", \"c.md\"]}\n")).unwrap();
    pinned.unpin("b.md").unwrap();
    assert_eq!(pinned.paths(), ["a.md", "c.md"]);
    assert_eq!(pinned.unpin("b.md"), Err(PinError::NotPinned));
    assert_eq!(code(&pinned.unpin("zzz.md").unwrap_err()), "not_pinned");
    pinned.move_to("c.md", 0).unwrap();
    assert_eq!(pinned.paths(), ["c.md", "a.md"]);
    pinned.move_to("c.md", 1).unwrap();
    assert_eq!(pinned.paths(), ["a.md", "c.md"]);
    // Moving to the current index changes nothing.
    pinned.move_to("c.md", 1).unwrap();
    assert_eq!(pinned.paths(), ["a.md", "c.md"]);
    assert_eq!(
        code(&pinned.move_to("c.md", 2).unwrap_err()),
        "invalid_position"
    );
    assert_eq!(
        code(&pinned.move_to("zzz.md", 0).unwrap_err()),
        "not_pinned"
    );
}

#[test]
fn pin_position_is_bounded() {
    let mut pinned = Pinned::parse(Some("{\"pinned\": [\"a.md\"]}\n")).unwrap();
    assert_eq!(
        code(&pinned.pin("b.md", Some(2)).unwrap_err()),
        "invalid_position"
    );
    assert_eq!(pinned.paths(), ["a.md"]);
}

#[test]
fn unknown_fields_survive_every_rewrite_in_order() {
    let source = "{\"version\": 3, \"pinned\": [\"a.md\"], \"owner\": \"ada\", \"nested\": {\"x\": [1, true, null]}}\n";
    let mut pinned = Pinned::parse(Some(source)).unwrap();
    pinned.pin("b.md", None).unwrap();
    assert_eq!(
        pinned.to_json(),
        "{\n  \"pinned\": [\n    \"a.md\",\n    \"b.md\"\n  ],\n  \"version\": 3,\n  \"owner\": \"ada\",\n  \"nested\": {\n    \"x\": [\n      1,\n      true,\n      null\n    ]\n  }\n}\n"
    );
    pinned.unpin("a.md").unwrap();
    assert!(pinned.to_json().contains("\"owner\": \"ada\""));
    assert_eq!(pinned.paths(), ["b.md"]);
}

#[test]
fn missing_pinned_field_is_an_empty_list_and_writes_one() {
    let pinned = Pinned::parse(Some("{\"owner\": \"ada\"}\n")).unwrap();
    assert_eq!(pinned.paths(), &[] as &[String]);
    assert_eq!(
        pinned.to_json(),
        "{\n  \"pinned\": [],\n  \"owner\": \"ada\"\n}\n"
    );
    // A bare `{}` is the same.
    let pinned = Pinned::parse(Some("{}\n")).unwrap();
    assert_eq!(pinned.to_json(), "{\"pinned\": []}\n");
}

#[test]
fn malformed_files_are_refused() {
    for source in [
        "",
        "{\"pinned\": \"a.md\"}\n",
        "{\"pinned\": [1]}\n",
        "{\"pinned\": [\"a.md\", 2]}\n",
        "{\"pinned\": [\"\"]}\n",
        "[]\n",
        "\"just text\"\n",
        "{nope\n",
        "{\"pinned\": [\"a.md\"]} trailing\n",
    ] {
        let error = Pinned::parse(Some(source)).unwrap_err();
        assert_eq!(code(&error), "invalid_pinned", "{source:?}");
    }
}

#[test]
fn only_vault_note_paths_may_be_pinned() {
    let mut pinned = Pinned::parse(None).unwrap();
    for bad in [
        "",
        "/abs.md",
        "../up.md",
        "a/../b.md",
        "a//b.md",
        ".frostflake/pinned.json",
        ".hidden/note.md",
        "a\\b.md",
        "a:b.md",
        "CON.md",
        "note.txt",
        "sheet.csv",
        "canvas.canvas",
        "x.md ",
        " x.md",
    ] {
        let error = pinned.pin(bad, None).unwrap_err();
        assert_eq!(code(&error), "invalid_pinned_path", "{bad:?}");
    }
    assert_eq!(pinned.paths(), &[] as &[String]);
    pinned.pin("Folder/Café note.md", None).unwrap();
    assert_eq!(pinned.paths(), ["Folder/Café note.md"]);
}

#[test]
fn rename_and_delete_rewrite_only_the_named_entry() {
    let mut pinned = Pinned::parse(Some(
        "{\"pinned\": [\"a.md\", \"b.md\", \"c.md\"], \"owner\": \"ada\"}\n",
    ))
    .unwrap();
    assert!(pinned.rename("b.md", "folder/b2.md"));
    assert_eq!(pinned.paths(), ["a.md", "folder/b2.md", "c.md"]);
    // Renaming an unpinned path changes nothing.
    assert!(!pinned.rename("zzz.md", "q.md"));
    assert_eq!(pinned.paths(), ["a.md", "folder/b2.md", "c.md"]);
    // A rename onto an already pinned path is refused by the caller (the
    // move plan); the planner itself never invents a duplicate.
    assert!(pinned.remove("c.md"));
    assert!(!pinned.remove("c.md"));
    assert_eq!(pinned.paths(), ["a.md", "folder/b2.md"]);
    // The unknown field survives both rewrites.
    assert!(pinned.to_json().contains("\"owner\": \"ada\""));
}

#[test]
fn formatting_is_byte_stable() {
    let pinned = Pinned::parse(Some("{\"pinned\":[\"a.md\",\"b.md\"]}")).unwrap();
    assert_eq!(
        pinned.to_json(),
        "{\n  \"pinned\": [\n    \"a.md\",\n    \"b.md\"\n  ]\n}\n"
    );
    // A second parse of the written text is identical.
    let again = Pinned::parse(Some(&pinned.to_json())).unwrap();
    assert_eq!(again.to_json(), pinned.to_json());
    // Unicode stays unescaped, as serde_json writes it.
    let mut pinned = Pinned::parse(None).unwrap();
    pinned.pin("Café 👩.md", None).unwrap();
    assert!(pinned.to_json().contains("Café 👩.md"));
    assert!(!pinned.to_json().contains("\\u"));
}

#[test]
fn plan_is_a_pure_planner_without_io() {
    // `plan` takes the stored text and returns the new text; an unchanged
    // list plans no write (None), so callers never churn the file.
    let source = "{\"pinned\": [\"a.md\"]}\n";
    assert_eq!(
        plan(Some(source), PinOp::Pin("b.md", None)).unwrap(),
        Some("{\n  \"pinned\": [\n    \"a.md\",\n    \"b.md\"\n  ]\n}\n".to_owned())
    );
    assert_eq!(
        plan(Some(source), PinOp::Pin("a.md", None)),
        Err(PinError::AlreadyPinned)
    );
    assert_eq!(plan(Some(source), PinOp::Move("a.md", 0)).unwrap(), None);
    assert_eq!(plan(None, PinOp::Unpin("a.md")), Err(PinError::NotPinned));
}
