//! One durable replace for small app-state files outside the vault (the
//! vault list, a saved server description, a test secret, a vault
//! profile): write the bytes to a fresh temporary file beside the target,
//! sync the file, rename it over the target, and sync the parent folder
//! where the platform flushes one (Unix). A failed write or rename removes
//! the temporary file, so no torn `.tmp` bytes are left behind; a crash
//! before the rename leaves the old file, never half of the new one.
//!
//! On Windows a plain rename is not write-through, and this crate has no
//! `windows-sys` dependency for `MoveFileExW(MOVEFILE_WRITE_THROUGH)`; the
//! file sync above plus the rename still keep the target whole (old or new
//! bytes), only the rename's own durability on a power cut is weaker
//! there. The vault core (`pkm-vault-fs`) keeps its write-through renames
//! for note files.

use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
};

/// Replaces `path` with `bytes` durably (see the module note), creating the
/// parent folder when missing. `mode` sets the file permissions on Unix.
pub fn write_file_durably(path: &Path, bytes: &[u8], mode: Option<u32>) -> io::Result<()> {
    let parent = path.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(parent)?;
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("file");
    let temporary = parent.join(format!(
        ".{file_name}.{}.{:016x}.tmp",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    let replaced = (|| -> io::Result<()> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        if let Some(mode) = mode {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(mode);
        }
        #[cfg(not(unix))]
        let _ = mode;
        let mut file = options.open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, path)?;
        sync_parent(parent)
    })();
    if replaced.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    replaced
}

/// Syncs a folder so a rename inside it survives a crash. Windows cannot
/// flush a folder opened for reading, so there this is a no-op.
fn sync_parent(parent: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        let _ = parent;
        Ok(())
    }
    #[cfg(not(windows))]
    fs::File::open(parent)?.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_replaces_and_leaves_no_temporary_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        write_file_durably(&path, b"first", None).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"first");
        write_file_durably(&path, b"second-longer", None).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"second-longer");
        let leftovers: Vec<String> = fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "temporary files left: {leftovers:?}");
    }

    #[test]
    fn a_failed_rename_removes_the_temporary_file() {
        let dir = tempfile::tempdir().unwrap();
        // The target is a folder, so the rename over it fails.
        let path = dir.path().join("state.json");
        fs::create_dir(&path).unwrap();
        assert!(write_file_durably(&path, b"bytes", None).is_err());
        let leftovers: Vec<String> = fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "temporary files left: {leftovers:?}");
        assert!(path.is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn the_mode_is_applied_to_a_new_file() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secret");
        write_file_durably(&path, b"s", Some(0o600)).unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}
