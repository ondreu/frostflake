/// Writes a status line to stderr and ignores a failed write. Started from
/// a desktop launcher, stderr can be a pipe nobody reads any more; then
/// `eprintln!` panics on the broken pipe, and every vault open and create
/// failed with "The app could not finish that step" until the app was
/// started another way (December 12, nightly 680828f from Gear Lever).
/// `clippy.toml` disallows `eprintln!` and `println!` in this crate.
macro_rules! log_line {
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = writeln!(std::io::stderr().lock(), $($arg)*);
    }};
}

mod ai;
mod attachments;
mod background_sync;
mod backup_settings;
mod backups;
mod busy;
mod captures;
mod drafts;
mod durable_file;
#[cfg(not(target_os = "android"))]
mod former_id;
#[cfg(target_os = "linux")]
mod frame_rate;
mod imports;
#[cfg(target_os = "linux")]
mod media_server;
#[cfg(all(target_os = "linux", target_env = "gnu"))]
mod memory;
#[cfg(target_os = "linux")]
mod microphone;
mod movement_pictures;
mod outside;
mod pairing;
pub mod panic_log;
mod recordings;
mod reminders;
mod sandbox;
mod search_model;
mod secret_store;
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
mod shared_files;
mod spelling;
mod sync_setup;
#[cfg(not(mobile))]
mod system_trash;
mod task_widget;
mod updates;
mod uploads;
mod vault_export;
mod vault_rename;
mod vault_trash;
mod vaults;
mod video;
mod video_range;
mod web_page;
#[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]
mod widget_notes;

use std::{
    env, fs, io,
    path::{Path, PathBuf},
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use pkm_core::{EditError, Note, Revision};
use pkm_mesh_native::{
    config::MeshConfig,
    map::{DeviceMap, device_map},
    state::MeshState,
};
use pkm_retrieval::find::FindRequest;
use pkm_sync_native::{FileStateStore, SyncConfig, SyncService, SyncStatus};
use pkm_vault_fs::folders::{FolderAction, FolderPlan, FolderReceipt};
use pkm_vault_fs::{
    AddTaskReceipt, BatchItem, BatchOperation, BatchOutcome, BatchPreview, BatchRequest,
    BatchResult, Citation, CitationResult, ConflictCopy, Conventions, ListKind, ListPage,
    NoteTypes, RecoveryReport, RecoverySummary, Resolution, ResolveReceipt, SearchPage, TagTree,
    TaskQueryResult, Vault, VaultError,
};
use serde::Serialize;
use tauri::Manager;
use vaults::{KnownVault, Registry, VaultKind};

/// An open vault and the services that belong to it. `info` and
/// `allow_write` change together when the user confirms or revokes
/// editing (`set_allow_write`); sync and mesh reads go through the
/// same fields, so a revoked vault stops being written by them too.
struct Open {
    info: std::sync::Mutex<VaultInfo>,
    vault: Arc<Vault>,
    /// The vault's folder.
    path: PathBuf,
    /// Where writes are recorded, when they are (`PKM_AUDIT_LOG`).
    audit: Option<Arc<pkm_vault_fs::FileAuditLog>>,
    allow_write: std::sync::atomic::AtomicBool,
    /// Background sync, when the app owns the vault's replica (`--sync`).
    sync: std::sync::RwLock<Option<Arc<SyncService>>>,
    /// Serverless sync between the user's devices (`--mesh`, or set up in
    /// Settings → Sync); it can start while the vault is open.
    mesh: std::sync::RwLock<Option<Arc<sync_setup::MeshRun>>>,
    /// The vault's sync files in app configuration; `None` for a vault
    /// named on the command line, which is not in the app's list.
    sync_files: Option<sync_setup::SyncFiles>,
    /// Held while this window syncs the vault or sets sync up.
    way_lock: std::sync::Mutex<Option<fs::File>>,
    /// Sync setup in progress.
    setup: std::sync::Mutex<sync_setup::Setup>,
    /// Set when the vault is closed: nothing starts its sync again.
    closed: std::sync::Mutex<bool>,
    /// The device map from before the service took over (`background_sync.rs`).
    resting: std::sync::Mutex<Option<DeviceMap>>,
    /// The user's agents on this computer, while the vault is open.
    agents: std::sync::Mutex<Option<pkm_agents::AgentService>>,
}

/// What the app shows about the open vault.
#[derive(Clone, Serialize)]
struct VaultInfo {
    /// The ID in the app's vault list; `None` for a vault named on the
    /// command line (tests and scripts), which is not listed.
    id: Option<String>,
    name: String,
    path: String,
    kind: VaultKind,
    writable: bool,
}

/// What the UI can do on the platform it runs on.
#[derive(Clone, Serialize)]
struct PlatformInfo {
    mobile: bool,
    folder_picker: bool,
    /// True when the window manager kept native chrome: the UI must hide its
    /// own title strip rather than draw a second bar over the native one.
    native_window_chrome: bool,
    /// The locale the system writes dates in, as it names it; none where the
    /// webview's own is right.
    date_locale: Option<String>,
    /// Whether this app can show notifications here (`reminders.rs`).
    reminders: bool,
}

/// The locale for dates by the POSIX order: `LC_ALL`, `LC_TIME`, `LANG`; an
/// empty value counts as unset. A webview only knows the language of
/// messages, which is often another one.
fn date_locale(variable: impl Fn(&str) -> Option<String>) -> Option<String> {
    ["LC_ALL", "LC_TIME", "LANG"]
        .into_iter()
        .find_map(|name| variable(name).filter(|value| !value.is_empty()))
}

#[cfg(test)]
mod date_locale_tests {
    use super::date_locale;

    #[test]
    fn dates_follow_the_time_locale_not_the_language() {
        let with = |set: &'static [(&str, &str)]| {
            date_locale(|name| {
                set.iter()
                    .find(|(key, _)| *key == name)
                    .map(|(_, value)| value.to_string())
            })
        };
        assert_eq!(
            with(&[("LANG", "en_US.UTF-8"), ("LC_TIME", "cs_CZ.UTF-8")]).as_deref(),
            Some("cs_CZ.UTF-8")
        );
        assert_eq!(
            with(&[("LANG", "en_US.UTF-8"), ("LC_TIME", "")]).as_deref(),
            Some("en_US.UTF-8")
        );
        assert_eq!(
            with(&[("LC_TIME", "cs_CZ.UTF-8"), ("LC_ALL", "de_DE")]).as_deref(),
            Some("de_DE")
        );
        assert_eq!(with(&[]), None);
    }
}

/// Set during setup, before the webview loads; read by `platform_info`.
static NATIVE_WINDOW_CHROME: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Which side draws the window's title strip and controls.
#[cfg(not(mobile))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WindowChrome {
    /// Borderless window: the app draws the strip and its own controls.
    App,
    /// The window manager kept its chrome: no in-app strip is drawn.
    Native,
}

/// Decides the title bar from the result of `set_decorations(false)`. The
/// decision is a pure function so the refusal path can be tested without a
/// window manager. Passing the result keeps the call site honest.
#[cfg(not(mobile))]
fn window_chrome_after<E>(decorations: Result<(), E>) -> WindowChrome {
    match decorations {
        Ok(()) => WindowChrome::App,
        Err(_) => WindowChrome::Native,
    }
}

#[cfg(all(test, not(mobile)))]
mod window_chrome_tests {
    use super::{WindowChrome, window_chrome_after};

    /// A window manager that refuses borderless mode must keep native chrome.
    #[test]
    fn refused_borderless_mode_uses_native_chrome() {
        assert_eq!(
            window_chrome_after(Err("decorations refused by the window manager")),
            WindowChrome::Native
        );
    }

    /// A successful borderless request keeps the in-app title bar.
    #[test]
    fn accepted_borderless_mode_keeps_the_app_title_bar() {
        assert_eq!(window_chrome_after(Ok::<(), &str>(())), WindowChrome::App);
    }
}

type AnyError = Box<dyn std::error::Error + Send + Sync>;

/// App configuration outside every vault.
struct AppConfig {
    /// The app's configuration folder (`pkm_vault_fs::app_config_dir`).
    dir: PathBuf,
    /// The app's private data folder; mobile vaults live under it.
    #[cfg_attr(not(mobile), allow(dead_code))]
    data: PathBuf,
    registry: Registry,
}

/// The app's state: the open vault, if any. It can change while the app
/// runs (the welcome screen opens one).
#[derive(Default)]
struct Session {
    open: std::sync::RwLock<Option<Arc<Open>>>,
}

impl Session {
    fn with(open: Open) -> Self {
        Self {
            open: std::sync::RwLock::new(Some(Arc::new(open))),
        }
    }

    /// The open vault, if any.
    fn get(&self) -> Option<Arc<Open>> {
        self.open
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// The open vault, or `no_vault` for commands that need one.
    fn current(&self) -> Result<Arc<Open>, CommandError> {
        self.get().ok_or_else(|| CommandError::Failed {
            code: "no_vault",
            message: "No vault is open.".into(),
        })
    }
}

impl Open {
    fn new(info: VaultInfo, vault: Arc<Vault>, path: PathBuf, allow_write: bool) -> Self {
        Self {
            info: std::sync::Mutex::new(info),
            vault,
            path,
            audit: None,
            allow_write: std::sync::atomic::AtomicBool::new(allow_write),
            sync: std::sync::RwLock::new(None),
            mesh: std::sync::RwLock::new(None),
            sync_files: None,
            way_lock: std::sync::Mutex::new(None),
            setup: std::sync::Mutex::new(sync_setup::Setup::default()),
            closed: std::sync::Mutex::new(false),
            resting: std::sync::Mutex::new(None),
            agents: std::sync::Mutex::new(None),
        }
    }

    fn set_agents(&self, service: pkm_agents::AgentService) {
        *self
            .agents
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(service);
    }

    /// Runs `with` on the agent service, when this vault has one.
    fn agents<T>(&self, with: impl FnOnce(&pkm_agents::AgentService) -> T) -> Option<T> {
        self.agents
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .map(with)
    }

    /// Looks for a new message to an agent without waiting for the next poll.
    fn wake_agents(&self) {
        let _ = self.agents(pkm_agents::AgentService::wake);
    }

    /// Stops the agents' programs; each conversation says it was stopped.
    fn stop_agents(&self) {
        drop(
            self.agents
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .take(),
        );
    }

    /// The running server sync, if any.
    fn sync(&self) -> Option<Arc<SyncService>> {
        self.sync
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    fn set_sync(&self, sync: Arc<SyncService>) {
        *self
            .sync
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(sync);
    }

    /// The running mesh, if any.
    fn mesh(&self) -> Option<Arc<sync_setup::MeshRun>> {
        self.mesh
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    fn set_mesh(&self, run: Arc<sync_setup::MeshRun>) {
        *self
            .mesh
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(run);
        *self
            .resting
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
    }

    /// Confirms (or revokes) editing this vault, in the session and in
    /// what the UI shows; the registry keeps it across restarts.
    fn set_allow_write(&self, writable: bool) {
        let mut info = self
            .info
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        info.writable = writable;
        self.allow_write
            .store(writable, std::sync::atomic::Ordering::SeqCst);
    }

    /// What the UI shows about the open vault.
    fn info(&self) -> VaultInfo {
        self.info
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Whether writes are allowed (the user's editing confirmation).
    fn allow_write(&self) -> bool {
        self.allow_write.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Starts a sync round soon after a write.
    fn wrote(&self) {
        if let Some(sync) = self.sync() {
            sync.notify_write();
        }
        if let Some(run) = self.mesh() {
            run.service.round_soon();
        }
        background_sync::wrote();
    }

    /// Takes back [`Open::stop_sync`], for a vault that is not closed after all.
    fn reopen(&self) {
        *self
            .closed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = false;
    }

    /// Stops server sync and the device group, if running, and waits until
    /// both have released their state.
    fn stop_sync(&self) {
        // First, so their last words still sync.
        self.stop_agents();
        *self
            .closed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = true;
        self.stop_ways();
        let setup = self
            .setup
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        sync_setup::release_idle_way(self, &setup);
    }

    /// Takes the vault's sync lock, unless this window has it already.
    fn hold_way(&self) -> Result<(), CommandError> {
        background_sync::take_turn()?;
        let mut held = self
            .way_lock
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let (None, Some(files)) = (&*held, &self.sync_files) {
            *held = Some(background_sync::take_way(files)?);
        }
        Ok(())
    }

    /// Stops the way the vault syncs; the agents stay.
    fn stop_ways(&self) {
        let sync = self
            .sync
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(sync) = sync {
            sync.stop();
        }
        if let Some(mesh) = self.take_mesh() {
            mesh.stop();
        }
    }

    fn take_mesh(&self) -> Option<Arc<sync_setup::MeshRun>> {
        self.mesh
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take()
    }

    /// Ends the device group at once, for the service that goes on with it.
    fn stop_mesh_now(&self) {
        if let Some(mesh) = self.take_mesh() {
            mesh.stop_now();
        }
    }
}

#[derive(Serialize)]
struct Snapshot {
    path: String,
    source: String,
    revision: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    recovery_id: Option<String>,
}

impl Snapshot {
    fn new(path: String, note: Note) -> Self {
        Self {
            path,
            revision: note.revision().to_string(),
            source: note.into_source(),
            recovery_id: None,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum CommandError {
    Conflict {
        current_revision: String,
    },
    RecoveryRequired {
        recovery_id: String,
    },
    Failed {
        code: &'static str,
        message: String,
    },
    /// A panicked blocking worker: same error code, plus the step that
    /// failed so the UI can name it and point at the written log.
    WorkerFailed {
        code: &'static str,
        step: String,
        message: String,
    },
}

impl From<VaultError> for CommandError {
    fn from(error: VaultError) -> Self {
        match error {
            VaultError::Edit(EditError::StaleRevision { actual }) => Self::Conflict {
                current_revision: actual.to_string(),
            },
            VaultError::RecoveryRequired { id } => Self::RecoveryRequired { recovery_id: id },
            other => Self::Failed {
                code: other.code(),
                message: other.to_string(),
            },
        }
    }
}

#[tauri::command]
fn can_write(session: tauri::State<'_, Session>) -> bool {
    session.get().is_some_and(|open| open.allow_write())
}

#[tauri::command]
fn can_batch(session: tauri::State<'_, Session>) -> bool {
    session
        .get()
        .is_some_and(|open| open.allow_write() && open.vault.can_batch())
}

#[tauri::command]
fn can_recover(session: tauri::State<'_, Session>) -> bool {
    session
        .get()
        .is_some_and(|open| open.allow_write() && open.vault.can_recover())
}

#[tauri::command]
async fn plan_folder(
    session: tauri::State<'_, Session>,
    action: FolderAction,
) -> Result<FolderPlan, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    let vault = Arc::clone(&open.vault);
    vault_task(move || vault.plan_folder(action)).await
}

#[tauri::command]
async fn apply_folder(
    session: tauri::State<'_, Session>,
    plan: FolderPlan,
) -> Result<FolderReceipt, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    let vault = Arc::clone(&open.vault);
    let receipt = vault_task(move || vault.apply_folder(&plan)).await?;
    open.wrote();
    Ok(receipt)
}

#[tauri::command]
async fn undo_folder(
    session: tauri::State<'_, Session>,
    id: String,
) -> Result<FolderReceipt, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    let vault = Arc::clone(&open.vault);
    let receipt = vault_task(move || vault.undo_folder(&id)).await?;
    open.wrote();
    Ok(receipt)
}

#[tauri::command]
async fn notebook_kind(
    session: tauri::State<'_, Session>,
) -> Result<pkm_objects::notebook::NotebookKind, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || vault.notebook_kind()).await
}

#[tauri::command]
async fn find_file_wrapper(
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<Option<String>, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || vault.find_file_wrapper(&path)).await
}

#[tauri::command]
async fn give_file_object(
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<Option<String>, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || vault.give_file_object(&path)).await
}

#[tauri::command]
async fn preview_schema_change(
    session: tauri::State<'_, Session>,
    type_name: String,
    change: pkm_objects::schema::SchemaChange,
) -> Result<pkm_vault_fs::SchemaChangePlan, CommandError> {
    let open = session.current()?;
    let vault = Arc::clone(&open.vault);
    let result = vault_task(move || vault.preview_schema_change(&type_name, &change)).await?;
    Ok(result)
}

#[tauri::command]
async fn apply_schema_change(
    session: tauri::State<'_, Session>,
    type_name: String,
    change: pkm_objects::schema::SchemaChange,
    id: String,
) -> Result<pkm_vault_fs::ObjectOperationReceipt, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    let vault = Arc::clone(&open.vault);
    let result = vault_task(move || vault.apply_schema_change(&type_name, &change, &id)).await?;
    open.wrote();
    Ok(result)
}

#[tauri::command]
async fn undo_schema_change(
    session: tauri::State<'_, Session>,
    id: String,
) -> Result<pkm_vault_fs::ObjectOperationReceipt, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    let vault = Arc::clone(&open.vault);
    let result = vault_task(move || vault.undo_schema_change(&id)).await?;
    open.wrote();
    Ok(result)
}

#[tauri::command]
async fn preview_type_change(
    session: tauri::State<'_, Session>,
    path: String,
    new_type: String,
    mode: pkm_objects::schema::TypeChangeMode,
) -> Result<pkm_vault_fs::TypeChangePlan, CommandError> {
    let open = session.current()?;
    let vault = Arc::clone(&open.vault);
    let result = vault_task(move || vault.preview_type_change(&path, &new_type, &mode)).await?;
    Ok(result)
}

#[tauri::command]
async fn apply_type_change(
    session: tauri::State<'_, Session>,
    path: String,
    new_type: String,
    mode: pkm_objects::schema::TypeChangeMode,
    id: String,
) -> Result<pkm_vault_fs::ObjectOperationReceipt, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    let vault = Arc::clone(&open.vault);
    let result = vault_task(move || vault.apply_type_change(&path, &new_type, &mode, &id)).await?;
    open.wrote();
    Ok(result)
}

#[tauri::command]
async fn undo_type_change(
    session: tauri::State<'_, Session>,
    id: String,
) -> Result<pkm_vault_fs::ObjectOperationReceipt, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    let vault = Arc::clone(&open.vault);
    let result = vault_task(move || vault.undo_type_change(&id)).await?;
    open.wrote();
    Ok(result)
}

#[tauri::command]
async fn preview_bulk_change(
    session: tauri::State<'_, Session>,
    change: pkm_vault_fs::BulkChange,
) -> Result<pkm_vault_fs::BulkPlan, CommandError> {
    let open = session.current()?;
    let vault = Arc::clone(&open.vault);
    let result = vault_task(move || vault.preview_bulk_change(&change)).await?;
    Ok(result)
}

#[tauri::command]
async fn apply_bulk_change(
    session: tauri::State<'_, Session>,
    change: pkm_vault_fs::BulkChange,
    id: String,
) -> Result<pkm_vault_fs::ObjectOperationReceipt, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    let vault = Arc::clone(&open.vault);
    let result = vault_task(move || vault.apply_bulk_change(&change, &id)).await?;
    open.wrote();
    Ok(result)
}

#[tauri::command]
async fn undo_bulk_change(
    session: tauri::State<'_, Session>,
    id: String,
    keep: Option<bool>,
) -> Result<pkm_vault_fs::ObjectOperationReceipt, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    let vault = Arc::clone(&open.vault);
    let result = vault_task(move || vault.undo_bulk_change(&id, keep.unwrap_or(false))).await?;
    open.wrote();
    Ok(result)
}

#[tauri::command]
async fn list_recoveries(
    session: tauri::State<'_, Session>,
) -> Result<Vec<RecoverySummary>, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.recovery_summaries()).await
}

#[tauri::command]
async fn read_recovery(
    session: tauri::State<'_, Session>,
    id: String,
) -> Result<RecoveryReport, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.recovery_report(&id)).await
}

#[tauri::command]
async fn acknowledge_recovery(
    session: tauri::State<'_, Session>,
    id: String,
    review_revision: String,
) -> Result<RecoveryReport, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.acknowledge_recovery(&id, &review_revision)).await
}

#[tauri::command]
async fn prune_recovery(
    session: tauri::State<'_, Session>,
    dry_run: bool,
    quiet_days: u32,
    keep_per_path: usize,
    ids: Option<Vec<String>>,
) -> Result<pkm_vault_fs::PruneReport, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let options = pkm_vault_fs::PruneOptions {
        quiet: std::time::Duration::from_secs(u64::from(quiet_days) * 24 * 60 * 60),
        keep_per_path,
        dry_run,
        only: ids,
    };
    vault_task(move || vault.prune_recovery(&options, Some("desktop cleanup"))).await
}

/// One folder's direct children for the file explorer: folders, then
/// notes, by name, paginated; hidden entries and links are skipped.
#[tauri::command]
async fn list_folder(
    session: tauri::State<'_, Session>,
    folder: String,
    cursor: Option<String>,
) -> Result<ListPage, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.list_notes(&folder, ListKind::All, cursor.as_deref(), 100)).await
}

/// Every note, base, and sheet this session may read, for the quick
/// switcher.
#[tauri::command]
async fn list_paths(session: tauri::State<'_, Session>) -> Result<Vec<String>, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.list_paths()).await
}

/// Answers questions about the names of files: the first that fit and how many
/// there are. Questions that name the same `list` are answered from one look
/// through the vault.
#[tauri::command]
async fn find_paths(
    session: tauri::State<'_, Session>,
    list: String,
    asks: Vec<pkm_vault_fs::PathAsk>,
) -> Result<Vec<pkm_vault_fs::PathsFound>, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.find_paths(&list, &asks)).await
}

/// Which of these paths `list_paths` would give now.
#[tauri::command]
async fn paths_there(
    session: tauri::State<'_, Session>,
    paths: Vec<String>,
) -> Result<Vec<String>, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.paths_there(&paths)).await
}

/// The conventions the open vault already uses. Read-only: the walk writes
/// nothing, not even in `.frostflake/`, and needs no `allow_write` flag.
#[tauri::command]
async fn detect_conventions(
    session: tauri::State<'_, Session>,
) -> Result<Conventions, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || Ok(vault.detect_conventions())).await
}

/// The tag hierarchy of the notes this session may read, with direct and
/// descendant note counts; with `prefix`, only that tag's subtree.
#[tauri::command]
async fn tag_tree(
    session: tauri::State<'_, Session>,
    prefix: Option<String>,
) -> Result<TagTree, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.tag_tree(prefix.as_deref())).await
}

/// The paths of notes carrying a tag or one of its descendants, with the
/// shared core rules and only the notes this session may read.
#[tauri::command]
async fn tag_notes(
    session: tauri::State<'_, Session>,
    tag: String,
) -> Result<Vec<String>, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.tag_notes(&tag)).await
}

#[derive(serde::Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
struct SearchCriteriaInput {
    folder: Option<String>,
    tags: Vec<String>,
    tag_match: Option<String>,
    note_type: Option<String>,
    properties: Vec<pkm_vault_fs::PropertyFilter>,
    updated_from: Option<String>,
    updated_to: Option<String>,
    created_from: Option<String>,
    created_to: Option<String>,
    mode: Option<String>,
}

impl Default for SearchCriteriaInput {
    fn default() -> Self {
        Self {
            folder: None,
            tags: Vec::new(),
            tag_match: None,
            note_type: None,
            properties: Vec::new(),
            updated_from: None,
            updated_to: None,
            created_from: None,
            created_to: None,
            mode: None,
        }
    }
}

#[tauri::command]
async fn search(
    session: tauri::State<'_, Session>,
    query: String,
    criteria: Option<SearchCriteriaInput>,
    cursor: Option<String>,
) -> Result<SearchPage, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || {
        let input = criteria.unwrap_or_default();
        let mode = match input.mode.as_deref() {
            Some("bm25") => pkm_vault_fs::SearchMode::Bm25,
            // Hybrid ranking embeds what the model has not read yet: a person
            // must not wait for that.
            _ if vault.meaning_ready() => pkm_vault_fs::SearchMode::Hybrid,
            _ => pkm_vault_fs::SearchMode::Bm25,
        };
        let criteria = pkm_vault_fs::SearchCriteria {
            folder: input.folder,
            tags: input.tags,
            tag_match: match input.tag_match.as_deref() {
                Some("exact") => pkm_vault_fs::TagMatch::Exact,
                _ => pkm_vault_fs::TagMatch::Descendants,
            },
            note_type: input.note_type,
            properties: input.properties,
            updated_from: input.updated_from,
            updated_to: input.updated_to,
            created_from: input.created_from,
            created_to: input.created_to,
            mode,
        };
        vault.search_criteria(&query, &criteria, cursor.as_deref(), 5)
    })
    .await
}

