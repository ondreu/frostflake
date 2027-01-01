//! Serverless sync set up from Settings → Sync, without settings files:
//! the first device creates the group (with its recovery kit). Adding
//! devices is in `pairing.rs`.
//!
//! Each vault in the app's list keeps its sync files in app configuration,
//! outside the vault: `vaults/<vault id>/mesh.json` (where to listen,
//! discovery) and `vaults/<vault id>/mesh/` (the device's private state).
//! The mesh starts when such a vault opens and both exist. The link to the
//! user's own relay, when set, is in the state folder too, because it holds
//! the relay's token. The recovery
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

use pkm_mesh::link::{LinkTerms, NotMade};
use pkm_mesh_iroh::{Node, Relay, check_relay};
use pkm_mesh_native::{
    config::MeshConfig,
    internet::{Internet, RelayState},
    pair::PairingHost,
    relay::{KeptRelay, PUBLIC_HOST, RelayChoice, RelayLink},
    service::{AskError, AskedVersion, MeshService, RemoveError},
    setup::{self, KitDraft},
    state::MeshState,
};
use pkm_sync::{DeviceId, VaultId, envelope::VaultKey};
use pkm_sync_native::{
    FileStateStore, SyncConfig, SyncService,
    service::Timing as SyncTiming,
    setup::{
        self as server_setup, DeviceInfo as ServerDeviceInfo, MemberStatus, ServerCredentials,
    },
};
use pkm_vault_fs::{FileAuditLog, Vault};
use serde::{Deserialize, Serialize};

use crate::{CommandError, Open, Session, failed, secret_store, worker_failed};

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
    pub listen_host: String,
    pub announce: Option<SocketAddr>,
    pub pairing: Mutex<Option<Arc<PairingHost>>>,
    /// The device's private folder, where the relay's link is kept.
    state: PathBuf,
    /// The relay in use; `Some(None)` when its saved link is unreadable.
    relay: Mutex<Option<Option<String>>>,
    /// Held while the relay is tested and changed.
    changing_relay: Mutex<()>,
    /// The notebook's lock ([`SyncFiles::lock_way`]), where no window has it.
    _way: Option<std::fs::File>,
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

    /// [`MeshRun::stop`] for somebody who waits: cuts what runs.
    pub fn stop_now(&self) {
        if let Some(pairing) = lock(&self.pairing).take() {
            pairing.cancel();
        }
        self.service.stop_now();
    }

    /// Opens the saved relay unless it is open. False when there is none.
    pub fn open_saved_relay_once(&self) -> bool {
        let _changing = lock(&self.changing_relay);
        if self.service.relay_state().is_none() {
            self.open_saved_relay();
        }
        self.service.relay_state().is_some()
    }

    /// Closes the path beyond the local network until the next
    /// [`MeshRun::open_saved_relay_once`].
    pub fn close_relay(&self) {
        let _changing = lock(&self.changing_relay);
        let _ = self.service.set_internet(None);
    }

    /// Opens the path beyond the local network through the saved relay, if
    /// one is set. Sync on the local network runs either way.
    fn open_saved_relay(&self) {
        let opened = match RelayChoice::load(&self.state) {
            Ok(RelayChoice::Unset | RelayChoice::Off) => return,
            Ok(RelayChoice::On(link)) => {
                *lock(&self.relay) = Some(Some(link.host().to_owned()));
                self.open_relay(&link)
            }
            Err(error) => {
                *lock(&self.relay) = Some(None);
                Err(error.to_string())
            }
        };
        if let Err(error) = opened {
            log_line!("pkm-desktop: mesh: the relay could not be used: {error}");
        }
    }

    /// Goes back to the link on disk after another one could not be used or
    /// saved.
    fn back_to_saved_relay(&self) {
        *lock(&self.relay) = None;
        if let Err(error) = self.service.set_internet(None) {
            log_line!("pkm-desktop: mesh: relay: {error}");
        }
        self.open_saved_relay();
    }

    fn open_relay(&self, link: &RelayLink) -> Result<(), String> {
        let relay = relay(link)?;
        self.service.set_internet(Some(&|key| {
            let node = Node::bind(
                key,
                SocketAddr::from(([0, 0, 0, 0], 0)),
                Some(relay.clone()),
            )
            .map_err(|error| format!("{error:?}"))?;
            Ok(Arc::new(node) as Arc<dyn Internet>)
        }))
    }

    /// What the user chose, for a new device's code. A setting that cannot
    /// be read was a choice, so no relay stands in for it.
    pub fn relay_choice(&self) -> RelayChoice {
        RelayChoice::load(&self.state).unwrap_or(RelayChoice::Off)
    }

    /// Keeps the relay a new device was met on, when the user chose nothing.
    pub fn adopt_relay(&self, link: &RelayLink) {
        let _changing = lock(&self.changing_relay);
        let kept = RelayChoice::adopt(&self.state, link).map_err(|error| error.to_string());
        let opened = match kept {
            Ok(false) => return,
            Ok(true) => self.open_relay(link),
            Err(error) => Err(error),
        };
        if let Err(error) = opened {
            log_line!("pkm-desktop: mesh: relay: {error}");
        }
        *lock(&self.relay) = Some(Some(link.host().to_owned()));
    }

    fn relay_view(&self) -> Option<RelayView> {
        let Some(host) = lock(&self.relay).clone() else {
            return (self.relay_choice() == RelayChoice::Off).then_some(RelayView {
                host: None,
                state: "off",
            });
        };
        let state = match self.service.relay_state() {
            Some(RelayState::Connecting) => "connecting",
            Some(RelayState::Connected) => "connected",
            Some(RelayState::Refused) => "refused",
            Some(RelayState::Unreachable) => "unreachable",
            None => "failed",
        };
        Some(RelayView { host, state })
    }
}

/// The user's own relay, for Settings → Sync: never its token.
#[derive(Serialize)]
pub struct RelayView {
    /// `None` when it is off, or when the saved link cannot be read.
    host: Option<String>,
    /// `off` when the user chose no relay; `connecting`, `connected`, `refused` (the token), `unreachable`, or
    /// `failed` when this device could not start using it.
    state: &'static str,
}

/// The relay a link names. Tests give the certificate of a relay on this
/// machine in `PKM_TEST_RELAY_CA`; otherwise it must be publicly trusted.
fn relay(link: &RelayLink) -> Result<Relay, String> {
    Relay::from_link(link, relay_ca()?).map_err(|error| format!("{error:?}"))
}

pub fn relay_ca() -> Result<Vec<Vec<u8>>, String> {
    match env::var_os("PKM_TEST_RELAY_CA") {
        Some(file) => pkm_mesh_iroh::certificates(Path::new(&file)),
        None => Ok(Vec::new()),
    }
}

/// Setup in progress for the open vault.
#[derive(Default)]
pub struct Setup {
    /// The kit is for a server, not for a group.
    server_kit: bool,
    /// The recovery kit shown on screen, until the group exists.
    kit: Option<KitDraft>,
    /// Whether the kit was saved to a file (else the user re-types words).
    saved: bool,
    /// Why the vault's mesh did not start when it opened.
    pub problem: Option<String>,
    /// A group is being created or joined (joining waits minutes for the
    /// other device's approval, so the lock is not held meanwhile).
    busy: bool,
    /// A server pairing window, if open.
    server_pairing: Option<Arc<server_setup::PairingHost>>,
}

/// Marks setup busy for the open vault until dropped; refuses when it
/// already is, or when setup is no longer offered.
pub struct Busy<'a> {
    open: &'a Open,
}

impl<'a> Busy<'a> {
    pub fn begin(open: &'a Open, way: Way) -> Result<Self, CommandError> {
        // Checked under the lock, so two requests cannot both pass.
        Self::hold(open, || refuse_setup(open, way).map(|_| ()))
    }

    fn hold(
        open: &'a Open,
        check: impl FnOnce() -> Result<(), CommandError>,
    ) -> Result<Self, CommandError> {
        // May take a while, and the page asks for `setup` meanwhile.
        crate::background_sync::take_turn()?;
        let mut setup = lock(&open.setup);
        if setup.busy {
            return Err(failed(
                "setup_busy",
                "Sync is being set up for this vault already.",
            ));
        }
        check()?;
        // Before anything is set up or changed: another window may sync it.
        open.hold_way()?;
        setup.busy = true;
        Ok(Self { open })
    }
}

/// Lets the vault's sync lock go once nothing here syncs it or sets sync up.
/// A join goes on for minutes, also when its vault was closed meanwhile.
pub fn release_idle_way(open: &Open, setup: &Setup) {
    if !setup.busy && open.sync().is_none() && open.mesh().is_none() {
        *lock(&open.way_lock) = None;
    }
}

