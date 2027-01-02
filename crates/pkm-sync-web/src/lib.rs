//! The sync engine for the browser, built with wasm-bindgen.
//!
//! The page supplies one host object (see `apps/web/src/sync.ts`) with the
//! replica (the vault in OPFS or IndexedDB), the sync state store, and an
//! HTTP `request` over `fetch`. The engine, the encryption, the merge rules,
//! and the server API are the same Rust code as on native devices; only
//! storage and the network come from the page.
//!
//! Each call takes the settings and the host and runs one step, so the page
//! keeps the schedule (debounce after edits, long polls, backoff) and no
//! Rust state outlives a call, but for what rules that look into a note said.

use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
};

use js_sys::{Array, Reflect, Uint8Array};
use pkm_sync::{
    BlobId, KeyRing, VaultId, VaultKey,
    api::{ApiTransport, Http},
    engine::{Engine, Replica, StateStore, SyncError, SyncState, revision_of},
    excludes::{
        DEVICE_PATH, DeviceSettings, SETTINGS_PATH, SyncRules, SyncSettings, decided_by, text_from,
    },
};
use pkm_sync_keys::{
    chain_trust::PinnedTrust,
    due::DueRotations,
    history_guard::DeviceHistory,
    rotation::{CheckpointStore, checkpoint_pending, rotate, rotate_fresh},
    signing::DeviceSigningKey,
    wrapping,
};
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(typescript_custom_section)]
const HOST: &str = r#"
/** Storage and network for one vault, supplied by the page. Methods
 * reject (throw) on failure; a write whose `expected` revision no longer
 * matches must reject, so an edit that raced sync is never overwritten. */
export interface SyncHost {
  /** Synced files with the SHA-256 (hex) of their bytes. */
  list(): Promise<[string, string][]>;
  /** Files the last list() left out for their size. */
  oversized(): Promise<string[]>;
  /** What is not wanted in this browser; null when nothing was ever said. */
  deviceSettings(): Promise<Uint8Array | null>;
  read(path: string): Promise<Uint8Array>;
  write(path: string, bytes: Uint8Array, expected: string | null): Promise<void>;
  rename(from: string, to: string, expected: string): Promise<void>;
  remove(path: string, expected: string): Promise<void>;
  /** The sync state as JSON, or null before the first sync. */
  loadState(): Promise<string | null>;
  saveState(json: string): Promise<void>;
  saveBase(revision: string, bytes: Uint8Array): Promise<void>;
  loadBase(revision: string): Promise<Uint8Array | null>;
  listBases(): Promise<string[]>;
  removeBase(revision: string): Promise<void>;
  /** One part of the list of revisions whose text was given up. */
  loadSeen(shard: string): Promise<Uint8Array | null>;
  saveSeen(shard: string, bytes: Uint8Array): Promise<void>;
  saveOutgoing(blob: string, bytes: Uint8Array): Promise<void>;
  loadOutgoing(blob: string): Promise<Uint8Array>;
  clearOutgoing(): Promise<void>;
  /** The device's key-rotation checkpoint (it holds an epoch key; keep it
   * private), or null when none is saved. */
  loadRotation(): Promise<Uint8Array | null>;
  saveRotation(bytes: Uint8Array): Promise<void>;
  /** `retryAfter` is the response's Retry-After header in seconds, if any. */
  request(method: string, url: string, headers: [string, string][],
          body: Uint8Array | null):
    Promise<{ status: number; body: Uint8Array; retryAfter?: number | null }>;
}
"#;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(typescript_type = "SyncHost")]
    pub type SyncHost;

    #[wasm_bindgen(method, catch)]
    async fn list(this: &SyncHost) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn oversized(this: &SyncHost) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = deviceSettings)]
    async fn device_settings(this: &SyncHost) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn read(this: &SyncHost, path: &str) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn write(
        this: &SyncHost,
        path: &str,
        bytes: Uint8Array,
        expected: Option<String>,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn rename(
        this: &SyncHost,
        from: &str,
        to: &str,
        expected: &str,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn remove(this: &SyncHost, path: &str, expected: &str) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = loadState)]
    async fn load_state(this: &SyncHost) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = saveState)]
    async fn save_state(this: &SyncHost, json: &str) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = saveBase)]
    async fn save_base(
        this: &SyncHost,
        revision: &str,
        bytes: Uint8Array,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = loadBase)]
    async fn load_base(this: &SyncHost, revision: &str) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = listBases)]
    async fn list_bases(this: &SyncHost) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = removeBase)]
    async fn remove_base(this: &SyncHost, revision: &str) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = loadSeen)]
    async fn load_seen(this: &SyncHost, shard: &str) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = saveSeen)]
    async fn save_seen(this: &SyncHost, shard: &str, bytes: Uint8Array)
    -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = saveOutgoing)]
    async fn save_outgoing(
        this: &SyncHost,
        blob: &str,
        bytes: Uint8Array,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = loadOutgoing)]
    async fn load_outgoing(this: &SyncHost, blob: &str) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = clearOutgoing)]
    async fn clear_outgoing(this: &SyncHost) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = loadRotation)]
    async fn load_rotation(this: &SyncHost) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = saveRotation)]
    async fn save_rotation(this: &SyncHost, bytes: Uint8Array) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn request(
        this: &SyncHost,
        method: &str,
        url: &str,
        headers: Array,
        body: Option<Uint8Array>,
    ) -> Result<JsValue, JsValue>;
}

/// The settings of one device, as JSON.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    server: String,
    vault_id: String,
    device: String,
    token: String,
    /// The vault key, 64 hex digits.
    key: String,
    /// The persistent device X25519 wrapping secret, 64 hex digits. Older
    /// manual settings may omit it; setup always writes one.
    #[serde(default)]
    wrapping: Option<String>,
    /// The device Ed25519 signing secret, 64 hex digits (docs 4.9).
    #[serde(default)]
    signing: Option<String>,
    /// This device's server device id, when known.
    #[serde(default)]
    device_id: Option<String>,
    /// The pinned key-chain trust as JSON, when chained.
    #[serde(default)]
    trust: Option<String>,
    /// The keys of the epochs from before this browser restored the vault,
    /// sealed for its own wrapping key: `[[epoch, sealed], ...]` as JSON.
    #[serde(default)]
    wraps: Option<String>,
    /// Web server mode only: attachments are fetched when opened.
    #[serde(default)]
    lazy: bool,
}

struct Device {
    vault: VaultId,
    device: String,
    key: VaultKey,
    wrapping: Option<wrapping::WrappingKey>,
    signing: Option<DeviceSigningKey>,
    device_id: Option<pkm_sync::DeviceId>,
    trust: Option<PinnedTrust>,
    wraps: Vec<(pkm_sync::KeyEpoch, String)>,
    lazy: bool,
    server: String,
    token: String,
}

fn settings(json: &str) -> Result<Device, JsError> {
    // Never echo the input: it holds the token and the key.
    let settings: Settings = serde_json::from_str(json).map_err(|error| {
        JsError::new(&format!(
            "invalid sync settings ({})",
            error.classify_name()
        ))
    })?;
    let vault = settings
        .vault_id
        .parse()
        .map_err(|_| JsError::new("invalid vault_id"))?;
    let key =
        parse_key(&settings.key).ok_or_else(|| JsError::new("the key must be 64 hex digits"))?;
    let wrapping = settings
        .wrapping
        .as_deref()
        .map(|text| {
            wrapping::WrappingKey::from_hex(text)
                .ok_or_else(|| JsError::new("the wrapping key must be 64 hex digits"))
        })
        .transpose()?;
    let signing = settings
        .signing
        .as_deref()
        .map(|text| {
            DeviceSigningKey::from_hex(text)
                .ok_or_else(|| JsError::new("the signing key must be 64 hex digits"))
        })
        .transpose()?;
    let device_id = settings
        .device_id
        .as_deref()
        .map(|text| text.parse::<pkm_sync::DeviceId>())
        .transpose()
        .map_err(|_| JsError::new("invalid device_id"))?;
    let trust = settings
        .trust
        .as_deref()
        .map(|text| {
            serde_json::from_str::<PinnedTrust>(text).map_err(|_| JsError::new("invalid trust"))
        })
        .transpose()?;
    let wraps = parse_wraps(settings.wraps.as_deref())?;
    Ok(Device {
        vault,
        device: settings.device,
        key,
        wrapping,
        signing,
        device_id,
        trust,
        wraps,
        lazy: settings.lazy,
        server: settings.server,
        token: settings.token,
    })
}

fn parse_wraps(json: Option<&str>) -> Result<Vec<(pkm_sync::KeyEpoch, String)>, JsError> {
    let wraps: Vec<(String, String)> = json
        .map_or(Ok(Vec::new()), serde_json::from_str)
        .map_err(|_| JsError::new("invalid epoch wraps"))?;
    wraps
        .into_iter()
        .map(|(epoch, sealed)| {
            Ok((
                epoch.parse().map_err(|_| JsError::new("invalid epoch"))?,
                sealed,
            ))
        })
        .collect()
}

/// Adds this browser's own wraps for the epochs the server has none for: it
/// restored the vault after they were published.
fn with_own_wraps(
    mut epochs: pkm_sync::Epochs,
    own: &[(pkm_sync::KeyEpoch, String)],
) -> pkm_sync::Epochs {
    for info in &mut epochs.epochs {
        if info.wrapped.is_none() {
            info.wrapped = own
                .iter()
                .find(|(epoch, _)| *epoch == info.epoch)
                .map(|(_, sealed)| sealed.clone());
        }
    }
    epochs
}

trait ClassifyName {
    fn classify_name(&self) -> &'static str;
}

impl ClassifyName for serde_json::Error {
    fn classify_name(&self) -> &'static str {
        match self.classify() {
            serde_json::error::Category::Io => "unreadable",
            serde_json::error::Category::Syntax | serde_json::error::Category::Eof => "not JSON",
            serde_json::error::Category::Data => "missing, unknown, or mistyped fields",
        }
    }
}

fn parse_key(text: &str) -> Option<VaultKey> {
    if text.len() != 64 || !text.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let mut bytes = [0u8; 32];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).ok()?;
    }
    Some(VaultKey::from_bytes(bytes))
}

/// A new random device wrapping secret, 64 hex digits. The browser stores it
/// only in its wrapped secret store and registers its public half.
#[wasm_bindgen(js_name = newWrappingKey)]
pub fn new_wrapping_key() -> Result<String, JsError> {
    wrapping::WrappingKey::generate()
        .map(|key| key.to_hex())
        .map_err(|error| JsError::new(&error.to_string()))
}

