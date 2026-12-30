//! Daily backups and the way back from them and from an export: byte-exact
//! round trips, notebooks that share a folder and leave each other's backups
//! alone, and ZIPs that are damaged, hostile or packed by other programs.
//! All vaults here are synthetic.

use std::{collections::BTreeMap, fs, io::Cursor, io::ErrorKind, io::Write, path::Path};

use pkm_vault_fs::{
    BACKUP_PREFIX, BackupReport, ExportProgress, Notebook, check_archive, create_backup,
    export_vault, list_backups, prune_backups, restore_archive,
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

const DAY: i64 = 86_400_000;
const WORK: Notebook<'_> = Notebook {
    name: "Práce / 2026",
    id: "0123456789abcdef",
};

fn quiet(_: &ExportProgress) -> bool {
    true
}

fn backup(folder: &Path, vault: &Path, notebook: Notebook<'_>, now: i64) -> BackupReport {
    create_backup(vault, folder, notebook, false, 14, now, &mut quiet).unwrap()
}

fn restore(zip: &[u8], parent: &Path, name: &str) -> std::io::Result<pkm_vault_fs::Restored> {
    restore_archive(&mut Cursor::new(zip), parent, name, &mut quiet)
}

/// Non-ASCII names, CRLF, binary files, an empty folder and hidden settings.
fn make_vault(root: &Path) {
    put(
        &root.join("Poznámka — červenec.md"),
        "první řádek\r\ndruhý řádek\r\n".as_bytes(),
    );
    put(
        &root.join("Přílohy/obrázek 🔒.png"),
        &[0x89, 0x50, 0x4e, 0x47, 0, 0x0d, 0x0a, 0x1a],
    );
    put(
        &root.join("build/Dům.md"),
        b"a folder called build with notes\n",
    );
    put(&root.join("empty.md"), b"");
    put(
        &root.join(".frostflake/settings.json"),
        b"{\"theme\":\"dark\"}\n",
    );
    put(&root.join(".trash/deleted.md"), b"deleted bytes\n");
    fs::create_dir_all(root.join("Nothing yet")).unwrap();
}

/// A ZIP as another program writes it: name, bytes, packed or not, mode.
fn zip_of(files: &[(&str, &[u8], bool, u32)]) -> Vec<u8> {
    let (mut out, mut list) = (Vec::new(), Vec::new());
    for (name, bytes, packed, mode) in files {
        let data = if *packed {
            let mut to =
                flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::best());
            to.write_all(bytes).unwrap();
            to.finish().unwrap()
        } else {
            bytes.to_vec()
        };
        let offset = out.len() as u32;
        let mut same = vec![
            20,
            0,
            0,
            8,
            if *packed { 8 } else { 0 },
            0,
            0,
            0,
            0x21,
            0x50,
        ];
        same.extend(crc32fast::hash(bytes).to_le_bytes());
        same.extend((data.len() as u32).to_le_bytes());
        same.extend((bytes.len() as u32).to_le_bytes());
        same.extend((name.len() as u16).to_le_bytes());
        same.extend([0, 0]);
        out.extend(b"PK\x03\x04");
        out.extend(&same);
        out.extend(name.as_bytes());
        out.extend(data);
        list.extend(b"PK\x01\x02\x14\x03");
        list.extend(&same);
        list.extend([0; 6]);
        list.extend((mode << 16).to_le_bytes());
        list.extend(offset.to_le_bytes());
        list.extend(name.as_bytes());
    }
    let at = out.len() as u32;
    out.extend(&list);
    out.extend(b"PK\x05\x06\0\0\0\0");
    out.extend((files.len() as u16).to_le_bytes());
    out.extend((files.len() as u16).to_le_bytes());
    out.extend((list.len() as u32).to_le_bytes());
    out.extend(at.to_le_bytes());
    out.extend([0, 0]);
    out
}

