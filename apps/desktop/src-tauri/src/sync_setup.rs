//! Serverless sync set up from Settings → Sync, without settings files:
//! the first device creates the group (with its recovery kit), a member
//! adds a device by showing a code, and a new device joins by typing it.
//!
//! Each vault in the app's list keeps its sync files in app configuration,
//! outside the vault: `vaults/<vault id>/mesh.json` (where to listen,
//! discovery) and `vaults/<vault id>/mesh/` (the device's private state).
//! The mesh starts when such a vault opens and both exist. The recovery
//! kit's words live only in memory until the group exists, and go only to
//! the screen or a private file the user picks: never to logs, status, or
//! app configuration.

use std::{
    env,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};

use pkm_mesh_native::{
    config::MeshConfig,
    service::MeshService,
    setup::{self, JoinError, KitDraft, PairingHost, PairingStatus},
    state::MeshState,
};
use pkm_vault_fs::{FileAuditLog, Vault};
use serde::Serialize;

use crate::{CommandError, Open, Session, failed};

/// How long a pairing window stays open.
const PAIRING_LIFETIME: Duration = Duration::from_secs(10 * 60);
/// How long the newcomer listens for pairing windows.
const FIND_WAIT: Duration = Duration::from_secs(3);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// A running mesh for the open vault, and its pairing window, if open.
pub struct MeshRun {
    pub service: Arc<MeshService>,
    /// Seconds between rounds (the device map's idea of "recently").
    pub interval: u64,
    /// Where pairing listens and announces (from the vault's settings).
    listen_host: String,
    announce: Option<SocketAddr>,
    pairing: Mutex<Option<Arc<PairingHost>>>,
}

impl MeshRun {
    /// Ends a pairing window and the service; returns once both released
    /// the device.
    pub fn stop(&self) {
        if let Some(pairing) = lock(&self.pairing).take() {
            pairing.cancel();
        }
        self.service.stop();
    }
}

/// Setup in progress for the open vault.
#[derive(Default)]
pub struct Setup {
    /// The recovery kit shown on screen, until the group exists.
    kit: Option<KitDraft>,
    /// Whether the kit was saved to a file (else the user re-types words).
    saved: bool,
    /// Why the vault's mesh did not start when it opened.
    pub problem: Option<String>,
    /// A group is being created or joined (joining waits minutes for the
    /// other device's approval, so the lock is not held meanwhile).
    busy: bool,
}

/// Marks setup busy for the open vault until dropped; refuses when it
/// already is, or when setup is no longer offered.
struct Busy<'a> {
    open: &'a Open,
}

impl<'a> Busy<'a> {
    fn begin(open: &'a Open) -> Result<Self, CommandError> {
        let mut setup = lock(&open.setup);
        if setup.busy {
            return Err(failed(
                "setup_busy",
                "Sync is being set up for this vault already.",
            ));
        }
        // Checked under the lock, so two requests cannot both pass.
        refuse_setup(open)?;
        setup.busy = true;
        Ok(Self { open })
    }
}

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        lock(&self.open.setup).busy = false;
    }
}

/// The vault's sync files in app configuration.
pub struct SyncFiles {
    dir: PathBuf,
}

impl SyncFiles {
    /// `vaults/<id>` in the app's configuration folder.
    pub fn for_vault(config_dir: &Path, id: &str) -> Self {
        Self {
            dir: config_dir.join("vaults").join(id),
        }
    }

    fn settings(&self) -> PathBuf {
        self.dir.join("mesh.json")
    }

    fn state(&self) -> PathBuf {
        self.dir.join("mesh")
    }

    /// Whether this vault already has a device of a group.
    fn has_device(&self) -> bool {
        MeshState::exists(&self.state())
    }
}

/// The settings the app writes for a vault. Tests narrow them:
/// `PKM_TEST_MESH_HOST` (listen host, for example `127.0.0.1`) and
/// `PKM_TEST_MESH_DISCOVERY` (a UDP port, with announcements to that port
/// on the same host, or `off`).
fn app_settings() -> MeshConfig {
    let mut config = MeshConfig::for_app();
    let host = env::var("PKM_TEST_MESH_HOST").ok();
    if let Some(host) = &host {
        config.listen = format!("{host}:0");
    }
    match env::var("PKM_TEST_MESH_DISCOVERY").ok().as_deref() {
        Some("off") => config.discover = None,
        Some(port) => {
            if let Ok(port) = port.parse::<u16>() {
                config.discover = Some(port);
                if let Some(Ok(ip)) = host.as_deref().map(str::parse::<std::net::IpAddr>) {
                    config.announce = Some(SocketAddr::new(ip, port));
                }
            }
        }
        None => {}
    }
    config
}

