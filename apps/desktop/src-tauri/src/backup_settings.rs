//! What the user chose in Settings → Safety, for each notebook, outside every
//! vault, and how the last backup went. Nothing here logs its own path.

use std::{
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BackupSettings {
    pub enabled: bool,
    /// A path, or on a phone the address of a folder.
    pub folder: String,
    pub keep: usize,
    pub include_trash: bool,
    /// When the last good one was made, as UTC text.
    pub last_at: String,
    pub last_result: String,
    /// The same time, when it was last tried, and when it was switched on, in
    /// Unix milliseconds.
    pub last_good: i64,
    pub last_try: i64,
    pub since: i64,
    /// The user does not want to be told that there is none.
    pub quiet: bool,
    /// Which notebook the files say they are of, once its folder was renamed:
    /// still the first name, so the older ones go on being counted and tidied.
    pub files_of: String,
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
            last_good: 0,
            last_try: 0,
            since: 0,
            quiet: false,
            files_of: String::new(),
        }
    }
}

/// The file. Until December 31, 2026 one choice counted for all notebooks and
/// stood at its top; a notebook without its own takes that one over.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    #[serde(flatten)]
    all: BTreeMap<String, serde_json::Value>,
    /// Each by itself: one that cannot be read does not take the others along.
    notebooks: BTreeMap<String, serde_json::Value>,
}

fn config_path(dir: &Path) -> PathBuf {
    dir.join("backup-settings.json")
}

fn read(dir: &Path) -> io::Result<Saved> {
    match fs::read(config_path(dir)) {
        // A damaged file is as none: the user is told that there is no backup.
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or_default()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Saved::default()),
        Err(error) => Err(error),
    }
}

pub fn load(dir: &Path, notebook: &str) -> BackupSettings {
    let saved = read(dir).unwrap_or_default();
    if let Some(own) = saved.notebooks.get(notebook) {
        return serde_json::from_value(own.clone()).unwrap_or_default();
    }
    let all = serde_json::Value::Object(saved.all.into_iter().collect());
    let all: BackupSettings = serde_json::from_value(all).unwrap_or_default();
    // Which notebook the last one was of is not known.
    BackupSettings {
        enabled: all.enabled,
        folder: all.folder,
        keep: all.keep.max(1),
        include_trash: all.include_trash,
        ..BackupSettings::default()
    }
}

/// Written beside and renamed over: a power cut leaves the old file.
pub fn save(dir: &Path, notebook: &str, settings: &BackupSettings) -> io::Result<()> {
    let mut saved = read(dir)?;
    let settings = serde_json::to_value(settings).map_err(io::Error::other)?;
    saved.notebooks.insert(notebook.to_owned(), settings);
    let bytes = serde_json::to_vec_pretty(&saved).map_err(io::Error::other)?;
    crate::durable_file::write_file_durably(&config_path(dir), &bytes, None)
}

/// The notebook's folder was renamed, and with it what it is kept under here.
pub fn follow(dir: &Path, old: &str, new: &str) -> io::Result<()> {
    if old == new || !read(dir)?.notebooks.contains_key(old) {
        return Ok(());
    }
    let mut settings = load(dir, old);
    if settings.files_of.is_empty() {
        settings.files_of = old.to_owned();
    }
    save(dir, new, &settings)?;
    let mut saved = read(dir)?;
    saved.notebooks.remove(old);
    let bytes = serde_json::to_vec_pretty(&saved).map_err(io::Error::other)?;
    crate::durable_file::write_file_durably(&config_path(dir), &bytes, None)
}

impl BackupSettings {
    /// The id in the names of the notebook's backups.
    pub fn mark<'a>(&'a self, notebook: &'a str) -> &'a str {
        if self.files_of.is_empty() {
            notebook
        } else {
            &self.files_of
        }
    }
}

/// A backup folder must be a real destination outside the open vault.
pub fn safe_folder(folder: &Path, vault: Option<&Path>) -> bool {
    !folder.as_os_str().is_empty()
        && folder.is_absolute()
        && !vault.is_some_and(|root| folder.starts_with(root))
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
    fn each_notebook_has_its_own_and_begins_with_the_one_for_all() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(dir.path(), "a"), BackupSettings::default());
        fs::write(
            config_path(dir.path()),
            r#"{"enabled":true,"folder":"/tmp/backups","keep":7,"includeTrash":true,"lastAt":"2026-12-15T12:00:00Z","lastResult":"Verified"}"#,
        )
        .unwrap();
        let first = load(dir.path(), "a");
        assert!(first.enabled && first.include_trash);
        assert_eq!((first.folder.as_str(), first.keep), ("/tmp/backups", 7));
        assert_eq!(
            first.last_at, "",
            "of which notebook that one was is unknown"
        );
        let changed = BackupSettings {
            enabled: false,
            last_at: "2026-12-30T12:00:00Z".into(),
            ..first.clone()
        };
        save(dir.path(), "a", &changed).unwrap();
        assert_eq!(load(dir.path(), "a"), changed);
        assert_eq!(load(dir.path(), "b"), first, "the other one is as before");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        // One that cannot be read leaves the others alone.
        let text = fs::read_to_string(config_path(dir.path())).unwrap();
        let mut broken: serde_json::Value = serde_json::from_str(&text).unwrap();
        broken["notebooks"]["b"] = serde_json::json!({ "keep": "many" });
        fs::write(config_path(dir.path()), broken.to_string()).unwrap();
        assert_eq!(load(dir.path(), "b"), BackupSettings::default());
        save(dir.path(), "c", &first).unwrap();
        assert_eq!(load(dir.path(), "a"), changed);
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
}
