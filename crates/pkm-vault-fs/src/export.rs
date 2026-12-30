//! "Export my vault": the whole vault as one ordinary ZIP file.
//!
//! This takes every file, including folders such as `.git`, never removes an
//! older file, and goes through the vault file by file, so the size of the
//! vault does not matter. The daily backup (`backup.rs`) is written the same
//! way, without what other programs can make again. `restore.rs` reads both. What it leaves out is counted and
//! told: temporary files, links (they can lead out of the vault), and the
//! Trash unless it is asked for.
//!
//! The archive is written front to back without seeking, so it can go to an
//! Android document as well as to a file. A file that changes while it is
//! read is written again further on; the first copy stays behind as bytes no
//! directory entry points to, which the format allows. Nothing is reported
//! as done before [`check_export`] has read the archive back.

use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use sha2::{Digest, Sha256};

/// Read in one go up to this size; a larger file is read twice instead of
/// being held in memory.
const WHOLE: u64 = 4 * 1024 * 1024;
const CHUNK: usize = 256 * 1024;
const TRIES: usize = 3;
/// From here on a number does not fit the format's 32-bit fields.
const ZIP64: u64 = 0xffff_ffff;

/// The last second of 2107, the end of the format's own calendar.
const MAX_TIME: i64 = 4_354_819_199;

/// How far an export is. Returning false from its callback stops the export.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ExportProgress {
    pub files: usize,
    pub total_files: usize,
    pub bytes: u64,
    pub total_bytes: u64,
    /// The archive is written and is being read back.
    pub checking: bool,
}

/// What an export holds and what it left out.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExportReport {
    pub files: usize,
    /// Size of the ZIP file.
    pub size: u64,
    /// Temporary files left out.
    pub temporary: usize,
    /// Links left out.
    pub links: usize,
}

/// The archive as it was written, to compare the file on the disk with.
#[derive(Debug, Default)]
pub struct ExportRecord {
    entries: Vec<Entry>,
    report: ExportReport,
    /// Where the directory starts.
    directory: u64,
    zip64: u64,
}

#[derive(Debug)]
struct Entry {
    /// As it stands in the archive: `/` between folders, one at the end of a folder.
    name: Vec<u8>,
    folder: bool,
    size: u64,
    crc: u32,
    sha256: [u8; 32],
    offset: u64,
    /// Unix seconds.
    modified: i64,
    mode: u32,
}

struct Found {
    path: PathBuf,
    name: Vec<u8>,
    folder: bool,
    size: u64,
    modified: i64,
    mode: u32,
}

#[derive(Default)]
struct Listing {
    found: Vec<Found>,
    temporary: usize,
    links: usize,
}

/// The name while it is written; `backup.rs` takes one that was cut off away.
pub(crate) const STAGED_PREFIX: &str = ".frostflake-export-";

type Progress<'a> = &'a mut dyn FnMut(&ExportProgress) -> bool;

/// Exports the vault at `root` to the new file `target`, outside the vault.
/// The file gets its name only once it has been read back and is right, and
/// it never takes the place of another file.
pub fn export_vault(
    root: &Path,
    target: &Path,
    include_trash: bool,
    progress: Progress<'_>,
) -> io::Result<ExportReport> {
    export_as(root, target, include_trash, false, progress)
}

pub(crate) fn export_as(
    root: &Path,
    target: &Path,
    include_trash: bool,
    daily: bool,
    progress: Progress<'_>,
) -> io::Result<ExportReport> {
    let folder = match target.parent().ok_or(io::ErrorKind::InvalidInput)? {
        here if here.as_os_str().is_empty() => Path::new("."),
        folder => folder,
    };
    let name = target.file_name().ok_or(io::ErrorKind::InvalidInput)?;
    if fs::canonicalize(folder)?.starts_with(fs::canonicalize(root)?) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the export would become part of the vault",
        ));
    }
    if fs::symlink_metadata(target).is_ok() {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    let mut random = [0u8; 8];
    random.copy_from_slice(
        &Sha256::digest(format!(
            "{}{:?}",
            std::process::id(),
            std::time::SystemTime::now()
        ))[..8],
    );
    let staged_name = format!("{STAGED_PREFIX}{:016x}.tmp", u64::from_le_bytes(random));
    let staged = folder.join(&staged_name);
    let result = (|| {
        let mut file = File::create_new(&staged)?;
        let record = write_as(root, include_trash, daily, &mut file, progress)?;
        file.sync_all()?;
        drop(file);
        let report = check_export(&record, &mut File::open(&staged)?, progress)?;
        let directory = cap_std::fs::Dir::open_ambient_dir(folder, cap_std::ambient_authority())?;
        match crate::rename::rename_no_replace(&directory, staged_name.as_ref(), &directory, name) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => return Err(error),
            // A USB stick's file system may know neither way of not replacing a file.
            Err(_)
                if fs::symlink_metadata(target)
                    .is_err_and(|error| error.kind() == io::ErrorKind::NotFound) =>
            {
                fs::rename(&staged, target)?;
            }
            Err(error) => return Err(error),
        }
        #[cfg(unix)]
        if let Ok(folder) = File::open(folder) {
            let _ = folder.sync_all();
        }
        Ok(report)
    })();
    if result.is_err() {
        // Only the file this call made.
        let _ = fs::remove_file(&staged);
    }
    result
}