/// The host part of a `HOST:PORT` listen setting.
fn listen_host(listen: &str) -> String {
    match listen.parse::<SocketAddr>() {
        Ok(address) => address.ip().to_string(),
        Err(_) => listen
            .rsplit_once(':')
            .map_or(listen, |(host, _)| host)
            .to_owned(),
    }
}

/// Starts the mesh on `state` for the open vault: every file, outside any
/// scope, audited as the mesh's writes.
pub fn start_mesh(
    vault: &Vault,
    path: &Path,
    audit: Option<&Arc<FileAuditLog>>,
    config: &MeshConfig,
    state: MeshState,
) -> Result<Arc<MeshRun>, String> {
    let mut replica = vault.view().map_err(|error| error.to_string())?;
    replica
        .set_scopes(None, None)
        .map_err(|error| error.to_string())?;
    if let Some(log) = audit {
        replica.set_audit(log.clone(), "mesh", &pkm_vault_fs::vault_id(path));
    }
    let service = MeshService::start(
        state,
        replica,
        config.settings(),
        Box::new(|message| eprintln!("pkm-desktop: mesh: {message}")),
    )?;
    eprintln!(
        "pkm-desktop: serverless sync, listening on {}",
        service.listening()
    );
    service.spawn();
    let announce = config.discover.map(|port| {
        config
            .announce
            .unwrap_or_else(|| SocketAddr::from(([255, 255, 255, 255], port)))
    });
    Ok(Arc::new(MeshRun {
        service,
        interval: config.interval,
        listen_host: listen_host(&config.listen),
        announce,
        pairing: Mutex::new(None),
    }))
}

/// Starts the vault's mesh when it has one (called when a listed vault
/// opens). A vault whose settings went missing gets them again; a failure
/// is kept for Settings → Sync and the vault opens without sync.
pub fn autostart(open: &Open) {
    let (Some(files), true) = (&open.sync_files, open.allow_write) else {
        return;
    };
    if !files.has_device() {
        return;
    }
    let started = (|| {
        let config = match MeshConfig::load(&files.settings()) {
            Ok(config) => config,
            Err(_) => {
                // The device exists but its settings do not (a crash
                // between the two): write them again.
                app_settings()
                    .save(&files.settings())
                    .map_err(|error| format!("The sync settings could not be saved: {error}"))?;
                MeshConfig::load(&files.settings())?
            }
        };
        let state = MeshState::open(&config.state).map_err(|error| error.to_string())?;
        start_mesh(&open.vault, &open.path, open.audit.as_ref(), &config, state)
    })();
    match started {
        Ok(run) => open.set_mesh(run),
        Err(message) => {
            eprintln!("pkm-desktop: mesh did not start: {message}");
            lock(&open.setup).problem = Some(message);
        }
    }
}

/// What Settings → Sync offers for the open vault.
#[derive(Serialize)]
pub struct SetupState {
    /// `off`, `mesh` (between devices), or `server`.
    mode: &'static str,
    /// Whether sync can be set up here; `reason` says why not.
    can_set_up: bool,
    reason: Option<String>,
    suggested_name: String,
    /// Why the vault's sync did not start, if it did not.
    problem: Option<String>,
}

/// Why setup is not offered for the open vault, if it is not.
fn not_offered(open: &Open) -> Option<String> {
    if open.sync.is_some() {
        return Some("This vault syncs with a server.".into());
    }
    if open.mesh().is_some() {
        return Some("This vault already syncs with your devices.".into());
    }
    if !open.allow_write {
        return Some("Sync writes what your other devices change, so it needs a vault this app can edit. A folder from another app opens read-only.".into());
    }
    if open.sync_files.is_none() {
        return Some(
            "This vault was opened from the command line; sync for it is set up there.".into(),
        );
    }
    None
}

