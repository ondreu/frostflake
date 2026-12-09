//! A crash between writing a staged file and renaming it into place (on
//! Windows, between `FlushFileBuffers` and `MoveFileExW`) leaves a hidden
//! `.pkm-staging-*.tmp` beside the note or the batch journal, possibly
//! half written. Such a file is never listed, read, scanned, or replayed as
//! a committed version, and the committed note and journal stay as they were.

use std::fs;

use pkm_vault_fs::{BatchRequest, ListKind, Vault};
use serde_json::{Value, json};

const PLAN: &str = "\u{feff}# Plan\r\ncommitted\r\n";

fn create_request() -> BatchRequest {
    serde_json::from_value(json!({
        "batch_id": "leftovers",
        "items": [{"item_id": "new", "path": "Notes/New.md",
                   "operation": {"kind": "create", "source": "# New\n"}}]
    }))
    .unwrap()
}

fn paths(page: &impl serde::Serialize) -> Vec<String> {
    let value = serde_json::to_value(page).unwrap();
    let mut paths: Vec<String> = value["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["path"].as_str().unwrap().to_owned())
        .collect();
    paths.sort();
    paths
}

#[test]
fn torn_staging_files_are_never_taken_for_committed_versions()
-> Result<(), Box<dyn std::error::Error>> {
    let root = tempfile::tempdir()?;
    let state = tempfile::tempdir()?;
    fs::create_dir(root.path().join("Notes"))?;
    fs::write(root.path().join("Notes/Plan.md"), PLAN)?;

    let vault = Vault::open_with_batch_state(root.path(), state.path())?;
    let first = serde_json::to_value(vault.apply_batch(create_request())?)?;
    assert_eq!(first["items"][0]["status"], "applied", "{first}");
    drop(vault);

    // What a crash after the staged write and before the rename leaves.
    let torn_note = "Notes/.pkm-staging-00000000000000ff.tmp";
    fs::write(root.path().join(torn_note), "# Plan\r\nhalf a ver")?;
    let torn_journal = state.path().join(".pkm-staging-00000000000000fe.tmp");
    fs::write(&torn_journal, br#"{"format":2,"sha256":"00","body":{"ite"#)?;
    let journals_before: Vec<_> = fs::read_dir(state.path())?
        .map(|entry| entry.map(|entry| entry.file_name()))
        .collect::<Result<_, _>>()?;

    let vault = Vault::open_with_batch_state(root.path(), state.path())?;
    assert_eq!(vault.read_note("Notes/Plan.md")?.source(), PLAN);
    assert!(vault.read_note(torn_note).is_err());
    assert_eq!(
        paths(&vault.list_notes("Notes", ListKind::All, None, 100)?),
        ["Notes/New.md", "Notes/Plan.md"]
    );
    let scanned: Vec<String> = vault
        .sync_scan(None)?
        .files
        .into_iter()
        .map(|(path, _)| path)
        .collect();
    assert_eq!(scanned, ["Notes/New.md", "Notes/Plan.md"]);

    // The journal is read from its own name only: the same batch replays
    // its first receipt instead of creating the note again.
    let replay = serde_json::to_value(vault.apply_batch(create_request())?)?;
    assert_eq!(replay["items"], first["items"]);
    assert_eq!(vault.read_note("Notes/New.md")?.source(), "# New\n");
    // The check reports the leftover for cleanup, and nothing else.
    let check: Value = serde_json::to_value(vault.check_state(None)?)?;
    assert_eq!(check["staging_files"], json!([torn_note]), "{check}");
    for field in ["damaged", "pending_batch_items", "unstarted_batch_journals"] {
        assert_eq!(check[field], json!([]), "{check}");
    }

    // Nothing was renamed into place or removed behind the vault's back.
    assert_eq!(
        fs::read(root.path().join(torn_note))?,
        b"# Plan\r\nhalf a ver"
    );
    assert!(torn_journal.exists());
    let journals_after: Vec<_> = fs::read_dir(state.path())?
        .map(|entry| entry.map(|entry| entry.file_name()))
        .collect::<Result<_, _>>()?;
    assert_eq!(journals_after.len(), journals_before.len());
    Ok(())
}