/// How long one search may read changed files before it answers with what it has.
const SEARCH_BUDGET: std::time::Duration = std::time::Duration::from_millis(200);

/// The search people use: Hearth's field, the switcher and Deep search.
#[tauri::command]
async fn find_notes(
    session: tauri::State<'_, Session>,
    request: FindRequest,
) -> Result<pkm_vault_fs::Found, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || vault.find_notes(&request, SEARCH_BUDGET)).await
}

/// The notes most like one of them, best first.
#[tauri::command]
async fn similar_notes(
    session: tauri::State<'_, Session>,
    path: String,
    limit: usize,
) -> Result<Vec<pkm_retrieval::find::SimilarHit>, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || vault.similar_notes(&path, limit.min(50))).await
}

/// Notes near the query in meaning; null without a model on this device.
#[tauri::command]
async fn find_by_meaning(
    session: tauri::State<'_, Session>,
    request: FindRequest,
    alone: bool,
) -> Result<Option<pkm_vault_fs::FoundByMeaning>, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || vault.find_by_meaning(&request, alone)).await
}

/// The types, tags and folders Deep search offers as filters.
#[tauri::command]
async fn search_choices(
    session: tauri::State<'_, Session>,
) -> Result<pkm_retrieval::find::Choices, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || vault.search_choices(SEARCH_BUDGET)).await
}

#[tauri::command]
async fn resolve_citation(
    session: tauri::State<'_, Session>,
    citation: Citation,
) -> Result<CitationResult, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.resolve_citation(&citation)).await
}

/// Moves the captures waiting on this device into the Inbox (see
/// `captures.rs`) and reports what was saved since the page last asked,
/// including what the capture screen saved while the page was away. The page
/// calls it at start and whenever it comes back to the front, with the device
/// settings a save needs later without it.
#[tauri::command]
async fn collect_captures(
    session: tauri::State<'_, Session>,
    config: tauri::State<'_, AppConfig>,
    settings: captures::PageSettings,
) -> Result<captures::Collected, CommandError> {
    let (dir, data) = (config.dir.clone(), config.data.clone());
    let vault = session.get().and_then(|open| open.info().id);
    let result = busy::spawn_blocking(move || {
        if let Err(error) = captures::keep_settings(&data, vault, settings) {
            log_line!("pkm-desktop: capture settings were not saved: {error}");
        }
        captures::collect_for_page(&dir, &data)
    })
    .await
    .map_err(|error| worker_failed("collect_captures", &error))?;
    if !result.saved.is_empty()
        && let Some(open) = session.get()
    {
        open.wrote();
    }
    Ok(result)
}

/// What happened on the home screen's tasks widget since the page last asked
/// (see `task_widget.rs`): ticks, which the open vault then syncs, and what
/// the user tapped to open.
#[tauri::command]
fn task_widget_news(session: tauri::State<'_, Session>) -> task_widget::News {
    let news = task_widget::news();
    if news.ticked
        && let Some(open) = session.get()
    {
        open.wrote();
    }
    news
}

/// Imports the photo just taken for the open note and returns its embed. The
/// photo stays in the capture queue until `release_photo`, so if the note
/// never gets it, the Inbox does.
#[tauri::command]
async fn import_photo(
    session: tauri::State<'_, Session>,
    config: tauri::State<'_, AppConfig>,
    id: String,
    note_path: Option<String>,
) -> Result<String, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let vault_id = session.info().id.unwrap_or_default();
    let data = config.data.clone();
    let embed = busy::spawn_blocking(move || {
        captures::import_photo(&vault, &vault_id, &data, &id, note_path.as_deref())
    })
    .await
    .map_err(|error| worker_failed("import_photo", &error))?
    .map_err(|message| failed("photo_failed", message))?;
    session.wrote();
    Ok(embed)
}

/// The note holding the photo's embed is saved: the queue's copy can go.
#[tauri::command]
fn release_photo(config: tauri::State<'_, AppConfig>, id: String) -> Result<(), CommandError> {
    captures::release_photo(&config.data, &id)
        .map_err(|error| failed("photo_failed", error.to_string()))
}

/// The note could not take the photo: it becomes an Inbox capture.
#[tauri::command]
async fn photo_to_inbox(
    session: tauri::State<'_, Session>,
    config: tauri::State<'_, AppConfig>,
    id: String,
) -> Result<captures::Collected, CommandError> {
    let (dir, data) = (config.dir.clone(), config.data.clone());
    let result = busy::spawn_blocking(move || {
        captures::set_live(&id, false);
        captures::collect(&dir, &data)
    })
    .await
    .map_err(|error| worker_failed("photo_to_inbox", &error))?;
    if let Some(open) = session.get() {
        open.wrote();
    }
    Ok(result)
}

/// The daily note of `date` (YYYY-MM-DD), opened or created through the shared
/// write path with the UI's daily-notes settings (the defaults when none).
#[tauri::command]
async fn daily_note(
    session: tauri::State<'_, Session>,
    date: String,
    settings: Option<pkm_vault_fs::DailySettings>,
) -> Result<pkm_vault_fs::DailyNoteReceipt, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    let settings = settings.unwrap_or_else(|| vault.daily_settings());
    // An existing daily note opens without writing; creating a missing one
    // goes through the shared write path, which refuses while read-only.
    let writable = session.allow_write();
    let result = vault_task(move || vault.daily_note(&date, &settings, None, writable)).await;
    if result.as_ref().is_ok_and(|receipt| receipt.created) {
        session.wrote();
    }
    result
}

/// The daily notes of the open vault, newest first, with the UI's
/// daily-notes settings (the defaults when none).
#[tauri::command]
async fn list_daily_notes(
    session: tauri::State<'_, Session>,
    cursor: Option<String>,
    limit: Option<usize>,
    settings: Option<pkm_vault_fs::DailySettings>,
) -> Result<pkm_vault_fs::DailyNotePage, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    let settings = settings.unwrap_or_else(|| vault.daily_settings());
    vault_task(move || vault.list_daily_notes(&settings, cursor.as_deref(), limit.unwrap_or(100)))
        .await
}

/// What `capture_note` takes: the capture's folder, title, body, source,
/// and tags. The bytes are planned by the shared inbox core, identical to
/// MCP `capture`.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptureNoteRequest {
    folder: Option<String>,
    title: String,
    body: String,
    source: String,
    tags: Option<Vec<String>>,
}

/// Creates one inbox capture through the shared write path (the same
/// bytes MCP `capture` writes); a collision takes the next free name.
/// Refuses `read_only` on a read-only vault and writes nothing.
#[tauri::command]
async fn capture_note(
    session: tauri::State<'_, Session>,
    request: CaptureNoteRequest,
) -> Result<pkm_vault_fs::NoteReceipt, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    let tags = request.tags.unwrap_or_default();
    let result = vault_task(move || {
        vault.capture_note(
            request.folder.as_deref(),
            &request.title,
            &request.body,
            &request.source,
            None,
            &tags,
        )
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// What `process_inbox_note` takes: the capture's path and revision, the
/// processing mode, and the move folder.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProcessInboxRequest {
    path: String,
    revision: String,
    mode: String,
    folder: Option<String>,
}

/// Finishes one inbox capture as the vault's own setting says (`done`) or by
/// a named mode (flag / replace / move / archive / trash); every act is revision-checked and writes nothing on
/// refusal.
#[tauri::command]
async fn process_inbox_note(
    session: tauri::State<'_, Session>,
    request: ProcessInboxRequest,
) -> Result<pkm_vault_fs::ProcessedReceipt, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    let writable = session.allow_write();
    let result = vault_task(move || {
        vault.process_inbox_note(
            &request.path,
            &request.revision,
            &request.mode,
            request.folder.as_deref().unwrap_or(""),
            writable,
        )
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// The link edits that lead everything pointing at `from` to `to`; nothing is written.
#[tauri::command]
async fn plan_links(
    session: tauri::State<'_, Session>,
    from: String,
    to: String,
) -> Result<pkm_vault_fs::LinkPlan, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || vault.plan_move_links(&from, &to)).await
}

/// The vault's own rules for the Inbox and daily notes.
#[tauri::command]
async fn vault_rules(
    session: tauri::State<'_, Session>,
) -> Result<pkm_rules::VaultRules, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || vault.rules()).await
}

/// Saves one part of the rules; no note is touched.
#[tauri::command]
async fn save_vault_rules(
    session: tauri::State<'_, Session>,
    change: pkm_rules::Change,
) -> Result<pkm_rules::VaultRules, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || vault.save_rules(change)).await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// How many notes a rule finds, before it is saved.
#[tauri::command]
async fn preview_vault_rule(
    session: tauri::State<'_, Session>,
    change: pkm_rules::Change,
    settings: pkm_vault_fs::DailySettings,
    day: String,
) -> Result<serde_json::Value, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || vault.preview_rule(change, &settings, &day)).await
}

/// Changes the tag that makes a checkbox a task; "" makes every one a task.
#[tauri::command]
async fn save_task_filter(
    session: tauri::State<'_, Session>,
    filter: String,
) -> Result<(), CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || vault.save_task_filter(&filter)).await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// Makes a task as a note of its own.
#[tauri::command]
async fn add_task_note(
    session: tauri::State<'_, Session>,
    request: AddTaskRequest,
) -> Result<pkm_vault_fs::NoteReceipt, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let (text, fields) = request.fields();
    let result = vault_task(move || vault.add_task_note(&text, &fields, None)).await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// The vault's unprocessed inbox captures, grouped by source — the same
/// listing MCP `list_inbox` and the Inbox view show.
#[tauri::command]
async fn list_inbox(
    session: tauri::State<'_, Session>,
) -> Result<Vec<pkm_vault_fs::InboxGroup>, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.list_inbox()).await
}

/// The vault's object types from their template definitions; a vault
/// without definitions declares no types.
#[tauri::command]
async fn object_types(
    session: tauri::State<'_, Session>,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || match vault.object_types() {
        Ok(set) => serde_json::to_value(set)
            .map_err(|error| VaultError::from(std::io::Error::other(error))),
        Err(error) if error.code() == "unknown_type" => {
            Ok(serde_json::json!({"version": 1, "types": []}))
        }
        Err(error) => Err(error),
    })
    .await
}

/// One definition template's raw text and revision.
#[tauri::command]
async fn object_template_file(
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || {
        vault
            .type_template_file(&path)
            .map(|(source, revision)| serde_json::json!({"source": source, "revision": revision}))
    })
    .await
}

fn type_kind_from_request(
    request: &serde_json::Value,
) -> Result<pkm_objects::ObjectType, CommandError> {
    let text = |key: &str| {
        request
            .get(key)
            .and_then(|value| value.as_str())
            .map(str::to_owned)
    };
    let properties = request
        .get("properties")
        .and_then(|value| value.as_array())
        .map(|items| {
            items
                .iter()
                .map(|item| {
                    let key = item
                        .get("key")
                        .and_then(|value| value.as_str())
                        .unwrap_or("")
                        .to_owned();
                    let kind = match item.get("kind").and_then(|value| value.as_str()) {
                        Some("number") => pkm_objects::PropertyKind::Number,
                        Some("date") => pkm_objects::PropertyKind::Date,
                        Some("checkbox") => pkm_objects::PropertyKind::Checkbox,
                        Some("list") => pkm_objects::PropertyKind::List,
                        Some("link") => pkm_objects::PropertyKind::Link,
                        _ => pkm_objects::PropertyKind::Text,
                    };
                    pkm_objects::Property {
                        key,
                        kind,
                        target: item
                            .get("target")
                            .and_then(|value| value.as_str())
                            .map(str::to_owned),
                        default: item
                            .get("preset")
                            .cloned()
                            .or_else(|| item.get("default").cloned()),
                        choices: item
                            .get("choices")
                            .and_then(|value| serde_json::from_value(value.clone()).ok()),
                        stars: item
                            .get("stars")
                            .and_then(|value| serde_json::from_value(value.clone()).ok()),
                        own: false,
                        auto: item.get("auto").and_then(|value| value.as_bool()) == Some(true),
                        many: item.get("many").and_then(|value| value.as_bool()) == Some(true),
                    }
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    Ok(pkm_objects::ObjectType {
        name: text("name").unwrap_or_default(),
        icon: text("icon").unwrap_or_else(|| "file".into()),
        color: text("color"),
        plural: text("plural").unwrap_or_default(),
        folder: text("folder").unwrap_or_default(),
        file_name: text("file_name").unwrap_or_else(|| "{{title}}".into()),
        template: text("template").unwrap_or_default(),
        base: text("base").unwrap_or_default(),
        properties,
        view: serde_json::from_value(
            request
                .get("view")
                .cloned()
                .unwrap_or(serde_json::json!({})),
        )
        .unwrap_or_default(),
        template_body: text("body"),
        ..Default::default()
    })
}

fn type_receipt_value(receipt: &pkm_vault_fs::TypeReceipt) -> serde_json::Value {
    serde_json::json!({
        "name": receipt.name,
        "template_path": receipt.template_path,
        "template": receipt.template,
        "base": receipt.base,
        "notes_updated": receipt.notes_updated,
        "notes_skipped": receipt.notes_skipped,
        "warnings": receipt.warnings,
    })
}

/// Creates an object type through the shared core (generated template +
/// base beside the plural folder) and reports the receipt.
#[tauri::command]
async fn create_object_type(
    session: tauri::State<'_, Session>,
    request: serde_json::Value,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let dry_run = request
        .get("dry_run")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    let mut kind = type_kind_from_request(&request)?;
    match request.get("dates").and_then(|value| value.as_array()) {
        Some(keys) => {
            let keys: Vec<&str> = keys.iter().filter_map(|key| key.as_str()).collect();
            pkm_objects::dates::add_dates(&mut kind, &keys);
        }
        None => pkm_objects::dates::add_dates(&mut kind, &pkm_objects::dates::DATES),
    }
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        vault
            .create_type(kind, dry_run)
            .map(|receipt| type_receipt_value(&receipt))
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// Updates an object type's definition in step through the shared core.
#[tauri::command]
async fn update_object_type(
    session: tauri::State<'_, Session>,
    request: serde_json::Value,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let dry_run = request
        .get("dry_run")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    let original = request
        .get("type")
        .and_then(|value| value.as_str())
        .map(str::to_owned)
        .unwrap_or_default();
    let expected = request
        .get("expected_revision")
        .and_then(|value| value.as_str())
        .map(str::to_owned)
        .unwrap_or_default();
    let mut next = type_kind_from_request(&request)?;
    if next.name.is_empty() {
        next.name = original.clone();
    }
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        vault
            .update_type(&original, next, &expected, dry_run)
            .map(|receipt| type_receipt_value(&receipt))
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// Renames an object type through the shared core (batch note updates,
/// folder move, new template, base filter).
#[tauri::command]
async fn rename_object_type(
    session: tauri::State<'_, Session>,
    request: serde_json::Value,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let dry_run = request
        .get("dry_run")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    let from = request
        .get("type")
        .and_then(|value| value.as_str())
        .map(str::to_owned)
        .unwrap_or_default();
    let to = request
        .get("new_name")
        .and_then(|value| value.as_str())
        .map(str::to_owned)
        .unwrap_or_default();
    let expected = request
        .get("expected_revision")
        .and_then(|value| value.as_str())
        .map(str::to_owned)
        .unwrap_or_default();
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|time| time.as_nanos())
        .unwrap_or(0);
    let batch_id = request
        .get("batch_id")
        .and_then(|value| value.as_str())
        .map(str::to_owned)
        .unwrap_or_else(|| format!("rename-{stamp}"));
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        if dry_run {
            vault
                .preview_rename_type(&from, &to)
                .map(|preview| serde_json::to_value(preview).unwrap_or_default())
        } else {
            vault
                .rename_type(&from, &to, &expected, &batch_id, false)
                .map(|receipt| type_receipt_value(&receipt))
        }
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// Removes an object type through the shared core.
#[tauri::command]
async fn remove_object_type(
    session: tauri::State<'_, Session>,
    request: serde_json::Value,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let dry_run = request
        .get("dry_run")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    let name = request
        .get("type")
        .and_then(|value| value.as_str())
        .map(str::to_owned)
        .unwrap_or_default();
    let expected = request
        .get("expected_revision")
        .and_then(|value| value.as_str())
        .map(str::to_owned)
        .unwrap_or_default();
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        vault
            .remove_type(&name, &expected, dry_run)
            .map(|receipt| type_receipt_value(&receipt))
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// Turns a detected candidate into a type through the shared core.
#[tauri::command]
async fn adopt_object_candidate(
    session: tauri::State<'_, Session>,
    request: serde_json::Value,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let dry_run = request
        .get("dry_run")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    let name = request
        .get("name")
        .and_then(|value| value.as_str())
        .map(str::to_owned)
        .unwrap_or_default();
    let folder = request
        .get("folder")
        .and_then(|value| value.as_str())
        .map(str::to_owned)
        .unwrap_or_default();
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        vault
            .adopt_candidate(&name, &folder, dry_run)
            .map(|receipt| type_receipt_value(&receipt))
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// The vault-wide property types from `.obsidian/types.json`, with revision.
#[tauri::command]
async fn list_property_types(
    session: tauri::State<'_, Session>,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || {
        let types = vault.property_types()?;
        let revision = vault.property_types_revision()?;
        Ok(serde_json::json!({"types": types, "revision": revision}))
    })
    .await
}

/// Sets or clears one vault-wide property type through the shared core.
#[tauri::command]
async fn set_property_type(
    session: tauri::State<'_, Session>,
    request: serde_json::Value,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let property = request
        .get("property")
        .and_then(|value| value.as_str())
        .map(str::to_owned)
        .unwrap_or_default();
    let kind = request
        .get("kind")
        .and_then(|value| value.as_str())
        .map(str::to_owned);
    let expected = request
        .get("expected_revision")
        .and_then(|value| value.as_str())
        .map(str::to_owned);
    let dry_run = request
        .get("dry_run")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        let mismatches = kind
            .as_deref()
            .map(|value| vault.property_type_mismatches(&property, value))
            .unwrap_or_default();
        if dry_run {
            return Ok(serde_json::json!({
                "property": property, "kind": kind, "mismatches": mismatches, "dry_run": true,
            }));
        }
        let revision = vault.set_property_type(&property, kind.as_deref(), expected.as_deref())?;
        Ok(serde_json::json!({
            "property": property, "kind": kind, "revision": revision, "mismatches": mismatches,
        }))
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// The pinned notes from `.frostflake/pinned.json`, in order, each marked
/// missing when its note is gone. A missing file lists none.
#[tauri::command]
async fn list_pinned(
    session: tauri::State<'_, Session>,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || {
        vault.list_pinned().map(
            |receipt| serde_json::json!({"pinned": receipt.pinned, "revision": receipt.revision}),
        )
    })
    .await
}

/// Pins `path` (at `position`, appended by default), requiring the note to
/// exist. Refused read-only; a changed pin file is a conflict.
#[tauri::command]
async fn pin_note(
    session: tauri::State<'_, Session>,
    path: String,
    position: Option<usize>,
    revision: Option<String>,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        vault
            .pin_note(&path, position, revision.as_deref(), None)
            .map(|receipt| serde_json::json!({"pinned": receipt.pinned, "revision": receipt.revision}))
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// Unpins `path`; a path that is not pinned is refused.
#[tauri::command]
async fn unpin_note(
    session: tauri::State<'_, Session>,
    path: String,
    revision: Option<String>,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        vault.unpin_note(&path, revision.as_deref(), None).map(
            |receipt| serde_json::json!({"pinned": receipt.pinned, "revision": receipt.revision}),
        )
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// Moves `path` to `to_index` in the pin list.
#[tauri::command]
async fn move_pinned(
    session: tauri::State<'_, Session>,
    path: String,
    to_index: usize,
    revision: Option<String>,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        vault
            .move_pinned(&path, to_index, revision.as_deref(), None)
            .map(|receipt| serde_json::json!({"pinned": receipt.pinned, "revision": receipt.revision}))
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// What `create_object` takes: the type's name, the title, and values for
/// the type's declared properties as text.
#[derive(serde::Deserialize)]
struct CreateObjectRequest {
    #[serde(rename = "type")]
    type_name: String,
    title: String,
    #[serde(default)]
    properties: std::collections::BTreeMap<String, String>,
    /// One of the type's further templates; the type's own one when absent.
    #[serde(default)]
    template: Option<String>,
}

/// Creates one object through the shared core and reports its path, revision,
/// and base status.
#[tauri::command]
async fn create_object(
    session: tauri::State<'_, Session>,
    request: CreateObjectRequest,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let now = pkm_vault_fs::resolve_now(None, None)?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|time| time.as_nanos())
        .unwrap_or(0);
    let batch_id = format!("object-{stamp}");
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        vault
            .create_object_from(
                &batch_id,
                &request.type_name,
                &request.title,
                &now,
                &request.properties,
                request.template.as_deref(),
            )
            .map(object_receipt)
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// Adds a further template to a type and reports its path.
#[tauri::command]
async fn create_type_template(
    session: tauri::State<'_, Session>,
    type_name: String,
    name: String,
) -> Result<String, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    let vault = Arc::clone(&open.vault);
    let path = vault_task(move || vault.create_type_template(&type_name, &name)).await?;
    open.wrote();
    Ok(path)
}

/// Writes the named type's base when it is missing (the Objects list's
/// "create the list" action), reporting the same outcomes as creation.
/// The base is hand-edited user data: a differing file is never replaced.
#[tauri::command]
async fn ensure_object_base(
    session: tauri::State<'_, Session>,
    type_name: String,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let result =
        vault_task(move || vault.ensure_object_base(&type_name).map(object_base_value)).await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// What `create_note` takes (T5): the title, an optional vault folder, an
/// optional body, and an optional template note path.
#[derive(serde::Deserialize)]
struct CreateNoteRequest {
    title: String,
    #[serde(default)]
    folder: Option<String>,
    #[serde(default)]
    body: String,
    #[serde(default)]
    template_path: Option<String>,
}

/// Creates one plain note through the shared core (the same planner and
/// bytes as MCP `create_note`), and reports its path. A second create of
/// the same note is `exists`.
/// Writes the first properties of a canvas, drawing or table into the hidden
/// note beside it, which is then an ordinary note to read and edit.
#[tauri::command]
async fn create_companion(
    session: tauri::State<'_, Session>,
    path: String,
    source: String,
) -> Result<Snapshot, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        let receipt = vault.create_companion(&path, &source)?;
        let note = vault.read_note(&receipt.path)?;
        Ok(Snapshot::new(receipt.path, note))
    })
    .await;
    session.wrote();
    result
}

#[tauri::command]
async fn create_note(
    session: tauri::State<'_, Session>,
    request: CreateNoteRequest,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let now = pkm_vault_fs::resolve_now(None, None)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        if let Some(template_path) = request.template_path.as_deref() {
            vault
                .create_from_template(
                    &request.title,
                    request.folder.as_deref(),
                    &request.body,
                    template_path,
                    &now,
                )
                .map(|receipt| {
                    let mut value = serde_json::json!({
                        "path": receipt.path,
                        "revision": receipt.revision,
                    });
                    if let Some(byte) = receipt.cursor_byte {
                        value["cursor_byte"] = serde_json::json!(byte);
                    }
                    value
                })
        } else {
            vault
                .create_note(
                    &request.title,
                    request.folder.as_deref(),
                    &request.body,
                    None,
                    &now,
                )
                .map(|receipt| serde_json::json!({"path": receipt.path, "revision": receipt.revision}))
        }
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// What `insert_template` takes: the target note, its revision, the byte
/// range to replace, and the template note path.
#[derive(serde::Deserialize)]
struct InsertTemplateRequest {
    path: String,
    revision: String,
    at_byte: usize,
    #[serde(default, rename = "replaceLen")]
    replace_len: usize,
    template_path: String,
}

/// Lists the vault's templates (the detected folder and its notes), for
/// the shared pickers. Read-only like `detect_conventions`.
#[tauri::command]
async fn list_templates(
    session: tauri::State<'_, Session>,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || {
        vault
            .list_templates()
            .map(|list| serde_json::to_value(list).expect("a template list serializes"))
    })
    .await
}

/// Inserts one template into a note as one revision-checked write through
/// the shared core (existing frontmatter keys win; nothing is duplicated).
#[tauri::command]
async fn insert_template(
    session: tauri::State<'_, Session>,
    request: InsertTemplateRequest,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let revision = request
        .revision
        .parse::<Revision>()
        .map_err(|error| CommandError::Failed {
            code: "invalid_revision",
            message: error.to_string(),
        })?;
    let now = pkm_vault_fs::resolve_now(None, None)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        vault
            .insert_template(pkm_vault_fs::TemplateInsert {
                path: &request.path,
                template_path: &request.template_path,
                expected_revision: revision,
                at_byte: request.at_byte,
                replace_len: request.replace_len,
                now: &now,
                reason: None,
            })
            .map(|receipt| {
                serde_json::json!({
                    "path": receipt.path,
                    "revision": receipt.revision,
                    "cursor_byte": receipt.cursor_byte,
                })
            })
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// What `import_attachment` takes (T5b): the file's exact bytes as base64
/// (raw IPC is unavailable on Android), its plain name, an optional
/// explicit vault folder, and the note the file goes into when imported
/// inside one.
#[derive(serde::Deserialize)]
struct ImportAttachmentRequest {
    name: String,
    #[serde(default)]
    folder: Option<String>,
    #[serde(default)]
    note_path: Option<String>,
    #[serde(rename = "bytesBase64")]
    bytes_base64: String,
}

fn decode_base64(text: &str) -> Result<Vec<u8>, CommandError> {
    fn value(byte: u8) -> Option<u8> {
        match byte {
            b'A'..=b'Z' => Some(byte - b'A'),
            b'a'..=b'z' => Some(byte - b'a' + 26),
            b'0'..=b'9' => Some(byte - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let invalid = || CommandError::Failed {
        code: "invalid_attachment_name",
        message: "The file bytes could not be read.".into(),
    };
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() * 3 / 4);
    let mut acc: u32 = 0;
    let mut nbits = 0u32;
    for &byte in bytes {
        if byte == b'=' {
            break;
        }
        let v = value(byte).ok_or_else(invalid)? as u32;
        acc = (acc << 6) | v;
        nbits += 6;
        if nbits >= 8 {
            nbits -= 8;
            out.push((acc >> nbits) as u8);
        }
    }
    Ok(out)
}

#[tauri::command]
async fn import_attachment(
    session: tauri::State<'_, Session>,
    request: ImportAttachmentRequest,
    device_setting: Option<String>,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let data = decode_base64(&request.bytes_base64)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        vault
            .import_attachment_with_setting(
                &data,
                &request.name,
                request.folder.as_deref(),
                request.note_path.as_deref(),
                64 * 1024 * 1024,
                device_setting.as_deref(),
            )
            .map(|receipt| serde_json::json!({"path": receipt.path, "embed": receipt.embed}))
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// What `upload_start` takes: [`ImportAttachmentRequest`] with the length of
/// the file in place of its bytes.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct UploadRequest {
    name: String,
    folder: Option<String>,
    note_path: Option<String>,
    size: u64,
}

/// Starts the import of a file too long for one message; its bytes follow
/// with `upload_piece`. Nothing is in the vault before `upload_finish`.
#[tauri::command]
fn upload_start(
    session: tauri::State<'_, Session>,
    uploads: tauri::State<'_, uploads::Uploads>,
    request: UploadRequest,
    device_setting: Option<String>,
) -> Result<u64, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    uploads
        .start(move |file| {
            let receipt = session.vault.import_attachment_from(
                file,
                request.size,
                &request.name,
                request.folder.as_deref(),
                request.note_path.as_deref(),
                device_setting.as_deref(),
            );
            if receipt.is_ok() {
                session.wrote();
            }
            receipt
        })
        .map_err(|error| CommandError::from(VaultError::from(error)))
}

/// The next bytes of the file; false when its copy has stopped already.
#[tauri::command]
async fn upload_piece(
    app: tauri::AppHandle,
    id: u64,
    bytes_base64: String,
) -> Result<bool, CommandError> {
    command_task(move || {
        let bytes = decode_base64(&bytes_base64)?;
        Ok(app.state::<uploads::Uploads>().piece(id, bytes))
    })
    .await
}

/// The file is whole, or the page could not read on: where it went, or why
/// it is not in the vault.
#[tauri::command]
async fn upload_finish(
    app: tauri::AppHandle,
    id: u64,
) -> Result<pkm_vault_fs::AttachmentReceipt, CommandError> {
    command_task(move || {
        app.state::<uploads::Uploads>()
            .finish(id)
            .unwrap_or_else(|| Err(std::io::Error::other("the copy stopped").into()))
            .map_err(CommandError::from)
    })
    .await
}

/// What `replace_attachment` takes: a picture's or PDF's new bytes as base64
/// and the revision of the file they were made from.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReplaceAttachmentRequest {
    path: String,
    expected_revision: String,
    bytes_base64: String,
    /// A marked copy, whose original is another file.
    #[serde(default)]
    own_copy: bool,
}

/// Replaces a picture or PDF still at `expected_revision`; a file changed
/// meanwhile answers `conflict`, and one whose bytes cannot be stored first
/// `original_not_kept`; both keep their bytes. Returns the new revision.
#[tauri::command]
async fn replace_attachment(
    session: tauri::State<'_, Session>,
    request: ReplaceAttachmentRequest,
) -> Result<String, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let expected = parse_revision(&request.expected_revision)?;
    let data = decode_base64(&request.bytes_base64)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        vault
            .replace_attachment(
                &request.path,
                &data,
                expected,
                64 * 1024 * 1024,
                request.own_copy,
            )
            .map(|revision| revision.to_string())
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// What `import_folder` takes: one folder's files as `[path, bytes]`
/// (source-relative paths, base64 bytes), the "bring my notes over" flow.
#[derive(serde::Deserialize)]
struct ImportFolderFile {
    path: String,
    #[serde(rename = "bytesBase64")]
    bytes_base64: String,
}

/// Imports a whole folder's files into the vault, keeping the shape: the
/// shared core plans every final path (never overwriting, hidden entries
/// skipped), and each file is written through the attachment write path.
/// Returns `{copied, skipped}` with every source path accounted for.
#[tauri::command]
async fn import_folder(
    session: tauri::State<'_, Session>,
    files: Vec<ImportFolderFile>,
) -> Result<pkm_vault_fs::FolderImportReport, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let mut decoded: Vec<(String, Vec<u8>)> = Vec::with_capacity(files.len());
    for file in files {
        let bytes = decode_base64(&file.bytes_base64)?;
        decoded.push((file.path, bytes));
    }
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || vault.import_folder(&decoded, 64 * 1024 * 1024)).await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// What `import_paths` takes: absolute system paths from a Tauri drag and
/// drop, an optional explicit vault folder, and the note the drop lands in.
#[derive(serde::Deserialize)]
struct ImportPathsRequest {
    paths: Vec<String>,
    #[serde(default)]
    folder: Option<String>,
    #[serde(default)]
    note_path: Option<String>,
}

/// Imports files given by absolute system path (desktop drag and drop): each
/// file's bytes are read natively without following a symbolic link, its
/// base name must be a plain attachment name, and the core picks the folder
/// and unique name. Refused while read-only. A file of any length is copied
/// piece by piece.
#[tauri::command]
async fn import_paths(
    session: tauri::State<'_, Session>,
    request: ImportPathsRequest,
) -> Result<Vec<pkm_vault_fs::AttachmentReceipt>, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        let mut receipts = Vec::with_capacity(request.paths.len());
        for path in &request.paths {
            let absolute = std::path::PathBuf::from(path);
            let name = absolute
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(|| VaultError::Attachment {
                    code: "invalid_attachment_name",
                    message: "The dropped file has no usable name.".into(),
                })?
                .to_owned();
            // Never follow a symlink out of the drop: metadata must say a
            // regular file and be reached without links.
            let metadata =
                std::fs::symlink_metadata(&absolute).map_err(|error| VaultError::Attachment {
                    code: "invalid_attachment_name",
                    message: format!("The dropped file {name} could not be read."),
                })?;
            if !metadata.file_type().is_file() || metadata.file_type().is_symlink() {
                return Err(VaultError::Attachment {
                    code: "invalid_attachment_name",
                    message: format!("The dropped file {name} is not a regular file."),
                });
            }
            let mut file =
                std::fs::File::open(&absolute).map_err(|error| VaultError::Attachment {
                    code: "invalid_attachment_name",
                    message: format!("The dropped file {name} could not be read."),
                })?;
            let receipt = vault.import_attachment_from(
                &mut file,
                metadata.len(),
                &name,
                request.folder.as_deref(),
                request.note_path.as_deref(),
                None,
            )?;
            receipts.push(receipt);
        }
        Ok(receipts)
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// The create result, with the base status the docs name: `created`,
/// `unchanged`, `base_modified` (the core's tag for a hand-edited base is
/// `modified`), or `failed` with the message.
fn object_base_value(base: pkm_vault_fs::BaseOutcome) -> serde_json::Value {
    use pkm_vault_fs::BaseOutcome;
    match &base {
        BaseOutcome::Created { path, revision } => {
            serde_json::json!({"status": "created", "path": path, "revision": revision})
        }
        BaseOutcome::Unchanged { path } => serde_json::json!({"status": "unchanged", "path": path}),
        BaseOutcome::Modified { path } => {
            serde_json::json!({"status": "base_modified", "path": path})
        }
        BaseOutcome::Failed { path, message } => {
            serde_json::json!({"status": "failed", "path": path, "message": message})
        }
    }
}

fn object_receipt(created: pkm_vault_fs::ObjectCreate) -> serde_json::Value {
    use pkm_vault_fs::BaseOutcome;
    let base = match &created.base {
        BaseOutcome::Created { path, revision } => {
            serde_json::json!({"status": "created", "path": path, "revision": revision})
        }
        BaseOutcome::Unchanged { path } => serde_json::json!({"status": "unchanged", "path": path}),
        BaseOutcome::Modified { path } => {
            serde_json::json!({"status": "base_modified", "path": path})
        }
        BaseOutcome::Failed { path, message } => {
            serde_json::json!({"status": "failed", "path": path, "message": message})
        }
    };
    serde_json::json!({
        "path": created.path,
        "revision": created.revision,
        "base": base,
        "cursor_byte": created.cursor_byte,
    })
}

#[tauri::command]
async fn apply_batch(
    session: tauri::State<'_, Session>,
    request: BatchRequest,
) -> Result<BatchResult, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || vault.apply_batch(request)).await;
    session.wrote();
    result
}

/// Every file waiting in the vault trash, newest first.
#[tauri::command]
async fn list_trash(session: tauri::State<'_, Session>) -> Result<Vec<TrashRow>, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    let entries = vault_task(move || {
        let listed = vault.list_trash()?;
        let mut out = Vec::with_capacity(listed.len());
        for entry in listed {
            let revision = vault.trash_revision(&entry.trash_path)?.to_string();
            out.push(TrashRow {
                title: vault.trash_title(&entry.trash_path),
                trash_path: entry.trash_path,
                original_path: entry.original_path,
                original_folder: entry.original_folder,
                name: entry.name,
                deleted_at_ms: entry.deleted_at_ms,
                revision,
            });
        }
        Ok(out)
    })
    .await?;
    Ok(entries)
}

