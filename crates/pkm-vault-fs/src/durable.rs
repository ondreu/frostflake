//! File and directory syncs around a write. A sync that fails before the
//! change is visible aborts the write; one that fails after a rename or link
//! made it visible is reported as `sync_failed`, because the change may not
//! survive a crash. Debug builds can fail a named sync with
//! `PKM_TEST_FAIL_SYNC=<point>` to test both cases.

use std::io;

use cap_std::fs::{Dir, File};

/// Syncs that can be failed in tests.
pub const SYNC_POINTS: &[&str] = &[
    // Before the change is visible.
    "staged_file",
    "created_file",
    "replaced_file",
    "property_types",
    "base",
    "template",
    "created_base",
    "saved_types",
    "journal_file",
    "config_folder",
    "types_folder",
    // After the change is visible.
    "note_directory",
    "config_directory",
    "created_directory",
    "created_base_directory",
    "created_file_directory",
    "replaced_file_directory",
    "deleted_file_directory",
    "saved_types_directory",
    "created_folder",
    "seed_folder",
    "seed_file",
    "seed_file_directory",
    "journal_directory",
    "move_directories",
    "delete_directory",
];

#[derive(Debug)]
struct SyncFailed(String);

impl std::fmt::Display for SyncFailed {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            formatter,
            "a write was made but could not be synced to disk, so it may not survive a crash; \
             read the note again and repeat the request if it is missing ({})",
            self.0
        )
    }
}

impl std::error::Error for SyncFailed {}

pub(crate) fn is_sync_failed(error: &io::Error) -> bool {
    error
        .get_ref()
        .is_some_and(|inner| inner.is::<SyncFailed>())
}

/// The same error for one more file, none of which was written: a sync that
/// failed before the rename is an error like any other.
pub(crate) fn copy_of(error: &io::Error) -> io::Error {
    match error.get_ref().and_then(|inner| inner.downcast_ref()) {
        Some(SyncFailed(why)) => io::Error::new(error.kind(), why.clone()),
        None => io::Error::new(error.kind(), error.to_string()),
    }
}

fn injected(point: &'static str) -> io::Result<()> {
    debug_assert!(SYNC_POINTS.contains(&point));
    #[cfg(debug_assertions)]
    if std::env::var("PKM_TEST_FAIL_SYNC").is_ok_and(|name| name == point) {
        eprintln!("pkm: failing sync point {point}");
        return Err(io::Error::other(format!(
            "injected sync failure at {point}"
        )));
    }
    Ok(())
}

/// Syncs a file before it is renamed or linked into place.
pub(crate) fn sync_file(file: &File, point: &'static str) -> io::Result<()> {
    injected(point)?;
    file.sync_all()
}

/// Syncs a directory after a rename or link that is already visible.
///
/// Windows cannot flush a directory handle opened for reading; there every
/// rename that makes a change visible is a write-through `MoveFileExW`
/// (see `windows.rs`), so only the test injection point remains.
pub(crate) fn sync_directory_after(directory: &Dir, point: &'static str) -> io::Result<()> {
    #[cfg(windows)]
    let synced = {
        let _ = directory;
        injected(point)
    };
    #[cfg(not(windows))]
    let synced = injected(point).and_then(|()| directory.open(".")?.sync_all());
    synced.map_err(|error| io::Error::new(error.kind(), SyncFailed(error.to_string())))
}