/// Writes the archive, front to back.
pub fn write_export(
    root: &Path,
    include_trash: bool,
    out: &mut dyn Write,
    progress: Progress<'_>,
) -> io::Result<ExportRecord> {
    write_as(root, include_trash, false, out, progress)
}

pub(crate) fn write_as(
    root: &Path,
    include_trash: bool,
    daily: bool,
    out: &mut dyn Write,
    progress: Progress<'_>,
) -> io::Result<ExportRecord> {
    write_with(root, include_trash, daily, out, progress, ZIP64)
}

fn write_with(
    root: &Path,
    include_trash: bool,
    daily: bool,
    out: &mut dyn Write,
    progress: Progress<'_>,
    zip64: u64,
) -> io::Result<ExportRecord> {
    let mut out = Counted { out, at: 0 };
    let mut record = ExportRecord {
        zip64,
        ..ExportRecord::default()
    };
    let mut written: HashSet<Vec<u8>> = HashSet::new();
    let mut state = ExportProgress::default();
    // Again until nothing is new: a file renamed meanwhile was perhaps
    // listed under neither name, and must not be missing.
    for round in 0.. {
        let listing = list(root, include_trash, daily)?;
        record.report.temporary = listing.temporary;
        record.report.links = listing.links;
        let new: Vec<Found> = listing
            .found
            .into_iter()
            .filter(|found| !written.contains(&found.name))
            .collect();
        if new.is_empty() {
            break;
        }
        if round > 20 {
            return Err(io::Error::other("the vault keeps changing"));
        }
        state.total_files += new.iter().filter(|found| !found.folder).count();
        state.total_bytes += new.iter().map(|found| found.size).sum::<u64>();
        for found in new {
            let expected = found.size;
            let before = state;
            let mut tick = |bytes: u64| {
                state.bytes = before.bytes + bytes.min(expected);
                go_on(progress(&state))
            };
            let added = add(&found, &mut out, zip64, &mut tick)?;
            state = before;
            if let Some(entry) = added {
                record.entries.push(entry);
                state.bytes += expected;
                state.files += usize::from(!found.folder);
                written.insert(found.name);
            } else {
                // Gone, or about to be replaced: a file that is back under
                // this name in the next round is taken then.
                state.total_files -= 1;
                state.total_bytes -= expected;
            }
            go_on(progress(&state))?;
        }
    }
    let directory = out.at;
    for entry in &record.entries {
        out.write_all(&central_header(entry, zip64))?;
    }
    let size = out.at - directory;
    out.write_all(&end_of_archive(
        record.entries.len() as u64,
        size,
        directory,
        zip64,
    ))?;
    out.flush()?;
    record.directory = directory;
    record.report.size = out.at;
    record.report.files = record.entries.iter().filter(|entry| !entry.folder).count();
    Ok(record)
}