/// The X25519 public half of a wrapping secret, 64 hex digits.
#[wasm_bindgen(js_name = wrappingPublic)]
pub fn wrapping_public(secret: &str) -> Result<String, JsError> {
    wrapping::WrappingKey::from_hex(secret)
        .map(|key| key.public_hex())
        .ok_or_else(|| JsError::new("the wrapping key must be 64 hex digits"))
}

/// A new random device signing secret, 64 hex digits (docs 4.9). The
/// browser stores it in its wrapped secret store like the wrapping key.
#[wasm_bindgen(js_name = newSigningKey)]
pub fn new_signing_key() -> Result<String, JsError> {
    DeviceSigningKey::generate()
        .map(|key| key.to_hex())
        .map_err(|error| JsError::new(&error.to_string()))
}

/// The Ed25519 public half of a signing secret, 64 hex digits.
#[wasm_bindgen(js_name = signingPublic)]
pub fn signing_public(secret: &str) -> Result<String, JsError> {
    DeviceSigningKey::from_hex(secret)
        .map(|key| key.public_hex())
        .ok_or_else(|| JsError::new("the signing key must be 64 hex digits"))
}

/// A new random device id, 32 hex digits, chosen before pairing so the
/// member can admit this exact device in the chain (docs 4.9).
#[wasm_bindgen(js_name = newDeviceId)]
pub fn new_device_id() -> Result<String, JsError> {
    pkm_sync::DeviceId::random()
        .map(|id| id.to_string())
        .map_err(|error| JsError::new(&error.to_string()))
}

/// A new random vault key, 64 hex digits, for the first device of a vault.
/// Wraps every epoch key this device holds (from `GET /epochs`, as JSON) for
/// a new device's wrapping public key; returns `[[epoch, sealed], ...]` as
/// JSON for `SetupSession.approveWith`.
#[wasm_bindgen(js_name = wrapEpochsFor)]
pub fn wrap_epochs_for(
    wrapping_secret: &str,
    epochs_json: &str,
    recipient_public: &str,
    own_wraps: Option<String>,
) -> Result<String, JsError> {
    let wrapping = wrapping::WrappingKey::from_hex(wrapping_secret)
        .ok_or_else(|| JsError::new("the wrapping key must be 64 hex digits"))?;
    let epochs: pkm_sync::Epochs =
        serde_json::from_str(epochs_json).map_err(|_| JsError::new("invalid epochs"))?;
    let epochs = with_own_wraps(epochs, &parse_wraps(own_wraps.as_deref())?);
    let wraps = wrapping::wraps_for_new_device(&wrapping, &epochs, recipient_public)
        .map_err(|error| JsError::new(&error))?;
    serde_json::to_string(&wraps).map_err(|error| JsError::new(&error.to_string()))
}

#[wasm_bindgen(js_name = newVaultKey)]
pub fn new_vault_key() -> Result<String, JsError> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|error| JsError::new(&error.to_string()))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// What one round did, for the page (mirrors the native status fields).
#[derive(Serialize)]
struct Round {
    pulled: usize,
    pushed: usize,
    merged: Vec<String>,
    conflicts: Vec<Conflict>,
    renamed: Vec<(String, String)>,
    converged: bool,
    rewound: bool,
    skipped: Vec<String>,
    /// The server sequence this device has applied.
    server_sequence: u64,
    /// Local changes not yet on the server.
    pending: bool,
    /// The server reports that an ended device still holds the current key.
    rotation_due: bool,
    /// A rotation checkpoint is saved and not finished.
    rotation_pending: bool,
}

#[derive(Serialize)]
struct Conflict {
    note: String,
    kind: String,
}

/// One pending-conflict record, as JSON for the page.
#[derive(Serialize)]
struct PendingOut {
    path: String,
    kind: String,
    base_revision: Option<String>,
    shown_revision: String,
    other_revision: String,
    ranges: Vec<(u64, u64, u64)>,
    binary: bool,
}

/// One retained version in a history listing, as JSON for the page (T17).
#[derive(Serialize)]
struct VersionOut {
    revision: String,
    time: String,
    device: String,
    size: u64,
}

/// The outcome of a round: `{ok: Round}` or `{error: {kind, message}}`.
/// `kind` tells the page whether to retry (`transport`, `replica`) or stop
/// and show the error (`state`, `envelope`, `invalid`).
#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum Outcome {
    Ok(Round),
    Error {
        kind: &'static str,
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        notice: Option<pkm_sync::engine::RestoreNotice>,
    },
}

fn error_outcome(error: SyncError, token: &str) -> Outcome {
    let (kind, message) = match &error {
        SyncError::Transport(_) => ("transport", error.to_string()),
        SyncError::Replica(_) => ("replica", error.to_string()),
        SyncError::State(_) => ("state", error.to_string()),
        SyncError::Envelope(_) => ("envelope", error.to_string()),
        SyncError::Invalid(_) => ("invalid", error.to_string()),
        SyncError::Untrusted(_) => ("untrusted", error.to_string()),
        SyncError::RestoreRequired(notice) => (
            "restore_required",
            format!(
                "The sync server's history is older than this device has seen ({} -> {}). If you restored it from a backup, confirm to continue.",
                notice.old_sequence, notice.new_sequence
            ),
        ),
    };
    Outcome::Error {
        kind,
        notice: match &error {
            SyncError::RestoreRequired(notice) => Some(notice.clone()),
            _ => None,
        },
        message: if token.is_empty() {
            message
        } else {
            message.replace(token, "[token]")
        },
    }
}

async fn web_register(
    transport: &ApiTransport<Fetch<'_>>,
    device: &Device,
) -> Result<(), SyncError> {
    let wrapping = device.wrapping.as_ref().unwrap();
    match (&device.signing, device.device_id) {
        (Some(signing), Some(id)) => {
            let signature =
                signing.sign_wrapping_registration(device.vault, id, &wrapping.public_hex());
            transport
                .register_wrapping(&wrapping.public_hex(), &signature)
                .await
        }
        _ => Err(SyncError::State(
            "this device has no signing key; claim or pair it first".into(),
        )),
    }
}

async fn web_trust(transport: &ApiTransport<Fetch<'_>>, device: &Device) -> Option<PinnedTrust> {
    let stored = device.trust.clone()?;
    let chain = transport.chain().await.ok()?;
    if chain.ops.is_empty() {
        return Some(stored);
    }
    stored.advance_chain(&chain.ops).ok().or(Some(stored))
}

fn web_keyring(
    device: &Device,
    wrapping: &wrapping::WrappingKey,
    epochs: &pkm_sync::Epochs,
    trust: &Option<PinnedTrust>,
) -> Result<KeyRing, SyncError> {
    match (trust, device.device_id) {
        (Some(trust), Some(id)) => wrapping::keyring_from_epochs(
            wrapping,
            device.key.clone(),
            &with_own_wraps(epochs.clone(), &device.wraps),
            trust,
            device.vault,
            id,
        ),
        _ => Err(SyncError::State(
            "this device has no pinned key chain; claim or pair it first".into(),
        )),
    }
}

/// Runs one sync round for the device in `settings` (JSON) and returns the
/// outcome as JSON. `now_ms` is the device clock, used in conflict copy
/// names only.
#[wasm_bindgen(js_name = syncOnce)]
pub async fn sync_once(
    settings_json: String,
    host: SyncHost,
    now_ms: f64,
) -> Result<String, JsError> {
    let device = settings(&settings_json)?;
    let transport = ApiTransport::new(
        Fetch::new(&host),
        &device.server,
        device.vault,
        &device.token,
    );
    let replica = HostReplica(&host);
    let store = HostState(&host);
    let mut rotation_due = false;
    let trust = web_trust(&transport, &device).await;
    let keys = match &device.wrapping {
        Some(wrapping) => {
            if let Err(error) = web_register(&transport, &device).await {
                return Ok(serde_json::to_string(&error_outcome(error, &device.token))?);
            }
            match transport.epochs().await {
                Ok(epochs) => {
                    rotation_due = epochs.rotation_due;
                    match web_keyring(&device, wrapping, &epochs, &trust) {
                        Ok(keys) => keys,
                        Err(error) => {
                            return Ok(serde_json::to_string(&error_outcome(
                                error,
                                &device.token,
                            ))?);
                        }
                    }
                }
                Err(error) => {
                    return Ok(serde_json::to_string(&error_outcome(error, &device.token))?);
                }
            }
        }
        None => KeyRing::single(device.key.clone()),
    };
    let engine = Engine {
        vault: device.vault,
        keys: &keys,
        device: device.device.clone(),
        device_id: device.device_id,
        now_ms: now_ms.max(0.0) as u64,
        transport: &transport,
        replica: &replica,
        store: &store,
        lazy: device.lazy.then_some(lazy_attachment),
    };
    let outcome = match match &trust {
        Some(trust) if !trust.members().is_empty() => {
            let guard = DeviceHistory::new(trust, device.signing.as_ref());
            engine.sync_with(&guard).await
        }
        _ => engine.sync().await,
    } {
        Ok(report) => match store.load().await {
            Ok(state) => {
                let state = state.unwrap_or_default();
                let rotation_pending = match host.load_checkpoint().await {
                    Ok(Some(bytes)) => checkpoint_pending(&bytes),
                    _ => false,
                };
                Outcome::Ok(Round {
                    rotation_due,
                    rotation_pending,
                    pulled: report.pulled,
                    pushed: report.pushed,
                    merged: report.merged,
                    conflicts: report
                        .conflicts
                        .into_iter()
                        .map(|(note, kind)| Conflict { note, kind })
                        .collect(),
                    renamed: report.renamed,
                    converged: report.converged,
                    rewound: report.rewound,
                    skipped: report.skipped,
                    server_sequence: state.applied,
                    pending: state.pending.is_some(),
                })
            }
            Err(error) => error_outcome(error, &device.token),
        },
        Err(error) => error_outcome(error, &device.token),
    };
    serde_json::to_string(&outcome).map_err(|error| JsError::new(&error.to_string()))
}