fn refuse_setup(open: &Open) -> Result<&SyncFiles, CommandError> {
    if let Some(reason) = not_offered(open) {
        return Err(failed("sync_unavailable", reason));
    }
    let files = open.sync_files.as_ref().expect("checked by not_offered");
    if files.has_device() {
        return Err(failed(
            "sync_exists",
            "This vault already has a device in a group. Reopen the vault to start syncing.",
        ));
    }
    Ok(files)
}

#[tauri::command]
pub fn sync_setup_state(session: tauri::State<'_, Session>) -> Result<SetupState, CommandError> {
    let open = session.current()?;
    let reason = not_offered(&open);
    Ok(SetupState {
        mode: if open.sync.is_some() {
            "server"
        } else if open.mesh().is_some() {
            "mesh"
        } else {
            "off"
        },
        can_set_up: reason.is_none(),
        reason,
        suggested_name: setup::suggested_device_name(),
        problem: lock(&open.setup).problem.clone(),
    })
}

/// The recovery kit for a new group, shown on screen.
#[derive(Serialize)]
pub struct KitView {
    words: Vec<&'static str>,
    /// Positions (from 1) the user re-types when the kit is not saved.
    challenge: [usize; 3],
}

/// Makes a new recovery kit for a group to be created (replacing one not
/// yet used).
#[tauri::command]
pub fn mesh_new_kit(session: tauri::State<'_, Session>) -> Result<KitView, CommandError> {
    let open = session.current()?;
    refuse_setup(&open)?;
    let kit = KitDraft::new();
    let view = KitView {
        words: kit.words(),
        challenge: kit.challenge().map(|position| position + 1),
    };
    let mut setup = lock(&open.setup);
    setup.kit = Some(kit);
    setup.saved = false;
    Ok(view)
}

/// Saves the recovery kit to a new file the user picks (private to the
/// user); `false` when the picker was cancelled. Tests answer the picker
/// through `PKM_TEST_SAVE_FILE`.
#[tauri::command]
pub async fn mesh_save_kit(
    app: tauri::AppHandle,
    session: tauri::State<'_, Session>,
) -> Result<bool, CommandError> {
    let open = session.current()?;
    refuse_setup(&open)?;
    if lock(&open.setup).kit.is_none() {
        return Err(failed(
            "no_kit",
            "Start again: there is no recovery kit to save.",
        ));
    }
    let file = match env::var_os("PKM_TEST_SAVE_FILE") {
        Some(file) => Some(PathBuf::from(file)),
        None => {
            use tauri_plugin_dialog::DialogExt;
            let (sender, receiver) = std::sync::mpsc::channel();
            app.dialog()
                .file()
                .set_title("Save the recovery kit")
                .set_file_name("Rust PKM recovery kit.txt")
                .save_file(move |file| {
                    let _ = sender.send(file.and_then(|file| file.into_path().ok()));
                });
            tauri::async_runtime::spawn_blocking(move || receiver.recv().ok().flatten())
                .await
                .map_err(|error| failed("worker_failed", error.to_string()))?
        }
    };
    let Some(file) = file else {
        return Ok(false);
    };
    let mut setup = lock(&open.setup);
    let kit = setup
        .kit
        .as_ref()
        .ok_or_else(|| failed("no_kit", "Start again: there is no recovery kit to save."))?;
    kit.save(&file).map_err(|error| {
        failed(
            "kit_not_saved",
            if error.kind() == std::io::ErrorKind::AlreadyExists {
                "That file already exists. Save the kit as a new file.".to_owned()
            } else {
                format!("The recovery kit could not be saved: {error}")
            },
        )
    })?;
    setup.saved = true;
    Ok(true)
}