#[test]
fn a_backup_and_an_export_come_back_byte_for_byte() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    make_vault(&vault);
    let changed = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_001);
    fs::File::options()
        .write(true)
        .open(vault.join("empty.md"))
        .unwrap()
        .set_modified(changed)
        .unwrap();
    let before = tree(&vault);
    let folder = dir.path().join("backups");
    let report = backup(&folder, &vault, WORK, NOW);
    assert_eq!(
        report.name,
        format!("{BACKUP_PREFIX}Práce-2026-01234567-2026-12-15.zip")
    );
    let export = dir.path().join("Export.zip");
    export_vault(&vault, &export, true, &mut quiet).unwrap();

    let mut without_trash = before.clone();
    without_trash.remove(".trash/deleted.md");
    let parent = dir.path().join("restored");
    for (zip, expected) in [
        (folder.join(&report.name), &without_trash),
        (export, &before),
    ] {
        let zip = fs::read(zip).unwrap();
        let info = check_archive(&mut Cursor::new(&zip), &mut quiet).unwrap();
        assert_eq!((info.files, info.notes), (expected.len(), 3));
        assert!(info.newest > 1_700_000_001);
        let back = restore(&zip, &parent, "Work").unwrap();
        assert_eq!(&tree(&back.path), expected);
        assert!(back.left_out.is_empty());
        assert!(back.path.join("Nothing yet").is_dir());
        assert_eq!(
            fs::metadata(back.path.join("empty.md"))
                .unwrap()
                .modified()
                .unwrap(),
            changed
        );
    }
    // The second one did not touch the first.
    assert_eq!(tree(&parent.join("Work")), without_trash);
    assert_eq!(tree(&parent.join("Work 2")), before);
    assert_eq!(fs::read_dir(&parent).unwrap().count(), 2);
    assert_eq!(tree(&vault), before);
}

#[test]
fn a_backup_leaves_out_only_what_programs_make_again() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    make_vault(&vault);
    put(&vault.join(".git/config"), b"[core]\n");
    put(&vault.join("app/node_modules/x/index.js"), b"x");
    put(
        &vault.join("app/target/CACHEDIR.TAG"),
        b"Signature: 8a477f597d28d172789f06886806bc55",
    );
    put(&vault.join("app/target/debug/app"), b"built");
    put(&vault.join("target/Goals.md"), b"notes about a target\n");
    let report = backup(&dir.path().join("backups"), &vault, WORK, NOW);
    let zip = fs::read(dir.path().join("backups").join(report.name)).unwrap();
    let back = tree(&restore(&zip, dir.path(), "back").unwrap().path);
    assert!(back.contains_key("target/Goals.md") && back.contains_key("build/Dům.md"));
    assert!(
        !back
            .keys()
            .any(|name| name.starts_with(".git") || name.starts_with("app"))
    );
}

#[test]
fn notebooks_in_one_folder_never_take_each_others_backups() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    put(&vault.join("a.md"), b"a");
    let folder = dir.path().join("backups");
    let other = Notebook {
        id: "fedcba9876543210",
        ..WORK
    };
    put(&folder.join("holiday.zip"), b"mine");
    // From before the name told the notebook: whose it is cannot be known.
    put(
        &folder.join(format!("{BACKUP_PREFIX}2026-12-01.zip")),
        b"old",
    );
    let first = backup(&folder, &vault, other, NOW);
    for day in 1..=12 {
        backup(&folder, &vault, WORK, NOW + day * DAY);
    }
    let twice = backup(&folder, &vault, WORK, NOW + 12 * DAY);
    assert!(twice.name.ends_with("2026-12-27-1.zip"));

    let pruned = prune_backups(&folder, WORK, 2).unwrap();
    assert_eq!(pruned.len(), 11);
    let left: Vec<_> = list_backups(&folder, WORK.id).unwrap();
    assert_eq!(left.len(), 2);
    assert_eq!(
        left[1].name, twice.name,
        "the second one of a day is the newer"
    );
    assert_eq!(prune_backups(&folder, WORK, 0).unwrap().len(), 1);
    assert!(folder.join(&twice.name).exists(), "the newest always stays");
    assert_eq!(list_backups(&folder, other.id).unwrap()[0].name, first.name);
    assert!(folder.join("holiday.zip").exists());
    assert!(
        folder
            .join(format!("{BACKUP_PREFIX}2026-12-01.zip"))
            .exists()
    );
}

