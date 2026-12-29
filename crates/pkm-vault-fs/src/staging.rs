//! Staged replacement files next to their target.
//!
//! On Linux a staged file has no name while it is written (`O_TMPFILE`), so a
//! crash leaves nothing behind. Its commit gives it a unique hidden name and
//! renames that over the target; a new file gets its own name at once. Android
//! denies the `linkat` this needs, Windows has none, and some file systems
//! cannot do it: there the file has the hidden name from the start (Windows
//! commits with a write-through `MoveFileExW`, see `windows.rs`), and a crash
//! can leave a `.pkm-staging-*.tmp` file. It is hidden, never listed or read
//! as a note, and never synced.
//!
//! The name must be one no sync takes, however short it stands there. It was a
//! random visible one once: a sync that listed the folder in that moment took
//! it for a new note, renamed at once to the note that was being saved, and
//! lines went missing from that note.

use std::{
    collections::hash_map::RandomState,
    ffi::OsStr,
    hash::{BuildHasher, Hasher},
    io::{self, Write},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use cap_std::fs::{Dir, File, OpenOptions};

pub(crate) const NAMED_PREFIX: &str = ".pkm-staging-";

pub(crate) struct StagedFile<'dir> {
    directory: &'dir Dir,
    name: Option<String>,
    file: File,
}

impl<'dir> StagedFile<'dir> {
    pub(crate) fn new(directory: &'dir Dir) -> io::Result<Self> {
        #[cfg(target_os = "linux")]
        if !force_named()
            && let Some(file) = unnamed::create(directory)?
        {
            return Ok(Self {
                directory,
                name: None,
                file,
            });
        }
        Self::named(directory)
    }

    fn named(directory: &'dir Dir) -> io::Result<Self> {
        let mut options = OpenOptions::new();
        options.read(true).write(true).create_new(true);
        for _ in 0..16 {
            let name = hidden_name();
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

    /// Gives the file its name, failing if one is already there.
    pub(crate) fn commit_new(self, destination: &OsStr) -> io::Result<()> {
        #[cfg(target_os = "linux")]
        if self.name.is_none() {
            return unnamed::link(&self.file, self.directory, destination);
        }
        self.commit(|directory, name| {
            crate::rename::rename_no_replace(directory, name, directory, destination)
        })
    }

    /// Stages `bytes` and gives the file `destination`, failing when the name
    /// is already taken. Every create-a-file write (seed, created bases and
    /// notes) goes through here.
    pub(crate) fn commit_created(
        directory: &'dir Dir,
        destination: &OsStr,
        bytes: &[u8],
    ) -> io::Result<()> {
        let mut staged = Self::new(directory)?;
        staged.write_all(bytes)?;
        crate::durable::sync_file(staged.as_file(), "created_file")?;
        staged.commit_new(destination)
    }

    pub(crate) fn directory(&self) -> &'dir Dir {
        self.directory
    }

    pub(crate) fn as_file(&self) -> &File {
        &self.file
    }

    pub(crate) fn replace(self, destination: impl AsRef<OsStr>) -> io::Result<()> {
        let destination = destination.as_ref();
        self.commit(|directory, name| {
            #[cfg(windows)]
            return crate::windows::replace(directory, name, destination);
            #[cfg(not(windows))]
            directory.rename(name, directory, destination)
        })
    }

    /// Runs the rename that gives the file its name; one that failed leaves
    /// the staged file to be removed.
    fn commit(mut self, rename: impl FnOnce(&Dir, &OsStr) -> io::Result<()>) -> io::Result<()> {
        #[cfg(target_os = "linux")]
        if self.name.is_none() {
            let name = hidden_name();
            unnamed::link(&self.file, self.directory, OsStr::new(&name))?;
            self.name = Some(name);
        }
        let name = self.name.take().expect("a staged file has a name here");
        let result = rename(self.directory, OsStr::new(&name));
        if result.is_err() {
            self.name = Some(name);
        }
        result
    }
}

impl Write for StagedFile<'_> {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        self.file.write(buffer)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}

impl Drop for StagedFile<'_> {
    fn drop(&mut self) {
        if let Some(name) = self.name.take() {
            let _ = self.directory.remove_file(name);
        }
    }
}

/// Files without a name until they are linked into the folder.
#[cfg(target_os = "linux")]
mod unnamed {
    use std::{ffi::OsStr, io, os::fd::AsRawFd};

    use cap_std::fs::{Dir, File};
    use rustix::{
        fs::{AtFlags, CWD, Mode, OFlags, linkat, openat},
        io::Errno,
    };

