//! Sheets (CSV files) on a synthetic vault: listed, read, and edited as
//! text with the note rules (revision checks, bytes outside the edit kept),
//! never searched.

use std::fs;

use pkm_core::sheet;
use pkm_vault_fs::{ListEntry, ListKind, Vault, VaultError};

const CSV: &str = "\u{feff}Item;Qty;Note\r\nValve;2;\"Use \"\"new\"\" seals\"\r\nPump;1;\r\n";

#[test]
fn a_sheet_is_listed_read_and_edited_cell_by_cell() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("Data")).unwrap();
    fs::write(root.path().join("Data/Parts.csv"), CSV).unwrap();
    fs::write(root.path().join("Data/Notes.md"), "# Notes\nParts list.\n").unwrap();
    let vault = Vault::open(root.path()).unwrap();

    let page = vault.list_notes("Data", ListKind::All, None, 50).unwrap();
    let kinds: Vec<String> = page
        .entries
        .iter()
        .map(|entry| {
            serde_json::to_value(entry).unwrap()["kind"]
                .as_str()
                .unwrap()
                .to_owned()
        })
        .collect();
    assert_eq!(kinds, ["note", "sheet"]);
    assert!(matches!(&page.entries[1], ListEntry::Sheet { path, .. } if path == "Data/Parts.csv"));
    // The quick switcher's list: notes, sheets, and bases, never hidden files.
    fs::create_dir(root.path().join(".obsidian")).unwrap();
    fs::write(root.path().join(".obsidian/hidden.md"), "x").unwrap();
    fs::write(root.path().join("Data/scan.png"), "x").unwrap();
    fs::write(root.path().join("Tasks.base"), "views: []\n").unwrap();
    assert_eq!(
        vault.list_paths().unwrap(),
        ["Data/Notes.md", "Data/Parts.csv", "Tasks.base"]
    );
    // Not a note: absent from note listings and tag filters.
    let notes = vault.list_notes("Data", ListKind::Notes, None, 50).unwrap();
    assert_eq!(notes.entries.len(), 1);

    let read = vault.read_note("Data/Parts.csv").unwrap();
    assert_eq!(read.source(), CSV);
    let parsed = sheet::parse(read.source()).unwrap();
    assert_eq!(parsed.delimiter, ';');
    assert_eq!(parsed.rows[1].cells[2].value, "Use \"new\" seals");

    // One cell edit is one patch; every other byte stays.
    let patch = parsed.set(read.source(), 2, 2, "Spare; check").unwrap();
    let edited = vault
        .edit_note(
            "Data/Parts.csv",
            read.revision(),
            patch.start..patch.end,
            &patch.replacement,
        )
        .unwrap();
    let expected = CSV.replace("Pump;1;\r\n", "Pump;1;\"Spare; check\"\r\n");
    assert_eq!(
        fs::read_to_string(root.path().join("Data/Parts.csv")).unwrap(),
        expected
    );
    assert_eq!(edited.source(), expected);

    // A change made elsewhere is a conflict, and nothing is written.
    fs::write(
        root.path().join("Data/Parts.csv"),
        CSV.replace("Pump;1", "Pump;3"),
    )
    .unwrap();
    let stale = vault.edit_note("Data/Parts.csv", edited.revision(), 0..0, "x");
    assert!(matches!(stale, Err(VaultError::Edit(_))), "{stale:?}");
    assert_eq!(
        fs::read_to_string(root.path().join("Data/Parts.csv")).unwrap(),
        CSV.replace("Pump;1", "Pump;3")
    );

    // Sheets are not searched.
    let hits = vault.search("Valve", None, 10).unwrap().hits;
    assert!(hits.iter().all(|hit| hit.citation.path != "Data/Parts.csv"));
    // Other files are still not editable.
    fs::write(root.path().join("Data/raw.txt"), "text").unwrap();
    assert!(matches!(
        vault.read_note("Data/raw.txt"),
        Err(VaultError::InvalidNotePath)
    ));
}

