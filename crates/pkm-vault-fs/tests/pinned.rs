//! Pinned notes through the vault: pin/unpin/move round-trips, missing-note
//! reporting, malformed-file refusal, and rename/delete updating the pin
//! entry in the same batch.

use std::fs;

use pkm_vault_fs::{BatchItem, BatchOperation, BatchRequest, Vault};

const PINNED: &str = ".frostflake/pinned.json";

fn vault_with_notes() -> Result<(tempfile::TempDir, Vault), Box<dyn std::error::Error>> {
    let root = tempfile::tempdir()?;
    fs::write(root.path().join("a.md"), "# A\nSee [[b]].\n")?;
    fs::write(root.path().join("b.md"), "# B\n")?;
    let vault = Vault::open(root.path())?;
    Ok((root, vault))
}

#[test]
fn pin_unpin_move_round_trip_and_scopes() -> Result<(), Box<dyn std::error::Error>> {
    let (root, vault) = vault_with_notes()?;
    fs::create_dir(root.path().join("Folder"))?;
    fs::write(root.path().join("Folder/c.md"), "# C\n")?;

    let listed = vault.list_pinned()?;
    assert!(listed.pinned.is_empty());

    let pinned = vault.pin_note("a.md", None, None, None)?;
    assert_eq!(pinned.pinned.len(), 1);
    assert_eq!(pinned.pinned[0].path, "a.md");
    assert!(!pinned.pinned[0].missing);

    let listed = vault.list_pinned()?;
    assert_eq!(listed.pinned.len(), 1);
    assert_eq!(listed.revision, pinned.revision);

    // A second pin with the stale revision conflicts and writes nothing.
    let stale = vault.pin_note("b.md", None, Some(&listed.revision.clone()), None);
    // listed.revision IS current, so this succeeds; use a bogus one next.
    assert!(stale.is_ok(), "{stale:?}");
    let after = stale?;
    assert_eq!(after.pinned.len(), 2);

    let conflict = vault.unpin_note(
        "a.md",
        Some("0000000000000000000000000000000000000000000000000000000000000000"),
        None,
    );
    assert_eq!(conflict.err().map(|e| e.code()), Some("conflict"));

    let moved = vault.move_pinned("b.md", 0, Some(&after.revision), None)?;
    assert_eq!(moved.pinned[0].path, "b.md");
    assert_eq!(moved.pinned[1].path, "a.md");

    let unpinned = vault.unpin_note("a.md", Some(&moved.revision), None)?;
    assert_eq!(unpinned.pinned.len(), 1);
    assert_eq!(unpinned.pinned[0].path, "b.md");
    assert_eq!(
        fs::read_to_string(root.path().join(PINNED))?,
        "{\n  \"pinned\": [\n    \"b.md\"\n  ]\n}\n"
    );

    // An unknown field written by hand survives the next rewrite.
    fs::write(
        root.path().join(PINNED),
        "{\"pinned\": [\"b.md\"], \"owner\": \"ada\"}\n",
    )?;
    let current = vault.list_pinned()?;
    let repinned = vault.pin_note("Folder/c.md", None, Some(&current.revision), None)?;
    assert_eq!(repinned.pinned.len(), 2);
    let text = fs::read_to_string(root.path().join(PINNED))?;
    assert!(text.contains("\"owner\": \"ada\""), "{text}");
    assert!(text.starts_with("{\n  \"pinned\": ["));

    // Duplicates, out-of-scope, and missing notes are refused.
    assert_eq!(
        vault
            .pin_note("b.md", None, Some(&repinned.revision), None)
            .unwrap_err()
            .code(),
        "already_pinned"
    );
    assert_eq!(
        vault
            .pin_note("missing.md", None, None, None)
            .unwrap_err()
            .code(),
        "note_not_found"
    );
    Ok(())
}

#[test]
fn missing_pinned_note_is_reported_not_dropped() -> Result<(), Box<dyn std::error::Error>> {
    let (root, vault) = vault_with_notes()?;
    let pinned = vault.pin_note("a.md", None, None, None)?;
    fs::remove_file(root.path().join("a.md"))?;
    let listed = vault.list_pinned()?;
    assert_eq!(listed.pinned.len(), 1);
    assert_eq!(listed.pinned[0].path, "a.md");
    assert!(listed.pinned[0].missing);
    assert_eq!(listed.revision, pinned.revision, "listing never rewrites");
    Ok(())
}

#[test]
fn malformed_pin_file_is_never_rewritten() -> Result<(), Box<dyn std::error::Error>> {
    let root = tempfile::tempdir()?;
    fs::create_dir(root.path().join(".frostflake"))?;
    fs::write(root.path().join("a.md"), "# A\n")?;
    fs::write(root.path().join(PINNED), "{oops\n")?;
    let vault = Vault::open(root.path())?;
    assert_eq!(vault.list_pinned().unwrap_err().code(), "invalid_pinned");
    assert_eq!(
        vault.pin_note("a.md", None, None, None).unwrap_err().code(),
        "invalid_pinned"
    );
    assert_eq!(fs::read_to_string(root.path().join(PINNED))?, "{oops\n");
    Ok(())
}

fn move_request(path: &str, to: &str, revision: &str, batch: &str) -> BatchRequest {
    BatchRequest {
        batch_id: batch.into(),
        items: vec![BatchItem {
            item_id: "move".into(),
            path: path.into(),
            operation: BatchOperation::Move {
                expected_revision: revision.into(),
                new_path: to.into(),
                link_updates: Vec::new(),
            },
        }],
        reason: None,
        now: None,
        time_zone: None,
    }
}

