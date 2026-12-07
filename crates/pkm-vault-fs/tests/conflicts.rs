//! Conflict copies on a synthetic vault: found by name with their
//! revisions, resolved by keeping the note, using the copy, or restoring an
//! orphan copy. The version not kept goes to the visible, synced
//! `Conflicts/Resolved/` folder, never away; stale revisions change
//! nothing, and other files keep every byte.

use std::{fs, path::Path};

use pkm_core::Revision;
use pkm_vault_fs::{FolderScope, Resolution, Vault, VaultError};

const NOTE: &str = "\u{feff}# Plan\r\n\r\nCheck the pump.\r\n";
const COPY: &str = "\u{feff}# Plan\r\n\r\nCheck the valve.\r\n";
const SERVER_COPY: &str = "Daily/Plan (conflict, X13 2026-12-06 14.03).md";
const MESH_COPY: &str = "Daily/Plan (conflict 3f9edc47).md";
const ORPHAN: &str = "Gone (conflict, Phone 2026-12-06 09.00).md";

fn vault() -> (tempfile::TempDir, Vault) {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("Daily")).unwrap();
    fs::write(root.path().join("Daily/Plan.md"), NOTE).unwrap();
    fs::write(root.path().join(SERVER_COPY), COPY).unwrap();
    fs::write(root.path().join(MESH_COPY), "mesh\n").unwrap();
    fs::write(root.path().join("Meeting (conflict resolution).md"), "x\n").unwrap();
    fs::write(root.path().join(ORPHAN), "g\n").unwrap();
    let vault = Vault::open(root.path()).unwrap();
    (root, vault)
}

fn revision(text: impl AsRef<[u8]>) -> Revision {
    Revision::of(text.as_ref())
}

fn walk(root: &Path) -> Vec<(String, Vec<u8>)> {
    let mut files = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                stack.push(path);
            } else {
                let name = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .into_owned();
                files.push((name, fs::read(&path).unwrap()));
            }
        }
    }
    files.sort();
    files
}

#[test]
fn copies_of_both_kinds_are_listed_with_revisions() {
    let (root, vault) = vault();
    // A copy already resolved is not a change to review.
    fs::create_dir_all(root.path().join("Conflicts/Resolved")).unwrap();
    fs::write(
        root.path()
            .join("Conflicts/Resolved/Old (conflict 3f9edc47).md"),
        "o",
    )
    .unwrap();
    let copies = vault.conflict_copies().unwrap();
    let listed: Vec<(&str, &str, bool)> = copies
        .iter()
        .map(|copy| (copy.copy.as_str(), copy.note.as_str(), copy.note_exists))
        .collect();
    assert_eq!(
        listed,
        [
            (MESH_COPY, "Daily/Plan.md", true),
            (SERVER_COPY, "Daily/Plan.md", true),
            (ORPHAN, "Gone.md", false),
        ]
    );
    assert_eq!(copies[1].copy_revision, revision(COPY).to_string());
    assert_eq!(copies[1].note_revision, Some(revision(NOTE).to_string()));
    assert_eq!(copies[2].note_revision, None);
}

#[test]
fn keeping_the_note_moves_the_copy_to_the_resolved_folder() {
    let (root, vault) = vault();
    let receipt = vault
        .resolve_conflict(
            SERVER_COPY,
            revision(COPY),
            Resolution::KeepNote {
                note_revision: Some(revision(NOTE)),
            },
        )
        .unwrap();
    let resolved = "Conflicts/Resolved/Plan (conflict, X13 2026-12-06 14.03).md";
    assert_eq!(receipt.resolved_to.as_deref(), Some(resolved));
    assert_eq!(
        fs::read_to_string(root.path().join("Daily/Plan.md")).unwrap(),
        NOTE
    );
    assert!(!root.path().join(SERVER_COPY).exists());
    assert_eq!(
        fs::read_to_string(root.path().join(resolved)).unwrap(),
        COPY
    );
    assert_eq!(vault.conflict_copies().unwrap().len(), 2);
    // The resolved folder is visible and synced like any other.
    assert!(
        vault
            .sync_list()
            .unwrap()
            .iter()
            .any(|(path, _)| path == resolved)
    );

    // A second copy of the same name takes a free name there.
    fs::write(root.path().join(SERVER_COPY), "again\n").unwrap();
    let again = vault
        .resolve_conflict(
            SERVER_COPY,
            revision("again\n"),
            Resolution::KeepNote {
                note_revision: None,
            },
        )
        .unwrap();
    assert_eq!(
        again.resolved_to.as_deref(),
        Some("Conflicts/Resolved/Plan (conflict, X13 2026-12-06 14.03) (2).md")
    );
    assert_eq!(
        fs::read_to_string(root.path().join(resolved)).unwrap(),
        COPY
    );
}