fn sheet_vault() -> (tempfile::TempDir, tempfile::TempDir, Vault) {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("Data")).unwrap();
    fs::write(root.path().join("Data/Parts.csv"), CSV).unwrap();
    fs::write(
        root.path().join("Data/Notes.md"),
        "See [parts](Parts.csv).\n",
    )
    .unwrap();
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    let vault = Vault::open_with_batch_state(root.path(), state.path().join("batch")).unwrap();
    (root, state, vault)
}

#[test]
fn note_operations_on_a_sheet_are_rejected_and_change_nothing() {
    let (root, _state, vault) = sheet_vault();
    let revision = vault
        .read_note("Data/Parts.csv")
        .unwrap()
        .revision()
        .to_string();
    let operations = [
        serde_json::json!({"kind": "append_task", "expected_revision": revision, "line": "- [ ] x"}),
        serde_json::json!({"kind": "set_frontmatter", "expected_revision": revision, "set": {"a": 1}}),
        serde_json::json!({"kind": "edit", "expected_revision": revision,
            "start_byte": 0, "end_byte": 0, "replacement": "a,b\n"}),
    ];
    // A move is not a note operation: a sheet moves with the links to it
    // (see tests/move_files.rs).
    for (index, operation) in operations.into_iter().enumerate() {
        let request: pkm_vault_fs::BatchRequest = serde_json::from_value(serde_json::json!({
            "batch_id": format!("sheet-{index}"),
            "items": [{"item_id": "a", "path": "Data/Parts.csv", "operation": operation}],
        }))
        .unwrap();
        let preview = serde_json::to_value(vault.preview_batch(&request).unwrap()).unwrap();
        assert_eq!(preview["items"][0]["status"], "rejected", "{preview}");
        assert_eq!(preview["items"][0]["reason"], "not_a_note", "{preview}");
        let result = serde_json::to_value(vault.apply_batch(request).unwrap()).unwrap();
        assert_eq!(result["items"][0]["reason"], "not_a_note", "{result}");
    }
    let create: pkm_vault_fs::BatchRequest = serde_json::from_value(serde_json::json!({
        "batch_id": "sheet-create",
        "items": [{"item_id": "a", "path": "Data/New.csv",
            "operation": {"kind": "create", "source": "a,b\n"}}],
    }))
    .unwrap();
    let result = serde_json::to_value(vault.apply_batch(create).unwrap()).unwrap();
    assert_eq!(result["items"][0]["reason"], "not_a_note", "{result}");
    assert!(!root.path().join("Data/New.csv").exists());
    assert_eq!(
        fs::read_to_string(root.path().join("Data/Parts.csv")).unwrap(),
        CSV
    );
    assert_eq!(
        fs::read_to_string(root.path().join("Data/Notes.md")).unwrap(),
        "See [parts](Parts.csv).\n"
    );
}