#[derive(serde::Serialize)]
struct TrashRow {
    trash_path: String,
    original_path: String,
    original_folder: String,
    name: String,
    deleted_at_ms: i64,
    revision: String,
    title: Option<String>,
}

/// Moves a trashed file back to its original path (numbered when taken).
#[tauri::command]
async fn restore_from_trash(
    session: tauri::State<'_, Session>,
    trash_path: String,
) -> Result<pkm_vault_fs::RestoreReceipt, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || vault.restore_from_trash(&trash_path)).await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// Deletes a trashed file forever (the UI confirms first).
#[tauri::command]
async fn delete_forever(
    session: tauri::State<'_, Session>,
    trash_path: String,
) -> Result<(), CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || vault.delete_forever(&trash_path)).await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// What sync is doing, or `None` without `--sync`.
#[tauri::command]
fn sync_status(session: tauri::State<'_, Session>) -> Option<SyncStatus> {
    session.get()?.sync().map(|sync| sync.status())
}

/// The user's explicit decision to continue after a restored sync server.
#[tauri::command]
fn sync_confirm_restore(
    session: tauri::State<'_, Session>,
    notice: pkm_sync::engine::RestoreNotice,
) -> Result<(), String> {
    let sync = session
        .get()
        .and_then(|open| open.sync())
        .ok_or_else(|| "Sync is not running".to_owned())?;
    sync.confirm_restore(&notice)
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// The open vault, or `None` while the welcome screen shows.
#[tauri::command]
fn current_vault(session: tauri::State<'_, Session>) -> Option<VaultInfo> {
    session.get().map(|open| open.info())
}

/// Read-only answer about OS encryption under the open vault. Detection
/// touches no disk, mount or system setting; unknown platforms say unknown.
#[tauri::command]
fn vault_at_rest(session: tauri::State<'_, Session>) -> pkm_core::at_rest::AtRestStatus {
    let Some(open) = session.get() else {
        return pkm_core::at_rest::unknown_platform("this device");
    };
    #[cfg(target_os = "android")]
    {
        let _ = open;
        pkm_core::at_rest::android()
    }
    #[cfg(all(not(target_os = "android"), target_os = "linux"))]
    {
        pkm_core::at_rest::read_linux(&open.path)
    }
    #[cfg(all(not(target_os = "android"), not(target_os = "linux")))]
    {
        let _ = open;
        pkm_core::at_rest::unknown_platform(std::env::consts::OS)
    }
}

/// What this build can do: mobile hides the folder picker until Android's
/// storage access framework is wired up.
#[tauri::command]
fn platform_info() -> PlatformInfo {
    PlatformInfo {
        mobile: cfg!(mobile),
        folder_picker: cfg!(not(mobile)),
        native_window_chrome: NATIVE_WINDOW_CHROME.load(std::sync::atomic::Ordering::SeqCst),
        date_locale: date_locale(|name| std::env::var(name).ok()),
        reminders: cfg!(any(target_os = "linux", target_os = "android", windows)),
    }
}

/// Whether the notes of a folder opened before may be changed; `None` for a
/// folder that is new here, so the person is asked once.
#[tauri::command]
fn folder_answer(config: tauri::State<'_, AppConfig>, folder: String) -> Option<bool> {
    config.registry.writable(Path::new(&folder))
}

/// The canvas colour of the last start, kept for the window of the next one.
const CANVAS_FILE: &str = "canvas";

fn canvas_color(text: &str) -> Option<tauri::webview::Color> {
    let hex = text.trim().strip_prefix('#')?;
    if hex.len() != 6 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let value = u32::from_str_radix(hex, 16).ok()?;
    let [_, red, green, blue] = value.to_be_bytes();
    Some(tauri::webview::Color(red, green, blue, 255))
}

/// Keeps the colour of the theme's canvas, so the next window has it before
/// its page is there.
#[tauri::command]
fn remember_canvas(
    webview: tauri::Webview,
    config: tauri::State<'_, AppConfig>,
    color: String,
) -> Result<(), CommandError> {
    let shown =
        canvas_color(&color).ok_or_else(|| failed("invalid_color", "That is no colour."))?;
    let _ = webview.set_background_color(Some(shown));
    let file = config.dir.join(CANVAS_FILE);
    if fs::read_to_string(&file).is_ok_and(|kept| kept == color) {
        return Ok(());
    }
    fs::create_dir_all(&config.dir)
        .and_then(|()| fs::write(&file, &color))
        .map_err(|error| failed("config_failed", error.to_string()))
}

/// The vaults this app knows, the most recently opened first.
#[tauri::command]
fn known_vaults(config: tauri::State<'_, AppConfig>) -> Vec<KnownVault> {
    config.registry.list()
}

/// The folder where new vaults go: the user's choice, or a Frostflake
/// folder in Documents. Nothing is created here and no vault is touched.
#[tauri::command]
fn default_vault_folder(app: tauri::AppHandle) -> Option<String> {
    new_vaults_folder(&app).map(|folder| folder.display().to_string())
}

#[cfg(not(mobile))]
fn default_folder(app: &tauri::AppHandle, config: &AppConfig) -> Option<String> {
    pkm_vault_fs::load_vault_location(&config.dir)
        .default_folder
        .or_else(|| {
            let documents = sandbox::documents(app)
                .or_else(|| Some(app.path().home_dir().ok()?.join("Documents")))?;
            Some(
                pkm_vault_fs::default_folder(&documents)
                    .display()
                    .to_string(),
            )
        })
}

/// The folder that gets a new notebook: on a phone always the app's own.
fn new_vaults_folder(app: &tauri::AppHandle) -> Option<PathBuf> {
    let config = app.state::<AppConfig>();
    #[cfg(mobile)]
    {
        Some(pkm_vault_fs::vaults_root(&config.data))
    }
    #[cfg(not(mobile))]
    {
        default_folder(app, &config).map(PathBuf::from)
    }
}

/// Saves the chosen folder in app config (outside every vault).
#[tauri::command]
fn set_default_vault_folder(
    config: tauri::State<'_, AppConfig>,
    folder: String,
) -> Result<(), CommandError> {
    pkm_vault_fs::save_vault_location(&config.dir, &folder)
        .map_err(|error| failed("invalid_folder", error.to_string()))
}

/// Asks for a folder with the system's picker; `None` when cancelled.
/// Tests answer through `PKM_TEST_PICK_FOLDER`, since WebDriver cannot
/// reach a native dialog. Android has no picker here yet (the storage
/// access framework is a separate task), so it always answers `None` and
/// the welcome screen hides the button.
#[tauri::command]
async fn pick_folder(app: tauri::AppHandle, title: String) -> Option<String> {
    #[cfg(mobile)]
    {
        let _ = (app, title);
        None
    }
    #[cfg(not(mobile))]
    {
        if let Some(folder) = env::var_os("PKM_TEST_PICK_FOLDER") {
            return Some(PathBuf::from(folder).display().to_string());
        }
        use tauri_plugin_dialog::DialogExt;
        let (sender, receiver) = std::sync::mpsc::channel();
        app.dialog()
            .file()
            .set_title(title)
            .pick_folder(move |folder| {
                let _ = sender.send(folder.and_then(|folder| folder.into_path().ok()));
            });
        tauri::async_runtime::spawn_blocking(move || receiver.recv().ok().flatten())
            .await
            .ok()
            .flatten()
            .map(|path| path.display().to_string())
    }
}

fn failed(code: &'static str, message: impl Into<String>) -> CommandError {
    CommandError::Failed {
        code,
        message: message.into(),
    }
}

/// The worker thread itself failed to run. The JoinError is a runtime
/// detail: it goes to stderr and the private panic log with the step that
/// failed; the user gets one generic, step-aware sentence.
fn worker_failed(step: &str, error: &impl std::fmt::Display) -> CommandError {
    panic_log::record_worker_failure(step, error);
    CommandError::WorkerFailed {
        code: "worker_failed",
        step: step.to_string(),
        message: format!("The app could not finish that step ({step}). A log was written."),
    }
}

/// Debug-only probe: panics inside a blocking worker so a harness can verify
/// that the panic log and the step-aware error survive a lost stderr.
#[tauri::command]
async fn panic_worker(step: String) -> Result<(), CommandError> {
    if !cfg!(debug_assertions) {
        return Err(failed(
            "worker_failed",
            "The app could not finish that step. Try again.",
        ));
    }
    let worker_step = step.clone();
    let joined = busy::spawn_blocking(move || {
        panic!("synthetic worker panic for {worker_step}");
    });
    joined.await.map_err(|error| worker_failed(&step, &error))?;
    Ok(())
}

/// The read-only refusal every write command answers with while the user
/// has not confirmed editing the open vault.
fn read_only() -> CommandError {
    CommandError::Failed {
        code: "read_only",
        message: "The vault is open in read-only mode.".into(),
    }
}

/// Refuses with `read_only` while the user has not confirmed editing.
fn require_writable(open: &Open) -> Result<(), CommandError> {
    if open.allow_write() {
        Ok(())
    } else {
        Err(read_only())
    }
}

/// Where a new vault goes: the picked absolute folder on desktop, or a bare
/// name under the app's own storage on mobile.
fn new_vault_path(config: &AppConfig, folder: &str) -> Result<PathBuf, CommandError> {
    #[cfg(mobile)]
    {
        pkm_vault_fs::vault_path(&config.data, folder)
            .map_err(|error| failed("invalid_name", error.to_string()))
    }
    #[cfg(not(mobile))]
    {
        let _ = config;
        let path = PathBuf::from(folder);
        if !path.is_absolute() {
            return Err(failed(
                "invalid_folder",
                "Choose a folder for the new vault.",
            ));
        }
        if sandbox::forgets(&path) {
            return Err(failed("invalid_folder", sandbox::REFUSED));
        }
        Ok(path)
    }
}

/// The folder an open request names: absolute on desktop, under the app's
/// own storage on mobile.
fn opened_vault_path(config: &AppConfig, folder: &str) -> Result<PathBuf, CommandError> {
    #[cfg(mobile)]
    {
        if pkm_vault_fs::is_shared_storage(Path::new(folder)) {
            shared_files::check(Path::new(folder))
                .map_err(|words| failed("files_not_allowed", words))?;
            return pkm_vault_fs::shared_vault_location(folder)
                .map_err(|error| failed("invalid_folder", error.to_string()));
        }
        pkm_vault_fs::vault_location(&config.data, folder)
            .map_err(|error| failed("invalid_folder", error.to_string()))
    }
    #[cfg(not(mobile))]
    {
        let _ = config;
        let path = PathBuf::from(folder);
        if !path.is_absolute() {
            return Err(failed("invalid_folder", "That folder does not exist."));
        }
        Ok(path)
    }
}

/// Opens `path` as the session's vault, replacing the open one; sync for
/// the open vault stops first, and the new vault's own sync starts.
async fn switch_to(
    session: &Session,
    config: &AppConfig,
    path: PathBuf,
    name: &str,
    kind: VaultKind,
) -> Result<VaultInfo, CommandError> {
    // Sync belongs to the open vault: it stops (after a round in progress)
    // and releases that vault's sync state before another vault opens.
    if let Some(previous) = session.get() {
        busy::spawn_blocking(move || previous.stop_sync())
            .await
            .map_err(|error| worker_failed("switch_stop_sync", &error))?;
    }
    let known = config
        .registry
        .remember(&path, name, kind)
        .map_err(|error| {
            failed(
                "config_failed",
                "The vault list could not be saved. Check that the app's storage is writable, then try again.".to_string(),
            )
        })?;
    let writable = known.writable;
    let opened = path.clone();
    let data = config.data.clone();
    let vault_id = known.id.clone();
    let (vault, audit) = busy::spawn_blocking(move || {
        let (vault, audit) = open_vault_at(&opened, writable, None, Some(&data), &vault_id)?;
        let index = pkm_vault_fs::index_root(&data, &vault_id);
        Ok::<_, AnyError>((finish_vault(vault, &opened, Some(&index)), audit))
    })
    .await
    .map_err(|error| worker_failed("switch_open", &error))?
    .map_err(|error| {
        failed(
            "open_failed",
            "The vault could not be opened. Check that the folder exists and is readable, then try again.".to_string(),
        )
    })?;
    let info = VaultInfo {
        id: Some(known.id.clone()),
        name: known.name,
        path: path.display().to_string(),
        kind: known.kind,
        writable,
    };
    let mut open = Open::new(info.clone(), vault, path, writable);
    open.audit = audit;
    open.sync_files = Some(sync_setup::SyncFiles::for_vault(&config.dir, &known.id));
    // The vault's own sync, when it has one, starts with it.
    let open = busy::spawn_blocking(move || {
        sync_setup::autostart(&open);
        let open = Arc::new(open);
        ai::start(&open);
        open
    })
    .await
    .map_err(|error| worker_failed("switch_autostart", &error))?;
    *session
        .open
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(open);
    background_sync::opened();
    Ok(info)
}

/// Creates a new object notebook, or an empty one: for joining a synced
/// notebook, or (`folders`) for a person who arranges their own folders.
#[tauri::command]
async fn create_vault(
    session: tauri::State<'_, Session>,
    config: tauri::State<'_, AppConfig>,
    folder: String,
    name: String,
    guide: Option<bool>,
    folders: Option<bool>,
    joining: Option<bool>,
) -> Result<VaultInfo, CommandError> {
    let path = new_vault_path(&config, &folder)?;
    let name = name.trim();
    if name.is_empty() {
        return Err(failed("invalid_name", "Give the vault a name."));
    }
    vaults::prepare_new(&path).map_err(|error| failed("invalid_folder", error.to_string()))?;
    if !joining.unwrap_or(false) && !folders.unwrap_or(false) {
        let seeded_path = path.clone();
        busy::spawn_blocking(move || -> Result<(), CommandError> {
            let vault = Vault::open(&seeded_path)
                .map_err(|error| failed("open_failed", "The vault could not be opened. Check that the folder exists and is readable, then try again."))?;
            vault
                .seed_object_notebook(guide.unwrap_or(false))
                .map_err(|error| failed(error.code(), error.to_string()))
        })
        .await
        .map_err(|error| worker_failed("create_seed", &error))??;
    }
    switch_to(&session, &config, path, name, VaultKind::App).await
}

/// Confirms (or revokes) editing the open vault: the one switch behind
/// "Allow editing" for a folder from another app. The decision is kept
/// per vault in the registry (`vaults.json`), so it survives restarts;
/// the open vault is re-opened through the same path as any open, with
/// the new permission, so its writes go to its own folders in place.
/// A vault named on the command line is not in the list: its `--allow-write`
/// flag stays the decision, and sync is refused rather than changed.
#[tauri::command]
async fn set_vault_writable(
    session: tauri::State<'_, Session>,
    config: tauri::State<'_, AppConfig>,
    writable: bool,
) -> Result<VaultInfo, CommandError> {
    let current = session.current()?;
    let Some(id) = current.info().id else {
        return Err(failed(
            "not_in_list",
            "This vault was opened from the command line; pass --allow-write to edit it.",
        ));
    };
    let known = config
        .registry
        .set_writable(&current.path, writable)
        .map_err(|error| {
            failed(
                "config_failed",
                "The vault list could not be saved. Check that the app's storage is writable, then try again.".to_string(),
            )
        })?;
    if known.id != id {
        return Err(failed(
            "config_failed",
            "The vault list changed while it was being saved.",
        ));
    }
    // Re-open through the same path as any open, with the new permission,
    // so its batch journal and search index match the decision (a revoked
    // vault must not keep writing through a journal opened earlier).
    switch_to(
        &session,
        &config,
        current.path.clone(),
        &known.name,
        known.kind,
    )
    .await
}

/// Opens a folder: a known vault as it was, any other folder read-only
/// (it belongs to another app, such as Obsidian).
#[tauri::command]
async fn open_vault(
    session: tauri::State<'_, Session>,
    config: tauri::State<'_, AppConfig>,
    folder: String,
) -> Result<VaultInfo, CommandError> {
    let path = opened_vault_path(&config, &folder)?;
    if !path.is_dir() {
        return Err(failed("invalid_folder", "That folder does not exist."));
    }
    let name = vaults::folder_name(&path);
    // A vault in a phone's app storage is the app's to write; a folder the
    // user chose, there or on a computer, opens read-only until they say so.
    let kind = if cfg!(mobile) && !pkm_vault_fs::is_shared_storage(&path) {
        VaultKind::App
    } else {
        VaultKind::External
    };
    switch_to(&session, &config, path, &name, kind).await
}

/// Opens the notebook an import just made. It is the app's own copy, so it
/// opens for editing; any other folder goes through [`open_vault`].
#[tauri::command]
async fn open_imported(
    session: tauri::State<'_, Session>,
    config: tauri::State<'_, AppConfig>,
    imports: tauri::State<'_, imports::Imports>,
    folder: String,
) -> Result<VaultInfo, CommandError> {
    if !imports.made(Path::new(&folder)) {
        return Err(failed(
            "not_imported",
            "Open the imported notebook from the import that made it.",
        ));
    }
    let path = opened_vault_path(&config, &folder)?;
    let name = vaults::folder_name(&path);
    switch_to(&session, &config, path, &name, VaultKind::App).await
}

/// Closes the open vault for the welcome screen: sync for it stops first
/// and releases its state, so another vault (or another process) can sync.
#[tauri::command]
async fn close_vault(session: tauri::State<'_, Session>) -> Result<(), CommandError> {
    close_open(&session).await
}

async fn close_open(session: &Session) -> Result<(), CommandError> {
    let previous = session
        .open
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take();
    if let Some(previous) = previous {
        busy::spawn_blocking(move || {
            previous.stop_sync();
            previous.vault.save_index();
        })
        .await
        .map_err(|error| worker_failed("close_stop_sync", &error))?;
    }
    Ok(())
}

/// Forgets a vault in the list; its folder is not touched. A vault in a phone's
/// app storage can be reached no other way, so there it is deleted instead
/// (`vault_trash`), and this refuses.
#[tauri::command]
fn forget_vault(config: tauri::State<'_, AppConfig>, folder: String) -> Result<(), CommandError> {
    if cfg!(mobile) && !pkm_vault_fs::is_shared_storage(Path::new(&folder)) {
        return Err(failed("invalid_folder", "Delete the vault instead."));
    }
    forget(&config.registry, &config.data, &PathBuf::from(folder))
}

/// Deletes what search kept of the vault at `path`, then takes it off the
/// list: a vault whose index is still there stays listed, to try again.
fn forget(
    registry: &Registry,
    data: &std::path::Path,
    path: &std::path::Path,
) -> Result<(), CommandError> {
    if let Some(id) = registry.id_of(path) {
        pkm_vault_fs::remove_index(&pkm_vault_fs::index_root(data, &id)).map_err(|error| {
            log_line!("pkm-desktop: a search index could not be deleted: {error}");
            failed(
                "index_left",
                "The vault's search index could not be deleted, so the vault is still in the list. Close other Frostflake windows, then try again.",
            )
        })?;
    }
    registry
        .forget(path)
        .map_err(|error| failed("config_failed", error.to_string()))
}

/// The device map (Settings → Sync), or `None` without `--mesh`.
#[tauri::command]
fn mesh_devices(session: tauri::State<'_, Session>) -> Option<DeviceMap> {
    let open = session.get()?;
    match open.mesh() {
        Some(run) => Some(shown_devices(&run)),
        // Until the app has taken over from the service again.
        None => open
            .resting
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone(),
    }
}

fn shown_devices(run: &sync_setup::MeshRun) -> DeviceMap {
    device_map(
        &run.service.status(),
        pkm_mesh_native::contacts::now(),
        run.interval,
    )
}

/// The longest [`mesh_writes`] waits; the page asks again then.
const WRITES_WAIT: std::time::Duration = std::time::Duration::from_secs(20);

/// How many files the device group has written into the vault since it
/// started: answers as soon as that differs from `seen`, so an open note
/// shows what another device wrote at once. `None` without a device group.
#[tauri::command]
async fn mesh_writes(
    session: tauri::State<'_, Session>,
    seen: Option<u64>,
) -> Result<Option<u64>, CommandError> {
    let Some(run) = session.get().and_then(|open| open.mesh()) else {
        return Ok(None);
    };
    let Some(seen) = seen else {
        return Ok(Some(run.service.status().writes));
    };
    Ok(
        tauri::async_runtime::spawn_blocking(move || {
            run.service.wait_for_writes(seen, WRITES_WAIT)
        })
        .await
        .ok(),
    )
}

/// Conflict copies in the vault, found by name.
#[tauri::command]
async fn sync_conflicts(
    session: tauri::State<'_, Session>,
) -> Result<Vec<ConflictCopy>, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.conflict_copies()).await
}