/// Records the user's explicit decision to continue after a restored
/// server. Only sync state is written; the next round sends local versions.
#[wasm_bindgen(js_name = confirmRestoreOnce)]
pub async fn confirm_restore_once(
    settings_json: String,
    host: SyncHost,
    notice_json: String,
) -> Result<String, JsError> {
    let device = settings(&settings_json)?;
    let notice: pkm_sync::engine::RestoreNotice =
        serde_json::from_str(&notice_json).map_err(|error| JsError::new(&error.to_string()))?;
    let transport = ApiTransport::new(
        Fetch::new(&host),
        &device.server,
        device.vault,
        &device.token,
    );
    let store = HostState(&host);
    let trust = web_trust(&transport, &device).await;
    let result = match &trust {
        Some(trust) if !trust.members().is_empty() => {
            let guard = DeviceHistory::new(trust, device.signing.as_ref());
            pkm_sync::engine::confirm_restore(device.vault, &transport, &store, &notice, &guard)
                .await
        }
        _ => {
            pkm_sync::engine::confirm_restore(
                device.vault,
                &transport,
                &store,
                &notice,
                &pkm_sync::engine::NoGuard,
            )
            .await
        }
    };
    match result {
        Ok(decision) => Ok(serde_json::to_string(&decision)?),
        Err(error) => Ok(serde_json::to_string(&error_outcome(error, &device.token))?),
    }
}

/// Lists the pending-conflict records in the host's sync state (no copy
/// files involved). Returns `{ok: [PendingOut]}` or `{error: {...}}`.
#[wasm_bindgen(js_name = listPending)]
pub async fn list_pending(settings_json: String, host: SyncHost) -> Result<String, JsError> {
    let device = settings(&settings_json)?;
    let (keys, _rotation_due) = match &device.wrapping {
        Some(wrapping) => {
            let transport = ApiTransport::new(
                Fetch::new(&host),
                &device.server,
                device.vault,
                &device.token,
            );
            match transport.epochs().await {
                Ok(epochs) => {
                    match web_keyring(
                        &device,
                        wrapping,
                        &epochs,
                        &web_trust(&transport, &device).await,
                    ) {
                        Ok(keys) => (keys, epochs.rotation_due),
                        Err(error) => {
                            return Ok(serde_json::to_string(&error_outcome(
                                SyncError::Envelope(error.to_string()),
                                &device.token,
                            ))?);
                        }
                    }
                }
                Err(error) => {
                    return Ok(serde_json::to_string(&error_outcome(error, &device.token))?);
                }
            }
        }
        None => (KeyRing::single(device.key.clone()), false),
    };
    let transport = ApiTransport::new(
        Fetch::new(&host),
        &device.server,
        device.vault,
        &device.token,
    );
    let replica = HostReplica(&host);
    let store = HostState(&host);
    let engine = Engine {
        vault: device.vault,
        keys: &keys,
        device: device.device.clone(),
        device_id: device.device_id,
        now_ms: 0,
        transport: &transport,
        replica: &replica,
        store: &store,
        lazy: device.lazy.then_some(lazy_attachment),
    };
    match engine.list_pending_conflicts().await {
        Ok(records) => {
            let out: Vec<PendingOut> = records
                .into_iter()
                .map(|record| PendingOut {
                    path: record.path,
                    kind: record.kind,
                    base_revision: record.base_revision,
                    shown_revision: record.shown_revision,
                    other_revision: record.other_revision,
                    ranges: record.ranges,
                    binary: record.binary,
                })
                .collect();
            Ok(serde_json::json!({"ok": out}).to_string())
        }
        Err(error) => Ok(serde_json::to_string(&error_outcome(error, &device.token))?),
    }
}

/// Answers one pending conflict (`keep_shown` / `keep_other` / `keep_both`)
/// as one revision-checked write. Returns `{ok: bool}` or `{error}`.
#[wasm_bindgen(js_name = resolvePending)]
pub async fn resolve_pending(
    settings_json: String,
    host: SyncHost,
    path: String,
    choice: String,
) -> Result<String, JsError> {
    let device = settings(&settings_json)?;
    let choice = match choice.as_str() {
        "keep_shown" => pkm_sync::engine::ConflictChoice::KeepShown,
        "keep_other" => pkm_sync::engine::ConflictChoice::KeepOther,
        "keep_both" => pkm_sync::engine::ConflictChoice::KeepBoth,
        _ => {
            return Ok(serde_json::json!({"ok": false, "code": "invalid_choice"}).to_string());
        }
    };
    let (keys, _rotation_due) = match &device.wrapping {
        Some(wrapping) => {
            let transport = ApiTransport::new(
                Fetch::new(&host),
                &device.server,
                device.vault,
                &device.token,
            );
            match transport.epochs().await {
                Ok(epochs) => {
                    match web_keyring(
                        &device,
                        wrapping,
                        &epochs,
                        &web_trust(&transport, &device).await,
                    ) {
                        Ok(keys) => (keys, epochs.rotation_due),
                        Err(error) => {
                            return Ok(serde_json::to_string(&error_outcome(
                                SyncError::Envelope(error.to_string()),
                                &device.token,
                            ))?);
                        }
                    }
                }
                Err(error) => {
                    return Ok(serde_json::to_string(&error_outcome(error, &device.token))?);
                }
            }
        }
        None => (KeyRing::single(device.key.clone()), false),
    };
    let transport = ApiTransport::new(
        Fetch::new(&host),
        &device.server,
        device.vault,
        &device.token,
    );
    let replica = HostReplica(&host);
    let store = HostState(&host);
    let engine = Engine {
        vault: device.vault,
        keys: &keys,
        device: device.device.clone(),
        device_id: device.device_id,
        now_ms: 0,
        transport: &transport,
        replica: &replica,
        store: &store,
        lazy: device.lazy.then_some(lazy_attachment),
    };
    match engine.resolve_pending_conflict(&path, choice).await {
        Ok(done) => Ok(serde_json::json!({ "ok": done }).to_string()),
        Err(error) => Ok(serde_json::to_string(&error_outcome(error, &device.token))?),
    }
}

/// The keyring for a history read, built like the pending-conflict
/// reads build theirs.
async fn history_keys(
    device: &Device,
    transport: &ApiTransport<Fetch<'_>>,
) -> Result<KeyRing, JsError> {
    match &device.wrapping {
        Some(wrapping) => match transport.epochs().await {
            Ok(epochs) => web_keyring(
                device,
                wrapping,
                &epochs,
                &web_trust(transport, device).await,
            )
            .map_err(|error| JsError::new(&error.to_string())),
            Err(error) => Err(JsError::new(&error.to_string())),
        },
        None => Ok(KeyRing::single(device.key.clone())),
    }
}

/// Lists a note's retained versions on the server (T17), newest first.
/// Returns `{ok: [VersionOut]}` or `{error}` as JSON.
#[wasm_bindgen(js_name = listNoteVersions)]
pub async fn list_note_versions(
    settings_json: String,
    host: SyncHost,
    path: String,
) -> Result<String, JsError> {
    let device = settings(&settings_json)?;
    let transport = ApiTransport::new(
        Fetch::new(&host),
        &device.server,
        device.vault,
        &device.token,
    );
    let keys = history_keys(&device, &transport).await?;
    let replica = HostReplica(&host);
    let store = HostState(&host);
    let engine = Engine {
        vault: device.vault,
        keys: &keys,
        device: device.device.clone(),
        device_id: device.device_id,
        now_ms: 0,
        transport: &transport,
        replica: &replica,
        store: &store,
        lazy: device.lazy.then_some(lazy_attachment),
    };
    match engine.list_note_versions(&path).await {
        Ok(versions) => {
            let out: Vec<VersionOut> = versions
                .into_iter()
                .map(|version| VersionOut {
                    revision: version.revision,
                    time: version.time,
                    device: version.device,
                    size: version.size,
                })
                .collect();
            Ok(serde_json::json!({ "ok": out }).to_string())
        }
        Err(error) => Ok(serde_json::to_string(&error_outcome(error, &device.token))?),
    }
}

/// Reads one retained version's bytes (T17) as UTF-8 text. Returns
/// `{ok: {path, revision, source}}` or `{error}` as JSON.
#[wasm_bindgen(js_name = readNoteVersion)]
pub async fn read_note_version(
    settings_json: String,
    host: SyncHost,
    path: String,
    revision: String,
) -> Result<String, JsError> {
    let device = settings(&settings_json)?;
    let transport = ApiTransport::new(
        Fetch::new(&host),
        &device.server,
        device.vault,
        &device.token,
    );
    let keys = history_keys(&device, &transport).await?;
    let replica = HostReplica(&host);
    let store = HostState(&host);
    let engine = Engine {
        vault: device.vault,
        keys: &keys,
        device: device.device.clone(),
        device_id: device.device_id,
        now_ms: 0,
        transport: &transport,
        replica: &replica,
        store: &store,
        lazy: device.lazy.then_some(lazy_attachment),
    };
    match engine.read_note_version(&path, &revision).await {
        Ok(bytes) => {
            let source = String::from_utf8(bytes)
                .map_err(|_| JsError::new("this version is not UTF-8 text"))?;
            Ok(serde_json::json!({
                "ok": { "path": path, "revision": revision, "source": source }
            })
            .to_string())
        }
        Err(error) => Ok(serde_json::to_string(&error_outcome(error, &device.token))?),
    }
}

/// What a web session must hold in memory, from the heads' metadata only
/// (web server mode): decrypted paths and sizes, before any note body is
/// downloaded, so a vault too large for the tab is refused up front.
/// Web server mode: notes, bases, and canvases are downloaded at once; every
/// other file is materialized only when the host opens it.
fn lazy_attachment(metadata: &pkm_sync::Metadata) -> bool {
    let lower = metadata.path.to_ascii_lowercase();
    !(lower.ends_with(".md") || lower.ends_with(".base") || lower.ends_with(".canvas"))
}

#[derive(Serialize, Default)]
struct Estimate {
    files: u64,
    notes: u64,
    note_bytes: u64,
    attachments: u64,
    attachment_bytes: u64,
    largest: u64,
}

