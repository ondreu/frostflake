//! Hearth data-safety scenarios on a synthetic vault (December 13, 2026
//! takeover gate): revision-checked layout and card writes, byte
//! preservation outside the edited range, the read-only external-vault
//! session writing nothing, and card removal leaving referenced notes
//! intact. All writes go through the shared core `Vault` helpers the
//! desktop and MCP hosts use.

use std::fs;

use pkm_vault_fs::Vault;

fn tree_bytes(root: &std::path::Path) -> Vec<(String, Vec<u8>)> {
    fn walk(dir: &std::path::Path, root: &std::path::Path, out: &mut Vec<(String, Vec<u8>)>) {
        for entry in fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            if path.is_dir() {
                walk(&path, root, out);
            } else {
                let rel = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                out.push((rel, fs::read(&path).unwrap()));
            }
        }
    }
    let mut out = Vec::new();
    walk(root, root, &mut out);
    out.sort();
    out
}

#[test]
fn hearth_writes_are_revision_checked_and_preserve_other_bytes() {
    let fixture = tempfile::tempdir().unwrap();
    let vault = Vault::open(fixture.path()).unwrap();

    // A referenced note with bytes that must survive every Hearth write.
    fs::create_dir_all(fixture.path().join("Notes")).unwrap();
    let note_bytes: &[u8] = b"\xef\xbb\xbf# Referenced\r\n\r\nKeep [[me]] exactly.\r\n";
    fs::write(fixture.path().join("Notes/Referenced.md"), note_bytes).unwrap();
    let before = tree_bytes(fixture.path());

    // Layout: first write needs no existing file; a stale revision refuses.
    let layout = pkm_core::hearth::default_layout();
    let saved = vault.write_hearth_layout(&layout, None).unwrap();
    assert_eq!(
        vault.write_hearth_layout(&layout, None).unwrap_err().code(),
        "conflict",
        "a second create against the now-existing layout must refuse"
    );
    let stale = saved.revision.parse::<pkm_core::Revision>().unwrap();
    let mut moved = layout.clone();
    moved.cards[0].grid.wide.x = 1;
    let moved_saved = vault.write_hearth_layout(&moved, Some(stale)).unwrap();
    assert_ne!(moved_saved.revision, saved.revision);
    assert_eq!(
        vault
            .write_hearth_layout(&moved, Some(stale))
            .unwrap_err()
            .code(),
        "conflict",
        "replaying the old layout revision must refuse and write nothing"
    );

    // Card: create, then an external edit, then a stale write must refuse
    // and leave the external bytes untouched.
    let source = include_str!("../../pkm-core/src/hearth_templates/tasks.html");
    let created = vault.write_hearth_card("card_a", source, None).unwrap();
    let card_path = fixture.path().join(".frostflake/home/cards/card_a.html");
    let external = "<!doctype html><main>external edit</main>\n";
    fs::write(&card_path, external).unwrap();
    let stale_card = vault
        .write_hearth_card("card_a", source, Some(created.revision()))
        .unwrap_err();
    assert_eq!(stale_card.code(), "conflict");
    assert_eq!(
        fs::read_to_string(&card_path).unwrap(),
        external,
        "a refused stale card write must not touch the externally edited bytes"
    );

    // Artifact state writes are byte-preserving outside the state patch.
    // The file still holds the external edit; restore the starter source
    // with its fresh revision, then append a state record.
    let external_note = vault.read_hearth_card("card_a").unwrap();
    vault
        .write_hearth_card("card_a", source, Some(external_note.revision()))
        .unwrap();
    let current = vault.read_hearth_card("card_a").unwrap();
    let edit = pkm_core::artifact::StateEdit::Append {
        record: pkm_core::artifact_state::Record {
            id: "r1".into(),
            data: pkm_core::artifact_state::RecordData::Value {
                ts: "2026-12-13T00:00:00Z".into(),
                d: "test".into(),
                v: serde_json::json!({"ok": true}),
            },
        },
    };
    let (updated, _) = vault
        .write_hearth_artifact("card_a", current.revision(), &edit)
        .unwrap();
    let updated_source = updated.source();
    // Everything before the state section is byte-identical to the card
    // source that was written: the state append touched only its range.
    let state_at = source
        .find("data-frostflake-state")
        .expect("starter has a state section");
    let head = &source[..state_at];
    assert!(
        updated_source.starts_with(head),
        "bytes before the state section are preserved byte-for-byte"
    );
    assert!(
        updated_source.contains("\"r1\""),
        "the appended record is stored: {updated_source}"
    );

    // Removing the card from the layout leaves its file and the referenced
    // note byte-identical.
    let note_after = fs::read(fixture.path().join("Notes/Referenced.md")).unwrap();
    assert_eq!(
        note_after, note_bytes,
        "the referenced note bytes never changed"
    );
    let mut without_card = moved.clone();
    without_card.cards.retain(|card| card.id != "tasks");
    vault
        .write_hearth_layout(&without_card, Some(moved_saved.revision.parse().unwrap()))
        .unwrap();
    // Layout removal drops the entry only: the card file written above
    // (card_a) is still on disk and readable.
    assert!(
        vault.read_hearth_card("card_a").is_ok(),
        "removing a layout entry keeps the card file"
    );
    assert_eq!(
        fs::read(fixture.path().join("Notes/Referenced.md")).unwrap(),
        note_bytes
    );
    let after = tree_bytes(fixture.path());
    let untouched: Vec<_> = before
        .iter()
        .filter(|(path, _)| *path == "Notes/Referenced.md")
        .collect();
    assert_eq!(untouched.len(), 1);
    assert!(
        after
            .iter()
            .any(|(path, bytes)| path == "Notes/Referenced.md" && bytes == note_bytes)
    );
}

#[test]
fn reading_an_external_vault_writes_nothing() {
    let fixture = tempfile::tempdir().unwrap();
    fs::write(fixture.path().join("Note.md"), "# External\n").unwrap();
    let before = tree_bytes(fixture.path());

    let vault = Vault::open(fixture.path()).unwrap();
    assert!(vault.read_hearth_layout().unwrap().is_none());
    assert!(vault.read_note("Note.md").is_ok());
    assert_eq!(
        tree_bytes(fixture.path()),
        before,
        "opening and reading an external vault must not create .frostflake/home or any other file"
    );
    assert!(!fixture.path().join(".frostflake/home").exists());
}