/// Whether sync is being set up or changed for this notebook right now.
pub fn busy(open: &Open) -> bool {
    lock(&open.setup).busy
}

/// [`release_idle_way`] for somebody who does not hold the setup.
pub fn let_go(open: &Open) {
    release_idle_way(open, &lock(&open.setup));
}

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        // One step under the setup lock: a setup that begins right after must
        // not lose the vault's lock to the end of this one.
        let mut setup = lock(&self.open.setup);
        setup.busy = false;
        release_idle_way(self.open, &setup);
    }
}

/// How a vault syncs. One device can have both set up; one runs at a time.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Way {
    Mesh,
    Server,
}

impl Way {
    fn name(self) -> &'static str {
        match self {
            Self::Mesh => "mesh",
            Self::Server => "server",
        }
    }
}

/// The vault's sync files in app configuration.
pub struct SyncFiles {
    id: String,
    dir: PathBuf,
}

impl SyncFiles {
    /// `vaults/<id>` in the app's configuration folder.
    pub fn for_vault(config_dir: &Path, id: &str) -> Self {
        Self {
            id: id.to_owned(),
            dir: config_dir.join("vaults").join(id),
        }
    }

    /// Everything the vault's sync keeps on this device.
    pub fn folder(&self) -> &Path {
        &self.dir
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn settings(&self) -> PathBuf {
        self.dir.join("mesh.json")
    }

    pub fn state(&self) -> PathBuf {
        self.dir.join("mesh")
    }

    fn server_settings(&self) -> PathBuf {
        self.dir.join("server.json")
    }

    /// Whether this vault already has a device of a group.
    fn has_device(&self) -> bool {
        MeshState::exists(&self.state())
    }

    pub fn has_server(&self) -> bool {
        self.server_settings().is_file()
    }

    /// The vault's one lock for syncing it any way at all, held for as long
    /// as a way runs, is set up or changed. Each way locks only its own
    /// state, so without this two windows could sync the folder both ways.
    pub fn lock_way(&self) -> Result<std::fs::File, CommandError> {
        let saved = |_| {
            failed(
                "config_failed",
                "The sync settings could not be saved. Check that the app's storage is writable, then try again.",
            )
        };
        std::fs::create_dir_all(&self.dir).map_err(saved)?;
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(self.dir.join("way.lock"))
            .map_err(saved)?;
        pkm_vault_fs::file_lock::try_lock(&file).map_err(|_| {
            failed(
                "vault_in_use",
                "Another Frostflake window syncs this vault. Close it, then try again.",
            )
        })?;
        Ok(file)
    }

    fn has(&self, way: Way) -> bool {
        match way {
            Way::Mesh => self.has_device(),
            Way::Server => self.has_server(),
        }
    }

    /// The way the user chose last. Not there until the first choice.
    fn choice(&self) -> PathBuf {
        self.dir.join("sync-way")
    }

    /// The way that runs, or would; `None` when sync is off.
    pub fn active(&self) -> Option<Way> {
        let chosen = std::fs::read_to_string(self.choice()).unwrap_or_default();
        let way = match chosen.trim() {
            "off" => return None,
            "mesh" => Way::Mesh,
            "server" => Way::Server,
            _ if self.has_server() => Way::Server,
            _ => Way::Mesh,
        };
        self.has(way).then_some(way)
    }

    /// Keeps the choice. Nothing that was set up is removed, so the other
    /// way can be chosen again.
    pub fn choose(&self, way: Option<Way>) -> Result<(), CommandError> {
        std::fs::create_dir_all(&self.dir)
            .map_err(|error| error.to_string())
            .and_then(|()| {
                crate::durable_file::write_file_durably(
                    &self.choice(),
                    way.map_or("off", Way::name).as_bytes(),
                    None,
                )
                .map_err(|error| error.to_string())
            })
            .map_err(|_| {
                failed(
                    "config_failed",
                    "The sync settings could not be saved. Check that the app's storage is writable, then try again.",
                )
            })
    }

    /// Whether a program holds the vault's sync state right now. What cannot
    /// be told counts as held.
    pub fn in_use(&self) -> bool {
        let held = |root: &Path| FileStateStore::open_owned(root).is_err();
        (self.has_server()
            && self
                .read_server()
                .map_or(true, |meta| held(&self.dir.join(meta.state))))
            || (self.has_device() && MeshState::open(&self.state()).is_err())
    }

    fn read_server(&self) -> Result<ServerMeta, String> {
        let text = std::fs::read_to_string(self.server_settings())
            .map_err(|_| "The server settings could not be read.".to_string())?;
        serde_json::from_str(&text).map_err(|_| "The server settings are not valid.".to_string())
    }

    fn save_server(&self, meta: &ServerMeta) -> Result<(), String> {
        let bytes = serde_json::to_vec(meta).map_err(|error| error.to_string())?;
        #[cfg(unix)]
        let mode = Some(0o600);
        #[cfg(not(unix))]
        let mode = None;
        crate::durable_file::write_file_durably(&self.server_settings(), &bytes, mode)
            .map_err(|error| error.to_string())
    }
}

/// The server metadata the app keeps outside the vault. It has no secret:
/// the device token and content key live in the OS secret store.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct ServerMeta {
    server: String,
    vault_id: String,
    device: String,
    /// Relative to this file, like the mesh settings.
    state: String,
    #[serde(default)]
    device_id: Option<String>,
}

fn credentials_from_secret_store(vault: &str) -> Result<(VaultKey, String), CommandError> {
    let key = secret_store::secret_get(vault, "key")
        .map_err(|_| failed("secret_store_unavailable", secret_store::UNAVAILABLE))?
        .ok_or_else(|| {
            failed(
                "not_configured",
                "This vault has no server setup on this device.",
            )
        })?;
    let token = secret_store::secret_get(vault, "token")
        .map_err(|_| failed("secret_store_unavailable", secret_store::UNAVAILABLE))?
        .ok_or_else(|| {
            failed(
                "not_configured",
                "This vault has no server setup on this device.",
            )
        })?;
    if key.len() != 64 || !key.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(failed(
            "keyring_invalid",
            "The saved sync key is not valid.",
        ));
    }
    let mut bytes = [0u8; 32];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&key[index * 2..index * 2 + 2], 16)
            .map_err(|_| failed("keyring_invalid", "The saved sync key is not valid."))?;
    }
    Ok((VaultKey::from_bytes(bytes), token))
}

pub fn stored_server_key(vault: &str) -> Result<Option<[u8; 32]>, CommandError> {
    let Some(text) = secret_store::secret_get(vault, "server_key")
        .map_err(|_| failed("secret_store_unavailable", secret_store::UNAVAILABLE))?
    else {
        return Ok(None);
    };
    if text.len() != 64 || !text.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(failed(
            "keyring_invalid",
            "The saved server key is not valid.",
        ));
    }
    let mut bytes = [0u8; 32];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16)
            .map_err(|_| failed("keyring_invalid", "The saved server key is not valid."))?;
    }
    Ok(Some(bytes))
}

pub fn save_server_key(vault: &str, key: [u8; 32]) -> Result<(), CommandError> {
    let text: String = key.iter().map(|byte| format!("{byte:02x}")).collect();
    secret_store::secret_set(vault, "server_key", &text)
        .map_err(|_| failed("secret_store_unavailable", secret_store::UNAVAILABLE))
}

pub fn command_text(error: CommandError) -> String {
    match error {
        CommandError::Failed { message, .. } => message,
        CommandError::WorkerFailed { step, .. } => {
            format!("The app could not finish that step ({step}). A log was written.")
        }
        CommandError::Conflict { .. } => "The file changed while it was saved.".into(),
        CommandError::RecoveryRequired { .. } => "A recovery review is needed.".into(),
    }
}

fn server_config(files: &SyncFiles, meta: &ServerMeta) -> Result<SyncConfig, CommandError> {
    let (key, token) = credentials_from_secret_store(&meta.vault_id)?;
    let vault_id: VaultId = meta
        .vault_id
        .parse()
        .map_err(|_| failed("config_failed", "The saved server vault id is not valid."))?;
    let state = files.dir.join(&meta.state);
    Ok(SyncConfig {
        server: meta.server.clone(),
        vault_id,
        device: meta.device.clone(),
        token,
        key,
        state,
        ca_pem: None,
        max_file_bytes: Some(pkm_sync_native::DEFAULT_MAX_FILE_BYTES),
        device_id: meta
            .device_id
            .as_deref()
            .and_then(|text| text.parse().ok())
            .ok_or_else(|| failed("config_failed", "The saved device id is missing."))?,
    })
}

