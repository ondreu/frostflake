//! Portable, verifiable ZIP backups of a vault, written outside the vault.
//!
//! This module is the shared implementation for desktop, Android and MCP.
//! A backup is one stored-method ZIP plus a manifest of every file's path,
//! size and SHA-256. It is written to a temp file, flushed, atomically
//! renamed and then read back in full before it is reported as successful.
//! Restore only ever writes into a brand-new folder; it can never overwrite
//! the vault it came from.

use std::{
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    io::{self, BufWriter, Read, Write},
    path::{Component, Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use sha2::Digest;

/// Prefix that marks a ZIP as ours. Retention only ever touches files with
/// this prefix; a user's archives are never candidates for pruning.
pub const BACKUP_PREFIX: &str = "frostflake-backup-";
/// Manifest entry inside every backup.
pub const MANIFEST_NAME: &str = "frostflake-manifest.json";
/// Increment only when the on-disk format changes incompatibly.
pub const BACKUP_SCHEMA: u32 = 1;
/// No single vault file larger than this goes into a backup.
const MAX_FILE_BYTES: u64 = 512 * 1_000_000;
const COPY_BUFFER: usize = 64 * 1024;

/// One file recorded in a backup manifest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManifestEntry {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

/// The verified list of what a backup contains.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackupManifest {
    pub schema: u32,
    pub created_at: String,
    pub entries: Vec<ManifestEntry>,
    pub total_bytes: u64,
}

/// Backup choices a host exposes in Settings → Safety.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackupOptions {
    pub include_trash: bool,
    /// Number of our own ZIPs to keep. Clamped to at least one.
    pub keep: usize,
}

impl Default for BackupOptions {
    fn default() -> Self {
        Self {
            include_trash: false,
            keep: 14,
        }
    }
}

/// Result of a finished, verified backup. `name` is a plain UTC date-based
/// name: no vault name, path or other potentially sensitive text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupReport {
    pub name: String,
    pub size: u64,
    pub entries: usize,
    pub verified: bool,
    pub pruned: Vec<String>,
}

/// What a restore would write, before anything is created.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RestorePreview {
    pub name: String,
    pub manifest: BackupManifest,
}

/// One of our own backup files in the chosen folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackupFile {
    pub name: String,
    pub size: u64,
}

#[derive(Debug, Clone)]
struct SourceFile {
    path: String,
    bytes: Vec<u8>,
    sha256: String,
}

