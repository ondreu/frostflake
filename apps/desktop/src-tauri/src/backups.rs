//! Daily backups of the open notebook, and the way back from one: Settings →
//! Safety and "Restore a backup" on the start screen. The ZIP itself is
//! `pkm_vault_fs::backup` and `pkm_vault_fs::restore_archive`.
//!
//! A backup is made while the notebook is open, whatever the window shows. On
//! a phone the folder is one the user let the app into (`BackupFolder.kt`),
//! because the app's own storage goes away with the app.

use std::{
    fs::File,
    io,
    path::{Path, PathBuf},
    sync::{
        Mutex, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use pkm_vault_fs::{Notebook, vault_id};
use serde::Serialize;
use tauri::{AppHandle, Manager, State, ipc::Channel};

use crate::{
    AppConfig, CommandError, Open, Session, backup_settings,
    backup_settings::{BackupSettings, now_text},
    command_task, failed, imports, now_ms, sandbox,
    vault_export::{ProgressRow, teller},
    vaults::folder_name,
};

/// One at a time: a second one would only compete for the disk.
static RUNNING: AtomicBool = AtomicBool::new(false);
/// The settings of all notebooks are one file.
static SETTINGS: Mutex<()> = Mutex::new(());
/// The user stopped the restore, or the check before it.
static STOP: AtomicBool = AtomicBool::new(false);
/// How long after the start, and how often from then on, it looks.
const FIRST: Duration = Duration::from_secs(40);
const EVERY: Duration = Duration::from_secs(10 * 60);
/// One that failed is tried again after an hour.
const AGAIN: i64 = 60 * 60 * 1000;
/// Without a good one for so long, the app says so.
const LATE: i64 = 3 * 24 * 60 * 60 * 1000;

#[derive(Clone, Debug, Serialize, serde::Deserialize)]
pub struct FileRow {
    name: String,
    size: u64,
    /// What `check_backup` takes.
    source: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusRow {
    enabled: bool,
    /// As chosen; a phone's is an address nobody can read.
    folder: String,
    folder_name: String,
    keep: usize,
    include_trash: bool,
    last_at: String,
    last_result: String,
    size_bytes: u64,
    files: Vec<FileRow>,
    /// `off`: none is set up, and the user has not said that this is fine.
    /// `failing`: none succeeded for days. Otherwise empty.
    notice: &'static str,
}

#[derive(Serialize)]
pub struct ReportRow {
    name: String,
    size: u64,
    entries: usize,
    verified: bool,
    pruned: Vec<String>,
}

#[derive(Serialize)]
pub struct FoundRow {
    /// What the file is called.
    name: String,
    files: usize,
    notes: usize,
    bytes: u64,
    /// Unix seconds.
    newest: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoredRow {
    path: String,
    files: usize,
    left_out: Vec<String>,
}

struct Running;

impl Running {
    fn start() -> Option<Self> {
        (!RUNNING.swap(true, Ordering::SeqCst)).then_some(Self)
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

fn change(dir: &Path, id: &str, with: impl FnOnce(&mut BackupSettings)) -> io::Result<()> {
    let _one = SETTINGS.lock().unwrap_or_else(PoisonError::into_inner);
    let mut settings = backup_settings::load(dir, id);
    with(&mut settings);
    backup_settings::save(dir, id, &settings)
}

/// Whether one is due: none today, and the last try is not just over.
fn due(settings: &BackupSettings, now: i64) -> bool {
    settings.enabled
        && !settings.folder.is_empty()
        && settings.last_at.get(..10) != now_text(now).get(..10)
        && !(settings.last_try..settings.last_try.saturating_add(AGAIN)).contains(&now)
}

fn notice(settings: &BackupSettings, now: i64) -> &'static str {
    if !settings.enabled || settings.folder.is_empty() {
        return if settings.quiet { "" } else { "off" };
    }
    let failed = settings.last_result == "Failed";
    if failed && now - settings.last_good.max(settings.since) > LATE {
        "failing"
    } else {
        ""
    }
}

/// Called once from the app's setup.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    let first = std::env::var("PKM_TEST_BACKUP_AFTER")
        .ok()
        .and_then(|seconds| seconds.parse().ok())
        .map_or(FIRST, Duration::from_secs);
    std::thread::spawn(move || {
        std::thread::sleep(first);
        loop {
            if let Some(open) = app.state::<Session>().get() {
                let dir = &app.state::<AppConfig>().dir;
                let settings = backup_settings::load(dir, &vault_id(&open.path));
                if due(&settings, now_ms()) && back_up(&app, &open).is_err() {
                    log_line!("backup: the daily backup did not succeed");
                }
            }
            std::thread::sleep(EVERY);
        }
    });
}

fn back_up(app: &AppHandle, open: &Open) -> Result<ReportRow, CommandError> {
    let id = vault_id(&open.path);
    let dir = &app.state::<AppConfig>().dir;
    let settings = backup_settings::load(dir, &id);
    if !settings.enabled || settings.folder.is_empty() {
        return Err(failed(
            "backup_not_configured",
            "Choose a backup folder first.",
        ));
    }
    let Some(_running) = Running::start() else {
        return Err(failed("backup_running", "A backup is already being made."));
    };
    let name = folder_name(&open.path);
    let notebook = Notebook {
        name: &name,
        id: &id,
    };
    let now = now_ms();
    let made = place::write(app, open, notebook, &settings, now);
    let good = made.is_ok();
    let _ = change(dir, &id, |saved| {
        saved.last_try = now;
        saved.last_result = if good { "Verified" } else { "Failed" }.into();
        if good {
            saved.last_at = now_text(now);
            saved.last_good = now;
        }
    });
    made.map_err(|error| {
        let message = match error.kind() {
            io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => {
                "There is not enough free space in the backup folder."
            }
            io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied => {
                "Frostflake cannot write to the backup folder. Choose it again."
            }
            _ => "The backup could not be completed.",
        };
        failed("backup_failed", message)
    })
}

fn status(app: &AppHandle, open: &Open) -> StatusRow {
    let id = vault_id(&open.path);
    let settings = backup_settings::load(&app.state::<AppConfig>().dir, &id);
    let files = if settings.folder.is_empty() {
        Vec::new()
    } else {
        place::list(&settings.folder, &id)
    };
    StatusRow {
        notice: notice(&settings, now_ms()),
        enabled: settings.enabled,
        folder_name: place::name(&settings.folder),
        folder: settings.folder,
        keep: settings.keep,
        include_trash: settings.include_trash,
        last_at: settings.last_at,
        last_result: settings.last_result,
        size_bytes: files.iter().map(|file| file.size).sum(),
        files,
    }
}

#[tauri::command]
pub async fn backup_status(
    app: AppHandle,
    session: State<'_, Session>,
) -> Result<StatusRow, CommandError> {
    let open = session.current()?;
    command_task(move || Ok(status(&app, &open))).await
}

/// What the screen may change; the rest is what happened.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Chosen {
    enabled: bool,
    folder: String,
    keep: usize,
    include_trash: bool,
}

/// Saves the choices for the open notebook. A folder inside it is refused: a
/// backup must never become part of what it backs up.
#[tauri::command]
pub async fn backup_configure(
    app: AppHandle,
    session: State<'_, Session>,
    settings: Chosen,
) -> Result<StatusRow, CommandError> {
    let open = session.current()?;
    if settings.enabled {
        place::usable(&settings.folder, &open.path)?;
    }
    command_task(move || {
        let dir = &app.state::<AppConfig>().dir;
        change(dir, &vault_id(&open.path), |saved| {
            // Switched off on purpose: no reminder of it.
            saved.quiet |= saved.enabled && !settings.enabled;
            if settings.enabled && (!saved.enabled || saved.folder != settings.folder) {
                (saved.since, saved.last_try) = (now_ms(), 0);
            }
            saved.enabled = settings.enabled;
            saved.folder = settings.folder;
            saved.keep = settings.keep.max(1);
            saved.include_trash = settings.include_trash;
        })
        .map_err(|_| failed("settings_failed", "The Safety settings could not be saved."))?;
        Ok(status(&app, &open))
    })
    .await
}

/// The user knows that this notebook has no backup.
#[tauri::command]
pub async fn backup_quiet(app: AppHandle, session: State<'_, Session>) -> Result<(), CommandError> {
    let open = session.current()?;
    let dir = app.state::<AppConfig>().dir.clone();
    command_task(move || {
        change(&dir, &vault_id(&open.path), |saved| saved.quiet = true)
            .map_err(|_| failed("settings_failed", "The Safety settings could not be saved."))
    })
    .await
}

#[tauri::command]
pub async fn backup_now(
    app: AppHandle,
    session: State<'_, Session>,
) -> Result<ReportRow, CommandError> {
    let open = session.current()?;
    command_task(move || back_up(&app, &open)).await
}

/// Asks for a ZIP; None when the user closed the dialog. Test launchers name
/// it with `PKM_TEST_OPEN_FILE` instead.
#[tauri::command]
pub async fn pick_backup(app: AppHandle) -> Result<Option<String>, CommandError> {
    use tauri_plugin_dialog::DialogExt;
    if let Some(file) = std::env::var_os("PKM_TEST_OPEN_FILE").filter(|file| !file.is_empty()) {
        return Ok(Some(PathBuf::from(file).display().to_string()));
    }
    let (sender, receiver) = std::sync::mpsc::channel();
    let dialog = app.dialog().file().set_title("Choose a backup");
    // Android asks by kind; some file apps then hide a ZIP they do not know.
    #[cfg(not(target_os = "android"))]
    let dialog = dialog.add_filter("ZIP", &["zip"]);
    dialog.pick_file(move |file| {
        let _ = sender.send(file);
    });
    let picked = tauri::async_runtime::spawn_blocking(move || receiver.recv().ok().flatten())
        .await
        .map_err(|_| failed("pick_failed", "No file could be chosen. Try again."))?;
    Ok(picked.map(|file| file.to_string()))
}

/// Reads the whole ZIP and says what is in it. Never writes.
#[tauri::command]
pub async fn check_backup(
    app: AppHandle,
    source: String,
    progress: Channel<ProgressRow>,
) -> Result<FoundRow, CommandError> {
    STOP.store(false, Ordering::SeqCst);
    command_task(move || {
        let mut zip = place::open(&app, &source).map_err(|error| explain(&error))?;
        let info = pkm_vault_fs::check_archive(&mut zip.0, &mut teller(progress, &STOP))
            .map_err(|error| explain(&error))?;
        Ok(FoundRow {
            name: place::file_name(&source),
            files: info.files,
            notes: info.notes,
            bytes: info.bytes,
            newest: info.newest,
        })
    })
    .await
}

/// Restores into a new notebook; `open_imported` then opens it. No notebook
/// that is there is ever written to.
#[tauri::command]
pub async fn restore_backup(
    app: AppHandle,
    config: State<'_, AppConfig>,
    source: String,
    folder: String,
    progress: Channel<ProgressRow>,
) -> Result<RestoredRow, CommandError> {
    STOP.store(false, Ordering::SeqCst);
    let target = crate::new_vault_path(&config, &folder)?;
    let restored = command_task(move || {
        let (Some(parent), Some(name)) = (target.parent(), target.file_name()) else {
            return Err(failed(
                "invalid_folder",
                "Choose a folder for the notebook.",
            ));
        };
        let mut zip = place::open(&app, &source).map_err(|error| explain(&error))?;
        let restored = pkm_vault_fs::restore_archive(
            &mut zip.0,
            parent,
            &name.to_string_lossy(),
            &mut teller(progress, &STOP),
        )
        .map_err(|error| explain(&error))?;
        app.state::<imports::Imports>().remember(&restored.path);
        Ok(restored)
    })
    .await?;
    Ok(RestoredRow {
        path: restored.path.display().to_string(),
        files: restored.files,
        left_out: restored.left_out,
    })
}

#[tauri::command]
pub fn stop_restore() {
    STOP.store(true, Ordering::SeqCst);
}

fn explain(error: &io::Error) -> CommandError {
    let (code, message) = match error.kind() {
        io::ErrorKind::Interrupted => ("restore_stopped", "Nothing was restored."),
        io::ErrorKind::InvalidData => (
            "backup_damaged",
            "This file is damaged or is not a backup. Nothing was restored.",
        ),
        io::ErrorKind::Unsupported => (
            "backup_unknown",
            "This ZIP is packed in a way Frostflake cannot read. Nothing was restored.",
        ),
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => (
            "restore_no_room",
            "There is not enough free space. Nothing was restored.",
        ),
        io::ErrorKind::InvalidInput => (
            "invalid_name",
            "A notebook cannot have that name. Choose another one.",
        ),
        io::ErrorKind::NotFound => ("backup_gone", "That file is not there any more."),
        _ => (
            "restore_failed",
            "The backup could not be restored. Nothing was changed; try again.",
        ),
    };
    failed(code, message)
}

/// A ZIP to read, and the copy to take away afterwards, if one was needed.
pub struct Zip(File, Option<PathBuf>);

impl Drop for Zip {
    fn drop(&mut self) {
        if let Some(copy) = &self.1 {
            let _ = std::fs::remove_file(copy);
        }
    }
}

/// A folder of files.
#[cfg(not(target_os = "android"))]
mod place {
    use super::*;

    pub fn usable(folder: &str, vault: &Path) -> Result<(), CommandError> {
        if !backup_settings::safe_folder(Path::new(folder), Some(vault)) {
            return Err(failed(
                "invalid_backup_folder",
                "Choose a backup folder outside the notebook.",
            ));
        }
        if sandbox::forgets(Path::new(folder)) {
            return Err(failed("invalid_backup_folder", sandbox::REFUSED));
        }
        Ok(())
    }

    pub fn name(folder: &str) -> String {
        folder.to_owned()
    }

    pub fn file_name(source: &str) -> String {
        folder_name(Path::new(source))
    }

    pub fn list(folder: &str, id: &str) -> Vec<FileRow> {
        let folder = Path::new(folder);
        pkm_vault_fs::list_backups(folder, id)
            .unwrap_or_default()
            .into_iter()
            .map(|file| FileRow {
                source: folder.join(&file.name).display().to_string(),
                name: file.name,
                size: file.size,
            })
            .collect()
    }

    pub fn write(
        _app: &AppHandle,
        open: &Open,
        notebook: Notebook<'_>,
        settings: &BackupSettings,
        now: i64,
    ) -> io::Result<ReportRow> {
        let folder = Path::new(&settings.folder);
        if usable(&settings.folder, &open.path).is_err() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        // One that is gone may be on a disk that is not plugged in: making it
        // anew would fill the empty place where that disk belongs.
        if !folder.is_dir() {
            return Err(io::ErrorKind::NotFound.into());
        }
        let report = pkm_vault_fs::create_backup(
            open.vault.root_path(),
            folder,
            notebook,
            settings.include_trash,
            settings.keep,
            now,
            &mut |_| true,
        )?;
        Ok(ReportRow {
            name: report.name,
            size: report.size,
            entries: report.entries,
            verified: true,
            pruned: report.pruned,
        })
    }

    pub fn open(_app: &AppHandle, source: &str) -> io::Result<Zip> {
        Ok(Zip(File::open(source)?, None))
    }
}

/// A folder of the phone that another app holds; its files have addresses.
#[cfg(target_os = "android")]
mod place {
    use super::*;
    use crate::secret_store::{
        SecretError,
        android::{load_class, with_env},
    };
    use jni::objects::{JClass, JObject, JString, JValue};
    use std::io::{Seek, SeekFrom};
    use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

    const CLASS: &str = "dev.frostflake.Frostflake.BackupFolder";

    fn ask(method: &str, arguments: &[&str]) -> io::Result<String> {
        let answer = with_env(|env, context| {
            let class = load_class(env, context, CLASS)?;
            let class = env
                .new_local_ref(class.as_obj())
                .map_err(|_| SecretError::Unavailable)?;
            let mut texts: Vec<JObject<'_>> = Vec::new();
            for argument in arguments {
                let text = env
                    .new_string(argument)
                    .map_err(|_| SecretError::Unavailable)?;
                texts.push(text.into());
            }
            let mut values = vec![JValue::Object(context)];
            values.extend(texts.iter().map(JValue::Object));
            let kind = format!(
                "(Landroid/content/Context;{})Ljava/lang/String;",
                "Ljava/lang/String;".repeat(arguments.len())
            );
            let answer = env
                .call_static_method(JClass::from(class), method, kind, &values)
                .and_then(|answer| answer.l())
                .map_err(|_| SecretError::Unavailable)?;
            let answer: String = env
                .get_string(&JString::from(answer))
                .map_err(|_| SecretError::Unavailable)?
                .into();
            Ok(answer)
        });
        match answer {
            Ok(answer) if !answer.is_empty() => Ok(answer),
            _ => Err(io::ErrorKind::PermissionDenied.into()),
        }
    }

    fn all(folder: &str) -> io::Result<Vec<FileRow>> {
        serde_json::from_str(&ask("list", &[folder])?).map_err(io::Error::other)
    }

    pub fn usable(folder: &str, _vault: &Path) -> Result<(), CommandError> {
        if folder.starts_with("content://") {
            Ok(())
        } else {
            Err(failed(
                "invalid_backup_folder",
                "Choose a folder on this phone for the backups.",
            ))
        }
    }

    pub fn name(folder: &str) -> String {
        if folder.is_empty() {
            return String::new();
        }
        ask("name", &[folder]).unwrap_or_default()
    }

    pub fn file_name(source: &str) -> String {
        ask("fileName", &[source]).unwrap_or_default()
    }

    pub fn list(folder: &str, id: &str) -> Vec<FileRow> {
        let files = all(folder).unwrap_or_default();
        pkm_vault_fs::backups_of(files.iter().map(|file| file.name.clone()), id)
            .into_iter()
            .filter_map(|name| files.iter().find(|file| file.name == name).cloned())
            .collect()
    }

    /// There is no name that comes only at the end here, so the file being
    /// written is noted first: one that was cut off is taken away next time.
    pub fn write(
        app: &AppHandle,
        open: &Open,
        notebook: Notebook<'_>,
        settings: &BackupSettings,
        now: i64,
    ) -> io::Result<ReportRow> {
        let dir = &app.state::<AppConfig>().dir;
        if !settings.unfinished.is_empty() {
            let _ = ask("delete", &[&settings.unfinished]);
        }
        let there = all(&settings.folder)?;
        let name = (0..10_000)
            .map(|number| pkm_vault_fs::backup_name(notebook, now, number))
            .find(|name| !there.iter().any(|file| file.name == *name))
            .ok_or(io::ErrorKind::AlreadyExists)?;
        let file = ask("create", &[&settings.folder, &name])?;
        change(dir, notebook.id, |saved| saved.unfinished.clone_from(&file))?;
        let made = (|| {
            let mut out = document(app, &file, true)?;
            let record = pkm_vault_fs::write_backup(
                open.vault.root_path(),
                settings.include_trash,
                &mut out,
                &mut |_| true,
            )?;
            // Some folders of other apps cannot; reading it back decides.
            let _ = out.sync_all();
            drop(out);
            let mut back = readable(app, &file)?;
            pkm_vault_fs::check_export(&record, &mut back.0, &mut |_| true)
        })();
        let report = match made {
            Ok(report) => report,
            Err(error) => {
                if ask("delete", &[&file]).is_ok() {
                    let _ = change(dir, notebook.id, |saved| saved.unfinished.clear());
                }
                return Err(error);
            }
        };
        change(dir, notebook.id, |saved| saved.unfinished.clear())?;
        let mut pruned = Vec::new();
        let kept = list(&settings.folder, notebook.id);
        let extra = kept.len().saturating_sub(settings.keep.max(1));
        for old in kept
            .into_iter()
            .take(extra)
            .filter(|old| old.source != file)
        {
            if ask("delete", &[&old.source]).is_ok() {
                pruned.push(old.name);
            }
        }
        Ok(ReportRow {
            name,
            size: report.size,
            entries: report.files,
            verified: true,
            pruned,
        })
    }

    fn document(app: &AppHandle, source: &str, write: bool) -> io::Result<File> {
        let path: FilePath = source.parse().map_err(io::Error::other)?;
        let mut options = OpenOptions::new();
        options.read(!write).write(write).truncate(write);
        app.fs().open(path, options)
    }

    /// A file of a cloud drive comes as a stream; it is copied to be read.
    fn readable(app: &AppHandle, source: &str) -> io::Result<Zip> {
        let mut file = document(app, source, false)?;
        if file.seek(SeekFrom::End(0)).is_ok_and(|size| size > 0)
            && file.seek(SeekFrom::Start(0)).is_ok()
        {
            return Ok(Zip(file, None));
        }
        let mut file = document(app, source, false)?;
        let folder = app.path().app_cache_dir().map_err(io::Error::other)?;
        std::fs::create_dir_all(&folder)?;
        let copy = folder.join(format!("backup-{}.zip", now_ms()));
        // From here on the copy goes away, however this ends.
        let mut zip = Zip(
            File::options()
                .read(true)
                .write(true)
                .create_new(true)
                .open(&copy)?,
            Some(copy),
        );
        io::copy(&mut file, &mut zip.0)?;
        zip.0.seek(SeekFrom::Start(0))?;
        Ok(zip)
    }

    pub fn open(app: &AppHandle, source: &str) -> io::Result<Zip> {
        readable(app, source)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 24 * 60 * 60 * 1000;
    const NOW: i64 = 1_797_336_000_000;

    fn on() -> BackupSettings {
        BackupSettings {
            enabled: true,
            folder: "/backups".into(),
            since: NOW,
            ..BackupSettings::default()
        }
    }

    #[test]
    fn one_a_day_and_a_failed_one_again_after_an_hour() {
        let mut settings = on();
        assert!(due(&settings, NOW));
        assert!(!due(&BackupSettings::default(), NOW));
        settings.last_try = NOW;
        assert!(!due(&settings, NOW + AGAIN - 1));
        assert!(due(&settings, NOW + AGAIN));
        // A clock set back does not stop it for good.
        assert!(due(&settings, NOW - DAY));
        settings.last_at = now_text(NOW);
        assert!(!due(&settings, NOW + AGAIN));
        assert!(due(&settings, NOW + DAY));
    }

    #[test]
    fn the_notice_is_for_no_backup_and_for_days_without_a_good_one() {
        let mut settings = BackupSettings::default();
        assert_eq!(notice(&settings, NOW), "off");
        settings.quiet = true;
        assert_eq!(notice(&settings, NOW), "");
        let mut settings = on();
        settings.quiet = true;
        settings.last_result = "Failed".into();
        assert_eq!(notice(&settings, NOW + DAY), "");
        assert_eq!(notice(&settings, NOW + 4 * DAY), "failing");
        settings.last_good = NOW + 3 * DAY;
        assert_eq!(notice(&settings, NOW + 4 * DAY), "");
        // The app was simply not open for a while.
        settings.last_result = "Verified".into();
        assert_eq!(notice(&settings, NOW + 40 * DAY), "");
    }
}
