//! Bughunt 2026-12-11 (A, integration): Vault move/delete on a synthetic
//! vault — rename then rename back restores the vault byte for byte, and
//! a delete reports exactly the links that break (including canvas file
//! cards, which `plan_broken_links` currently cannot see).

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

use pkm_core::Note;
use pkm_vault_fs::{BatchRequest, FileAuditLog, Vault};
use serde_json::{Value, json};

struct Fixture {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
}

fn fixture(files: &[(&str, &str)]) -> Fixture {
    let root = tempfile::tempdir().unwrap();
    for (path, body) in files {
        let full = root.path().join(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(full, body.as_bytes()).unwrap();
    }
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    Fixture { root, state }
}

fn open(f: &Fixture) -> Vault {
    let mut vault =
        Vault::open_with_batch_state(f.root.path(), f.state.path().join("batch")).unwrap();
    let log = FileAuditLog::open(f.state.path().join("audit.jsonl"), f.root.path()).unwrap();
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

fn revision_of(root: &Path, rel: &str) -> String {
    let text = fs::read_to_string(root.join(rel)).unwrap();
    Note::from_source(text).revision().to_string()
}

fn move_request(batch_id: &str, from: &str, to: &str, updates: Value, root: &Path) -> BatchRequest {
    serde_json::from_value(json!({
        "batch_id": batch_id,
        "reason": "bughunt move",
        "items": [{"item_id": "move", "path": from, "operation": {
            "kind": "move", "expected_revision": revision_of(root, from),
            "new_path": to, "link_updates": updates,
        }}]
    }))
    .unwrap()
}

fn do_move(vault: &Vault, root: &Path, batch_id: &str, from: &str, to: &str) {
    let preview = serde_json::to_value(
        vault
            .preview_batch(&move_request(batch_id, from, to, json!([]), root))
            .unwrap(),
    )
    .unwrap();
    let item = &preview["items"][0];
    assert_eq!(item["status"], "would_apply", "{preview}");
    let updates = item["link_updates"].clone();
    let applied = serde_json::to_value(
        vault
            .apply_batch(move_request(batch_id, from, to, updates, root))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(applied["items"][0]["status"], "applied", "{applied}");
}

const SPILLS: &str =
    "\u{feff}# Spills\r\n\r\nSee [kit](../Procedures/Kit.md) and [[Spills]] (self).\r\n";
const KIT: &str = "Use [spills](../Research/Spills.md) and `[[Spills]]` code.\r\n";
const DAILY: &str = "- Read [[Spills#Steps|the steps]], ![[Spills]], [[Research/Spills]] and [abs](/Research/Spills.md).\n";
const OTHER: &str = "# Other\n\nNo links.\n";

#[test]
fn rename_then_rename_back_restores_the_vault_byte_for_byte() {
    let f = fixture(&[
        ("Archive/placeholder.md", "# Archive\n"),
        ("Research/Spills.md", SPILLS),
        ("Procedures/Kit.md", KIT),
        ("Daily/2026-12-06.md", DAILY),
        ("Research/Other.md", OTHER),
    ]);
    let vault = open(&f);
    let mut before = snapshot(f.root.path());
    // The placeholder only keeps the Archive folder existing for the
    // move; it is not part of the compared vault.
    before.remove(Path::new("Archive/placeholder.md"));

    do_move(
        &vault,
        f.root.path(),
        "m1",
        "Research/Spills.md",
        "Archive/Spill kit.md",
    );
    // Moved note kept BOM/CRLF and its own links still resolve.
    let moved = fs::read_to_string(f.root.path().join("Archive/Spill kit.md")).unwrap();
    assert!(moved.starts_with('\u{feff}'), "{moved:?}");
    assert!(moved.contains("../Procedures/Kit.md"), "{moved:?}");
    // The placeholder keeps the Archive folder; drop it from both
    // snapshots by removing before comparing (it is not part of the move).
    fs::remove_file(f.root.path().join("Archive/placeholder.md")).unwrap();
    assert!(!f.root.path().join("Research/Spills.md").exists());

    do_move(
        &vault,
        f.root.path(),
        "m2",
        "Archive/Spill kit.md",
        "Research/Spills.md",
    );
    assert_eq!(snapshot(f.root.path()), before);
}

#[test]
fn delete_reports_broken_links_and_deletes_only_at_revision() {
    let target = "# Target\r\n";
    let f = fixture(&[
        ("Research/Target.md", target),
        (
            "Daily/A.md",
            "See [[Target]], [md](../Research/Target.md) and `[[Target]]`.\n",
        ),
        ("Daily/B.md", "Nothing here.\n"),
    ]);
    let vault = open(&f);
    let rev = revision_of(f.root.path(), "Research/Target.md");
    let request = |batch: &str| -> BatchRequest {
        serde_json::from_value(json!({
            "batch_id": batch,
            "reason": "bughunt delete",
            "items": [{"item_id": "del", "path": "Research/Target.md", "operation": {
                "kind": "delete", "expected_revision": rev,
            }}]
        }))
        .unwrap()
    };
    let preview = serde_json::to_value(vault.preview_batch(&request("d1")).unwrap()).unwrap();
    let broken = &preview["items"][0]["broken_links"];
    assert_eq!(broken.as_array().unwrap().len(), 2, "{preview}");
    // Preview wrote nothing.
    assert!(f.root.path().join("Research/Target.md").exists());

    let applied = serde_json::to_value(vault.apply_batch(request("d1")).unwrap()).unwrap();
    assert_eq!(applied["items"][0]["status"], "applied", "{applied}");
    assert_eq!(
        applied["items"][0]["broken_links"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert!(!f.root.path().join("Research/Target.md").exists());
    // Linking notes are untouched byte for byte.
    assert_eq!(
        fs::read_to_string(f.root.path().join("Daily/A.md")).unwrap(),
        "See [[Target]], [md](../Research/Target.md) and `[[Target]]`.\n"
    );
}

#[test]
#[ignore = "A3 in docs/bugs/2026-12-11-new-features.md: delete does not yet report canvas cards"]
fn delete_of_canvas_shown_note_reports_the_canvas_card() {
    // A canvas file card pointing at the deleted note breaks too; the
    // delete report must list it (path of the canvas, link = file value).
    let canvas = "{\"nodes\":[{\"id\":\"n1\",\"type\":\"file\",\"file\":\"Research/Target.md\",\"x\":0,\"y\":0,\"width\":200,\"height\":100}]}";
    let f = fixture(&[
        ("Research/Target.md", "# Target\n"),
        ("Maps/Board.canvas", canvas),
    ]);
    let vault = open(&f);
    let rev = revision_of(f.root.path(), "Research/Target.md");
    let request: BatchRequest = serde_json::from_value(json!({
        "batch_id": "d1",
        "reason": "bughunt delete",
        "items": [{"item_id": "del", "path": "Research/Target.md", "operation": {
            "kind": "delete", "expected_revision": rev,
        }}]
    }))
    .unwrap();
    let preview = serde_json::to_value(vault.preview_batch(&request).unwrap()).unwrap();
    let broken = preview["items"][0]["broken_links"]
        .as_array()
        .unwrap()
        .clone();
    assert!(
        broken.iter().any(|b| b["path"] == "Maps/Board.canvas"),
        "canvas card not reported: {preview}"
    );
}