fn start_server(open: &Open, files: &SyncFiles, meta: &ServerMeta) -> Result<(), CommandError> {
    let config = server_config(files, meta)?;
    let store = FileStateStore::open_owned(&config.state).map_err(|error| {
        failed(
            "sync_state",
            "The sync state could not be opened. Check that the app's storage is writable, then try again.".to_string(),
        )
    })?;
    let mut replica = open.vault.view().map_err(CommandError::from)?;
    replica.set_scopes(None, None).map_err(CommandError::from)?;
    if let Some(log) = &open.audit {
        replica.set_audit(log.clone(), "sync", &pkm_vault_fs::vault_id(&open.path));
    }
    let timing = env::var("PKM_TEST_SYNC_INTERVAL_MS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .map(|millis| SyncTiming {
            debounce: Duration::from_millis(20),
            interval: Duration::from_millis(millis),
            min_backoff: Duration::from_millis(20),
            max_backoff: Duration::from_millis(200),
            poll_seconds: 1,
            ..Default::default()
        })
        .unwrap_or_default();
    let service = SyncService::start_with(replica, config, store, timing);
    open.set_sync(Arc::new(service));
    lock(&open.setup).problem = None;
    Ok(())
}

fn server_meta(server: String, credentials: &ServerCredentials, name: &str) -> ServerMeta {
    ServerMeta {
        server,
        vault_id: credentials.vault_id.to_string(),
        device: name.to_owned(),
        state: "server".into(),
        device_id: credentials.device_id.map(|device| device.to_string()),
    }
}

fn store_server_secrets(credentials: &ServerCredentials) -> Result<(), CommandError> {
    let vault = credentials.vault_id.to_string();
    let key: String = credentials
        .key
        .as_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    secret_store::secret_set(&vault, "key", &key)
        .map_err(|_| failed("secret_store_unavailable", secret_store::UNAVAILABLE))?;
    secret_store::secret_set(&vault, "token", &credentials.token)
        .map_err(|_| failed("secret_store_unavailable", secret_store::UNAVAILABLE))?;
    Ok(())
}

fn store_signing_key(
    files: &SyncFiles,
    meta: &ServerMeta,
    key: &pkm_sync_native::DeviceSigningKey,
) -> Result<(), CommandError> {
    let store = FileStateStore::open(files.dir.join(&meta.state)).map_err(|error| {
        failed(
            "sync_state",
            format!("The sync state could not be opened: {error}"),
        )
    })?;
    store.save_signing_key(key).map_err(|error| {
        failed(
            "sync_state",
            format!("The signing key could not be saved: {error}"),
        )
    })
}

fn store_trust(
    files: &SyncFiles,
    meta: &ServerMeta,
    trust: &pkm_sync_native::PinnedTrust,
) -> Result<(), CommandError> {
    let store = FileStateStore::open(files.dir.join(&meta.state)).map_err(|error| {
        failed(
            "sync_state",
            format!("The sync state could not be opened: {error}"),
        )
    })?;
    store.save_trust(trust).map_err(|error| {
        failed(
            "sync_state",
            format!("The trust could not be saved: {error}"),
        )
    })
}

fn store_wrapping_key(
    files: &SyncFiles,
    meta: &ServerMeta,
    key: &pkm_sync_native::WrappingKey,
) -> Result<(), CommandError> {
    let store = FileStateStore::open(files.dir.join(&meta.state)).map_err(|error| {
        failed(
            "sync_state",
            "The sync state could not be opened. Check that the app's storage is writable, then try again.".to_string(),
        )
    })?;
    store.save_wrapping_key(key).map_err(|error| {
        failed(
            "sync_state",
            "The wrapping key could not be saved. Check that the app's storage is writable, then try again.".to_string(),
        )
    })
}
/// An existing recovery kit being restored: the 24 words and the optional
/// passphrase. Both stay out of logs, status and app configuration.
#[derive(serde::Deserialize)]
pub struct KitRestoreInput {
    pub words: String,
    #[serde(default)]
    pub passphrase: Option<String>,
}

const KIT_NOT_CONFIRMED: &str =
    "Those words do not match the recovery kit. Check them and try again.";

/// The one error shown for any refused kit, so a wrong passphrase cannot be
/// told apart from wrong words.
const KIT_MISMATCH: &str = "The words or passphrase do not match. Check both and try again.";

/// Claims a server as its first device, derives the server content key from
/// the recovery kit, and starts syncing. With `restore`, an existing kit is
/// rebuilt from its words and optional passphrase instead of a new one.
#[tauri::command]
pub async fn server_setup(
    session: tauri::State<'_, Session>,
    server: String,
    setup_code: String,
    name: String,
    answers: Option<Vec<String>>,
    restore: Option<KitRestoreInput>,
) -> Result<(), CommandError> {
    let open = session.current()?;
    let name = checked_name(&name)?;
    let server = server.trim().to_owned();
    if server.is_empty() {
        return Err(failed("no_address", "Type the sync server address."));
    }
    crate::busy::spawn_blocking(move || {
        let _busy = Busy::begin(&open, Way::Server)?;
        let files = open
            .sync_files
            .as_ref()
            .ok_or_else(|| failed("sync_unavailable", "This vault is not in the app's list."))?;
        if open.sync().is_some() || files.has_server() {
            return Err(failed(
                "sync_exists",
                "This vault already has a server setup.",
            ));
        }
        // An existing kit opens its vault with the words, the passphrase, or
        // both. Neither is stored anywhere.
        let (credentials, restored) = match restore {
            Some(restore) => {
                // It spends nothing and writes nothing when the kit is
                // refused: the key is saved only once the server let this
                // device in.
                let (kit, credentials) = server_setup::restore_vault(
                    &server,
                    &name,
                    &restore.words,
                    restore.passphrase.as_deref().unwrap_or(""),
                    None,
                )
                .map_err(|error| match error {
                    server_setup::SetupError::RecoverRefused => {
                        failed("kit_mismatch", KIT_MISMATCH)
                    }
                    other => failed("server_setup_failed", other.to_string()),
                })?;
                save_server_key(&files.id, kit.server_content_key(""))?;
                (credentials, Some(kit))
            }
            None => (claim(&open, files, server, setup_code, &name, answers)?, None),
        };
        // `credentials.server` is the normalized URL (a typed bare address
        // gains its http:// scheme there); keep that form in the config.
        let meta = server_meta(credentials.server.clone(), &credentials, &name);
        store_server_secrets(&credentials)?;
        store_wrapping_key(files, &meta, &credentials.wrapping_key)?;
        store_signing_key(files, &meta, &credentials.signing_key)?;
        if let Some(trust) = &credentials.trust {
            store_trust(files, &meta, trust)?;
        }
        if let Some(kit) = restored {
            // Epochs published before this restore have no wrap for this
            // fresh device; unwrap them from their recovery wraps with
            // the kit while it is still in hand, and keep the keys (and
            // the chain-verified trust pin) beside the other secrets.
            let keys_failed = || {
                failed(
                    "server_setup_failed",
                    "The restored vault keys could not be read. Check the server address, then try again.",
                )
            };
            let seeded = credentials.trust.clone().ok_or_else(keys_failed)?;
            let (epoch_keys, advanced) = server_setup::recover_epoch_keys(
                &credentials.server,
                credentials.vault_id,
                &credentials.token,
                &kit,
                &credentials.key,
                &seeded,
            )
            .map_err(|_| keys_failed())?;
            let store = FileStateStore::open(files.dir.join(&meta.state)).map_err(|error| {
                failed(
                    "sync_state",
                    format!("The sync state could not be opened: {error}"),
                )
            })?;
            store
                .save_epoch_keys(&epoch_keys)
                .map_err(|error| {
                    failed(
                        "sync_state",
                        format!("The vault keys could not be saved: {error}"),
                    )
                })?;
            store_trust(files, &meta, &advanced)?;
        }
        files.save_server(&meta).map_err(|error| {
            failed(
                "config_failed",
                "The server settings could not be saved. Check that the app's storage is writable, then try again.".to_string(),
            )
        })?;
        {
            let mut setup = lock(&open.setup);
            setup.kit = None;
            setup.saved = false;
        }
        files.choose(Some(Way::Server))?;
        start_server(&open, files, &meta)
    })
    .await
    .map_err(|error| worker_failed("sync_start_server", &error))?
}