/// A conflict copy beside its note, for review.
#[derive(Serialize)]
struct ConflictComparison {
    copy_revision: String,
    /// `None` when the note no longer exists.
    note_revision: Option<String>,
    /// `compare_json` of the note and the copy, or `None` when either is
    /// not UTF-8 text (an image, a PDF).
    comparison: Option<String>,
}

fn parse_revision(revision: &str) -> Result<Revision, CommandError> {
    revision
        .parse::<Revision>()
        .map_err(|error| CommandError::Failed {
            code: "invalid_revision",
            message: error.to_string(),
        })
}

/// Reads a conflict copy and its note and compares them line by line when
/// both are text.
#[tauri::command]
async fn compare_conflict(
    session: tauri::State<'_, Session>,
    copy: String,
) -> Result<ConflictComparison, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || {
        let note_path =
            pkm_core::paths::conflict_note(&copy).ok_or(VaultError::NotAConflictCopy)?;
        let copy = vault.sync_read(&copy)?;
        let note = match vault.sync_read(&note_path) {
            Ok(note) => Some(note),
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error),
        };
        let text = |bytes: &[u8]| std::str::from_utf8(bytes).ok().map(str::to_owned);
        let comparison = match (note.as_deref().map(text), text(&copy)) {
            (None, Some(copy)) => Some(pkm_core::compare::compare_json("", &copy)),
            (Some(Some(note)), Some(copy)) => Some(pkm_core::compare::compare_json(&note, &copy)),
            _ => None,
        };
        Ok(ConflictComparison {
            copy_revision: Revision::of(&copy).to_string(),
            note_revision: note.map(|note| Revision::of(&note).to_string()),
            comparison,
        })
    })
    .await
}

/// Keeps the note (`keep` = `note`), takes the copy's version into it
/// (`copy`), or restores an orphan copy as its note (`restore`). The
/// version not kept goes to `Conflicts/Resolved/`.
#[tauri::command]
async fn resolve_conflict(
    session: tauri::State<'_, Session>,
    copy: String,
    copy_revision: String,
    keep: String,
    note_revision: Option<String>,
) -> Result<ResolveReceipt, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let copy_revision = parse_revision(&copy_revision)?;
    let note_revision = note_revision.as_deref().map(parse_revision).transpose()?;
    let resolution = match (keep.as_str(), note_revision) {
        ("note", note_revision) => Resolution::KeepNote { note_revision },
        ("copy", Some(note_revision)) => Resolution::UseCopy { note_revision },
        ("restore", None) => Resolution::RestoreNote,
        _ => {
            return Err(CommandError::Failed {
                code: "invalid_request",
                message: "Keep the note, use the copy with the note's revision, or restore an orphan copy.".into(),
            });
        }
    };
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || vault.resolve_conflict(&copy, copy_revision, resolution)).await;
    session.wrote();
    result
}

/// Pending-conflict records on this device (server state or mesh replica),
/// with both sides' bytes/previews; no copy file is involved.
#[tauri::command]
async fn pending_conflicts(
    session: tauri::State<'_, Session>,
) -> Result<Vec<serde_json::Value>, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    let sync = session.sync();
    let mesh = session.mesh();
    vault_task(move || {
        let mut out: Vec<serde_json::Value> = Vec::new();
        if let Some(service) = &sync {
            for record in service.pending_conflicts() {
                if !vault.can_read_path(&record.path) {
                    continue;
                }
                out.push(serde_json::json!({
                    "path": record.path,
                    "kind": record.kind,
                    "base_revision": record.base_revision,
                    "shown_revision": record.shown_revision,
                    "other_revision": record.other_revision,
                    "ranges": record.ranges,
                    "binary": record.binary,
                }));
            }
        }
        if let Some(run) = &mesh {
            for record in run.service.pending_conflicts() {
                if !vault.can_read_path(&record.path) {
                    continue;
                }
                out.push(serde_json::json!({
                    "path": record.path,
                    "kind": serde_json::to_value(record.kind).unwrap_or(serde_json::Value::Null),
                    "base": record.base,
                    "shown": record.shown,
                    "other": record.other,
                    "ranges": record.ranges,
                    "heads": record.heads,
                    "binary": record.binary,
                }));
            }
        }
        out.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));
        Ok(out)
    })
    .await
}

/// A note's retained versions in sync history (T17), newest first.
/// An unsynced vault answers `no_history`.
#[tauri::command]
async fn note_versions(
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<Vec<pkm_core::versions::NoteVersion>, CommandError> {
    let open = session.current()?;
    let vault = Arc::clone(&open.vault);
    let sync = open.sync();
    let mesh = open.mesh();
    vault_task(move || {
        let history = DesktopHistory { sync, mesh };
        vault.note_versions(&history, &path)
    })
    .await
}

/// One retained version's bytes by its listing revision (T17), as the
/// note's source text. A deleted version reads back as empty text.
#[tauri::command]
async fn read_note_version(
    session: tauri::State<'_, Session>,
    path: String,
    revision: String,
) -> Result<String, CommandError> {
    let open = session.current()?;
    let vault = Arc::clone(&open.vault);
    let sync = open.sync();
    let mesh = open.mesh();
    vault_task(move || {
        let history = DesktopHistory { sync, mesh };
        let bytes = vault.read_note_version(&history, &path, &revision)?;
        String::from_utf8(bytes).map_err(|_| {
            VaultError::Io(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "this version is not UTF-8 text",
            ))
        })
    })
    .await
}

/// Restores a retained version as the note's next version (T17):
/// history only grows, and the write is the ordinary revision-checked
/// edit. Refused while the vault is read-only or out of write scope.
#[tauri::command]
async fn restore_note_version(
    session: tauri::State<'_, Session>,
    path: String,
    revision: String,
) -> Result<Snapshot, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    if !open.vault.can_write_path(&path) {
        return Err(failed(
            "out_of_scope",
            "This client may not write that note.",
        ));
    }
    let vault = Arc::clone(&open.vault);
    let sync = open.sync();
    let mesh = open.mesh();
    let snapshot_path = path.clone();
    let result = vault_task(move || {
        let history = DesktopHistory { sync, mesh };
        vault.restore_note_version(&history, &path, &revision)
    })
    .await;
    if result.is_ok() {
        open.wrote();
    }
    result.map(|receipt| {
        let mut snapshot = Snapshot::new(snapshot_path, receipt.note);
        snapshot.recovery_id = receipt.recovery_id;
        snapshot
    })
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

/// Prunes only this app's private snapshot cache, never vault files.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotTrimRow {
    removed: usize,
}

#[tauri::command]
async fn trim_snapshots(
    session: tauri::State<'_, Session>,
    retention: pkm_vault_fs::Retention,
) -> Result<SnapshotTrimRow, CommandError> {
    let open = session.current()?;
    let vault = Arc::clone(&open.vault);
    command_task(move || {
        let report = vault
            .prune_snapshots(&retention)
            .map_err(|_| failed("trim_failed", "Local versions could not be trimmed."))?;
        Ok(SnapshotTrimRow {
            removed: report.records_removed,
        })
    })
    .await
}

/// What the open vault takes on this device, in and outside its folder.
#[derive(serde::Serialize)]
struct StorageUseRow {
    #[serde(flatten)]
    folder: pkm_vault_fs::storage_use::FolderUse,
    versions: u64,
    index: u64,
    sync: u64,
}

#[tauri::command]
async fn storage_use(
    session: tauri::State<'_, Session>,
    config: tauri::State<'_, AppConfig>,
) -> Result<StorageUseRow, CommandError> {
    use pkm_vault_fs::storage_use::{folder_bytes, folder_use};
    let open = session.current()?;
    let data = config.data.clone();
    command_task(move || {
        let kept = open.sync_files.as_ref();
        let own_index =
            kept.map(|files| folder_bytes(&pkm_vault_fs::index_root(&data, files.id())));
        let search = pkm_vault_fs::default_index_dir(&open.path).map(|dir| folder_bytes(&dir));
        Ok(StorageUseRow {
            folder: folder_use(&open.path),
            versions: open.vault.snapshot_storage_used(),
            index: own_index.unwrap_or_default() + search.unwrap_or_default(),
            sync: kept.map_or(0, |files| folder_bytes(files.folder())),
        })
    })
    .await
}

/// A private local snapshot as the shared timeline sees it.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalVersionRow {
    revision: String,
    time: String,
    device: String,
    size: u64,
    kind: String,
    deleted: bool,
}

impl From<pkm_vault_fs::Snapshot> for LocalVersionRow {
    fn from(row: pkm_vault_fs::Snapshot) -> Self {
        Self {
            revision: row.hash,
            time: row.time,
            device: "Local".to_owned(),
            size: row.size,
            kind: row.kind,
            deleted: row.deleted,
        }
    }
}

/// A vault-level deleted file row for the shared Recently deleted view.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DeletedRow {
    id: String,
    path: String,
    time: String,
    size: u64,
    source: String,
}

/// What a deleted-file restore did, for the status line.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RestoreDeletedRow {
    path: String,
    original_path: String,
    taken: bool,
}

/// Local snapshots for one note, newest first (the sync versions come from
/// `note_versions`). The store is outside the vault on every host.
#[tauri::command]
async fn note_local_versions(
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<Vec<LocalVersionRow>, CommandError> {
    let open = session.current()?;
    let vault = Arc::clone(&open.vault);
    vault_task(move || {
        Ok(vault
            .note_snapshots(&path)
            .into_iter()
            .map(LocalVersionRow::from)
            .collect())
    })
    .await
}

/// The earlier versions of a picture or PDF, newest first, also those kept
/// before it was renamed.
#[tauri::command]
async fn attachment_versions(
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<Vec<LocalVersionRow>, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || {
        Ok(vault
            .attachment_versions(&path)?
            .into_iter()
            .map(LocalVersionRow::from)
            .collect())
    })
    .await
}

/// The exact bytes of one of `attachment_versions`.
#[tauri::command]
async fn read_attachment_version(
    session: tauri::State<'_, Session>,
    path: String,
    revision: String,
) -> Result<tauri::ipc::Response, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || vault.attachment_version(&path, &revision))
        .await
        .map(tauri::ipc::Response::new)
}

/// Exact bytes of one local snapshot, as text for the diff and restore.
#[tauri::command]
async fn read_local_version(
    session: tauri::State<'_, Session>,
    path: String,
    revision: String,
) -> Result<String, CommandError> {
    let open = session.current()?;
    let vault = Arc::clone(&open.vault);
    vault_task(move || {
        let row = vault
            .note_snapshots(&path)
            .into_iter()
            .find(|row| row.hash == revision)
            .ok_or_else(|| {
                VaultError::Io(io::Error::new(
                    io::ErrorKind::NotFound,
                    "that local version is not retained",
                ))
            })?;
        let bytes = vault.read_note_snapshot(&row)?;
        String::from_utf8(bytes).map_err(|_| {
            VaultError::Io(io::Error::new(
                io::ErrorKind::InvalidData,
                "this version is not UTF-8 text",
            ))
        })
    })
    .await
}

/// Snapshot tombstones from this private store. The vault trash is listed
/// separately by `list_trash` and merged in the shared UI.
#[tauri::command]
async fn recently_deleted(
    session: tauri::State<'_, Session>,
) -> Result<Vec<DeletedRow>, CommandError> {
    let open = session.current()?;
    let vault = Arc::clone(&open.vault);
    vault_task(move || {
        Ok(vault
            .recently_deleted_files()
            .into_iter()
            .map(|row| DeletedRow {
                id: row.hash,
                path: row.path,
                time: row.time,
                size: row.size,
                source: row.source,
            })
            .collect())
    })
    .await
}

/// Restores a deleted file's exact bytes at its original path, or at the
/// next free numbered path. Recovery is additive: the tombstone and any
/// trash entry stay in place.
#[tauri::command]
async fn restore_deleted(
    session: tauri::State<'_, Session>,
    path: String,
    id: String,
) -> Result<RestoreDeletedRow, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    let vault = Arc::clone(&open.vault);
    let result = vault_task(move || {
        let row = vault
            .note_snapshots(&path)
            .into_iter()
            .find(|row| row.hash == id && row.deleted)
            .ok_or_else(|| {
                VaultError::Io(io::Error::new(
                    io::ErrorKind::NotFound,
                    "that deleted file is not retained",
                ))
            })?;
        let bytes = vault.read_note_snapshot(&row)?;
        let source = std::str::from_utf8(&bytes).map_err(|_| {
            VaultError::Io(io::Error::new(
                io::ErrorKind::InvalidData,
                "this deleted file is not UTF-8 text",
            ))
        })?;
        let taken_paths: Vec<String> = vault
            .sync_list()?
            .into_iter()
            .map(|(path, _)| path)
            .collect();
        let target = pkm_core::trash::restore_target_for(&path, &taken_paths);
        let request: pkm_vault_fs::BatchRequest = serde_json::from_value(serde_json::json!({
            "batch_id": format!("restore-deleted-{}", id),
            "reason": "restore deleted file",
            "items": [{"item_id": "restore", "path": target,
                       "operation": {"kind": "create", "source": source}}]
        }))
        .map_err(|error| VaultError::Io(io::Error::other(error.to_string())))?;
        vault.apply_batch(request)?;
        let taken = target != path;
        Ok(RestoreDeletedRow {
            path: target,
            original_path: path,
            taken,
        })
    })
    .await;
    if result.is_ok() {
        open.wrote();
    }
    result
}

/// The desktop's history sources (T17): the running sync service, the
/// running mesh service, or none — an unsynced vault answers
/// `no_history` through the vault façade.
struct DesktopHistory {
    sync: Option<Arc<SyncService>>,
    mesh: Option<Arc<sync_setup::MeshRun>>,
}

impl pkm_vault_fs::HistorySource for DesktopHistory {
    fn versions(
        &self,
        path: &str,
    ) -> Result<Vec<pkm_core::versions::NoteVersion>, pkm_vault_fs::HistoryError> {
        if let Some(service) = &self.sync {
            return service.note_versions(path);
        }
        if let Some(run) = &self.mesh {
            return run.service.note_versions(path);
        }
        Err(pkm_vault_fs::HistoryError::NoHistory)
    }

    fn version_bytes(
        &self,
        path: &str,
        revision: &str,
    ) -> Result<Vec<u8>, pkm_vault_fs::HistoryError> {
        if let Some(service) = &self.sync {
            return service.read_note_version(path, revision);
        }
        if let Some(run) = &self.mesh {
            return run.service.read_note_version(path, revision);
        }
        Err(pkm_vault_fs::HistoryError::NoHistory)
    }
}

/// Answers a pending conflict: keep_shown / keep_other / keep_both, one
/// revision-checked write (the shown side stays in history).
#[tauri::command]
async fn resolve_pending(
    session: tauri::State<'_, Session>,
    path: String,
    choice: String,
) -> Result<bool, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    let choice = match choice.as_str() {
        "keep_shown" => pkm_core::merge::ConflictChoice::KeepShown,
        "keep_other" => pkm_core::merge::ConflictChoice::KeepOther,
        "keep_both" => pkm_core::merge::ConflictChoice::KeepBoth,
        _ => {
            return Err(CommandError::Failed {
                code: "invalid_request",
                message: "Choose keep_shown, keep_other, or keep_both.".into(),
            });
        }
    };
    let vault = Arc::clone(&open.vault);
    let sync = open.sync();
    let mesh = open.mesh();
    let write_ok = vault.can_write_path(&path);
    if !write_ok {
        return Err(CommandError::Failed {
            code: "out_of_scope",
            message: "This client may not write that note.".into(),
        });
    }
    let result = vault_task(move || {
        if let Some(service) = &sync {
            return service
                .resolve_pending(&path, choice)
                .map_err(|error| VaultError::Io(std::io::Error::other(error.to_string())));
        }
        if let Some(run) = &mesh {
            return run
                .service
                .resolve_pending(&path, choice)
                .map_err(|message| VaultError::Io(std::io::Error::other(message)));
        }
        Ok(false)
    })
    .await;
    if result.is_ok() {
        open.wrote();
    }
    result
}

/// The note's edit units as JSON, the same as the web build computes.
#[tauri::command]
fn note_blocks(source: String) -> String {
    pkm_core::blocks::blocks_json(&source)
}

/// Maps UTF-16 editor offsets and byte offsets, with the web build's JSON.
#[tauri::command]
fn offset(source: String, request: String) -> String {
    pkm_core::offset_json(&source, &request)
}

/// The note's lossless syntax tree as versioned JSON for the byte range
/// `start..end` (the whole note by default), at most `maxBytes`. Parsing runs
/// on a blocking thread, so the webview's UI thread stays free while a large
/// note parses; the export is refused, never truncated.
#[tauri::command]
async fn syntax_tree(
    source: String,
    start: Option<usize>,
    end: Option<usize>,
    max_bytes: Option<usize>,
) -> Result<String, String> {
    busy::spawn_blocking(move || syntax_json(&source, start, end, max_bytes))
        .await
        .map_err(|error| error.to_string())?
}