#[test]
fn a_sheet_reads_in_pages_and_sets_one_cell() {
    let (root, _state, vault) = sheet_vault();
    let page = vault.read_sheet("Data/Parts.csv", 1, 1, 1, 1).unwrap();
    assert_eq!(page.rows, [["2"]]);
    assert_eq!((page.total_rows, page.total_columns), (3, 3));
    assert_eq!((page.next_row, page.more_columns), (Some(2), true));
    assert_eq!(page.delimiter, ";");
    let last = vault.read_sheet("Data/Parts.csv", 2, 10, 0, 10).unwrap();
    assert_eq!((last.next_row, last.more_columns), (None, false));
    let past = vault.read_sheet("Data/Parts.csv", 9, 10, 0, 10).unwrap();
    assert!(past.rows.is_empty());

    let revision = vault.read_note("Data/Parts.csv").unwrap().revision();
    let receipt = vault
        .set_cell(
            "Data/Parts.csv",
            revision,
            2,
            2,
            "Loud; \"old\"",
            Some("test"),
        )
        .unwrap();
    assert!(receipt.changed);
    assert_eq!(receipt.old_value, "");
    let expected = CSV.replace("Pump;1;\r\n", "Pump;1;\"Loud; \"\"old\"\"\"\r\n");
    assert_eq!(
        fs::read_to_string(root.path().join("Data/Parts.csv")).unwrap(),
        expected
    );
    assert_eq!(
        receipt.revision,
        vault
            .read_note("Data/Parts.csv")
            .unwrap()
            .revision()
            .to_string()
    );

    // The old revision is stale now; the same value again writes nothing.
    let stale = vault.set_cell("Data/Parts.csv", revision, 0, 0, "x", None);
    assert!(matches!(stale, Err(VaultError::Edit(_))), "{stale:?}");
    let current = vault.read_note("Data/Parts.csv").unwrap().revision();
    let same = vault
        .set_cell("Data/Parts.csv", current, 1, 0, "Valve", None)
        .unwrap();
    assert!(!same.changed);
    assert_eq!(
        fs::read_to_string(root.path().join("Data/Parts.csv")).unwrap(),
        expected
    );

    // Not a sheet, or not CSV: refused with the file unchanged.
    let note = vault.read_note("Data/Notes.md").unwrap().revision();
    assert!(matches!(
        vault.set_cell("Data/Notes.md", note, 0, 0, "x", None),
        Err(VaultError::InvalidSheet(_))
    ));
    fs::write(root.path().join("Data/Bad.csv"), "a,\"open\n").unwrap();
    let bad = vault.read_note("Data/Bad.csv").unwrap().revision();
    assert!(matches!(
        vault.read_sheet("Data/Bad.csv", 0, 10, 0, 10),
        Err(VaultError::InvalidSheet(_))
    ));
    assert!(matches!(
        vault.set_cell("Data/Bad.csv", bad, 0, 0, "x", None),
        Err(VaultError::InvalidSheet(_))
    ));
    assert_eq!(
        fs::read(root.path().join("Data/Bad.csv")).unwrap(),
        b"a,\"open\n"
    );
}

#[test]
fn a_canvas_is_listed_and_read_but_not_changed_by_note_operations() {
    let (root, _state, vault) = sheet_vault();
    let canvas = "{\"nodes\":[{\"id\":\"a\",\"type\":\"file\",\"file\":\"Data/Notes.md\",\"x\":0,\"y\":0,\"width\":200,\"height\":80}],\"edges\":[]}\n";
    fs::write(root.path().join("Data/Plant.canvas"), canvas).unwrap();
    let page = vault.list_notes("Data", ListKind::All, None, 50).unwrap();
    assert!(page.entries.iter().any(
        |entry| matches!(entry, ListEntry::Canvas { path, .. } if path == "Data/Plant.canvas")
    ));
    assert_eq!(
        serde_json::to_value(&page.entries[0]).unwrap()["kind"],
        "note"
    );
    let notes = vault.list_notes("Data", ListKind::Notes, None, 50).unwrap();
    assert_eq!(notes.entries.len(), 1);
    assert!(
        vault
            .list_paths()
            .unwrap()
            .contains(&"Data/Plant.canvas".to_owned())
    );
    let read = vault.read_note("Data/Plant.canvas").unwrap();
    assert_eq!(read.source(), canvas);
    // Not searched as a note.
    let hits = vault.search("Plant", None, 10).unwrap();
    assert!(!format!("{hits:?}").contains("Plant.canvas"));

    let request: pkm_vault_fs::BatchRequest = serde_json::from_value(serde_json::json!({
        "batch_id": "canvas-task",
        "items": [{"item_id": "a", "path": "Data/Plant.canvas", "operation": {
            "kind": "append_task", "expected_revision": read.revision().to_string(), "line": "- [ ] x"}}],
    }))
    .unwrap();
    let result = serde_json::to_value(vault.apply_batch(request).unwrap()).unwrap();
    assert_eq!(result["items"][0]["reason"], "not_a_note", "{result}");
    assert_eq!(
        fs::read_to_string(root.path().join("Data/Plant.canvas")).unwrap(),
        canvas
    );

    // A card edit changes only its values; a stale revision or a missing
    // card writes nothing.
    let edit = pkm_core::canvas::CardEdit {
        x: Some(-15.0),
        y: Some(30.0),
        ..Default::default()
    };
    let receipt = vault
        .edit_canvas_card(
            "Data/Plant.canvas",
            read.revision(),
            "a",
            &edit,
            Some("test"),
        )
        .unwrap();
    assert!(receipt.changed);
    let moved = canvas.replace("\"x\":0,\"y\":0", "\"x\":-15,\"y\":30");
    assert_ne!(moved, canvas);
    assert_eq!(
        fs::read_to_string(root.path().join("Data/Plant.canvas")).unwrap(),
        moved
    );
    assert!(matches!(
        vault.edit_canvas_card("Data/Plant.canvas", read.revision(), "a", &edit, None),
        Err(VaultError::Edit(_))
    ));
    let current = vault.read_note("Data/Plant.canvas").unwrap().revision();
    let missing = vault.edit_canvas_card("Data/Plant.canvas", current, "zz", &edit, None);
    assert!(matches!(missing, Err(VaultError::Canvas(_))), "{missing:?}");
    assert_eq!(missing.unwrap_err().code(), "node_not_found");
    let note = vault.read_note("Data/Notes.md").unwrap().revision();
    assert!(
        vault
            .edit_canvas_card("Data/Notes.md", note, "a", &edit, None)
            .is_err()
    );
    assert_eq!(
        fs::read_to_string(root.path().join("Data/Plant.canvas")).unwrap(),
        moved
    );
}