/// Claims the server with the kit on the screen, which derives both the
/// content key and the owner's signing key (docs 4.9).
fn claim(
    open: &Open,
    files: &SyncFiles,
    server: String,
    setup_code: String,
    name: &str,
    answers: Option<Vec<String>>,
) -> Result<server_setup::ServerCredentials, CommandError> {
    let setup_failed = |error: String| failed("server_setup_failed", error);
    let setup = lock(&open.setup);
    let draft = setup.kit.as_ref().ok_or_else(|| {
        failed(
            "kit_required",
            "Create a recovery kit to use a sync server.",
        )
    })?;
    let confirmed = setup.saved || answers.is_some_and(|answers| draft.confirms(&answers));
    if !confirmed {
        return Err(failed("kit_not_confirmed", KIT_NOT_CONFIRMED));
    }
    let passphrase = match draft.passphrase() {
        "" => None,
        passphrase => Some(
            server_setup::seal_for_passphrase(&server, draft.kit(), passphrase, None)
                .map_err(|error| setup_failed(error.to_string()))?,
        ),
    };
    let key = draft.server_content_key();
    let recovery_public = draft.recovery_public();
    let owner = pkm_sync_native::DeviceSigningKey::from_bytes(draft.owner_signing_key());
    drop(setup);
    // A claim spends the one-time setup code, so the key is saved before it.
    save_server_key(&files.id, key)?;
    let signing = pkm_sync_native::DeviceSigningKey::generate()
        .map_err(|error| setup_failed(error.to_string()))?;
    let wrapping = pkm_sync_native::WrappingKey::generate()
        .map_err(|error| setup_failed(error.to_string()))?;
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|error| setup_failed(error.to_string()))?;
    let device_id = pkm_sync::DeviceId::from_bytes(bytes);
    let genesis = owner.sign_create(
        &owner.public_hex(),
        device_id,
        &signing.public_hex(),
        &wrapping.public_hex(),
    );
    server_setup::first_device_genesis(
        server_setup::ClaimParams {
            server,
            setup_code,
            device_name: name.to_owned(),
            key,
            recovery_public: Some(recovery_public),
            passphrase,
        },
        genesis,
        server_setup::ClaimKeys {
            wrapping,
            signing,
            device_id,
        },
        None,
    )
    .map_err(|error| setup_failed(error.to_string()))
}

/// Runs blocking work (secret store, sockets, HTTP) off Tauri's main thread.
pub async fn run_blocking<T>(
    work: impl FnOnce() -> Result<T, CommandError> + Send + 'static,
) -> Result<T, CommandError>
where
    T: Send + 'static,
{
    crate::busy::spawn_blocking(work)
        .await
        .map_err(|error| worker_failed("sync_worker", &error))?
}

/// Creates the recovery kit for a first server setup, including a legacy
/// mesh group that has no server key yet. The same screen and confirmation
/// as mesh setup are used.
#[tauri::command]
pub async fn server_new_kit(
    session: tauri::State<'_, Session>,
    passphrase: Option<String>,
) -> Result<KitView, CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        let files = open
            .sync_files
            .as_ref()
            .ok_or_else(|| failed("sync_unavailable", "This vault is not in the app's list."))?;
        if open.sync().is_some() || files.has_server() {
            return Err(failed(
                "sync_exists",
                "This vault already has a server setup.",
            ));
        }
        if !open.allow_write() {
            return Err(failed(
                "sync_unavailable",
                "Sync needs a vault this app can edit.",
            ));
        }
        let kit =
            KitDraft::new_with_passphrase(passphrase.as_deref().unwrap_or("")).map_err(|_| {
                failed(
                    "passphrase_short",
                    server_setup::SetupError::PassphraseShort.to_string(),
                )
            })?;
        let view = KitView {
            words: kit.words(),
            challenge: kit.challenge().map(|position| position + 1),
        };
        let mut setup = lock(&open.setup);
        setup.server_kit = true;
        setup.kit = Some(kit);
        setup.saved = false;
        Ok(view)
    })
    .await
}
#[tauri::command]
pub async fn server_needs_kit(session: tauri::State<'_, Session>) -> Result<bool, CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        let files = open
            .sync_files
            .as_ref()
            .ok_or_else(|| failed("sync_unavailable", "This vault is not in the app's list."))?;
        // A server is claimed with the kit in hand. The key that a group's kit
        // left here is not enough for that.
        Ok(!files.has_server())
    })
    .await
}
#[tauri::command]
pub async fn server_join(
    session: tauri::State<'_, Session>,
    address: String,
    code: String,
    name: String,
) -> Result<(), CommandError> {
    let open = session.current()?;
    let name = checked_name(&name)?;
    let going_on = crate::busy::begin_pairing();
    crate::busy::spawn_blocking(move || {
        let _going_on = going_on;
        let _busy = Busy::begin(&open, Way::Server)?;
        let files = refuse_setup(&open, Way::Server)?;
        let credentials = server_setup::join(&address, &code, &name)
            .map_err(|error| failed("join_failed", error.to_string()))?;
        let meta = server_meta(credentials.server.clone(), &credentials, &name);
        store_server_secrets(&credentials)?;
        store_wrapping_key(files, &meta, &credentials.wrapping_key)?;
        store_signing_key(files, &meta, &credentials.signing_key)?;
        if let Some(trust) = &credentials.trust {
            store_trust(files, &meta, trust)?;
        }
        files.save_server(&meta).map_err(|error| {
            failed(
                "config_failed",
                "The server settings could not be saved. Check that the app's storage is writable, then try again.".to_string(),
            )
        })?;
        files.choose(Some(Way::Server))?;
        start_server(&open, files, &meta)
    })
    .await
    .map_err(|error| worker_failed("sync_start_server", &error))?
}

fn server_configured(open: &Open) -> bool {
    open.sync_files.as_ref().and_then(SyncFiles::active) == Some(Way::Server)
}

/// Whether Settings → Sync should offer the server device list.
#[tauri::command]
pub fn server_is_configured(session: tauri::State<'_, Session>) -> bool {
    session.get().is_some_and(|open| server_configured(&open))
}

/// Opens a pairing window for a new server device and returns its join
/// link and code.
#[tauri::command]
pub async fn server_add_device(
    session: tauri::State<'_, Session>,
) -> Result<MemberStatus, CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        let files = open
            .sync_files
            .as_ref()
            .ok_or_else(|| failed("sync_unavailable", "This vault is not in the app's list."))?;
        if !files.has_server() {
            return Err(failed("sync_off", "Set up the sync server first."));
        }
        let meta = files
            .read_server()
            .map_err(|error| failed("config_failed", error))?;
        let vault: VaultId = meta
            .vault_id
            .parse()
            .map_err(|_| failed("config_failed", "The saved server vault id is not valid."))?;
        let (key, token) = credentials_from_secret_store(&meta.vault_id)?;
        if let Some(previous) = lock(&open.setup).server_pairing.take() {
            previous.cancel();
        }
        // The wrapping key lets this device wrap every epoch key for the new
        // device, so it can read a vault that has been rotated.
        let state_dir = files.dir.join(&meta.state);
        let store = FileStateStore::open(&state_dir).ok();
        let wrapping = store.as_ref().and_then(|s| s.wrapping_key().ok());
        let signing = store.as_ref().and_then(|s| s.signing_key().ok());
        let trust = store.as_ref().and_then(|s| s.load_trust().ok().flatten());
        let (Some(signing), Some(trust)) = (signing, trust) else {
            return Err(failed(
                "pairing_failed",
                "This device has no pinned key chain; claim or pair it first.",
            ));
        };
        let (host, _) = server_setup::open_pairing(
            &meta.server,
            vault,
            &token,
            &key,
            server_setup::HostKeys {
                wrapping,
                signing,
                trust,
            },
            None,
        )
        .map_err(|error| failed("pairing_failed", error.to_string()))?;
        let status = host.status();
        lock(&open.setup).server_pairing = Some(host);
        Ok(status)
    })
    .await
}
#[tauri::command]
pub fn server_pairing(session: tauri::State<'_, Session>) -> Option<MemberStatus> {
    let open = session.get()?;
    lock(&open.setup)
        .server_pairing
        .as_ref()
        .map(|host| host.status())
}

/// Whether a new device is being let in through the server.
pub fn adding_to_server(session: &Session) -> bool {
    session.get().is_some_and(|open| {
        lock(&open.setup)
            .server_pairing
            .as_ref()
            .is_some_and(|host| {
                matches!(
                    host.status(),
                    MemberStatus::Waiting { .. }
                        | MemberStatus::Approve { .. }
                        | MemberStatus::Syncing { .. }
                )
            })
    })
}

