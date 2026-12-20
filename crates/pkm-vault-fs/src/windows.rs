//! Durable writes on Windows. See `docs/windows.md` for the design and the
//! alternatives that were weighed.
//!
//! - A replacement is staged under a hidden `.pkm-staging-*.tmp` name in the
//!   note's own folder, flushed with `FlushFileBuffers` (`File::sync_all`),
//!   and moved over the note with one
//!   `MoveFileExW(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)`: a
//!   single rename in the volume's metadata log, so after a crash the note is
//!   either the old or the new bytes, and the call returns only once the
//!   rename is on disk. `ReplaceFileW` was not used: it can rename the old
//!   file aside before the new one is in place (`ERROR_UNABLE_TO_MOVE_
//!   REPLACEMENT_2`), so a crash or a failure can leave no file at the note's
//!   path, and it has no write-through mode.
//! - A move or a new note never replaces: `MoveFileExW(MOVEFILE_WRITE_THROUGH)`
//!   without `MOVEFILE_REPLACE_EXISTING` fails when the target exists.
//! - Directory handles cannot be flushed without write access, so there is no
//!   directory sync; write-through renames take its place.
//! - Sharing violations (an antivirus scanner or the indexer holding the
//!   note for a moment) are retried with bounded pauses (`busy`).
//! - The note's attributes (hidden, system, archive, not indexed) and its
//!   alternate data streams (such as `Zone.Identifier`) are copied onto the
//!   staged file, and checked again just before the replace, as the Linux
//!   path does with owner, mode, and extended attributes.

use std::{
    ffi::{OsStr, OsString},
    io::{self, Read, Write},
    mem::{self, MaybeUninit},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, RawHandle},
    },
    path::{Path, PathBuf},
};

#[cfg(test)]
use std::cell::Cell;

use cap_std::fs::{Dir, File};
use windows_sys::Win32::{
    Foundation::{
        ERROR_ACCESS_DENIED, ERROR_HANDLE_EOF, ERROR_INVALID_FUNCTION, ERROR_INVALID_PARAMETER,
        ERROR_LOCK_VIOLATION, ERROR_MORE_DATA, ERROR_NOT_SUPPORTED, ERROR_SHARING_VIOLATION,
        ERROR_USER_MAPPED_FILE, HANDLE,
    },
    Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, CreateHardLinkW, FILE_ATTRIBUTE_ARCHIVE, FILE_ATTRIBUTE_HIDDEN,
        FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_NOT_CONTENT_INDEXED, FILE_ATTRIBUTE_SYSTEM,
        FILE_BASIC_INFO, FILE_ID_INFO, FILE_NAME_NORMALIZED, FILE_STREAM_INFO, FileBasicInfo,
        FileIdInfo, FileStreamInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
        GetFinalPathNameByHandleW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
        SetFileInformationByHandle, VOLUME_NAME_DOS,
    },
};

use crate::busy;

/// Attributes a save keeps. Read-only notes are refused before staging;
/// other attributes (compressed, encrypted, sparse) belong to the volume or
/// folder and are not set by hand.
const KEPT_ATTRIBUTES: u32 = FILE_ATTRIBUTE_HIDDEN
    | FILE_ATTRIBUTE_SYSTEM
    | FILE_ATTRIBUTE_ARCHIVE
    | FILE_ATTRIBUTE_NOT_CONTENT_INDEXED;

/// Alternate data streams larger than this are not copied; such a note is
/// refused rather than saved without them.
const MAX_STREAM_BYTES: u64 = 1 << 20;

/// Whether an error is a file held by another process for a moment.
/// `ERROR_ACCESS_DENIED` is included: it is what a rename over a file that
/// is open without `FILE_SHARE_DELETE`, or still delete-pending, returns.
pub(crate) fn is_busy(error: &io::Error) -> bool {
    error.raw_os_error().is_some_and(|code| {
        matches!(
            code as u32,
            ERROR_SHARING_VIOLATION
                | ERROR_LOCK_VIOLATION
                | ERROR_ACCESS_DENIED
                | ERROR_USER_MAPPED_FILE
        )
    })
}