/// Writes, verifies and prunes one daily ZIP backup.
pub fn create_backup(
    vault_root: &Path,
    folder: &Path,
    options: &BackupOptions,
    now_ms: i64,
) -> io::Result<BackupReport> {
    let mut sources = Vec::new();
    collect(vault_root, vault_root, options.include_trash, &mut sources)?;
    sources.sort_by(|a, b| a.path.cmp(&b.path));

    let manifest = BackupManifest {
        schema: BACKUP_SCHEMA,
        created_at: timestamp(now_ms),
        total_bytes: sources.iter().map(|file| file.bytes.len() as u64).sum(),
        entries: sources
            .iter()
            .map(|file| ManifestEntry {
                path: file.path.clone(),
                size: file.bytes.len() as u64,
                sha256: file.sha256.clone(),
            })
            .collect(),
    };
    let manifest_bytes = serde_json::to_vec(&manifest)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;

    fs::create_dir_all(folder)?;
    let name = next_name(folder, now_ms)?;
    let final_path = folder.join(&name);
    let tmp = folder.join(format!(
        ".{BACKUP_PREFIX}{}-{}.tmp",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let (dos_time, dos_date) = dos_datetime(now_ms);
    {
        let file = File::create(&tmp)?;
        let mut writer = BufWriter::new(file);
        let mut position = 0_u64;
        let mut central = Vec::with_capacity(sources.len() + 1);
        central.push(write_stored(
            &mut writer,
            &mut position,
            MANIFEST_NAME,
            &manifest_bytes,
            dos_time,
            dos_date,
        )?);
        for source in &sources {
            central.push(write_stored(
                &mut writer,
                &mut position,
                &source.path,
                &source.bytes,
                dos_time,
                dos_date,
            )?);
        }
        write_central_directory(&mut writer, &central, position)?;
        writer.flush()?;
        writer.get_ref().sync_all()?;
    }
    // The rename is the commit point: the folder never shows a partial ZIP.
    fs::rename(&tmp, &final_path)?;
    sync_dir(folder);

    let bytes = fs::read(&final_path)?;
    verify_zip(&bytes, &manifest, &sources)?;
    let size = bytes.len() as u64;
    let pruned = prune_backups(folder, options.keep)?;
    Ok(BackupReport {
        name,
        size,
        entries: sources.len(),
        verified: true,
        pruned,
    })
}

/// Reads and fully verifies a ZIP's manifest before any restore.
pub fn preview_backup(zip: &Path) -> io::Result<RestorePreview> {
    let mut file = File::open(zip)?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    let entries = read_entries(&bytes)?;
    let manifest_bytes = entries
        .iter()
        .find(|entry| entry.name == MANIFEST_NAME)
        .map(|entry| entry.data)
        .ok_or_else(|| invalid("backup has no manifest"))?;
    let manifest: BackupManifest = serde_json::from_slice(manifest_bytes)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    if manifest.schema != BACKUP_SCHEMA {
        return Err(invalid("backup format is not supported"));
    }
    if manifest.entries.len() + 1 != entries.len() {
        return Err(invalid("backup contents do not match their manifest"));
    }
    let mut total = 0_u64;
    let mut seen = BTreeSet::new();
    for row in &manifest.entries {
        if !safe_relative(&row.path) || !seen.insert(&row.path) {
            return Err(invalid("backup has an unsafe file path"));
        }
        let entry = entries
            .iter()
            .find(|entry| entry.name == row.path)
            .ok_or_else(|| invalid("backup contents do not match their manifest"))?;
        if entry.size != row.size || hash_hex(entry.data) != row.sha256 {
            return Err(invalid("backup file does not match its manifest"));
        }
        total = total.saturating_add(row.size);
    }
    if total != manifest.total_bytes {
        return Err(invalid("backup sizes do not match their manifest"));
    }
    Ok(RestorePreview {
        name: file_name(zip),
        manifest,
    })
}

/// Restores verified contents into a brand-new folder, never the source vault.
pub fn restore_backup(zip: &Path, target_parent: &Path) -> io::Result<PathBuf> {
    let mut file = File::open(zip)?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    let entries = read_entries(&bytes)?;
    let preview = preview_backup(zip)?;
    let target = fresh_folder(target_parent)?;
    let result = write_restore(&target, &entries, &preview.manifest);
    if result.is_err() {
        // Only the empty folder this call just created is removed.
        let _ = fs::remove_dir_all(&target);
    }
    result?;
    Ok(target)
}

/// Lists only our own backup ZIPs in a folder.
pub fn list_backups(folder: &Path) -> io::Result<Vec<BackupFile>> {
    let mut files = Vec::new();
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_our_name(&name) {
            files.push(BackupFile {
                name,
                size: entry.metadata()?.len(),
            });
        }
    }
    files.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(files)
}

/// Removes only our own ZIPs older than the retention count, keeping the
/// newest one even when count is zero.
pub fn prune_backups(folder: &Path, keep: usize) -> io::Result<Vec<String>> {
    let mut files = list_backups(folder)?;
    let keep = keep.max(1);
    if files.len() <= keep {
        return Ok(Vec::new());
    }
    let mut removed = Vec::new();
    for file in files.drain(..files.len() - keep) {
        // The name is our own date-based name, checked by `is_our_name`.
        fs::remove_file(folder.join(&file.name))?;
        removed.push(file.name);
    }
    Ok(removed)
}

fn write_restore(
    target: &Path,
    entries: &[ZipEntry<'_>],
    manifest: &BackupManifest,
) -> io::Result<()> {
    for row in &manifest.entries {
        let bytes = entries
            .iter()
            .find(|entry| entry.name == row.path)
            .map(|entry| entry.data)
            .ok_or_else(|| invalid("backup file is missing"))?;
        let path = target.join(&row.path);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        {
            let mut file = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&path)?;
            file.write_all(bytes)?;
            file.sync_all()?;
        }
        if fs::read(&path)? != bytes {
            return Err(invalid("restored file does not match its hash"));
        }
    }
    Ok(())
}

fn fresh_folder(parent: &Path) -> io::Result<PathBuf> {
    fs::create_dir_all(parent)?;
    for index in 0..10_000 {
        let name = if index == 0 {
            "restored-vault".to_owned()
        } else {
            format!("restored-vault-{index}")
        };
        let path = parent.join(name);
        match fs::create_dir(&path) {
            Ok(()) => return Ok(path),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    Err(invalid("no free restore folder"))
}

fn collect(
    root: &Path,
    dir: &Path,
    include_trash: bool,
    out: &mut Vec<SourceFile>,
) -> io::Result<()> {
    let mut entries: Vec<_> = fs::read_dir(dir)?.filter_map(Result::ok).collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let meta = fs::symlink_metadata(&path)?;
        if meta.file_type().is_symlink() {
            continue; // never follow a link out of the vault
        }
        if meta.is_dir() {
            if excluded_dir(&name, include_trash) {
                continue;
            }
            collect(root, &path, include_trash, out)?;
            continue;
        }
        if !meta.is_file() || excluded_file(&name) {
            continue;
        }
        let relative = path
            .strip_prefix(root)
            .map_err(|_| invalid("vault file is outside the root"))?
            .to_string_lossy()
            .replace('\\', "/");
        if !safe_relative(&relative) || relative == MANIFEST_NAME {
            continue;
        }
        let size = meta.len();
        if size > MAX_FILE_BYTES {
            return Err(invalid("a vault file is too large to back up"));
        }
        let bytes = fs::read(&path)?;
        out.push(SourceFile {
            path: relative,
            sha256: hash_hex(&bytes),
            bytes,
        });
    }
    Ok(())
}

fn excluded_dir(name: &str, include_trash: bool) -> bool {
    matches!(
        name,
        ".git" | "target" | "node_modules" | "dist" | "build" | ".cache"
    ) || (name == ".trash" && !include_trash)
}

fn excluded_file(name: &str) -> bool {
    name.starts_with(".tmp-") || name.ends_with(".tmp")
}

fn safe_relative(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.contains('\\')
        && !path
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
        && Path::new(path)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
}

fn next_name(folder: &Path, now_ms: i64) -> io::Result<String> {
    let (year, month, day, _, _, _) = civil(now_ms);
    let base = format!("{BACKUP_PREFIX}{year:04}-{month:02}-{day:02}");
    for index in 0..10_000 {
        let name = if index == 0 {
            format!("{base}.zip")
        } else {
            format!("{base}-{index}.zip")
        };
        if !folder.join(&name).exists() {
            return Ok(name);
        }
    }
    Err(invalid("too many backups for one day"))
}

fn is_our_name(name: &str) -> bool {
    let Some(rest) = name
        .strip_prefix(BACKUP_PREFIX)
        .and_then(|n| n.strip_suffix(".zip"))
    else {
        return false;
    };
    let parts: Vec<_> = rest.split('-').collect();
    if !(3..=4).contains(&parts.len()) {
        return false;
    }
    let date_ok = parts[0].len() == 4
        && parts[1].len() == 2
        && parts[2].len() == 2
        && parts
            .iter()
            .take(3)
            .all(|part| part.bytes().all(|b| b.is_ascii_digit()))
        && parts[1].parse::<u32>().is_ok_and(|m| (1..=12).contains(&m))
        && parts[2].parse::<u32>().is_ok_and(|d| (1..=31).contains(&d));
    date_ok && (parts.len() == 3 || parts[3].bytes().all(|b| b.is_ascii_digit()))
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn hash_hex(bytes: &[u8]) -> String {
    format!("{:x}", sha2::Sha256::digest(bytes))
}

fn timestamp(now_ms: i64) -> String {
    let (year, month, day, hour, minute, second) = civil(now_ms);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

/// UTC components, valid for positive timestamps well past the year 9999.
fn civil(now_ms: i64) -> (u16, u8, u8, u8, u8, u8) {
    let seconds = now_ms.div_euclid(1000);
    let days = seconds.div_euclid(86_400);
    let day_seconds = seconds.rem_euclid(86_400);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    year += i64::from(month <= 2);
    (
        year as u16,
        month as u8,
        day as u8,
        (day_seconds / 3600) as u8,
        ((day_seconds % 3600) / 60) as u8,
        (day_seconds % 60) as u8,
    )
}

fn dos_datetime(now_ms: i64) -> (u16, u16) {
    let (year, month, day, hour, minute, second) = civil(now_ms);
    let year = year.max(1980);
    (
        ((hour as u16) << 11) | ((minute as u16) << 5) | ((second as u16) / 2),
        (((year - 1980) as u16) << 9) | ((month as u16) << 5) | day as u16,
    )
}

fn put_u16(out: &mut Vec<u8>, value: u16) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn put_u32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffff_u32;
    for byte in bytes {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 {
                (crc >> 1) ^ 0xedb8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

/// A stored (uncompressed) local entry, followed by its data. Names carry
/// the UTF-8 flag so non-ASCII vault paths survive on every platform.
fn write_stored(
    writer: &mut BufWriter<File>,
    position: &mut u64,
    name: &str,
    bytes: &[u8],
    time: u16,
    date: u16,
) -> io::Result<CentralEntry> {
    let name = name.as_bytes();
    let size = u32::try_from(bytes.len()).map_err(|_| invalid("backup file is too large"))?;
    let crc = crc32(bytes);
    let offset = u32::try_from(*position).map_err(|_| invalid("backup is too large"))?;
    let mut header = Vec::with_capacity(30 + name.len());
    put_u32(&mut header, 0x0403_4b50);
    put_u16(&mut header, 20);
    put_u16(&mut header, 0x0800); // UTF-8 names
    put_u16(&mut header, 0); // stored
    put_u16(&mut header, time);
    put_u16(&mut header, date);
    put_u32(&mut header, crc);
    put_u32(&mut header, size);
    put_u32(&mut header, size);
    put_u16(&mut header, name.len() as u16);
    put_u16(&mut header, 0);
    header.extend_from_slice(name);
    writer.write_all(&header)?;
    writer.write_all(bytes)?;
    *position += (header.len() + bytes.len()) as u64;
    Ok(CentralEntry {
        name: String::from_utf8(name.to_vec()).map_err(|_| invalid("unsafe backup path"))?,
        crc,
        size,
        offset,
        time,
        date,
    })
}

struct CentralEntry {
    name: String,
    crc: u32,
    size: u32,
    offset: u32,
    time: u16,
    date: u16,
}

fn write_central_directory(
    writer: &mut BufWriter<File>,
    entries: &[CentralEntry],
    position: u64,
) -> io::Result<()> {
    let directory_offset = u32::try_from(position).map_err(|_| invalid("backup is too large"))?;
    let mut directory = Vec::new();
    for entry in entries {
        let name = entry.name.as_bytes();
        put_u32(&mut directory, 0x0201_4b50);
        put_u16(&mut directory, 20); // made by MS-DOS
        put_u16(&mut directory, 20);
        put_u16(&mut directory, 0x0800);
        put_u16(&mut directory, 0);
        put_u16(&mut directory, entry.time);
        put_u16(&mut directory, entry.date);
        put_u32(&mut directory, entry.crc);
        put_u32(&mut directory, entry.size);
        put_u32(&mut directory, entry.size);
        put_u16(&mut directory, name.len() as u16);
        put_u16(&mut directory, 0);
        put_u16(&mut directory, 0);
        put_u16(&mut directory, 0);
        put_u16(&mut directory, 0);
        put_u32(&mut directory, 0);
        put_u32(&mut directory, entry.offset);
        directory.extend_from_slice(name);
    }
    let directory_size =
        u32::try_from(directory.len()).map_err(|_| invalid("backup is too large"))?;
    writer.write_all(&directory)?;
    let mut end = Vec::with_capacity(22);
    put_u32(&mut end, 0x0605_4b50);
    put_u16(&mut end, 0);
    put_u16(&mut end, 0);
    put_u16(&mut end, entries.len() as u16);
    put_u16(&mut end, entries.len() as u16);
    put_u32(&mut end, directory_size);
    put_u32(&mut end, directory_offset);
    put_u16(&mut end, 0);
    writer.write_all(&end)?;
    Ok(())
}

fn verify_zip(bytes: &[u8], manifest: &BackupManifest, sources: &[SourceFile]) -> io::Result<()> {
    let entries = read_entries(bytes)?;
    if entries.len() != sources.len() + 1 {
        return Err(invalid("backup did not verify"));
    }
    let manifest_entry = entries
        .iter()
        .find(|entry| entry.name == MANIFEST_NAME)
        .ok_or_else(|| invalid("backup did not verify"))?;
    let written: BackupManifest = serde_json::from_slice(manifest_entry.data)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    if written != *manifest {
        return Err(invalid("backup did not verify"));
    }
    for source in sources {
        let entry = entries
            .iter()
            .find(|entry| entry.name == source.path)
            .ok_or_else(|| invalid("backup did not verify"))?;
        if entry.size != source.bytes.len() as u64 || hash_hex(entry.data) != source.sha256 {
            return Err(invalid("backup did not verify"));
        }
    }
    Ok(())
}

struct ZipEntry<'a> {
    name: String,
    size: u64,
    data: &'a [u8],
}

/// Reads the central directory and returns each stored entry's exact data.
fn read_entries(bytes: &[u8]) -> io::Result<Vec<ZipEntry<'_>>> {
    let minimum = bytes.len().saturating_sub(65_557);
    let eocd = (minimum..bytes.len())
        .rev()
        .find(|&at| {
            bytes
                .get(at..at + 4)
                .is_some_and(|s| s == 0x0605_4b50u32.to_le_bytes().as_slice())
        })
        .ok_or_else(|| invalid("not a ZIP archive"))?;
    let count = u16::from_le_bytes(
        bytes
            .get(eocd + 10..eocd + 12)
            .ok_or_else(|| invalid("damaged ZIP directory"))?
            .try_into()
            .unwrap(),
    ) as usize;
    let directory_offset = u32::from_le_bytes(
        bytes
            .get(eocd + 16..eocd + 20)
            .ok_or_else(|| invalid("damaged ZIP directory"))?
            .try_into()
            .unwrap(),
    ) as usize;
    let mut at = directory_offset;
    let mut entries = Vec::with_capacity(count);
    for _ in 0..count {
        let head = bytes
            .get(at..at + 46)
            .ok_or_else(|| invalid("damaged ZIP directory"))?;
        if &head[0..4] != &0x0201_4b50u32.to_le_bytes() {
            return Err(invalid("damaged ZIP directory"));
        }
        let size = u32::from_le_bytes(head[24..28].try_into().unwrap()) as usize;
        let name_len = u16::from_le_bytes(head[28..30].try_into().unwrap()) as usize;
        let extra_len = u16::from_le_bytes(head[30..32].try_into().unwrap()) as usize;
        let comment_len = u16::from_le_bytes(head[32..34].try_into().unwrap()) as usize;
        let local = u32::from_le_bytes(head[42..46].try_into().unwrap()) as usize;
        let name_bytes = bytes
            .get(at + 46..at + 46 + name_len)
            .ok_or_else(|| invalid("damaged ZIP directory"))?;
        let name =
            String::from_utf8(name_bytes.to_vec()).map_err(|_| invalid("damaged ZIP directory"))?;
        let local_head = bytes
            .get(local..local + 30)
            .ok_or_else(|| invalid("damaged ZIP entry"))?;
        if &local_head[0..4] != &0x0403_4b50u32.to_le_bytes() {
            return Err(invalid("damaged ZIP entry"));
        }
        let local_name = u16::from_le_bytes(local_head[26..28].try_into().unwrap()) as usize;
        let local_extra = u16::from_le_bytes(local_head[28..30].try_into().unwrap()) as usize;
        let start = local + 30 + local_name + local_extra;
        let data = bytes
            .get(start..start + size)
            .ok_or_else(|| invalid("damaged ZIP entry"))?;
        let expected_crc = u32::from_le_bytes(head[16..20].try_into().unwrap());
        if crc32(data) != expected_crc {
            return Err(invalid("damaged ZIP entry"));
        }
        entries.push(ZipEntry {
            name,
            size: size as u64,
            data,
        });
        at += 46 + name_len + extra_len + comment_len;
    }
    Ok(entries)
}

fn sync_dir(folder: &Path) {
    #[cfg(unix)]
    {
        if let Ok(dir) = File::open(folder) {
            let _ = dir.sync_all();
        }
    }
    #[cfg(not(unix))]
    let _ = folder;
}
