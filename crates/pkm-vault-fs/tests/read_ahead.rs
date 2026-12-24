//! The first scan of a large vault reads it on several threads; what it
//! answers must be what one thread would have answered.

use std::fs;

use pkm_vault_fs::Vault;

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
    let (full, links_only) = pkm_vault_fs::fill_counts_for_tests();
    assert_eq!(
        (full, links_only),
        (0, 0),
        "the scan itself read notes that several threads should have read"
    );

    fs::write(
        root.path().join("F0/Sub 0/Note 0.md"),
        "- [ ] One\n- [ ] Two\n",
    )
    .unwrap();
    assert_eq!(vault.index_tasks(None).unwrap().len(), 2501);
}
