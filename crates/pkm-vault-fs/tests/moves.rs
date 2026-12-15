//! Moves with link updates on a synthetic vault.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

use pkm_core::Note;
use pkm_vault_fs::{BatchRequest, FileAuditLog, FolderScope, Vault, read_audit_log};
use serde_json::{Value, json};

const SPILLS: &str = "\u{feff}# Spills\r\n\r\nSee [kit](../Procedures/Kit.md).\r\n";
const DAILY: &str = "- [ ] Read [[Spills#Steps|the steps]] and ![[Spills]]\n";
const KIT: &str = "Use [spills](../Research/Spills.md) here.\n";
const OTHER: &str = "# Other\n\nNo links.\n";

struct Fixture {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    for folder in ["Research", "Procedures", "Daily", "Archive"] {
        fs::create_dir(root.path().join(folder)).unwrap();
    }
    fs::write(root.path().join("Research/Spills.md"), SPILLS).unwrap();
    fs::write(root.path().join("Daily/2026-12-06.md"), DAILY).unwrap();
    fs::write(root.path().join("Procedures/Kit.md"), KIT).unwrap();
    fs::write(root.path().join("Research/Other.md"), OTHER).unwrap();
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    Fixture { root, state }
}

fn open(fixture: &Fixture) -> Vault {
    let mut vault =
        Vault::open_with_batch_state(fixture.root.path(), fixture.state.path().join("batch"))
            .unwrap();
    let log = FileAuditLog::open(
        fixture.state.path().join("audit.jsonl"),
        fixture.root.path(),
    )
    .unwrap();
    vault.set_audit(Arc::new(log), "test", "vault");
    vault
}

fn snapshot(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut files = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                stack.push(path);
            } else {
                let bytes = fs::read(&path).unwrap();
                files.insert(path.strip_prefix(root).unwrap().to_path_buf(), bytes);
            }
        }
    }
    files
}

fn revision(text: &str) -> String {
    Note::from_source(text.to_owned()).revision().to_string()
}

fn request(batch_id: &str, to: &str, updates: Value) -> BatchRequest {
    serde_json::from_value(json!({
        "batch_id": batch_id,
        "reason": "tidy research",
        "items": [{"item_id": "move", "path": "Research/Spills.md", "operation": {
            "kind": "move", "expected_revision": revision(SPILLS),
            "new_path": to, "link_updates": updates,
        }}]
    }))
    .unwrap()
}

