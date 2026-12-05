#![cfg(target_os = "linux")]

use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
};

use pkm_core::Note;
use pkm_vault_fs::Vault;
use rustix::fs::{RenameFlags, XattrFlags, fgetxattr, fsetxattr, renameat_with};

const NOTE: &str = "note.md";
const RECOVERY: &str = "displaced.md";
const ORIGINAL: &str = "\u{feff}Original résumé\r\n";
const PROPOSED: &str = "\u{feff}Proposed résumé\r\n";
const EXTERNAL: &str = "\u{feff}External résumé\r\n";

struct Fixture {
    _root: tempfile::TempDir,
    vault: PathBuf,
    recovery: PathBuf,
    vault_fd: File,
    recovery_fd: File,
}

impl Fixture {
    fn new() -> io::Result<Self> {
        let root = tempfile::tempdir()?;
        let vault = root.path().join("vault");
        let recovery = root.path().join("recovery");
        fs::create_dir(&vault)?;
        fs::create_dir(&recovery)?;
        let vault_fd = File::open(&vault)?;
        let recovery_fd = File::open(&recovery)?;
        fs::write(vault.join(NOTE), ORIGINAL)?;
        fs::write(recovery.join(RECOVERY), PROPOSED)?;
        Ok(Self {
            _root: root,
            vault,
            recovery,
            vault_fd,
            recovery_fd,
        })
    }

    fn note(&self) -> PathBuf {
        self.vault.join(NOTE)
    }

    fn displaced(&self) -> PathBuf {
        self.recovery.join(RECOVERY)
    }

    fn exchange(&self) -> io::Result<()> {
        renameat_with(
            &self.vault_fd,
            NOTE,
            &self.recovery_fd,
            RECOVERY,
            RenameFlags::EXCHANGE,
        )?;
        Ok(())
    }
}

fn revision(path: &Path) -> io::Result<pkm_core::Revision> {
    Ok(Note::from_source(fs::read_to_string(path)?).revision())
}

#[test]
fn exchange_preserves_external_rename_after_last_revision_check() -> io::Result<()> {
    let fixture = Fixture::new()?;
    let expected = revision(&fixture.note())?;
    assert_eq!(revision(&fixture.note())?, expected);

    let external_save = fixture.vault.join("external-save.tmp");
    fs::write(&external_save, EXTERNAL)?;
    fs::rename(external_save, fixture.note())?;
    fixture.exchange()?;

    assert_ne!(revision(&fixture.displaced())?, expected);
    assert_eq!(fs::read(fixture.displaced())?, EXTERNAL.as_bytes());
    assert_eq!(fs::read(fixture.note())?, PROPOSED.as_bytes());
    Ok(())
}

#[test]
fn displaced_inode_captures_writes_from_an_editor_with_an_existing_handle() -> io::Result<()> {
    let fixture = Fixture::new()?;
    let expected = revision(&fixture.note())?;
    let mut external = OpenOptions::new().write(true).open(fixture.note())?;
    fixture.exchange()?;
    assert_eq!(revision(&fixture.displaced())?, expected);

    external.set_len(0)?;
    external.write_all(EXTERNAL.as_bytes())?;
    external.sync_all()?;
    assert_eq!(fs::read(fixture.displaced())?, EXTERNAL.as_bytes());
    assert_ne!(revision(&fixture.displaced())?, expected);
    assert_eq!(fs::read(fixture.note())?, PROPOSED.as_bytes());
    Ok(())
}

#[test]
fn exchange_refuses_to_recreate_a_concurrently_deleted_note() -> io::Result<()> {
    let fixture = Fixture::new()?;
    let _expected = revision(&fixture.note())?;
    fs::remove_file(fixture.note())?;

    assert_eq!(
        fixture.exchange().unwrap_err().kind(),
        io::ErrorKind::NotFound
    );
    assert!(!fixture.note().exists());
    assert_eq!(fs::read(fixture.displaced())?, PROPOSED.as_bytes());
    Ok(())
}

#[test]
fn exchange_keeps_metadata_on_the_displaced_inode() -> io::Result<()> {
    let fixture = Fixture::new()?;
    fs::set_permissions(fixture.note(), fs::Permissions::from_mode(0o640))?;
    fs::set_permissions(fixture.displaced(), fs::Permissions::from_mode(0o600))?;
    let original = File::open(fixture.note())?;
    let attribute = "user.pkm-test";
    let value = b"displaced metadata";
    fsetxattr(&original, attribute, value, XattrFlags::CREATE)?;
    let before = original.metadata()?;

    fixture.exchange()?;

    let recovered = File::open(fixture.displaced())?;
    let after = recovered.metadata()?;
    let mut buffer = [0; 64];
    let length = fgetxattr(&recovered, attribute, &mut buffer[..])?;
    assert_eq!(&buffer[..length], value);
    assert_eq!(
        (after.ino(), after.uid(), after.gid(), after.mode()),
        (before.ino(), before.uid(), before.gid(), before.mode())
    );
    assert_eq!(fs::metadata(fixture.note())?.mode() & 0o777, 0o600);
    Ok(())
}

#[test]
fn vault_edit_keeps_ownership_mode_and_extended_attributes()
-> Result<(), Box<dyn std::error::Error>> {
    let fixture = Fixture::new()?;
    fs::set_permissions(fixture.note(), fs::Permissions::from_mode(0o640))?;
    let original = File::open(fixture.note())?;
    let before = original.metadata()?;
    fsetxattr(&original, "user.example", b"keep me", XattrFlags::CREATE)?;
    fsetxattr(&original, "user.empty", b"", XattrFlags::CREATE)?;

    let vault = Vault::open(&fixture.vault)?;
    let base = vault.read_note(NOTE)?;
    vault.edit_note(NOTE, base.revision(), 0..base.source().len(), PROPOSED)?;

    let updated = File::open(fixture.note())?;
    let after = updated.metadata()?;
    assert_eq!(
        (after.uid(), after.gid(), after.mode()),
        (before.uid(), before.gid(), before.mode())
    );
    let mut buffer = [0; 64];
    let length = fgetxattr(&updated, "user.example", &mut buffer[..])?;
    assert_eq!(&buffer[..length], b"keep me");
    assert_eq!(fgetxattr(&updated, "user.empty", &mut buffer[..])?, 0);
    assert_eq!(fs::read(fixture.note())?, PROPOSED.as_bytes());
    Ok(())
}

#[test]
fn vault_edit_rejects_set_id_permissions() -> Result<(), Box<dyn std::error::Error>> {
    let fixture = Fixture::new()?;
    let path = fixture.note();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o4640))?;
    let before = fs::metadata(&path)?;
    let vault = Vault::open(&fixture.vault)?;
    let base = vault.read_note(NOTE)?;
    let error = vault
        .edit_note(NOTE, base.revision(), 0..base.source().len(), PROPOSED)
        .unwrap_err();

    assert_eq!(error.code(), "permission_denied");
    assert_eq!(fs::read(&path)?, ORIGINAL.as_bytes());
    assert_eq!(fs::metadata(path)?.mode(), before.mode());
    Ok(())
}
