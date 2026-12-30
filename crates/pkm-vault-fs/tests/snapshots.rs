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
        monthly: false,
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
            .edit_note_with_reason(
                "Plan.md",
                current.revision(),
                0..current.source().len(),
                std::str::from_utf8(next).unwrap(),
                Some("a write of its own, not a second of typing"),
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

/// Every save of an hour of writing in a 50 KB note, one a second. A save that
/// only goes on writing is no version of its own; text that goes away is.
#[test]
fn an_hour_of_writing_leaves_few_versions_and_no_deleted_text_out() {
    let dir = tempfile::tempdir().unwrap();
    let store = SnapshotStore::open(dir.path().join("state")).unwrap();
    let filler = "Some words that nobody touches.\n\n".repeat(1500);
    let mut text = format!("{filler}Here: ");
    let mut second = 0;
    let mut removed = 0;
    let mut save = |text: &mut String, next: String| {
        second += 1;
        let same = text.bytes().zip(next.bytes()).take_while(|(a, b)| a == b);
        removed += text.len() - same.count();
        let at = second * 1000;
        store
            .record_save("Long.md", text.as_bytes(), next.as_bytes(), "edit", at, "t")
            .unwrap();
        *text = next;
    };
    let mut deleted = Vec::new();
    for word in 0..3600 / 5 {
        // Four seconds of writing, with a slip corrected.
        let before = text.clone();
        save(&mut text, format!("{before}word{word:04} teh"));
        save(&mut text, format!("{before}word{word:04} the "));
        save(&mut text, format!("{before}word{word:04} the cat "));
        if word % 144 == 100 {
            // A paragraph written since the last version, deleted at once.
            let paragraph = format!("A paragraph about {word}, thought better of.");
            save(&mut text, format!("{before}{paragraph}"));
            save(&mut text, format!("{before}word{word:04} the cat sat. "));
            deleted.push(paragraph);
        } else {
            save(&mut text, format!("{before}word{word:04} the cat sat"));
            save(&mut text, format!("{before}word{word:04} the cat sat. "));
        }
    }
    let rows = store.list("Long.md").unwrap();
    println!("{} versions of {second} saves", rows.len());
    assert!(
        rows.len() <= 31 + removed / 16,
        "{} versions, {removed} bytes deleted",
        rows.len()
    );
    assert!(rows.len() >= 30, "at least one for every two minutes");
    let kept: Vec<String> = rows
        .iter()
        .map(|row| String::from_utf8(store.bytes(row).unwrap()).unwrap())
        .collect();
    for paragraph in deleted {
        assert!(
            kept.iter().any(|text| text.contains(&paragraph)),
            "{paragraph} is in no version"
        );
    }
    // A picture is no writing: each one that is replaced is kept.
    for n in 0..3u8 {
        let row = store.record_save("a.png", &[0, n], &[0, n + 1], "edit", 5 + i64::from(n), "t");
        assert!(row.unwrap().is_some());
    }
    // A delete and a change made outside are always versions.
    for (kind, deleted) in [("external", false), ("delete", true)] {
        let bytes = format!("{text}{kind}");
        let row = store.record(
            "Long.md",
            bytes.as_bytes(),
            kind,
            second * 1000 + 1,
            "t",
            deleted,
        );
        assert!(row.unwrap().is_some());
    }
}

#[test]
fn a_vault_keeps_what_a_save_deletes_but_not_every_save() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("Note.md"), "Start.\n").unwrap();
    let mut vault = Vault::open(&root).unwrap();
    vault
        .set_snapshot_root(dir.path().join("private/snapshots"))
        .unwrap();
    let edit = |next: &str, typing: bool| {
        let now = vault.read_note("Note.md").unwrap();
        let whole = [pkm_core::transaction::Patch {
            start_byte: 0,
            end_byte: now.source().len(),
            replacement: next.to_owned(),
        }];
        if typing {
            vault.save_typing("Note.md", now.revision(), &whole)
        } else {
            vault.edit_note_patches("Note.md", now.revision(), &whole, None)
        }
        .unwrap();
    };
    for words in 1..=20 {
        edit(
            &format!("Start.{}\n", " A few more words.".repeat(words)),
            true,
        );
    }
    let texts = || -> Vec<String> {
        vault
            .note_snapshots("Note.md")
            .iter()
            .map(|row| String::from_utf8(vault.read_note_snapshot(row).unwrap()).unwrap())
            .collect()
    };
    assert_eq!(texts(), ["Start.\n"], "twenty saves within a moment");
    let long = fs::read_to_string(root.join("Note.md")).unwrap();
    edit("Start.\n", true);
    assert_eq!(texts(), [long.as_str(), "Start.\n"], "deleted text is kept");
    edit("Start. And on.\n", true);
    // A restore or an agent's change is not the user's typing, also when
    // nobody gave a reason for it: what it found is a version.
    edit("Start. And on. Agent.\n", false);
    assert_eq!(texts()[0], "Start. And on.\n");
}