/// Runs `operation`, retrying sharing violations with bounded pauses.
pub(crate) fn retry_busy<T>(operation: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    busy::retry(&busy::DELAYS_MS, is_busy, operation)
}

/// Moves `from` over `to` in `directory`, replacing it, written through.
pub(crate) fn replace(directory: &Dir, from: &OsStr, to: &OsStr) -> io::Result<()> {
    let path = final_path(directory.as_raw_handle())?;
    let from = path.join(from);
    let to = path.join(to);
    retry_busy(|| {
        move_file(
            &from,
            &to,
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    })
}

/// Moves `from_dir/from` over `to_dir/to`, replacing it, written through.
/// Busy targets are retried as in [`replace`].
pub(crate) fn replace_across(
    from_dir: &Dir,
    from: &OsStr,
    to_dir: &Dir,
    to: &OsStr,
) -> io::Result<()> {
    let from = final_path(from_dir.as_raw_handle())?.join(from);
    let to = final_path(to_dir.as_raw_handle())?.join(to);
    retry_busy(|| {
        move_file(
            &from,
            &to,
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    })
}

// Test seam: makes `hard_link` fail as on a volume without hard links, for
// the calling thread only.
#[cfg(test)]
thread_local! {
    static HARD_LINKS_REFUSED: Cell<bool> = const { Cell::new(false) };
}

#[cfg(test)]
pub(crate) fn refuse_hard_links(refused: bool) {
    HARD_LINKS_REFUSED.with(|flag| flag.set(refused));
}

/// Fails with a sharing violation while another handle keeps `directory/name`
/// from being deleted or replaced, the condition under which a replace fails.
/// A save checks this before it changes anything, so a held note leaves no
/// hard link behind.
pub(crate) fn check_replaceable(directory: &Dir, name: &OsStr) -> io::Result<()> {
    /// The DELETE access right (`winnt.h`).
    const DELETE_ACCESS: u32 = 0x0001_0000;
    let path = final_path(directory.as_raw_handle())?.join(name);
    retry_busy(|| {
        use std::os::windows::fs::OpenOptionsExt;
        // Opened and closed at once: only the sharing check matters.
        let _probe = std::fs::OpenOptions::new()
            .access_mode(DELETE_ACCESS)
            .open(&path)?;
        Ok(())
    })
}

/// Adds the name `new` in `new_dir` for the file `existing`, so both names
/// refer to one file object. FAT and exFAT volumes have no hard links and
/// fail with `ERROR_INVALID_FUNCTION` or `ERROR_NOT_SUPPORTED`, reported as
/// `io::ErrorKind::Unsupported`.
pub(crate) fn hard_link(existing: &File, new_dir: &Dir, new: &OsStr) -> io::Result<()> {
    #[cfg(test)]
    if HARD_LINKS_REFUSED.with(Cell::get) {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "hard links refused by the test seam",
        ));
    }
    let existing = wide(&final_path(existing.as_raw_handle())?)?;
    let new = wide(&final_path(new_dir.as_raw_handle())?.join(new))?;
    // SAFETY: both pointers are NUL-terminated UTF-16 strings that live until
    // the call returns; the security attributes pointer is null, which takes
    // the default. CreateHardLinkW does not keep the strings.
    if unsafe { CreateHardLinkW(new.as_ptr(), existing.as_ptr(), std::ptr::null()) } == 0 {
        let error = io::Error::last_os_error();
        return Err(match error.raw_os_error().map(|code| code as u32) {
            Some(ERROR_INVALID_FUNCTION | ERROR_NOT_SUPPORTED) => {
                io::Error::new(io::ErrorKind::Unsupported, error)
            }
            _ => error,
        });
    }
    Ok(())
}