/// Reads the heads and opens each head's metadata with the device's keyring;
/// returns `{"ok": Estimate}` or `{"error": {kind, message}}` as JSON. No
/// blob is fetched.
#[wasm_bindgen(js_name = estimateVault)]
pub async fn estimate_vault(settings_json: String, host: SyncHost) -> Result<String, JsError> {
    use pkm_sync::engine::Transport as _;
    let device = settings(&settings_json)?;
    let transport = ApiTransport::new(
        Fetch::new(&host),
        &device.server,
        device.vault,
        &device.token,
    );
    let fail = |error: SyncError| -> Result<String, JsError> {
        let Outcome::Error { kind, message, .. } = error_outcome(error, &device.token) else {
            unreachable!()
        };
        Ok(serde_json::json!({"error": {"kind": kind, "message": message}}).to_string())
    };
    let keys = match &device.wrapping {
        Some(wrapping) => match transport.epochs().await {
            Ok(epochs) => {
                match web_keyring(
                    &device,
                    wrapping,
                    &epochs,
                    &web_trust(&transport, &device).await,
                ) {
                    Ok(keys) => keys,
                    Err(error) => return fail(error),
                }
            }
            Err(error) => return fail(error),
        },
        None => KeyRing::single(device.key.clone()),
    };
    let heads = match transport.heads().await {
        Ok(heads) => heads,
        Err(error) => return fail(error),
    };
    let mut estimate = Estimate::default();
    for head in &heads.heads {
        if matches!(head.version.content, pkm_sync::Content::Tombstone) {
            continue;
        }
        let metadata = match pkm_sync::protocol::open_metadata(&keys, device.vault, &head.version) {
            Ok(metadata) => metadata,
            Err(error) => return fail(SyncError::Envelope(error.to_string())),
        };
        estimate.files += 1;
        estimate.largest = estimate.largest.max(metadata.size);
        let lower = metadata.path.to_ascii_lowercase();
        if lower.ends_with(".md") || lower.ends_with(".base") || lower.ends_with(".canvas") {
            estimate.notes += 1;
            estimate.note_bytes += metadata.size;
        } else {
            estimate.attachments += 1;
            // Web server mode keeps attachment metadata only until a view
            // opens one; the opened bytes are checked against the budget then.
            if !device.lazy {
                estimate.attachment_bytes += metadata.size;
            }
        }
    }
    Ok(serde_json::json!({"ok": estimate}).to_string())
}

/// Materializes one lazy attachment for a web server session. The blob is
/// fetched, opened, and checked against the revision only when the host opens
/// the file; no other attachment is downloaded.
#[wasm_bindgen(js_name = materializeOnce)]
pub async fn materialize_once(
    settings_json: String,
    host: SyncHost,
    path: String,
) -> Result<String, JsError> {
    let device = settings(&settings_json)?;
    let transport = ApiTransport::new(
        Fetch::new(&host),
        &device.server,
        device.vault,
        &device.token,
    );
    if device.lazy {
        let keys = match &device.wrapping {
            Some(wrapping) => match transport.epochs().await {
                Ok(epochs) => {
                    match web_keyring(
                        &device,
                        wrapping,
                        &epochs,
                        &web_trust(&transport, &device).await,
                    ) {
                        Ok(keys) => keys,
                        Err(error) => {
                            return Ok(serde_json::to_string(&error_outcome(
                                error,
                                &device.token,
                            ))?);
                        }
                    }
                }
                Err(error) => {
                    return Ok(serde_json::to_string(&error_outcome(error, &device.token))?);
                }
            },
            None => KeyRing::single(device.key.clone()),
        };
        let replica = HostReplica(&host);
        let store = HostState(&host);
        let engine = Engine {
            vault: device.vault,
            keys: &keys,
            device: device.device,
            device_id: device.device_id,
            now_ms: 0,
            transport: &transport,
            replica: &replica,
            store: &store,
            lazy: Some(lazy_attachment),
        };
        return match engine.materialize(&path).await {
            Ok(true) => Ok(serde_json::json!({"ok": true}).to_string()),
            Ok(false) => Ok(serde_json::json!({"ok": false, "code": "not_lazy"}).to_string()),
            Err(error) => Ok(serde_json::to_string(&error_outcome(error, &device.token))?),
        };
    }
    Ok(serde_json::json!({"ok": false, "code": "not_lazy"}).to_string())
}

/// Renames an unopened lazy attachment by changing only its metadata; no blob
/// is fetched. The server and other devices see the rename on the next round.
#[wasm_bindgen(js_name = renameLazyOnce)]
pub async fn rename_lazy_once(
    settings_json: String,
    host: SyncHost,
    from: String,
    to: String,
) -> Result<String, JsError> {
    let device = settings(&settings_json)?;
    let transport = ApiTransport::new(
        Fetch::new(&host),
        &device.server,
        device.vault,
        &device.token,
    );
    if !device.lazy {
        return Ok(serde_json::json!({"ok": false, "code": "not_lazy"}).to_string());
    }
    let keys = match &device.wrapping {
        Some(wrapping) => match transport.epochs().await {
            Ok(epochs) => {
                match web_keyring(
                    &device,
                    wrapping,
                    &epochs,
                    &web_trust(&transport, &device).await,
                ) {
                    Ok(keys) => keys,
                    Err(error) => {
                        return Ok(serde_json::to_string(&error_outcome(error, &device.token))?);
                    }
                }
            }
            Err(error) => return Ok(serde_json::to_string(&error_outcome(error, &device.token))?),
        },
        None => KeyRing::single(device.key.clone()),
    };
    let replica = HostReplica(&host);
    let store = HostState(&host);
    let engine = Engine {
        vault: device.vault,
        keys: &keys,
        device: device.device,
        device_id: device.device_id,
        now_ms: 0,
        transport: &transport,
        replica: &replica,
        store: &store,
        lazy: Some(lazy_attachment),
    };
    match engine.rename_lazy(&from, &to).await {
        Ok(true) => Ok(serde_json::json!({"ok": true}).to_string()),
        Ok(false) => Ok(serde_json::json!({"ok": false, "code": "not_lazy"}).to_string()),
        Err(error) => Ok(serde_json::to_string(&error_outcome(error, &device.token))?),
    }
}

/// Deletes an unopened lazy attachment without fetching its blob. The server
/// records a tombstone that the other devices pull as a delete.
#[wasm_bindgen(js_name = deleteLazyOnce)]
pub async fn delete_lazy_once(
    settings_json: String,
    host: SyncHost,
    path: String,
) -> Result<String, JsError> {
    let device = settings(&settings_json)?;
    let transport = ApiTransport::new(
        Fetch::new(&host),
        &device.server,
        device.vault,
        &device.token,
    );
    if !device.lazy {
        return Ok(serde_json::json!({"ok": false, "code": "not_lazy"}).to_string());
    }
    let keys = match &device.wrapping {
        Some(wrapping) => match transport.epochs().await {
            Ok(epochs) => {
                match web_keyring(
                    &device,
                    wrapping,
                    &epochs,
                    &web_trust(&transport, &device).await,
                ) {
                    Ok(keys) => keys,
                    Err(error) => {
                        return Ok(serde_json::to_string(&error_outcome(error, &device.token))?);
                    }
                }
            }
            Err(error) => return Ok(serde_json::to_string(&error_outcome(error, &device.token))?),
        },
        None => KeyRing::single(device.key.clone()),
    };
    let replica = HostReplica(&host);
    let store = HostState(&host);
    let engine = Engine {
        vault: device.vault,
        keys: &keys,
        device: device.device,
        device_id: device.device_id,
        now_ms: 0,
        transport: &transport,
        replica: &replica,
        store: &store,
        lazy: Some(lazy_attachment),
    };
    match engine.delete_lazy(&path).await {
        Ok(true) => Ok(serde_json::json!({"ok": true}).to_string()),
        Ok(false) => Ok(serde_json::json!({"ok": false, "code": "not_lazy"}).to_string()),
        Err(error) => Ok(serde_json::to_string(&error_outcome(error, &device.token))?),
    }
}

/// Waits up to `seconds` for versions after `after` on the server, and
/// tells whether there are any (or the history was rewound): a cheap way to
/// learn when to sync. Rejects on network and HTTP errors.
#[wasm_bindgen(js_name = waitForChanges)]
pub async fn wait_for_changes(
    settings_json: String,
    host: SyncHost,
    after: f64,
    seconds: f64,
) -> Result<bool, JsError> {
    let device = settings(&settings_json)?;
    let transport = ApiTransport::new(
        Fetch::new(&host),
        &device.server,
        device.vault,
        &device.token,
    );
    transport
        .wait_for_changes(after.max(0.0) as u64, seconds.clamp(0.0, 25.0) as u64)
        .await
        .map_err(|error| {
            let Outcome::Error { message, .. } = error_outcome(error, &device.token) else {
                unreachable!()
            };
            JsError::new(&message)
        })
}

/// Rotates the vault key for this device: a new epoch, every head
/// re-encrypted under it. `fresh` starts a new epoch even when the saved
/// checkpoint is complete (after a session ends); otherwise a complete
/// checkpoint only finishes its cleanup. Returns `{"ok": {epoch, rotated,
/// skipped, done}}`, or `{"error": {kind, message, retry_after}}` where
/// `retry_after` (seconds) is set only for an `HTTP 429` answer. The output
/// never holds key material.
#[wasm_bindgen(js_name = rotateKeys)]
pub async fn rotate_keys(
    settings_json: String,
    host: SyncHost,
    fresh: bool,
) -> Result<String, JsError> {
    let device = settings(&settings_json)?;
    let Some(wrapping) = &device.wrapping else {
        return Ok(
            r#"{"error":{"kind":"state","message":"this device has no wrapping key"}}"#.to_owned(),
        );
    };
    let transport = ApiTransport::new(
        Fetch::new(&host),
        &device.server,
        device.vault,
        &device.token,
    );
    if let Err(error) = web_register(&transport, &device).await {
        return Ok(rotation_failure(error, &device.token, &transport));
    }
    let result = match (
        &device.signing,
        device.device_id,
        web_trust(&transport, &device).await,
    ) {
        (Some(signing), Some(id), Some(trust)) => {
            if fresh {
                rotate_fresh(
                    &transport,
                    device.vault,
                    id,
                    wrapping,
                    signing,
                    &trust,
                    device.key.clone(),
                    &host,
                    None,
                )
                .await
            } else {
                rotate(
                    &transport,
                    device.vault,
                    id,
                    wrapping,
                    signing,
                    &trust,
                    device.key.clone(),
                    &host,
                    None,
                )
                .await
            }
        }
        _ => Err(SyncError::State(
            "this device has no pinned key chain; claim or pair it first".into(),
        )),
    };
    Ok(match result {
        Ok(report) => serde_json::json!({"ok": {
            "epoch": report.epoch.to_string(),
            "rotated": report.rotated,
            "skipped": report.skipped,
            "done": report.done,
        }})
        .to_string(),
        Err(error) => rotation_failure(error, &device.token, &transport),
    })
}

