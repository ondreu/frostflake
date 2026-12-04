use std::{
    ffi::OsStr,
    fmt,
    io::{self, Read, Write},
    ops::Range,
    path::{Component, Path},
    sync::Mutex,
};

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions, Permissions},
};
use cap_tempfile::{TempDir, TempFile};
use pkm_core::{EditError, Note, Revision};

mod batch;
mod queries;
mod session;

pub use queries::CommandError;
pub use session::SessionOptions;

static SAVE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug)]
pub enum VaultError {
    InvalidNotePath,
    NotRegularFile,
    Io(io::Error),
    Edit(EditError),
}

impl fmt::Display for VaultError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidNotePath => formatter.write_str("expected a relative Markdown path"),
            Self::NotRegularFile => formatter.write_str("note must be a regular file"),
            Self::Io(error) => fmt::Display::fmt(error, formatter),
            Self::Edit(error) => fmt::Display::fmt(error, formatter),
        }
    }
}

impl std::error::Error for VaultError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io(error) => Some(error),
            Self::Edit(error) => Some(error),
            _ => None,
        }
    }
}

impl From<io::Error> for VaultError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<EditError> for VaultError {
    fn from(error: EditError) -> Self {
        Self::Edit(error)
    }
}

pub struct Vault {
    root: Dir,
    batch: Option<batch::BatchStore>,
}

impl Vault {
    /// Opens an existing vault directory without writing to it.
    pub fn open(root: impl AsRef<Path>) -> Result<Self, VaultError> {
        Ok(Self {
            root: Dir::open_ambient_dir(root, ambient_authority())?,
            batch: None,
        })
    }

    pub fn read_note(&self, path: impl AsRef<Path>) -> Result<Note, VaultError> {
        let (directory, name) = self.note_location(path.as_ref())?;
        let (note, _) = load_note(&directory, name)?;
        Ok(note)
    }

    /// Updates an existing note using an atomic replacement after validating its revision.
    /// The caller retains the proposed edit if the revision is stale. Editors outside this
    /// process can still change the path after the final check and before replacement.
    pub fn edit_note(
        &self,
        path: impl AsRef<Path>,
        expected_revision: Revision,
        range: Range<usize>,
        replacement: &str,
    ) -> Result<Note, VaultError> {
        let _batch_lock = self
            .batch
            .as_ref()
            .map(batch::BatchStore::lock)
            .transpose()?;
        self.edit_note_inner(path.as_ref(), expected_revision, range, replacement)
    }

    fn edit_note_inner(
        &self,
        path: &Path,
        expected_revision: Revision,
        range: Range<usize>,
        replacement: &str,
    ) -> Result<Note, VaultError> {
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        let (directory, name) = self.note_location(path)?;
        let (note, permissions) = load_note(&directory, name)?;
        let edited = note.apply_edit(expected_revision, range, replacement)?;
        if edited != note {
            let staged = stage_note(&directory, &edited, permissions)?;
            commit_note(staged, &directory, name, expected_revision)?;
        }
        Ok(edited)
    }

    fn create_note(&self, path: &Path, note: &Note) -> Result<(), VaultError> {
        let (directory, name) = self.note_location(path)?;
        let staging = TempDir::new_in(&directory)?;
        let mut file = staging.create("pending")?;
        file.write_all(note.source().as_bytes())?;
        file.sync_all()?;
        drop(file);
        staging.hard_link("pending", &directory, name)?;
        Ok(())
    }

    fn note_location<'path>(&self, path: &'path Path) -> Result<(Dir, &'path OsStr), VaultError> {
        let mut components = path.components();
        let Some(Component::Normal(name)) = components.next_back() else {
            return Err(VaultError::InvalidNotePath);
        };
        if !Path::new(name)
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
        {
            return Err(VaultError::InvalidNotePath);
        }
        Ok((self.open_folder(components)?, name))
    }

    fn open_folder<'a>(
        &self,
        components: impl Iterator<Item = Component<'a>>,
    ) -> Result<Dir, VaultError> {
        let mut directory = self.root.try_clone()?;
        for component in components {
            let Component::Normal(folder) = component else {
                return Err(VaultError::InvalidNotePath);
            };
            directory = directory.open_dir_nofollow(folder)?;
        }
        Ok(directory)
    }
}

