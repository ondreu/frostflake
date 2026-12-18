//! Staged replacement files next to their target.
//!
//! On Linux and Android, `cap-tempfile` creates an anonymous `O_TMPFILE` and
//! names it with `linkat` when it is committed. Android's SELinux policy denies
//! `link` for app data files, so the commit fails with a permission error after
//! the file was written. Android therefore always stages under a unique hidden
//! name created with `create_new` and commits with `rename`. Windows stages
//! the same way and commits with a write-through `MoveFileExW` (see
//! `windows.rs`). The named file is removed if it is dropped before the
//! commit. A crash can leave a `.pkm-staging-*.tmp` file behind; it is
//! hidden, never listed or read as a note, and never taken for one.

use std::{
    collections::hash_map::RandomState,
    ffi::OsStr,
    hash::{BuildHasher, Hasher},
    io::{self, Write},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use cap_std::fs::{Dir, File, OpenOptions};
use cap_tempfile::TempFile;

pub(crate) const NAMED_PREFIX: &str = ".pkm-staging-";

pub(crate) enum StagedFile<'dir> {
    Anonymous(TempFile<'dir>),
    Named(Named<'dir>),
}

pub(crate) struct Named<'dir> {
    directory: &'dir Dir,
    name: Option<String>,
    file: File,
}

impl<'dir> StagedFile<'dir> {
    pub(crate) fn new(directory: &'dir Dir) -> io::Result<Self> {
        if use_named() {
            Named::create(directory).map(Self::Named)
        } else {
            TempFile::new(directory).map(Self::Anonymous)
        }
    }

    /// A staged file that will get a name of its own, never replacing one:
    /// always written under a hidden name and committed with
    /// [`Self::commit_new`].
    pub(crate) fn new_named(directory: &'dir Dir) -> io::Result<Self> {
        Named::create(directory).map(Self::Named)
    }

    /// Gives a file from [`Self::new_named`] its name, failing if one is
    /// already there.
    pub(crate) fn commit_new(self, destination: &OsStr) -> io::Result<()> {
        let Self::Named(mut named) = self else {
            return Err(io::Error::other("commit_new needs a named staged file"));
        };
        let name = named
            .name
            .take()
            .expect("a named staged file keeps its name");
        let result = crate::rename::rename_no_replace(
            named.directory,
            OsStr::new(&name),
            named.directory,
            destination,
        );
        if result.is_err() {
            named.name = Some(name);
        }
        result
    }

    /// Stages `bytes` under a hidden name in `directory` and gives the
    /// staged file `destination`, failing when the name is already taken.
    /// Android denies the `linkat` commit of anonymous staging (see the
    /// module note), so creating a file there goes through named staging
    /// and a no-replace rename, like Windows; elsewhere the anonymous
    /// temp file is hard-linked to its name, which is atomic and never
    /// replaces. Every create-a-file write (seed, created bases and
    /// notes) goes through here so no path keeps a linkat-only commit.
    pub(crate) fn commit_created(
        directory: &'dir Dir,
        destination: &OsStr,
        stage: &str,
        bytes: &[u8],
    ) -> io::Result<()> {
        if use_named() {
            let mut staged = Self::new_named(directory)?;
            staged.write_all(bytes)?;
            crate::durable::sync_file(staged.as_file(), "created_file")?;
            staged.commit_new(destination)
        } else {
            let temp = cap_tempfile::TempDir::new_in(directory)?;
            let mut staged = temp.create(stage)?;
            staged.write_all(bytes)?;
            crate::durable::sync_file(&staged, "created_file")?;
            drop(staged);
            temp.hard_link(stage, directory, destination)
        }
    }

    pub(crate) fn as_file(&self) -> &File {
        match self {
            Self::Anonymous(file) => file.as_file(),
            Self::Named(named) => &named.file,
        }
    }

    pub(crate) fn replace(self, destination: impl AsRef<OsStr>) -> io::Result<()> {
        match self {
            Self::Anonymous(file) => file.replace(destination),
            Self::Named(mut named) => {
                let name = named
                    .name
                    .take()
                    .expect("a named staged file keeps its name");
                #[cfg(windows)]
                let result = crate::windows::replace(
                    named.directory,
                    OsStr::new(&name),
                    destination.as_ref(),
                );
                #[cfg(not(windows))]
                let result = named
                    .directory
                    .rename(&name, named.directory, destination.as_ref());
                if result.is_err() {
                    named.name = Some(name);
                }
                result
            }
        }
    }
}

impl Write for StagedFile<'_> {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        match self {
            Self::Anonymous(file) => file.write(buffer),
            Self::Named(named) => (&named.file).write(buffer),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match self {
            Self::Anonymous(file) => file.flush(),
            Self::Named(named) => (&named.file).flush(),
        }
    }
}

