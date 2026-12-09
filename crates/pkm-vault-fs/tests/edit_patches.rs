//! Revision-checked patch lists (`Vault::edit_note_patches`) on a synthetic vault.
//!
//! The shared fixture `two-unit.json` names the note, its source, the patches,
//! and the expected bytes. Every vault here lives in a fresh temporary directory.

use std::{
    error::Error,
    fs, io,
    path::{Path, PathBuf},
    process::Command,
};

use pkm_core::{Note, transaction::Patch};
use pkm_vault_fs::Vault;

type TestResult = Result<(), Box<dyn Error>>;

const NOTE: &str = "Transactions/Pumps.md";
const FIXTURE: &str = include_str!("../../pkm-core/tests/fixtures/transaction/two-unit.json");
const CHILD_VAULT: &str = "PKM_EDIT_PATCHES_CHILD_VAULT";
const CRASH_MESSAGE: &str = "aborting at crash point staged";

struct Case {
    source: String,
    expected: String,
    patches: Vec<Patch>,
}

impl Case {
    fn load() -> Result<Self, Box<dyn Error>> {
        let json: serde_json::Value = serde_json::from_str(FIXTURE)?;
        assert_eq!(json["path"].as_str(), Some(NOTE));
        Ok(Self {
            source: json["source"].as_str().ok_or("fixture source")?.to_owned(),
            expected: json["expected"]
                .as_str()
                .ok_or("fixture expected")?
                .to_owned(),
            patches: serde_json::from_value(json["patches"].clone())?,
        })
    }
}

/// A vault directory holding `source` at [`NOTE`]. The returned guard keeps the
/// temporary directory alive.
fn synthetic_vault(source: &str) -> io::Result<(tempfile::TempDir, PathBuf)> {
    let guard = tempfile::tempdir()?;
    let root = guard.path().join("vault");
    fs::create_dir_all(root.join("Transactions"))?;
    fs::write(root.join(NOTE), source)?;
    Ok((guard, root))
}

fn note_file(root: &Path) -> PathBuf {
    root.join(NOTE)
}

fn revision_of(source: &str) -> pkm_core::Revision {
    Note::from_source(source.to_owned()).revision()
}

#[test]
fn fixture_patches_write_expected_bytes_and_keep_every_other_byte() -> TestResult {
    let case = Case::load()?;
    let (_guard, root) = synthetic_vault(&case.source)?;
    let vault = Vault::open(&root)?;
    let note = vault.read_note(NOTE)?;

    let receipt = vault.edit_note_patches(NOTE, note.revision(), &case.patches, None)?;

    assert_eq!(receipt.note.source(), case.expected);
    let on_disk = fs::read(note_file(&root))?;
    assert_eq!(on_disk, case.expected.as_bytes());

    // Independent splice: source bytes between patches, each replacement in place.
    let source = case.source.as_bytes();
    let mut spliced = Vec::new();
    let mut cursor = 0;
    for patch in &case.patches {
        spliced.extend_from_slice(&source[cursor..patch.start_byte]);
        spliced.extend_from_slice(patch.replacement.as_bytes());
        cursor = patch.end_byte;
    }
    spliced.extend_from_slice(&source[cursor..]);
    assert_eq!(on_disk, spliced);

    // Bytes before the first patch, the gap between the first two, and the tail.
    let (first, second) = (&case.patches[0], &case.patches[1]);
    let last = &case.patches[case.patches.len() - 1];
    assert_eq!(&on_disk[..first.start_byte], &source[..first.start_byte]);
    let gap = &case.source[first.end_byte..second.start_byte];
    let between = format!("{}{}{}", first.replacement, gap, second.replacement);
    assert!(
        case.expected.contains(&between),
        "the gap between patches is kept"
    );
    assert!(on_disk.ends_with(&source[last.end_byte..]));
    Ok(())
}

#[test]
fn stale_revision_is_a_conflict_and_leaves_the_file_unchanged() -> TestResult {
    let case = Case::load()?;
    let (_guard, root) = synthetic_vault(&case.source)?;
    let vault = Vault::open(&root)?;
    let stale = revision_of("# Older text\r\n");

    let error = vault
        .edit_note_patches(NOTE, stale, &case.patches, None)
        .err()
        .ok_or("a stale revision must be refused")?;

    assert_eq!(error.code(), "conflict");
    assert_eq!(fs::read(note_file(&root))?, case.source.as_bytes());
    Ok(())
}