#[tauri::command]
pub async fn server_pairing_answer(
    session: tauri::State<'_, Session>,
    approve: bool,
) -> Result<(), CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        if let Some(host) = lock(&open.setup).server_pairing.as_ref() {
            host.answer(approve);
        }
        Ok(())
    })
    .await
}
#[tauri::command]
pub async fn server_pairing_cancel(session: tauri::State<'_, Session>) -> Result<(), CommandError> {
    let Some(open) = session.get() else {
        return Ok(());
    };
    let host = lock(&open.setup).server_pairing.take();
    if let Some(host) = host {
        crate::busy::spawn_blocking(move || host.cancel())
            .await
            .map_err(|error| worker_failed("server_cancel_pairing", &error))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn server_devices(
    session: tauri::State<'_, Session>,
) -> Result<Vec<ServerDeviceInfo>, CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        let files = open
            .sync_files
            .as_ref()
            .ok_or_else(|| failed("sync_unavailable", "This vault is not in the app's list."))?;
        let meta = files
            .read_server()
            .map_err(|error| failed("config_failed", error))?;
        let vault: VaultId = meta
            .vault_id
            .parse()
            .map_err(|_| failed("config_failed", "The saved server vault id is not valid."))?;
        let (_, token) = credentials_from_secret_store(&meta.vault_id)?;
        server_setup::devices(&meta.server, vault, &token)
            .map_err(|error| failed("devices_failed", error.to_string()))
    })
    .await
}
#[tauri::command]
pub async fn server_remove_device(
    session: tauri::State<'_, Session>,
    device: String,
) -> Result<(), CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        let files = open
            .sync_files
            .as_ref()
            .ok_or_else(|| failed("sync_unavailable", "This vault is not in the app's list."))?;
        let meta = files
            .read_server()
            .map_err(|error| failed("config_failed", error))?;
        let vault: VaultId = meta
            .vault_id
            .parse()
            .map_err(|_| failed("config_failed", "The saved server vault id is not valid."))?;
        let device: DeviceId = device
            .parse()
            .map_err(|_| failed("invalid_device", "That device id is not valid."))?;
        let (_, token) = credentials_from_secret_store(&meta.vault_id)?;
        server_setup::revoke(&meta.server, vault, &token, device)
            .map_err(|error| failed("remove_failed", error.to_string()))?;
        let current = device.to_string();
        if meta.device_id.as_deref() == Some(current.as_str()) {
            if let Some(sync) = open.sync() {
                sync.stop();
            }
        } else if let Some(sync) = open.sync() {
            // The server has already revoked the device; rotate the vault key
            // in the background so future blobs cannot be read by it.
            sync.request_rotation();
        }
        Ok(())
    })
    .await
}
/// `PKM_TEST_MESH_HOST` (listen host, for example `127.0.0.1`) and
/// `PKM_TEST_MESH_DISCOVERY` (a UDP port, with announcements to that port
/// on the same host, or `off`).
pub fn app_settings() -> MeshConfig {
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
pub fn listen_host(listen: &str) -> String {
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
    let run = start_mesh_holding(vault, path, audit, config, state, None)?;
    run.open_saved_relay();
    Ok(run)
}

/// [`start_mesh`] on the local network alone, with the notebook's lock.
fn start_mesh_holding(
    vault: &Vault,
    path: &Path,
    audit: Option<&Arc<FileAuditLog>>,
    config: &MeshConfig,
    state: MeshState,
    way: Option<std::fs::File>,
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
        Box::new(|message| log_line!("pkm-desktop: mesh: {message}")),
    )?;
    log_line!(
        "pkm-desktop: serverless sync, listening on {}",
        service.listening()
    );
    // With the same trust as a notebook that syncs through a server alone.
    match pkm_sync_native::mailbox_courier(None) {
        Ok(courier) => service.use_mailbox(courier),
        Err(error) => log_line!("pkm-desktop: mesh: the user's server: {error}"),
    }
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
        state: config.state.clone(),
        relay: Mutex::new(None),
        changing_relay: Mutex::new(()),
        _way: way,
    }))
}

/// Starts the vault's mesh when it has one (called when a listed vault
/// opens). A vault whose settings went missing gets them again; a failure
/// is kept for Settings → Sync and the vault opens without sync.
pub fn autostart(open: &Open) {
    let (Some(files), true) = (&open.sync_files, open.allow_write()) else {
        return;
    };
    // `background_sync::come_back` starts it then.
    if files.active().is_none() || crate::background_sync::waits() {
        return;
    }
    if let Err(error) = open.hold_way() {
        lock(&open.setup).problem = Some(command_text(error));
        return;
    }
    // Read under the lock: another window may have changed it until now.
    if let Some(way) = files.active() {
        start_way(open, files, way);
    }
    release_idle_way(open, &lock(&open.setup));
}

fn start_way(open: &Open, files: &SyncFiles, way: Way) {
    if way == Way::Server {
        let started = (|| {
            let meta = files
                .read_server()
                .map_err(|error| failed("config_failed", error))?;
            start_server(open, files, &meta)
        })();
        if let Err(error) = started {
            let detail = command_text(error);
            log_line!("pkm-desktop: server sync did not start: {detail}");
            lock(&open.setup).problem =
                Some("Sync could not start. Check the settings, then try again.".into());
        }
        return;
    }
    let started = mesh_of(&open.vault, &open.path, open.audit.as_ref(), files, None);
    match started.inspect(|run| run.open_saved_relay()) {
        Ok(run) => open.set_mesh(run),
        Err(message) => {
            log_line!("pkm-desktop: mesh did not start: {message}");
            lock(&open.setup).problem = Some(message);
        }
    }
}

/// Starts the device group that `files` keeps for the notebook at `path`, on
/// the local network alone. `way` is the notebook's lock, when nobody else
/// keeps it.
pub fn mesh_of(
    vault: &Vault,
    path: &Path,
    audit: Option<&Arc<FileAuditLog>>,
    files: &SyncFiles,
    way: Option<std::fs::File>,
) -> Result<Arc<MeshRun>, String> {
    let config = match MeshConfig::load(&files.settings()) {
        Ok(config) => config,
        Err(_) => {
            // The device exists but its settings do not (a crash
            // between the two): write them again.
            app_settings()
                .save(&files.settings())
                .map_err(|error| "The sync settings could not be saved. Check that the app's storage is writable, then try again.".to_string())?;
            MeshConfig::load(&files.settings())?
        }
    };
    let state = MeshState::open(&config.state).map_err(|error| error.to_string())?;
    start_mesh_holding(vault, path, audit, &config, state, way)
}

/// Has the open vault sync the other way, or not at all. What runs is ended
/// first, and what was set up stays on this device: the keys, the state and
/// the notes. To the way that starts again, what changed in the vault
/// meanwhile is what changed while the app was closed.
#[tauri::command]
pub async fn sync_use(
    session: tauri::State<'_, Session>,
    way: Option<Way>,
) -> Result<(), CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        let _busy = Busy::hold(&open, || Ok(()))?;
        let files = open
            .sync_files
            .as_ref()
            .ok_or_else(|| failed("sync_unavailable", "This vault is not in the app's list."))?;
        if way.is_some_and(|way| !files.has(way)) {
            return Err(failed("sync_off", "This way to sync is not set up here."));
        }
        if way.is_some() && !open.path.is_dir() {
            return Err(failed(
                "invalid_folder",
                "The vault's folder is not there any more.",
            ));
        }
        // Kept first: after a crash the next start goes the way that was chosen.
        files.choose(way)?;
        if let Some(pairing) = lock(&open.setup).server_pairing.take() {
            pairing.cancel();
        }
        open.stop_ways();
        {
            let mut setup = lock(&open.setup);
            setup.problem = None;
            setup.kit = None;
            setup.saved = false;
        }
        autostart(&open);
        match lock(&open.setup).problem.clone() {
            Some(problem) => Err(failed("sync_failed", problem)),
            None => Ok(()),
        }
    })
    .await
}

/// What Settings → Sync offers for the open vault.
#[derive(Serialize)]
pub struct SetupState {
    /// `off`, `mesh` (between devices), or `server`.
    mode: &'static str,
    /// What is set up on this device, whether it runs or not.
    set_up: Vec<Way>,
    /// Whether sync can be set up here; `reason` says why not.
    can_set_up: bool,
    reason: Option<String>,
    suggested_name: String,
    /// Why the vault's sync did not start, if it did not.
    problem: Option<String>,
}

/// Why setup is not offered for the open vault, if it is not.
fn not_offered(open: &Open) -> Option<String> {
    if open.sync().is_some() {
        return Some("This vault syncs with a server.".into());
    }
    if open.sync_files.as_ref().and_then(SyncFiles::active) == Some(Way::Server) {
        return Some("This vault already has a server setup on this device.".into());
    }
    if open.mesh().is_some() {
        return Some("This vault already syncs with your devices.".into());
    }
    if !open.allow_write() {
        return Some("Sync writes what your other devices change, so it needs a vault this app can edit. A folder from another app opens read-only.".into());
    }
    if open.sync_files.is_none() {
        return Some(
            "This vault was opened from the command line; sync for it is set up there.".into(),
        );
    }
    None
}

/// Refuses to set up `way` while the vault syncs, and over an earlier setup
/// of the same way, whose keys would be lost.
pub fn refuse_setup(open: &Open, way: Way) -> Result<&SyncFiles, CommandError> {
    if let Some(reason) = not_offered(open) {
        return Err(failed("sync_unavailable", reason));
    }
    let files = open.sync_files.as_ref().expect("checked by not_offered");
    if files.active().is_some() || files.has(way) {
        return Err(failed(
            "sync_exists",
            "This vault already has sync set up. Reopen the vault to start syncing.",
        ));
    }
    Ok(files)
}