fn rotation_failure(error: SyncError, token: &str, transport: &ApiTransport<Fetch<'_>>) -> String {
    let Outcome::Error { kind, message, .. } = error_outcome(error, token) else {
        unreachable!("error_outcome always returns an error")
    };
    // Only a rate-limited epoch publish carries a wait for the page to honor.
    let retry_after = transport
        .http()
        .retry_after
        .get()
        .filter(|_| message.contains("HTTP 429"));
    serde_json::json!({"error": {"kind": kind, "message": message, "retry_after": retry_after}})
        .to_string()
}

/// The schedule for rotations a device starts because the server reports
/// `rotation_due`: at least `spacing_ms` between starts, and at most
/// `per_day` in any 24 hours. The page asks `tryStart(now_ms)` before it
/// runs `rotateKeys`; a refused start is not recorded.
#[wasm_bindgen]
pub struct RotationPolicy {
    due: DueRotations,
}

#[wasm_bindgen]
impl RotationPolicy {
    #[wasm_bindgen(constructor)]
    pub fn new(spacing_ms: f64, per_day: u32) -> RotationPolicy {
        RotationPolicy {
            due: DueRotations::new(spacing_ms.max(0.0) as u64, per_day as usize),
        }
    }

    /// Whether a rotation may start at `now_ms` (the device clock); if so, it
    /// is recorded as started.
    #[wasm_bindgen(js_name = tryStart)]
    pub fn try_start(&mut self, now_ms: f64) -> bool {
        self.due.try_start(now_ms.max(0.0) as u64)
    }
}

// ----- The host behind the engine's traits -----

fn message(error: JsValue) -> String {
    error
        .dyn_ref::<js_sys::Error>()
        .map(|error| String::from(error.message()))
        .or_else(|| error.as_string())
        .unwrap_or_else(|| "the page's storage failed".into())
}

fn bytes(value: JsValue) -> Option<Vec<u8>> {
    value
        .dyn_into::<Uint8Array>()
        .ok()
        .map(|array| array.to_vec())
}

fn strings(value: &JsValue) -> Option<Vec<String>> {
    Array::is_array(value).then(|| {
        Array::from(value)
            .iter()
            .filter_map(|item| item.as_string())
            .collect()
    })
}

/// Per file: the revision of the text that decided, and whether it stays.
type Known = HashMap<String, (Option<String>, bool)>;

struct HostReplica<'a>(&'a SyncHost);

thread_local! {
    /// What the patterns that look into a note said: the patterns, and by
    /// path the revision of the text that decides with the answer.
    static INSIDES: RefCell<(String, Known)> = RefCell::default();
}

impl HostReplica<'_> {
    async fn device(&self) -> Result<Option<Vec<u8>>, SyncError> {
        let value = self.0.device_settings().await;
        let value = value.map_err(|error| SyncError::Replica(message(error)))?;
        Ok(value
            .dyn_into::<Uint8Array>()
            .ok()
            .map(|bytes| bytes.to_vec()))
    }

    /// Leaves out the files that are kept here for what is in them.
    async fn look_inside(&self, files: &mut Vec<(String, String)>) {
        let settings = self.read(SETTINGS_PATH).await.ok();
        let rules = SyncRules::new(SyncSettings::parse(settings.as_deref()));
        if !rules.looks_inside() {
            INSIDES.set(Default::default());
            return;
        }
        let asked = format!("{:?}", rules.settings());
        let (was, mut known) = INSIDES.take();
        if was != asked {
            known.clear();
        }
        let revisions: HashMap<String, String> = files.iter().cloned().collect();
        let mut next = HashMap::new();
        let mut unsure = Vec::new();
        for path in revisions.keys() {
            let decides = decided_by(path);
            let revision = decides.as_ref().and_then(|path| revisions.get(path));
            let kept = match (known.remove(path), &decides, revision) {
                (Some((was, kept)), ..) if was.as_ref() == revision => kept,
                (_, Some(decides), Some(revision)) => match self.read(decides).await {
                    Ok(bytes) if revision_of(&bytes) == *revision => {
                        rules.excluded_with(path, Some(&text_from(&bytes)))
                    }
                    // Nothing is known of the text that was listed: the file
                    // stays here this time, and is asked about again.
                    _ => {
                        unsure.push(path.clone());
                        continue;
                    }
                },
                _ => rules.excluded_with(path, None),
            };
            next.insert(path.clone(), (revision.cloned(), kept));
        }
        // Kept under no revision, so that the next listing looks again.
        next.extend(
            unsure
                .into_iter()
                .map(|path| (path, (Some(String::new()), true))),
        );
        files.retain(|(path, _)| !next.get(path).is_some_and(|(_, kept)| *kept));
        INSIDES.set((asked, next));
    }
}

impl Replica for HostReplica<'_> {
    async fn list(&self) -> Result<Vec<(String, String)>, SyncError> {
        let bad = || SyncError::Replica("list() must return [path, revision] pairs".into());
        let value = self
            .0
            .list()
            .await
            .map_err(|e| SyncError::Replica(message(e)))?;
        if !Array::is_array(&value) {
            return Err(bad());
        }
        let mut files: Vec<(String, String)> = Array::from(&value)
            .iter()
            .map(|pair| match strings(&pair).as_deref() {
                Some([path, revision]) => Ok((path.clone(), revision.clone())),
                _ => Err(bad()),
            })
            .collect::<Result<_, _>>()?;
        self.look_inside(&mut files).await;
        Ok(files)
    }

    async fn oversized(&self) -> Result<Vec<String>, SyncError> {
        let value = self
            .0
            .oversized()
            .await
            .map_err(|e| SyncError::Replica(message(e)))?;
        strings(&value).ok_or_else(|| SyncError::Replica("oversized() must return paths".into()))
    }

    async fn left_out(&self) -> Result<Vec<String>, SyncError> {
        Ok(INSIDES.with_borrow(|(_, known)| {
            let kept = known.iter().filter(|(_, (_, kept))| *kept);
            kept.map(|(path, _)| path.clone()).collect()
        }))
    }

    async fn hides(&self) -> Result<bool, SyncError> {
        let device = self.device().await?;
        DeviceSettings::took_away(device.as_deref()).map_err(SyncError::Replica)
    }

    async fn stop_hiding(&self) -> Result<(), SyncError> {
        let device = self.device().await?;
        let Some(text) = DeviceSettings::marked(device.as_deref(), false) else {
            return Ok(());
        };
        let expected = device.as_deref().map(revision_of);
        self.write(DEVICE_PATH, text.as_bytes(), expected.as_deref())
            .await
    }

    async fn read(&self, path: &str) -> Result<Vec<u8>, SyncError> {
        let value = self
            .0
            .read(path)
            .await
            .map_err(|e| SyncError::Replica(message(e)))?;
        bytes(value).ok_or_else(|| SyncError::Replica("read() must return a Uint8Array".into()))
    }

    async fn write(
        &self,
        path: &str,
        data: &[u8],
        expected: Option<&str>,
    ) -> Result<(), SyncError> {
        self.0
            .write(path, Uint8Array::from(data), expected.map(str::to_owned))
            .await
            .map(|_| ())
            .map_err(|e| SyncError::Replica(message(e)))
    }

    async fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), SyncError> {
        self.0
            .rename(from, to, expected)
            .await
            .map(|_| ())
            .map_err(|e| SyncError::Replica(message(e)))
    }

    async fn delete(&self, path: &str, expected: &str) -> Result<(), SyncError> {
        self.0
            .remove(path, expected)
            .await
            .map(|_| ())
            .map_err(|e| SyncError::Replica(message(e)))
    }
}

struct HostState<'a>(&'a SyncHost);

fn state_error(error: JsValue) -> SyncError {
    SyncError::State(message(error))
}

impl StateStore for HostState<'_> {
    async fn load(&self) -> Result<Option<SyncState>, SyncError> {
        let value = self.0.load_state().await.map_err(state_error)?;
        if value.is_null() || value.is_undefined() {
            return Ok(None);
        }
        let json = value
            .as_string()
            .ok_or_else(|| SyncError::State("loadState() must return a string".into()))?;
        serde_json::from_str(&json)
            .map(Some)
            .map_err(|error| SyncError::State(format!("unreadable sync state: {error}")))
    }

    async fn save(&self, state: &SyncState) -> Result<(), SyncError> {
        let json =
            serde_json::to_string(state).map_err(|error| SyncError::State(error.to_string()))?;
        self.0
            .save_state(&json)
            .await
            .map(|_| ())
            .map_err(state_error)
    }

    async fn save_base(&self, revision: &str, data: &[u8]) -> Result<(), SyncError> {
        self.0
            .save_base(revision, Uint8Array::from(data))
            .await
            .map(|_| ())
            .map_err(state_error)
    }

    async fn load_base(&self, revision: &str) -> Result<Option<Vec<u8>>, SyncError> {
        let value = self.0.load_base(revision).await.map_err(state_error)?;
        if value.is_null() || value.is_undefined() {
            return Ok(None);
        }
        bytes(value)
            .map(Some)
            .ok_or_else(|| SyncError::State("loadBase() must return a Uint8Array or null".into()))
    }

    async fn list_bases(&self) -> Result<Vec<String>, SyncError> {
        let value = self.0.list_bases().await.map_err(state_error)?;
        let names = value
            .dyn_into::<Array>()
            .map_err(|_| SyncError::State("listBases() must return an array".into()))?;
        Ok(names.iter().filter_map(|name| name.as_string()).collect())
    }

    async fn remove_base(&self, revision: &str) -> Result<(), SyncError> {
        let removed = self.0.remove_base(revision).await;
        removed.map(|_| ()).map_err(state_error)
    }

    async fn load_seen(&self, shard: &str) -> Result<Vec<u8>, SyncError> {
        let value = self.0.load_seen(shard).await.map_err(state_error)?;
        if value.is_null() || value.is_undefined() {
            return Ok(Vec::new());
        }
        bytes(value)
            .ok_or_else(|| SyncError::State("loadSeen() must return a Uint8Array or null".into()))
    }

    async fn save_seen(&self, shard: &str, data: &[u8]) -> Result<(), SyncError> {
        let saved = self.0.save_seen(shard, Uint8Array::from(data)).await;
        saved.map(|_| ()).map_err(state_error)
    }

    async fn save_outgoing(&self, blob: BlobId, data: &[u8]) -> Result<(), SyncError> {
        self.0
            .save_outgoing(&blob.to_string(), Uint8Array::from(data))
            .await
            .map(|_| ())
            .map_err(state_error)
    }

    async fn load_outgoing(&self, blob: BlobId) -> Result<Vec<u8>, SyncError> {
        let value = self
            .0
            .load_outgoing(&blob.to_string())
            .await
            .map_err(state_error)?;
        bytes(value)
            .ok_or_else(|| SyncError::State("loadOutgoing() must return a Uint8Array".into()))
    }

    async fn clear_outgoing(&self) -> Result<(), SyncError> {
        self.0
            .clear_outgoing()
            .await
            .map(|_| ())
            .map_err(state_error)
    }
}