/// Creates the group with this device as its first member, once the kit
/// is saved or `answers` repeat the words it asked for, and starts syncing.
#[tauri::command]
pub async fn mesh_create_group(
    session: tauri::State<'_, Session>,
    name: String,
    answers: Option<Vec<String>>,
) -> Result<(), CommandError> {
    let open = session.current()?;
    let name = checked_name(&name)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _busy = Busy::begin(&open)?;
        let files = refuse_setup(&open)?;
        let mut setup = lock(&open.setup);
        let kit = setup.kit.as_ref().ok_or_else(|| {
            failed(
                "no_kit",
                "Start again: there is no recovery kit for this group.",
            )
        })?;
        let confirmed = setup.saved || answers.is_some_and(|answers| kit.confirms(&answers));
        if !confirmed {
            return Err(failed(
                "kit_not_confirmed",
                "Those words do not match the recovery kit. Check them and try again.",
            ));
        }
        let config = app_settings();
        config.save(&files.settings()).map_err(|error| {
            failed(
                "config_failed",
                format!("The sync settings could not be saved: {error}"),
            )
        })?;
        let config =
            MeshConfig::load(&files.settings()).map_err(|error| failed("config_failed", error))?;
        let state = kit.create_group(&config.state, &name).map_err(|error| {
            failed(
                "group_failed",
                format!("The device group could not be created: {error}"),
            )
        })?;
        // The words are no longer needed by the app.
        setup.kit = None;
        setup.saved = false;
        setup.problem = None;
        drop(setup);
        start_now(&open, &config, state)
    })
    .await
    .map_err(|error| failed("worker_failed", error.to_string()))?
}

/// Starts the mesh for a group just created or joined; a failure is kept
/// for Settings → Sync (the next open tries again).
fn start_now(open: &Open, config: &MeshConfig, state: MeshState) -> Result<(), CommandError> {
    match start_mesh(&open.vault, &open.path, open.audit.as_ref(), config, state) {
        Ok(run) => {
            open.set_mesh(run);
            Ok(())
        }
        Err(message) => {
            let message = format!("Sync could not start: {message}");
            lock(&open.setup).problem = Some(message.clone());
            Err(failed("sync_failed", message))
        }
    }
}

/// Forgets a recovery kit not used (the user went back).
#[tauri::command]
pub fn mesh_discard_kit(session: tauri::State<'_, Session>) -> Result<(), CommandError> {
    let open = session.current()?;
    let mut setup = lock(&open.setup);
    setup.kit = None;
    setup.saved = false;
    Ok(())
}

fn checked_name(name: &str) -> Result<String, CommandError> {
    let name = name.trim();
    if name.is_empty()
        || name.len() > pkm_mesh::pairing::MAX_NAME
        || name.chars().any(char::is_control)
    {
        return Err(failed(
            "invalid_name",
            format!(
                "Name this device with 1 to {} characters.",
                pkm_mesh::pairing::MAX_NAME
            ),
        ));
    }
    Ok(name.to_owned())
}

fn running(open: &Open) -> Result<Arc<MeshRun>, CommandError> {
    open.mesh()
        .ok_or_else(|| failed("sync_off", "Set up sync between your devices first."))
}

/// Opens a pairing window (ending one still open) and returns its code.
#[tauri::command]
pub fn mesh_add_device(session: tauri::State<'_, Session>) -> Result<PairingStatus, CommandError> {
    let open = session.current()?;
    let run = running(&open)?;
    let mut pairing = lock(&run.pairing);
    if let Some(previous) = pairing.take() {
        previous.cancel();
    }
    let host = PairingHost::open(
        Arc::clone(&run.service),
        &run.listen_host,
        run.announce,
        PAIRING_LIFETIME,
    )
    .map_err(|error| {
        failed(
            "pairing_failed",
            format!("This device could not wait for the new one: {error}"),
        )
    })?;
    let status = host.status();
    *pairing = Some(host);
    Ok(status)
}

/// The pairing window's status, or `None` when none was opened.
#[tauri::command]
pub fn mesh_pairing(session: tauri::State<'_, Session>) -> Option<PairingStatus> {
    let run = session.get()?.mesh()?;
    let pairing = lock(&run.pairing);
    pairing.as_ref().map(|host| host.status())
}

#[tauri::command]
pub fn mesh_pairing_answer(
    session: tauri::State<'_, Session>,
    approve: bool,
) -> Result<(), CommandError> {
    let open = session.current()?;
    let run = running(&open)?;
    if let Some(host) = lock(&run.pairing).as_ref() {
        host.answer(approve);
    }
    Ok(())
}

