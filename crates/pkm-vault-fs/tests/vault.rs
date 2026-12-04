use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Barrier,
    thread,
};

use pkm_core::EditError;
use pkm_vault_fs::{Vault, VaultError};

const DAILY: &str = "\u{feff}---\r\ntags: [journal]\r\n---\r\n\r\nOriginal text.\r\n- [ ] Read [[Research]] [x-import:: keep]\r\n";
const RESEARCH: &str = "# Research\nSource with a note %% comment %%.\n";
const CONFIG: &[u8] = b"{\"livePreview\":true}\n";

fn fixture() -> io::Result<tempfile::TempDir> {
    let fixture = tempfile::tempdir()?;
    fs::create_dir(fixture.path().join("Daily"))?;
    fs::write(fixture.path().join("Daily/Today.md"), DAILY)?;
    fs::write(fixture.path().join("Research.md"), RESEARCH)?;
    fs::create_dir(fixture.path().join(".obsidian"))?;
    fs::write(fixture.path().join(".obsidian/app.json"), CONFIG)?;
    Ok(fixture)
}

fn snapshot(root: &Path) -> io::Result<Vec<(PathBuf, Option<Vec<u8>>)>> {
    let mut files = Vec::new();
    for entry in root.read_dir()? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            let folder = PathBuf::from(entry.file_name());
            files.push((folder.clone(), None));
            files.extend(
                snapshot(&entry.path())?
                    .into_iter()
                    .map(|(path, bytes)| (folder.join(path), bytes)),
            );
        } else {
            files.push((entry.file_name().into(), Some(fs::read(entry.path())?)));
        }
    }
    files.sort_unstable_by(|left, right| left.0.cmp(&right.0));
    Ok(files)
}

#[test]
fn opening_and_reading_preserve_the_entire_vault() -> Result<(), Box<dyn std::error::Error>> {
    let fixture = fixture()?;
    let before = snapshot(fixture.path())?;

    let vault = Vault::open(fixture.path())?;
    assert_eq!(vault.read_note("Daily/Today.md")?.source(), DAILY);
    assert_eq!(vault.read_note("Research.md")?.source(), RESEARCH);

    assert_eq!(snapshot(fixture.path())?, before);
    Ok(())
}

#[test]
fn saves_only_the_requested_range_and_detects_a_stale_editor()
-> Result<(), Box<dyn std::error::Error>> {
    let fixture = fixture()?;
    let mut expected = snapshot(fixture.path())?;
    let vault = Vault::open(fixture.path())?;
    let path = "Daily/Today.md";
    let original = vault.read_note(path)?;
    let old_text = "Original text";
    let start = original.source().find(old_text).unwrap();
    let updated = vault.edit_note(
        path,
        original.revision(),
        start..start + old_text.len(),
        "New text",
    )?;

    let after_edit = DAILY.replace(old_text, "New text");
    expected
        .iter_mut()
        .find(|(file, _)| file == Path::new(path))
        .unwrap()
        .1 = Some(after_edit.into_bytes());
    assert_eq!(snapshot(fixture.path())?, expected);
    assert_eq!(vault.read_note(path)?, updated);

    assert!(matches!(
        vault.edit_note(path, original.revision(), start..start, "Stale proposal"),
        Err(VaultError::Edit(EditError::StaleRevision { actual })) if actual == updated.revision()
    ));
    assert_eq!(snapshot(fixture.path())?, expected);
    Ok(())
}

#[test]
fn concurrent_application_saves_from_one_revision_accept_one_edit()
-> Result<(), Box<dyn std::error::Error>> {
    let fixture = fixture()?;
    let first = Vault::open(fixture.path())?;
    let second = Vault::open(fixture.path())?;
    let revision = first.read_note("Research.md")?.revision();
    let ready = Barrier::new(2);
    let submit = |vault: &Vault, replacement| {
        ready.wait();
        vault.edit_note("Research.md", revision, 0..0, replacement)
    };

    let (a, b) = thread::scope(|scope| {
        let a = scope.spawn(|| submit(&first, "First edit\n"));
        let b = scope.spawn(|| submit(&second, "Second edit\n"));
        (a.join().unwrap(), b.join().unwrap())
    });

    let (saved, actual) = match (a, b) {
        (Ok(note), Err(VaultError::Edit(EditError::StaleRevision { actual })))
        | (Err(VaultError::Edit(EditError::StaleRevision { actual })), Ok(note)) => (note, actual),
        outcomes => panic!("expected one success and one stale edit, got {outcomes:?}"),
    };
    assert_eq!(saved.revision(), actual);
    assert_eq!(first.read_note("Research.md")?, saved);
    Ok(())
}

#[test]
fn rejects_paths_outside_the_vault_and_non_markdown_files() -> Result<(), Box<dyn std::error::Error>>
{
    let fixture = fixture()?;
    let vault = Vault::open(fixture.path())?;

    assert!(matches!(
        vault.read_note("../outside.md"),
        Err(VaultError::InvalidNotePath)
    ));
    assert!(matches!(
        vault.read_note(fixture.path().join("Research.md")),
        Err(VaultError::InvalidNotePath)
    ));
    assert!(matches!(
        vault.read_note(".obsidian/app.json"),
        Err(VaultError::InvalidNotePath)
    ));
    Ok(())
}

#[cfg(unix)]
#[test]
fn refuses_symbolic_links_to_files_and_directories() -> Result<(), Box<dyn std::error::Error>> {
    use std::os::unix::fs::symlink;

    let fixture = fixture()?;
    let outside = tempfile::tempdir()?;
    fs::write(outside.path().join("note.md"), "Access stays in the vault.")?;
    symlink(
        outside.path().join("note.md"),
        fixture.path().join("link.md"),
    )?;
    symlink(outside.path(), fixture.path().join("linked"))?;
    let vault = Vault::open(fixture.path())?;
    let revision = vault.read_note("Research.md")?.revision();

    assert!(vault.read_note("link.md").is_err());
    assert!(vault.read_note("linked/note.md").is_err());
    assert!(
        vault
            .edit_note("link.md", revision, 0..0, "Blocked.")
            .is_err()
    );
    assert!(
        vault
            .edit_note("linked/note.md", revision, 0..0, "Blocked.")
            .is_err()
    );
    assert_eq!(
        fs::read_to_string(outside.path().join("note.md"))?,
        "Access stays in the vault."
    );
    Ok(())
}

#[cfg(unix)]
#[test]
fn replacement_preserves_note_permissions() -> Result<(), Box<dyn std::error::Error>> {
    use std::os::unix::fs::PermissionsExt;

    let fixture = fixture()?;
    let path = fixture.path().join("Research.md");
    fs::set_permissions(&path, fs::Permissions::from_mode(0o640))?;
    let vault = Vault::open(fixture.path())?;
    let revision = vault.read_note("Research.md")?.revision();

    vault.edit_note("Research.md", revision, 0..0, "Edit\n")?;

    assert_eq!(fs::metadata(path)?.permissions().mode() & 0o777, 0o640);
    Ok(())
}