/// Saves `texts` one after the other, a second apart and each through a store
/// of its own (another process, or a restart), and says what is kept.
fn kept_of(texts: &[String]) -> Vec<String> {
    let dir = tempfile::tempdir().unwrap();
    let open = || SnapshotStore::open(dir.path().join("state")).unwrap();
    for (second, pair) in texts.windows(2).enumerate() {
        let (now, next) = (pair[0].as_bytes(), pair[1].as_bytes());
        // Hooked twice, as a write from another device is: it counts once.
        for _ in 0..2 {
            open()
                .record_save("Note.md", now, next, "edit", second as i64 * 1000, "t")
                .unwrap();
        }
    }
    let store = open();
    let rows = store.list("Note.md").unwrap();
    let text = |row| String::from_utf8(store.bytes(row).unwrap()).unwrap();
    rows.iter().map(text).collect()
}

#[test]
fn several_short_deletions_in_one_save_are_a_version() {
    let note = |a: &str, b: &str, c: &str| format!("One{a}.\nTwo.\nSix{b}.\nTen.\nEnd{c}.\n");
    let full = note(" red pump", " big valve", " old seal");
    let kept = kept_of(&[
        note("", "", ""),
        full.clone(),
        format!("{full}More.\n"),
        format!("{}More.\n", note("", "", "")),
    ]);
    assert!(kept.iter().any(|text| text.contains(&full)), "{kept:?}");
}

#[test]
fn text_deleted_slowly_is_in_a_version_but_for_a_few_letters() {
    let sentence = "The valve in the cellar must be closed before the frost comes.";
    for step in [1, 3, 7, 15] {
        let mut texts = vec!["Start. ".to_owned(), format!("Start. {sentence}")];
        let mut left = sentence.len();
        while left > 0 {
            left = left.saturating_sub(step);
            texts.push(format!("Start. {}", &sentence[..left]));
        }
        let kept = kept_of(&texts);
        let most = kept.iter().map(String::len).max().unwrap() - "Start. ".len();
        assert!(
            sentence.len() - most < 16,
            "{step} a save: {most} of {} bytes are kept",
            sentence.len()
        );
        assert!(kept.len() <= 3, "{step} a save: {} versions", kept.len());
    }
}

/// What was counted cannot be read: the next save is a version.
#[test]
fn a_damaged_count_costs_a_version_and_no_text() {
    let dir = tempfile::tempdir().unwrap();
    let store = SnapshotStore::open(dir.path().join("state")).unwrap();
    let mut second = 0;
    let mut save = |now: &str, next: &str| {
        second += 1000;
        let (now, next) = (now.as_bytes(), next.as_bytes());
        store
            .record_save("Note.md", now, next, "edit", second, "t")
            .unwrap()
            .is_some()
    };
    assert!(save("Start.\n", "Start. On.\n"));
    assert!(!save("Start. On.\n", "Start. O.\n"));
    let lost = dir.path().join("state/lost");
    let file = fs::read_dir(&lost).unwrap().next().unwrap().unwrap().path();
    fs::write(&file, b"{\"id\":").unwrap();
    assert!(save("Start. O.\n", "Start. One.\n"));
    assert!(!save("Start. One.\n", "Start. One. Two.\n"));
}

