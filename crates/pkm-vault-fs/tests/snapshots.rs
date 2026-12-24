//! Local snapshot store: dedupe, retention, crash safety, deleted-file
//! recovery, and the vault hook that desktop and MCP share.

use std::fs;

use pkm_vault_fs::{
    LocalHistory, Vault,
    snapshots::{Retention, SnapshotStore},
};

const V1: &[u8] = b"first bytes\r\n";
const V2: &[u8] = b"second bytes\n";

fn sha(bytes: &[u8]) -> String {
    use sha2::Digest;
    let mut h = sha2::Sha256::new();
    h.update(bytes);
    format!("{:x}", h.finalize())
}

#[test]
fn identical_writes_dedupe_to_one_blob_and_one_record() {
    let dir = tempfile::tempdir().unwrap();
    let store = SnapshotStore::open(dir.path().join("state")).unwrap();
    assert!(
        store
            .record("A/Note.md", V1, "edit", 1_000, "t1", false)
            .unwrap()
            .is_some()
    );
    assert!(
        store
            .record("A/Note.md", V1, "edit", 2_000, "t2", false)
            .unwrap()
            .is_none()
    );
    store
        .record("A/Note.md", V2, "edit", 3_000, "t3", false)
        .unwrap();

    let list = store.list("A/Note.md").unwrap();
    assert_eq!(list.len(), 2, "one record per distinct byte value");
    assert_eq!(list[0].hash, sha(V2), "newest first");
    assert_eq!(list[1].hash, sha(V1));
    assert_eq!(store.bytes(&list[1]).unwrap(), V1);
    assert_eq!(store.bytes(&list[0]).unwrap(), V2);
    assert_eq!(store.storage_used().unwrap() as usize, V1.len() + V2.len());
}

#[test]
fn bytes_are_exact_for_bom_crlf_and_nul() {
    let dir = tempfile::tempdir().unwrap();
    let store = SnapshotStore::open(dir.path().join("state")).unwrap();
    let odd = b"\xEF\xBB\xBFline\r\n\x00tail";
    store
        .record("Odd.md", odd, "edit", 4_000, "t4", false)
        .unwrap();
    let list = store.list("Odd.md").unwrap();
    assert_eq!(store.bytes(&list[0]).unwrap(), odd);
}

#[test]
fn prune_keeps_the_last_copy_of_a_deleted_file_inside_its_window() {
    let dir = tempfile::tempdir().unwrap();
    let store = SnapshotStore::open(dir.path().join("state")).unwrap();
    let now = 1_000_000_000_000_i64;
    let day = 86_400_000_i64;
    store
        .record("Gone.md", V1, "edit", now - 40 * day, "old", false)
        .unwrap();
    store
        .record("Gone.md", V1, "external", now - 20 * day, "deleted", true)
        .unwrap();
    let retention = Retention {
        recent_days: 7,
        daily_days: 90,
        max_bytes: 1,
        deleted_days: 30,
    };
    store.prune(&retention, now).unwrap();
    let list = store.list("Gone.md").unwrap();
    assert!(
        !list.is_empty(),
        "the only copy of a recently deleted file survives"
    );
    assert_eq!(store.bytes(&list[0]).unwrap(), V1);
    assert_eq!(store.recently_deleted().unwrap()[0].path, "Gone.md");
}

#[test]
fn crash_before_the_write_leaves_a_readable_snapshot_after_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("state");
    {
        let store = SnapshotStore::open(&root).unwrap();
        store
            .record("Plan.md", V1, "edit", 5_000, "t5", false)
            .unwrap();
        store
            .record("Plan.md", V2, "edit", 6_000, "t6", false)
            .unwrap();
        // The process stops here: the core write never happens.
    }
    let store = SnapshotStore::open(&root).unwrap();
    let list = store.list("Plan.md").unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(store.bytes(&list[1]).unwrap(), V1);
    assert_eq!(store.bytes(&list[0]).unwrap(), V2);
}

#[test]
fn a_torn_final_index_line_is_ignored() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("state");
    let store = SnapshotStore::open(&root).unwrap();
    store
        .record("Plan.md", V1, "edit", 7_000, "t7", false)
        .unwrap();
    let encoded = store.index_path("Plan.md");
    let mut file = fs::OpenOptions::new().append(true).open(encoded).unwrap();
    use std::io::Write;
    file.write_all(b"{\"id\":\"torn\"").unwrap();
    drop(file);
    let reopened = SnapshotStore::open(&root).unwrap();
    assert_eq!(reopened.list("Plan.md").unwrap().len(), 1);
}

#[test]
fn recently_deleted_reports_external_deletes_with_the_exact_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let store = SnapshotStore::open(dir.path().join("state")).unwrap();
    store
        .record("Outside/Note.md", V1, "external", 8_000, "t8", true)
        .unwrap();
    let deleted = store.recently_deleted().unwrap();
    assert_eq!(deleted.len(), 1);
    assert_eq!(deleted[0].path, "Outside/Note.md");
    assert_eq!(deleted[0].hash, sha(V1));
    let row = store.list("Outside/Note.md").unwrap().remove(0);
    assert_eq!(store.bytes(&row).unwrap(), V1);
}