/// Ends the pairing window, if open.
#[tauri::command]
pub async fn mesh_pairing_cancel(session: tauri::State<'_, Session>) -> Result<(), CommandError> {
    let Some(run) = session.get().and_then(|open| open.mesh()) else {
        return Ok(());
    };
    let host = lock(&run.pairing).take();
    if let Some(host) = host {
        tauri::async_runtime::spawn_blocking(move || host.cancel())
            .await
            .map_err(|error| failed("worker_failed", error.to_string()))?;
    }
    Ok(())
}

/// Devices on the local network waiting to add this one, as addresses.
#[tauri::command]
pub async fn mesh_find_devices(
    session: tauri::State<'_, Session>,
) -> Result<Vec<String>, CommandError> {
    let open = session.current()?;
    refuse_setup(&open)?;
    let Some(port) = app_settings().discover else {
        return Ok(Vec::new());
    };
    let found = tauri::async_runtime::spawn_blocking(move || setup::find_pairing(port, FIND_WAIT))
        .await
        .map_err(|error| failed("worker_failed", error.to_string()))?
        .map_err(|error| {
            failed(
                "find_failed",
                format!("This device could not listen on the local network: {error}"),
            )
        })?;
    Ok(found.iter().map(ToString::to_string).collect())
}

/// Joins the group of the device at `address` with the code it shows,
/// syncs the vault with it, and keeps syncing.
#[tauri::command]
pub async fn mesh_join(
    session: tauri::State<'_, Session>,
    address: String,
    code: String,
    name: String,
) -> Result<(), CommandError> {
    let open = session.current()?;
    let name = checked_name(&name)?;
    let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if code.len() != 6 || !code.chars().all(|c| c.is_ascii_digit()) {
        return Err(failed(
            "invalid_code",
            "Type the six digits your other device shows.",
        ));
    }
    let address = address.trim().to_owned();
    if address.is_empty() {
        return Err(failed(
            "no_address",
            "Choose your other device, or type its address.",
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _busy = Busy::begin(&open)?;
        let files = refuse_setup(&open)?;
        let config = app_settings();
        let mut replica = open.vault.view().map_err(CommandError::from)?;
        replica.set_scopes(None, None).map_err(CommandError::from)?;
        if let Some(log) = &open.audit {
            replica.set_audit(log.clone(), "mesh", &pkm_vault_fs::vault_id(&open.path));
        }
        let state = setup::join_group(&files.state(), &replica, &address, &code, &name).map_err(
            |error| {
                let code = match error {
                    JoinError::Unreachable(_) => "unreachable",
                    JoinError::WrongCode => "wrong_code",
                    JoinError::Declined => "declined",
                    JoinError::Exists => "sync_exists",
                    JoinError::Failed(_) => "join_failed",
                };
                failed(code, error.to_string())
            },
        )?;
        // The device exists now; its settings follow (and are written
        // again on the next open should this fail).
        config.save(&files.settings()).map_err(|error| {
            failed(
                "config_failed",
                format!("The sync settings could not be saved: {error}"),
            )
        })?;
        let config =
            MeshConfig::load(&files.settings()).map_err(|error| failed("config_failed", error))?;
        lock(&open.setup).problem = None;
        start_now(&open, &config, state)
    })
    .await
    .map_err(|error| failed("worker_failed", error.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_listen_host_is_the_part_before_the_port() {
        assert_eq!(listen_host("0.0.0.0:0"), "0.0.0.0");
        assert_eq!(listen_host("127.0.0.1:7420"), "127.0.0.1");
        assert_eq!(listen_host("[::1]:7420"), "::1");
        assert_eq!(listen_host("nas.local:7420"), "nas.local");
    }

    #[test]
    fn a_vaults_sync_files_live_in_app_config_by_id() {
        let files = SyncFiles::for_vault(Path::new("/config"), "abc");
        assert_eq!(files.settings(), Path::new("/config/vaults/abc/mesh.json"));
        assert_eq!(files.state(), Path::new("/config/vaults/abc/mesh"));
        assert!(!files.has_device());
    }

    #[test]
    fn device_names_are_checked() {
        assert_eq!(checked_name("  Laptop ").ok().as_deref(), Some("Laptop"));
        assert!(checked_name(" ").is_err());
        assert!(checked_name("a\u{7}b").is_err());
        assert!(checked_name(&"x".repeat(pkm_mesh::pairing::MAX_NAME + 1)).is_err());
    }
}