#[tauri::command]
pub fn sync_setup_state(session: tauri::State<'_, Session>) -> Result<SetupState, CommandError> {
    let open = session.current()?;
    let reason = not_offered(&open);
    Ok(SetupState {
        set_up: open.sync_files.as_ref().map_or_else(Vec::new, |files| {
            [Way::Mesh, Way::Server]
                .into_iter()
                .filter(|way| files.has(*way))
                .collect()
        }),
        mode: if open.sync().is_some()
            || open.sync_files.as_ref().and_then(SyncFiles::active) == Some(Way::Server)
        {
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
pub async fn mesh_new_kit(session: tauri::State<'_, Session>) -> Result<KitView, CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        refuse_setup(&open, Way::Mesh)?;
        let kit = KitDraft::new();
        let view = KitView {
            words: kit.words(),
            challenge: kit.challenge().map(|position| position + 1),
        };
        let mut setup = lock(&open.setup);
        setup.server_kit = false;
        setup.kit = Some(kit);
        setup.saved = false;
        Ok(view)
    })
    .await
}
/// Asks where a new file goes; None when the user closed the dialog. Test
/// launchers name the file with `PKM_TEST_SAVE_FILE` instead.
pub(crate) async fn pick_new_file(
    app: &tauri::AppHandle,
    title: &str,
    name: &str,
) -> Result<Option<tauri_plugin_fs::FilePath>, CommandError> {
    use tauri_plugin_dialog::DialogExt;
    if let Some(file) = env::var_os("PKM_TEST_SAVE_FILE") {
        return Ok(Some(tauri_plugin_fs::FilePath::Path(PathBuf::from(file))));
    }
    let (sender, receiver) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_title(title)
        .set_file_name(name)
        .save_file(move |file| {
            let _ = sender.send(file);
        });
    tauri::async_runtime::spawn_blocking(move || receiver.recv().ok().flatten())
        .await
        .map_err(|error| worker_failed("pick_new_file", &error))
}

/// Saves a file the app made, such as an exported table, where the user
/// chooses. It never writes over a file that is there: that could be the one
/// the table came from.
#[tauri::command]
pub async fn save_file(
    app: tauri::AppHandle,
    name: String,
    bytes_base64: String,
) -> Result<bool, CommandError> {
    let bytes = crate::decode_base64(&bytes_base64)?;
    let Some(picked) = pick_new_file(&app, "Save the file", &name).await? else {
        return Ok(false);
    };
    write_new_file(&app, &bytes, picked).map_err(|error| {
        failed(
            "file_not_saved",
            if error.kind() == std::io::ErrorKind::AlreadyExists {
                "That file already exists. Save it under a new name.".to_owned()
            } else {
                "The file could not be saved. Choose another folder, then try again.".to_owned()
            },
        )
    })?;
    Ok(true)
}

#[cfg(not(target_os = "android"))]
fn write_new_file(
    _app: &tauri::AppHandle,
    bytes: &[u8],
    picked: tauri_plugin_fs::FilePath,
) -> std::io::Result<()> {
    let file = picked
        .into_path()
        .map_err(|_| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
    create_file(&file, bytes)
}

/// Writes a file that must not exist yet.
#[cfg(not(target_os = "android"))]
fn create_file(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write as _;
    let mut file = std::fs::File::create_new(file)?;
    file.write_all(bytes)?;
    file.sync_all()
}

/// The dialog of Android made a new, empty document.
#[cfg(target_os = "android")]
fn write_new_file(
    app: &tauri::AppHandle,
    bytes: &[u8],
    picked: tauri_plugin_fs::FilePath,
) -> std::io::Result<()> {
    use std::io::Write as _;
    use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

    let FilePath::Url(uri) = picked else {
        return Err(std::io::Error::from(std::io::ErrorKind::InvalidInput));
    };
    let mut options = OpenOptions::new();
    options.read(false).write(true).truncate(true);
    let mut file = app.fs().open(uri, options)?;
    file.write_all(bytes)?;
    file.sync_all()
}

#[cfg(all(test, not(target_os = "android")))]
mod save_file_tests {
    use super::create_file;

    #[test]
    fn an_export_never_writes_over_a_file_that_is_there() {
        let dir = std::env::temp_dir().join(format!("pkm-save-file-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("a private test directory");
        let file = dir.join("Costs.xlsx");
        create_file(&file, b"new").expect("a new file");
        let error = create_file(&file, b"other").expect_err("the file is there");
        assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&file).expect("the file"), b"new");
        std::fs::remove_dir_all(&dir).expect("clean up the test directory");
    }
}

#[tauri::command]
pub async fn mesh_save_kit(
    app: tauri::AppHandle,
    session: tauri::State<'_, Session>,
) -> Result<bool, CommandError> {
    let open = session.current()?;
    // The kit of a server is made and saved while a group is set up already.
    let server_kit = lock(&open.setup).server_kit;
    if !server_kit {
        refuse_setup(&open, Way::Mesh)?;
    }
    if lock(&open.setup).kit.is_none() {
        return Err(failed(
            "no_kit",
            "Start again: there is no recovery kit to save.",
        ));
    }
    let picked = pick_new_file(&app, "Save the recovery kit", setup::KIT_FILE_NAME).await?;
    let Some(picked) = picked else {
        return Ok(false);
    };
    let mut setup = lock(&open.setup);
    let kit = setup
        .kit
        .as_ref()
        .ok_or_else(|| failed("no_kit", "Start again: there is no recovery kit to save."))?;
    write_kit(&app, kit, picked).map_err(|error| {
        failed(
            "kit_not_saved",
            if error.kind() == std::io::ErrorKind::AlreadyExists {
                "That file already exists. Save the kit as a new file.".to_owned()
            } else {
                "The recovery kit could not be saved. Choose another folder, then try again."
                    .to_string()
            },
        )
    })?;
    setup.saved = true;
    Ok(true)
}

/// Desktop keeps the private create-new file the user picked. Android cannot
/// open a SAF document as a path, so it writes the same bytes to the content
/// URI through the fs plugin's Android file descriptor.
#[cfg(not(target_os = "android"))]
fn write_kit(
    _app: &tauri::AppHandle,
    kit: &KitDraft,
    picked: tauri_plugin_fs::FilePath,
) -> std::io::Result<()> {
    let file = picked.into_path().map_err(|_| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "the picked file is not a path",
        )
    })?;
    kit.save(&file)
}

#[cfg(target_os = "android")]
fn write_kit(
    app: &tauri::AppHandle,
    kit: &KitDraft,
    picked: tauri_plugin_fs::FilePath,
) -> std::io::Result<()> {
    use std::io::Write as _;
    use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

    let FilePath::Url(uri) = picked else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "the save dialog did not return a document",
        ));
    };
    let mut options = OpenOptions::new();
    options.read(false).write(true).truncate(true);
    let mut file = app.fs().open(uri, options)?;
    file.write_all(&kit.file_bytes())?;
    file.sync_all()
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
    crate::busy::spawn_blocking(move || {
        let _busy = Busy::begin(&open, Way::Mesh)?;
        let files = refuse_setup(&open, Way::Mesh)?;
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
                "The sync settings could not be saved. Check that the app's storage is writable, then try again.".to_string(),
            )
        })?;
        let config =
            MeshConfig::load(&files.settings()).map_err(|error| failed("config_failed", error))?;
        let state = kit.create_group(&config.state, &name).map_err(|error| {
            failed(
                "group_failed",
                "The device group could not be created. Check that the app's storage is writable, then try again.".to_string(),
            )
        })?;
        // A server set up here before keeps the key of its own kit.
        if let Some(id) = open.info().id.as_ref().filter(|_| !files.has_server()) {
            save_server_key(id, kit.server_content_key())?;
        }
        // The words are no longer needed by the app.
        setup.kit = None;
        setup.saved = false;
        setup.problem = None;
        drop(setup);
        start_now(&open, &config, state)
    })
    .await
    .map_err(|error| worker_failed("mesh_start", &error))?
}

