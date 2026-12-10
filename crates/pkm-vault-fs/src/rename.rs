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
        from_dir.hard_link(from, to_dir, to)?;
        from_dir.remove_file(from)
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use cap_std::ambient_authority;

    use super::*;

    #[test]
    fn refuses_to_replace_and_keeps_bytes() {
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