    /// `None` where the file system or the kernel cannot.
    pub(super) fn create(directory: &Dir) -> io::Result<Option<File>> {
        let flags = OFlags::TMPFILE | OFlags::RDWR | OFlags::CLOEXEC;
        match openat(directory, ".", flags, Mode::from_raw_mode(0o666)) {
            Ok(file) => Ok(Some(File::from_std(file.into()))),
            Err(Errno::OPNOTSUPP | Errno::ISDIR | Errno::NOENT | Errno::INVAL) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    /// Never replaces: a taken name is `AlreadyExists`.
    pub(super) fn link(file: &File, directory: &Dir, name: &OsStr) -> io::Result<()> {
        let from = format!("/proc/self/fd/{}", file.as_raw_fd());
        linkat(CWD, from, directory, name, AtFlags::SYMLINK_FOLLOW).map_err(Into::into)
    }
}

fn hidden_name() -> String {
    format!("{NAMED_PREFIX}{:016x}.tmp", random())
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

#[cfg(all(test, target_os = "linux"))]
fn force_named() -> bool {
    FORCE_NAMED.with(std::cell::Cell::get)
}

#[cfg(all(not(test), target_os = "linux"))]
fn force_named() -> bool {
    false
}

/// Named from the start on this thread while the guard lives, as on Android.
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
        let _named = force_named_staging();
        let fixture = tempfile::tempdir().unwrap();
        let directory = Dir::open_ambient_dir(fixture.path(), ambient_authority()).unwrap();
        directory.write("note.md", "before").unwrap();

        let mut staged = StagedFile::new(&directory).unwrap();
        staged.write_all(b"after").unwrap();
        let staging = names(&directory);
        assert_eq!(staging.len(), 2, "never without a name a sync knows");
        assert!(staging[0].starts_with(NAMED_PREFIX), "{staging:?}");
        staged.replace("note.md").unwrap();

        assert_eq!(directory.read_to_string("note.md").unwrap(), "after");
        assert_eq!(names(&directory), ["note.md"]);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_staged_file_has_no_name_until_its_commit() {
        let fixture = tempfile::tempdir().unwrap();
        let directory = Dir::open_ambient_dir(fixture.path(), ambient_authority()).unwrap();
        directory.write("note.md", "before").unwrap();
        let mut staged = StagedFile::new(&directory).unwrap();
        staged.write_all(b"after").unwrap();
        // What a crash here would leave.
        assert_eq!(names(&directory), ["note.md"]);
        staged.replace("note.md").unwrap();
        assert_eq!(names(&directory), ["note.md"]);
        assert_eq!(directory.read_to_string("note.md").unwrap(), "after");
        // A rename that fails leaves nothing either.
        directory.create_dir("folder").unwrap();
        let staged = StagedFile::new(&directory).unwrap();
        staged.replace("folder").unwrap_err();
        assert_eq!(names(&directory), ["folder", "note.md"]);
    }

    #[test]
    fn commit_created_under_named_staging_creates_and_refuses_existing() {
        let _named = force_named_staging();
        commit_created_creates_and_refuses_existing();
    }

    #[test]
    fn commit_created_creates_and_refuses_existing() {
        let fixture = tempfile::tempdir().unwrap();
        let directory = Dir::open_ambient_dir(fixture.path(), ambient_authority()).unwrap();

        StagedFile::commit_created(&directory, "note.md".as_ref(), b"seeded").unwrap();
        assert_eq!(directory.read_to_string("note.md").unwrap(), "seeded");
        assert_eq!(names(&directory), ["note.md"]);

        // A second create at the same name refuses and keeps the bytes.
        let error =
            StagedFile::commit_created(&directory, "note.md".as_ref(), b"other").unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(directory.read_to_string("note.md").unwrap(), "seeded");
        assert_eq!(names(&directory), ["note.md"]);
    }

    #[test]
    fn dropped_named_staging_is_removed_and_the_target_kept() {
        let _named = force_named_staging();
        let fixture = tempfile::tempdir().unwrap();
        let directory = Dir::open_ambient_dir(fixture.path(), ambient_authority()).unwrap();
        directory.write("note.md", "before").unwrap();

        let mut first = StagedFile::new(&directory).unwrap();
        let second = StagedFile::new(&directory).unwrap();
        first.write_all(b"draft").unwrap();
        assert_eq!(names(&directory).len(), 3);
        drop(first);
        drop(second);

        assert_eq!(directory.read_to_string("note.md").unwrap(), "before");
        assert_eq!(names(&directory), ["note.md"]);
    }

    /// What a sync lists while a note is saved again and again: that note,
    /// and never another name with its bytes.
    #[test]
    fn a_save_shows_a_sync_no_other_file() {
        let fixture = tempfile::tempdir().unwrap();
        std::fs::write(fixture.path().join("Plan.md"), "0\n").unwrap();
        let saving = std::sync::atomic::AtomicBool::new(true);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let directory = Dir::open_ambient_dir(fixture.path(), ambient_authority()).unwrap();
                for step in 0..3000 {
                    let mut staged = StagedFile::new(&directory).unwrap();
                    staged.write_all(format!("{step}\n").as_bytes()).unwrap();
                    staged.replace("Plan.md").unwrap();
                    let new = format!("New{step}.md");
                    StagedFile::commit_created(&directory, new.as_ref(), b"new\n").unwrap();
                    directory.remove_file(new).unwrap();
                }
                saving.store(false, Ordering::Relaxed);
            });
            while saving.load(Ordering::Relaxed) {
                for name in
                    names(&Dir::open_ambient_dir(fixture.path(), ambient_authority()).unwrap())
                {
                    assert!(
                        name == "Plan.md"
                            || name.starts_with("New")
                            || name.starts_with(NAMED_PREFIX),
                        "{name}"
                    );
                }
            }
        });
    }
}