/// The parsing body of `syntax_tree`: validate the byte range, then export the
/// tree without truncation. It runs on a blocking pool thread, never the
/// webview's thread.
fn syntax_json(
    source: &str,
    start: Option<usize>,
    end: Option<usize>,
    max_bytes: Option<usize>,
) -> Result<String, String> {
    let start = start.unwrap_or(0);
    let end = end.unwrap_or(source.len());
    if start > end || end > source.len() {
        return Err("invalid_range".to_owned());
    }
    pkm_syntax::parse(source)
        .to_json(start..end, max_bytes.unwrap_or(16 * 1024 * 1024))
        .map_err(|_| "too_large".to_owned())
}

#[cfg(test)]
mod transaction_tests {
    use super::*;
    use pkm_core::transaction::{Patch, Step};

    const FIXTURE: &str =
        include_str!("../../../../crates/pkm-core/tests/fixtures/transaction/two-unit.json");

    fn fixture() -> (String, String, Vec<Step>, Vec<Patch>, String, String) {
        let fixture: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
        let text = |key: &str| fixture[key].as_str().unwrap().to_owned();
        (
            text("path"),
            text("source"),
            serde_json::from_value(fixture["steps"].clone()).unwrap(),
            serde_json::from_value(fixture["patches"].clone()).unwrap(),
            text("expected"),
            text("expectedSha256"),
        )
    }

    #[test]
    fn a_planned_transaction_writes_the_fixture_bytes_through_the_revision_check() {
        let (path, source, steps, expected_patches, expected, expected_sha256) = fixture();
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("Transactions")).unwrap();
        std::fs::write(dir.path().join(&path), source.as_bytes()).unwrap();
        let vault = Vault::open(dir.path()).unwrap();
        let revision = vault.read_note(&path).unwrap().revision();

        let patches = plan_transaction(source.clone(), steps)
            .unwrap_or_else(|_| panic!("the transaction was refused"));
        assert_eq!(patches, expected_patches);
        let written = edit_note_in_vault(&vault, path.clone(), revision, &patches, false)
            .unwrap_or_else(|_| panic!("the transaction failed to write"));

        let bytes = std::fs::read(dir.path().join(&path)).unwrap();
        assert_eq!(bytes, expected.as_bytes());
        assert_eq!(Revision::of(&bytes).to_string(), expected_sha256);
        assert_eq!(written.source, expected);
    }

    #[test]
    fn a_stale_revision_writes_nothing_and_reports_a_conflict() {
        let (path, source, steps, _, _, _) = fixture();
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("Transactions")).unwrap();
        std::fs::write(dir.path().join(&path), source.as_bytes()).unwrap();
        let vault = Vault::open(dir.path()).unwrap();
        let patches = plan_transaction(source.clone(), steps)
            .unwrap_or_else(|_| panic!("the transaction was refused"));

        let stale = Revision::of(b"changed elsewhere");
        let result = edit_note_in_vault(&vault, path.clone(), stale, &patches, false)
            .map_err(CommandError::from);
        assert!(matches!(result, Err(CommandError::Conflict { .. })));
        assert_eq!(
            std::fs::read(dir.path().join(&path)).unwrap(),
            source.as_bytes()
        );
    }

    #[test]
    fn a_stale_unit_is_refused_with_its_code() {
        let (_, source, mut steps, _, _, _) = fixture();
        steps[0].unit_hash = "0000000000000000".into();
        let error = plan_transaction(source, steps).err().unwrap();
        assert!(matches!(
            error,
            CommandError::Failed {
                code: "stale_unit",
                ..
            }
        ));
    }
}

#[cfg(test)]
mod syntax_tests {
    use super::syntax_json;

    #[test]
    fn the_command_exports_versioned_json_and_validates_the_range() {
        let source = "# Heading\n\nA paragraph.\n";
        let json = syntax_json(source, None, None, None).unwrap();
        assert!(
            json.starts_with(r#"{"version":1,"nodes":[{"id":0,"node":{"kind":"Document""#),
            "{json}"
        );
        assert!(json.contains("\"kind\":\"Heading\""));
        assert_eq!(
            syntax_json(source, Some(2), Some(1), None).unwrap_err(),
            "invalid_range"
        );
        assert_eq!(
            syntax_json(source, None, Some(source.len() + 1), None).unwrap_err(),
            "invalid_range"
        );
    }

    #[test]
    fn the_command_refuses_an_export_over_its_byte_budget() {
        let source = "# Heading\n\nA paragraph with text.\n";
        let json = syntax_json(source, None, None, None).unwrap();
        assert_eq!(
            syntax_json(source, None, None, Some(json.len() - 1)).unwrap_err(),
            "too_large"
        );
        assert_eq!(
            syntax_json(source, None, None, Some(json.len())).unwrap(),
            json
        );
    }

    #[test]
    fn the_command_parses_on_a_blocking_thread() {
        let caller = std::thread::current().id();
        let worker = tauri::async_runtime::block_on(crate::busy::spawn_blocking(|| {
            std::thread::current().id()
        }))
        .unwrap();
        assert_ne!(caller, worker);
    }
}

/// The note's properties for the editor, as JSON (the same as the web build).
#[tauri::command]
fn note_properties(source: String) -> String {
    pkm_retrieval::metadata::properties_json(&source)
}

/// Plans a property edit as one byte patch (JSON, or `null` for no
/// change); the editor writes it with `edit_note`. The note's declared kinds
/// are checked by the shared core against this vault's object types before
/// any patch is planned; a mismatch is `CommandError::Failed` with the same
/// code and sentence the web host reports.
#[tauri::command]
async fn plan_property_edit(
    session: tauri::State<'_, Session>,
    source: String,
    request: String,
) -> Result<String, CommandError> {
    let types = match session.get() {
        Some(open) => {
            let vault = Arc::clone(&open.vault);
            vault_task(move || {
                Ok::<_, VaultError>(
                    vault
                        .object_types()
                        .ok()
                        .and_then(|set| serde_json::to_string(&set).ok()),
                )
            })
            .await?
        }
        None => None,
    };
    match pkm_retrieval::metadata::frontmatter_edit_json_with_types(
        &source,
        &request,
        types.as_deref(),
    ) {
        Ok(json) => Ok(json),
        Err(error) => Err(CommandError::Failed {
            code: error.code(),
            message: error.message().to_owned(),
        }),
    }
}

/// Every task of the open vault under a global filter (`null` for every
/// checkbox), in any state, with the heading above it: task lines and
/// notes that are Task objects.
#[tauri::command]
async fn list_tasks(
    session: tauri::State<'_, Session>,
    global_filter: Option<String>,
) -> Result<Vec<pkm_vault_fs::QueryTaskHit>, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.index_tasks(global_filter.as_deref())).await
}

/// The tasks a view shows, with how many there are: of very many only some.
#[tauri::command]
async fn find_tasks(
    session: tauri::State<'_, Session>,
    ask: pkm_vault_fs::TaskAsk,
) -> Result<pkm_vault_fs::TasksFound, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || vault.find_tasks(&ask)).await
}

/// Runs one `tasks` query block over the open vault with the shared
/// core. `today` is `YYYY-MM-DD`; omitted uses the local date. `path` is
/// the note the block stands in. An unsupported instruction is
/// `invalid_task_query`, naming the line.
#[tauri::command]
async fn query_tasks(
    session: tauri::State<'_, Session>,
    source: String,
    today: Option<String>,
    path: Option<String>,
) -> Result<TaskQueryResult, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.query_tasks_in(&source, today.as_deref(), path.as_deref())).await
}

/// The vault's task settings (`.frostflake/tasks.json`, or the defaults).
#[tauri::command]
async fn task_settings(
    session: tauri::State<'_, Session>,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || {
        let settings = vault.task_settings()?;
        serde_json::to_value(&settings).map_err(|error| std::io::Error::other(error).into())
    })
    .await
}

/// The vault's global task filter, from `.frostflake/tasks.json` or `#task`.
#[tauri::command]
async fn task_filter(session: tauri::State<'_, Session>) -> Result<String, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.task_filter()).await
}

/// What `add_task` takes: its text, an optional vault-relative note path,
/// and the UI's effective daily settings (today's note when no target).
/// The UI always passes its settings; the defaults apply only when none
/// are given — never the vault's detected convention silently.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AddTaskRequest {
    text: String,
    target: Option<String>,
    daily_settings: Option<pkm_vault_fs::DailySettings>,
    /// Field values by Dataview name.
    #[serde(default)]
    fields: std::collections::BTreeMap<String, Option<String>>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    under: Option<String>,
}

impl AddTaskRequest {
    fn fields(self) -> (String, pkm_vault_fs::AddTaskFields) {
        let fields = pkm_vault_fs::AddTaskFields {
            fields: self.fields,
            tags: self.tags,
            status: self.status,
            under: self.under,
        };
        (self.text, fields)
    }
}

/// Appends a task to today's daily note (or `target`) through the shared
/// write path, creating the daily note when it is missing; refused while
/// the vault is read-only.
#[tauri::command]
async fn add_task(
    session: tauri::State<'_, Session>,
    mut request: AddTaskRequest,
) -> Result<AddTaskReceipt, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let target = request.target.take();
    let daily = request.daily_settings.take();
    let (text, fields) = request.fields();
    let result = vault_task(move || {
        vault.add_task_fields(
            &text,
            target.as_deref(),
            None,
            true,
            Some(&fields),
            daily.as_ref(),
        )
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// Answers one planning question about tasks (JSON in, JSON out) with the
/// same door the browser uses; see `pkm_retrieval::task_api`. It writes
/// nothing: the caller saves a returned patch with `edit_note`.
#[tauri::command]
fn task_api(source: String, request: String) -> Result<String, String> {
    pkm_retrieval::task_api::call(&source, &request).map_err(|error| error.json())
}

/// Turns the task line at `line` into a note of its own, leaving a link.
#[tauri::command]
async fn convert_task(
    session: tauri::State<'_, Session>,
    path: String,
    revision: String,
    line: usize,
    id: String,
) -> Result<pkm_vault_fs::ConvertTaskReceipt, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let result =
        vault_task(move || vault.convert_task(&id, &path, Some(&revision), Some(line), None, None))
            .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// Applies one planned comment edit through the vault's revision-checked
/// write: the note is read, the core plans the edit against those bytes,
/// and the write re-checks the revision under the save lock, so a change
/// between the read and the write is a conflict and nothing is written.
fn comment_edit_in_vault(
    vault: &Vault,
    path: String,
    revision: Revision,
    plan: impl FnOnce(&str) -> Result<pkm_core::comments::CommentEdit, pkm_core::comments::CommentError>,
) -> Result<Snapshot, CommandError> {
    let note = vault.read_note(&path)?;
    if note.revision() != revision {
        return Err(CommandError::Conflict {
            current_revision: note.revision().to_string(),
        });
    }
    let edit = plan(note.source()).map_err(|error| CommandError::Failed {
        code: error.code(),
        message: error.to_string(),
    })?;
    let receipt = vault.edit_note_with_receipt(&path, revision, edit.range, &edit.replacement)?;
    let mut snapshot = Snapshot::new(path, receipt.note);
    snapshot.recovery_id = receipt.recovery_id;
    Ok(snapshot)
}

#[cfg(test)]
mod comment_plan_tests {
    use super::*;

    fn request(source: &str, index: usize) -> CommentRequest {
        let comments: Vec<serde_json::Value> =
            serde_json::from_str(&note_comments(source.to_owned())).unwrap();
        let comment = &comments[index];
        serde_json::from_value(comment.clone()).unwrap()
    }

    fn patch(json: &str) -> (usize, usize, String) {
        let plan: serde_json::Value = serde_json::from_str(json).unwrap();
        assert!(plan.get("error").is_none(), "plan refused: {plan}");
        (
            plan["start_byte"].as_u64().unwrap() as usize,
            plan["end_byte"].as_u64().unwrap() as usize,
            plan["replacement"].as_str().unwrap().to_owned(),
        )
    }

    fn apply(source: &str, patch: (usize, usize, String)) -> String {
        let (start, end, replacement) = patch;
        format!("{}{}{}", &source[..start], replacement, &source[end..])
    }

    #[test]
    fn planned_comment_edits_round_trip_and_keep_every_other_byte() {
        let source = "# Note\n\nSecond and third word of this sentence.\n";
        let start = source.find("third").unwrap();
        let end = start + "third word".len();

        let added = apply(
            source,
            patch(&plan_comment_add(
                source.to_owned(),
                start,
                end,
                "check this".into(),
            )),
        );
        assert_eq!(
            added,
            source.replace("third word", "%%>%%third word%%check this%%")
        );
        let listed = request(&added, 0);
        assert_eq!(listed.text, "check this");
        assert_eq!(listed.kind, "range");

        let edited = apply(
            &added,
            patch(&plan_comment_edit(
                added.clone(),
                listed.clone(),
                "pump checked".into(),
            )),
        );
        assert_eq!(edited, added.replace("%%check this%%", "%%pump checked%%"));
        assert_eq!(request(&edited, 0).text, "pump checked");

        let removed = apply(
            &edited,
            patch(&plan_comment_remove(edited.clone(), request(&edited, 0))),
        );
        assert_eq!(
            removed, source,
            "bytes outside the comment marker are unchanged"
        );

        // Refusals carry the core's codes, the same as MCP and the web build.
        let bad_text: serde_json::Value = serde_json::from_str(&plan_comment_add(
            source.to_owned(),
            start,
            end,
            "bad %% text".into(),
        ))
        .unwrap();
        assert_eq!(bad_text["error"], "comment_invalid_text");
        let empty_range: serde_json::Value = serde_json::from_str(&plan_comment_add(
            source.to_owned(),
            start,
            start,
            "x".into(),
        ))
        .unwrap();
        assert_eq!(empty_range["error"], "comment_invalid_range");
        let stale_comment = CommentRequest {
            text: "stale".into(),
            start_byte: source.len() + 100,
            end_byte: source.len() + 110,
            marker_start_byte: None,
            marker_end_byte: None,
            anchor_start_byte: None,
            anchor_end_byte: None,
            kind: "word".into(),
            block_start_byte: 0,
            block_end_byte: source.len(),
        };
        let stale: serde_json::Value =
            serde_json::from_str(&plan_comment_remove(source.to_owned(), stale_comment)).unwrap();
        assert_eq!(stale["error"], "comment_invalid_range");
    }
}

/// One comment as the core reports it, as the comment commands take it.
#[derive(Clone, serde::Deserialize)]
struct CommentRequest {
    text: String,
    start_byte: usize,
    end_byte: usize,
    marker_start_byte: Option<usize>,
    marker_end_byte: Option<usize>,
    anchor_start_byte: Option<usize>,
    anchor_end_byte: Option<usize>,
    kind: String,
    block_start_byte: usize,
    block_end_byte: usize,
}

impl From<&CommentRequest> for pkm_core::comments::Comment {
    fn from(request: &CommentRequest) -> Self {
        let range = |start: Option<usize>, end: Option<usize>| Some(start?..end?);
        Self {
            text: request.text.clone(),
            range: request.start_byte..request.end_byte,
            marker: range(request.marker_start_byte, request.marker_end_byte),
            anchor: range(request.anchor_start_byte, request.anchor_end_byte),
            kind: match request.kind.as_str() {
                "range" => pkm_core::comments::CommentKind::Range,
                "block" => pkm_core::comments::CommentKind::Block,
                _ => pkm_core::comments::CommentKind::Word,
            },
            block: request.block_start_byte..request.block_end_byte,
        }
    }
}

/// The note's Obsidian comments as JSON (the same as the web build).
#[tauri::command]
fn note_comments(source: String) -> String {
    pkm_core::comments::comments_json(&source)
}

/// Plans adding a comment on `start..end` of `source` as JSON (the same as
/// the web build): the one byte patch, or `{"error", "message"}` with the
/// core's codes. Planning writes nothing; the caller writes the patch with
/// `edit_note` at the note's revision, like the other planners.
#[tauri::command]
fn plan_comment_add(source: String, start: usize, end: usize, text: String) -> String {
    pkm_core::comments::comment_edit_json(&pkm_core::comments::add_comment(
        &source, start, end, &text,
    ))
}

/// Plans replacing a comment's text as JSON; `comment` is as
/// `note_comments` reported it. See [`plan_comment_add`].
#[tauri::command]
fn plan_comment_edit(source: String, comment: CommentRequest, text: String) -> String {
    let comment = pkm_core::comments::Comment::from(&comment);
    pkm_core::comments::comment_edit_json(&pkm_core::comments::edit_comment_text(
        &source, &comment, &text,
    ))
}

/// Plans removing a comment (and its marker) as JSON; see
/// [`plan_comment_add`].
#[tauri::command]
fn plan_comment_remove(source: String, comment: CommentRequest) -> String {
    let comment = pkm_core::comments::Comment::from(&comment);
    pkm_core::comments::comment_edit_json(&pkm_core::comments::remove_comment(&source, &comment))
}

/// Adds a comment on `start..end` of the note at `path` and `revision`:
/// `%%>%%` before the range and `%%text%%` right after it. Refused in a
/// read-only vault, on a stale revision, or by the core's range and text
/// rules; nothing is written then.
#[tauri::command]
async fn add_comment(
    session: tauri::State<'_, Session>,
    path: String,
    revision: String,
    start: usize,
    end: usize,
    text: String,
) -> Result<Snapshot, CommandError> {
    let session = session.current()?;
    if !session.allow_write() {
        return Err(CommandError::Failed {
            code: "read_only",
            message: "The vault is open in read-only mode.".into(),
        });
    }
    let revision = parse_revision(&revision)?;
    let vault = Arc::clone(&session.vault);
    let result = command_task(move || {
        comment_edit_in_vault(&vault, path, revision, |source| {
            pkm_core::comments::add_comment(source, start, end, &text)
        })
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// Replaces the text of one comment of the note at `path` and `revision`;
/// `comment` is as `note_comments` reported it.
#[tauri::command]
async fn edit_comment(
    session: tauri::State<'_, Session>,
    path: String,
    revision: String,
    comment: CommentRequest,
    text: String,
) -> Result<Snapshot, CommandError> {
    let session = session.current()?;
    if !session.allow_write() {
        return Err(CommandError::Failed {
            code: "read_only",
            message: "The vault is open in read-only mode.".into(),
        });
    }
    let revision = parse_revision(&revision)?;
    let comment = pkm_core::comments::Comment::from(&comment);
    let vault = Arc::clone(&session.vault);
    let result = command_task(move || {
        comment_edit_in_vault(&vault, path, revision, |source| {
            pkm_core::comments::edit_comment_text(source, &comment, &text)
        })
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// Removes one comment (and its `%%>%%` marker) from the note at `path` and
/// `revision`; the annotated text stays byte for byte.
#[tauri::command]
async fn remove_comment(
    session: tauri::State<'_, Session>,
    path: String,
    revision: String,
    comment: CommentRequest,
) -> Result<Snapshot, CommandError> {
    let session = session.current()?;
    if !session.allow_write() {
        return Err(CommandError::Failed {
            code: "read_only",
            message: "The vault is open in read-only mode.".into(),
        });
    }
    let revision = parse_revision(&revision)?;
    let comment = pkm_core::comments::Comment::from(&comment);
    let vault = Arc::clone(&session.vault);
    let result = command_task(move || {
        comment_edit_in_vault(&vault, path, revision, |source| {
            pkm_core::comments::remove_comment(source, &comment)
        })
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result
}

/// A sheet (CSV text) as a grid: JSON `{"delimiter", "rows"}` or
/// `{"error"}` in words.
#[tauri::command]
fn sheet_grid(source: String) -> String {
    pkm_core::sheet::sheet_json(&source)
}

/// A sheet's computed formula values as JSON, or `{"error"}` in words.
/// Evaluation never writes the CSV.
#[tauri::command]
fn sheet_formulas(source: String) -> String {
    pkm_core::sheet::sheet_formulas_json(&source)
}

/// What is wrong with a cell's text as a formula, as a JSON string or `null`.
#[tauri::command]
fn check_cell(value: String) -> String {
    pkm_core::sheet::check_cell_json(&value)
}

#[tauri::command]
fn workbook_formulas(sheets: Vec<pkm_core::sheet::WorkbookSheet>) -> String {
    pkm_core::sheet::workbook_formulas_json(sheets)
}

/// Cells on their way to or from an XLSX file; it never touches the vault.
#[tauri::command]
fn sheet_exchange(request: String) -> Result<String, String> {
    pkm_core::sheet_exchange::exchange_json(request.as_bytes())
}

/// Plans minimal YAML patches for one view definition edit.
#[tauri::command]
fn plan_base_view_edit(source: String, edit: serde_json::Value) -> String {
    #[derive(serde::Deserialize)]
    struct Request {
        source: String,
        edit: pkm_retrieval::bases::ViewEdit,
    }
    let request = serde_json::json!({ "source": source, "edit": edit }).to_string();
    match serde_json::from_str::<Request>(&request) {
        Ok(request) => match pkm_retrieval::bases::plan_view_edit(&request.source, &request.edit) {
            Ok(patches) => {
                serde_json::json!({ "patches": patches.iter().map(|patch| serde_json::json!({
                "start_byte": patch.start, "end_byte": patch.end, "replacement": patch.replacement,
            })).collect::<Vec<_>>() })
                .to_string()
            }
            Err(error) => serde_json::json!({ "error": error }).to_string(),
        },
        Err(error) => serde_json::json!({ "error": error.to_string() }).to_string(),
    }
}

/// Writes a new `.base` file at `path`: the given text, or one view of the
/// automatic base, and returns `{path, revision}` as JSON. The file must not
/// exist; later edits patch it like any saved base.
#[tauri::command]
async fn create_base_file(
    session: tauri::State<'_, Session>,
    path: String,
    view: usize,
    source: Option<String>,
) -> Result<serde_json::Value, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || match source {
        Some(source) => vault.create_base_from(&path, &source),
        None => vault.create_automatic_base(&path, view),
    })
    .await;
    if result.is_ok() {
        session.wrote();
    }
    result.map(|receipt| serde_json::json!({ "path": receipt.path, "revision": receipt.revision }))
}

/// Plans one cell edit as a byte patch (JSON, `null` for no change, or
/// `{"error"}`); the grid writes it with `edit_note`.
#[tauri::command]
fn plan_cell_edit(source: String, row: usize, column: usize, value: String) -> String {
    pkm_core::sheet::cell_edit_json(&source, row, column, &value)
}

/// A CSV/TSV fence in a note: its grid, display values and byte range.
#[tauri::command]
fn csv_block(source: String, index: usize) -> String {
    pkm_core::csv_block::csv_block_json(&source, index)
        .unwrap_or_else(|error| serde_json::json!({ "error": error.to_string() }).to_string())
}

#[derive(serde::Deserialize)]
struct CsvBlockEditRequest {
    /// None: the source is a CSV file, not a note.
    index: Option<usize>,
    edit: pkm_core::csv_block::CsvBlockEdit,
    /// The files in the folder of a CSV file.
    beside: Option<pkm_core::csv_block::Beside>,
}

/// One cell or row edit inside a fence, as a note-level byte patch.
#[tauri::command]
fn plan_csv_block_edit(source: String, request: String) -> String {
    match serde_json::from_str::<CsvBlockEditRequest>(&request) {
        Ok(request) => pkm_core::csv_block::edit_json(
            &source,
            request.index,
            &serde_json::to_string(&request.edit).unwrap_or_default(),
            request.beside.as_ref(),
        ),
        Err(_) => "{\"error\":\"invalid_request\"}".to_owned(),
    }
}

/// Wraps a Markdown table range in a CSV/TSV fence as one byte patch.
#[tauri::command]
fn table_to_csv_block(source: String, start: usize, end: usize, info: String) -> String {
    match pkm_core::csv_block::table_to_block(&source, start, end, &info) {
        Ok(patch) => serde_json::json!({
            "start_byte": patch.start, "end_byte": patch.end, "replacement": patch.replacement,
        })
        .to_string(),
        Err(error) => serde_json::json!({ "error": error }).to_string(),
    }
}

/// Converts a fence back to a Markdown table of shown values.
#[tauri::command]
fn csv_block_to_table(source: String, index: usize) -> String {
    match pkm_core::csv_block::block_to_table(&source, index) {
        Ok(patch) => serde_json::json!({
            "start_byte": patch.start, "end_byte": patch.end, "replacement": patch.replacement,
        })
        .to_string(),
        Err(error) => serde_json::json!({ "error": error.to_string() }).to_string(),
    }
}

/// CSV text as a Markdown table of shown values (formulas dropped).
#[tauri::command]
fn csv_to_markdown_table(
    csv: String,
    delimiter: Option<char>,
    sheets: Option<Vec<pkm_core::sheet::WorkbookSheet>>,
) -> String {
    let sheets = sheets.unwrap_or_default();
    match pkm_core::table::csv_to_markdown_table(&csv, delimiter, sheets) {
        Ok(markdown) => serde_json::json!({ "markdown": markdown }).to_string(),
        Err(error) => serde_json::json!({ "error": error.to_string() }).to_string(),
    }
}

/// Plans one Markdown table cell edit in the table unit at `start..end`
/// (JSON patch, `null`, or `{"error"}`); the preview writes it with
/// `edit_note`.
#[tauri::command]
fn plan_table_cell_edit(
    source: String,
    start: usize,
    end: usize,
    row: usize,
    column: usize,
    value: String,
) -> String {
    pkm_core::table::table_cell_edit_json(&source, start, end, row, column, &value)
}

/// Plans one structural Markdown table edit in the table unit at
/// `start..end` (JSON patch, `null`, or `{"error"}`); the request is the
/// JSON edit (`{"op": …}`) the shared UI sends.
#[tauri::command]
fn plan_table_edit(source: String, start: usize, end: usize, request: String) -> String {
    pkm_core::table::table_edit_request_json(&source, start, end, &request)
}

/// Writes one `.frostflake/` config file with the shared core's staged,
/// revision-checked write; refused when the vault is read-only.
#[tauri::command]
async fn write_config(
    session: tauri::State<'_, Session>,
    path: String,
    text: String,
) -> Result<(), CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        let expected = vault.config_revision(&path)?;
        vault.write_config(&path, expected, &text)
    })
    .await;
    session.wrote();
    result.map_err(CommandError::from)
}

/// Plans one canvas card edit (move, resize, or text) as a byte patch
/// (JSON, `null` for no change, or `{"error", "message"}`); the canvas view
/// writes it with `edit_note`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn plan_canvas_edit(
    source: String,
    id: String,
    x: Option<f64>,
    y: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
    text: Option<String>,
) -> String {
    let edit = pkm_core::canvas::CardEdit {
        x,
        y,
        width,
        height,
        text,
        text_size: None,
        color: None,
        label: None,
    };
    pkm_core::canvas::card_edit_json(&source, &id, &edit)
}

/// Plans a list of canvas changes (`{"ops": [...]}`: edit, move, add,
/// remove, connect, disconnect, applied in order) as one byte patch (JSON,
/// `null` for no change, or `{"error", "message"}`); the canvas view writes
/// it with `edit_note`.
#[tauri::command]
fn plan_canvas_changes(source: String, request: String) -> String {
    pkm_core::canvas::canvas_changes_json(&source, &request)
}

/// The mermaid diagrams of a note as JSON (see `pkm_mermaid::model_json`).
#[tauri::command]
fn mermaid_model(source: String, request: String) -> String {
    pkm_mermaid::model_json(&source, &request)
}

/// Plans one mermaid edit (see `pkm_mermaid::edit_note_json`).
#[tauri::command]
fn plan_mermaid_edit(source: String, request: String) -> String {
    pkm_mermaid::edit_note_json(&source, &request)
}

/// Reads an Excalidraw drawing from its path and the text `read_note` returned:
/// `{"kind", "compressed", "scene"}`, or `{"error", "message"}` (see
/// `pkm_excalidraw::host::read_json`).
#[tauri::command]
fn read_drawing(path: String, source: String) -> String {
    pkm_excalidraw::host::read_json(&path, &source)
}

/// Plans the save of a drawing scene (JSON) into the drawing's text: the byte
/// patch (JSON, `null` for no change, or `{"error", "message"}`); the drawing
/// view writes it with `edit_note` (see `pkm_excalidraw::host::save_json`).
#[tauri::command]
fn plan_drawing_save(path: String, source: String, scene: String) -> String {
    pkm_excalidraw::host::save_json(&path, &source, &scene)
}

/// Reads or changes a drawing's elements in the agents' compact form (see
/// `pkm_excalidraw::host::elements_json`); writes nothing.
#[tauri::command]
fn drawing_elements(request: String) -> String {
    pkm_excalidraw::host::elements_json(&request)
}

/// Creates a drawing, blank or holding `scene` (JSON), at `path` (`.excalidraw.md` or `.excalidraw`)
/// through the shared batch write, and returns it as `read_note` does. A name
/// that is taken is `exists`.
#[tauri::command]
async fn create_drawing(
    session: tauri::State<'_, Session>,
    path: String,
    scene: Option<String>,
) -> Result<Snapshot, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    if !pkm_excalidraw::host::is_drawing_path(&path) {
        return Err(CommandError::Failed {
            code: "not_a_drawing",
            message: "A drawing is named .excalidraw.md or .excalidraw.".into(),
        });
    }
    let path = session
        .vault
        .notebook_kind()
        .map_err(|error| failed(error.code(), error.to_string()))?
        .file_path(&path, None);
    let scene = match scene.filter(|text| !text.trim().is_empty()) {
        Some(text) => serde_json::from_str(&text).map_err(|error| CommandError::Failed {
            code: "invalid_json",
            message: error.to_string(),
        })?,
        None => pkm_excalidraw::format::blank_scene(),
    };
    let text =
        pkm_excalidraw::format::new_file(&path, &scene).map_err(|error| CommandError::Failed {
            code: error.code(),
            message: error.to_string(),
        })?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|time| time.as_nanos())
        .unwrap_or(0);
    let request = BatchRequest {
        batch_id: format!("drawing-{stamp}"),
        items: vec![BatchItem {
            item_id: "drawing".into(),
            path: path.clone(),
            operation: BatchOperation::Create {
                source: text,
                create_folders: true,
            },
        }],
        reason: Some("New drawing".into()),
        now: None,
        time_zone: None,
    };
    let vault = Arc::clone(&session.vault);
    // The inner result is the rejection reason when the item was not applied.
    let created = vault_task(move || {
        let result = vault.apply_batch(request)?;
        match result.items.first().map(|item| &item.outcome) {
            Some(BatchOutcome::Applied { .. }) => {
                let note = vault.read_note(&path)?;
                Ok(Ok(Snapshot::new(path, note)))
            }
            Some(BatchOutcome::Rejected { reason, .. }) => Ok(Err(reason.clone())),
            _ => Ok(Err("not_created".to_owned())),
        }
    })
    .await?;
    match created {
        Ok(snapshot) => {
            session.wrote();
            Ok(snapshot)
        }
        Err(reason) if matches!(reason.as_str(), "exists" | "case_collision") => {
            Err(CommandError::Failed {
                code: "exists",
                message: "A file with this name already exists.".into(),
            })
        }
        Err(reason) => Err(CommandError::Failed {
            code: "create_failed",
            message: reason,
        }),
    }
}

/// The questions to bases and the graph that run, so that one nobody waits for ends.
#[derive(Default)]
struct Questions(std::sync::Mutex<std::collections::VecDeque<(String, Withdrawn)>>);

type Withdrawn = Arc<std::sync::atomic::AtomicBool>;

impl Questions {
    /// More than run at once: a withdrawal of one that has ended stays here.
    const KEPT: usize = 256;

    /// Whether `question` is withdrawn, now or later.
    fn of(&self, question: &str) -> Withdrawn {
        let mut all = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some((_, withdrawn)) = all.iter().find(|(id, _)| id == question) {
            return Arc::clone(withdrawn);
        }
        let withdrawn = Withdrawn::default();
        all.push_back((question.to_owned(), Arc::clone(&withdrawn)));
        if all.len() > Self::KEPT {
            all.pop_front();
        }
        withdrawn
    }
}

/// What a window asks of a base: the `.base` file at `base`, or the automatic
/// base, over the notes this session may read. The time comes from the window,
/// so dates follow the user's clock. `changed` are the files the window knows
/// to have changed since it last asked; without it every file is looked at.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BaseQuestion {
    base: Option<String>,
    source: Option<String>,
    this_path: Option<String>,
    ask: pkm_retrieval::bases::Ask,
    now_ms: i64,
    utc_offset_minutes: i32,
    changed: Option<Vec<String>>,
    /// Its name for `withdraw_question`.
    id: String,
}

#[tauri::command]
async fn ask_base(
    session: tauri::State<'_, Session>,
    questions: tauri::State<'_, Questions>,
    question: BaseQuestion,
) -> Result<pkm_retrieval::bases::Answer, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    let withdrawn = questions.of(&question.id);
    vault_task(move || {
        let given = pkm_vault_fs::BaseSource {
            source: question.source,
            this: question.this_path,
        };
        let clock = pkm_vault_fs::BaseClock {
            now_ms: question.now_ms,
            utc_offset_minutes: question.utc_offset_minutes,
        };
        vault.ask_base(
            question.base.as_deref(),
            &given,
            &question.ask,
            clock,
            question.changed.as_deref(),
            &|| withdrawn.load(std::sync::atomic::Ordering::Relaxed),
        )
    })
    .await
}

