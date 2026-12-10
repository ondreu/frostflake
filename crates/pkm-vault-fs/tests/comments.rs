//! Comment writes on a synthetic vault: round-trip, byte preservation
//! outside the edited range, read-only refusal, and the revision check
//! against an external change made between read and write.

use std::{error::Error, fs};

use pkm_core::Revision;
use pkm_vault_fs::Vault;

type TestResult = Result<(), Box<dyn Error>>;

const NOTE: &str = "Plan.md";
const SOURCE: &str = "\u{feff}First paragraph with a target word.\r\n\r\n%%\r\na block note\r\n%%\r\n\r\nLast stays.\r\n";

fn vault_with(source: &str) -> (tempfile::TempDir, Vault) {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join(NOTE), source).unwrap();
    let vault = Vault::open(root.path()).unwrap();
    (root, vault)
}

#[test]
fn add_list_edit_remove_round_trip_preserves_bytes_outside() -> TestResult {
    let (root, vault) = vault_with(SOURCE);
    let note = vault.read_note(NOTE)?;
    let (start, end) = (26, 32);
    assert_eq!(&SOURCE[start..end], "target");
    let added = vault.add_comment(NOTE, note.revision(), start, end, "check the pump")?;
    let after = fs::read_to_string(root.path().join(NOTE))?;
    assert_eq!(
        after,
        SOURCE.replacen("target", "%%>%%target%%check the pump%%", 1),
        "only the comment insertion changed the bytes"
    );
    assert_eq!(added.note.source(), after);
    assert_ne!(added.note.revision(), note.revision());

    let listed = vault.list_comments(NOTE)?;
    assert_eq!(listed.len(), 2, "{listed:?}");
    assert_eq!(listed[0].kind, pkm_core::comments::CommentKind::Range);
    assert_eq!(listed[0].text, "check the pump");
    assert_eq!(&after[listed[0].anchor.clone().unwrap()], "target");
    assert_eq!(listed[1].kind, pkm_core::comments::CommentKind::Block);

    let edited = vault.edit_comment(NOTE, added.note.revision(), &listed[0], "pump checked")?;
    let after = fs::read_to_string(root.path().join(NOTE))?;
    assert!(after.contains("%%pump checked%%"), "{after:?}");
    let listed = vault.list_comments(NOTE)?;
    assert_eq!(listed[0].text, "pump checked");

    let removed = vault.remove_comment(NOTE, edited.note.revision(), &listed[0])?;
    let after = fs::read_to_string(root.path().join(NOTE))?;
    assert_eq!(removed.note.source(), after);
    assert_eq!(
        after, SOURCE,
        "removing the comment restores the original bytes exactly"
    );
    Ok(())
}

#[test]
fn a_read_only_vault_writes_nothing() -> TestResult {
    let (root, vault) = vault_with(SOURCE);
    let mut read_only = vault.view()?;
    read_only.set_scopes(None, Some(pkm_vault_fs::FolderScope::new(&["Nope"])?))?;
    let note = read_only.read_note(NOTE)?;
    let listed = read_only.list_comments(NOTE)?;
    assert_eq!(listed.len(), 1, "reads still work: {listed:?}");
    let (start, end) = (26, 32);
    let error = read_only
        .add_comment(NOTE, note.revision(), start, end, "nope")
        .err()
        .expect("refused");
    assert_eq!(error.code(), "out_of_scope");
    let error = read_only
        .edit_comment(NOTE, note.revision(), &listed[0], "nope")
        .err()
        .expect("refused");
    assert_eq!(error.code(), "out_of_scope");
    let error = read_only
        .remove_comment(NOTE, note.revision(), &listed[0])
        .err()
        .expect("refused");
    assert_eq!(error.code(), "out_of_scope");
    assert_eq!(fs::read_to_string(root.path().join(NOTE))?, SOURCE);
    // The writable handle is unaffected.
    vault.add_comment(NOTE, note.revision(), start, end, "fine")?;
    Ok(())
}

#[test]
fn an_external_change_between_read_and_write_is_refused() -> TestResult {
    let (root, vault) = vault_with(SOURCE);
    let note = vault.read_note(NOTE)?;
    let listed = vault.list_comments(NOTE)?;
    // Someone else edits the note after our read.
    let changed = format!("{SOURCE}An external edit.\n");
    fs::write(root.path().join(NOTE), &changed)?;
    let (start, end) = (26, 32);
    let error = vault
        .add_comment(NOTE, note.revision(), start, end, "too late")
        .err()
        .expect("refused");
    assert_eq!(error.code(), "conflict", "{error:?}");
    let error = vault
        .edit_comment(NOTE, note.revision(), &listed[0], "too late")
        .err()
        .expect("refused");
    assert_eq!(error.code(), "conflict", "{error:?}");
    let error = vault
        .remove_comment(NOTE, note.revision(), &listed[0])
        .err()
        .expect("refused");
    assert_eq!(error.code(), "conflict", "{error:?}");
    assert_eq!(fs::read_to_string(root.path().join(NOTE))?, changed);
    Ok(())
}

#[test]
fn core_refusals_surface_as_typed_errors_and_write_nothing() -> TestResult {
    let (root, vault) = vault_with(SOURCE);
    let note = vault.read_note(NOTE)?;
    // Overlapping the existing block comment.
    let error = vault
        .add_comment(NOTE, note.revision(), 41, 49, "inside")
        .err()
        .expect("refused");
    assert_eq!(error.code(), "comment_invalid_target", "{error:?}");
    // The marker inside the comment text.
    let error = vault
        .add_comment(NOTE, note.revision(), 27, 33, "bad %% text")
        .err()
        .expect("refused");
    assert_eq!(error.code(), "comment_invalid_text", "{error:?}");
    assert_eq!(fs::read_to_string(root.path().join(NOTE))?, SOURCE);
    assert_eq!(Revision::of(SOURCE.as_bytes()), note.revision());
    Ok(())
}