fn sync_directory(directory: &Dir) -> io::Result<()> {
    #[cfg(unix)]
    directory.open(".")?.sync_all()?;
    #[cfg(not(unix))]
    let _ = directory;
    Ok(())
}

fn load_note(directory: &Dir, name: &OsStr) -> Result<(Note, Permissions), VaultError> {
    if !directory.symlink_metadata(name)?.is_file() {
        return Err(VaultError::NotRegularFile);
    }
    let mut file = directory.open_with(
        name,
        OpenOptions::new().read(true).follow(FollowSymlinks::No),
    )?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(VaultError::NotRegularFile);
    }
    let mut source = String::new();
    file.read_to_string(&mut source)?;
    Ok((Note::from_source(source), metadata.permissions()))
}

fn stage_note<'dir>(
    directory: &'dir Dir,
    note: &Note,
    permissions: Permissions,
) -> io::Result<TempFile<'dir>> {
    if permissions.readonly() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "note is read-only",
        ));
    }
    let mut staged = TempFile::new(directory)?;
    staged.as_file().set_permissions(permissions)?;
    staged.write_all(note.source().as_bytes())?;
    staged.as_file().sync_all()?;
    Ok(staged)
}

fn commit_note(
    staged: TempFile<'_>,
    directory: &Dir,
    name: &OsStr,
    expected_revision: Revision,
) -> Result<(), VaultError> {
    let (current, permissions) = load_note(directory, name)?;
    if current.revision() != expected_revision {
        return Err(EditError::StaleRevision {
            actual: current.revision(),
        }
        .into());
    }
    if permissions != staged.as_file().metadata()?.permissions() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "note permissions changed during save",
        )
        .into());
    }
    staged.replace(name)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn notices_external_save_after_staging() -> Result<(), Box<dyn std::error::Error>> {
        let fixture = tempfile::tempdir()?;
        let note_path = fixture.path().join("note.md");
        fs::write(&note_path, "original")?;
        let vault = Vault::open(fixture.path())?;
        let (directory, name) = vault.note_location(Path::new("note.md"))?;
        let (original, permissions) = load_note(&directory, name)?;
        let revised = original.apply_edit(original.revision(), 0..0, "proposed ")?;
        let staged = stage_note(&directory, &revised, permissions)?;

        let outside_save = fixture.path().join("outside-save.tmp");
        fs::write(&outside_save, "edited externally")?;
        fs::rename(outside_save, &note_path)?;

        let actual = Note::from_source("edited externally".to_owned()).revision();
        assert!(matches!(
            commit_note(staged, &directory, name, original.revision()),
            Err(VaultError::Edit(EditError::StaleRevision { actual: revision })) if revision == actual
        ));
        assert_eq!(fs::read_to_string(note_path)?, "edited externally");
        assert_eq!(fixture.path().read_dir()?.count(), 1);
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn preserves_permissions_changed_after_staging() -> Result<(), Box<dyn std::error::Error>> {
        use std::os::unix::fs::PermissionsExt;

        let fixture = tempfile::tempdir()?;
        let path = fixture.path().join("note.md");
        fs::write(&path, "original")?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644))?;
        let vault = Vault::open(fixture.path())?;
        let (directory, name) = vault.note_location(Path::new("note.md"))?;
        let (original, permissions) = load_note(&directory, name)?;
        let edited = original.apply_edit(original.revision(), 0..0, "proposed ")?;
        let staged = stage_note(&directory, &edited, permissions)?;

        fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;

        assert!(matches!(
            commit_note(staged, &directory, name, original.revision()),
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::PermissionDenied
        ));
        assert_eq!(fs::read_to_string(&path)?, original.source());
        assert_eq!(fs::metadata(path)?.permissions().mode() & 0o777, 0o600);
        assert_eq!(fixture.path().read_dir()?.count(), 1);
        Ok(())
    }
}