impl CheckpointStore for SyncHost {
    async fn load_checkpoint(&self) -> Result<Option<Vec<u8>>, SyncError> {
        let value = self.load_rotation().await.map_err(state_error)?;
        if value.is_null() || value.is_undefined() {
            return Ok(None);
        }
        bytes(value).map(Some).ok_or_else(|| {
            SyncError::State("loadRotation() must return a Uint8Array or null".into())
        })
    }

    async fn save_checkpoint(&self, data: &[u8]) -> Result<(), SyncError> {
        self.save_rotation(Uint8Array::from(data))
            .await
            .map(|_| ())
            .map_err(state_error)
    }
}

/// The page's `request` as the HTTP client. `retry_after` is the
/// `Retry-After` of the latest response, when the page reported one.
struct Fetch<'a> {
    host: &'a SyncHost,
    retry_after: Cell<Option<u64>>,
}

impl<'a> Fetch<'a> {
    fn new(host: &'a SyncHost) -> Self {
        Self {
            host,
            retry_after: Cell::new(None),
        }
    }
}

impl Http for Fetch<'_> {
    async fn request(
        &self,
        method: &str,
        url: &str,
        headers: &[(&str, &str)],
        body: Option<&[u8]>,
    ) -> Result<(u16, Vec<u8>), SyncError> {
        let pairs = Array::new();
        for (name, value) in headers {
            pairs.push(&Array::of2(
                &JsValue::from_str(name),
                &JsValue::from_str(value),
            ));
        }
        let response = self
            .host
            .request(method, url, pairs, body.map(Uint8Array::from))
            .await
            .map_err(|e| SyncError::Transport(message(e)))?;
        let bad = || SyncError::Transport("request() must return {status, body}".into());
        let status = Reflect::get(&response, &"status".into())
            .ok()
            .and_then(|status| status.as_f64())
            .filter(|status| (100.0..600.0).contains(status))
            .ok_or_else(bad)? as u16;
        let body = Reflect::get(&response, &"body".into())
            .ok()
            .and_then(bytes)
            .ok_or_else(bad)?;
        self.retry_after.set(
            Reflect::get(&response, &"retryAfter".into())
                .ok()
                .and_then(|seconds| seconds.as_f64())
                .filter(|seconds| seconds.is_finite() && *seconds >= 0.0)
                .map(|seconds| seconds as u64),
        );
        Ok((status, body))
    }
}

// ----- Randomness -----

/// getrandom's custom backend (see `.cargo/config.toml`): the browser's
/// `crypto.getRandomValues`, at most 65536 bytes per call.
#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
#[unsafe(no_mangle)]
unsafe extern "Rust" fn __getrandom_v03_custom(
    dest: *mut u8,
    len: usize,
) -> Result<(), getrandom::Error> {
    #[wasm_bindgen]
    extern "C" {
        #[wasm_bindgen(js_namespace = crypto, js_name = getRandomValues, catch)]
        fn get_random_values(buffer: &Uint8Array) -> Result<JsValue, JsValue>;
    }
    // SAFETY: getrandom passes a valid, writable buffer of `len` bytes.
    let dest = unsafe { std::slice::from_raw_parts_mut(dest, len) };
    for chunk in dest.chunks_mut(65536) {
        let buffer = Uint8Array::new_with_length(chunk.len() as u32);
        get_random_values(&buffer).map_err(|_| getrandom::Error::UNSUPPORTED)?;
        buffer.copy_to(chunk);
    }
    Ok(())
}

// ---- Server setup, over the shared sans-IO core -------------------------
//
// The browser worker owns this session. Secrets (the bearer token and the
// content key) enter from the worker's wrapped store and never leave it:
// only `next()` requests carry them, and only the worker sees those.

use base64::{Engine as _, engine::general_purpose::STANDARD};
use pkm_pairing::SystemRng;
use pkm_sync_setup::{HttpRequest, Next as CoreNext, SetupResult as CoreSetupResult, SetupState};

#[derive(Serialize)]
struct RequestView {
    kind: &'static str,
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
}

fn request_view(request: &HttpRequest) -> RequestView {
    RequestView {
        kind: "request",
        method: request.method.to_owned(),
        path: request.path.clone(),
        headers: request.headers.clone(),
        body: request.body.as_ref().map(|body| STANDARD.encode(body)),
    }
}

fn done_view(result: CoreSetupResult) -> serde_json::Value {
    let credentials = |outcome: &str, credentials: pkm_sync_setup::Credentials| {
        serde_json::json!({
            "kind": "done",
            "outcome": outcome,
            "server": credentials.server,
            "vault_id": credentials.vault_id.to_string(),
            "device_id": credentials.device_id.map(|id| id.to_string()),
            "key": credentials
                .key
                .as_bytes()
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>(),
            "token": credentials.token,
            "root_signing_public": credentials.root_signing_public,
            "trust": credentials.trust.as_ref().and_then(|trust| serde_json::to_string(trust).ok()),
            "session": credentials.session.map(|grant| serde_json::json!({
                "device_id": grant.device_id,
                "expires_at": grant.expires_at,
                "read_only": grant.read_only,
                "bootstrap": grant.bootstrap,
            })),
        })
    };
    match result {
        CoreSetupResult::Claimed(found) => credentials("claimed", found),
        CoreSetupResult::Joined(found) => credentials("joined", found),
        CoreSetupResult::Approved { name } => serde_json::json!({
            "kind": "done", "outcome": "approved", "name": name
        }),
        CoreSetupResult::Refused => serde_json::json!({
            "kind": "done", "outcome": "refused"
        }),
        CoreSetupResult::Cancelled => serde_json::json!({
            "kind": "done", "outcome": "cancelled"
        }),
        CoreSetupResult::Devices(devices) => serde_json::json!({
            "kind": "done",
            "outcome": "devices",
            "devices": devices.into_iter().map(|device| serde_json::json!({
                "device": device.device.to_string(),
                "name": device.name,
                "revoked": device.revoked,
            })).collect::<Vec<_>>(),
        }),
        CoreSetupResult::Removed => serde_json::json!({
            "kind": "done", "outcome": "removed"
        }),
    }
}

fn next_view(next: CoreNext) -> serde_json::Value {
    match next {
        CoreNext::Request(request) => {
            serde_json::to_value(request_view(&request)).unwrap_or_default()
        }
        CoreNext::Wait { after, then } => serde_json::json!({
            "kind": "wait",
            "after_ms": after.as_millis() as u64,
            "request": request_view(&then),
        }),
        CoreNext::NeedApproval {
            name,
            fingerprint,
            session,
            public,
            signing,
            joiner_device,
        } => serde_json::json!({
            "kind": "approval", "name": name, "fingerprint": fingerprint,
            "session": session, "public": public,
            "signing": signing, "joiner_device": joiner_device.map(|id| id.to_string()),
        }),
        CoreNext::Done(result) => done_view(result),
        CoreNext::Failed(error) => serde_json::json!({
            "kind": "failed",
            "code": format!("{error:?}"),
            "message": error.to_string(),
        }),
    }
}

/// One server setup operation. Build it in the sync worker, then alternate
/// `next()` and `handle()` with `fetch`.
#[wasm_bindgen]
pub struct SetupSession {
    state: Option<SetupState>,
}

#[wasm_bindgen]
impl SetupSession {
    /// Claims with a signed genesis op passed as JSON (docs 4.9).
    #[wasm_bindgen(js_name = claim)]
    pub fn claim(
        server: &str,
        setup_code: &str,
        name: &str,
        key: &str,
        recovery_public: &str,
        genesis_json: &str,
    ) -> Result<SetupSession, JsError> {
        let key = parse_key(key).ok_or_else(|| JsError::new("the key must be 64 hex digits"))?;
        let genesis: pkm_sync::ChainOp =
            serde_json::from_str(genesis_json).map_err(|_| JsError::new("invalid genesis op"))?;
        let state = SetupState::claim(
            server,
            setup_code,
            name,
            *key.as_bytes(),
            Some(recovery_public.to_owned()),
            genesis,
        )
        .map_err(|error| JsError::new(&error.to_string()))?;
        Ok(Self { state: Some(state) })
    }

    /// Lets a passphrase open the claimed vault too; both values come from
    /// `SetupKit.sealFor`.
    #[wasm_bindgen(js_name = withPassphrase)]
    pub fn with_passphrase(&mut self, sealed_json: &str) -> Result<(), JsError> {
        let invalid = || JsError::new("invalid passphrase box");
        let (shown, sealed): (String, String) =
            serde_json::from_str(sealed_json).map_err(|_| invalid())?;
        let sealed = STANDARD.decode(sealed).map_err(|_| invalid())?;
        self.state = self
            .state
            .take()
            .map(|state| state.with_passphrase(shown, sealed));
        Ok(())
    }

    /// Opens an existing vault with its kit (docs 4.9): this browser's `Add`
    /// op, signed by the kit's owner key, is the only credential.
    #[wasm_bindgen(js_name = recover)]
    pub fn recover(
        server: &str,
        name: &str,
        kit: &SetupKit,
        signing_public: &str,
        wrapping_public: &str,
        device_id: &str,
    ) -> Result<SetupSession, JsError> {
        let device = device_id
            .parse()
            .map_err(|_| JsError::new("invalid device id"))?;
        let add = DeviceSigningKey::from_bytes(kit.kit.owner_signing_secret("")).sign_add(
            Vec::new(),
            device,
            signing_public,
            wrapping_public,
        );
        let state = SetupState::recover(
            server,
            name,
            kit.kit.server_content_key(""),
            kit.kit.recovery_public(""),
            add,
        )
        .map_err(|error| JsError::new(&error.to_string()))?;
        Ok(Self { state: Some(state) })
    }

