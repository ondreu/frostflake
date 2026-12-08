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
//! Rust state outlives a call.

use js_sys::{Array, Reflect, Uint8Array};
use pkm_sync::{
    BlobId, KeyRing, VaultId, VaultKey,
    api::{ApiTransport, Http},
    engine::{Engine, Replica, StateStore, SyncError, SyncState},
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
  read(path: string): Promise<Uint8Array>;
  write(path: string, bytes: Uint8Array, expected: string | null): Promise<void>;
  rename(from: string, to: string, expected: string): Promise<void>;
  remove(path: string, expected: string): Promise<void>;
  /** The sync state as JSON, or null before the first sync. */
  loadState(): Promise<string | null>;
  saveState(json: string): Promise<void>;
  saveBase(revision: string, bytes: Uint8Array): Promise<void>;
  loadBase(revision: string): Promise<Uint8Array | null>;
  saveOutgoing(blob: string, bytes: Uint8Array): Promise<void>;
  loadOutgoing(blob: string): Promise<Uint8Array>;
  clearOutgoing(): Promise<void>;
  request(method: string, url: string, headers: [string, string][],
          body: Uint8Array | null): Promise<{ status: number; body: Uint8Array }>;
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
}

struct Device {
    vault: VaultId,
    device: String,
    key: VaultKey,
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
    Ok(Device {
        vault,
        device: settings.device,
        key,
        server: settings.server,
        token: settings.token,
    })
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

/// A new random vault key, 64 hex digits, for the first device of a vault.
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
}

#[derive(Serialize)]
struct Conflict {
    copy: String,
    note: String,
}

/// The outcome of a round: `{ok: Round}` or `{error: {kind, message}}`.
/// `kind` tells the page whether to retry (`transport`, `replica`) or stop
/// and show the error (`state`, `envelope`, `invalid`).
#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum Outcome {
    Ok(Round),
    Error { kind: &'static str, message: String },
}

fn error_outcome(error: SyncError, token: &str) -> Outcome {
    let (kind, message) = match &error {
        SyncError::Transport(_) => ("transport", error.to_string()),
        SyncError::Replica(_) => ("replica", error.to_string()),
        SyncError::State(_) => ("state", error.to_string()),
        SyncError::Envelope(_) => ("envelope", error.to_string()),
        SyncError::Invalid(_) => ("invalid", error.to_string()),
    };
    Outcome::Error {
        kind,
        message: if token.is_empty() {
            message
        } else {
            message.replace(token, "[token]")
        },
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
    let transport = ApiTransport::new(Fetch(&host), &device.server, device.vault, &device.token);
    let replica = HostReplica(&host);
    let store = HostState(&host);
    let keys = KeyRing::single(device.key.clone());
    let engine = Engine {
        vault: device.vault,
        keys: &keys,
        device: device.device.clone(),
        now_ms: now_ms.max(0.0) as u64,
        transport: &transport,
        replica: &replica,
        store: &store,
    };
    let outcome = match engine.sync().await {
        Ok(report) => match store.load().await {
            Ok(state) => {
                let state = state.unwrap_or_default();
                Outcome::Ok(Round {
                    pulled: report.pulled,
                    pushed: report.pushed,
                    merged: report.merged,
                    conflicts: report
                        .conflicts
                        .into_iter()
                        .map(|(copy, note)| Conflict { copy, note })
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
    let transport = ApiTransport::new(Fetch(&host), &device.server, device.vault, &device.token);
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

struct HostReplica<'a>(&'a SyncHost);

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
        Array::from(&value)
            .iter()
            .map(|pair| match strings(&pair).as_deref() {
                Some([path, revision]) => Ok((path.clone(), revision.clone())),
                _ => Err(bad()),
            })
            .collect()
    }

    async fn oversized(&self) -> Result<Vec<String>, SyncError> {
        let value = self
            .0
            .oversized()
            .await
            .map_err(|e| SyncError::Replica(message(e)))?;
        strings(&value).ok_or_else(|| SyncError::Replica("oversized() must return paths".into()))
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

struct Fetch<'a>(&'a SyncHost);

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
            .0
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