#[test]
fn external_change_after_planning_is_a_conflict_and_is_kept() -> TestResult {
    let case = Case::load()?;
    let (_guard, root) = synthetic_vault(&case.source)?;
    let vault = Vault::open(&root)?;
    let planned = vault.read_note(NOTE)?.revision();
    let patches = case.patches.clone();

    // Another editor saves the note between the plan and the write.
    let external = "\u{feff}# Saved by another editor\r\n\r\nNo patches fit this text.\r\n";
    fs::write(note_file(&root), external)?;

    let error = vault
        .edit_note_patches(NOTE, planned, &patches, None)
        .err()
        .ok_or("a changed note must refuse the planned revision")?;

    assert_eq!(error.code(), "conflict");
    assert_eq!(fs::read(note_file(&root))?, external.as_bytes());
    Ok(())
}

#[test]
fn overlapping_patches_are_refused_and_write_nothing() -> TestResult {
    let case = Case::load()?;
    let (_guard, root) = synthetic_vault(&case.source)?;
    let vault = Vault::open(&root)?;
    let revision = vault.read_note(NOTE)?.revision();
    // The same range twice: the second patch starts inside the first.
    let overlapping = vec![case.patches[0].clone(), case.patches[0].clone()];

    let error = vault
        .edit_note_patches(NOTE, revision, &overlapping, None)
        .err()
        .ok_or("overlapping patches must be refused")?;

    assert_eq!(error.code(), "overlapping_patches");
    assert_eq!(fs::read(note_file(&root))?, case.source.as_bytes());
    Ok(())
}

#[test]
fn out_of_range_second_patch_is_refused_and_writes_nothing() -> TestResult {
    let case = Case::load()?;
    let (_guard, root) = synthetic_vault(&case.source)?;
    let vault = Vault::open(&root)?;
    let revision = vault.read_note(NOTE)?.revision();
    let past_the_end = Patch {
        start_byte: case.patches[1].start_byte,
        end_byte: case.source.len() + 10,
        replacement: "beyond".to_owned(),
    };
    let patches = vec![case.patches[0].clone(), past_the_end];

    let error = vault
        .edit_note_patches(NOTE, revision, &patches, None)
        .err()
        .ok_or("an out-of-range patch must be refused")?;

    assert_eq!(error.code(), "invalid_byte_range");
    assert_eq!(fs::read(note_file(&root))?, case.source.as_bytes());
    Ok(())
}

/// Child of [`crash_after_staging_leaves_the_note_unchanged`]. It runs only when
/// the parent names its vault, so it is a no-op when run alone.
#[test]
#[ignore]
fn child_applies_patches() -> TestResult {
    if std::env::var(CHILD_VAULT).is_err() {
        return Ok(());
    }
    let case = Case::load()?;
    let vault = Vault::open(std::env::var_os(CHILD_VAULT).ok_or("child vault")?)?;
    let revision = vault.read_note(NOTE)?.revision();
    // With PKM_TEST_CRASH_AT=staged the process aborts inside this call.
    let _ = vault.edit_note_patches(NOTE, revision, &case.patches, None);
    Ok(())
}