#[test]
fn using_the_copy_keeps_the_notes_old_version_in_the_resolved_folder() {
    let (root, vault) = vault();
    let receipt = vault
        .resolve_conflict(
            SERVER_COPY,
            revision(COPY),
            Resolution::UseCopy {
                note_revision: revision(NOTE),
            },
        )
        .unwrap();
    assert_eq!(
        fs::read(root.path().join("Daily/Plan.md")).unwrap(),
        COPY.as_bytes()
    );
    assert_eq!(receipt.note_revision, revision(COPY).to_string());
    let resolved = receipt.resolved_to.unwrap();
    assert_eq!(
        fs::read(root.path().join(&resolved)).unwrap(),
        NOTE.as_bytes()
    );
    assert!(!root.path().join(SERVER_COPY).exists());
    assert_eq!(
        fs::read_to_string(root.path().join(MESH_COPY)).unwrap(),
        "mesh\n"
    );
}

#[test]
fn a_binary_copy_is_resolved_as_bytes() {
    let root = tempfile::tempdir().unwrap();
    let (image, copy) = (
        b"\x89PNG\r\n\x1a\n\x00\xff".as_slice(),
        b"\x89PNG\r\n\x1a\n\x01\xfe".as_slice(),
    );
    fs::write(root.path().join("scan.png"), image).unwrap();
    fs::write(root.path().join("scan (conflict 3f9edc47).png"), copy).unwrap();
    let vault = Vault::open(root.path()).unwrap();
    vault
        .resolve_conflict(
            "scan (conflict 3f9edc47).png",
            revision(copy),
            Resolution::UseCopy {
                note_revision: revision(image),
            },
        )
        .unwrap();
    assert_eq!(fs::read(root.path().join("scan.png")).unwrap(), copy);
    assert_eq!(
        fs::read(
            root.path()
                .join("Conflicts/Resolved/scan (conflict 3f9edc47).png")
        )
        .unwrap(),
        image
    );
}

#[test]
fn an_orphan_copy_is_restored_as_its_note() {
    let (root, vault) = vault();
    let receipt = vault
        .resolve_conflict(ORPHAN, revision("g\n"), Resolution::RestoreNote)
        .unwrap();
    assert_eq!(receipt.resolved_to, None);
    assert_eq!(
        fs::read_to_string(root.path().join("Gone.md")).unwrap(),
        "g\n"
    );
    assert!(!root.path().join(ORPHAN).exists());
    // Restoring over an existing note is refused.
    assert!(
        vault
            .resolve_conflict(SERVER_COPY, revision(COPY), Resolution::RestoreNote)
            .is_err()
    );
    assert_eq!(
        fs::read_to_string(root.path().join("Daily/Plan.md")).unwrap(),
        NOTE
    );
}

#[test]
fn stale_revisions_and_other_names_change_nothing() {
    let (root, vault) = vault();
    let before = walk(root.path());
    let code = |result: Result<_, VaultError>| result.map(|_| ()).unwrap_err().code();
    // The copy changed since it was compared.
    assert_eq!(
        code(vault.resolve_conflict(
            SERVER_COPY,
            revision("old"),
            Resolution::KeepNote {
                note_revision: None
            }
        )),
        "conflict"
    );
    // The note changed since it was compared, for either choice.
    assert_eq!(
        code(vault.resolve_conflict(
            SERVER_COPY,
            revision(COPY),
            Resolution::KeepNote {
                note_revision: Some(revision("old"))
            }
        )),
        "conflict"
    );
    assert_eq!(
        code(vault.resolve_conflict(
            SERVER_COPY,
            revision(COPY),
            Resolution::UseCopy {
                note_revision: revision("old")
            }
        )),
        "conflict"
    );
    // An ordinary note is never taken for a copy.
    let error = vault
        .resolve_conflict(
            "Meeting (conflict resolution).md",
            revision("x\n"),
            Resolution::KeepNote {
                note_revision: None,
            },
        )
        .unwrap_err();
    assert!(matches!(error, VaultError::NotAConflictCopy));
    // Using a copy whose note is gone is refused (restore it instead).
    assert!(
        vault
            .resolve_conflict(
                ORPHAN,
                revision("g\n"),
                Resolution::UseCopy {
                    note_revision: revision("g\n")
                },
            )
            .is_err()
    );
    // Nothing was written, not even the resolved folder.
    assert_eq!(walk(root.path()), before);
}