impl<'dir> Named<'dir> {
    fn create(directory: &'dir Dir) -> io::Result<Self> {
        let mut options = OpenOptions::new();
        options.read(true).write(true).create_new(true);
        for _ in 0..16 {
            let name = format!("{NAMED_PREFIX}{:016x}.tmp", random());
            match directory.open_with(&name, &options) {
                Ok(file) => {
                    return Ok(Self {
                        directory,
                        name: Some(name),
                        file,
                    });
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
        Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "could not find a free staging file name",
        ))
    }
}

impl Drop for Named<'_> {
    fn drop(&mut self) {
        if let Some(name) = self.name.take() {
            let _ = self.directory.remove_file(name);
        }
    }
}

pub(crate) fn random() -> u64 {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let mut hasher = RandomState::new().build_hasher();
    hasher.write_u64(COUNTER.fetch_add(1, Ordering::Relaxed));
    if let Ok(elapsed) = SystemTime::now().duration_since(UNIX_EPOCH) {
        hasher.write_u128(elapsed.as_nanos());
    }
    hasher.finish()
}

#[cfg(test)]
thread_local! {
    static FORCE_NAMED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[cfg(test)]
fn use_named() -> bool {
    cfg!(any(target_os = "android", windows)) || FORCE_NAMED.with(std::cell::Cell::get)
}

#[cfg(not(test))]
fn use_named() -> bool {
    cfg!(any(target_os = "android", windows))
}

/// Uses named staging on this thread while the guard lives, as on Android.
#[cfg(test)]
pub(crate) fn force_named_staging() -> impl Drop {
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) {
            FORCE_NAMED.with(|force| force.set(false));
        }
    }
    FORCE_NAMED.with(|force| force.set(true));
    Guard
}

#[cfg(test)]
mod tests {
    use cap_std::ambient_authority;

    use super::*;

    fn names(directory: &Dir) -> Vec<String> {
        let mut names: Vec<_> = directory
            .entries()
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn named_staging_replaces_the_target_and_leaves_nothing_else() {
        let fixture = tempfile::tempdir().unwrap();
        let directory = Dir::open_ambient_dir(fixture.path(), ambient_authority()).unwrap();
        directory.write("note.md", "before").unwrap();
        let _named = force_named_staging();

        let mut staged = StagedFile::new(&directory).unwrap();
        assert!(matches!(staged, StagedFile::Named(_)));
        staged.write_all(b"after").unwrap();
        staged.replace("note.md").unwrap();

        assert_eq!(directory.read_to_string("note.md").unwrap(), "after");
        assert_eq!(names(&directory), ["note.md"]);
    }

    #[test]
    fn commit_created_under_named_staging_creates_and_refuses_existing() {
        let fixture = tempfile::tempdir().unwrap();
        let directory = Dir::open_ambient_dir(fixture.path(), ambient_authority()).unwrap();
        let _named = force_named_staging();

        // Created files (seed, bases, notes) commit without linkat where
        // named staging is forced, as on Android.
        StagedFile::commit_created(&directory, "note.md".as_ref(), "seed-note.md", b"seeded")
            .unwrap();
        assert_eq!(directory.read_to_string("note.md").unwrap(), "seeded");
        assert_eq!(names(&directory), ["note.md"]);

        // A second create at the same name refuses and keeps the bytes.
        let error =
            StagedFile::commit_created(&directory, "note.md".as_ref(), "seed-note.md", b"other")
                .unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(directory.read_to_string("note.md").unwrap(), "seeded");
        assert_eq!(names(&directory), ["note.md"]);
    }

    #[test]
    fn dropped_named_staging_is_removed_and_the_target_kept() {
        let fixture = tempfile::tempdir().unwrap();
        let directory = Dir::open_ambient_dir(fixture.path(), ambient_authority()).unwrap();
        directory.write("note.md", "before").unwrap();
        let _named = force_named_staging();

        let mut first = StagedFile::new(&directory).unwrap();
        let second = StagedFile::new(&directory).unwrap();
        first.write_all(b"draft").unwrap();
        assert_eq!(names(&directory).len(), 3);
        drop(first);
        drop(second);

        assert_eq!(directory.read_to_string("note.md").unwrap(), "before");
        assert_eq!(names(&directory), ["note.md"]);
    }
}