/// One version every six hours for 400 days, then what is left of them.
#[test]
fn older_versions_get_sparser_and_the_newest_days_stay_whole() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("state");
    let store = SnapshotStore::open(&root).unwrap();
    let day = 86_400_000_i64;
    let now = 20_000 * day;
    let mut index = String::new();
    for step in (1..=1600_i64).rev() {
        let at = now - step * day / 4;
        let text = format!("version {step:04}");
        let row = store.record("Any.md", text.as_bytes(), "edit", at, "t", false);
        let mut row = row.unwrap().unwrap();
        row.path = "Plan.md".to_owned();
        index += &(serde_json::to_string(&row).unwrap() + "\n");
        if step % 100 == 0 {
            fs::remove_file(store.index_path("Any.md")).unwrap();
        }
    }
    let _ = fs::remove_file(store.index_path("Any.md"));
    fs::write(store.index_path("Plan.md"), index).unwrap();
    let count = |from: i64, to: i64| {
        let rows = store.list("Plan.md").unwrap();
        let ages = rows.iter().map(|row| now - row.at);
        ages.filter(|age| (from * day..to * day).contains(age))
            .count()
    };

    let report = store.prune(&Retention::default(), now).unwrap();
    assert_eq!(count(0, 7), 27, "every version of the last week");
    assert_eq!(count(8, 90), 82, "one for each day");
    assert!((10..=12).contains(&count(91, 401)), "one for each month");
    let left = store.list("Plan.md").unwrap();
    assert_eq!(report.records_removed, 1600 - left.len());
    // Their room is free, and each version left is whole.
    assert_eq!(store.storage_used().unwrap(), 12 * left.len() as u64);
    assert!(left.iter().all(|row| store.bytes(row).is_ok()));
    // Of a day, the first: what the note was in the morning.
    assert!(left.iter().any(|row| row.at == now - 50 * day));
    let again = store.prune(&Retention::default(), now).unwrap();
    assert_eq!(again.records_removed, 0);

    // A cap takes the oldest first and leaves the last week alone.
    let small = Retention {
        max_bytes: 12 * 40,
        ..Retention::default()
    };
    store.prune(&small, now).unwrap();
    assert_eq!(store.list("Plan.md").unwrap().len(), 40);
    assert_eq!(count(0, 7), 27);
    let none = Retention {
        max_bytes: 0,
        ..Retention::default()
    };
    store.prune(&none, now).unwrap();
    assert_eq!(store.list("Plan.md").unwrap().len(), count(0, 8));
}

#[test]
fn a_version_kept_while_the_old_ones_go_is_not_lost() {
    let dir = tempfile::tempdir().unwrap();
    let store = SnapshotStore::open(dir.path().join("state")).unwrap();
    let now = 1_000_000_000_000_i64;
    std::thread::scope(|scope| {
        let pruning = scope.spawn(|| {
            for step in 0..60 {
                let old = format!("old {step}");
                store
                    .record("Plan.md", old.as_bytes(), "edit", step, "t", false)
                    .unwrap();
                store.prune(&Retention::default(), now).unwrap();
            }
        });
        for step in 0..60 {
            let text = format!("new {step}");
            store
                .record("Plan.md", text.as_bytes(), "edit", now + step, "t", false)
                .unwrap();
        }
        pruning.join().unwrap();
    });
    let rows = store.list("Plan.md").unwrap();
    let new = rows.iter().filter(|row| row.at >= now);
    assert_eq!(new.clone().count(), 60);
    assert!(new.into_iter().all(|row| store.bytes(row).is_ok()));
}