fn delete_request(path: &str, revision: &str, batch: &str) -> BatchRequest {
    BatchRequest {
        batch_id: batch.into(),
        items: vec![BatchItem {
            item_id: "delete".into(),
            path: path.into(),
            operation: BatchOperation::Delete {
                expected_revision: revision.into(),
            },
        }],
        reason: None,
        now: None,
        time_zone: None,
    }
}

#[test]
fn a_batch_rename_updates_the_pin_entry() -> Result<(), Box<dyn std::error::Error>> {
    let root = tempfile::tempdir()?;
    let state = tempfile::tempdir()?;
    fs::create_dir(root.path().join("Links"))?;
    fs::write(root.path().join("Links/Target note.md"), "# Target note\n")?;
    fs::write(
        root.path().join("Links/Linker.md"),
        "See [[Target note]].\n",
    )?;
    let vault = Vault::open_with_batch_state(root.path(), state.path())?;

    let pinned = vault.pin_note("Links/Target note.md", None, None, None)?;
    assert_eq!(pinned.pinned.len(), 1);

    let revision = vault
        .read_note("Links/Target note.md")?
        .revision()
        .to_string();
    let preview = vault.preview_batch(&move_request(
        "Links/Target note.md",
        "Links/Renamed note.md",
        &revision,
        "pin-rename-preview",
    ))?;
    let preview_value = serde_json::to_value(&preview)?;
    assert_eq!(
        preview_value["items"][0]["status"], "would_apply",
        "{preview_value}"
    );

    // Apply with the preview's link updates, like every host does.
    let mut request = move_request(
        "Links/Target note.md",
        "Links/Renamed note.md",
        &revision,
        "pin-rename-apply",
    );
    if let BatchOperation::Move { link_updates, .. } = &mut request.items[0].operation {
        *link_updates = preview_value["items"][0]["link_updates"]
            .as_array()
            .expect("link updates")
            .iter()
            .map(|value| serde_json::from_value(value.clone()).expect("link update"))
            .collect();
    }
    let applied = vault.apply_batch(request)?;
    let applied_value = serde_json::to_value(&applied)?;
    assert_eq!(
        applied_value["items"][0]["status"], "applied",
        "{applied_value}"
    );

    assert!(root.path().join("Links/Renamed note.md").exists());
    assert_eq!(
        fs::read_to_string(root.path().join("Links/Linker.md"))?,
        "See [[Renamed note]].\n",
        "inbound links followed the rename"
    );
    let listed = vault.list_pinned()?;
    assert_eq!(listed.pinned.len(), 1);
    assert_eq!(
        listed.pinned[0].path, "Links/Renamed note.md",
        "the pin followed the rename"
    );
    assert!(!listed.pinned[0].missing);
    Ok(())
}

#[test]
fn a_batch_delete_removes_the_pin_entry() -> Result<(), Box<dyn std::error::Error>> {
    let root = tempfile::tempdir()?;
    let state = tempfile::tempdir()?;
    fs::write(root.path().join("a.md"), "# A\n")?;
    fs::write(root.path().join("b.md"), "# B\n")?;
    let vault = Vault::open_with_batch_state(root.path(), state.path())?;
    vault.pin_note("a.md", None, None, None)?;
    let pinned = vault.pin_note("b.md", None, None, None)?;

    let revision = vault.read_note("a.md")?.revision().to_string();
    let applied = vault.apply_batch(delete_request("a.md", &revision, "pin-delete"))?;
    let value = serde_json::to_value(&applied)?;
    assert_eq!(value["items"][0]["status"], "applied", "{value}");
    assert!(!root.path().join("a.md").exists());

    let listed = vault.list_pinned()?;
    assert_eq!(listed.pinned.len(), 1);
    assert_eq!(listed.pinned[0].path, "b.md");
    assert_ne!(listed.revision, pinned.revision, "the pin file changed");
    Ok(())
}

#[test]
fn a_pinned_scoped_client_sees_out_of_scope_pins_as_missing()
-> Result<(), Box<dyn std::error::Error>> {
    let root = tempfile::tempdir()?;
    fs::create_dir(root.path().join("Public"))?;
    fs::create_dir(root.path().join("Private"))?;
    fs::write(root.path().join("Public/a.md"), "# A\n")?;
    fs::write(root.path().join("Private/b.md"), "# B\n")?;
    fs::write(
        root.path().join(PINNED),
        "{\"pinned\": [\"Public/a.md\", \"Private/b.md\"]}\n",
    )?;
    // The file above lacks .frostflake/; write it properly.
    fs::create_dir_all(root.path().join(".frostflake"))?;
    fs::write(
        root.path().join(PINNED),
        "{\"pinned\": [\"Public/a.md\", \"Private/b.md\"]}\n",
    )?;

    let mut vault = Vault::open(root.path())?;
    vault.set_scopes(Some(pkm_vault_fs::FolderScope::new(&["Public"])?), None)?;
    let listed = vault.list_pinned()?;
    assert_eq!(listed.pinned.len(), 2);
    assert!(!listed.pinned[0].missing, "in scope and present");
    assert!(
        listed.pinned[1].missing,
        "out of scope reports missing, never leaks"
    );
    // Pinning the out-of-scope note is refused as out of scope.
    assert_eq!(
        vault
            .pin_note("Private/b.md", None, None, None)
            .unwrap_err()
            .code(),
        "out_of_scope"
    );
    Ok(())
}