#[test]
fn a_previewed_move_updates_every_link_and_nothing_else() {
    let fixture = fixture();
    let vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    let to = "Archive/Spill kit.md";

    let preview =
        serde_json::to_value(vault.preview_batch(&request("m", to, json!([]))).unwrap()).unwrap();
    let item = &preview["items"][0];
    assert_eq!(item["status"], "would_apply", "{preview}");
    assert_eq!(item["new_path"], to);
    let updates = item["link_updates"].clone();
    let summary: Vec<(String, String)> = updates
        .as_array()
        .unwrap()
        .iter()
        .map(|u| {
            (
                u["path"].as_str().unwrap().to_owned(),
                u["replacement"].as_str().unwrap().to_owned(),
            )
        })
        .collect();
    assert_eq!(
        summary,
        [
            ("Daily/2026-12-06.md".into(), "Spill kit".into()),
            ("Daily/2026-12-06.md".into(), "Spill kit".into()),
            (
                "Procedures/Kit.md".into(),
                "../Archive/Spill%20kit.md".into()
            ),
        ]
    );
    // The preview wrote nothing; a move without the listed updates is refused.
    assert_eq!(snapshot(fixture.root.path()), before);
    let refused =
        serde_json::to_value(vault.apply_batch(request("m0", to, json!([]))).unwrap()).unwrap();
    assert_eq!(refused["items"][0]["reason"], "links_changed", "{refused}");
    assert_eq!(snapshot(fixture.root.path()), before);

    let applied = serde_json::to_value(
        vault
            .apply_batch(request("m1", to, updates.clone()))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(applied["items"][0]["status"], "applied", "{applied}");
    assert!(
        applied["items"][0].get("link_conflicts").is_none(),
        "{applied}"
    );

    let mut expected = before.clone();
    expected.remove(Path::new("Research/Spills.md"));
    // The moved note keeps its bytes; its own relative link is unchanged
    // because Archive and Research are siblings.
    expected.insert(to.into(), SPILLS.as_bytes().to_vec());
    expected.insert(
        "Daily/2026-12-06.md".into(),
        DAILY.replace("Spills", "Spill kit").into_bytes(),
    );
    expected.insert(
        "Procedures/Kit.md".into(),
        KIT.replace("../Research/Spills.md", "../Archive/Spill%20kit.md")
            .into_bytes(),
    );
    assert_eq!(snapshot(fixture.root.path()), expected);
    assert_eq!(
        applied["items"][0]["revision"],
        revision(SPILLS),
        "{applied}"
    );

    // Replaying the batch returns the recorded outcome without writing.
    let again =
        serde_json::to_value(vault.apply_batch(request("m1", to, updates)).unwrap()).unwrap();
    assert_eq!(again, applied);
    assert_eq!(snapshot(fixture.root.path()), expected);

    let records = read_audit_log(&fixture.state.path().join("audit.jsonl")).unwrap();
    let kinds: Vec<_> = records
        .iter()
        .map(|record| (record.phase, record.kind.as_str(), record.path.as_str()))
        .map(|(phase, kind, path)| format!("{phase:?} {kind} {path}"))
        .collect();
    assert_eq!(
        kinds,
        [
            "Intent move Research/Spills.md",
            "Result move Research/Spills.md",
            "Intent link_update Daily/2026-12-06.md",
            "Result link_update Daily/2026-12-06.md",
            "Intent link_update Procedures/Kit.md",
            "Result link_update Procedures/Kit.md",
        ]
    );
    assert_eq!(records[1].new_path.as_deref(), Some(to));
    assert!(
        records
            .iter()
            .all(|r| r.reason.as_deref() == Some("tidy research"))
    );
}

#[test]
fn a_moved_note_keeps_its_relative_links_working() {
    let fixture = fixture();
    let vault = open(&fixture);
    fs::create_dir(fixture.root.path().join("Research/Old")).unwrap();
    let to = "Research/Old/Spills.md";
    let preview =
        serde_json::to_value(vault.preview_batch(&request("p", to, json!([]))).unwrap()).unwrap();
    let updates = preview["items"][0]["link_updates"].clone();
    let applied =
        serde_json::to_value(vault.apply_batch(request("q", to, updates)).unwrap()).unwrap();
    assert_eq!(applied["items"][0]["status"], "applied", "{applied}");
    let moved = SPILLS.replace("../Procedures/Kit.md", "../../Procedures/Kit.md");
    assert_eq!(
        fs::read_to_string(fixture.root.path().join(to)).unwrap(),
        moved
    );
    assert_eq!(applied["items"][0]["revision"], revision(&moved));
    // Bare wikilinks still resolve by name, so the daily note is untouched.
    assert_eq!(
        fs::read_to_string(fixture.root.path().join("Daily/2026-12-06.md")).unwrap(),
        DAILY
    );
}

#[test]
fn an_external_edit_after_preview_refuses_the_move() {
    let fixture = fixture();
    let vault = open(&fixture);
    let to = "Archive/Spills.md";
    let preview =
        serde_json::to_value(vault.preview_batch(&request("p", to, json!([]))).unwrap()).unwrap();
    let updates = preview["items"][0]["link_updates"].clone();
    let changed = format!("{KIT}Edited outside.\n");
    fs::write(fixture.root.path().join("Procedures/Kit.md"), &changed).unwrap();
    let before = snapshot(fixture.root.path());
    let result =
        serde_json::to_value(vault.apply_batch(request("a", to, updates)).unwrap()).unwrap();
    assert_eq!(result["items"][0]["reason"], "links_changed", "{result}");
    assert_eq!(snapshot(fixture.root.path()), before);
    assert!(
        read_audit_log(&fixture.state.path().join("audit.jsonl"))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn targets_scopes_and_batch_shape_are_checked() {
    let fixture = fixture();
    let mut vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    let reason = |request: BatchRequest, vault: &Vault| {
        let value = serde_json::to_value(vault.preview_batch(&request).unwrap()).unwrap();
        value["items"][0]["reason"]
            .as_str()
            .unwrap_or("")
            .to_owned()
    };
    assert_eq!(
        reason(request("t", "Research/Other.md", json!([])), &vault),
        "exists"
    );
    assert_eq!(
        reason(request("t", "Missing/Spills.md", json!([])), &vault),
        "folder_not_found"
    );
    assert_eq!(
        reason(request("t", "Archive/other.md", json!([])), &vault),
        "equivalent_exists"
    );
    // A case-only rename does not collide with the note itself.
    assert_eq!(
        reason(request("t", "Research/spills.md", json!([])), &vault),
        ""
    );
    // A move keeps the kind: a note does not become a sheet.
    assert_eq!(
        reason(request("t", "Research/Spills.csv", json!([])), &vault),
        "invalid_note_path"
    );
    let mut two = request("t", "Archive/Spills.md", json!([]));
    two.items.push(
        serde_json::from_value(json!({"item_id": "x", "path": "Research/Other.md",
            "operation": {"kind": "append_task", "expected_revision": revision(OTHER),
                          "line": "- [ ] Task"}}))
        .unwrap(),
    );
    let value = serde_json::to_value(vault.preview_batch(&two).unwrap()).unwrap();
    assert_eq!(value["items"][0]["reason"], "move_not_alone", "{value}");
    assert_eq!(value["items"][1]["reason"], "move_not_alone", "{value}");

    vault
        .set_scopes(
            None,
            Some(FolderScope::new(&["Research", "Archive"]).unwrap()),
        )
        .unwrap();
    assert_eq!(
        reason(request("t", "Procedures/Spills.md", json!([])), &vault),
        "out_of_scope"
    );
    // Notes outside the write scope link to the note, so it cannot move.
    let value = serde_json::to_value(
        vault
            .preview_batch(&request("t", "Archive/Spill kit.md", json!([])))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(value["items"][0]["reason"], "link_problems", "{value}");
    let problems: Vec<_> = value["items"][0]["link_problems"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| (p["path"].as_str().unwrap(), p["reason"].as_str().unwrap()))
        .collect();
    assert_eq!(
        problems,
        [
            ("Daily/2026-12-06.md", "outside_write_scope"),
            ("Daily/2026-12-06.md", "outside_write_scope"),
            ("Procedures/Kit.md", "outside_write_scope"),
        ]
    );
    assert_eq!(snapshot(fixture.root.path()), before);
}

#[test]
fn a_bare_name_that_becomes_ambiguous_gets_a_path() {
    let root = tempfile::tempdir().unwrap();
    for folder in ["Research", "Procedures", "Archive/2026"] {
        fs::create_dir_all(root.path().join(folder)).unwrap();
    }
    fs::write(
        root.path().join("Research/Spills.md"),
        "# Research spills\n",
    )
    .unwrap();
    fs::write(
        root.path().join("Procedures/Spills.md"),
        "# Procedure spills\n",
    )
    .unwrap();
    // A bare name prefers the linking note's folder: this means Procedures.
    let kit = "Use [[Spills]] and [[Research/Spills|the study]].\n";
    fs::write(root.path().join("Procedures/Kit.md"), kit).unwrap();
    let state = tempfile::tempdir().unwrap();
    let vault = Vault::open_with_batch_state(root.path(), state.path()).unwrap();
    let move_request = |batch_id: &str, updates: Value| -> BatchRequest {
        serde_json::from_value(json!({
            "batch_id": batch_id,
            "items": [{"item_id": "move", "path": "Procedures/Spills.md", "operation": {
                "kind": "move", "expected_revision": revision("# Procedure spills\n"),
                "new_path": "Archive/2026/Spills.md", "link_updates": updates,
            }}]
        }))
        .unwrap()
    };
    let preview =
        serde_json::to_value(vault.preview_batch(&move_request("p", json!([]))).unwrap()).unwrap();
    assert_eq!(preview["items"][0]["status"], "would_apply", "{preview}");
    let updates = preview["items"][0]["link_updates"].clone();
    let applied =
        serde_json::to_value(vault.apply_batch(move_request("a", updates)).unwrap()).unwrap();
    assert_eq!(applied["items"][0]["status"], "applied", "{applied}");
    // After the move the bare name would mean Research/Spills.md (the
    // shorter path), so the link names the moved note by the shortest
    // unambiguous path (A2, December 12: `2026/Spills`, not the full
    // path); the other link is untouched.
    assert_eq!(
        fs::read_to_string(root.path().join("Procedures/Kit.md")).unwrap(),
        "Use [[2026/Spills]] and [[Research/Spills|the study]].\n"
    );
    assert_eq!(
        fs::read_to_string(root.path().join("Archive/2026/Spills.md")).unwrap(),
        "# Procedure spills\n"
    );
}

#[test]
fn a_move_never_rewrites_a_link_inside_code() {
    let fixture = fixture();
    let source = "# Code\n\n```\n[[Spills]]\n```\n\nSee [[Spills]].\n";
    fs::write(fixture.root.path().join("Research/Code.md"), source).unwrap();
    let vault = open(&fixture);
    let to = "Archive/Spill kit.md";

    let preview =
        serde_json::to_value(vault.preview_batch(&request("c", to, json!([]))).unwrap()).unwrap();
    let updates = preview["items"][0]["link_updates"].clone();
    let code_updates = updates
        .as_array()
        .unwrap()
        .iter()
        .filter(|update| update["path"] == "Research/Code.md")
        .count();
    assert_eq!(code_updates, 1, "{preview}");

    let applied = serde_json::to_value(
        vault
            .apply_batch(request("c1", to, updates.clone()))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(applied["items"][0]["status"], "applied", "{applied}");

    let text = fs::read_to_string(fixture.root.path().join("Research/Code.md")).unwrap();
    assert!(
        text.contains("```\n[[Spills]]\n```"),
        "the code block changed: {text:?}"
    );
    assert!(text.contains("See [[Spill kit]]"), "{text:?}");
}