/// Ends a question whose answer nobody waits for any more.
#[tauri::command]
fn withdraw_question(questions: tauri::State<'_, Questions>, id: String) {
    questions
        .of(&id)
        .store(true, std::sync::atomic::Ordering::Relaxed);
}

/// More of an answer of `ask_base`; None when the view has to be asked again.
#[tauri::command]
async fn base_page(
    session: tauri::State<'_, Session>,
    id: String,
    ask: pkm_retrieval::bases::PageAsk,
) -> Result<Option<pkm_retrieval::bases::Page>, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || Ok(vault.base_page(&id, &ask))).await
}

/// The note graph from explicit links over the notes this session may
/// read: the whole vault, or the notes within `depth` links of `center`.
/// `id` is its name for `withdraw_question`.
#[tauri::command]
async fn note_graph(
    session: tauri::State<'_, Session>,
    questions: tauri::State<'_, Questions>,
    center: Option<String>,
    depth: usize,
    id: String,
) -> Result<pkm_retrieval::graph::Graph, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    let options = pkm_retrieval::graph::GraphOptions::for_app(center, depth);
    let withdrawn = questions.of(&id);
    vault_task(move || {
        vault.kept_graph_until(&options, &|| {
            withdrawn.load(std::sync::atomic::Ordering::Relaxed)
        })
    })
    .await
}

/// The top similar-note pairs over the notes this session may read
/// (TF-IDF cosine at least 0.30, bounded; see `pkm_retrieval::similar`).
#[tauri::command]
async fn note_similar_pairs(
    session: tauri::State<'_, Session>,
    per_note: Option<usize>,
    max_pairs: Option<usize>,
) -> Result<Vec<pkm_retrieval::similar::SimilarPair>, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    let options = pkm_retrieval::similar::SimilarOptions {
        per_note: per_note
            .unwrap_or(pkm_retrieval::similar::DEFAULT_PER_NOTE)
            .clamp(1, pkm_retrieval::similar::MAX_PER_NOTE),
        max_pairs: max_pairs
            .unwrap_or(pkm_retrieval::similar::DEFAULT_MAX_PAIRS)
            .clamp(1, pkm_retrieval::similar::MAX_PAIRS),
    };
    vault_task(move || vault.similar_pairs(&options)).await
}

/// Where a wikilink in `source` leads (file, heading, block), among the
/// files this session may read, or `None` when no file matches.
#[tauri::command]
async fn resolve_link(
    session: tauri::State<'_, Session>,
    source: String,
    target: String,
) -> Result<Option<pkm_retrieval::links::Target>, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || {
        // A wikilink may name any visible file: notes, bases, sheets,
        // canvases, and attachments such as docx, PDF, PNG, and CSV.
        let paths = vault.list_files()?;
        Ok(pkm_retrieval::links::resolve_wikilink(
            paths, &source, &target,
        ))
    })
    .await
}

/// The vault profile's note types; a batch item of kind `create_note`
/// creates one. Available in read-only mode, where no type is available.
#[tauri::command]
async fn note_types(session: tauri::State<'_, Session>) -> Result<NoteTypes, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    let can_create = session.allow_write() && vault.can_batch();
    vault_task(move || vault.note_types(can_create)).await
}

/// Plans a batch without writing; available in read-only mode too.
#[tauri::command]
async fn preview_batch(
    session: tauri::State<'_, Session>,
    request: BatchRequest,
) -> Result<BatchPreview, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.preview_batch(&request)).await
}

async fn vault_task<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, VaultError> + Send + 'static,
) -> Result<T, CommandError> {
    busy::spawn_blocking(task)
        .await
        .map_err(|error| worker_failed("vault_task", &error))?
        .map_err(CommandError::from)
}

/// Runs a blocking task whose errors are already command errors, such as
/// the comment edits that report a core refusal or a revision conflict.
async fn command_task<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, CommandError> + Send + 'static,
) -> Result<T, CommandError> {
    busy::spawn_blocking(task)
        .await
        .map_err(|error| worker_failed("command_task", &error))?
}

#[tauri::command]
fn read_note(session: tauri::State<'_, Session>, path: String) -> Result<Snapshot, CommandError> {
    read_note_inner(&session, &path)
}

/// Stores one unsaved editor draft in the app data folder (WEX-02), never
/// inside the vault. One draft per note; a newer write replaces the older.
#[tauri::command]
async fn put_draft(
    config: tauri::State<'_, AppConfig>,
    session: tauri::State<'_, Session>,
    draft: drafts::DraftRecord,
) -> Result<(), CommandError> {
    let open = session.current()?;
    let data = config.data.clone();
    let vault_path = open.path.clone();
    command_task(move || {
        drafts::put(&data, &vault_path, &draft).map_err(|message| CommandError::Failed {
            code: "draft_failed",
            message,
        })
    })
    .await
}

/// Reads the stored draft for `path`, or null when none is held.
#[tauri::command]
async fn get_draft(
    config: tauri::State<'_, AppConfig>,
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<Option<drafts::DraftRecord>, CommandError> {
    let open = session.current()?;
    let data = config.data.clone();
    let vault_path = open.path.clone();
    command_task(move || Ok(drafts::get(&data, &vault_path, &path))).await
}

/// Deletes the stored draft for `path` once it is saved or answered.
#[tauri::command]
async fn clear_draft(
    config: tauri::State<'_, AppConfig>,
    session: tauri::State<'_, Session>,
    path: String,
    cleared_at: Option<i64>,
) -> Result<(), CommandError> {
    let open = session.current()?;
    let data = config.data.clone();
    let vault_path = open.path.clone();
    command_task(move || {
        drafts::clear(&data, &vault_path, &path, cleared_at);
        Ok(())
    })
    .await
}

/// The tombstone for `path`: when its draft was last cleared, or null.
#[tauri::command]
async fn draft_tombstone(
    config: tauri::State<'_, AppConfig>,
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<Option<i64>, CommandError> {
    let open = session.current()?;
    let data = config.data.clone();
    let vault_path = open.path.clone();
    command_task(move || Ok(drafts::tombstone(&data, &vault_path, &path))).await
}

/// Three-way merges `ours` and `theirs` over `base` with the core merge
/// (WEX-01): a clean merge combines both edits, an overlap refuses.
#[tauri::command]
async fn merge_notes(
    base: String,
    ours: String,
    theirs: String,
) -> Result<drafts::MergeOutcome, CommandError> {
    command_task(move || Ok(drafts::merge(&base, &ours, &theirs))).await
}

fn read_note_inner(session: &Session, path: &str) -> Result<Snapshot, CommandError> {
    let open = session.current()?;
    let note = open.vault.read_note(path)?;
    Ok(Snapshot::new(path.to_owned(), note))
}

#[derive(serde::Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ArtifactReadSnapshot {
    #[serde(flatten)]
    artifact: pkm_core::artifact::Snapshot,
    file_revision: String,
}

fn validate_artifact_path(
    path: &str,
    selection: &pkm_core::artifact::Selection,
) -> Result<(), CommandError> {
    let extension = std::path::Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str());
    let valid = match selection {
        pkm_core::artifact::Selection::File => {
            extension.is_some_and(|ext| ext.eq_ignore_ascii_case("html"))
        }
        pkm_core::artifact::Selection::Inline { .. } => {
            extension.is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        }
    };
    if valid {
        Ok(())
    } else {
        Err(CommandError::Failed {
            code: "invalid_artifact_path",
            message: "file artifacts require an .html path and inline artifacts require a .md path"
                .into(),
        })
    }
}

#[tauri::command]
fn plan_artifact_daily_append(
    source: String,
    line: String,
) -> Result<pkm_core::transaction::Patch, CommandError> {
    pkm_core::artifact::plan_daily_append(&source, &line).map_err(|error| CommandError::Failed {
        code: "invalid_daily_line",
        message: format!("{error:?}"),
    })
}

#[tauri::command]
fn artifact_state_read(
    session: tauri::State<'_, Session>,
    path: String,
    selection: pkm_core::artifact::Selection,
) -> Result<ArtifactReadSnapshot, CommandError> {
    let session = session.current()?;
    validate_artifact_path(&path, &selection)?;
    let note = session.vault.read_note(&path)?;
    let file_revision = note.revision().to_string();
    let artifact =
        pkm_core::artifact::snapshot(note.source(), &selection).map_err(VaultError::Artifact)?;
    Ok(ArtifactReadSnapshot {
        artifact,
        file_revision,
    })
}

#[tauri::command]
fn hearth_read(
    session: tauri::State<'_, Session>,
) -> Result<Option<pkm_vault_fs::VaultHearthSnapshot>, CommandError> {
    let session = session.current()?;
    Ok(session.vault.read_hearth_layout()?)
}

#[tauri::command]
fn hearth_write(
    session: tauri::State<'_, Session>,
    layout: pkm_core::hearth::HearthLayout,
    expected_revision: Option<String>,
) -> Result<pkm_vault_fs::VaultHearthSnapshot, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let expected = expected_revision
        .map(|revision| revision.parse::<Revision>())
        .transpose()
        .map_err(|error| failed("invalid_revision", error.to_string()))?;
    let result = session.vault.write_hearth_layout(&layout, expected)?;
    session.wrote();
    Ok(result)
}

#[tauri::command]
fn hearth_card_read(
    session: tauri::State<'_, Session>,
    id: String,
) -> Result<Snapshot, CommandError> {
    let session = session.current()?;
    pkm_core::hearth::card_path(&id)
        .ok_or_else(|| failed("unsafe_card_id", "That Hearth card ID is invalid."))?;
    Ok(Snapshot::new(
        format!("hearth:{id}"),
        session.vault.read_hearth_card(&id)?,
    ))
}

#[tauri::command]
fn hearth_card_write(
    session: tauri::State<'_, Session>,
    id: String,
    source: String,
    expected_revision: Option<String>,
) -> Result<Snapshot, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    pkm_core::hearth::card_path(&id)
        .ok_or_else(|| failed("unsafe_card_id", "That Hearth card ID is invalid."))?;
    let expected = expected_revision
        .map(|revision| revision.parse::<Revision>())
        .transpose()
        .map_err(|error| failed("invalid_revision", error.to_string()))?;
    let note = session.vault.write_hearth_card(&id, &source, expected)?;
    session.wrote();
    Ok(Snapshot::new(format!("hearth:{id}"), note))
}

#[tauri::command]
fn hearth_artifact_read(
    session: tauri::State<'_, Session>,
    id: String,
) -> Result<ArtifactReadSnapshot, CommandError> {
    let session = session.current()?;
    let (note, artifact) = session.vault.read_hearth_artifact(&id)?;
    Ok(ArtifactReadSnapshot {
        artifact,
        file_revision: note.revision().to_string(),
    })
}

#[tauri::command]
fn hearth_artifact_write(
    session: tauri::State<'_, Session>,
    id: String,
    file_revision: String,
    edit: pkm_core::artifact::StateEdit,
) -> Result<ArtifactReadSnapshot, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let revision = file_revision
        .parse::<Revision>()
        .map_err(|error| failed("invalid_revision", error.to_string()))?;
    let (note, artifact) = session.vault.write_hearth_artifact(&id, revision, &edit)?;
    session.wrote();
    Ok(ArtifactReadSnapshot {
        artifact,
        file_revision: note.revision().to_string(),
    })
}

fn valid_hearth_export_name(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".artifact.html") else {
        return false;
    };
    let mut chars = stem.chars();
    chars.next().is_some_and(char::is_alphanumeric)
        && stem.chars().count() <= 81
        && stem
            .chars()
            .all(|ch| ch.is_alphanumeric() || matches!(ch, ' ' | '_' | '-'))
}

/// Copies one self-contained Hearth card into a known, writable app-owned
/// vault as a visible artifact file. Creation is revision-safe and refuses an
/// existing name; targets and source paths are resolved only from safe IDs.
#[tauri::command]
async fn hearth_export_to_vault(
    session: tauri::State<'_, Session>,
    config: tauri::State<'_, AppConfig>,
    card_id: String,
    target_id: String,
    file_name: String,
) -> Result<(), CommandError> {
    let current = session.current()?;
    if !valid_hearth_export_name(&file_name) {
        return Err(failed(
            "invalid_artifact_name",
            "Use a plain file name ending in .artifact.html.",
        ));
    }
    let target = config
        .registry
        .list()
        .into_iter()
        .find(|vault| vault.id == target_id && vault.kind == VaultKind::App && vault.writable)
        .ok_or_else(|| {
            failed(
                "invalid_target_vault",
                "Choose a writable Frostflake vault.",
            )
        })?;
    let current_id = current
        .info
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .id
        .clone();
    let same_path =
        std::fs::canonicalize(&current.path).ok() == std::fs::canonicalize(&target.location).ok();
    if current_id.as_deref() == Some(target_id.as_str()) || same_path {
        return Err(failed("same_vault", "Choose another Frostflake vault."));
    }
    let source_vault = Arc::clone(&current.vault);
    let app_data = config.data.clone();
    busy::spawn_blocking(move || {
        let source = source_vault.read_hearth_card(&card_id)?;
        let (target_vault, _audit) =
            open_vault_at(&target.location, true, None, Some(&app_data), &target.id).map_err(
                |error| {
                    failed(
                        "target_open_failed",
                        format!("The target vault could not be opened: {error}"),
                    )
                },
            )?;
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|time| time.as_nanos())
            .unwrap_or(0);
        let request = BatchRequest {
            batch_id: format!("hearth-export-{}-{stamp}", target.id),
            items: vec![BatchItem {
                item_id: "export-card".into(),
                path: file_name.clone(),
                operation: BatchOperation::Create {
                    source: source.into_source(),
                    create_folders: false,
                },
            }],
            reason: Some("Copy Hearth artifact to another vault".into()),
            now: None,
            time_zone: None,
        };
        let result = target_vault.apply_batch(request)?;
        match result.items.first().map(|item| &item.outcome) {
            Some(BatchOutcome::Applied { .. }) => Ok::<(), CommandError>(()),
            Some(BatchOutcome::Rejected { reason, .. }) => Err(failed(
                "hearth_export_failed",
                format!("The artifact was not copied ({reason})."),
            )),
            _ => Err(failed(
                "hearth_export_failed",
                "The artifact was not copied.",
            )),
        }
    })
    .await
    .map_err(|error| worker_failed("hearth_export", &error))?
}

/// Writes only the artifact data-section patch, under both the full-file
/// revision and (for replacements) the state-section revision.
#[tauri::command]
async fn artifact_state_write(
    session: tauri::State<'_, Session>,
    path: String,
    file_revision: String,
    selection: pkm_core::artifact::Selection,
    edit: pkm_core::artifact::StateEdit,
) -> Result<ArtifactReadSnapshot, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    validate_artifact_path(&path, &selection)?;
    let revision = file_revision
        .parse::<Revision>()
        .map_err(|error| CommandError::Failed {
            code: "invalid_revision",
            message: error.to_string(),
        })?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        let current = vault.read_note(&path)?;
        if current.revision() != revision {
            return Err(VaultError::Edit(EditError::StaleRevision {
                actual: current.revision(),
            }));
        }
        let patch = match edit {
            pkm_core::artifact::StateEdit::Append { record } => {
                pkm_core::artifact::append_state(current.source(), &selection, &record)
            }
            pkm_core::artifact::StateEdit::Replace {
                expected_state_revision,
                records,
            } => {
                let expected = expected_state_revision
                    .parse::<Revision>()
                    .map_err(|_| pkm_core::artifact::ArtifactError::InvalidHtml);
                expected.and_then(|expected| {
                    pkm_core::artifact::replace_state(
                        current.source(),
                        &selection,
                        expected,
                        &records,
                    )
                })
            }
        }
        .map_err(VaultError::Artifact)?;
        let receipt = vault.edit_note_patches(&path, revision, &[patch], None)?;
        let artifact = pkm_core::artifact::snapshot(receipt.note.source(), &selection)
            .map_err(VaultError::Artifact)?;
        Ok::<_, VaultError>(ArtifactReadSnapshot {
            artifact,
            file_revision: receipt.note.revision().to_string(),
        })
    })
    .await;
    session.wrote();
    result
}