/// Starts the mesh for a group just created or joined; a failure is kept
/// for Settings → Sync (the next open tries again).
pub fn start_now(open: &Open, config: &MeshConfig, state: MeshState) -> Result<(), CommandError> {
    if let Some(files) = &open.sync_files {
        files.choose(Some(Way::Mesh))?;
    }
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
pub async fn mesh_discard_kit(session: tauri::State<'_, Session>) -> Result<(), CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        let mut setup = lock(&open.setup);
        setup.kit = None;
        setup.saved = false;
        Ok(())
    })
    .await
}
pub fn checked_name(name: &str) -> Result<String, CommandError> {
    let name = name.trim();
    if name.is_empty()
        || name.len() > pkm_mesh::handshake::MAX_NAME
        || name.chars().any(char::is_control)
    {
        return Err(failed(
            "invalid_name",
            format!(
                "Name this device with 1 to {} characters.",
                pkm_mesh::handshake::MAX_NAME
            ),
        ));
    }
    Ok(name.to_owned())
}

pub fn running(open: &Open) -> Result<Arc<MeshRun>, CommandError> {
    open.mesh()
        .ok_or_else(|| failed("sync_off", "Set up sync between your devices first."))
}

/// Removes devices from the group by the fingerprints the device map shows.
#[tauri::command]
pub async fn mesh_remove_devices(
    session: tauri::State<'_, Session>,
    fingerprints: Vec<String>,
) -> Result<(), CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        running(&open)?
            .service
            .remove_devices(&fingerprints)
            .map_err(|error| match error {
                RemoveError::Unknown => failed(
                    "unknown_device",
                    "The device list has changed. Check it and try again.",
                ),
                RemoveError::NotAMember => failed(
                    "not_a_member",
                    "This device was removed from the group, so it cannot remove others.",
                ),
                RemoveError::ThisDevice => failed(
                    "this_device",
                    "This device cannot remove itself. Remove it from another device.",
                ),
                RemoveError::Busy => failed(
                    "sync_busy",
                    "Sync is busy right now, so nothing was removed. If you are adding a device, finish that first. Otherwise try again in a moment.",
                ),
                RemoveError::Save(error) => {
                    log_line!("pkm-desktop: mesh: removal not saved: {error}");
                    failed(
                        "remove_not_saved",
                        "The device is removed, but this could not be saved yet. Keep the app open and check that this computer has free space.",
                    )
                }
            })
    })
    .await
}

/// Ends a private session now, by the fingerprint the device map shows.
#[tauri::command]
pub async fn mesh_end_guest(
    session: tauri::State<'_, Session>,
    fingerprint: String,
) -> Result<(), CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        running(&open)?
            .service
            .end_guest(&fingerprint)
            .map_err(|error| match error {
                RemoveError::NotAMember => failed(
                    "not_a_member",
                    "This device was removed from the group, so it cannot end sessions.",
                ),
                RemoveError::Busy => failed(
                    "sync_busy",
                    "Sync is busy right now, so the session was not ended. Try again in a moment.",
                ),
                RemoveError::Save(error) => {
                    log_line!("pkm-desktop: mesh: the end of a session was not saved: {error}");
                    failed(
                        "end_not_saved",
                        "The session has ended, but this could not be saved yet. Keep the app open and check that this device has free space.",
                    )
                }
                RemoveError::Unknown | RemoveError::ThisDevice => {
                    failed("unknown_session", "This session has ended already.")
                }
            })
    })
    .await
}

/// A new link (`docs/links.md`): its fingerprint. Without `notes` it is for
/// the whole notebook. The password comes as a value of this call alone; it
/// is in no log and in no error.
#[tauri::command]
pub async fn mesh_make_link(
    session: tauri::State<'_, Session>,
    title: String,
    notes: Option<Vec<String>>,
    terms: LinkTerms,
    password: String,
) -> Result<String, CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        let made =
            running(&open)?
                .service
                .make_link(&title, notes.as_deref(), terms, Some(&password));
        made.map_err(|why| {
            let code = match why {
                NotMade::Missing => "missing",
                NotMade::TooManyFiles => "too_many_files",
                NotMade::TooManyLinks => "too_many_links",
                NotMade::Password => "password",
                NotMade::NotAMember => "not_a_member",
                NotMade::NotSaved => "not_saved",
            };
            failed(code, "The link was not made.")
        })
    })
    .await
}

/// What goes behind the `#` of a link's address: a secret, for the clipboard
/// alone. `None` when another device made the link, or it is over.
#[tauri::command]
pub async fn mesh_link_address(
    session: tauri::State<'_, Session>,
    fingerprint: String,
) -> Result<Option<String>, CommandError> {
    let open = session.current()?;
    run_blocking(move || Ok(running(&open)?.service.link_address(&fingerprint))).await
}

/// Lets somebody in who waits with a link, or not. False when nobody waits
/// any more.
#[tauri::command]
pub async fn mesh_answer_knock(
    session: tauri::State<'_, Session>,
    fingerprint: String,
    yes: bool,
) -> Result<bool, CommandError> {
    let open = session.current()?;
    run_blocking(move || Ok(running(&open)?.service.answer_knock(&fingerprint, yes))).await
}

/// What the user's other devices sent, for the window (`own-sync.ts`).
#[derive(Serialize)]
pub struct ReceivedView {
    /// A device's fingerprint and its records: names and texts.
    records: Vec<(String, Vec<(String, String)>)>,
    /// Which of them call this device their user's own, too.
    says: std::collections::BTreeMap<String, bool>,
    /// How many of this one's are held for them: none after a start.
    held: usize,
}

/// Which members the user calls their own, and what changed for them. The
/// records hold AI keys: they are kept in memory and go to those devices
/// alone, never to a log, an error or a file.
#[tauri::command]
pub async fn mesh_set_private(
    session: tauri::State<'_, Session>,
    own: Vec<String>,
    changed: Vec<(String, String)>,
) -> Result<(), CommandError> {
    let Some(run) = session.current()?.mesh() else {
        return Ok(());
    };
    run_blocking(move || {
        let changed = changed
            .into_iter()
            .map(|(name, text)| (name, text.into_bytes().into()))
            .collect();
        run.service.set_private(&own, changed);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn mesh_take_private(
    session: tauri::State<'_, Session>,
) -> Result<Option<ReceivedView>, CommandError> {
    let Some(run) = session.current()?.mesh() else {
        return Ok(None);
    };
    let name = |key: &pkm_mesh::MemberKey| key.hex()[..16].to_owned();
    let taken = run.service.take_private();
    let text = |bytes: &[u8]| String::from_utf8(bytes.to_vec()).ok();
    Ok(Some(ReceivedView {
        records: taken
            .records
            .iter()
            .map(|(from, records)| {
                let texts = records
                    .iter()
                    .filter_map(|(id, bytes)| Some((id.clone(), text(bytes)?)));
                (name(from), texts.collect())
            })
            .collect(),
        says: taken
            .says
            .iter()
            .map(|(key, own)| (name(key), *own))
            .collect(),
        held: taken.held,
    }))
}

fn not_asked(error: &AskError) -> CommandError {
    match error {
        AskError::NotAMember => failed(
            "not_a_member",
            "That device is not in the group any more, or this one is not.",
        ),
        AskError::NotReached => failed(
            "device_not_reached",
            "The other device is off or cannot be reached now.",
        ),
    }
}

/// The versions of a note that another device of the group keeps itself.
#[tauri::command]
pub async fn mesh_device_versions(
    session: tauri::State<'_, Session>,
    device: String,
    path: String,
) -> Result<Vec<AskedVersion>, CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        let run = running(&open)?;
        run.service
            .device_versions(&device, &path)
            .map_err(|error| not_asked(&error))
    })
    .await
}

/// The text of one of them.
#[tauri::command]
pub async fn mesh_device_version(
    session: tauri::State<'_, Session>,
    device: String,
    path: String,
    revision: String,
) -> Result<String, CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        let run = running(&open)?;
        let bytes = run
            .service
            .device_version(&device, &path, &revision)
            .map_err(|error| not_asked(&error))?
            .ok_or_else(|| {
                failed(
                    "version_not_found",
                    "That version is no longer kept on the other device.",
                )
            })?;
        String::from_utf8(bytes).map_err(|_| failed("not_text", "This version is not UTF-8 text."))
    })
    .await
}

/// The relay this device uses or that it uses none; `None` when the user has
/// not chosen yet (or sync is off).
#[tauri::command]
pub async fn mesh_relay(
    session: tauri::State<'_, Session>,
) -> Result<Option<RelayView>, CommandError> {
    let run = session.get().and_then(|open| open.mesh());
    // Waits while a relay is being replaced, so not on the window's thread.
    run_blocking(move || Ok(run.and_then(|run| run.relay_view()))).await
}

/// The user's own server beside sync between the devices, for Settings → Sync.
#[derive(Serialize)]
pub struct MailboxView {
    address: String,
    state: &'static str,
    last: Option<u64>,
    went_back: bool,
    trouble: bool,
    other_version: bool,
}