#[test]
fn a_list_of_canvas_changes_is_one_revision_checked_write() {
    use pkm_core::canvas::{CanvasOp, NewEdge, NewNode, NodeKind};

    let (root, _state, vault) = sheet_vault();
    let path = root.path().join("Data/Plant.canvas");
    let canvas = "\u{feff}{\r\n\t\"nodes\":[\r\n\t\t{\"id\":\"g\",\"type\":\"group\",\"x\":0,\"y\":0,\"width\":400,\"height\":300,\"x-plugin\":{\"keep\":1}},\r\n\t\t{\"id\":\"a\",\"type\":\"file\",\"file\":\"Data/Notes.md\",\"x\":20,\"y\":20,\"width\":200,\"height\":80}\r\n\t]\r\n}\r\n";
    fs::write(&path, canvas).unwrap();
    let read = vault.read_note("Data/Plant.canvas").unwrap();
    let ops = [
        CanvasOp::Move {
            ids: vec!["g".into()],
            dx: 10.0,
            dy: -5.0,
        },
        CanvasOp::Add {
            node: NewNode {
                id: "t".into(),
                kind: NodeKind::Text {
                    text: "Check the pump".into(),
                    size: None,
                },
                x: 500.0,
                y: 0.0,
                width: 250.0,
                height: 60.0,
                color: Some("3".into()),
            },
        },
        CanvasOp::Connect {
            edge: NewEdge {
                id: "e".into(),
                from_node: "a".into(),
                to_node: "t".into(),
                from_side: None,
                to_side: None,
                from_end: None,
                to_end: None,
                label: None,
                color: None,
            },
        },
    ];
    let receipt = vault
        .change_canvas("Data/Plant.canvas", read.revision(), &ops, Some("test"))
        .unwrap();
    assert!(receipt.changed);
    let changed = "\u{feff}{\r\n\t\"nodes\":[\r\n\t\t{\"id\":\"g\",\"type\":\"group\",\"x\":10,\"y\":-5,\"width\":400,\"height\":300,\"x-plugin\":{\"keep\":1}},\r\n\t\t{\"id\":\"a\",\"type\":\"file\",\"file\":\"Data/Notes.md\",\"x\":30,\"y\":15,\"width\":200,\"height\":80},\r\n\t\t{\"id\":\"t\",\"type\":\"text\",\"text\":\"Check the pump\",\"x\":500,\"y\":0,\"width\":250,\"height\":60,\"color\":\"3\"}\r\n\t],\r\n\t\"edges\":[\r\n\t\t{\"id\":\"e\",\"fromNode\":\"a\",\"toNode\":\"t\"}\r\n\t]\r\n}\r\n";
    assert_eq!(fs::read_to_string(&path).unwrap(), changed);
    let current = vault.read_note("Data/Plant.canvas").unwrap();
    assert_eq!(receipt.revision, current.revision().to_string());

    // A stale revision, or a list with a failing operation, writes nothing.
    let stale = vault.change_canvas("Data/Plant.canvas", read.revision(), &ops, None);
    assert!(matches!(stale, Err(VaultError::Edit(_))), "{stale:?}");
    let failing = [
        CanvasOp::Remove { id: "t".into() },
        CanvasOp::Disconnect { id: "e".into() },
    ];
    let error = vault
        .change_canvas("Data/Plant.canvas", current.revision(), &failing, None)
        .unwrap_err();
    assert_eq!(error.code(), "edge_not_found");
    assert_eq!(fs::read_to_string(&path).unwrap(), changed);

    // A list that changes nothing writes nothing.
    let none = vault
        .change_canvas(
            "Data/Plant.canvas",
            current.revision(),
            &[CanvasOp::Move {
                ids: vec!["a".into()],
                dx: 0.0,
                dy: 0.0,
            }],
            None,
        )
        .unwrap();
    assert!(!none.changed);
    assert_eq!(none.revision, receipt.revision);

    // A change made outside the vault is seen: the old revision conflicts,
    // and the new one plans on the external bytes.
    let external = changed.replace("Check the pump", "Checked");
    fs::write(&path, &external).unwrap();
    let conflict =
        vault.change_canvas("Data/Plant.canvas", current.revision(), &failing[..1], None);
    assert!(matches!(conflict, Err(VaultError::Edit(_))), "{conflict:?}");
    let outside = vault.read_note("Data/Plant.canvas").unwrap();
    vault
        .change_canvas("Data/Plant.canvas", outside.revision(), &failing[..1], None)
        .unwrap();
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "\u{feff}{\r\n\t\"nodes\":[\r\n\t\t{\"id\":\"g\",\"type\":\"group\",\"x\":10,\"y\":-5,\"width\":400,\"height\":300,\"x-plugin\":{\"keep\":1}},\r\n\t\t{\"id\":\"a\",\"type\":\"file\",\"file\":\"Data/Notes.md\",\"x\":30,\"y\":15,\"width\":200,\"height\":80}\r\n\t],\r\n\t\"edges\":[]\r\n}\r\n"
    );

    // Only canvases take canvas changes.
    let note = vault.read_note("Data/Notes.md").unwrap().revision();
    let refused = vault.change_canvas("Data/Notes.md", note, &failing[..1], None);
    assert_eq!(refused.unwrap_err().code(), "not_a_canvas");
}

#[test]
fn a_file_beside_in_another_encoding_is_named_only_when_it_may_read_these_cells() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("Costs.csv"), "Item,Price\nTea,2\n").unwrap();
    std::fs::write(root.path().join("Bank.csv"), b"N\xe1zev,K\xe8\n").unwrap();
    std::fs::write(root.path().join("Plan.csv"), b"N\xe1zev\n=Costs!B2\n").unwrap();
    let vault = pkm_vault_fs::Vault::open(root.path()).unwrap();
    let files = vault.sheets_beside("Costs.csv").unwrap().files;
    assert_eq!(files.len(), 1);
    assert_eq!(
        (files[0].name.as_str(), &files[0].source),
        ("Plan.csv", &None)
    );
}