/// Writes the patches to the note at `revision`: every patch applies or
/// none does, through the vault's revision-checked edit. `typing` is an
/// editor's own save while someone writes ([`Vault::save_typing`]).
fn edit_note_in_vault(
    vault: &Vault,
    path: String,
    revision: Revision,
    patches: &[pkm_core::transaction::Patch],
    typing: bool,
) -> Result<Snapshot, VaultError> {
    let receipt = if typing {
        vault.save_typing(&path, revision, patches)?
    } else {
        vault.edit_note_patches(&path, revision, patches, None)?
    };
    let mut snapshot = Snapshot::new(path, receipt.note);
    snapshot.recovery_id = receipt.recovery_id;
    Ok(snapshot)
}

#[tauri::command]
async fn edit_note(
    session: tauri::State<'_, Session>,
    path: String,
    revision: String,
    patches: Vec<pkm_core::transaction::Patch>,
    typing: Option<bool>,
) -> Result<Snapshot, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let typing = typing == Some(true);
    let revision = revision
        .parse::<Revision>()
        .map_err(|error| CommandError::Failed {
            code: "invalid_revision",
            message: error.to_string(),
        })?;
    let vault = Arc::clone(&session.vault);
    let result =
        vault_task(move || edit_note_in_vault(&vault, path, revision, &patches, typing)).await;
    session.wrote();
    result
}

/// The answer for each of many files, in the order they were named: what
/// became of it, or why it was left as it is.
#[derive(Serialize)]
#[serde(untagged)]
enum Answer<T> {
    Done {
        done: T,
        /// The disk did not confirm it. It can be undone all the same.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        unconfirmed: bool,
    },
    Problem {
        problem: CommandError,
    },
}

impl<T> From<Result<pkm_vault_fs::Written<T>, VaultError>> for Answer<T> {
    fn from(answer: Result<pkm_vault_fs::Written<T>, VaultError>) -> Self {
        match answer {
            Ok(pkm_vault_fs::Written { done, unconfirmed }) => Self::Done { done, unconfirmed },
            Err(error) => Self::Problem {
                problem: error.into(),
            },
        }
    }
}

async fn many<T: Send + 'static>(
    session: tauri::State<'_, Session>,
    work: impl FnOnce(&Vault) -> pkm_vault_fs::Each<T> + Send + 'static,
) -> Result<Vec<Answer<T>>, CommandError> {
    let session = session.current()?;
    require_writable(&session)?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || Ok(work(&vault))).await;
    session.wrote();
    Ok(result?.into_iter().map(Answer::from).collect())
}

/// Sets or removes properties in many notes (see `Vault::change_properties`).
#[tauri::command]
async fn change_properties(
    session: tauri::State<'_, Session>,
    changes: Vec<pkm_vault_fs::PropertyChange>,
) -> Result<Vec<Answer<Option<pkm_vault_fs::ChangedNote>>>, CommandError> {
    many(session, move |vault| vault.change_properties(&changes)).await
}

/// Takes back what `change_properties` answered, in the order given.
#[tauri::command]
async fn undo_changes(
    session: tauri::State<'_, Session>,
    steps: Vec<pkm_vault_fs::ChangedNote>,
) -> Result<Vec<Answer<Option<pkm_vault_fs::ChangedNote>>>, CommandError> {
    many(session, move |vault| vault.undo_changes(&steps)).await
}

/// Moves many notes to the Trash; the answers are their paths there.
#[tauri::command]
async fn trash_many(
    session: tauri::State<'_, Session>,
    paths: Vec<String>,
) -> Result<Vec<Answer<String>>, CommandError> {
    many(session, move |vault| vault.trash_many(&paths)).await
}

/// Brings many files back from the Trash.
#[tauri::command]
async fn restore_many(
    session: tauri::State<'_, Session>,
    trash_paths: Vec<String>,
) -> Result<Vec<Answer<pkm_vault_fs::RestoreReceipt>>, CommandError> {
    many(session, move |vault| vault.restore_many(&trash_paths)).await
}

/// Plans an editor transaction (its steps against `source`) as byte patches,
/// sorted and non-overlapping. Errors carry `PlanError`'s code (for example
/// `stale_unit`); the editor writes the patches with `edit_note`.
#[tauri::command]
fn plan_transaction(
    source: String,
    steps: Vec<pkm_core::transaction::Step>,
) -> Result<Vec<pkm_core::transaction::Patch>, CommandError> {
    pkm_core::transaction::plan_transaction(&source, &steps)
        .map_err(|error| failed(error.as_str(), error.to_string()))
}

/// Plans a block-handle operation (move, transform, duplicate, delete) as
/// editor steps for `plan_transaction`. The request is the JSON in
/// `pkm_core::blocks_edit::plan_block_json`; errors carry its code
/// (for example `stale_unit`, `unsupported`).
#[tauri::command]
fn plan_block(
    source: String,
    request: serde_json::Value,
) -> Result<Vec<pkm_core::transaction::Step>, CommandError> {
    let json = serde_json::to_string(&request)
        .map_err(|error| failed("invalid_request", error.to_string()))?;
    let answer = pkm_core::blocks_edit::plan_block_json(&source, &json);
    let value: serde_json::Value = serde_json::from_str(&answer)
        .map_err(|error| failed("invalid_request", error.to_string()))?;
    if let Some(code) = value.get("error").and_then(|error| error.as_str()) {
        let known: &'static str = match code {
            "stale_unit" => "stale_unit",
            "read_only" => "read_only",
            "unsupported" => "unsupported",
            "empty_selection" => "empty_selection",
            "invalid_level" => "invalid_level",
            "invalid_request" => "invalid_request",
            "outside_unit" => "outside_unit",
            _ => "block_plan_failed",
        };
        return Err(failed(known, format!("block plan refused: {known}")));
    }
    let steps: Vec<pkm_core::transaction::Step> = value
        .get("steps")
        .cloned()
        .and_then(|steps| serde_json::from_value(steps).ok())
        .ok_or_else(|| failed("invalid_request", "block plan returned no steps"))?;
    Ok(steps)
}

#[derive(Clone)]
struct Arguments {
    vault: Option<PathBuf>,
    allow_write: bool,
    sync: Option<PathBuf>,
    mesh: Option<PathBuf>,
    profile: Option<PathBuf>,
}

fn arguments() -> io::Result<Arguments> {
    let invalid = || {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "usage: pkm-desktop [VAULT [--allow-write] [--sync SETTINGS_FILE | --mesh SETTINGS_FILE] \
             [--profile PROFILE_FILE]]",
        )
    };
    let mut args = env::args_os().skip(1).peekable();
    // Without a vault the app starts on its welcome screen.
    let vault = match args.peek() {
        Some(value) if !value.to_string_lossy().starts_with("--") => {
            let value = args.next().unwrap_or_default();
            if value.is_empty() {
                return Err(invalid());
            }
            Some(PathBuf::from(value))
        }
        _ => None,
    };
    let mut parsed = Arguments {
        vault,
        allow_write: false,
        sync: None,
        mesh: None,
        profile: None,
    };
    while let Some(flag) = args.next() {
        match flag.to_str() {
            Some("--allow-write") if !parsed.allow_write => parsed.allow_write = true,
            Some("--sync") if parsed.sync.is_none() => {
                parsed.sync = Some(args.next().ok_or_else(invalid)?.into());
            }
            Some("--mesh") if parsed.mesh.is_none() => {
                parsed.mesh = Some(args.next().ok_or_else(invalid)?.into());
            }
            Some("--profile") if parsed.profile.is_none() => {
                parsed.profile = Some(args.next().ok_or_else(invalid)?.into());
            }
            _ => return Err(invalid()),
        }
    }
    if parsed.sync.is_some() && !parsed.allow_write {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "--sync writes what other devices changed into the vault: pass --allow-write",
        ));
    }
    if parsed.mesh.is_some() && !parsed.allow_write {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "--mesh writes what other devices changed into the vault: pass --allow-write",
        ));
    }
    if parsed.vault.is_none()
        && (parsed.sync.is_some() || parsed.mesh.is_some() || parsed.profile.is_some())
    {
        return Err(invalid());
    }
    if parsed.mesh.is_some() && parsed.sync.is_some() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "--sync and --mesh are two ways to sync the vault: choose one",
        ));
    }
    Ok(parsed)
}

/// Opens a web address in the system browser. The webview may pass any
/// string, so the address is checked again here.
#[tauri::command]
fn open_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let url = web_url(&url).ok_or("Only web addresses open in the browser.")?;
    outside::open(&app, url.as_str())
}

/// The address as a web URL the system browser may open, or None. Only http
/// and https, with a host and no credentials; the Tauri hosts that serve the
/// app itself are refused.
fn web_url(raw: &str) -> Option<tauri::Url> {
    let url = tauri::Url::parse(raw).ok()?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return None;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let host = url.host_str().filter(|host| !host.is_empty())?;
    if matches!(
        host,
        "ipc.localhost" | "tauri.localhost" | "asset.localhost"
    ) {
        return None;
    }
    Some(url)
}

#[cfg(test)]
mod open_url_tests {
    use super::web_url;

    #[test]
    fn accepts_web_addresses() {
        assert!(web_url("https://example.com/a").is_some());
        assert!(web_url("http://127.0.0.1:8080/").is_some());
    }

    #[test]
    fn refuses_other_schemes_and_hosts() {
        for raw in [
            "javascript:alert(1)",
            "data:text/html,x",
            "file:///etc/passwd",
            "tauri://localhost",
            "http://ipc.localhost/",
            "https://u:p@example.com/",
            "",
        ] {
            assert!(web_url(raw).is_none(), "accepted {raw:?}");
        }
    }
}

/// Pastes where the cursor stands, as Ctrl+V does: the menu's "Paste". The page
/// itself may not read the clipboard, because a page it embeds could then too.
/// False where the webview has no such command; the page asks for it instead.
#[tauri::command]
fn paste(window: tauri::WebviewWindow) -> bool {
    #[cfg(target_os = "linux")]
    return window
        .with_webview(|webview| {
            use webkit2gtk::WebViewExt;
            webview.inner().execute_editing_command("Paste");
        })
        .is_ok();
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window;
        false
    }
}

/// Asks the system clipboard on the window's own thread and waits elsewhere.
#[cfg(target_os = "linux")]
async fn ask_clipboard<T: Send + 'static>(
    window: &tauri::WebviewWindow,
    ask: impl FnOnce(&gtk::Clipboard, std::sync::mpsc::Sender<T>) + Send + 'static,
) -> Option<T> {
    let (send, received) = std::sync::mpsc::channel();
    window
        .with_webview(move |_| {
            ask(&gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD), send);
        })
        .ok()?;
    tauri::async_runtime::spawn_blocking(move || {
        received
            .recv_timeout(std::time::Duration::from_secs(10))
            .ok()
    })
    .await
    .ok()
    .flatten()
}

/// The picture on the clipboard as PNG, empty when there is none. Asked for only
/// when a paste brought neither text nor a usable file: `WebKitGTK` reads PNG
/// alone and hides what a screenshot tool names by its file.
#[tauri::command]
async fn clipboard_picture(
    window: tauri::WebviewWindow,
) -> Result<tauri::ipc::Response, CommandError> {
    #[cfg(target_os = "linux")]
    let png = ask_clipboard(&window, |clipboard, send| {
        clipboard.request_image(move |_, picture| {
            let _ = send.send(picture.and_then(|it| it.save_to_bufferv("png", &[]).ok()));
        });
    })
    .await
    .flatten()
    .unwrap_or_default();
    #[cfg(not(target_os = "linux"))]
    let png = {
        let _ = window;
        Vec::new()
    };
    Ok(tauri::ipc::Response::new(png))
}

/// The local files on the clipboard, as a file manager copies them.
#[tauri::command]
async fn clipboard_files(window: tauri::WebviewWindow) -> Result<Vec<String>, CommandError> {
    #[cfg(target_os = "linux")]
    let files = ask_clipboard(&window, |clipboard, send| {
        clipboard.request_uris(move |_, uris| {
            let paths = uris
                .iter()
                .filter_map(|uri| gtk::glib::filename_from_uri(uri).ok())
                .filter_map(|(path, _)| path.to_str().map(str::to_owned))
                .collect::<Vec<_>>();
            let _ = send.send(paths);
        });
    })
    .await
    .unwrap_or_default();
    #[cfg(not(target_os = "linux"))]
    let files = {
        let _ = window;
        Vec::new()
    };
    Ok(files)
}

/// A command that is not `async` runs inside a call from the webview, where a
/// panic cannot unwind: it would end the whole app. It ends the command only.
/// The panic hook has logged it by then.
fn survive<T>(run: impl FnOnce() -> T, after_a_panic: impl FnOnce() -> T) -> T {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(run)).unwrap_or_else(|_| after_a_panic())
}

fn with_commands(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    let builder = video::register(builder)
        .manage(imports::Imports::default())
        .manage(Questions::default())
        .manage(spelling::Languages::default())
        .manage(uploads::Uploads::default())
        .manage(recordings::Recordings::default())
        .manage(pairing::Joining::default());
    let commands: Box<dyn Fn(tauri::ipc::Invoke) -> bool + Send + Sync> =
        Box::new(tauri::generate_handler![
            open_url,
            updates::update_state,
            updates::update_look,
            updates::update_choose,
            updates::update_restart,
            updates::update_resume,
            paste,
            clipboard_picture,
            clipboard_files,
            imports::suggest_import,
            imports::preview_import,
            imports::run_import,
            open_imported,
            current_vault,
            vault_at_rest,
            tag_tree,
            tag_notes,
            movement_pictures::movement_pictures_start,
            movement_pictures::movement_pictures_stop,
            platform_info,
            known_vaults,
            remember_canvas,
            folder_answer,
            default_vault_folder,
            set_default_vault_folder,
            pick_folder,
            reminders::reminders_load,
            reminders::reminders_save,
            reminders::reminders_try,
            reminders::reminders_tick,
            backups::backup_status,
            backups::backup_configure,
            backups::backup_quiet,
            backups::backup_now,
            backups::pick_backup,
            backups::check_backup,
            backups::restore_backup,
            backups::stop_restore,
            vault_export::export_vault,
            vault_export::stop_vault_export,
            trim_snapshots,
            storage_use,
            create_vault,
            panic_worker,
            open_vault,
            set_vault_writable,
            forget_vault,
            vault_trash::can_trash_vault,
            vault_trash::trash_vault,
            vault_rename::rename_vault,
            close_vault,
            sync_setup::sync_setup_state,
            sync_setup::sync_use,
            background_sync::background_sync,
            background_sync::background_sync_set,
            sync_setup::mesh_new_kit,
            sync_setup::mesh_save_kit,
            sync_setup::mesh_discard_kit,
            sync_setup::mesh_create_group,
            pairing::mesh_add_device,
            pairing::mesh_scan_device,
            pairing::mesh_pairing,
            pairing::mesh_pairing_answer,
            pairing::mesh_pairing_cancel,
            pairing::mesh_device_name,
            pairing::mesh_read_code,
            pairing::mesh_join_start,
            pairing::mesh_join_show,
            pairing::mesh_join_status,
            pairing::mesh_join_place,
            pairing::mesh_join_answer,
            pairing::mesh_join_cancel,
            sync_setup::mesh_remove_devices,
            sync_setup::mesh_end_guest,
            sync_setup::mesh_make_link,
            sync_setup::mesh_link_address,
            sync_setup::mesh_answer_knock,
            sync_setup::mesh_set_private,
            sync_setup::mesh_take_private,
            sync_setup::mesh_device_versions,
            sync_setup::mesh_device_version,
            sync_setup::mesh_relay,
            sync_setup::mesh_set_relay,
            sync_setup::mesh_mailbox,
            sync_setup::mesh_set_mailbox,
            sync_setup::mesh_leave_mailbox,
            sync_setup::server_setup,
            sync_setup::server_new_kit,
            sync_setup::server_needs_kit,
            sync_setup::server_join,
            sync_setup::server_is_configured,
            sync_setup::server_add_device,
            sync_setup::server_pairing,
            sync_setup::server_pairing_answer,
            sync_setup::server_pairing_cancel,
            sync_setup::server_devices,
            sync_setup::server_remove_device,
            can_write,
            can_batch,
            mcp_program,
            can_recover,
            list_recoveries,
            read_recovery,
            acknowledge_recovery,
            prune_recovery,
            read_note,
            put_draft,
            get_draft,
            clear_draft,
            draft_tombstone,
            merge_notes,
            edit_note,
            artifact_state_read,
            artifact_state_write,
            hearth_read,
            hearth_write,
            hearth_card_read,
            hearth_card_write,
            ai::ai_files_list,
            ai::ai_files_read,
            ai::ai_file_write,
            ai::ai_file_trash,
            ai::local_agents,
            ai::add_local_agent,
            ai::remove_local_agent,
            ai::set_local_agent,
            ai::know_device,
            ai::forget_device,
            ai::fetch_page,
            web_page::page_card,
            web_page::video_frame,
            hearth_artifact_read,
            hearth_artifact_write,
            hearth_export_to_vault,
            plan_artifact_daily_append,
            write_config,
            plan_transaction,
            plan_block,
            search,
            find_notes,
            find_by_meaning,
            search_choices,
            search_index_status,
            search_index_rebuild,
            search_model::search_model_status,
            search_model::search_model_download,
            search_model::search_model_cancel,
            search_model::search_model_remove,
            resolve_citation,
            preview_batch,
            collect_captures,
            import_photo,
            release_photo,
            photo_to_inbox,
            task_widget_news,
            apply_batch,
            plan_folder,
            apply_folder,
            undo_folder,
            notebook_kind,
            find_file_wrapper,
            give_file_object,
            spelling::spell_load,
            spelling::spell_forget,
            spelling::spell_check,
            spelling::spell_suggest,
            undo_type_change,
            preview_bulk_change,
            apply_bulk_change,
            undo_bulk_change,
            apply_type_change,
            preview_type_change,
            undo_schema_change,
            apply_schema_change,
            preview_schema_change,
            list_trash,
            restore_from_trash,
            change_properties,
            undo_changes,
            trash_many,
            restore_many,
            delete_forever,
            daily_note,
            list_daily_notes,
            capture_note,
            process_inbox_note,
            plan_links,
            vault_rules,
            save_vault_rules,
            preview_vault_rule,
            save_task_filter,
            add_task_note,
            list_inbox,
            note_types,
            object_types,
            object_template_file,
            create_object_type,
            update_object_type,
            rename_object_type,
            remove_object_type,
            adopt_object_candidate,
            list_property_types,
            set_property_type,
            list_pinned,
            pin_note,
            unpin_note,
            move_pinned,
            create_object,
            create_type_template,
            ensure_object_base,
            create_companion,
            create_note,
            list_templates,
            insert_template,
            import_attachment,
            replace_attachment,
            import_folder,
            import_paths,
            upload_start,
            upload_piece,
            upload_finish,
            recordings::recording_begin,
            recordings::recording_add,
            recordings::recording_keep,
            recordings::recording_drop,
            recordings::recordings_left,
            #[cfg(target_os = "linux")]
            recordings::recording_record,
            #[cfg(target_os = "linux")]
            recordings::recording_level,
            #[cfg(target_os = "linux")]
            recordings::recording_pause,
            #[cfg(target_os = "linux")]
            recordings::recording_stop,
            note_blocks,
            note_comments,
            plan_comment_add,
            plan_comment_edit,
            plan_comment_remove,
            add_comment,
            edit_comment,
            remove_comment,
            offset,
            syntax_tree,
            list_folder,
            list_paths,
            find_paths,
            paths_there,
            detect_conventions,
            note_graph,
            note_similar_pairs,
            similar_notes,
            note_properties,
            plan_property_edit,
            task_api,
            task_settings,
            convert_task,
            task_filter,
            query_tasks,
            add_task,
            list_tasks,
            find_tasks,
            sheet_grid,
            sheet_formulas,
            check_cell,
            workbook_formulas,
            sheet_exchange,
            sync_setup::save_file,
            plan_base_view_edit,
            create_base_file,
            template_from_fields,
            plan_cell_edit,
            csv_block,
            plan_csv_block_edit,
            table_to_csv_block,
            csv_block_to_table,
            csv_to_markdown_table,
            plan_table_cell_edit,
            plan_table_edit,
            plan_canvas_edit,
            plan_canvas_changes,
            mermaid_model,
            plan_mermaid_edit,
            read_drawing,
            plan_drawing_save,
            drawing_elements,
            create_drawing,
            resolve_link,
            ask_base,
            base_page,
            withdraw_question,
            sync_status,
            sync_confirm_restore,
            mesh_devices,
            mesh_writes,
            sync_conflicts,
            compare_conflict,
            resolve_conflict,
            pending_conflicts,
            resolve_pending,
            note_versions,
            read_note_version,
            restore_note_version,
            note_local_versions,
            read_local_version,
            attachment_versions,
            read_attachment_version,
            recently_deleted,
            restore_deleted,
            attachments::file_kind,
            attachments::file_info,
            attachments::file_backlinks,
            attachments::read_attachment,
            video::video_sample,
            video::start_media,
            video::stop_media,
            attachments::read_text,
            attachments::decode_image,
            attachments::open_external,
            attachments::reveal_in_folder
        ]);
    builder.invoke_handler(move |invoke| {
        let resolver = invoke.resolver.clone();
        survive(
            || commands(invoke),
            || {
                resolver.reject(failed(
                    "fault",
                    "The app ran into a fault while doing this.",
                ));
                true
            },
        )
    })
}

/// What the user's own agent starts to reach a vault on this computer.
#[derive(Serialize)]
struct AgentProgram {
    command: Vec<String>,
    /// The vault's folder, as the agent knows it.
    folder: String,
    /// It sets up a service of its own that starts the agents, because the app
    /// cannot (a Flatpak).
    keeps: bool,
}