    /// Builds the genesis op JSON for a first device (docs 4.9): owner
    /// secret, signing secret, wrapping public, and device id as hex.
    #[wasm_bindgen(js_name = genesisFor)]
    pub fn genesis_for(
        owner_secret: &str,
        signing_public: &str,
        wrapping_public: &str,
        device_id: &str,
    ) -> Result<String, JsError> {
        let owner = DeviceSigningKey::from_hex(owner_secret)
            .ok_or_else(|| JsError::new("invalid owner key"))?;
        let device: pkm_sync::DeviceId = device_id
            .parse()
            .map_err(|_| JsError::new("invalid device id"))?;
        let op = owner.sign_create(&owner.public_hex(), device, signing_public, wrapping_public);
        serde_json::to_string(&op).map_err(|error| JsError::new(&error.to_string()))
    }

    /// Signs a member `Add` op JSON for a joiner (docs 4.9).
    #[wasm_bindgen(js_name = addOpFor)]
    pub fn add_op_for(
        signing_secret: &str,
        parents_json: &str,
        device_id: &str,
        signing_public: &str,
        wrapping_public: &str,
    ) -> Result<String, JsError> {
        let signer = DeviceSigningKey::from_hex(signing_secret)
            .ok_or_else(|| JsError::new("invalid signing key"))?;
        let parents: Vec<String> =
            serde_json::from_str(parents_json).map_err(|_| JsError::new("invalid parents"))?;
        let device: pkm_sync::DeviceId = device_id
            .parse()
            .map_err(|_| JsError::new("invalid device id"))?;
        let op = signer.sign_add(parents, device, signing_public, wrapping_public);
        serde_json::to_string(&op).map_err(|error| JsError::new(&error.to_string()))
    }

    #[wasm_bindgen(js_name = join)]
    pub fn join(
        address: &str,
        code: &str,
        name: &str,
        wrapping_public: &str,
        signing_public: &str,
        device_id: &str,
    ) -> Result<SetupSession, JsError> {
        let device: pkm_sync::DeviceId = device_id
            .parse()
            .map_err(|_| JsError::new("invalid device id"))?;
        let state = SetupState::join_chained(
            address,
            code,
            name,
            wrapping_public.to_owned(),
            signing_public.to_owned(),
            device,
        )
        .map_err(|error| JsError::new(&error.to_string()))?;
        Ok(Self { state: Some(state) })
    }

    /// Joins as a web session (web server mode). The result carries
    /// `session: {device_id, expires_at, read_only, bootstrap}`.
    #[wasm_bindgen(js_name = joinSession)]
    pub fn join_session(
        address: &str,
        code: &str,
        name: &str,
        wrapping_public: &str,
        signing_public: &str,
    ) -> Result<SetupSession, JsError> {
        let state = SetupState::join_session(
            address,
            code,
            name,
            wrapping_public.to_owned(),
            signing_public.to_owned(),
        )
        .map_err(|error| JsError::new(&error.to_string()))?;
        Ok(Self { state: Some(state) })
    }

    #[wasm_bindgen(js_name = pairing)]
    pub fn pairing(
        server: &str,
        vault_id: &str,
        token: &str,
        key: &str,
        now: f64,
    ) -> Result<SetupSession, JsError> {
        let vault = vault_id
            .parse()
            .map_err(|_| JsError::new("invalid vault_id"))?;
        let key = parse_key(key).ok_or_else(|| JsError::new("the key must be 64 hex digits"))?;
        let state = SetupState::add(
            server,
            vault,
            token,
            *key.as_bytes(),
            now.max(0.0) as u64,
            &mut SystemRng,
        )
        .map_err(|error| JsError::new(&error.to_string()))?;
        Ok(Self { state: Some(state) })
    }

    #[wasm_bindgen(js_name = devices)]
    pub fn devices(server: &str, vault_id: &str, token: &str) -> Result<SetupSession, JsError> {
        let vault = vault_id
            .parse()
            .map_err(|_| JsError::new("invalid vault_id"))?;
        Ok(Self {
            state: Some(
                SetupState::devices(server, vault, token)
                    .map_err(|error| JsError::new(&error.to_string()))?,
            ),
        })
    }

    #[wasm_bindgen(js_name = remove)]
    pub fn remove(
        server: &str,
        vault_id: &str,
        token: &str,
        device: &str,
    ) -> Result<SetupSession, JsError> {
        let vault = vault_id
            .parse()
            .map_err(|_| JsError::new("invalid vault_id"))?;
        let device = device
            .parse()
            .map_err(|_| JsError::new("invalid device id"))?;
        Ok(Self {
            state: Some(
                SetupState::remove(server, vault, token, device)
                    .map_err(|error| JsError::new(&error.to_string()))?,
            ),
        })
    }

    /// The next HTTP request, or the wait/approval/done/failure event.
    pub fn next(&self) -> Result<String, JsError> {
        let state = self
            .state
            .as_ref()
            .ok_or_else(|| JsError::new("the setup session is finished"))?;
        let request = state
            .build_request()
            .map_err(|error| JsError::new(&error.to_string()))?;
        serde_json::to_string(&next_view(CoreNext::Request(request)))
            .map_err(|_| JsError::new("the setup request could not be encoded"))
    }

    /// Handles one response and returns the next event as JSON.
    #[wasm_bindgen(js_name = handleResponse)]
    pub fn handle_response(&mut self, status: u16, body: &[u8]) -> Result<String, JsError> {
        let state = self
            .state
            .as_mut()
            .ok_or_else(|| JsError::new("the setup session is finished"))?;
        let next = state.handle_response(status, &[], body);
        serde_json::to_string(&next_view(next))
            .map_err(|_| JsError::new("the setup response could not be encoded"))
    }

    #[wasm_bindgen(js_name = offer)]
    pub fn offer(&self) -> Result<String, JsError> {
        let state = self
            .state
            .as_ref()
            .ok_or_else(|| JsError::new("the setup session is finished"))?;
        serde_json::to_string(&state.offer())
            .map_err(|_| JsError::new("the offer could not be encoded"))
    }

    pub fn status(&self) -> Result<String, JsError> {
        let state = self
            .state
            .as_ref()
            .ok_or_else(|| JsError::new("the setup session is finished"))?;
        serde_json::to_string(&state.status())
            .map_err(|_| JsError::new("the status could not be encoded"))
    }

    pub fn approve(&mut self, approve: bool) -> Result<(), JsError> {
        let state = self
            .state
            .as_mut()
            .ok_or_else(|| JsError::new("the setup session is finished"))?;
        state
            .approve(approve)
            .map_err(|error| JsError::new(&error.to_string()))
    }

    /// Approves with options as JSON: `{lease_seconds?, read_only?,
    /// bootstrap?, wraps: [[epoch, sealed], ...]}` (see `wrapEpochsFor`).
    #[wasm_bindgen(js_name = approveWith)]
    pub fn approve_with(&mut self, approve: bool, options: &str) -> Result<(), JsError> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Options {
            #[serde(default)]
            lease_seconds: Option<u64>,
            #[serde(default)]
            read_only: bool,
            #[serde(default)]
            bootstrap: Option<String>,
            #[serde(default)]
            wraps: Vec<(String, String)>,
            #[serde(default)]
            chain_add: Option<String>,
            #[serde(default)]
            root_signing_public: Option<String>,
            #[serde(default)]
            trust: Option<String>,
        }
        let options: Options =
            serde_json::from_str(options).map_err(|_| JsError::new("invalid approval options"))?;
        let state = self
            .state
            .as_mut()
            .ok_or_else(|| JsError::new("the setup session is finished"))?;
        state
            .approve_with(
                approve,
                pkm_sync_setup::ApproveOptions {
                    lease_seconds: options.lease_seconds,
                    read_only: options.read_only,
                    wraps: options.wraps,
                    bootstrap: options.bootstrap,
                    chain_add: options
                        .chain_add
                        .as_deref()
                        .and_then(|text| serde_json::from_str(text).ok()),
                    root_signing_public: options.root_signing_public,
                    trust: options
                        .trust
                        .as_deref()
                        .and_then(|text| serde_json::from_str(text).ok()),
                },
            )
            .map_err(|error| JsError::new(&error.to_string()))
    }

    pub fn cancel(&mut self) -> Result<(), JsError> {
        let state = self
            .state
            .as_mut()
            .ok_or_else(|| JsError::new("the setup session is finished"))?;
        state
            .cancel()
            .map_err(|error| JsError::new(&error.to_string()))
    }

    #[wasm_bindgen(js_name = tick)]
    pub fn tick(&mut self, now: f64) -> Result<Option<String>, JsError> {
        let state = self
            .state
            .as_mut()
            .ok_or_else(|| JsError::new("the setup session is finished"))?;
        match state.tick(now.max(0.0) as u64) {
            Some(next) => serde_json::to_string(&next_view(next))
                .map(Some)
                .map_err(|_| JsError::new("the setup expiry could not be encoded")),
            None => Ok(None),
        }
    }
}

#[cfg(test)]
mod setup_tests {
    use super::*;

    #[test]
    fn claim_builds_a_json_request_without_debuggable_secrets() {
        let owner = DeviceSigningKey::from_bytes([0x21; 32]);
        let genesis = owner.sign_create(
            &owner.public_hex(),
            pkm_sync::DeviceId::from_bytes([0xD1; 16]),
            &"44".repeat(32),
            &"55".repeat(32),
        );
        let genesis_json = serde_json::to_string(&genesis).unwrap();
        let session = SetupSession::claim(
            "http://127.0.0.1:1",
            "123456",
            "Browser",
            "1111111111111111111111111111111111111111111111111111111111111111",
            "2222222222222222222222222222222222222222222222222222222222222222",
            &genesis_json,
        )
        .unwrap();
        let value: serde_json::Value = serde_json::from_str(&session.next().unwrap()).unwrap();
        assert_eq!(value["kind"], "request");
        assert_eq!(value["method"], "POST");
        assert_eq!(value["path"], "/v1/setup");
        assert!(!value.to_string().contains("111111111111"));
    }