#[test]
fn three_core_edits_restore_the_first_version_byte_for_byte() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("Plan.md"), V1).unwrap();
    let mut vault = Vault::open(&root).unwrap();
    vault
        .set_snapshot_root(dir.path().join("private/snapshots"))
        .unwrap();

    for next in [V2, b"third bytes\n" as &[u8], b"fourth bytes\n" as &[u8]] {
        let current = vault.read_note("Plan.md").unwrap();
        vault
            .edit_note(
                "Plan.md",
                current.revision(),
                0..current.source().len(),
                std::str::from_utf8(next).unwrap(),
            )
            .unwrap();
    }
    let history = LocalHistory::new(&vault);
    let versions = pkm_vault_fs::HistorySource::versions(&history, "Plan.md").unwrap();
    assert_eq!(versions.len(), 3, "one snapshot per replaced write");
    let first = versions.last().unwrap().revision.clone();
    let receipt = vault
        .restore_note_version(&history, "Plan.md", &first)
        .unwrap();
    assert_eq!(receipt.note.source().as_bytes(), V1);
    assert_eq!(fs::read(root.join("Plan.md")).unwrap(), V1);
    assert!(
        !root.join("private").exists(),
        "the store never writes into the vault"
    );
}

#[test]
fn a_file_deleted_outside_the_app_is_recovered_from_its_tombstone() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let state = dir.path().join("private/state");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&state).unwrap();
    fs::write(root.join("Outside.md"), V1).unwrap();
    let mut vault = Vault::open_with_batch_state(&root, &state).unwrap();
    vault
        .set_snapshot_root(dir.path().join("private/snapshots"))
        .unwrap();

    // A scan sees the file is gone and records the last bytes we had.
    vault.snapshot_external_change("Outside.md", V1, true);
    fs::remove_file(root.join("Outside.md")).unwrap();
    assert!(vault.read_note("Outside.md").is_err());

    let deleted = vault.recently_deleted_files();
    assert_eq!(deleted.len(), 1);
    assert_eq!(deleted[0].path, "Outside.md");
    assert_eq!(deleted[0].hash, sha(V1));

    let request: pkm_vault_fs::BatchRequest = serde_json::from_value(serde_json::json!({
        "batch_id": "recover-outside",
        "items": [{"item_id": "restore", "path": "Outside.md",
                   "operation": {"kind": "create", "source": std::str::from_utf8(V1).unwrap()}}]
    }))
    .unwrap();
    vault.apply_batch(request).unwrap();
    assert_eq!(fs::read(root.join("Outside.md")).unwrap(), V1);
}

#[test]
fn a_sync_apply_snapshots_the_bytes_it_replaces() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("Synced.md"), V1).unwrap();
    let mut vault = Vault::open(&root).unwrap();
    vault
        .set_snapshot_root(dir.path().join("private/snapshots"))
        .unwrap();
    let current = vault.read_note("Synced.md").unwrap();
    vault
        .sync_write("Synced.md", V2, Some(current.revision()))
        .unwrap();
    let rows = vault.note_snapshots("Synced.md");
    assert!(
        !rows.is_empty(),
        "sync apply must snapshot the replaced bytes"
    );
    assert_eq!(rows[0].hash, sha(V1));
    assert_eq!(vault.read_note_snapshot(&rows[0]).unwrap(), V1);
}

#[test]
fn a_scan_notices_an_external_edit_and_an_external_delete() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("Outside.md"), V1).unwrap();
    let mut vault = Vault::open(&root).unwrap();
    vault
        .set_snapshot_root(dir.path().join("private/snapshots"))
        .unwrap();
    vault.sync_scan(None).unwrap();
    fs::write(root.join("Outside.md"), V2).unwrap();
    vault.sync_scan(None).unwrap();
    let rows = vault.note_snapshots("Outside.md");
    assert!(
        rows.iter().any(|row| row.hash == sha(V2)),
        "an external edit must enter the local timeline"
    );
    fs::remove_file(root.join("Outside.md")).unwrap();
    vault.sync_scan(None).unwrap();
    let deleted = vault.recently_deleted_files();
    assert!(
        deleted.iter().any(|row| row.path == "Outside.md"),
        "a file deleted outside the app must appear in Recently deleted"
    );
}

#[test]
fn versions_of_one_millisecond_keep_their_order_and_pruning_keeps_the_last() {
    let root = tempfile::tempdir().unwrap();
    let store = SnapshotStore::open(root.path()).unwrap();
    for text in ["one", "two", "three", "four", "five", "six"] {
        let row = store.record("a.md", text.as_bytes(), "edit", 5, "t", false);
        row.unwrap().unwrap();
    }
    store
        .record("a.md", b"last", "delete", 5, "t", true)
        .unwrap()
        .unwrap();
    let sizes = || -> Vec<u64> {
        let rows = store.list("a.md").unwrap();
        rows.into_iter().map(|row| row.size).collect()
    };
    assert_eq!(sizes(), [4, 3, 4, 4, 5, 3, 3]);
    let retention = pkm_vault_fs::Retention {
        recent_days: -1,
        daily_days: -1,
        max_bytes: 0,
        ..Default::default()
    };
    store.prune(&retention, 6).unwrap();
    let left = store.list("a.md").unwrap();
    assert_eq!(left.len(), 1);
    assert!(left[0].deleted, "the last copy of a deleted file stays");
}
