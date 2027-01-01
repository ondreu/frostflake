use std::{fs, sync::Arc};

use pkm_vault_fs::{FileAuditLog, FolderScope, Vault};

fn revision(bytes: &[u8]) -> pkm_core::Revision {
    pkm_core::Revision::of(bytes)
}

#[test]
fn whole_file_operations_check_revisions_and_preserve_other_bytes() {
    let root = tempfile::tempdir().unwrap();
    let vault_path = root.path().join("vault");
    fs::create_dir_all(vault_path.join("Daily")).unwrap();
    fs::create_dir_all(vault_path.join(".obsidian")).unwrap();
    let daily = "\u{feff}# Daily\r\n\r\nPlan the pump check.\r\n";
    let image: &[u8] = b"\x89PNG\r\n\x1a\n\x00\xff";
    fs::write(vault_path.join("Daily/2026-12-06.md"), daily).unwrap();
    fs::write(vault_path.join(".obsidian/workspace.json"), "hidden").unwrap();
    fs::write(vault_path.join("Daily/latin1.md"), b"caf\xe9\n").unwrap();
    fs::write(vault_path.join("Daily/pump.png"), image).unwrap();
    fs::write(vault_path.join("Daily/.pkm-staging-0.tmp"), "leftover").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink("2026-12-06.md", vault_path.join("Daily/link.md")).unwrap();
    let mut vault = Vault::open(&vault_path).unwrap();
    let log = root.path().join("audit.jsonl");
    vault.set_audit(
        Arc::new(FileAuditLog::open(&log, &vault_path).unwrap()),
        "sync",
        "vault",
    );
    let hidden = |vault_path: &std::path::Path| {
        (
            fs::read(vault_path.join(".obsidian/workspace.json")).unwrap(),
            fs::read(vault_path.join("Daily/.pkm-staging-0.tmp")).unwrap(),
        )
    };
    let before = hidden(&vault_path);

    // Every regular file the shared rule syncs, notes or not; no links.
    assert_eq!(
        vault.sync_list().unwrap(),
        [
            ("Daily/2026-12-06.md".to_owned(), revision(daily.as_bytes())),
            ("Daily/latin1.md".to_owned(), revision(b"caf\xe9\n")),
            ("Daily/pump.png".to_owned(), revision(image)),
        ]
    );
    assert_eq!(vault.sync_read("Daily/pump.png").unwrap(), image);

    // A note is replaced against its current revision; a stale one is
    // refused.
    let edited = daily.replace("pump", "valve");
    vault
        .sync_write(
            "Daily/2026-12-06.md",
            edited.as_bytes(),
            Some(revision(daily.as_bytes())),
        )
        .unwrap();
    let stale = vault
        .sync_write(
            "Daily/2026-12-06.md",
            b"x",
            Some(revision(daily.as_bytes())),
        )
        .unwrap_err();
    assert_eq!(stale.code(), "conflict");
    assert_eq!(
        fs::read_to_string(vault_path.join("Daily/2026-12-06.md")).unwrap(),
        edited
    );

    // Any other file too: an image, and a note that is not UTF-8.
    let photo: &[u8] = b"\x89PNG\r\n\x1a\n\x01\x02";
    vault
        .sync_write("Daily/pump.png", photo, Some(revision(image)))
        .unwrap();
    assert_eq!(
        vault
            .sync_write("Daily/pump.png", b"x", Some(revision(image)))
            .unwrap_err()
            .code(),
        "conflict"
    );
    vault
        .sync_write(
            "Daily/latin1.md",
            b"caf\xe9s\n",
            Some(revision(b"caf\xe9\n")),
        )
        .unwrap();
    assert_eq!(fs::read(vault_path.join("Daily/pump.png")).unwrap(), photo);
    assert_eq!(
        fs::read(vault_path.join("Daily/latin1.md")).unwrap(),
        b"caf\xe9s\n"
    );

    // Create makes missing folders and never replaces a file.
    vault
        .sync_write("Research/Pumps/Valves.md", b"# Valves\n", None)
        .unwrap();
    vault
        .sync_write("Research/Pumps/diagram.pdf", b"%PDF-1.7\n", None)
        .unwrap();
    assert!(
        vault
            .sync_write("Research/Pumps/Valves.md", b"# Other\n", None)
            .is_err()
    );
    assert_eq!(
        fs::read_to_string(vault_path.join("Research/Pumps/Valves.md")).unwrap(),
        "# Valves\n"
    );
    assert!(
        vault
            .sync_write(".obsidian/workspace.json", b"x", None)
            .is_err()
    );
    assert!(vault.sync_write("Daily/draft.tmp", b"x", None).is_err());
    // Hidden paths the rule allows sync like any other file.
    assert!(vault.sync_write(".obsidian/app.json", b"x", None).is_ok());

    // Rename checks the revision and never replaces the destination.
    assert!(
        vault
            .sync_rename(
                "Research/Pumps/Valves.md",
                "Daily/2026-12-06.md",
                revision(b"# Valves\n")
            )
            .is_err()
    );
    assert!(
        vault
            .sync_rename(
                "Research/Pumps/Valves.md",
                "Archive/Valves.md",
                revision(b"stale")
            )
            .is_err()
    );
    vault
        .sync_rename(
            "Research/Pumps/Valves.md",
            "Archive/Valves.md",
            revision(b"# Valves\n"),
        )
        .unwrap();
    vault
        .sync_rename(
            "Research/Pumps/diagram.pdf",
            "Archive/diagram.pdf",
            revision(b"%PDF-1.7\n"),
        )
        .unwrap();
    assert!(!vault_path.join("Research/Pumps/Valves.md").exists());

    // Delete checks the revision.
    assert!(
        vault
            .sync_delete("Archive/Valves.md", revision(b"stale"))
            .is_err()
    );
    vault
        .sync_delete("Archive/Valves.md", revision(b"# Valves\n"))
        .unwrap();
    vault
        .sync_delete("Archive/diagram.pdf", revision(b"%PDF-1.7\n"))
        .unwrap();
    assert_eq!(
        vault
            .sync_list()
            .unwrap()
            .into_iter()
            .map(|(path, _)| path)
            .collect::<Vec<_>>(),
        [
            ".obsidian/app.json",
            "Daily/2026-12-06.md",
            "Daily/latin1.md",
            "Daily/pump.png"
        ]
    );
    assert_eq!(hidden(&vault_path), before);
    #[cfg(unix)]
    assert!(
        fs::symlink_metadata(vault_path.join("Daily/link.md"))
            .unwrap()
            .file_type()
            .is_symlink()
    );

    // Every write is audited with its kind and the sync reason.
    let records: Vec<serde_json::Value> = fs::read_to_string(&log)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .filter(|record: &serde_json::Value| record["phase"] == "result")
        .collect();
    let kinds: Vec<(&str, &str)> = records
        .iter()
        .map(|record| {
            (
                record["kind"].as_str().unwrap(),
                record["outcome"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        kinds,
        [
            ("edit", "applied"),
            ("edit", "applied"),
            ("edit", "failed"),
            ("edit", "applied"),
            ("create", "applied"),
            ("create", "applied"),
            ("create", "failed"),
            ("create", "applied"),
            ("move", "failed"),
            ("move", "failed"),
            ("move", "applied"),
            ("move", "applied"),
            ("delete", "failed"),
            ("delete", "applied"),
            ("delete", "applied"),
        ]
    );
    assert!(records.iter().all(|record| record["reason"] == "sync"));
}

#[test]
fn scopes_limit_what_sync_sees_and_writes() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("Projects/Alpha")).unwrap();
    fs::create_dir_all(root.path().join("Personal")).unwrap();
    fs::write(root.path().join("Projects/Alpha/a.md"), "a").unwrap();
    fs::write(root.path().join("Personal/diary.md"), "private").unwrap();
    let mut vault = Vault::open(root.path()).unwrap();
    vault
        .set_scopes(
            Some(FolderScope::new(&["Projects"]).unwrap()),
            Some(FolderScope::new(&["Projects/Alpha"]).unwrap()),
        )
        .unwrap();
    assert_eq!(
        vault
            .sync_list()
            .unwrap()
            .into_iter()
            .map(|(path, _)| path)
            .collect::<Vec<_>>(),
        ["Projects/Alpha/a.md"]
    );
    assert_eq!(
        vault
            .sync_write("Personal/new.md", b"x", None)
            .unwrap_err()
            .code(),
        "out_of_scope"
    );
    assert_eq!(
        vault
            .sync_delete("Personal/diary.md", revision(b"private"))
            .unwrap_err()
            .code(),
        "out_of_scope"
    );
}

#[test]
fn later_scans_see_edits_that_keep_size_and_modification_time() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("pump.png"), b"\x89PNG-one").unwrap();
    fs::write(root.path().join("note.md"), "# Note\n").unwrap();
    let vault = Vault::open(root.path()).unwrap();
    let first = vault.sync_list().unwrap();
    assert_eq!(first[1], ("pump.png".to_owned(), revision(b"\x89PNG-one")));
    // Unchanged files keep their revision from the cache.
    assert_eq!(vault.sync_list().unwrap(), first);

    // Same size, and the modification time set back: the change time (and
    // on other systems the size or time of most edits) still shows it.
    let path = root.path().join("pump.png");
    let modified = fs::metadata(&path).unwrap().modified().unwrap();
    fs::write(&path, b"\x89PNG-two").unwrap();
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    let second = vault.sync_list().unwrap();
    assert_eq!(second[1], ("pump.png".to_owned(), revision(b"\x89PNG-two")));

    // A view of the vault shares the cache, and removed files leave it.
    fs::remove_file(root.path().join("note.md")).unwrap();
    let view = vault.view().unwrap();
    assert_eq!(view.sync_list().unwrap(), [second[1].clone()]);
}