/// Reads the whole archive back and compares it with what was written.
pub fn check_export<R: Read + Seek>(
    record: &ExportRecord,
    file: &mut R,
    progress: Progress<'_>,
) -> io::Result<ExportReport> {
    let size = file.seek(SeekFrom::End(0))?;
    if size != record.report.size {
        return Err(wrong());
    }
    let (count, directory) = (record.entries.len() as u64, record.directory);
    file.seek(SeekFrom::Start(directory))?;
    let mut reader = io::BufReader::with_capacity(CHUNK, &mut *file);
    let mut read = 0;
    for entry in &record.entries {
        let expected = central_header(entry, record.zip64);
        let mut found = vec![0; expected.len()];
        reader.read_exact(&mut found)?;
        read += found.len() as u64;
        if found != expected {
            return Err(wrong());
        }
    }
    let expected = end_of_archive(count, read, directory, record.zip64);
    let mut found = Vec::new();
    reader.read_to_end(&mut found)?;
    if found != expected {
        return Err(wrong());
    }
    let mut state = ExportProgress {
        total_files: record.report.files,
        total_bytes: record.entries.iter().map(|entry| entry.size).sum(),
        checking: true,
        ..ExportProgress::default()
    };
    let mut buffer = vec![0; CHUNK];
    for entry in &record.entries {
        file.seek(SeekFrom::Start(entry.offset))?;
        let expected = local_header(entry, record.zip64);
        let mut found = vec![0; expected.len()];
        file.read_exact(&mut found)?;
        if found != expected {
            return Err(wrong());
        }
        let mut sums = Sums::default();
        let mut left = entry.size;
        while left > 0 {
            let part = left.min(CHUNK as u64) as usize;
            file.read_exact(&mut buffer[..part])?;
            sums.add(&buffer[..part]);
            left -= part as u64;
            state.bytes += part as u64;
            go_on(progress(&state))?;
        }
        if sums.done() != (entry.size, entry.crc, entry.sha256) {
            return Err(wrong());
        }
        state.files += usize::from(!entry.folder);
    }
    Ok(record.report.clone())
}

fn wrong() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "the archive does not read back as it was written",
    )
}

fn go_on(yes: bool) -> io::Result<()> {
    if yes {
        Ok(())
    } else {
        Err(io::ErrorKind::Interrupted.into())
    }
}

/// Whether a file is only a step of somebody's save: Frostflake's own staging
/// files, other programs' `.tmp`, and Chromium's swap files.
pub(crate) fn is_temporary(name: &str) -> bool {
    name.starts_with(".tmp-") || name.ends_with(".tmp") || name.ends_with(".crswap")
}

/// What a daily backup leaves out, because it is no work of the user's: the
/// history of Git, installed packages, and folders marked as a cache, such as
/// Rust's `target`. A folder merely called `build` may hold notes.
fn made_again(name: &str, path: &Path) -> bool {
    matches!(name, ".git" | "node_modules" | ".cache") || path.join("CACHEDIR.TAG").is_file()
}