/// Moves `from` to `to`, failing with `AlreadyExists` when `to` exists.
pub(crate) fn rename_no_replace(
    from_dir: &Dir,
    from: &OsStr,
    to_dir: &Dir,
    to: &OsStr,
) -> io::Result<()> {
    let from = final_path(from_dir.as_raw_handle())?.join(from);
    let to = final_path(to_dir.as_raw_handle())?.join(to);
    retry_busy(|| move_file(&from, &to, MOVEFILE_WRITE_THROUGH))
}

fn wide(path: &Path) -> io::Result<Vec<u16>> {
    let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    if wide.contains(&0) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "path contains a NUL character",
        ));
    }
    wide.push(0);
    Ok(wide)
}

fn move_file(from: &Path, to: &Path, flags: u32) -> io::Result<()> {
    let (from, to) = (wide(from)?, wide(to)?);
    // SAFETY: both pointers are NUL-terminated UTF-16 strings that live
    // until the call returns; MoveFileExW does not keep them.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), flags) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// The full path of an open file or folder, `\\?\`-prefixed, so it is
/// not limited to `MAX_PATH`.
fn final_path(handle: RawHandle) -> io::Result<PathBuf> {
    let mut buffer = vec![0u16; 512];
    loop {
        let capacity = u32::try_from(buffer.len()).map_err(io::Error::other)?;
        // SAFETY: `handle` is borrowed from a live `Dir` or `File` for the
        // duration of the call, and `buffer` holds `capacity` u16s.
        let length = unsafe {
            GetFinalPathNameByHandleW(
                handle as HANDLE,
                buffer.as_mut_ptr(),
                capacity,
                FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
            )
        } as usize;
        if length == 0 {
            return Err(io::Error::last_os_error());
        }
        if length < buffer.len() {
            buffer.truncate(length);
            return Ok(PathBuf::from(OsString::from_wide(&buffer)));
        }
        // Too small: `length` is the size needed, with the terminating NUL.
        buffer.resize(length + 1, 0);
    }
}

/// Reads a fixed-size information class of an open file.
fn information<T>(handle: RawHandle, class: i32) -> io::Result<T> {
    let mut value = MaybeUninit::<T>::zeroed();
    let size = u32::try_from(mem::size_of::<T>()).map_err(io::Error::other)?;
    // SAFETY: the buffer is `size` bytes of a `T` that is plain old data
    // (a `FILE_*_INFO` struct of integers), valid when zeroed, and the
    // handle is borrowed from a live file or directory.
    let ok = unsafe {
        GetFileInformationByHandleEx(handle as HANDLE, class, value.as_mut_ptr().cast(), size)
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the call succeeded and filled the struct; zeroed was valid too.
    Ok(unsafe { value.assume_init() })
}

/// Which file a handle is: the volume serial number and the 128-bit file ID
/// (`FILE_ID_INFO`, NTFS and ReFS), or the 64-bit file index from
/// `GetFileInformationByHandle` where the volume has no 128-bit IDs (FAT).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FileId {
    pub(crate) volume: u64,
    pub(crate) id: [u8; 16],
}

pub(crate) fn file_id(file: &File) -> io::Result<FileId> {
    handle_id(file.as_raw_handle())
}

/// The identity of an open folder, for the recovery store's volume check.
pub(crate) fn dir_id(directory: &Dir) -> io::Result<FileId> {
    handle_id(directory.as_raw_handle())
}

fn handle_id(handle: RawHandle) -> io::Result<FileId> {
    if let Ok(info) = information::<FILE_ID_INFO>(handle, FileIdInfo) {
        return Ok(FileId {
            volume: info.VolumeSerialNumber,
            id: info.FileId.Identifier,
        });
    }
    let info = by_handle_information(handle)?;
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    let mut id = [0; 16];
    id[..8].copy_from_slice(&index.to_le_bytes());
    Ok(FileId {
        volume: u64::from(info.dwVolumeSerialNumber),
        id,
    })
}

fn by_handle_information(handle: RawHandle) -> io::Result<BY_HANDLE_FILE_INFORMATION> {
    let mut info = MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::zeroed();
    // SAFETY: `info` is a writable BY_HANDLE_FILE_INFORMATION and the handle
    // is borrowed from a live file or directory.
    if unsafe { GetFileInformationByHandle(handle as HANDLE, info.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the call succeeded and filled the struct.
    Ok(unsafe { info.assume_init() })
}

/// The number of names the file has (`nNumberOfLinks`). A note with a name
/// besides its own, or a recovery record's link, has more than one.
pub(crate) fn link_count(file: &File) -> io::Result<u32> {
    Ok(by_handle_information(file.as_raw_handle())?.nNumberOfLinks)
}

/// A file's identity and NTFS change time (`FILE_BASIC_INFO.ChangeTime`,
/// updated by every write and attribute change and not settable by ordinary
/// tools), for sync and tag scans: the Windows counterpart of inode and
/// `ctime`.
pub(crate) fn identity(file: &File) -> io::Result<(FileId, i64)> {
    let changed = information::<FILE_BASIC_INFO>(file.as_raw_handle(), FileBasicInfo)?.ChangeTime;
    Ok((file_id(file)?, changed))
}

fn attributes(file: &File) -> io::Result<u32> {
    Ok(
        information::<FILE_BASIC_INFO>(file.as_raw_handle(), FileBasicInfo)?.FileAttributes
            & KEPT_ATTRIBUTES,
    )
}

/// What a save keeps of a file besides its bytes: the kept attributes and
/// the named streams with their sizes. Recorded before a save and compared
/// again before the replace.
pub(crate) fn fingerprint(file: &File) -> io::Result<String> {
    Ok(format!(
        "{:#x}:{:?}",
        attributes(file)?,
        named_streams(file)?
    ))
}

fn set_attributes(file: &File, attributes: u32) -> io::Result<()> {
    let info = FILE_BASIC_INFO {
        // Zero times leave them unchanged.
        CreationTime: 0,
        LastAccessTime: 0,
        LastWriteTime: 0,
        ChangeTime: 0,
        FileAttributes: if attributes == 0 {
            FILE_ATTRIBUTE_NORMAL
        } else {
            attributes
        },
    };
    let size = u32::try_from(mem::size_of::<FILE_BASIC_INFO>()).map_err(io::Error::other)?;
    // SAFETY: `info` is a valid FILE_BASIC_INFO of `size` bytes that lives
    // until the call returns; the handle is borrowed from a live `File`.
    let ok = unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle() as HANDLE,
            FileBasicInfo,
            (&raw const info).cast(),
            size,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// The named data streams of a file (`:name:$DATA`) with their sizes,
/// sorted; the unnamed main stream is left out. Volumes without streams
/// (FAT) report none.
fn named_streams(file: &File) -> io::Result<Vec<(OsString, u64)>> {
    // `u64` elements keep the buffer aligned for FILE_STREAM_INFO.
    let mut buffer = vec![0u64; 512];
    loop {
        let size = u32::try_from(buffer.len() * 8).map_err(io::Error::other)?;
        // SAFETY: `buffer` is `size` writable bytes, 8-byte aligned, and the
        // handle is borrowed from a live `File`.
        let ok = unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle() as HANDLE,
                FileStreamInfo,
                buffer.as_mut_ptr().cast(),
                size,
            )
        };
        if ok != 0 {
            break;
        }
        let error = io::Error::last_os_error();
        match error.raw_os_error().map(|code| code as u32) {
            Some(ERROR_MORE_DATA) if buffer.len() < (1 << 20) => {
                buffer.resize(buffer.len() * 4, 0);
            }
            Some(
                ERROR_HANDLE_EOF
                | ERROR_INVALID_PARAMETER
                | ERROR_INVALID_FUNCTION
                | ERROR_NOT_SUPPORTED,
            ) => return Ok(Vec::new()),
            _ => return Err(error),
        }
    }
    let bytes: &[u8] = {
        let length = buffer.len() * 8;
        // SAFETY: a `[u64]` buffer of `length / 8` elements is `length`
        // initialized bytes.
        unsafe { std::slice::from_raw_parts(buffer.as_ptr().cast::<u8>(), length) }
    };
    let header = mem::offset_of!(FILE_STREAM_INFO, StreamName);
    let mut streams = Vec::new();
    let mut offset = 0usize;
    loop {
        if offset + header > bytes.len() || !offset.is_multiple_of(8) {
            return Err(io::Error::other("malformed stream information"));
        }
        // SAFETY: `offset` is 8-byte aligned and the header fits in the
        // buffer; the system wrote a FILE_STREAM_INFO there.
        let entry = unsafe { &*bytes.as_ptr().add(offset).cast::<FILE_STREAM_INFO>() };
        let name_bytes = entry.StreamNameLength as usize;
        let name_start = offset + header;
        if name_start + name_bytes > bytes.len() {
            return Err(io::Error::other("malformed stream information"));
        }
        let name: Vec<u16> = bytes[name_start..name_start + name_bytes]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| u16::from_le_bytes(*pair))
            .collect();
        let name = OsString::from_wide(&name);
        if name != "::$DATA" {
            streams.push((name, u64::try_from(entry.StreamSize).unwrap_or(u64::MAX)));
        }
        if entry.NextEntryOffset == 0 {
            break;
        }
        offset += entry.NextEntryOffset as usize;
    }
    streams.sort();
    Ok(streams)
}

fn stream_path(file: &File, stream: &OsStr) -> io::Result<PathBuf> {
    let mut path = final_path(file.as_raw_handle())?.into_os_string();
    path.push(stream);
    Ok(PathBuf::from(path))
}

/// Gives the staged file the note's attributes and alternate data streams.
pub(crate) fn copy_metadata(original: &File, staged: &File) -> io::Result<()> {
    let streams = named_streams(original)?;
    if streams.iter().any(|(_, size)| *size > MAX_STREAM_BYTES) {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "note has an alternate data stream too large to keep",
        ));
    }
    for (stream, _) in &streams {
        let mut bytes = Vec::new();
        std::fs::File::open(stream_path(original, stream)?)?
            .take(MAX_STREAM_BYTES + 1)
            .read_to_end(&mut bytes)?;
        let mut copy = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(stream_path(staged, stream)?)?;
        copy.write_all(&bytes)?;
        copy.sync_all()?;
    }
    let original_attributes = attributes(original)?;
    if attributes(staged)? != original_attributes {
        set_attributes(staged, original_attributes)?;
    }
    Ok(())
}

