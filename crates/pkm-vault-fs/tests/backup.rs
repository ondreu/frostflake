//! Daily ZIP backups: byte-exact round trips, manifest fidelity, retention
//! that never touches the user's files, and a hard refusal of corrupt ZIPs.
//! All vaults here are synthetic.

use std::{collections::BTreeMap, fs, path::Path};

use pkm_vault_fs::{
    BACKUP_PREFIX, BackupOptions, BackupReport, create_backup, preview_backup, prune_backups,
    restore_backup,
};

/// Fixed timestamp: 2026-12-15 12:00:00 UTC.
const NOW: i64 = 1_797_336_000_000;

fn put(path: &Path, bytes: &[u8]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, bytes).unwrap();
}

fn tree(root: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut files = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(&dir).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            let name = path
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let meta = fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() {
                stack.push(path);
            } else if meta.is_file() {
                files.insert(name, fs::read(&path).unwrap());
            }
        }
    }
    files
}

/// A vault with non-ASCII names, CRLF bytes, binary attachments and the
/// config that must survive a backup, plus data that must not.
fn make_vault(root: &Path) -> (BTreeMap<String, Vec<u8>>, BTreeMap<String, Vec<u8>>) {
    put(
        &root.join("Poznámka — červenec.md"),
        "první řádek\r\ndruhý řádek\r\n".as_bytes(),
    );
    put(
        &root.join("Přílohy/obrázek 🔒.png"),
        &[0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d, 0x0a, 0x1a],
    );
    put(&root.join("Desky/Plán.base"), b"{\"views\":[]}\n");
    put(&root.join("Desky/Mapa.canvas"), b"{\"nodes\":[]}\n");
    put(
        &root.join("Desky/Kresba.excalidraw"),
        b"{\"elements\":[]}\n",
    );
    put(
        &root.join(".frostflake/settings.json"),
        b"{\"theme\":\"dark\"}\n",
    );
    put(&root.join(".git/config"), b"[remote \"origin\"]\n");
    put(&root.join("target/debug/pkm-desktop"), b"build output\n");
    put(&root.join(".trash/deleted.md"), b"deleted bytes\n");
    let all = tree(root);
    let mut expected = all.clone();
    expected.remove(".git/config");
    expected.remove("target/debug/pkm-desktop");
    expected.remove(".trash/deleted.md");
    (all, expected)
}

fn backup(dir: &Path, vault: &Path, now: i64, options: &BackupOptions) -> BackupReport {
    create_backup(vault, &dir.join("backups"), options, now).unwrap()
}

#[test]
fn backup_round_trip_is_byte_exact_for_unicode_crlf_and_binary() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    let (before, expected) = make_vault(&vault);
    fs::create_dir_all(dir.path().join("backups")).unwrap();

    let report = backup(dir.path(), &vault, NOW, &BackupOptions::default());
    assert!(report.verified, "a backup is only done after verification");
    assert!(
        report.name.starts_with(BACKUP_PREFIX),
        "generic, secret-free name"
    );
    assert!(!report.name.contains("vault"), "no vault path in name");

    let zip = dir.path().join("backups").join(&report.name);
    let preview = preview_backup(&zip).unwrap();
    let listed: BTreeMap<&str, (&u64, &str)> = preview
        .manifest
        .entries
        .iter()
        .map(|e| (e.path.as_str(), (&e.size, e.sha256.as_str())))
        .collect();
    for (path, bytes) in &expected {
        use sha2::Digest;
        let hash = format!("{:x}", sha2::Sha256::digest(bytes));
        assert_eq!(
            listed.get(path.as_str()).map(|v| *v.0),
            Some(bytes.len() as u64)
        );
        assert_eq!(listed.get(path.as_str()).map(|v| v.1), Some(hash.as_str()));
    }
    assert_eq!(listed.len(), expected.len(), "exactly the expected files");
    assert_eq!(report.entries, expected.len());

    let parent = dir.path().join("restore-parent");
    fs::create_dir_all(&parent).unwrap();
    let restored = restore_backup(&zip, &parent).unwrap();
    assert_ne!(restored, vault, "restore never targets the source vault");
    assert_eq!(
        tree(&restored),
        expected,
        "every byte survives the round trip"
    );
    assert_eq!(tree(&vault), before, "backup never modifies the vault");
}