fn list(root: &Path, include_trash: bool, daily: bool) -> io::Result<Listing> {
    let mut listing = Listing::default();
    let mut folders = vec![(root.to_path_buf(), Vec::new())];
    while let Some((folder, prefix)) = folders.pop() {
        let entries = match fs::read_dir(&folder) {
            Ok(entries) => entries,
            // Moved or deleted since it was listed; the next round finds it.
            Err(error) if error.kind() == io::ErrorKind::NotFound && folder != root => continue,
            Err(error) => return Err(error),
        };
        let mut inside = entries.collect::<io::Result<Vec<_>>>()?;
        inside.sort_by_key(fs::DirEntry::file_name);
        let empty = inside.is_empty();
        for item in inside {
            let name = item.file_name();
            let path = item.path();
            let meta = match fs::symlink_metadata(&path) {
                Ok(meta) => meta,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error),
            };
            if meta.is_symlink() {
                listing.links += 1;
                continue;
            }
            let shown = name.to_string_lossy();
            let trash = prefix.is_empty() && matches!(&*shown, ".trash" | ".trash-meta");
            if trash && !include_trash {
                continue;
            }
            let mut stored = prefix.clone();
            stored.extend_from_slice(&name_bytes(&name));
            if daily && meta.is_dir() && made_again(&shown, &path) {
                continue;
            }
            if meta.is_dir() {
                stored.push(b'/');
                folders.push((path, stored));
            } else if !meta.is_file() {
                // A socket or a pipe holds nothing.
            } else if is_temporary(&shown) {
                listing.temporary += 1;
            } else {
                listing.found.push(found(path, stored, &meta));
            }
        }
        // A folder with files in it is there because of them.
        if empty && !prefix.is_empty() {
            match fs::symlink_metadata(&folder) {
                Ok(meta) => listing.found.push(found(folder, prefix, &meta)),
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
    }
    listing.found.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(listing)
}

fn found(path: PathBuf, name: Vec<u8>, meta: &fs::Metadata) -> Found {
    #[cfg(unix)]
    let mode = std::os::unix::fs::MetadataExt::mode(meta);
    #[cfg(not(unix))]
    let mode = if meta.is_dir() { 0o040_755 } else { 0o100_644 };
    Found {
        path,
        name,
        folder: meta.is_dir(),
        size: if meta.is_dir() { 0 } else { meta.len() },
        modified: meta
            .modified()
            .ok()
            .and_then(|at| at.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |at| at.as_secs() as i64),
        mode,
    }
}

/// The exact name; Linux allows ones that are not text.
fn name_bytes(name: &std::ffi::OsStr) -> Vec<u8> {
    #[cfg(unix)]
    return std::os::unix::ffi::OsStrExt::as_bytes(name).to_vec();
    #[cfg(not(unix))]
    name.to_string_lossy().into_owned().into_bytes()
}

/// Adds one file; None when it is gone.
fn add(
    found: &Found,
    out: &mut Counted<'_>,
    zip64: u64,
    tick: &mut dyn FnMut(u64) -> io::Result<()>,
) -> io::Result<Option<Entry>> {
    let entry = |(size, crc, sha256): (u64, u32, [u8; 32]), offset| Entry {
        name: found.name.clone(),
        folder: found.folder,
        size,
        crc,
        sha256,
        offset,
        modified: found.modified,
        mode: found.mode,
    };
    if found.folder {
        let entry = entry(Sums::default().done(), out.at);
        out.write_all(&local_header(&entry, zip64))?;
        return Ok(Some(entry));
    }
    let mut buffer = Vec::new();
    for _ in 0..TRIES {
        let mut file = match File::open(&found.path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        if file.metadata()?.len() <= WHOLE {
            buffer.clear();
            (&mut file).take(WHOLE + 1).read_to_end(&mut buffer)?;
            if buffer.len() as u64 <= WHOLE {
                let mut sums = Sums::default();
                sums.add(&buffer);
                let entry = entry(sums.done(), out.at);
                out.write_all(&local_header(&entry, zip64))?;
                out.write_all(&buffer)?;
                return Ok(Some(entry));
            }
            file.seek(SeekFrom::Start(0))?;
        }
        // The header comes before the bytes and holds their sum, so a large
        // file is read once for the sum and once to be written.
        buffer.resize(CHUNK, 0);
        let mut first = Sums::default();
        copy(&mut file, &mut buffer, u64::MAX, &mut |part| {
            first.add(part);
            tick(first.size / 2)
        })?;
        let sums = first.done();
        let entry = entry(sums, out.at);
        out.write_all(&local_header(&entry, zip64))?;
        file.seek(SeekFrom::Start(0))?;
        let mut second = Sums::default();
        copy(&mut file, &mut buffer, sums.0, &mut |part| {
            second.add(part);
            out.write_all(part)?;
            tick(sums.0 / 2 + second.size / 2)
        })?;
        if second.done() == sums {
            return Ok(Some(entry));
        }
    }
    Err(io::Error::other(format!(
        "{} keeps changing",
        String::from_utf8_lossy(&found.name)
    )))
}

fn copy(
    file: &mut File,
    buffer: &mut [u8],
    mut left: u64,
    each: &mut dyn FnMut(&[u8]) -> io::Result<()>,
) -> io::Result<()> {
    while left > 0 {
        let part = left.min(buffer.len() as u64) as usize;
        let read = file.read(&mut buffer[..part])?;
        if read == 0 {
            break;
        }
        each(&buffer[..read])?;
        left -= read as u64;
    }
    Ok(())
}

#[derive(Default)]
struct Sums {
    size: u64,
    crc: crc32fast::Hasher,
    sha256: Sha256,
}

impl Sums {
    fn add(&mut self, bytes: &[u8]) {
        self.size += bytes.len() as u64;
        self.crc.update(bytes);
        self.sha256.update(bytes);
    }

    fn done(self) -> (u64, u32, [u8; 32]) {
        (
            self.size,
            self.crc.finalize(),
            self.sha256.finalize().into(),
        )
    }
}

struct Counted<'a> {
    out: &'a mut dyn Write,
    at: u64,
}

impl Counted<'_> {
    fn write_all(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.out.write_all(bytes)?;
        self.at += bytes.len() as u64;
        Ok(())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.out.flush()
    }
}

