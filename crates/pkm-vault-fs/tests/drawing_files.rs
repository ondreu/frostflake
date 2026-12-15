//! Plain `.excalidraw` drawings (JSON) on a synthetic vault: read, listed,
//! edited, created, and moved like notes and canvases. `.excalidraw.md`
//! drawings are notes and are covered by the note tests.

use std::fs;

use pkm_core::file_kind::FileKind;
use pkm_vault_fs::{BatchItem, BatchOperation, BatchRequest, ListEntry, ListKind, Vault};

/// The synthetic fixture, byte for byte (LF line ends, two-space indent).
const PLAIN: &str = include_str!("../../pkm-excalidraw/tests/fixtures/Plain.excalidraw");

fn request(batch_id: &str, items: Vec<BatchItem>) -> BatchRequest {
    BatchRequest {
        batch_id: batch_id.into(),
        items,
        reason: None,
        now: None,
        time_zone: None,
    }
}

fn item(item_id: &str, path: &str, operation: BatchOperation) -> BatchItem {
    BatchItem {
        item_id: item_id.into(),
        path: path.into(),
        operation,
    }
}

/// The batch result of the one item, as JSON (`status`, `reason`, ...).
fn outcome(vault: &Vault, batch: BatchRequest) -> serde_json::Value {
    let result = vault.apply_batch(batch).unwrap();
    serde_json::to_value(&result).unwrap()["items"][0].clone()
}

fn drawing_vault() -> (tempfile::TempDir, tempfile::TempDir, Vault) {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("Excalidraw")).unwrap();
    fs::write(root.path().join("Excalidraw/Plain.excalidraw"), PLAIN).unwrap();
    fs::write(root.path().join("Notes.md"), "# Notes\n").unwrap();
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    let vault = Vault::open_with_batch_state(root.path(), state.path().join("batch")).unwrap();
    (root, state, vault)
}

#[test]
fn a_plain_drawing_is_read_and_listed_with_its_json_kind() {
    let (_root, _state, vault) = drawing_vault();

    let read = vault.read_note("Excalidraw/Plain.excalidraw").unwrap();
    assert_eq!(read.source(), PLAIN);

    assert!(
        vault
            .list_paths()
            .unwrap()
            .contains(&"Excalidraw/Plain.excalidraw".to_owned()),
        "the quick switcher lists drawings"
    );

    let page = vault
        .list_notes("Excalidraw", ListKind::All, None, 50)
        .unwrap();
    assert!(
        matches!(
            &page.entries[0],
            ListEntry::File { path, file_kind: FileKind::Text { language }, .. }
                if path == "Excalidraw/Plain.excalidraw" && language == "json"
        ),
        "{:?}",
        page.entries[0]
    );
    // Not a note: the notes filter and the search do not take it.
    let notes = vault
        .list_notes("Excalidraw", ListKind::Notes, None, 50)
        .unwrap();
    assert!(notes.entries.is_empty());
}

#[test]
fn a_batch_edit_changes_only_its_range_and_refuses_a_stale_revision() {
    let (root, _state, vault) = drawing_vault();
    let path = "Excalidraw/Plain.excalidraw";
    let revision = vault.read_note(path).unwrap().revision().to_string();

    let start = PLAIN.find("\"width\": 200").expect("a 200-wide element");
    let end = start + "\"width\": 200".len();
    let edit = |expected: &str| BatchOperation::Edit {
        expected_revision: expected.to_owned(),
        start_byte: start,
        end_byte: end,
        replacement: "\"width\": 260".into(),
    };
    let applied = outcome(
        &vault,
        request("drawing-edit", vec![item("e", path, edit(&revision))]),
    );
    assert_eq!(applied["status"], "applied", "{applied}");

    let saved = fs::read_to_string(root.path().join(path)).unwrap();
    assert_eq!(
        saved.len(),
        PLAIN.len(),
        "the replacement has the same length"
    );
    assert_eq!(
        &saved[..start],
        &PLAIN[..start],
        "bytes before the range are kept"
    );
    assert_eq!(
        &saved[start + "\"width\": 260".len()..],
        &PLAIN[end..],
        "bytes after the range are kept"
    );

    // An outside change makes the old revision stale: nothing is written.
    fs::write(root.path().join(path), format!("{saved}\n")).unwrap();
    let stale = outcome(
        &vault,
        request("drawing-stale", vec![item("s", path, edit(&revision))]),
    );
    assert_eq!(stale["reason"], "conflict", "{stale}");
    assert_eq!(
        fs::read_to_string(root.path().join(path)).unwrap(),
        format!("{saved}\n")
    );
}

#[test]
fn a_drawing_is_created_through_the_batch_and_never_overwritten() {
    let (root, _state, vault) = drawing_vault();

    // The desktop's new drawing: a Markdown drawing in a folder that does not
    // exist yet (`create_folders`).
    let markdown = "---\n\nexcalidraw-plugin: parsed\n\n---\n# Excalidraw Data\n";
    let created = BatchRequest {
        batch_id: "create-md".into(),
        items: vec![item(
            "c",
            "Sketches/Drawing.excalidraw.md",
            BatchOperation::Create {
                source: markdown.into(),
                create_folders: true,
            },
        )],
        reason: None,
        now: None,
        time_zone: None,
    };
    let first = serde_json::to_value(vault.apply_batch(created).unwrap()).unwrap();
    assert_eq!(first["items"][0]["status"], "applied", "{first}");
    assert_eq!(
        fs::read_to_string(root.path().join("Sketches/Drawing.excalidraw.md")).unwrap(),
        markdown
    );

    // A plain drawing in an existing folder, then the same name again.
    let json_create = |batch_id: &str| {
        request(
            batch_id,
            vec![item(
                "j",
                "Excalidraw/Board.excalidraw",
                BatchOperation::Create {
                    source: PLAIN.into(),
                    create_folders: false,
                },
            )],
        )
    };
    let made = outcome(&vault, json_create("create-json"));
    assert_eq!(made["status"], "applied", "{made}");
    assert_eq!(
        fs::read_to_string(root.path().join("Excalidraw/Board.excalidraw")).unwrap(),
        PLAIN
    );
    let again = outcome(&vault, json_create("create-again"));
    // An exact name is `equivalent_exists` (the desktop reports it as `exists`).
    assert_eq!(again["reason"], "equivalent_exists", "{again}");
    assert_eq!(
        again["related_path"], "Excalidraw/Board.excalidraw",
        "{again}"
    );
}

#[test]
fn a_plain_drawing_moves_byte_for_byte() {
    let (root, _state, vault) = drawing_vault();
    let path = "Excalidraw/Plain.excalidraw";
    fs::create_dir(root.path().join("Archive")).unwrap();
    let revision = vault.read_note(path).unwrap().revision().to_string();
    let moved = outcome(
        &vault,
        request(
            "move-drawing",
            vec![item(
                "m",
                path,
                BatchOperation::Move {
                    expected_revision: revision,
                    new_path: "Archive/Plain.excalidraw".into(),
                    link_updates: Vec::new(),
                },
            )],
        ),
    );
    assert_eq!(moved["status"], "applied", "{moved}");
    assert!(!root.path().join(path).exists());
    assert_eq!(
        fs::read_to_string(root.path().join("Archive/Plain.excalidraw")).unwrap(),
        PLAIN
    );
}