#[cfg(debug_assertions)]
#[test]
fn crash_after_staging_leaves_the_note_unchanged() -> TestResult {
    let case = Case::load()?;
    let (_guard, root) = synthetic_vault(&case.source)?;

    let output = Command::new(std::env::current_exe()?)
        .args([
            "--ignored",
            "--exact",
            "child_applies_patches",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(CHILD_VAULT, &root)
        .env("PKM_TEST_CRASH_AT", "staged")
        .output()?;

    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(!output.status.success(), "the child must abort: {output:?}");
    assert!(
        stderr.contains(CRASH_MESSAGE),
        "the child must stop at the staged point, not fail elsewhere: {stderr}"
    );
    // No patch reached the note: all of them or none.
    assert_eq!(fs::read(note_file(&root))?, case.source.as_bytes());
    Ok(())
}

#[cfg(target_os = "linux")]
#[test]
fn recovery_mode_applies_the_patches_and_returns_a_recovery_id() -> TestResult {
    use std::os::unix::fs::DirBuilderExt;

    let case = Case::load()?;
    let guard = tempfile::tempdir()?;
    let root = guard.path().join("vault");
    let state = guard.path().join("state");
    fs::create_dir_all(root.join("Transactions"))?;
    fs::write(note_file(&root), &case.source)?;
    // Recovery state must be private (mode 0700) and outside the vault.
    fs::DirBuilder::new().mode(0o700).create(&state)?;

    let vault = Vault::open_with_recovery(&root, &state)?;
    let revision = vault.read_note(NOTE)?.revision();
    let receipt = vault.edit_note_patches(NOTE, revision, &case.patches, None)?;

    assert_eq!(receipt.note.source(), case.expected);
    assert_eq!(fs::read(note_file(&root))?, case.expected.as_bytes());
    assert!(receipt.recovery_id.is_some(), "recovery mode returns an id");
    Ok(())
}

#[test]
fn empty_patch_list_with_current_revision_writes_nothing() -> TestResult {
    let case = Case::load()?;
    let (_guard, root) = synthetic_vault(&case.source)?;
    let vault = Vault::open(&root)?;
    let note = vault.read_note(NOTE)?;
    let before = fs::metadata(note_file(&root))?;

    let receipt = vault.edit_note_patches(NOTE, note.revision(), &[], None)?;

    assert_eq!(receipt.note.source(), case.source);
    assert!(receipt.recovery_id.is_none());
    assert_eq!(fs::read(note_file(&root))?, case.source.as_bytes());
    assert_eq!(
        fs::metadata(note_file(&root))?.modified()?,
        before.modified()?
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // A rewrite would replace the file, so the inode number would change.
        assert_eq!(fs::metadata(note_file(&root))?.ino(), before.ino());
    }
    Ok(())
}

#[test]
fn empty_patch_list_with_stale_revision_is_a_conflict() -> TestResult {
    let case = Case::load()?;
    let (_guard, root) = synthetic_vault(&case.source)?;
    let vault = Vault::open(&root)?;

    let error = vault
        .edit_note_patches(NOTE, revision_of("# Older text\r\n"), &[], None)
        .err()
        .ok_or("a stale revision must be refused even without patches")?;

    assert_eq!(error.code(), "conflict");
    assert_eq!(fs::read(note_file(&root))?, case.source.as_bytes());
    Ok(())
}

/// A transaction is one write, not one per patch: with batching and an
/// audit log on, the two fixture patches leave one intent/result pair
/// whose range spans both patches, and the base revision moves once. A
/// patch-by-patch write would leave two pairs (and a stale second base).
#[test]
fn a_two_patch_transaction_is_one_audited_write() -> TestResult {
    use pkm_vault_fs::{FileAuditLog, read_audit_log};
    use std::sync::Arc;

    let case = Case::load()?;
    let (guard, root) = synthetic_vault(&case.source)?;
    let batch = guard.path().join("batch");
    fs::create_dir_all(&batch)?;
    let audit = guard.path().join("audit.jsonl");
    let mut vault = Vault::open_with_batch_state(&root, batch)?;
    vault.set_audit(
        Arc::new(FileAuditLog::open(&audit, &root)?),
        "test-agent",
        "vault-1",
    );
    let receipt = vault.edit_note_patches(
        NOTE,
        revision_of(&case.source),
        &case.patches,
        Some("editor transaction"),
    )?;
    assert_eq!(fs::read(note_file(&root))?, case.expected.as_bytes());
    let records = read_audit_log(&audit)?;
    assert_eq!(records.len(), 2, "one intent and one result");
    let first = &case.patches[0];
    let last = &case.patches[case.patches.len() - 1];
    assert_eq!(
        (records[1].start_byte, records[1].end_byte),
        (first.start_byte, last.end_byte)
    );
    assert_eq!(
        records[1].base_revision,
        Some(revision_of(&case.source).to_string())
    );
    assert_eq!(
        records[1].planned_revision,
        receipt.note.revision().to_string()
    );
    Ok(())
}