fn short(out: &mut Vec<u8>, value: u16) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn long(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn wide(out: &mut Vec<u8>, value: u64) {
    out.extend_from_slice(&value.to_le_bytes());
}

/// What fits 32 bits, or the mark that the real number is in the ZIP64 part.
fn narrow(value: u64, zip64: u64) -> u32 {
    if value >= zip64 {
        u32::MAX
    } else {
        value as u32
    }
}

/// The part both headers share: version, flags, method, time, sums, sizes.
fn common(entry: &Entry, needs_zip64: bool, zip64: u64) -> Vec<u8> {
    let mut out = Vec::with_capacity(26);
    short(&mut out, if needs_zip64 { 45 } else { 20 });
    // Names are UTF-8, unless Linux allowed one that is not.
    let utf8 = std::str::from_utf8(&entry.name).is_ok();
    short(&mut out, if utf8 { 0x0800 } else { 0 });
    short(&mut out, 0); // stored
    let (time, date) = crate::backup::dos_datetime(entry.modified.min(MAX_TIME) * 1000);
    short(&mut out, time);
    short(&mut out, date);
    long(&mut out, entry.crc);
    long(&mut out, narrow(entry.size, zip64));
    long(&mut out, narrow(entry.size, zip64));
    out
}

/// The exact time in UTC; the format's own has no time zone.
fn time_field(entry: &Entry) -> Vec<u8> {
    let mut out = Vec::with_capacity(9);
    if let Ok(modified) = i32::try_from(entry.modified) {
        short(&mut out, 0x5455);
        short(&mut out, 5);
        out.push(1);
        out.extend_from_slice(&modified.to_le_bytes());
    }
    out
}

fn local_header(entry: &Entry, zip64: u64) -> Vec<u8> {
    let large = entry.size >= zip64;
    let mut extra = Vec::new();
    if large {
        short(&mut extra, 1);
        short(&mut extra, 16);
        wide(&mut extra, entry.size);
        wide(&mut extra, entry.size);
    }
    extra.extend(time_field(entry));
    let mut out = Vec::with_capacity(30 + entry.name.len() + extra.len());
    long(&mut out, 0x0403_4b50);
    out.extend(common(entry, large, zip64));
    short(&mut out, entry.name.len() as u16);
    short(&mut out, extra.len() as u16);
    out.extend_from_slice(&entry.name);
    out.extend(extra);
    out
}

fn central_header(entry: &Entry, zip64: u64) -> Vec<u8> {
    let mut numbers = Vec::new();
    if entry.size >= zip64 {
        wide(&mut numbers, entry.size);
        wide(&mut numbers, entry.size);
    }
    if entry.offset >= zip64 {
        wide(&mut numbers, entry.offset);
    }
    let mut extra = Vec::new();
    if !numbers.is_empty() {
        short(&mut extra, 1);
        short(&mut extra, numbers.len() as u16);
        extra.extend(&numbers);
    }
    extra.extend(time_field(entry));
    let mut out = Vec::with_capacity(46 + entry.name.len() + extra.len());
    long(&mut out, 0x0201_4b50);
    short(&mut out, 3 << 8 | 45); // made on Unix, so the mode below counts
    out.extend(common(entry, !numbers.is_empty(), zip64));
    short(&mut out, entry.name.len() as u16);
    short(&mut out, extra.len() as u16);
    short(&mut out, 0); // comment
    short(&mut out, 0); // disk
    short(&mut out, 0); // internal attributes
    long(
        &mut out,
        entry.mode << 16 | if entry.folder { 0x10 } else { 0 },
    );
    long(&mut out, narrow(entry.offset, zip64));
    out.extend_from_slice(&entry.name);
    out.extend(extra);
    out
}

fn end_of_archive(count: u64, size: u64, offset: u64, zip64: u64) -> Vec<u8> {
    let mut out = Vec::with_capacity(98);
    let many = count >= zip64.min(0xffff);
    if many || size >= zip64 || offset >= zip64 {
        long(&mut out, 0x0606_4b50);
        wide(&mut out, 44);
        short(&mut out, 3 << 8 | 45);
        short(&mut out, 45);
        long(&mut out, 0);
        long(&mut out, 0);
        wide(&mut out, count);
        wide(&mut out, count);
        wide(&mut out, size);
        wide(&mut out, offset);
        long(&mut out, 0x0706_4b50);
        long(&mut out, 0);
        wide(&mut out, offset + size);
        long(&mut out, 1);
    }
    long(&mut out, 0x0605_4b50);
    short(&mut out, 0);
    short(&mut out, 0);
    let count = if many { u16::MAX } else { count as u16 };
    short(&mut out, count);
    short(&mut out, count);
    long(&mut out, narrow(size, zip64));
    long(&mut out, narrow(offset, zip64));
    short(&mut out, 0);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quiet(_: &ExportProgress) -> bool {
        true
    }

    fn vault() -> tempfile::TempDir {
        let root = tempfile::tempdir().unwrap();
        for (path, text) in [("a.md", "a"), ("build/out.bin", "built"), ("c.md", "")] {
            let path = root.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        root
    }

    /// The numbers of a very large vault go through the 64-bit fields: here
    /// every number counts as large. `python3 -m zipfile` reads the real ones
    /// in `docs/verification.md`.
    #[test]
    fn the_64_bit_form_reads_back_too() {
        let root = vault();
        for limit in [0, 1, 40] {
            let mut bytes = Vec::new();
            let record =
                write_with(root.path(), false, false, &mut bytes, &mut quiet, limit).unwrap();
            let report = check_export(&record, &mut io::Cursor::new(&bytes), &mut quiet).unwrap();
            assert_eq!(report.files, 3);
        }
    }

    /// One flipped or missing byte anywhere is found, before anybody is told
    /// the export is done.
    #[test]
    fn any_damage_is_found() {
        let root = vault();
        let mut bytes = Vec::new();
        let record = write_export(root.path(), false, &mut bytes, &mut quiet).unwrap();
        for at in 0..bytes.len() {
            let mut damaged = bytes.clone();
            damaged[at] ^= 1;
            assert!(
                check_export(&record, &mut io::Cursor::new(&damaged), &mut quiet).is_err(),
                "byte {at}"
            );
        }
        bytes.pop();
        assert!(check_export(&record, &mut io::Cursor::new(&bytes), &mut quiet).is_err());
    }

    /// A note replaced by deleting it and writing it again is gone for a
    /// moment. It must not be missing from an export that says it is done.
    #[test]
    fn a_file_that_is_back_a_moment_later_is_in_it() {
        let root = vault();
        let path = root.path().join("build/out.bin");
        let mut bytes = Vec::new();
        let mut last = ExportProgress::default();
        let mut away = false;
        let record = write_export(root.path(), false, &mut bytes, &mut |state| {
            if state.files == 1 && !away {
                away = true;
                fs::remove_file(&path).unwrap();
            } else if away && !path.exists() {
                fs::write(&path, "again").unwrap();
            }
            last = *state;
            true
        })
        .unwrap();
        let report = check_export(&record, &mut io::Cursor::new(&bytes), &mut quiet).unwrap();
        assert_eq!(report.files, 3);
        assert!(
            record
                .entries
                .iter()
                .any(|entry| entry.name == b"build/out.bin" && entry.size == 5)
        );
        assert_eq!((last.files, last.total_files), (3, 3));
    }

    /// A file that changes between its two readings is written again, and the
    /// archive holds one whole version of it.
    #[test]
    fn a_large_file_that_changes_is_written_whole() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("big.bin");
        fs::write(&path, vec![1u8; WHOLE as usize + 10]).unwrap();
        let mut bytes = Vec::new();
        let mut changed = false;
        let record = write_export(root.path(), false, &mut bytes, &mut |state| {
            if !changed && state.bytes > WHOLE * 3 / 4 {
                changed = true;
                fs::write(&path, vec![2u8; WHOLE as usize + 20]).unwrap();
            }
            true
        })
        .unwrap();
        assert!(changed);
        assert_eq!(record.entries.len(), 1);
        let entry = &record.entries[0];
        let start = entry.offset as usize + local_header(entry, ZIP64).len();
        let stored = &bytes[start..start + entry.size as usize];
        assert!(stored.len() == WHOLE as usize + 20 && stored.iter().all(|byte| *byte == 2));
        check_export(&record, &mut io::Cursor::new(&bytes), &mut quiet).unwrap();
    }
}
