//! The first scan of a large vault reads it on several threads; what it
//! answers must be what one thread would have answered.

use std::fs;

use pkm_vault_fs::{FolderScope, Vault};

fn write(root: &std::path::Path, notes: usize) {
    for index in 0..notes {
        let folder = root.join(format!("F{}/Sub {}", index % 7, index % 3));
        fs::create_dir_all(&folder).unwrap();
        fs::write(
            folder.join(format!("Note {index}.md")),
            format!(
                "---\ntags: [t{}]\n---\n# Note {index}\n\n- [ ] Do {index} 📅 2027-01-{:02}\n\nSee [[Note {}]].\n",
                index % 5,
                index % 28 + 1,
                (index + 1) % notes
            ),
        )
        .unwrap();
    }
}

#[test]
fn a_first_scan_of_many_notes_finds_everything_and_sees_later_edits() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), 2500);
    // Neither may stop or hide the others.
    fs::write(root.path().join("F0/Not text.md"), [0xff, 0xfe, 0x00]).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(root.path().join("F1"), root.path().join("Link")).unwrap();

    let vault = Vault::open(root.path()).unwrap();
    let tasks = vault.index_tasks(None).unwrap();
    assert_eq!(tasks.len(), 2500);
    // A scan that found the notes read says the same as one that read them itself.
    let again = vault.index_tasks(None).unwrap();
    assert_eq!(
        serde_json::to_value(&tasks).unwrap(),
        serde_json::to_value(&again).unwrap()
    );
    assert_eq!(
        pkm_vault_fs::fill_count_for_tests(),
        0,
        "the scan itself read notes that several threads should have read"
    );

    fs::write(
        root.path().join("F0/Sub 0/Note 0.md"),
        "- [ ] One\n- [ ] Two\n",
    )
    .unwrap();
    assert_eq!(vault.index_tasks(None).unwrap().len(), 2501);
}

#[cfg(unix)]
#[test]
fn a_folder_out_of_reach_does_not_stop_a_client_that_may_not_see_it() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    write(root.path(), 21);
    let locked = root.path().join("Locked");
    fs::create_dir(&locked).unwrap();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    if fs::read_dir(&locked).is_ok() {
        return; // The super user reads everything.
    }
    let mut vault = Vault::open(root.path()).unwrap();
    vault
        .set_scopes(Some(FolderScope::new(&["F0"]).unwrap()), None)
        .unwrap();
    let tasks = vault.index_tasks(None);
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(tasks.unwrap().len(), 3);
}