#[test]
fn retention_deletes_only_our_own_zips_and_keeps_the_newest() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    make_vault(&vault);
    let folder = dir.path().join("backups");
    fs::create_dir_all(&folder).unwrap();
    put(&folder.join("my-holiday.zip"), b"user archive\n");
    put(&folder.join("notes.txt"), b"user note\n");

    let day = 86_400_000_i64;
    for offset in [0, 1, 2, 3] {
        backup(
            dir.path(),
            &vault,
            NOW - offset * day,
            &BackupOptions::default(),
        );
    }
    let before_user = (
        fs::read(folder.join("my-holiday.zip")).unwrap(),
        fs::read(folder.join("notes.txt")).unwrap(),
    );
    let pruned = prune_backups(&folder, 2).unwrap();
    assert_eq!(pruned.len(), 2, "only the two oldest of ours go");

    let kept: Vec<_> = fs::read_dir(&folder)
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().starts_with(BACKUP_PREFIX))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(kept.len(), 2, "retention count is respected");
    assert!(
        kept.iter()
            .any(|n| n == &format!("{BACKUP_PREFIX}2026-12-15.zip")),
        "the newest stays"
    );
    assert_eq!(
        (
            fs::read(folder.join("my-holiday.zip")).unwrap(),
            fs::read(folder.join("notes.txt")).unwrap()
        ),
        before_user
    );
    assert_eq!(tree(&vault).len(), 9, "pruning never touches the vault");
}

#[test]
fn pruning_never_deletes_the_newest_backup() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    make_vault(&vault);
    let folder = dir.path().join("backups");
    fs::create_dir_all(&folder).unwrap();
    let report = backup(dir.path(), &vault, NOW, &BackupOptions::default());
    let pruned = prune_backups(&folder, 0).unwrap();
    assert!(pruned.is_empty(), "count zero still keeps one copy");
    assert!(folder.join(&report.name).exists(), "newest backup survives");
}

#[test]
fn corrupted_zip_is_refused_by_preview_and_restore() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    make_vault(&vault);
    let folder = dir.path().join("backups");
    fs::create_dir_all(&folder).unwrap();
    let report = backup(dir.path(), &vault, NOW, &BackupOptions::default());
    let zip = folder.join(&report.name);

    // Flip a byte inside a stored file's data, not in a header.
    let mut bytes = fs::read(&zip).unwrap();
    let needle = b"\r\ndruh";
    let at = bytes
        .windows(needle.len())
        .position(|w| w == needle)
        .unwrap()
        + 2;
    bytes[at] ^= 0x40;
    fs::write(&zip, bytes).unwrap();

    assert!(
        preview_backup(&zip).is_err(),
        "a bad hash or CRC is refused"
    );
    let parent = dir.path().join("restore-parent");
    fs::create_dir_all(&parent).unwrap();
    assert!(
        restore_backup(&zip, &parent).is_err(),
        "corrupt ZIP creates nothing"
    );
    assert_eq!(
        fs::read_dir(&parent).unwrap().count(),
        0,
        "no partial restore"
    );
}

#[test]
fn trash_is_included_only_when_asked() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    make_vault(&vault);
    let folder = dir.path().join("backups");
    fs::create_dir_all(&folder).unwrap();
    let plain = backup(dir.path(), &vault, NOW, &BackupOptions::default());
    let with_trash = backup(
        dir.path(),
        &vault,
        NOW,
        &BackupOptions {
            include_trash: true,
            keep: 14,
        },
    );
    assert!(
        !preview_backup(&folder.join(&plain.name))
            .unwrap()
            .manifest
            .entries
            .iter()
            .any(|e| e.path.starts_with(".trash/"))
    );
    assert!(
        preview_backup(&folder.join(&with_trash.name))
            .unwrap()
            .manifest
            .entries
            .iter()
            .any(|e| e.path == ".trash/deleted.md")
    );
}
