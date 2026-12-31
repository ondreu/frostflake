//! Renames that never replace an existing file.

use std::{ffi::OsStr, io};

use cap_std::fs::Dir;

/// Moves `from` in `from_dir` to `to` in `to_dir`, failing with
/// `AlreadyExists` when the target exists. On Linux this is one
/// `renameat2(RENAME_NOREPLACE)`; on macOS and iOS one
/// `renameatx_np(RENAME_EXCL)`; on Windows one write-through `MoveFileExW`
/// without `MOVEFILE_REPLACE_EXISTING`. Elsewhere (a filesystem without the
/// flag) it links the target and then
/// removes the source, so the target is never overwritten but a crash can
/// leave both names; the caller's audit intent records which move it was.
/// The shared storage of a phone has neither the flag nor links: there the
/// target is looked for right before a plain rename.
pub(crate) fn rename_no_replace(
    from_dir: &Dir,
    from: &OsStr,
    to_dir: &Dir,
    to: &OsStr,
) -> io::Result<()> {
    #[cfg(any(target_os = "linux", target_os = "android", target_vendor = "apple"))]
    {
        use rustix::fs::{RenameFlags, renameat_with};
        match renameat_with(from_dir, from, to_dir, to, RenameFlags::NOREPLACE) {
            Ok(()) => return Ok(()),
            // Some filesystems lack the flag; fall back to link and unlink.
            Err(
                rustix::io::Errno::INVAL | rustix::io::Errno::NOSYS | rustix::io::Errno::NOTSUP,
            ) => {}
            Err(error) => return Err(error.into()),
        }
    }
    #[cfg(windows)]
    {
        crate::windows::rename_no_replace(from_dir, from, to_dir, to)
    }
    #[cfg(not(windows))]
    {
        match from_dir.hard_link(from, to_dir, to) {
            Ok(()) => from_dir.remove_file(from),
            #[cfg(target_os = "android")]
            Err(error) if error.kind() != io::ErrorKind::AlreadyExists => {
                rename_to_free_name(from_dir, from, to_dir, to)
            }
            Err(error) => Err(error),
        }
    }
}

/// The app's own writes wait for each other, so only another program could
/// take the name between the look and the rename.
#[cfg(any(target_os = "android", test))]
fn rename_to_free_name(from_dir: &Dir, from: &OsStr, to_dir: &Dir, to: &OsStr) -> io::Result<()> {
    match to_dir.symlink_metadata(to) {
        Ok(_) => Err(io::ErrorKind::AlreadyExists.into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => from_dir.rename(from, to_dir, to),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use cap_std::ambient_authority;

    use super::*;

    type Rename = fn(&Dir, &OsStr, &Dir, &OsStr) -> io::Result<()>;

    #[test]
    fn refuses_to_replace_and_keeps_bytes() {
        for rename in [rename_no_replace as Rename, rename_to_free_name] {
            check(rename);
        }
    }

    fn check(rename_no_replace: Rename) {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("B")).unwrap();
        fs::write(root.path().join("a.md"), "\u{feff}A\r\n").unwrap();
        fs::write(root.path().join("B/taken.md"), "taken").unwrap();
        let dir = Dir::open_ambient_dir(root.path(), ambient_authority()).unwrap();
        let b = dir.open_dir("B").unwrap();
        let error = rename_no_replace(&dir, "a.md".as_ref(), &b, "taken.md".as_ref()).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(
            fs::read_to_string(root.path().join("B/taken.md")).unwrap(),
            "taken"
        );
        rename_no_replace(&dir, "a.md".as_ref(), &b, "moved.md".as_ref()).unwrap();
        assert!(!root.path().join("a.md").exists());
        assert_eq!(
            fs::read(root.path().join("B/moved.md")).unwrap(),
            "\u{feff}A\r\n".as_bytes()
        );
    }
}
