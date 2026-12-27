//! Staged replacement files next to their target.
//!
//! A staged file always has a unique hidden name, created with `create_new`,
//! and is committed with `rename` (on Windows a write-through `MoveFileExW`,
//! see `windows.rs`). An anonymous `O_TMPFILE` will not do: Android denies the
//! `linkat` that names it, and elsewhere it stands in the folder under a
//! visible random name between `linkat` and `rename`. A sync that listed the
//! folder in that moment took it for a new note, renamed at once to the note
//! that was being saved, and lines went missing from that note. The file is
//! removed if it is dropped before the commit. A crash can leave a
//! `.pkm-staging-*.tmp` file behind; it is hidden, never listed or read as a
//! note, never synced, and never taken for one.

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

    /// Gives the file its name, failing if one is already there.
    pub(crate) fn commit_new(self, destination: &OsStr) -> io::Result<()> {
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
        let name = self.name.take().expect("a staged file keeps its name");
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

        let mut staged = StagedFile::new(&directory).unwrap();
        staged.write_all(b"after").unwrap();
        let staging = names(&directory);
        assert_eq!(staging.len(), 2, "never without a name a sync knows");
        assert!(staging[0].starts_with(NAMED_PREFIX), "{staging:?}");
        staged.replace("note.md").unwrap();

        assert_eq!(directory.read_to_string("note.md").unwrap(), "after");
        assert_eq!(names(&directory), ["note.md"]);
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
