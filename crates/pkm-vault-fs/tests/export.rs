//! "Export my vault": every file, byte for byte, in an archive other
//! programs read, that never replaces or removes anything.

use std::{collections::BTreeMap, fs, path::Path};

use pkm_vault_fs::{
    ExportProgress, Notebook, create_backup, export_vault, list_backups, prune_backups,
};

fn put(root: &Path, path: &str, bytes: &[u8]) {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, bytes).unwrap();
}

fn quiet(_: &ExportProgress) -> bool {
    true
}

/// The files of an export by a reader of its own: each central entry's name
/// and stored bytes. (Python's `zipfile` and `unzip` are run by hand, see
/// `docs/verification.md`.)
fn read(zip: &Path) -> BTreeMap<String, Vec<u8>> {
    let bytes = fs::read(zip).unwrap();
    let short = |at: usize| u16::from_le_bytes(bytes[at..at + 2].try_into().unwrap()) as usize;
    let long = |at: usize| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
    let end = bytes.len() - 22;
    let mut at = long(end + 16);
    let mut files = BTreeMap::new();
    for _ in 0..short(end + 10) {
        assert_eq!(long(at), 0x0201_4b50);
        let (size, name, extra) = (long(at + 24), short(at + 28), short(at + 30));
        let local = long(at + 42);
        let start = local + 30 + short(local + 26) + short(local + 28);
        files.insert(
            String::from_utf8(bytes[at + 46..at + 46 + name].to_vec()).unwrap(),
            bytes[start..start + size].to_vec(),
        );
        at += 46 + name + extra;
    }
    files
}

const FILES: [(&str, &[u8]); 9] = [
    ("Poznámka — červenec.md", "první\r\ndruhá\r\n".as_bytes()),
    ("Přílohy/obrázek 🔒.png", &[0x89, 0x50, 0, 0x0d, 0x0a, 0xff]),
    ("build/kept.md", b"the daily backup skips this folder"),
    ("Projects/dist/also kept.md", b"and this one"),
    ("node_modules/x/index.js", b"and this"),
    ("target/debug/out", b"and this"),
    (".git/config", b"and this"),
    (".frostflake/settings.json", b"{}\n"),
    ("frostflake-manifest.json", b"the user's own file"),
];

#[test]
fn every_file_is_in_the_export_and_trash_only_when_asked() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    for (path, bytes) in FILES {
        put(&vault, path, bytes);
    }
    put(&vault, ".trash/gone.md", b"deleted");
    put(&vault, ".trash-meta/gone.md.json", b"{}");
    put(&vault, "Notes/.trash/not the app's.md", b"kept");
    put(&vault, ".pkm-staging-1.tmp", b"half a save");
    fs::create_dir_all(vault.join("Empty")).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(dir.path(), vault.join("outside")).unwrap();

    let mut expected: BTreeMap<String, Vec<u8>> = FILES
        .iter()
        .map(|(path, bytes)| ((*path).to_owned(), bytes.to_vec()))
        .collect();
    expected.insert("Notes/.trash/not the app's.md".into(), b"kept".to_vec());
    expected.insert("Empty/".into(), Vec::new());

    let plain = dir.path().join("Vault.zip");
    let report = export_vault(&vault, &plain, false, &mut quiet).unwrap();
    assert_eq!(read(&plain), expected);
    assert_eq!((report.files, report.temporary), (10, 1));
    assert_eq!(report.links, usize::from(cfg!(unix)));
    assert_eq!(report.size, fs::metadata(&plain).unwrap().len());

    let with_trash = dir.path().join("Vault with Trash.zip");
    export_vault(&vault, &with_trash, true, &mut quiet).unwrap();
    expected.insert(".trash/gone.md".into(), b"deleted".to_vec());
    expected.insert(".trash-meta/gone.md.json".into(), b"{}".to_vec());
    assert_eq!(read(&with_trash), expected);
}

#[test]
fn an_export_replaces_nothing_and_prunes_no_backup() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    put(&vault, "a.md", b"a");
    let folder = dir.path().join("backups");
    let notebook = Notebook {
        name: "Vault",
        id: "0123456789abcdef",
    };
    for day in 0..3 {
        let now = 1_797_336_000_000 + day * 86_400_000;
        create_backup(&vault, &folder, notebook, false, 14, now, &mut quiet).unwrap();
    }
    let before = list_backups(&folder, notebook.id).unwrap();
    assert_eq!(before.len(), 3);

    let target = folder.join("Vault 2026-12-26.zip");
    export_vault(&vault, &target, false, &mut quiet).unwrap();
    assert_eq!(list_backups(&folder, notebook.id).unwrap(), before);
    // Nor does the daily backup ever count an export as one of its own.
    prune_backups(&folder, notebook, 1, "").unwrap();
    assert!(target.exists());

    let written = fs::read(&target).unwrap();
    put(&vault, "b.md", b"b");
    let error = export_vault(&vault, &target, false, &mut quiet).unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists);
    assert_eq!(fs::read(&target).unwrap(), written);
}

#[test]
fn an_export_that_is_stopped_or_refused_leaves_nothing_behind() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    put(&vault, "a.md", b"a");
    let folder = dir.path().join("out");
    fs::create_dir_all(&folder).unwrap();

    let error = export_vault(&vault, &folder.join("x.zip"), false, &mut |_| false).unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::Interrupted);
    // Stopped while it is being read back, too.
    let error = export_vault(&vault, &folder.join("x.zip"), false, &mut |state| {
        !state.checking
    })
    .unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::Interrupted);
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);

    let error = export_vault(&vault, &vault.join("x.zip"), false, &mut quiet).unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
    assert_eq!(fs::read_dir(&vault).unwrap().count(), 1);
}

#[test]
fn a_file_renamed_during_the_export_is_not_missing() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    put(&vault, "a.md", b"first");
    put(&vault, "b.md", b"second");
    let target = dir.path().join("Vault.zip");
    let mut renamed = false;
    export_vault(&vault, &target, false, &mut |state| {
        if state.files == 1 && !renamed {
            renamed = true;
            fs::rename(vault.join("b.md"), vault.join("aa.md")).unwrap();
        }
        true
    })
    .unwrap();
    assert_eq!(
        read(&target),
        BTreeMap::from([
            ("a.md".to_owned(), b"first".to_vec()),
            ("aa.md".to_owned(), b"second".to_vec()),
        ])
    );
}
