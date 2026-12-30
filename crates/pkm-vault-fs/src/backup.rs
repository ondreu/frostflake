//! The daily backup of a notebook: a ZIP outside it, written and read back by
//! `export.rs`, with a dated name, and the oldest ones of the same notebook
//! taken away again.

use std::{fs, io, io::Write, path::Path};

use serde::{Deserialize, Serialize};

use crate::export::{ExportProgress, ExportRecord, STAGED_PREFIX, export_as, write_as};

/// Prefix that marks a ZIP as a daily backup.
pub const BACKUP_PREFIX: &str = "frostflake-backup-";
/// The list inside a backup made before December 31, 2026. Now each file's
/// checksum in the ZIP itself is what a restore compares.
pub const MANIFEST_NAME: &str = "frostflake-manifest.json";
pub const BACKUP_SCHEMA: u32 = 1;

/// One file in an older backup's list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManifestEntry {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

/// An older backup's list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackupManifest {
    pub schema: u32,
    pub created_at: String,
    pub entries: Vec<ManifestEntry>,
    pub total_bytes: u64,
}

/// Whose backup it is. Several notebooks may share one folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Notebook<'a> {
    pub name: &'a str,
    /// `vault_id`; its beginning tells two notebooks of one name apart.
    pub id: &'a str,
}

/// Result of a finished backup that was read back and is right.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackupReport {
    pub name: String,
    pub size: u64,
    pub entries: usize,
    pub pruned: Vec<String>,
}

/// One backup in a folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackupFile {
    pub name: String,
    pub size: u64,
}

/// Writes one backup of `root` into `folder`, reads it back, and only then
/// takes this notebook's oldest ones away, down to `keep`.
pub fn create_backup(
    root: &Path,
    folder: &Path,
    notebook: Notebook<'_>,
    include_trash: bool,
    keep: usize,
    now_ms: i64,
    progress: &mut dyn FnMut(&ExportProgress) -> bool,
) -> io::Result<BackupReport> {
    fs::create_dir_all(folder)?;
    clear_cut_off(folder);
    let mut number = 0;
    let (name, report) = loop {
        let name = backup_name(notebook, now_ms, number);
        let target = folder.join(&name);
        if number < 10_000 && fs::symlink_metadata(&target).is_ok() {
            number += 1;
            continue;
        }
        match export_as(root, &target, include_trash, true, progress) {
            Ok(report) => break (name, report),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists && number < 10_000 => {
                number += 1;
            }
            Err(error) => return Err(error),
        }
    };
    Ok(BackupReport {
        size: report.size,
        entries: report.files,
        // The new backup is there whether or not an old one could go.
        pruned: prune_backups(folder, notebook, keep, &name).unwrap_or_default(),
        name,
    })
}

/// Takes away what a backup or an export left when the computer went off in
/// the middle of it. After a day nobody writes to it any more.
fn clear_cut_off(folder: &Path) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let ours = name.to_str().is_some_and(|name| {
            name.strip_prefix(STAGED_PREFIX)
                .and_then(|rest| rest.strip_suffix(".tmp"))
                .is_some_and(|id| id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit()))
        });
        let old = entry
            .metadata()
            .ok()
            .filter(fs::Metadata::is_file)
            .and_then(|metadata| metadata.modified().ok())
            .and_then(|at| at.elapsed().ok())
            .is_some_and(|age| age.as_secs() > 24 * 60 * 60);
        if ours && old {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// The backup as a stream, for a place that is no folder of files (Android).
/// Compare it with `check_export` afterwards.
pub fn write_backup(
    root: &Path,
    include_trash: bool,
    out: &mut dyn Write,
    progress: &mut dyn FnMut(&ExportProgress) -> bool,
) -> io::Result<ExportRecord> {
    write_as(root, include_trash, true, out, progress)
}

/// `frostflake-backup-Work-notes-1a2b3c4d-2026-12-30.zip`, by the UTC date.
/// `number` is for a second one on the same day.
pub fn backup_name(notebook: Notebook<'_>, now_ms: i64, number: usize) -> String {
    let (year, month, day, ..) = civil(now_ms);
    let mut called = String::new();
    for c in notebook.name.chars().take(40) {
        if c.is_alphanumeric() {
            called.push(c);
        } else if !called.is_empty() && !called.ends_with('-') {
            called.push('-');
        }
    }
    let called = match called.trim_end_matches('-') {
        "" => "notebook",
        called => called,
    };
    let more = if number == 0 {
        String::new()
    } else {
        format!("-{number}")
    };
    format!(
        "{BACKUP_PREFIX}{called}-{}-{year:04}-{month:02}-{day:02}{more}.zip",
        mark(notebook.id)
    )
}

fn mark(id: &str) -> String {
    id.chars().take(8).collect()
}

/// This notebook's backups among `names`, the oldest first. One from before
/// the names told the notebook is nobody's: it is never taken away.
pub fn backups_of(names: impl IntoIterator<Item = String>, id: &str) -> Vec<String> {
    let mark = mark(id);
    let mut found: Vec<((String, u32), String)> = names
        .into_iter()
        .filter_map(|name| {
            let rest = name.strip_prefix(BACKUP_PREFIX)?.strip_suffix(".zip")?;
            let (at, _) = rest.match_indices(&format!("-{mark}-")).last()?;
            let date = &rest[at + mark.len() + 2..];
            let (day, more) = (date.get(..10)?, &date[10..]);
            let digits = |at: usize, byte: u8| match at {
                4 | 7 => byte == b'-',
                _ => byte.is_ascii_digit(),
            };
            if !day.bytes().enumerate().all(|(at, byte)| digits(at, byte)) {
                return None;
            }
            let number = match more.strip_prefix('-') {
                None if more.is_empty() => 0,
                None => return None,
                Some(number) => number.parse().ok()?,
            };
            Some(((day.to_owned(), number), name.clone()))
        })
        .collect();
    found.sort();
    found.into_iter().map(|(_, name)| name).collect()
}

/// This notebook's backups in a folder, the oldest first.
pub fn list_backups(folder: &Path, id: &str) -> io::Result<Vec<BackupFile>> {
    let mut names = Vec::new();
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        if entry.file_type()?.is_file()
            && let Ok(name) = entry.file_name().into_string()
        {
            names.push(name);
        }
    }
    backups_of(names, id)
        .into_iter()
        .map(|name| {
            let size = fs::metadata(folder.join(&name))?.len();
            Ok(BackupFile { name, size })
        })
        .collect()
}

/// Takes this notebook's oldest backups away, down to `keep`. The one just
/// made stays whatever its date says: the clock may have been set back.
pub fn prune_backups(
    folder: &Path,
    notebook: Notebook<'_>,
    keep: usize,
    made: &str,
) -> io::Result<Vec<String>> {
    let mut files = list_backups(folder, notebook.id)?;
    let extra = files.len().saturating_sub(keep.max(1));
    files.retain(|file| file.name != made);
    files.truncate(extra);
    let mut removed = Vec::new();
    for file in files {
        fs::remove_file(folder.join(&file.name))?;
        removed.push(file.name);
    }
    Ok(removed)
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

pub(crate) fn dos_datetime(now_ms: i64) -> (u16, u16) {
    let (year, month, day, hour, minute, second) = civil(now_ms);
    let year = year.max(1980);
    (
        ((hour as u16) << 11) | ((minute as u16) << 5) | ((second as u16) / 2),
        ((year - 1980) << 9) | ((month as u16) << 5) | day as u16,
    )
}
