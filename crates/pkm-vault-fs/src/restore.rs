//! Reads a ZIP this app made, an export or a daily backup, back into a new
//! folder. Goes through it file by file, so its size does not matter, and
//! compares every file with its checksum before the folder gets its name.
//! A ZIP packed again by another program works too. It never writes into a
//! folder that is there.

use std::{
    collections::{HashMap, HashSet},
    ffi::OsString,
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{Duration, UNIX_EPOCH},
};

use sha2::{Digest, Sha256};

use crate::{
    backup::{BACKUP_SCHEMA, BackupManifest, MANIFEST_NAME},
    export::ExportProgress,
};

const CHUNK: usize = 256 * 1024;
/// Deflate cannot make a file smaller than this part of it.
const MOST_PACKED: u64 = 1032;

/// What a ZIP holds, once all of it has been read and is right.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ArchiveInfo {
    pub files: usize,
    /// Markdown notes among them, without those in the Trash.
    pub notes: usize,
    pub bytes: u64,
    /// When the newest file in it was last changed, in Unix seconds.
    pub newest: i64,
}

/// A finished restore.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Restored {
    pub path: PathBuf,
    pub files: usize,
    /// Files this device cannot hold under their names, such as `a:b.md` on
    /// Windows, and links. They are still in the ZIP.
    pub left_out: Vec<String>,
}

type Progress<'a> = &'a mut dyn FnMut(&ExportProgress) -> bool;

struct Entry {
    name: Vec<u8>,
    folder: bool,
    link: bool,
    method: u16,
    crc: u32,
    packed: u64,
    size: u64,
    offset: u64,
    modified: i64,
}

impl Entry {
    fn shown(&self) -> String {
        String::from_utf8_lossy(&self.name).into_owned()
    }
}

/// Reads all of the ZIP and says what a restore would bring back.
pub fn check_archive<R: Read + Seek>(
    zip: &mut R,
    progress: Progress<'_>,
) -> io::Result<ArchiveInfo> {
    let entries = open(zip, progress)?;
    let mut state = begin(&entries);
    state.checking = true;
    let mut info = ArchiveInfo::default();
    for entry in entries.iter().filter(|entry| !entry.folder && !entry.link) {
        unpack(zip, entry, &mut io::sink(), &mut state, progress)?;
        let name = entry.shown();
        info.files += 1;
        info.bytes += entry.size;
        info.newest = info.newest.max(entry.modified);
        info.notes += usize::from(
            name.to_ascii_lowercase().ends_with(".md")
                && !name.split('/').any(|part| part.starts_with('.')),
        );
    }
    if info.files == 0 {
        return Err(invalid("the archive holds no files"));
    }
    Ok(info)
}

