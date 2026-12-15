//! Portable, verifiable ZIP backups of a vault, written outside the vault.
//!
//! This module is the shared implementation for desktop, Android and MCP.
//! A backup is one stored-method ZIP plus a manifest of every file's path,
//! size and SHA-256. It is written to a temp file, flushed, atomically
//! renamed and then read back in full before it is reported as successful.
//! Restore only ever writes into a brand-new folder; it can never overwrite
//! the vault it came from.

use std::{io, path::Path};

use serde::{Deserialize, Serialize};

/// Prefix that marks a ZIP as ours. Retention only ever touches files with
/// this prefix; a user's archives are never candidates for pruning.
pub const BACKUP_PREFIX: &str = "frostflake-backup-";
/// Manifest entry inside every backup.
pub const MANIFEST_NAME: &str = "frostflake-manifest.json";
/// Increment only when the on-disk format changes incompatibly.
pub const BACKUP_SCHEMA: u32 = 1;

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

/// Writes, verifies and prunes one daily ZIP backup.
pub fn create_backup(
    vault_root: &Path,
    folder: &Path,
    options: &BackupOptions,
    now_ms: i64,
) -> io::Result<BackupReport> {
    let _ = (vault_root, folder, options, now_ms);
    Err(io::Error::new(io::ErrorKind::Unsupported, "backup not implemented"))
}

/// Reads and fully verifies a ZIP's manifest before any restore.
pub fn preview_backup(zip: &Path) -> io::Result<RestorePreview> {
    let _ = zip;
    Err(io::Error::new(io::ErrorKind::Unsupported, "backup not implemented"))
}

/// Restores verified contents into a brand-new folder, never the source vault.
pub fn restore_backup(zip: &Path, target_parent: &Path) -> io::Result<std::path::PathBuf> {
    let _ = (zip, target_parent);
    Err(io::Error::new(io::ErrorKind::Unsupported, "backup not implemented"))
}

/// Lists only our own backup ZIPs in a folder.
pub fn list_backups(folder: &Path) -> io::Result<Vec<BackupFile>> {
    let _ = folder;
    Ok(Vec::new())
}

/// Removes only our own ZIPs older than the retention count, keeping the
/// newest one even when count is zero.
pub fn prune_backups(folder: &Path, keep: usize) -> io::Result<Vec<String>> {
    let _ = (folder, keep);
    Ok(Vec::new())
}
