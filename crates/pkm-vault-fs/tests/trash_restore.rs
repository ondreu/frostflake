//! Trash restore on a synthetic vault: a directory occupying the original
//! path is taken just like a file, so restore uses the next free number and
//! never touches the directory's contents.

use std::fs;

use pkm_vault_fs::Vault;

fn vault_with_trashed_note() -> (tempfile::TempDir, Vault) {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join(".trash")).unwrap();
    fs::write(root.path().join(".trash/Plan.md"), b"# Plan\n").unwrap();
    let vault = Vault::open(root.path()).unwrap();
    (root, vault)
}

#[test]
fn restore_uses_a_numbered_name_when_a_directory_holds_the_original_path() {
    let (root, vault) = vault_with_trashed_note();
    // A folder called Note.md can be created in an Obsidian vault (for
    // example a note with attachments). It is not a file, so the old
    // snapshot missed it and the rename failed against the directory.
    fs::create_dir_all(root.path().join("Plan.md")).unwrap();
    fs::write(root.path().join("Plan.md/keep.txt"), b"keep\n").unwrap();

    let receipt = vault.restore_from_trash(".trash/Plan.md").unwrap();
    assert_eq!(receipt.original_path, "Plan.md");
    assert!(
        receipt.taken,
        "a directory at the original path must count as taken"
    );
    assert_eq!(receipt.path, "Plan (2).md");
    assert_eq!(
        fs::read(root.path().join("Plan (2).md")).unwrap(),
        b"# Plan\n"
    );
    assert_eq!(
        fs::read(root.path().join("Plan.md/keep.txt")).unwrap(),
        b"keep\n",
        "the occupying directory must not be changed"
    );
    assert!(!root.path().join(".trash/Plan.md").exists());
}

#[test]
fn restore_still_uses_the_original_path_when_only_files_are_in_the_way() {
    let (root, vault) = vault_with_trashed_note();
    fs::write(root.path().join("Other.md"), b"other\n").unwrap();

    let receipt = vault.restore_from_trash(".trash/Plan.md").unwrap();
    assert!(!receipt.taken);
    assert_eq!(receipt.path, "Plan.md");
    assert_eq!(fs::read(root.path().join("Plan.md")).unwrap(), b"# Plan\n");
}

#[test]
fn nothing_outside_the_trash_is_deleted_or_moved_through_it() {
    let (root, vault) = vault_with_trashed_note();
    fs::create_dir_all(root.path().join("Notes")).unwrap();
    fs::write(root.path().join("Notes/Keep.md"), b"keep\n").unwrap();
    for path in [
        ".trash/../Notes/Keep.md",
        ".trash/x/../../Notes/Keep.md",
        ".trash/./../Notes/Keep.md",
    ] {
        assert!(vault.delete_forever(path).is_err(), "{path}");
        assert!(vault.restore_from_trash(path).is_err(), "{path}");
        assert!(vault.trash_revision(path).is_err(), "{path}");
    }
    assert_eq!(
        fs::read(root.path().join("Notes/Keep.md")).unwrap(),
        b"keep\n"
    );
    assert!(root.path().join(".trash/Plan.md").is_file());
}

#[test]
fn a_sidecar_cannot_send_a_restored_file_out_of_the_vault() {
    // Without the usual leading dot, which is refused for its own reason.
    let outside = tempfile::Builder::new().prefix("away").tempdir().unwrap();
    let away = outside.path().join("away.md");
    for original in [
        away.to_str().unwrap().to_owned(),
        "../away.md".to_owned(),
        "Notes/../../away.md".to_owned(),
    ] {
        let (root, vault) = vault_with_trashed_note();
        fs::create_dir_all(root.path().join(".trash-meta")).unwrap();
        fs::write(
            root.path().join(".trash-meta/Plan.md.json"),
            serde_json::json!({ "original_path": original, "deleted_at_ms": 1 }).to_string(),
        )
        .unwrap();
        let receipt = vault.restore_from_trash(".trash/Plan.md").unwrap();
        assert_eq!(receipt.path, "Plan.md", "{original}");
        assert!(root.path().join("Plan.md").is_file());
        assert!(!away.exists());
    }
}

#[cfg(unix)]
#[test]
fn a_link_in_the_trash_or_on_the_way_back_is_not_followed() {
    use std::os::unix::fs::symlink;
    let outside = tempfile::tempdir().unwrap();
    let secret = outside.path().join("Secret.md");
    fs::write(&secret, b"secret\n").unwrap();
    let (root, vault) = vault_with_trashed_note();
    symlink(outside.path(), root.path().join(".trash/Sub")).unwrap();
    symlink(&secret, root.path().join(".trash/Link.md")).unwrap();
    for path in [".trash/Sub/Secret.md", ".trash/Link.md"] {
        assert!(vault.delete_forever(path).is_err(), "{path}");
        assert!(vault.restore_from_trash(path).is_err(), "{path}");
        assert!(vault.trash_revision(path).is_err(), "{path}");
    }
    assert_eq!(fs::read(&secret).unwrap(), b"secret\n");

    // The folder a note came from is a link now: the note stays in the trash.
    fs::create_dir_all(root.path().join(".trash/Away")).unwrap();
    fs::write(root.path().join(".trash/Away/Note.md"), b"note\n").unwrap();
    symlink(outside.path(), root.path().join("Away")).unwrap();
    assert!(vault.restore_from_trash(".trash/Away/Note.md").is_err());
    assert!(!outside.path().join("Note.md").exists());
    assert_eq!(
        fs::read(root.path().join(".trash/Away/Note.md")).unwrap(),
        b"note\n"
    );
}

#[test]
fn a_note_goes_back_into_folders_that_are_gone() {
    let (root, vault) = vault_with_trashed_note();
    fs::create_dir_all(root.path().join(".trash/A/B")).unwrap();
    fs::write(root.path().join(".trash/A/B/Note.md"), b"note\n").unwrap();
    let receipt = vault.restore_from_trash(".trash/A/B/Note.md").unwrap();
    assert_eq!(receipt.path, "A/B/Note.md");
    assert_eq!(
        fs::read(root.path().join("A/B/Note.md")).unwrap(),
        b"note\n"
    );
}