/// Restores the ZIP into a new folder in `parent`, called `name` or, when that
/// is taken, `name 2` and so on. Until everything is there and right it has
/// another name; a restore that fails takes its folder away again.
pub fn restore_archive<R: Read + Seek>(
    zip: &mut R,
    parent: &Path,
    name: &str,
    progress: Progress<'_>,
) -> io::Result<Restored> {
    if name.trim().is_empty() || !fits_here(name) || name.contains(['/', '\\']) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "a folder cannot have that name",
        ));
    }
    let entries = open(zip, progress)?;
    if !entries.iter().any(|entry| !entry.folder && !entry.link) {
        return Err(invalid("the archive holds no files"));
    }
    fs::create_dir_all(parent)?;
    // Before anything is written: a small ZIP can unpack to a full disk.
    if free_space(parent).is_some_and(|free| begin(&entries).total_bytes > free) {
        return Err(io::ErrorKind::StorageFull.into());
    }
    let staged_name = format!(".frostflake-restore-{:016x}", random());
    let staged = parent.join(&staged_name);
    fs::create_dir(&staged)?;
    let result = (|| {
        let (files, left_out) = write_all(zip, &entries, &staged, progress)?;
        keep(&staged)?;
        let directory = cap_std::fs::Dir::open_ambient_dir(parent, cap_std::ambient_authority())?;
        for number in 1..10_000 {
            let free = match number {
                1 => name.to_owned(),
                _ => format!("{name} {number}"),
            };
            if fs::symlink_metadata(parent.join(&free)).is_ok() {
                continue;
            }
            match crate::rename::rename_no_replace(
                &directory,
                staged_name.as_ref(),
                &directory,
                free.as_ref(),
            ) {
                Ok(()) => {
                    #[cfg(unix)]
                    let _ = File::open(parent).and_then(|folder| folder.sync_all());
                    return Ok(Restored {
                        path: parent.join(free),
                        files,
                        left_out,
                    });
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
        Err(io::ErrorKind::AlreadyExists.into())
    })();
    if result.is_err() {
        // Only the folder this call made.
        let _ = fs::remove_dir_all(&staged);
    }
    result
}

fn write_all<R: Read + Seek>(
    zip: &mut R,
    entries: &[Entry],
    root: &Path,
    progress: Progress<'_>,
) -> io::Result<(usize, Vec<String>)> {
    let mut state = begin(entries);
    let (mut files, mut left_out) = (0, Vec::new());
    let mut made: HashSet<PathBuf> = HashSet::new();
    for entry in entries {
        let Some(relative) = path_of(entry).filter(|_| !entry.link) else {
            left_out.push(entry.shown());
            continue;
        };
        let target = root.join(relative);
        let folder = if entry.folder {
            Some(target.as_path())
        } else {
            target.parent()
        };
        if let Some(folder) = folder
            && !made.contains(folder)
        {
            match fs::create_dir_all(folder) {
                Ok(()) => drop(made.insert(folder.to_path_buf())),
                Err(error) if cannot_hold(&error) => {
                    left_out.push(entry.shown());
                    continue;
                }
                Err(error) => return Err(error),
            }
        }
        if entry.folder {
            continue;
        }
        let mut file = match File::create_new(&target) {
            Ok(file) => file,
            // Two names that are one on this disk: the first keeps it.
            Err(error) if cannot_hold(&error) => {
                left_out.push(entry.shown());
                continue;
            }
            Err(error) => return Err(error),
        };
        unpack(zip, entry, &mut file, &mut state, progress)?;
        if let Ok(seconds) = u64::try_from(entry.modified)
            && seconds > 0
        {
            // Notes show when they were last changed.
            let _ = file.set_modified(UNIX_EPOCH + Duration::from_secs(seconds));
        }
        #[cfg(not(any(target_os = "linux", target_os = "android")))]
        file.sync_all()?;
        files += 1;
    }
    Ok((files, left_out))
}

/// Everything below is on the disk, not only on its way there.
fn keep(folder: &Path) -> io::Result<()> {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    rustix::fs::syncfs(File::open(folder)?)?;
    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    let _ = folder;
    Ok(())
}

/// What is free for this user, or None where the system does not say.
#[cfg(unix)]
fn free_space(folder: &Path) -> Option<u64> {
    let there = rustix::fs::statvfs(folder).ok()?;
    // Some network folders say that they hold nothing at all.
    (there.f_blocks > 0).then(|| there.f_bavail.saturating_mul(there.f_frsize))
}

#[cfg(windows)]
fn free_space(folder: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let path: Vec<u16> = folder.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0;
    // SAFETY: the path ends with a zero and both outlive the call.
    let said = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (said != 0).then_some(free)
}

fn cannot_hold(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::AlreadyExists
            | io::ErrorKind::InvalidFilename
            | io::ErrorKind::NotADirectory
    )
}

fn begin(entries: &[Entry]) -> ExportProgress {
    let files = entries.iter().filter(|entry| !entry.folder && !entry.link);
    ExportProgress {
        total_files: files.clone().count(),
        total_bytes: files.map(|entry| entry.size).sum(),
        ..ExportProgress::default()
    }
}

/// The path below the new folder, or None when this system has no such name.
fn path_of(entry: &Entry) -> Option<PathBuf> {
    let mut path = PathBuf::new();
    for part in entry
        .name
        .split(|byte| *byte == b'/')
        .filter(|part| !part.is_empty())
    {
        #[cfg(unix)]
        let part: OsString = std::os::unix::ffi::OsStringExt::from_vec(part.to_vec());
        #[cfg(not(unix))]
        let part: OsString = std::str::from_utf8(part).ok()?.into();
        if part.to_str().is_some_and(|part| !fits_here(part)) {
            return None;
        }
        path.push(part);
    }
    Some(path)
}

/// On Windows `a:b` would be written as a hidden stream of `a`.
fn fits_here(name: &str) -> bool {
    if !cfg!(windows) {
        return true;
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or(name)
        .trim_end()
        .to_ascii_uppercase();
    let numbered = stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"));
    let device = matches!(
        &*stem,
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$" | "CLOCK$"
    ) || numbered.is_some_and(|number| {
        let mut digits = number.chars();
        digits
            .next()
            .is_some_and(|digit| digit.is_ascii_digit() || "¹²³".contains(digit))
            && digits.next().is_none()
    });
    !device
        && !name.ends_with(['.', ' '])
        && !name.contains(|c: char| c < ' ' || "<>:\"|?*\\".contains(c))
}

/// Writes one file and compares it with its checksum and size.
fn unpack<R: Read + Seek>(
    zip: &mut R,
    entry: &Entry,
    out: &mut dyn Write,
    state: &mut ExportProgress,
    progress: Progress<'_>,
) -> io::Result<()> {
    let mut data = data_of(zip, entry)?;
    let mut buffer = vec![0; (CHUNK as u64).min(entry.size + 1) as usize];
    let mut crc = crc32fast::Hasher::new();
    let mut size = 0;
    loop {
        let read = data.read(&mut buffer).map_err(|error| match error.kind() {
            io::ErrorKind::UnexpectedEof | io::ErrorKind::InvalidInput => damaged(),
            _ => error,
        })?;
        if read == 0 {
            break;
        }
        size += read as u64;
        // Never more than it said, however far it would unpack.
        if size > entry.size {
            return Err(damaged());
        }
        crc.update(&buffer[..read]);
        out.write_all(&buffer[..read])?;
        state.bytes += read as u64;
        if !progress(state) {
            return Err(io::ErrorKind::Interrupted.into());
        }
    }
    if size != entry.size || crc.finalize() != entry.crc {
        return Err(damaged());
    }
    state.files += 1;
    Ok(())
}

fn data_of<'a, R: Read + Seek>(zip: &'a mut R, entry: &Entry) -> io::Result<Box<dyn Read + 'a>> {
    zip.seek(SeekFrom::Start(entry.offset))?;
    let mut head = [0; 30];
    zip.read_exact(&mut head).map_err(cut)?;
    if long(&head, 0) != 0x0403_4b50 {
        return Err(damaged());
    }
    let skip = u64::from(short(&head, 26)) + u64::from(short(&head, 28));
    zip.seek(SeekFrom::Start(entry.offset + 30 + skip))?;
    let packed = zip.take(entry.packed);
    match entry.method {
        0 => Ok(Box::new(packed)),
        8 => Ok(Box::new(flate2::read::DeflateDecoder::new(packed))),
        _ => Err(unsupported("a file in it is packed in an unknown way")),
    }
}