#[test]
fn a_size_limited_scan_lists_large_files_apart_without_reading_them() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("Media")).unwrap();
    fs::write(root.path().join("Note.md"), "# Note\n").unwrap();
    fs::write(root.path().join("Media/clip.mp4"), vec![7u8; 4096]).unwrap();
    let vault = Vault::open(root.path()).unwrap();

    let listing = vault.sync_scan(Some(1024)).unwrap();
    assert_eq!(
        listing.files,
        vec![("Note.md".to_owned(), revision(b"# Note\n"))]
    );
    assert_eq!(listing.oversized, vec![("Media/clip.mp4".to_owned(), 4096)]);
    // Without a limit, and once the file is small again, it is listed.
    assert_eq!(vault.sync_scan(None).unwrap().files.len(), 2);
    #[cfg(unix)]
    {
        // An unreadable large file does not fail the limited scan: it is
        // never opened.
        use std::os::unix::fs::PermissionsExt;
        let clip = root.path().join("Media/clip.mp4");
        fs::set_permissions(&clip, fs::Permissions::from_mode(0o000)).unwrap();
        if fs::read(&clip).is_err() {
            assert_eq!(vault.sync_scan(Some(1024)).unwrap().oversized.len(), 1);
        }
        fs::set_permissions(&clip, fs::Permissions::from_mode(0o644)).unwrap();
    }
    fs::write(root.path().join("Media/clip.mp4"), b"small").unwrap();
    let listing = vault.sync_scan(Some(1024)).unwrap();
    assert!(listing.oversized.is_empty());
    assert_eq!(listing.files.len(), 2);
}