    #[test]
    fn join_builds_a_mailbox_request() {
        let session = SetupSession::join(
            "http://127.0.0.1:1/v1/pairing/slot-a",
            "123456",
            "Browser",
            "3333333333333333333333333333333333333333333333333333333333333333",
            "4444444444444444444444444444444444444444444444444444444444444444",
            "55555555555555555555555555555555",
        )
        .unwrap();
        let value: serde_json::Value = serde_json::from_str(&session.next().unwrap()).unwrap();
        assert_eq!(value["method"], "POST");
        assert_eq!(value["path"], "/v1/pairing/slot-a/messages");
        assert!(value["body"].as_str().is_some_and(|body| !body.is_empty()));
    }

    #[test]
    fn pairing_response_exposes_the_offer_and_status() {
        let mut session = SetupSession::pairing(
            "http://127.0.0.1:1",
            "11111111111111111111111111111111",
            "marker-token",
            "2222222222222222222222222222222222222222222222222222222222222222",
            0.0,
        )
        .unwrap();
        let value: serde_json::Value = serde_json::from_str(&session.next().unwrap()).unwrap();
        assert_eq!(value["method"], "POST");
        let body = br#"{"slot":"slot-b","join_url":"http://127.0.0.1:1/v1/pairing/slot-b","expires_at":60}"#;
        let next: serde_json::Value =
            serde_json::from_str(&session.handle_response(200, body).unwrap()).unwrap();
        assert_eq!(next["kind"], "wait");
        let offer: serde_json::Value = serde_json::from_str(&session.offer().unwrap()).unwrap();
        assert_eq!(offer["slot"], "slot-b");
        let status: serde_json::Value = serde_json::from_str(&session.status().unwrap()).unwrap();
        assert_eq!(status["state"], "waiting");
    }
}

// ---- The shared recovery kit ---------------------------------------------
//
// The words and both derived keys are the same Rust code as the desktop.
// Only the kit view crosses to the page; the draft key stays in the worker.

use pkm_mesh::RecoveryKit;

#[wasm_bindgen]
pub struct SetupKit {
    kit: RecoveryKit,
    challenge: [usize; 3],
}

#[wasm_bindgen]
impl SetupKit {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Result<SetupKit, JsError> {
        Ok(Self {
            kit: RecoveryKit::generate(),
            challenge: Self::random_challenge()?,
        })
    }

    /// The words sealed so that `passphrase` alone opens them too (docs
    /// 4.12), for `SetupSession.withPassphrase`. `salt` is the server's.
    #[wasm_bindgen(js_name = sealFor)]
    pub fn seal_for(&self, passphrase: &str, salt: &str) -> Result<String, JsError> {
        let key = passphrase_key(passphrase, salt)?;
        self.sealed_with(&key)
            .map_err(|_| JsError::new("Use a passphrase of at least 16 characters."))
    }

    /// What the passphrase shows the server to get its box.
    #[wasm_bindgen(js_name = shownFor)]
    pub fn shown_for(passphrase: &str, salt: &str) -> Result<String, JsError> {
        Ok(passphrase_key(passphrase, salt)?.shown())
    }

    /// The kit a passphrase opened, or nothing when the box is not for it.
    #[wasm_bindgen(js_name = fromPassphrase)]
    pub fn from_passphrase(
        passphrase: &str,
        salt: &str,
        sealed: &str,
    ) -> Result<Option<SetupKit>, JsError> {
        let sealed = STANDARD
            .decode(sealed)
            .map_err(|_| JsError::new("invalid passphrase box"))?;
        Ok(passphrase_key(passphrase, salt)?
            .open(&sealed)
            .map(|kit| Self {
                kit,
                challenge: [0, 7, 23],
            }))
    }

    /// After a restore: the key of every epoch, read with the kit and sealed
    /// for this browser's own wrapping key, and the trust the server's chain
    /// was checked against. `{wraps, trust}` as JSON.
    #[wasm_bindgen(js_name = recoverEpochs)]
    pub fn recover_epochs(
        &self,
        vault: &str,
        epochs_json: &str,
        chain_json: &str,
        wrapping_secret: &str,
    ) -> Result<String, JsError> {
        let failed = || JsError::new("The restored vault's keys could not be read.");
        let vault: VaultId = vault.parse().map_err(|_| failed())?;
        let epochs: pkm_sync::Epochs = serde_json::from_str(epochs_json).map_err(|_| failed())?;
        let chain: pkm_sync::api::ChainResponse =
            serde_json::from_str(chain_json).map_err(|_| failed())?;
        let wrapping = wrapping::WrappingKey::from_hex(wrapping_secret).ok_or_else(failed)?;
        // The kit says who the owner is; the server's word is not taken.
        let mut trust = PinnedTrust::new_from_root(self.owner_signing_public());
        trust
            .verify_chain(&chain.ops, vault)
            .map_err(|_| failed())?;
        let ring = wrapping::keyring_from_recovery(
            &self.kit,
            VaultKey::from_bytes(self.kit.server_content_key("")),
            &epochs,
            &trust,
            vault,
        )
        .map_err(|_| failed())?;
        let wraps = epochs
            .epochs
            .iter()
            .map(|info| {
                let key = ring.get(info.epoch).ok_or_else(failed)?;
                let sealed = wrapping
                    .wrap_for(&wrapping.public_hex(), info.epoch, key.as_bytes())
                    .map_err(|_| failed())?;
                Ok((info.epoch.to_string(), sealed))
            })
            .collect::<Result<Vec<_>, JsError>>()?;
        Ok(serde_json::json!({"wraps": wraps, "trust": serde_json::to_string(&trust).map_err(|_| failed())?}).to_string())
    }

    fn random_challenge() -> Result<[usize; 3], JsError> {
        loop {
            let mut random = [0u8; 8];
            getrandom::fill(&mut random).map_err(|error| JsError::new(&error.to_string()))?;
            let value = u64::from_be_bytes(random);
            let first = (value % 24) as usize;
            let second = ((value / 24) % 24) as usize;
            let third = ((value / (24 * 24)) % 24) as usize;
            if first == second || first == third || second == third {
                continue;
            }
            let mut challenge = [first, second, third];
            challenge.sort_unstable();
            return Ok(challenge);
        }
    }

    #[wasm_bindgen(js_name = fromWords)]
    pub fn from_words(words: &str) -> Result<SetupKit, JsError> {
        let kit =
            RecoveryKit::from_words(words).map_err(|_| JsError::new("invalid recovery words"))?;
        let challenge = [0, 7, 23];
        Ok(Self { kit, challenge })
    }

    /// The kit of a vault made when the passphrase was mixed into its keys.
    #[wasm_bindgen(js_name = fromWordsWithPassphrase)]
    pub fn from_words_with_passphrase(words: &str, passphrase: &str) -> Result<SetupKit, JsError> {
        let kit = RecoveryKit::from_words_with_passphrase(words, passphrase)
            .map_err(|_| JsError::new("invalid recovery words or passphrase"))?;
        let challenge = [0, 7, 23];
        Ok(Self { kit, challenge })
    }

    pub fn words(&self) -> Vec<String> {
        self.kit.words().into_iter().map(str::to_owned).collect()
    }

    /// Positions from 1, for the existing shared kit screen.
    pub fn challenge(&self) -> Vec<u32> {
        self.challenge
            .iter()
            .map(|position| (*position + 1) as u32)
            .collect()
    }

    pub fn confirms(&self, answers: Vec<String>) -> bool {
        answers.len() == self.challenge.len()
            && self
                .challenge
                .iter()
                .zip(&answers)
                .all(|(position, answer)| {
                    let words = self.kit.words();
                    answer.trim().eq_ignore_ascii_case(words[*position])
                })
    }

    /// The server content key derived from this kit, as 64 hex digits.
    #[wasm_bindgen(js_name = serverKey)]
    pub fn server_key(&self) -> String {
        self.kit
            .server_content_key("")
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    /// The recovery X25519 public key stored with the vault.
    #[wasm_bindgen(js_name = recoveryPublic)]
    pub fn recovery_public(&self) -> String {
        self.kit.recovery_public("")
    }

    /// The vault owner signing secret derived from the kit (hex).
    /// Used only at claim/restore; never persisted by the page.
    #[wasm_bindgen(js_name = ownerSigningKey)]
    pub fn owner_signing_key(&self) -> String {
        self.kit
            .owner_signing_secret("")
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    /// The vault owner signing public key (hex).
    #[wasm_bindgen(js_name = ownerSigningPublic)]
    pub fn owner_signing_public(&self) -> String {
        DeviceSigningKey::from_bytes(self.kit.owner_signing_secret("")).public_hex()
    }
}

impl SetupKit {
    fn sealed_with(&self, key: &pkm_mesh::PassphraseKey) -> Result<String, pkm_mesh::TooShort> {
        let sealed = STANDARD.encode(key.seal(&self.kit)?);
        Ok(serde_json::to_string(&(key.shown(), sealed)).expect("two strings are JSON"))
    }
}

fn passphrase_key(passphrase: &str, salt: &str) -> Result<pkm_mesh::PassphraseKey, JsError> {
    let salt: [u8; 32] = STANDARD
        .decode(salt)
        .ok()
        .and_then(|salt| salt.try_into().ok())
        .ok_or_else(|| JsError::new("invalid salt"))?;
    Ok(pkm_mesh::PassphraseKey::derive(passphrase, &salt))
}

/// Whether a passphrase is long enough for a new vault.
#[wasm_bindgen(js_name = passphraseFits)]
pub fn passphrase_fits(passphrase: &str) -> bool {
    pkm_mesh::check_passphrase(passphrase).is_ok()
}

#[cfg(test)]
mod kit_tests {
    use super::*;

    const WORDS: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";

    #[test]
    fn the_web_kit_uses_the_desktop_words_and_derivation() {
        let kit = SetupKit::from_words(WORDS).unwrap();
        assert_eq!(kit.words().len(), 24);
        assert_eq!(
            kit.server_key(),
            "748407e9fb823425a2fa1e5533c2966be73cb43bc8c2c2adeb4d9ed118fb11d6"
        );
        assert!(kit.confirms(vec!["abandon".into(), "abandon".into(), "art".into()]));
    }

    /// Whatever the page checked before.
    #[test]
    fn a_short_passphrase_seals_nothing() {
        let kit = SetupKit::from_words(WORDS).unwrap();
        let seal = |passphrase| {
            kit.sealed_with(&passphrase_key(passphrase, &STANDARD.encode([7; 32])).unwrap())
        };
        assert!(seal("fifteen letters").is_err());
        assert!(seal("sixteen letters!").is_ok());
    }
}
