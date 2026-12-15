//! Persisted Settings → Safety choices, outside every vault.
//!
//! The backup folder is a plain path the user chose; it is never a name
//! derived from a vault, device or account, and nothing here logs its own
//! path in a status line or an error.

use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

/// What the user chose in Settings → Safety, plus the last outcome.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSettings {
    pub enabled: bool,
    pub folder: String,
    pub keep: usize,
    pub include_trash: bool,
    #[serde(default)]
    pub last_at: String,
    #[serde(default)]
    pub last_result: String,
}

impl Default for BackupSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            folder: String::new(),
            keep: 14,
            include_trash: false,
            last_at: String::new(),
            last_result: String::new(),
        }
    }
}

pub fn config_path(dir: &Path) -> PathBuf {
    dir.join("backup-settings.json")
}

pub fn load(dir: &Path) -> BackupSettings {
    fs::read(config_path(dir))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// Atomic write: settings are never left half-written by a power cut.
pub fn save(dir: &Path, settings: &BackupSettings) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let bytes = serde_json::to_vec(settings)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    let tmp = dir.join(format!(
        ".backup-settings-{}-{}.tmp",
        std::process::id(),
        settings.keep
    ));
    {
        let mut file = File::create(&tmp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
    }
    fs::rename(&tmp, config_path(dir))
}

/// The folder used when the user has not chosen one: private app data.
pub fn effective_folder(configured: &str, data: &Path) -> PathBuf {
    if configured.is_empty() {
        data.join("backups")
    } else {
        PathBuf::from(configured)
    }
}

/// A backup folder must be a real destination outside the open vault.
pub fn safe_folder(folder: &Path, vault: Option<&Path>) -> bool {
    !folder.as_os_str().is_empty()
        && folder.is_absolute()
        && !vault.is_some_and(|root| folder.starts_with(root) || root.starts_with(folder))
}

/// Writes a compact UTC timestamp for the status line.
pub fn now_text(now_ms: i64) -> String {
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
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        day_seconds / 3600,
        (day_seconds % 3600) / 60,
        day_seconds % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_settings_keep_outcome_defaults() {
        let saved: BackupSettings = serde_json::from_str(
            r#"{"enabled":true,"folder":"/tmp/backups","keep":7,"includeTrash":false}"#,
        )
        .unwrap();
        assert_eq!(saved.last_at, "");
        assert_eq!(saved.last_result, "");
        assert_eq!(saved.keep, 7);
    }

    #[test]
    fn default_backup_folder_is_app_data() {
        let data = Path::new("/tmp/synthetic-app-data");
        assert_eq!(effective_folder("", data), data.join("backups"));
        assert_eq!(
            effective_folder("/tmp/chosen", data),
            PathBuf::from("/tmp/chosen")
        );
    }

    #[test]
    fn backup_folder_must_be_outside_the_vault() {
        let vault = Path::new("/tmp/synthetic-vault");
        assert!(!safe_folder(
            Path::new("/tmp/synthetic-vault/backups"),
            Some(vault)
        ));
        assert!(!safe_folder(Path::new("/tmp/synthetic-vault"), Some(vault)));
        assert!(!safe_folder(Path::new("relative/backups"), Some(vault)));
        assert!(safe_folder(Path::new("/tmp/backups"), Some(vault)));
        assert!(!safe_folder(Path::new(""), None));
    }

    #[test]
    fn settings_survive_an_atomic_write() {
        let dir = tempfile::tempdir().unwrap();
        let original = BackupSettings {
            enabled: true,
            folder: "/tmp/backups".into(),
            keep: 7,
            include_trash: true,
            last_at: "2026-12-15T12:00:00Z".into(),
            last_result: "Verified".into(),
        };
        save(dir.path(), &original).unwrap();
        assert_eq!(load(dir.path()), original);
        assert_eq!(
            fs::read_dir(dir.path()).unwrap().count(),
            1,
            "no temp files left"
        );
    }
}
