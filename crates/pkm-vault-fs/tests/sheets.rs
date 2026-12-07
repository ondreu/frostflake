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