/// A note one device moved to the trash while another edited it: sync writes
/// the edit there. Refusing it stopped sync on that device for good.
#[test]
fn a_synced_edit_reaches_a_note_in_the_trash() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join(".trash")).unwrap();
    std::fs::write(dir.path().join(".trash/Note.md"), "one\n").unwrap();
    let vault = pkm_vault_fs::Vault::open(dir.path()).unwrap();
    let old = pkm_core::Revision::of(b"one\n");
    vault
        .sync_write(".trash/Note.md", "two é\n".as_bytes(), Some(old))
        .unwrap();
    assert_eq!(
        vault.sync_read(".trash/Note.md").unwrap(),
        "two é\n".as_bytes()
    );
    // Still only over the text it was made for, and still no note of the app.
    assert!(vault.sync_write(".trash/Note.md", b"x", Some(old)).is_err());
    assert!(vault.read_note(".trash/Note.md").is_err());
}

/// On a phone the app and its sync service are two processes on one notebook.
/// Whatever sync deletes, replaces or moves waits for a save that the other one
/// is in the middle of, and then sees what it wrote.
#[cfg(unix)]
#[test]
fn sync_waits_for_a_save_in_another_process() {
    let app = tempfile::tempdir().unwrap();
    let root = pkm_vault_fs::vault_path(app.path(), "Notes").unwrap();
    fs::create_dir_all(&root).unwrap();
    let id = "0123456789abcdef";
    let vault = pkm_vault_fs::open_app_vault(&root, app.path(), id).unwrap();
    // The first write makes the lock file.
    vault.sync_write("First.md", b"first\n", None).unwrap();
    let state = pkm_vault_fs::batch_state_dir(app.path(), id).unwrap();
    let locks: Vec<_> = fs::read_dir(state)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ending| ending == "lock"))
        .collect();
    assert_eq!(locks.len(), 1, "{locks:?}");

    type Work = fn(&Vault, &str, pkm_core::Revision) -> Result<(), pkm_vault_fs::VaultError>;
    let works: [(&str, Work); 3] = [
        ("Deleted.md", |vault, path, was| {
            vault.sync_delete(path, was)
        }),
        ("Replaced.canvas", |vault, path, was| {
            vault.sync_write(path, b"from elsewhere", Some(was))
        }),
        ("Moved.md", |vault, path, was| {
            vault.sync_rename(path, "Elsewhere.md", was)
        }),
    ];
    for (path, work) in works {
        fs::write(root.join(path), "before").unwrap();
        // A lock of its own, as another process has it.
        let other = fs::File::options().write(true).open(&locks[0]).unwrap();
        pkm_vault_fs::file_lock::lock(&other).unwrap();
        std::thread::scope(|scope| {
            let working = scope.spawn(|| work(&vault, path, revision(b"before")));
            std::thread::sleep(std::time::Duration::from_millis(300));
            fs::write(root.join(path), "saved just now").unwrap();
            drop(other);
            assert!(working.join().unwrap().is_err(), "{path}");
        });
        assert_eq!(
            fs::read_to_string(root.join(path)).unwrap(),
            "saved just now",
            "{path}"
        );
    }
}