#[test]
fn a_damaged_archive_is_refused_and_leaves_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    make_vault(&vault);
    let report = backup(&dir.path().join("backups"), &vault, WORK, NOW);
    let whole = fs::read(dir.path().join("backups").join(report.name)).unwrap();
    let parent = dir.path().join("restored");
    let at = whole
        .windows(5)
        .position(|part| part == b"druh\xc3")
        .unwrap();
    let mut flipped = whole.clone();
    flipped[at] ^= 0x40;
    let mut cases = vec![flipped, b"no archive".to_vec(), Vec::new()];
    // Cut off anywhere: a copy that did not finish.
    cases.extend((1..20).map(|part| whole[..whole.len() * part / 20].to_vec()));
    cases.push(whole[..whole.len() - 1].to_vec());
    for case in cases {
        let error = check_archive(&mut Cursor::new(&case), &mut quiet).unwrap_err();
        assert_eq!(error.kind(), ErrorKind::InvalidData);
        assert_eq!(
            restore(&case, &parent, "back").unwrap_err().kind(),
            ErrorKind::InvalidData
        );
        assert!(!parent.exists() || fs::read_dir(&parent).unwrap().next().is_none());
    }
}

#[test]
fn an_archive_never_writes_outside_its_folder() {
    let dir = tempfile::tempdir().unwrap();
    for name in [
        "../out.md",
        "a/../../out.md",
        "/out.md",
        "a//b.md",
        "./a.md",
        "",
    ] {
        let zip = zip_of(&[
            ("ok.md", b"ok", false, 0o100_644),
            (name, b"bad", false, 0o100_644),
        ]);
        assert!(
            restore(&zip, &dir.path().join("in"), "back").is_err(),
            "{name:?}"
        );
    }
    assert!(!dir.path().join("out.md").exists());
    for name in ["../back", "a/b", "", "  "] {
        let zip = zip_of(&[("ok.md", b"ok", false, 0o100_644)]);
        assert!(
            restore(&zip, &dir.path().join("in"), name).is_err(),
            "{name:?}"
        );
    }
    // A link could lead a later file out of the folder.
    let link = zip_of(&[
        ("way", b"../..", false, 0o120_777),
        ("way/out.md", b"x", false, 0o100_644),
    ]);
    let back = restore(&link, &dir.path().join("in"), "back").unwrap();
    assert_eq!(back.left_out, ["way"]);
    assert_eq!(tree(&back.path).len(), 1);
    assert!(!dir.path().join("out.md").exists());
}

#[test]
fn an_archive_packed_again_by_another_program_works() {
    let dir = tempfile::tempdir().unwrap();
    let long = "the same line again\n".repeat(50_000);
    let zip = zip_of(&[
        ("Notes/", b"", false, 0o040_755),
        ("Notes/Dům.md", long.as_bytes(), true, 0o100_644),
        ("a.md", b"plain", false, 0o100_644),
    ]);
    let back = restore(&zip, dir.path(), "back").unwrap();
    assert_eq!(tree(&back.path)["Notes/Dům.md"], long.as_bytes());
    // One that says less than it unpacks to is stopped there.
    let mut lies = zip;
    let size = (long.len() as u32).to_le_bytes();
    while let Some(at) = lies.windows(4).position(|part| part == size) {
        lies[at..at + 4].copy_from_slice(&9_u32.to_le_bytes());
    }
    assert!(restore(&lies, dir.path(), "lies").is_err());
    assert!(!dir.path().join("lies").exists());
}

#[test]
fn a_backup_with_the_earlier_list_still_comes_back() {
    let dir = tempfile::tempdir().unwrap();
    let list = |text: &[u8]| {
        use sha2::Digest;
        format!(
            r#"{{"schema":1,"created_at":"2026-12-15T12:00:00Z","entries":[{{"path":"a.md","size":{},"sha256":"{:x}"}}],"total_bytes":{}}}"#,
            text.len(),
            sha2::Sha256::digest(text),
            text.len()
        )
    };
    let zip = |list: &str| {
        zip_of(&[
            ("frostflake-manifest.json", list.as_bytes(), false, 0),
            ("a.md", b"note", false, 0),
        ])
    };
    let back = restore(&zip(&list(b"note")), dir.path(), "back").unwrap();
    assert_eq!(
        tree(&back.path),
        BTreeMap::from([("a.md".to_owned(), b"note".to_vec())])
    );
    assert!(restore(&zip(&list(b"else")), dir.path(), "else").is_err());
}

#[test]
fn a_stopped_restore_takes_its_folder_away() {
    let dir = tempfile::tempdir().unwrap();
    let zip = zip_of(&[("a.md", b"a", false, 0), ("b.md", b"b", false, 0)]);
    let mut stop = |now: &ExportProgress| now.files < 1;
    let error = restore_archive(&mut Cursor::new(&zip), dir.path(), "back", &mut stop).unwrap_err();
    assert_eq!(error.kind(), ErrorKind::Interrupted);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}