#[cfg(target_os = "android")]
#[tauri::command]
fn mcp_program(folder: String) -> Option<AgentProgram> {
    let _ = folder;
    None
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
fn mcp_program(folder: String) -> Option<AgentProgram> {
    #[cfg(target_os = "linux")]
    if let Some(helper) = sandbox::helper() {
        let folder = sandbox::outside(Path::new(&folder))
            .and_then(|folder| folder.into_os_string().into_string().ok())
            .unwrap_or(folder);
        return Some(AgentProgram {
            command: vec![helper],
            folder,
            keeps: true,
        });
    }
    Some(AgentProgram {
        command: mcp_command()?,
        folder,
        keeps: false,
    })
}

/// This program as an MCP server, for a program outside. An AppImage runs from
/// a folder that is gone when it closes, so its own file is named.
#[cfg(not(target_os = "android"))]
fn mcp_command() -> Option<Vec<String>> {
    if sandbox::flatpak() {
        // Its own path means nothing outside the sandbox.
        return Some(
            ["flatpak", "run", "dev.frostflake.Frostflake", "mcp"]
                .map(String::from)
                .to_vec(),
        );
    }
    let program = env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .or_else(|| env::current_exe().ok())
        .and_then(|path| path.into_os_string().into_string().ok())?;
    Some(vec![program, "mcp".into()])
}

/// `mcp VAULT …`: serves the vault to an AI client and opens no window.
#[cfg(not(target_os = "android"))]
pub fn run_mcp() -> Result<(), Box<dyn std::error::Error>> {
    let command = mcp_command().ok_or("this program has no path")?;
    pkm_mcp::run(
        env::args_os().skip(2),
        pkm_mcp::Host {
            state: Some(pkm_mcp::default_state),
            connect: pkm_agents::connect_command::Host {
                command,
                app: true,
                sandboxed: sandbox::flatpak(),
                bundled: false,
            },
        },
    )
}

/// The user's data folder for Frostflake, as far as the environment tells.
#[cfg(not(target_os = "android"))]
fn data_base() -> Option<PathBuf> {
    pkm_mcp::data_dir()
}

#[cfg(target_os = "android")]
fn data_base() -> Option<PathBuf> {
    None
}

/// Private snapshot root for a vault opened from the command line, before
/// Tauri has an app-data directory. `PKM_SNAPSHOT_STATE` is the explicit host
/// root (shared with MCP); otherwise the user's data directory is used. The
/// store is always outside the vault.
fn cli_snapshot_root(vault_id: &str) -> Option<PathBuf> {
    let base = env::var_os("PKM_SNAPSHOT_STATE")
        .map(PathBuf::from)
        .or_else(data_base)?;
    Some(pkm_vault_fs::snapshot_root(&base, vault_id))
}

/// The session for a vault named on the command line, with the sync or
/// mesh it names.
fn open_from_arguments(path: PathBuf, arguments: Arguments) -> Result<Session, AnyError> {
    let Arguments {
        allow_write,
        sync,
        mesh,
        profile,
        ..
    } = arguments;
    // Take the replica before anything else, so a second owner fails fast.
    let sync = match sync {
        Some(file) => {
            let config = SyncConfig::load(&file).map_err(io::Error::other)?;
            let store = FileStateStore::open_owned(&config.state)?;
            Some((config, store))
        }
        None => None,
    };
    // The mesh device too: opening it takes its owner lock.
    let mesh = match mesh {
        Some(file) => {
            let config = MeshConfig::load(&file).map_err(io::Error::other)?;
            let state = MeshState::open(&config.state)
                .map_err(|error| io::Error::other(format!("mesh state: {error}")))?;
            Some((config, state))
        }
        None => None,
    };
    let vault_id = pkm_vault_fs::vault_id(&path);
    let (mut vault, audit_log) =
        open_vault_at(&path, allow_write, profile.as_deref(), None, &vault_id)?;
    if allow_write && let Some(root) = cli_snapshot_root(&vault_id) {
        vault.set_snapshot_root(root)?;
    }
    let sync = match sync {
        Some((config, store)) => {
            let mut replica = vault.view()?;
            replica.set_scopes(None, None)?;
            if let Some(log) = &audit_log {
                replica.set_audit(log.clone(), "sync", &pkm_vault_fs::vault_id(&path));
            }
            log_line!(
                "pkm-desktop: syncing the vault as device {} with {}",
                config.device,
                config.server
            );
            Some(Arc::new(SyncService::start(replica, config, store)))
        }
        None => None,
    };
    let mesh = match mesh {
        Some((config, state)) => Some(
            sync_setup::start_mesh(&vault, &path, audit_log.as_ref(), &config, state)
                .map_err(io::Error::other)?,
        ),
        None => None,
    };
    let info = VaultInfo {
        id: None,
        name: vaults::folder_name(&path),
        path: path.display().to_string(),
        kind: if allow_write {
            VaultKind::App
        } else {
            VaultKind::External
        },
        writable: allow_write,
    };
    // Not in the list, so nothing forgets it: with the other things that may
    // be deleted at any time.
    let index = pkm_vault_fs::default_index_dir(&path).map(|dir| dir.join("notes"));
    let vault = finish_vault(vault, &path, index.as_deref());
    let mut open = Open::new(info, vault, path, allow_write);
    open.audit = audit_log;
    if let Some(sync) = sync {
        open.set_sync(sync);
    }
    if let Some(run) = mesh {
        open.set_mesh(run);
    }
    Ok(Session::with(open))
}

/// Desktop entry point: `pkm-desktop [VAULT [--allow-write] [--sync FILE |
/// --mesh FILE] [--profile FILE]]`. Without a vault the welcome screen
/// opens one.
pub fn run_desktop() -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    memory::keep_small();
    let arguments = arguments()?;
    let session = match arguments.vault.clone() {
        Some(path) => open_from_arguments(path, arguments)
            .map_err(|error| error as Box<dyn std::error::Error>)?,
        None => Session::default(),
    };
    // A window shows its own colour until its page has painted.
    let mut context = tauri::generate_context!();
    // Before anything opens a folder that is named after the identifier.
    #[cfg(not(target_os = "android"))]
    {
        let places: Vec<_> = [dirs::data_dir(), dirs::data_local_dir()]
            .into_iter()
            .flatten()
            .collect();
        let identifier = former_id::take_over(&places, &context.config().identifier);
        context.config_mut().identifier = identifier;
    }
    let canvas = pkm_vault_fs::app_config_dir()
        .and_then(|dir| fs::read_to_string(dir.join(CANVAS_FILE)).ok())
        .and_then(|text| canvas_color(&text));
    for window in &mut context.config_mut().app.windows {
        window.background_color = canvas.or(window.background_color);
    }
    with_commands(with_updater(with_plugins(tauri::Builder::default())))
        .manage(session)
        .on_window_event(|window, event| {
            // A file dropped from the system (T5b): forward the paths and
            // the drop position (CSS pixels in the webview) as a
            // `pkm-file-drop` event; the webview then decides note vs.
            // explorer from what is under the cursor and imports through
            // `import_paths`, which reads the bytes natively.
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }) =
                event
            {
                use tauri::Emitter;
                // GTK already counts in the page's pixels, whatever the scale.
                let factor = if cfg!(target_os = "linux") {
                    1.0
                } else {
                    window.scale_factor().unwrap_or(1.0)
                };
                let payload = serde_json::json!({
                    "paths": paths.iter().map(|p| p.display().to_string()).collect::<Vec<_>>(),
                    "x": position.x / factor,
                    "y": position.y / factor,
                });
                let _ = window.emit("pkm-file-drop", payload);
            }
        })
        .setup(|app| {
            use tauri::Manager;
            // The title strip draws its own window controls on desktop. If
            // the window manager refuses borderless mode it keeps its native
            // chrome, so the UI must not draw a second strip: `platform_info`
            // reports the decision before the webview renders. Mobile windows
            // have no `set_decorations`, so this must not compile there.
            #[cfg(not(mobile))]
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(target_os = "linux")]
                frame_rate::follow_screen(&window);
                #[cfg(target_os = "linux")]
                frame_rate::page_is_the_background(&window);
                // Test-only refusal switch for the desktop window harness.
                // Debug builds can simulate a refusing WM; release builds do
                // not read it, so it is never a user option.
                #[cfg(debug_assertions)]
                let forced_refusal = env::var_os("PKM_TEST_FORCE_DECORATIONS_REFUSAL").is_some();
                #[cfg(not(debug_assertions))]
                let forced_refusal = false;
                let decorations = if forced_refusal {
                    Err(())
                } else {
                    window.set_decorations(false).map_err(|_| {
                        log_line!("window: borderless mode refused; using native window chrome");
                    })
                };
                let chrome = window_chrome_after(decorations);
                NATIVE_WINDOW_CHROME.store(
                    chrome == WindowChrome::Native,
                    std::sync::atomic::Ordering::SeqCst,
                );
            }
            // Known vaults live in app config beside the vault profiles
            // (shared with MCP); tests point it elsewhere.
            let dir = match pkm_vault_fs::app_config_dir() {
                Some(dir) => dir,
                None => app.path().app_config_dir()?,
            };
            let data = app.path().app_data_dir()?;
            panic_log::install(&data);
            updates::start(app.handle(), &dir);
            app.manage(AppConfig {
                registry: Registry::new(dir.clone()),
                dir,
                data,
            });
            backups::start(app.handle());
            Ok(())
        })
        .build(context)?
        .run(|app, event| {
            // The process ends without dropping the session: an agent's
            // program must not go on working with nobody to answer to.
            if matches!(event, tauri::RunEvent::Exit) {
                ai::stop(app);
                use tauri::Manager;
                if let Some(open) = app.state::<Session>().get() {
                    open.vault.save_index();
                }
            }
        });
    Ok(())
}

/// Opens the vault at `path` with its profile and, when writing is allowed,
/// the test session state and audit log from the environment.
fn open_vault_at(
    path: &std::path::Path,
    allow_write: bool,
    profile: Option<&std::path::Path>,
    app_data: Option<&std::path::Path>,
    vault_id: &str,
) -> Result<(Vault, Option<Arc<pkm_vault_fs::FileAuditLog>>), AnyError> {
    shared_files::check(path)?;
    let session_state = |name| env::var_os(name).filter(|_| allow_write).map(PathBuf::from);
    let recovery = session_state("PKM_TEST_RECOVERY_STATE");
    let mut vault = if let Some(state) = session_state("PKM_BATCH_STATE") {
        // Harness state is shared with MCP on the desktop; it stays explicit.
        Vault::open_session(path.to_path_buf(), Some(state), recovery)?
    } else if recovery.is_some() {
        Vault::open_session(path.to_path_buf(), None, recovery)?
    } else if allow_write {
        // Both entry points use this path: the journal is in the app's
        // private data, keyed by the vault id, never inside the vault.
        match app_data {
            Some(data) => pkm_vault_fs::open_app_vault(path, data, vault_id)?,
            None => Vault::open(path.to_path_buf())?,
        }
    } else {
        Vault::open(path.to_path_buf())?
    };
    if allow_write {
        vault.recover_folder_operations()?;
        vault.recover_object_operations()?;
    }
    if allow_write && let Some(data) = app_data {
        // The same open path serves desktop and Android; the private store is
        // always outside the vault, keyed by this vault's id.
        vault.set_snapshot_root(pkm_vault_fs::snapshot_root(data, vault_id))?;
    }
    // The vault profile lives in app config, outside the vault, shared with MCP.
    if let Some(profile) = pkm_vault_fs::find_profile(path, profile)? {
        log_line!(
            "pkm-desktop: vault profile {}",
            pkm_vault_fs::profile_hash(&profile)
        );
        vault.set_profile(profile);
    }
    let mut audit_log = None;
    if let Some(log) = session_state("PKM_AUDIT_LOG") {
        let log = Arc::new(pkm_vault_fs::FileAuditLog::open(log, path)?);
        let client = env::var("PKM_CLIENT_ID").unwrap_or_else(|_| "desktop".into());
        log_line!("pkm-desktop: recording writes in {}", log.path().display());
        vault.set_audit(log.clone(), &client, &pkm_vault_fs::vault_id(path));
        audit_log = Some(log);
    }
    Ok((vault, audit_log))
}

/// Search for an opened vault: names and words at once, meaning when the
/// model is on this device. Neither delays the opening. What search reads is
/// kept in `index`, so that the next start reads changed notes only.
fn finish_vault(
    vault: Vault,
    path: &std::path::Path,
    index: Option<&std::path::Path>,
) -> Arc<Vault> {
    if let Some(index) = index
        && let Err(error) = vault.keep_index(index)
    {
        log_line!("pkm-desktop: the search index stays in memory: {error}");
    }
    let vault = Arc::new(vault);
    search_model::SHARED.attach(&vault, path);
    read_in_background(&vault);
    vault
}

/// Has search read every note, and looks after its index then.
fn read_in_background(vault: &Arc<Vault>) {
    /// The first minutes of a vault belong to its user.
    const BEFORE_CHECK: std::time::Duration = std::time::Duration::from_secs(120);
    let reading = Arc::downgrade(vault);
    std::thread::spawn(move || {
        while let Some(vault) = reading.upgrade() {
            match vault.read_ahead_for(SEARCH_BUDGET) {
                Ok(Some(_)) => drop(vault),
                _ => {
                    vault.save_index();
                    break;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        std::thread::sleep(BEFORE_CHECK);
        if let Some(vault) = reading.upgrade() {
            // Nobody else has it any more: it is closed.
            let closed = || Arc::strong_count(&vault) == 1;
            if let Err(error) = vault.check_index(&closed) {
                log_line!("pkm-desktop: the search index was not checked: {error}");
            }
        }
    });
}

/// The search index on this device, for Settings.
#[derive(serde::Serialize)]
struct IndexStatus {
    /// Its size on the disk.
    bytes: u64,
    /// How far reading the notes is; none when all are read.
    reading: Option<pkm_vault_fs::Reading>,
}

/// None when the index is in memory.
#[tauri::command]
async fn search_index_status(
    session: tauri::State<'_, Session>,
) -> Result<Option<IndexStatus>, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || index_status(&vault)).await
}

fn index_status(vault: &Vault) -> Result<Option<IndexStatus>, VaultError> {
    let Some(dir) = vault.index_dir() else {
        return Ok(None);
    };
    Ok(Some(IndexStatus {
        bytes: pkm_vault_fs::index_size(&dir)?,
        reading: vault.index_reading(),
    }))
}

/// Deletes the search index and builds it again in the background.
#[tauri::command]
async fn search_index_rebuild(session: tauri::State<'_, Session>) -> Result<(), CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || rebuild_index(&vault)).await
}

fn rebuild_index(vault: &Arc<Vault>) -> Result<(), VaultError> {
    vault.rebuild_index()?;
    // The names at once, so that what is shown next says how much is left.
    vault.read_ahead_for(std::time::Duration::ZERO)?;
    read_in_background(vault);
    Ok(())
}

/// The plugins every build registers, desktop and Android alike: the kit
/// save calls the dialog and file plugins on both, so a list kept per
/// platform drifts (December 10: Android lacked the dialog plugin and the
/// kit save panicked).
fn with_plugins<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
}

/// The page cannot reach this plugin's own commands: no capability names them.
fn with_updater(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder.plugin(tauri_plugin_updater::Builder::new().build())
}

/// Mobile entry point: like the desktop without a vault named on the command
/// line, it starts on the welcome screen. Vaults live in the app's private
/// storage (`<app data>/vaults/<name>`) because Android folder picking is not
/// wired up yet; the app still writes them (test-write mode).
#[cfg(mobile)]
#[tauri::mobile_entry_point]
pub fn run_mobile() {
    with_commands(with_updater(with_plugins(tauri::Builder::default())))
        .setup(|app| {
            use tauri::Manager;
            // Android has no HOME/XDG, so point the shared profile and
            // configuration lookup at the app's private folder before any
            // command or vault opens.
            let dir = app.path().app_config_dir()?;
            let data = app.path().app_data_dir()?;
            panic_log::install(&data);
            let canvas = fs::read_to_string(dir.join(CANVAS_FILE)).ok();
            if let Some(window) = app.get_webview_window("main") {
                let webview: &tauri::Webview = window.as_ref();
                let _ = webview.set_background_color(canvas.and_then(|text| canvas_color(&text)));
            }
            // SAFETY: this runs in setup, before any command or vault opens;
            // the value is process-wide and only read by this app.
            unsafe {
                std::env::set_var("PKM_CONFIG_DIR", &dir);
                // The search model and its vectors: private, and outside
                // every vault, like on the desktop.
                std::env::set_var("PKM_MODEL_CACHE", data.join("models"));
                std::env::set_var("PKM_INDEX_CACHE", data.join("search-index"));
            }
            let config = dir.clone();
            // A vault whose deletion the system cut short.
            if let Err(error) = pkm_vault_fs::finish_removals(&data) {
                log_line!("pkm-mobile: a deleted vault is still there in part: {error}");
            }
            app.manage(AppConfig {
                registry: Registry::new(dir.clone()),
                dir,
                data,
            });
            app.manage(Session::default());
            background_sync::install(app.handle(), &config);
            updates::start(app.handle(), &config);
            backups::start(app.handle());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the mobile app failed to start");
}

#[cfg(test)]
mod canvas_tests {
    use super::canvas_color;

    #[test]
    fn a_kept_canvas_colour_is_read_and_anything_else_is_not() {
        assert_eq!(
            canvas_color("#13181C\n").map(|color| (color.0, color.1, color.2, color.3)),
            Some((0x13, 0x18, 0x1c, 255))
        );
        for text in ["", "13181C", "#13181", "#13181CFF", "#gggggg", "#+3181C"] {
            assert!(canvas_color(text).is_none(), "{text}");
        }
    }
}

#[cfg(test)]
mod plugin_tests {
    /// Both entry points take their plugins from one list.
    #[test]
    fn desktop_and_mobile_register_the_same_plugins() {
        let source = include_str!("lib.rs");
        for entry in ["pub fn run_mobile() {", "pub fn run_desktop() ->"] {
            let body = source.split(entry).nth(1).expect("entry point");
            let start: String = body.chars().take(1800).collect();
            assert!(
                start.contains("with_plugins(tauri::Builder::default())"),
                "{entry} must register plugins through with_plugins"
            );
        }
    }
}

#[cfg(test)]
mod search_index_tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn read_all(vault: &Vault) {
        let started = Instant::now();
        while vault.index_reading().is_some() || index_status(vault).unwrap().unwrap().bytes == 0 {
            assert!(started.elapsed() < Duration::from_secs(30), "never read");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// Kept beside the notes' snapshots, in the app's own folder; "Rebuild"
    /// makes it again; removing the notebook deletes it and no note.
    #[test]
    fn removing_a_notebook_deletes_its_search_index() {
        let folder = tempfile::tempdir().unwrap();
        let data = folder.path().join("data");
        let notes = folder.path().join("Notes");
        std::fs::create_dir_all(&data).unwrap();
        std::fs::create_dir(&notes).unwrap();
        std::fs::write(notes.join("a.md"), "glacier\n").unwrap();
        let registry = Registry::new(data.clone());
        let known = registry
            .remember(&notes, "Notes", VaultKind::External)
            .unwrap();
        let other = pkm_vault_fs::index_root(&data, "another");
        std::fs::create_dir_all(&other).unwrap();

        let index = pkm_vault_fs::index_root(&data, &known.id);
        assert!(index.starts_with(&data));
        let vault = finish_vault(Vault::open(&notes).unwrap(), &notes, Some(&index));
        read_all(&vault);
        assert_eq!(index_status(&vault).unwrap().unwrap().reading, None);
        rebuild_index(&vault).unwrap();
        read_all(&vault);
        let found = vault
            .find_notes(
                &FindRequest {
                    query: "glacier".into(),
                    ..Default::default()
                },
                SEARCH_BUDGET,
            )
            .unwrap();
        assert_eq!(found.page.total, 1);
        vault.save_index();
        drop(vault);

        assert!(index.is_dir());
        assert!(forget(&registry, &data, &notes).is_ok());
        assert!(!index.exists(), "the index is left");
        assert!(registry.list().is_empty());
        assert_eq!(
            std::fs::read_to_string(notes.join("a.md")).unwrap(),
            "glacier\n"
        );
        assert!(other.is_dir(), "another notebook's index is gone");
    }
}

#[cfg(test)]
mod closed_stderr_tests {
    use super::*;
    use std::process::{Command, Stdio};

    const VAULT: &str = "PKM_CLOSED_STDERR_VAULT";

    /// Child side of the test below: opens a vault the way `switch_to`
    /// does, with stderr a pipe that has no reader.
    #[test]
    #[ignore = "run as a child by opening_a_vault_survives_a_closed_stderr"]
    fn open_with_closed_stderr_child() {
        let Some(path) = env::var_os(VAULT).map(PathBuf::from) else {
            return;
        };
        let (vault, _audit) =
            open_vault_at(&path, false, None, None, "closed-stderr").expect("the vault opens");
        let vault = finish_vault(vault, &path, None);
        assert!(vault.read_note("Hello.md").is_ok());
    }

    /// Started from a desktop launcher whose reader went away, every status
    /// line used to panic the open (`eprintln!` on a broken pipe), so no
    /// vault could be opened or created (December 12, nightly 680828f).
    #[test]
    fn opening_a_vault_survives_a_closed_stderr() {
        let vault = tempfile::tempdir().unwrap();
        std::fs::write(vault.path().join("Hello.md"), "# Hello\n").unwrap();
        let profiles = tempfile::tempdir().unwrap();
        // A saved profile (the user's was para, 1, 2) logs one more line.
        let profile = pkm_profile::Profile {
            preset: pkm_profile::Preset::Para,
            nesting: 1,
            structure: 2,
            custom_types: Vec::new(),
        };
        std::fs::write(
            profiles
                .path()
                .join(format!("{}.json", pkm_vault_fs::vault_id(vault.path()))),
            serde_json::to_vec(&profile).unwrap(),
        )
        .unwrap();
        let (reader, writer) = std::io::pipe().unwrap();
        drop(reader);
        let status = Command::new(env::current_exe().unwrap())
            .args([
                "--exact",
                "closed_stderr_tests::open_with_closed_stderr_child",
                "--ignored",
                "--nocapture",
                "--test-threads=1",
            ])
            .env(VAULT, vault.path())
            .env("PKM_PROFILE_DIR", profiles.path())
            .stdout(Stdio::null())
            .stderr(writer)
            .status()
            .unwrap();
        assert!(status.success(), "the open panicked: {status}");
    }

    /// Status lines go through `log_line!`, never the printing macros that
    /// panic on a closed pipe.
    #[test]
    fn the_desktop_crate_never_uses_the_panicking_print_macros() {
        let sources = [
            ("lib.rs", include_str!("lib.rs")),
            ("main.rs", include_str!("main.rs")),
            ("panic_log.rs", include_str!("panic_log.rs")),
            ("attachments.rs", include_str!("attachments.rs")),
            ("captures.rs", include_str!("captures.rs")),
            ("drafts.rs", include_str!("drafts.rs")),
            ("durable_file.rs", include_str!("durable_file.rs")),
            ("secret_store.rs", include_str!("secret_store.rs")),
            ("sync_setup.rs", include_str!("sync_setup.rs")),
            ("vaults.rs", include_str!("vaults.rs")),
        ];
        let banned = [["epr", "intln!("].concat(), ["pr", "intln!("].concat()];
        for (name, source) in sources {
            for (number, line) in source.lines().enumerate() {
                for macro_call in &banned {
                    assert!(
                        !line.contains(macro_call.as_str()),
                        "{name}:{}: use log_line! instead of {macro_call}",
                        number + 1
                    );
                }
            }
        }
    }
}

#[cfg(test)]
mod many_answer_tests {
    use super::*;

    /// What `Answer` in the UI's host.ts reads: a change that the disk did not
    /// confirm still carries what Undo needs.
    #[test]
    fn a_link_that_allows_several_keeps_that() {
        let asked = serde_json::json!({"name": "Meeting", "properties": [
            {"key": "attendees", "kind": "link", "target": "Person", "many": true},
            {"key": "project", "kind": "link", "target": "Project"},
        ]});
        let made = super::type_kind_from_request(&asked).unwrap_or_else(|_| panic!("refused"));
        let many: Vec<bool> = made
            .properties
            .iter()
            .map(|property| property.many)
            .collect();
        assert_eq!(many, [true, false]);
    }

    #[test]
    fn an_unconfirmed_change_is_an_answer_with_what_was_done() {
        let json = |answer: Result<pkm_vault_fs::Written<&str>, VaultError>| {
            serde_json::to_value(Answer::from(answer)).unwrap()
        };
        let written = |unconfirmed| pkm_vault_fs::Written {
            done: ".trash/A.md",
            unconfirmed,
        };
        assert_eq!(
            json(Ok(written(false))),
            serde_json::json!({ "done": ".trash/A.md" })
        );
        assert_eq!(
            json(Ok(written(true))),
            serde_json::json!({ "done": ".trash/A.md", "unconfirmed": true })
        );
        let refused = json(Err(VaultError::InvalidNotePath));
        assert_eq!(refused["problem"]["code"], "invalid_note_path");
        assert_eq!(refused.get("done"), None);
    }
}

/// Renders a template note from a type name and `[key, kind]` fields.
#[tauri::command]
fn template_from_fields(
    type_name: String,
    properties: Vec<(String, String)>,
) -> Result<String, String> {
    let mut fields = Vec::with_capacity(properties.len());
    for (key, kind) in properties {
        let kind = match kind.as_str() {
            "text" => pkm_objects::PropertyKind::Text,
            "number" => pkm_objects::PropertyKind::Number,
            "date" => pkm_objects::PropertyKind::Date,
            "checkbox" => pkm_objects::PropertyKind::Checkbox,
            "list" => pkm_objects::PropertyKind::List,
            "link" => pkm_objects::PropertyKind::Link,
            other => return Err(format!("unknown property kind: {other}")),
        };
        fields.push((key, kind));
    }
    Ok(pkm_objects::template_from_fields(&type_name, &fields))
}