#[test]
fn a_client_without_write_scope_there_cannot_resolve() {
    let (root, _vault) = vault();
    let mut scoped = Vault::open(root.path()).unwrap();
    scoped
        .set_scopes(None, Some(FolderScope::new(&["Daily"]).unwrap()))
        .unwrap();
    // The note and copy are writable, the resolved folder is not.
    let error = scoped
        .resolve_conflict(
            SERVER_COPY,
            revision(COPY),
            Resolution::KeepNote {
                note_revision: None,
            },
        )
        .unwrap_err();
    assert_eq!(error.code(), "out_of_scope");
    assert!(root.path().join(SERVER_COPY).exists());
}

/// Iris's review of the built conflict review: a copy is matched to its
/// note by path, so a note renamed since must not be restored a second
/// time, and a different note that took the path must not be replaced.
#[test]
fn a_renamed_or_replaced_note_is_not_restored_or_replaced() {
    const PUMP: &str = "# Pump\n\nCheck the seal.\nOrder filters.\nCall Ana.\n";
    const PUMP_COPY: &str = "# Pump\n\nCheck the seal and valve.\nOrder filters.\nCall Ana.\n";
    const PUMP_ORPHAN: &str = "Pump (conflict 3f9edc47).md";
    const GARDEN: &str = "# Garden\n\nWater the beans.\nCut the hedge.\nBuy seeds.\n";
    const REUSED_COPY: &str = "Ideas (conflict 3f9edc47).md";
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("Work")).unwrap();
    // Pump.md was renamed on the other device; its copy names the old path.
    fs::write(root.path().join("Work/Pump service.md"), PUMP).unwrap();
    fs::write(root.path().join(PUMP_ORPHAN), PUMP_COPY).unwrap();
    // Ideas.md was deleted and another note took its name.
    fs::write(root.path().join("Ideas.md"), GARDEN).unwrap();
    fs::write(root.path().join(REUSED_COPY), PUMP_COPY).unwrap();
    // A plain orphan with nothing like it stays restorable.
    fs::write(
        root.path().join("Lone (conflict 3f9edc47).md"),
        "# Lone\n\nA\nB\nC\n",
    )
    .unwrap();
    let vault = Vault::open(root.path()).unwrap();

    let copies = vault.conflict_copies().unwrap();
    let moved: Vec<(&str, Option<&str>)> = copies
        .iter()
        .map(|copy| (copy.copy.as_str(), copy.moved_to.as_deref()))
        .collect();
    assert_eq!(
        moved,
        [
            (REUSED_COPY, None),
            ("Lone (conflict 3f9edc47).md", None),
            (PUMP_ORPHAN, Some("Work/Pump service.md")),
        ]
    );
    let before = walk(root.path());

    let error = vault
        .resolve_conflict(PUMP_ORPHAN, revision(PUMP_COPY), Resolution::RestoreNote)
        .unwrap_err();
    assert!(
        matches!(&error, VaultError::ConflictNoteMoved(path) if path == "Work/Pump service.md")
    );
    assert_eq!(error.code(), "conflict_note_moved");
    let error = vault
        .resolve_conflict(
            REUSED_COPY,
            revision(PUMP_COPY),
            Resolution::UseCopy {
                note_revision: revision(GARDEN),
            },
        )
        .unwrap_err();
    assert!(matches!(error, VaultError::ConflictNoteReplaced));
    assert_eq!(error.code(), "conflict_note_replaced");
    assert_eq!(walk(root.path()), before, "a refused review writes nothing");

    // Keeping the note (the copy to the resolved folder) stays possible,
    // and so does restoring an orphan with no likeness elsewhere.
    vault
        .resolve_conflict(
            REUSED_COPY,
            revision(PUMP_COPY),
            Resolution::KeepNote {
                note_revision: Some(revision(GARDEN)),
            },
        )
        .unwrap();
    vault
        .resolve_conflict(
            "Lone (conflict 3f9edc47).md",
            revision("# Lone\n\nA\nB\nC\n"),
            Resolution::RestoreNote,
        )
        .unwrap();
    assert_eq!(
        fs::read(root.path().join("Lone.md")).unwrap(),
        b"# Lone\n\nA\nB\nC\n"
    );
    assert_eq!(
        fs::read(root.path().join("Ideas.md")).unwrap(),
        GARDEN.as_bytes()
    );
}