/// The files of the ZIP. A daily backup of before 2027 also has a list with
/// their checksums; it is compared and then left out.
fn open<R: Read + Seek>(zip: &mut R, progress: Progress<'_>) -> io::Result<Vec<Entry>> {
    let mut entries = directory(zip)?;
    let mut seen = HashSet::new();
    let mut names = 0;
    for entry in &entries {
        let name = entry.name.strip_suffix(b"/").unwrap_or(&entry.name);
        let safe = !name.is_empty()
            && name.split(|byte| *byte == b'/').all(|part| {
                !part.is_empty() && part != b"." && part != b".." && !part.contains(&0)
            });
        if !safe || !seen.insert(name.to_vec()) {
            return Err(invalid("the archive has an unsafe file name"));
        }
        names += entry.name.len() as u64;
    }
    let Some(at) = entries
        .iter()
        .position(|entry| entry.name == MANIFEST_NAME.as_bytes())
    else {
        return Ok(entries);
    };
    // The list has a line for each file, with its name (at most six times as
    // long in JSON). Anything longer is somebody's own file, and is not read
    // into memory.
    if entries[at].size > 4096 + 512 * entries.len() as u64 + 6 * names {
        return Ok(entries);
    }
    let mut state = begin(&entries);
    state.checking = true;
    let mut text = Vec::new();
    unpack(zip, &entries[at], &mut text, &mut state, progress)?;
    // Somebody's own file may have that name.
    let Ok(manifest) = serde_json::from_slice::<BackupManifest>(&text) else {
        return Ok(entries);
    };
    if manifest.schema != BACKUP_SCHEMA {
        return Err(unsupported("the backup is of an unknown kind"));
    }
    entries.remove(at);
    let listed: HashMap<&[u8], _> = manifest
        .entries
        .iter()
        .map(|row| (row.path.as_bytes(), row))
        .collect();
    if listed.len() != entries.len() {
        return Err(damaged());
    }
    for entry in &entries {
        let row = listed.get(&entry.name[..]).ok_or_else(damaged)?;
        let mut sum = Summed(Sha256::new());
        unpack(zip, entry, &mut sum, &mut state, progress)?;
        if row.size != entry.size || row.sha256 != format!("{:x}", sum.0.finalize()) {
            return Err(damaged());
        }
    }
    Ok(entries)
}