/// Refuses a save when the note's attributes or streams changed after
/// staging.
pub(crate) fn verify(current: &File, staged: &File) -> io::Result<()> {
    if attributes(current)? != attributes(staged)?
        || named_streams(current)? != named_streams(staged)?
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "note attributes or alternate data streams changed during save",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::{fs, os::windows::fs::OpenOptionsExt, thread, time::Duration};

    use cap_std::ambient_authority;

    use super::*;

    fn fixture() -> (tempfile::TempDir, Dir) {
        let root = tempfile::tempdir().unwrap();
        let dir = Dir::open_ambient_dir(root.path(), ambient_authority()).unwrap();
        (root, dir)
    }

    #[test]
    fn replace_swaps_in_the_staged_file_and_its_identity() {
        let (root, dir) = fixture();
        fs::write(root.path().join("note.md"), "\u{feff}old\r\n").unwrap();
        fs::write(root.path().join(".staged.tmp"), "new\n").unwrap();
        let before = file_id(&dir.open("note.md").unwrap()).unwrap();
        assert_eq!(before, file_id(&dir.open("note.md").unwrap()).unwrap());
        let staged = file_id(&dir.open(".staged.tmp").unwrap()).unwrap();

        replace(&dir, ".staged.tmp".as_ref(), "note.md".as_ref()).unwrap();

        assert_eq!(fs::read(root.path().join("note.md")).unwrap(), b"new\n");
        assert!(!root.path().join(".staged.tmp").exists());
        let after = file_id(&dir.open("note.md").unwrap()).unwrap();
        assert_eq!(after, staged);
        assert_ne!(after, before);
    }

    #[test]
    fn rename_no_replace_refuses_an_existing_target() {
        let (root, dir) = fixture();
        fs::write(root.path().join("a.md"), "a").unwrap();
        fs::write(root.path().join("b.md"), "b").unwrap();
        let error = rename_no_replace(&dir, "a.md".as_ref(), &dir, "b.md".as_ref()).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(root.path().join("b.md")).unwrap(), b"b");
        rename_no_replace(&dir, "a.md".as_ref(), &dir, "c.md".as_ref()).unwrap();
        assert_eq!(fs::read(root.path().join("c.md")).unwrap(), b"a");
        assert!(!root.path().join("a.md").exists());
    }

    #[test]
    fn a_note_held_without_share_delete_is_replaced_once_released() {
        let (root, dir) = fixture();
        fs::write(root.path().join("note.md"), "old").unwrap();
        fs::write(root.path().join(".staged.tmp"), "new").unwrap();
        // Like a scanner: read access, sharing reads only.
        let holder = fs::OpenOptions::new()
            .read(true)
            .share_mode(1) // FILE_SHARE_READ
            .open(root.path().join("note.md"))
            .unwrap();
        let release = thread::spawn(move || {
            thread::sleep(Duration::from_millis(60));
            drop(holder);
        });
        replace(&dir, ".staged.tmp".as_ref(), "note.md".as_ref()).unwrap();
        release.join().unwrap();
        assert_eq!(fs::read(root.path().join("note.md")).unwrap(), b"new");
    }

    #[test]
    fn a_note_held_for_good_fails_after_bounded_retries() {
        let (root, dir) = fixture();
        fs::write(root.path().join("note.md"), "old").unwrap();
        fs::write(root.path().join(".staged.tmp"), "new").unwrap();
        let _holder = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(root.path().join("note.md"))
            .unwrap();
        let started = std::time::Instant::now();
        let error = replace(&dir, ".staged.tmp".as_ref(), "note.md".as_ref()).unwrap_err();
        assert!(is_busy(&error), "{error:?}");
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(fs::read(root.path().join("note.md")).unwrap(), b"old");
        assert_eq!(fs::read(root.path().join(".staged.tmp")).unwrap(), b"new");
    }

    #[test]
    fn metadata_copy_keeps_attributes_and_streams() {
        let (root, dir) = fixture();
        fs::write(root.path().join("note.md"), "old").unwrap();
        fs::write(root.path().join(".staged.tmp"), "new").unwrap();
        let note = dir
            .open_with(
                "note.md",
                cap_std::fs::OpenOptions::new().read(true).write(true),
            )
            .unwrap();
        set_attributes(&note, FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_ARCHIVE).unwrap();
        // Volumes or emulators without streams skip that half of the test.
        let streams = fs::write(
            root.path().join("note.md:Zone.Identifier"),
            "[ZoneTransfer]\r\nZoneId=3\r\n",
        )
        .is_ok()
            && !named_streams(&note).unwrap().is_empty();
        let staged = dir
            .open_with(
                ".staged.tmp",
                cap_std::fs::OpenOptions::new().read(true).write(true),
            )
            .unwrap();
        assert!(verify(&note, &staged).is_err());

        copy_metadata(&note, &staged).unwrap();

        verify(&note, &staged).unwrap();
        assert_eq!(
            attributes(&staged).unwrap(),
            FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_ARCHIVE
        );
        if streams {
            assert_eq!(
                fs::read(root.path().join(".staged.tmp:Zone.Identifier")).unwrap(),
                b"[ZoneTransfer]\r\nZoneId=3\r\n"
            );
        } else {
            eprintln!("note: no alternate data streams on this volume");
        }
        set_attributes(&note, FILE_ATTRIBUTE_ARCHIVE).unwrap();
        assert!(verify(&note, &staged).is_err());
    }
}