/// How this device stands with it; `None` when it uses none.
#[tauri::command]
pub fn mesh_mailbox(session: tauri::State<'_, Session>) -> Option<MailboxView> {
    let run = session.get()?.mesh()?;
    let status = run.service.mailbox_status()?;
    Some(MailboxView {
        address: status.address,
        state: status.state,
        last: status.last,
        went_back: status.went_back,
        trouble: status.trouble,
        other_version: status.other_version,
    })
}

/// Also uses the server at `address`, with a one-time code from it when it does
/// not know this device yet. When it fails nothing changes; the app has the
/// words for the codes (`mailboxProblem`).
#[tauri::command]
pub async fn mesh_set_mailbox(
    session: tauri::State<'_, Session>,
    address: String,
    code: String,
) -> Result<(), CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        let run = running(&open)?;
        let set = run.service.set_mailbox(&address, &code);
        set.map_err(|error| CommandError::Failed {
            code: match error.code() {
                "address" => "mailbox_address",
                "offline" => "mailbox_offline",
                "not_a_server" => "mailbox_not_a_server",
                "gone" => "mailbox_gone",
                "refused" => "mailbox_refused",
                "wrong_code" => "mailbox_wrong_code",
                "too_many" => "mailbox_too_many",
                "full" => "mailbox_full",
                "not_a_member" => "mailbox_not_a_member",
                "busy" => "mailbox_busy",
                "save" => "mailbox_save",
                _ => "mailbox_server_error",
            },
            message: "The server could not be connected.".into(),
        })
    })
    .await
}

/// Stops using the server.
#[tauri::command]
pub async fn mesh_leave_mailbox(session: tauri::State<'_, Session>) -> Result<(), CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        running(&open)?.service.leave_mailbox().map_err(|error| {
            log_line!("pkm-desktop: mesh: the user's server: {error}");
            failed(
                "mailbox_not_saved",
                "This could not be saved. Check that the app's storage is writable, then try again.",
            )
        })
    })
    .await
}

/// Does `first`, then `second`; when either fails, `back` restores what was.
fn all_or_back<E>(
    first: impl FnOnce() -> Result<(), E>,
    second: impl FnOnce() -> Result<(), E>,
    back: impl FnOnce(),
) -> Result<(), E> {
    let done = first().and_then(|()| second());
    if done.is_err() {
        back();
    }
    done
}

/// Tests the relay a link names, then keeps the link and uses it; `None`
/// goes back to the local network alone and forgets the link. When the test
/// fails nothing changes.
#[tauri::command]
pub async fn mesh_set_relay(
    session: tauri::State<'_, Session>,
    link: Option<String>,
) -> Result<(), CommandError> {
    let open = session.current()?;
    run_blocking(move || {
        let run = running(&open)?;
        let changing = lock(&run.changing_relay);
        let not_saved = |error: std::io::Error| {
            log_line!("pkm-desktop: mesh: relay setting: {error}");
            failed(
                "relay_not_saved",
                "This could not be saved. Check that the app's storage is writable, then try again.",
            )
        };
        let not_started = |error: String| {
            log_line!("pkm-desktop: mesh: relay: {error}");
            failed("relay_failed", "The relay could not be used. Try again.")
        };
        let Some(link) = link else {
            RelayChoice::Off.save(&run.state).map_err(not_saved)?;
            *lock(&run.relay) = None;
            let stopped = run.service.set_internet(None).map_err(not_started);
            drop(changing);
            crate::pairing::renew_window(&open, &run);
            return stopped;
        };
        let link = RelayLink::parse(&link).ok_or_else(|| {
            failed(
                "relay_link_invalid",
                "This is not a whole relay link. Copy the full line the relay printed, from https:// to the end.",
            )
        })?;
        match check_relay(relay(&link).map_err(not_started)?)
            .map_err(|error| not_started(format!("{error:?}")))?
        {
            RelayState::Connected => {}
            state if link.host() == PUBLIC_HOST => {
                log_line!("pkm-desktop: mesh: the public relay: {state:?}");
                return Err(failed(
                    "relay_unreachable",
                    "The Frostflake relay does not answer or is full right now. Check the connection, or try again later.",
                ));
            }
            RelayState::Refused => {
                return Err(failed(
                    "relay_refused",
                    "The relay answered but did not accept the link. Print a new one on the server and paste it here.",
                ));
            }
            RelayState::Connecting | RelayState::Unreachable => {
                return Err(failed(
                    "relay_unreachable",
                    format!(
                        "No relay answered at {}. Check that it is running, that the domain points to your server, and that ports 80 and 443 reach it.",
                        link.host()
                    ),
                ));
            }
        }
        // Saved only once it runs, so a link that fails is not tried again
        // at every start.
        all_or_back(
            || run.open_relay(&link).map_err(not_started),
            || {
                RelayChoice::On(link.clone())
                    .save(&run.state)
                    .map_err(not_saved)
            },
            || run.back_to_saved_relay(),
        )?;
        *lock(&run.relay) = Some(Some(link.host().to_owned()));
        drop(changing);
        crate::pairing::renew_window(&open, &run);
        Ok(())
    })
    .await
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
    fn only_one_window_syncs_a_vault_whichever_way() {
        let place = std::env::temp_dir().join(format!("pkm-way-lock-{}", std::process::id()));
        let (one, two) = (
            SyncFiles::for_vault(&place, "abc"),
            SyncFiles::for_vault(&place, "abc"),
        );
        let held = one.lock_way().ok().unwrap();
        assert!(two.lock_way().is_err());
        assert!(SyncFiles::for_vault(&place, "other").lock_way().is_ok());
        drop(held);
        assert!(two.lock_way().is_ok());
        std::fs::remove_dir_all(&place).unwrap();
    }

    #[test]
    fn a_vault_closed_while_it_joins_stays_locked_until_the_join_ends() {
        let place = std::env::temp_dir().join(format!("pkm-way-busy-{}", std::process::id()));
        let folder = place.join("Notes");
        std::fs::create_dir_all(&folder).unwrap();
        let vault = Arc::new(Vault::open(&folder).ok().unwrap());
        let info = crate::VaultInfo {
            id: None,
            name: "Notes".into(),
            path: folder.display().to_string(),
            kind: crate::VaultKind::App,
            writable: true,
        };
        let mut open = Open::new(info, vault, folder, true);
        open.sync_files = Some(SyncFiles::for_vault(&place, "abc"));
        let window = SyncFiles::for_vault(&place, "abc");
        let join = Busy::begin(&open, Way::Mesh).ok().unwrap();
        open.stop_sync();
        assert!(window.lock_way().is_err(), "the join still goes on");
        assert!(
            Busy::begin(&open, Way::Mesh).is_err(),
            "one setup at a time"
        );
        drop(join);
        assert!(window.lock_way().is_ok(), "and lets go at its end");
        drop(open);
        std::fs::remove_dir_all(&place).unwrap();
    }

    #[test]
    fn one_way_runs_and_the_other_setup_stays() {
        let place = std::env::temp_dir().join(format!("pkm-sync-way-{}", std::process::id()));
        let files = SyncFiles::for_vault(&place, "abc");
        assert_eq!(files.active(), None, "nothing is set up");
        std::fs::create_dir_all(files.state()).unwrap();
        std::fs::write(files.server_settings(), "{}").unwrap();
        assert_eq!(
            files.active(),
            Some(Way::Server),
            "as before there was a choice"
        );
        files.choose(None).ok().unwrap();
        assert_eq!(files.active(), None, "turned off");
        assert!(files.has_server(), "and still set up");
        files.choose(Some(Way::Mesh)).ok().unwrap();
        assert_eq!(files.active(), None, "chosen, but no device is there");
        files.choose(Some(Way::Server)).ok().unwrap();
        assert_eq!(files.active(), Some(Way::Server), "and back");
        std::fs::remove_dir_all(&place).unwrap();
    }

    #[test]
    fn a_relay_that_does_not_start_is_not_saved_and_the_old_one_comes_back() {
        for (opens, saves, steps) in [
            (true, true, "open save"),
            (false, true, "open back"),
            (true, false, "open save back"),
        ] {
            let seen = std::cell::RefCell::new(Vec::new());
            let step = |name, works: bool| {
                seen.borrow_mut().push(name);
                if works { Ok(()) } else { Err(name) }
            };
            let done = all_or_back(
                || step("open", opens),
                || step("save", saves),
                || seen.borrow_mut().push("back"),
            );
            assert_eq!(done.is_ok(), opens && saves);
            assert_eq!(seen.borrow().join(" "), steps);
        }
    }

    #[test]
    fn device_names_are_checked() {
        assert_eq!(checked_name("  Laptop ").ok().as_deref(), Some("Laptop"));
        assert!(checked_name(" ").is_err());
        assert!(checked_name("a\u{7}b").is_err());
        assert!(checked_name(&"x".repeat(pkm_mesh::handshake::MAX_NAME + 1)).is_err());
    }
}
