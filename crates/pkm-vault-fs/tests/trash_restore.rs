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
    assert_eq!(receipt.path, "Plan.md (2).md");
    assert_eq!(
        fs::read(root.path().join("Plan.md (2).md")).unwrap(),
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