struct Summed(Sha256);

impl Write for Summed {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.update(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// The list at the end of the ZIP. One that was cut off has none.
fn directory<R: Read + Seek>(zip: &mut R) -> io::Result<Vec<Entry>> {
    let length = zip.seek(SeekFrom::End(0))?;
    let tail_at = length.saturating_sub(22 + 65_535 + 20);
    zip.seek(SeekFrom::Start(tail_at))?;
    let mut tail = Vec::new();
    zip.take(length - tail_at).read_to_end(&mut tail)?;
    let end = (0..=tail.len().checked_sub(22).ok_or_else(damaged)?)
        .rev()
        .find(|at| {
            long(&tail, *at) == 0x0605_4b50
                && at + 22 + usize::from(short(&tail, at + 20)) == tail.len()
        })
        .ok_or_else(damaged)?;
    let mut count = u64::from(short(&tail, end + 10));
    let mut size = u64::from(long(&tail, end + 12));
    let mut offset = u64::from(long(&tail, end + 16));
    if end >= 20 && long(&tail, end - 20) == 0x0706_4b50 {
        zip.seek(SeekFrom::Start(wide(&tail, end - 12)))?;
        let mut large = [0; 56];
        zip.read_exact(&mut large).map_err(cut)?;
        if long(&large, 0) != 0x0606_4b50 {
            return Err(damaged());
        }
        (count, size, offset) = (wide(&large, 32), wide(&large, 40), wide(&large, 48));
    }
    if offset.checked_add(size).is_none_or(|end| end > length) {
        return Err(damaged());
    }
    zip.seek(SeekFrom::Start(offset))?;
    // Read entry by entry: what the ZIP says about itself costs no memory
    // until it is there.
    let mut list = io::BufReader::with_capacity(CHUNK, zip.take(size));
    let mut entries = Vec::new();
    let (mut at, mut total) = (0, 0_u64);
    while at < size {
        let mut head = [0; 46];
        list.read_exact(&mut head).map_err(cut)?;
        let head = &head[..];
        if long(head, 0) != 0x0201_4b50 {
            return Err(damaged());
        }
        if short(head, 8) & 1 != 0 {
            return Err(unsupported("the archive has a password"));
        }
        let (name, extra, comment) = (
            usize::from(short(head, 28)),
            usize::from(short(head, 30)),
            usize::from(short(head, 32)),
        );
        let mut rest = vec![0; name + extra + comment];
        list.read_exact(&mut rest).map_err(cut)?;
        let rest = &rest[..name + extra];
        let (mut stored, extra_bytes) = (rest[..name].to_vec(), &rest[name..]);
        let made_on_unix = head[5] == 3;
        let mode = long(head, 38) >> 16;
        if !made_on_unix {
            // Some Windows programs write `\` between folders.
            for byte in &mut stored {
                if *byte == b'\\' {
                    *byte = b'/';
                }
            }
        }
        let mut entry = Entry {
            folder: stored.ends_with(b"/"),
            name: stored,
            link: made_on_unix && mode & 0o170_000 == 0o120_000,
            method: short(head, 10),
            modified: dos_seconds(short(head, 12), short(head, 14)),
            crc: long(head, 16),
            packed: u64::from(long(head, 20)),
            size: u64::from(long(head, 24)),
            offset: u64::from(long(head, 42)),
        };
        extras(extra_bytes, &mut entry)?;
        // What cannot be true is not tried: the data lies before the list, and
        // is not smaller than such a file can get.
        let fits = entry
            .offset
            .checked_add(30)
            .and_then(|start| start.checked_add(entry.packed))
            .is_some_and(|end| end <= offset);
        let holds = match entry.method {
            0 => entry.size == entry.packed,
            _ => entry.size / MOST_PACKED <= entry.packed,
        };
        total = total
            .checked_add(entry.size)
            .filter(|_| fits && holds)
            .ok_or_else(damaged)?;
        entries.push(entry);
        at += 46 + (name + extra + comment) as u64;
    }
    // A count of 65,535 can also mean that there are more.
    if entries.len() as u64 != count && count != 0xffff {
        return Err(damaged());
    }
    Ok(entries)
}

/// The numbers that did not fit, and the exact time.
fn extras(mut extra: &[u8], entry: &mut Entry) -> io::Result<()> {
    while extra.len() >= 4 {
        let (kind, length) = (short(extra, 0), usize::from(short(extra, 2)));
        let Some(field) = extra.get(4..4 + length) else {
            break;
        };
        if kind == 1 {
            let mut at = 0;
            for number in [&mut entry.size, &mut entry.packed, &mut entry.offset] {
                if *number == u64::from(u32::MAX) {
                    if field.len() < at + 8 {
                        return Err(damaged());
                    }
                    *number = wide(field, at);
                    at += 8;
                }
            }
        } else if kind == 0x5455 && field.len() >= 5 && field[0] & 1 == 1 {
            entry.modified = i64::from(long(field, 1) as i32);
        }
        extra = &extra[4 + length..];
    }
    Ok(())
}

/// The format's own time has no zone; it is read as UTC, as the app writes it.
fn dos_seconds(time: u16, date: u16) -> i64 {
    let (year, month, day) = (
        1980 + i64::from(date >> 9),
        i64::from(date >> 5 & 15).max(1),
        i64::from(date & 31).max(1),
    );
    let shifted = if month > 2 { year } else { year - 1 };
    let era = shifted / 400;
    let of_era = shifted - era * 400;
    let of_year = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let days = era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year - 719_468;
    days * 86_400
        + i64::from(time >> 11) * 3600
        + i64::from(time >> 5 & 63) * 60
        + i64::from(time & 31) * 2
}

fn random() -> u64 {
    let digest = Sha256::digest(format!(
        "{}{:?}",
        std::process::id(),
        std::time::SystemTime::now()
    ));
    wide(&digest, 0)
}

fn short(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn long(bytes: &[u8], at: usize) -> u32 {
    u32::from(short(bytes, at)) | u32::from(short(bytes, at + 2)) << 16
}

fn wide(bytes: &[u8], at: usize) -> u64 {
    u64::from(long(bytes, at)) | u64::from(long(bytes, at + 4)) << 32
}

fn cut(error: io::Error) -> io::Error {
    if error.kind() == io::ErrorKind::UnexpectedEof {
        damaged()
    } else {
        error
    }
}

fn damaged() -> io::Error {
    invalid("the archive is damaged")
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn unsupported(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::Unsupported, message)
}
