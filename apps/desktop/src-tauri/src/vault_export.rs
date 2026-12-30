//! Settings → Vault → "Export my vault": the whole vault as one ZIP, where
//! the user chooses. The archive itself is `pkm_vault_fs::export`.

use std::{
    io,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

use pkm_vault_fs::{ExportProgress, ExportReport};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri_plugin_fs::FilePath;

use crate::{CommandError, Session, command_task, failed, sync_setup::pick_new_file};

/// One export at a time; a second one would only compete for the disk.
static RUNNING: AtomicBool = AtomicBool::new(false);
static STOP: AtomicBool = AtomicBool::new(false);
/// Often enough to look alive, seldom enough to cost nothing.
const EVERY: Duration = Duration::from_millis(150);

/// Tells the page how far it is, until `stop`.
pub fn teller(
    progress: Channel<ProgressRow>,
    stop: &'static AtomicBool,
) -> impl FnMut(&ExportProgress) -> bool {
    let mut last: Option<Instant> = None;
    move |now| {
        if last.is_none_or(|at| at.elapsed() >= EVERY) {
            last = Some(Instant::now());
            let _ = progress.send(ProgressRow {
                files: now.files,
                total_files: now.total_files,
                bytes: now.bytes,
                total_bytes: now.total_bytes,
                checking: now.checking,
            });
        }
        !stop.load(Ordering::SeqCst)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressRow {
    files: usize,
    total_files: usize,
    bytes: u64,
    total_bytes: u64,
    checking: bool,
}

#[derive(Serialize)]
pub struct ReportRow {
    files: usize,
    size: u64,
    temporary: usize,
    links: usize,
}

struct Running;

impl Running {
    fn start() -> Option<Self> {
        let free = !RUNNING.swap(true, Ordering::SeqCst);
        if free {
            STOP.store(false, Ordering::SeqCst);
        }
        free.then_some(Self)
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

/// None when the user chose no place.
#[tauri::command]
pub async fn export_vault(
    app: tauri::AppHandle,
    session: tauri::State<'_, Session>,
    name: String,
    include_trash: bool,
    progress: Channel<ProgressRow>,
) -> Result<Option<ReportRow>, CommandError> {
    let open = session.current()?;
    let root = open.vault.root_path().to_path_buf();
    let Some(running) = Running::start() else {
        return Err(failed("export_running", "An export is already running."));
    };
    let Some(target) = pick_new_file(&app, "Export the vault", &name).await? else {
        return Ok(None);
    };
    let report = command_task(move || {
        let _running = running;
        let mut tell = teller(progress, &STOP);
        write(&app, &root, target, include_trash, &mut tell).map_err(|error| explain(&error))
    })
    .await?;
    Ok(Some(ReportRow {
        files: report.files,
        size: report.size,
        temporary: report.temporary,
        links: report.links,
    }))
}

#[tauri::command]
pub fn stop_vault_export() {
    STOP.store(true, Ordering::SeqCst);
}

fn explain(error: &io::Error) -> CommandError {
    let (code, message) = match error.kind() {
        io::ErrorKind::Interrupted => ("export_stopped", "The export was stopped."),
        io::ErrorKind::AlreadyExists => (
            "export_exists",
            "That file already exists. Save the export under a new name.",
        ),
        io::ErrorKind::InvalidInput => (
            "export_inside_vault",
            "Choose a place outside the vault: the export would become part of it.",
        ),
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => (
            "export_no_room",
            "There is not enough free space there. Choose another place.",
        ),
        io::ErrorKind::PermissionDenied => (
            "export_not_allowed",
            "A file could not be read, or Frostflake may not write there. Nothing was exported.",
        ),
        io::ErrorKind::InvalidData => (
            "export_check_failed",
            "The file did not read back as it was written, so it does not count as an export. Choose another place.",
        ),
        _ => (
            "export_failed",
            "The vault could not be exported. Your vault is unchanged; choose another place, then try again.",
        ),
    };
    failed(code, message)
}

#[cfg(not(target_os = "android"))]
fn write(
    _app: &tauri::AppHandle,
    root: &Path,
    target: FilePath,
    include_trash: bool,
    tell: &mut dyn FnMut(&ExportProgress) -> bool,
) -> io::Result<ExportReport> {
    let target = target
        .into_path()
        .map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    pkm_vault_fs::export_vault(root, &target, include_trash, tell)
}

/// The dialog of Android made a new, empty document. It is written front to
/// back, then opened again and read. One that failed is emptied, so nobody
/// takes half an export for a whole one.
#[cfg(target_os = "android")]
fn write(
    app: &tauri::AppHandle,
    root: &Path,
    target: FilePath,
    include_trash: bool,
    tell: &mut dyn FnMut(&ExportProgress) -> bool,
) -> io::Result<ExportReport> {
    use tauri_plugin_fs::{FsExt, OpenOptions};

    let open = |read: bool| {
        let mut options = OpenOptions::new();
        options.read(read).write(!read).truncate(!read);
        app.fs().open(target.clone(), options)
    };
    let written = (|| {
        let mut file = open(false)?;
        let record = pkm_vault_fs::write_export(root, include_trash, &mut file, tell)?;
        file.sync_all()?;
        drop(file);
        pkm_vault_fs::check_export(&record, &mut open(true)?, tell)
    })();
    if written.is_err() {
        let _ = open(false);
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_export_runs_at_a_time_and_a_stop_ends_only_that_one() {
        let first = Running::start().expect("free");
        stop_vault_export();
        assert!(Running::start().is_none());
        assert!(STOP.load(Ordering::SeqCst));
        drop(first);
        let second = Running::start().expect("free again");
        assert!(!STOP.load(Ordering::SeqCst), "an old stop does not count");
        drop(second);
    }
}
