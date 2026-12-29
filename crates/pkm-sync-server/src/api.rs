//! The HTTP API from `docs/sync.md`, under `/v1/vaults/{vault}`, with a
//! device bearer token. Unknown and forbidden vaults answer the same 404.

use std::{
    collections::HashMap,
    convert::Infallible,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{ConnectInfo, DefaultBodyLimit, Path, Query, Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::{delete, get, post, put},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use futures_util::{Stream, stream};
use pkm_sync::{
    BlobId, ChainOp, Checkpoint, DeviceId, EpochPublish, FileId, FileVersions, GcReport, KeyEpoch,
    Push, PushResult, VaultId, VersionId, WrappingKeys, envelope::MAX_BLOB,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::broadcast;

mod mailbox;

use crate::store::{Approval, Authenticated, DeviceKind, PassphraseBox, Store, StoreError};

/// The longest long poll a client may ask for.
pub const MAX_WAIT_SECONDS: u64 = 25;
/// The interval of SSE heartbeat comments.
pub const HEARTBEAT: Duration = Duration::from_secs(15);
const JSON_LIMIT: usize = 1 << 20;
/// The body limit for the small JSON endpoints that carry no `Bytes`
/// extractor of their own (setup, pairing messages, approvals, epochs).
/// Axum's 2 MiB default would also bound them, but naming the limit here
/// keeps it explicit and independent of framework defaults.
const SMALL_JSON_LIMIT: usize = 64 << 10;

/// Limits for the pairing and setup endpoints. The defaults are the
/// production values; tests can lower the TTL and limits.
#[derive(Clone, Debug)]
pub struct PairingConfig {
    pub ttl: Duration,
    pub max_body: usize,
    pub max_messages: usize,
    pub slots_per_minute: usize,
    pub setup_per_minute: usize,
}

impl Default for PairingConfig {
    fn default() -> Self {
        Self {
            ttl: Duration::from_secs(300),
            max_body: 8 << 10,
            max_messages: 16,
            slots_per_minute: 10,
            setup_per_minute: 10,
        }
    }
}

struct RateLimits {
    entries: Mutex<HashMap<String, Vec<Instant>>>,
}

impl RateLimits {
    fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
        }
    }

    /// A small fixed-window limiter. It is intentionally in memory: a
    /// restart only relaxes a limit; it never weakens a key or token.
    fn allow(&self, key: &str, limit: usize, window: Duration) -> bool {
        let now = Instant::now();
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let list = entries.entry(key.to_owned()).or_default();
        list.retain(|at| now.duration_since(*at) < window);
        if list.len() >= limit {
            return false;
        }
        list.push(now);
        true
    }
}

pub struct Server {
    store: Store,
    events: Mutex<HashMap<VaultId, broadcast::Sender<u64>>>,
    revoked: broadcast::Sender<DeviceId>,
    allowed_hosts: Vec<String>,
    /// Web app origins (`https://app.example.com`) that may call the API
    /// from a browser. Requests carrying any other `Origin` are refused.
    allowed_origins: Vec<String>,
    /// Peers whose `X-Forwarded-For` and `X-Forwarded-Proto` headers are
    /// believed. Empty unless the operator names a reverse proxy.
    trusted_proxies: Vec<IpAddr>,
    pairing: PairingConfig,
    /// Minimum quiet interval between epoch publishes. Tests set zero.
    epoch_min_interval: Mutex<Duration>,
    rate: RateLimits,
    logins: mailbox::Logins,
    /// Set once the process is stopping: open long polls and event streams
    /// end at once, so a graceful shutdown does not wait for them.
    stopping: tokio::sync::watch::Sender<bool>,
}

impl Server {
    /// `allowed_hosts` are host names (without ports) accepted in the Host
    /// header besides the loopback names.
    pub fn new(store: Store, allowed_hosts: Vec<String>) -> Arc<Self> {
        Self::with_pairing_config(store, allowed_hosts, Vec::new(), PairingConfig::default())
    }

    /// Like [`Server::new`], with the pairing limits used by tests and by
    /// deployments that want a shorter window.
    pub fn with_pairing_config(
        store: Store,
        allowed_hosts: Vec<String>,
        origins: Vec<String>,
        pairing: PairingConfig,
    ) -> Arc<Self> {
        Self::with_proxies(store, allowed_hosts, origins, Vec::new(), pairing)
    }

    /// Like [`Server::with_pairing_config`], and the peers in
    /// `trusted_proxies` (such as a reverse proxy on this machine) may set
    /// `X-Forwarded-For` and `X-Forwarded-Proto` for their clients.
    pub fn with_proxies(
        store: Store,
        allowed_hosts: Vec<String>,
        origins: Vec<String>,
        trusted_proxies: Vec<IpAddr>,
        pairing: PairingConfig,
    ) -> Arc<Self> {
        let mut hosts: Vec<String> = ["localhost", "127.0.0.1", "[::1]", "::1"]
            .into_iter()
            .map(String::from)
            .collect();
        hosts.extend(
            allowed_hosts
                .into_iter()
                .map(|host| host.to_ascii_lowercase()),
        );
        Arc::new(Self {
            store,
            events: Mutex::new(HashMap::new()),
            revoked: broadcast::channel(64).0,
            allowed_hosts: hosts,
            allowed_origins: origins
                .into_iter()
                .map(|origin| origin.trim_end_matches('/').to_ascii_lowercase())
                .collect(),
            trusted_proxies,
            pairing,
            epoch_min_interval: Mutex::new(Duration::from_secs(300)),
            rate: RateLimits::new(),
            logins: mailbox::Logins::default(),
            stopping: tokio::sync::watch::Sender::new(false),
        })
    }

    /// Changes the minimum quiet interval between epoch publishes. This is
    /// a test and deployment knob; the default is five minutes.
    pub fn set_epoch_min_interval(&self, interval: Duration) {
        *self
            .epoch_min_interval
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = interval;
    }

    /// Like [`Server::new`], and browsers on `origins` (scheme, host, and
    /// port, such as `https://app.example.com`) may call the API. Tokens
    /// travel in the `Authorization` header, never in cookies, so allowing
    /// an origin grants nothing without a device token.
    pub fn with_origins(
        store: Store,
        allowed_hosts: Vec<String>,
        origins: Vec<String>,
    ) -> Arc<Self> {
        Self::with_pairing_config(store, allowed_hosts, origins, PairingConfig::default())
    }

    /// The client's address for rate limits. Only a trusted proxy's peer
    /// may name the client, through the right-most `X-Forwarded-For` entry
    /// that is not itself a trusted proxy. Anything else, including a bad
    /// entry, falls back to the socket peer.
    fn client_ip(&self, addr: SocketAddr, headers: &HeaderMap) -> String {
        let peer = addr.ip();
        if !self.trusted_proxies.contains(&peer) {
            return peer.to_string();
        }
        let mut chain = Vec::new();
        for value in headers.get_all("x-forwarded-for") {
            let Ok(text) = value.to_str() else {
                return peer.to_string();
            };
            chain.extend(text.split(','));
        }
        for entry in chain.iter().rev() {
            let Ok(ip) = entry.trim().parse::<IpAddr>() else {
                return peer.to_string();
            };
            if !self.trusted_proxies.contains(&ip) {
                return ip.to_string();
            }
        }
        peer.to_string()
    }

    /// Ends open long polls and event streams; call it when shutdown starts.
    pub fn stop_waiting(&self) {
        self.stopping.send_replace(true);
    }

    /// Resolves once [`Server::stop_waiting`] was called.
    fn stopped(&self) -> impl std::future::Future<Output = ()> + Send + 'static {
        let mut receiver = self.stopping.subscribe();
        async move {
            let _ = receiver.wait_for(|stopping| *stopping).await;
        }
    }

    pub fn store(&self) -> &Store {
        &self.store
    }

    /// Wakes every long poll or event stream for a revoked device.
    pub fn revoke(&self, device: DeviceId) {
        let _ = self.revoked.send(device);
    }

    fn sender(&self, vault: VaultId) -> broadcast::Sender<u64> {
        self.events
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .entry(vault)
            .or_insert_with(|| broadcast::channel(64).0)
            .clone()
    }
}

pub fn router(server: Arc<Server>) -> Router {
    let vault = Router::new()
        .route("/heads", get(heads))
        .route("/changes", get(changes))
        .route("/files/{file}/versions", get(file_versions))
        .route("/events", get(events))
        .route("/pairing", post(create_pairing))
        .route("/devices", get(devices))
        .route(
            "/devices/self/wrapping-key",
            put(set_wrapping_public).layer(DefaultBodyLimit::max(JSON_LIMIT)),
        )
        .route("/devices/wrapping-keys", get(wrapping_keys))
        .route("/chain", get(chain_ops).post(append_chain_op))
        .route("/conflicts", get(conflicts).post(publish_conflict))
        .route("/conflicts/{file}", delete(resolve_conflict_handler))
        .route(
            "/checkpoints",
            get(checkpoints)
                .post(publish_checkpoint)
                .layer(DefaultBodyLimit::max(JSON_LIMIT)),
        )
        .route("/devices/self", delete(remove_self))
        .route("/devices/{device}", delete(revoke_device))
        .route(
            "/epochs",
            get(epochs)
                .post(publish_epoch)
                .layer(DefaultBodyLimit::max(JSON_LIMIT)),
        )
        .route(
            "/versions",
            post(push).layer(DefaultBodyLimit::max(JSON_LIMIT)),
        )
        .route(
            "/blobs/missing",
            post(missing_blobs).layer(DefaultBodyLimit::max(JSON_LIMIT)),
        )
        .route(
            "/blobs/collect",
            post(collect_blobs).layer(DefaultBodyLimit::max(JSON_LIMIT)),
        )
        .route(
            "/blobs/{blob}",
            put(put_blob)
                .get(get_blob)
                .layer(DefaultBodyLimit::max(MAX_BLOB)),
        );
    Router::new()
        .route("/v1/about", get(about))
        .route(
            "/v1/setup",
            post(setup).layer(DefaultBodyLimit::max(SMALL_JSON_LIMIT)),
        )
        .route(
            "/v1/recover",
            post(recover).layer(DefaultBodyLimit::max(SMALL_JSON_LIMIT)),
        )
        .route("/v1/recover/salt", get(recovery_salt))
        .route(
            "/v1/recover/passphrase",
            post(recover_passphrase).layer(DefaultBodyLimit::max(SMALL_JSON_LIMIT)),
        )
        .route("/v1/pairing", get(find_pairing))
        .route(
            "/v1/pairing/{slot}/messages",
            get(pairing_messages)
                .post(pairing_message)
                .layer(DefaultBodyLimit::max(SMALL_JSON_LIMIT)),
        )
        .route(
            "/v1/pairing/{slot}/approve",
            post(approve_pairing).layer(DefaultBodyLimit::max(SMALL_JSON_LIMIT)),
        )
        .route("/v1/pairing/{slot}", delete(cancel_pairing))
        .nest("/v1/vaults/{vault}", vault)
        .nest("/v1/mailbox", mailbox::routes())
        .layer(middleware::from_fn_with_state(server.clone(), check_host))
        .with_state(server)
}

/// `GET /v1/about`: the source offer that AGPL-3.0-or-later section 13 asks of
/// a network service. It needs no auth, reads no server state, and so works
/// before the server is claimed and reveals nothing about this server.
async fn about() -> Json<serde_json::Value> {
    Json(json!({
        "name": "Frostflake sync server",
        "version": env!("CARGO_PKG_VERSION"),
        "license": "AGPL-3.0-or-later",
        "source": "https://github.com/ondreu/frostflake",
    }))
}

#[derive(Deserialize)]
struct SetupRequest {
    setup_code: String,
    device_name: String,
    #[serde(default)]
    recovery_public: Option<String>,
    /// The words sealed for a passphrase (docs/crypto.md 4.12).
    #[serde(default)]
    passphrase: Option<PassphraseBody>,
    /// The signed key-chain genesis op claiming this vault (docs 4.9).
    /// Required: every vault has a chain from setup on.
    chain: ChainOp,
}

#[derive(Deserialize)]
struct PassphraseBody {
    shown: String,
    /// Base64.
    sealed: String,
}

#[derive(Deserialize)]
struct PassphraseRequest {
    shown: String,
}

/// Kit restore: the vault is named by its recovery public key and the
/// chain carries the owner-signed `Add` for the fresh device. No setup
/// code is involved; a kit that derives a different recovery public (or
/// signs with a different owner key) simply finds no vault here.
#[derive(Deserialize)]
struct RecoverRequest {
    device_name: String,
    recovery_public: String,
    chain: ChainOp,
}

#[derive(Serialize)]
struct SetupResponse {
    vault_id: VaultId,
    device_id: DeviceId,
    token: String,
}

#[derive(Serialize)]
struct PairingResponse {
    slot: String,
    join_url: String,
    expires_at: u64,
}

#[derive(Deserialize)]
struct MessageBody {
    /// Base64 of one opaque PAKE frame.
    data: String,
}

#[derive(Serialize)]
struct MessageResponse {
    seq: u64,
    /// Returned once, when this frame binds the joiner side of the slot.
    #[serde(skip_serializing_if = "Option::is_none")]
    joiner_secret: Option<String>,
}

#[derive(Serialize)]
struct FramesResponse {
    messages: Vec<FrameResponse>,
}

#[derive(Serialize)]
struct FrameResponse {
    seq: u64,
    from: String,
    data: String,
}

#[derive(Deserialize)]
struct ApproveRequest {
    device_name: String,
    device_public: String,
    /// `device` (default) or `web-session`.
    #[serde(default)]
    kind: Option<String>,
    /// Required for a web session: 1..=8 hours in seconds.
    #[serde(default)]
    lease_seconds: Option<u64>,
    #[serde(default)]
    read_only: bool,
    /// One sealed key per stored canonical epoch, for the new device.
    #[serde(default)]
    wraps: Vec<ApproveWrap>,
    /// The member-signed `Add` op admitting this device (docs 4.9).
    #[serde(default)]
    chain_add: Option<ChainOp>,
    /// The joiner's Ed25519 signing public key (docs 4.9).
    #[serde(default)]
    signing_public: Option<String>,
}

#[derive(Deserialize)]
struct ApproveWrap {
    epoch: String,
    sealed: String,
}

#[derive(Serialize)]
struct ApproveResponse {
    device_id: DeviceId,
    token: String,
    expires_at: Option<u64>,
}

#[derive(Deserialize)]
struct FramesQuery {
    #[serde(default)]
    after: u64,
}

fn valid_name(name: &str) -> bool {
    !name.trim().is_empty() && name.len() <= 64 && !name.chars().any(char::is_control)
}

/// The URL a joiner opens. `X-Forwarded-Proto` counts only when the
/// request came from a trusted proxy.
fn join_url(headers: &HeaderMap, slot: &str, from_trusted_proxy: bool) -> String {
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("localhost");
    let scheme = from_trusted_proxy
        .then(|| headers.get("x-forwarded-proto"))
        .flatten()
        .and_then(|value| value.to_str().ok())
        .filter(|value| *value == "https" || *value == "http")
        .unwrap_or("http");
    format!("{scheme}://{host}/v1/pairing/{slot}")
}

async fn setup(
    State(server): State<Arc<Server>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(request): Json<SetupRequest>,
) -> Response {
    if !server.rate.allow(
        &format!("setup:{}", server.client_ip(addr, &headers)),
        server.pairing.setup_per_minute,
        Duration::from_secs(60),
    ) {
        return error(StatusCode::TOO_MANY_REQUESTS, "too_many");
    }
    if !valid_name(&request.device_name) {
        return error(StatusCode::BAD_REQUEST, "invalid_device_name");
    }
    let code = request.setup_code;
    let name = request.device_name;
    let recovery = request.recovery_public;
    let chain = request.chain;
    let passphrase = match request.passphrase {
        None => None,
        Some(offered) => match STANDARD.decode(&offered.sealed) {
            Ok(sealed) => Some(PassphraseBox {
                shown: offered.shown,
                sealed,
            }),
            Err(_) => return error(StatusCode::BAD_REQUEST, "invalid_passphrase_box"),
        },
    };
    let result = blocking(&server, move |store| {
        store.setup_vault(
            &code,
            &name,
            recovery.as_deref(),
            passphrase.as_ref(),
            &chain,
        )
    })
    .await;
    match result {
        Ok((vault_id, device_id, token)) => Json(SetupResponse {
            vault_id,
            device_id,
            token,
        })
        .into_response(),
        Err(response) => response,
    }
}

/// The salt a passphrase is derived with. It is not secret.
async fn recovery_salt(State(server): State<Arc<Server>>) -> Response {
    match blocking(&server, |store| store.recovery_salt()).await {
        Ok(salt) => Json(json!({ "salt": STANDARD.encode(salt) })).into_response(),
        Err(response) => response,
    }
}

/// Hands out the sealed words to who knows the passphrase. Every guess costs
/// the caller one slow derivation and one of its few tries a minute.
async fn recover_passphrase(
    State(server): State<Arc<Server>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(request): Json<PassphraseRequest>,
) -> Response {
    if !server.rate.allow(
        &format!("passphrase:{}", server.client_ip(addr, &headers)),
        server.pairing.setup_per_minute,
        Duration::from_secs(60),
    ) {
        return error(StatusCode::TOO_MANY_REQUESTS, "too_many");
    }
    match blocking(&server, move |store| store.passphrase_box(&request.shown)).await {
        Ok(sealed) => Json(json!({ "sealed": STANDARD.encode(sealed) })).into_response(),
        Err(response) => response,
    }
}

/// Kit restore (docs 4.9): re-admit a fresh device to the vault its
/// recovery kit names. The owner-signed `Add` op is the only credential;
/// every refusal is the same plain not-found, so the endpoint does not
/// say whether the words or the passphrase were wrong.
async fn recover(
    State(server): State<Arc<Server>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(request): Json<RecoverRequest>,
) -> Response {
    if !server.rate.allow(
        &format!("setup:{}", server.client_ip(addr, &headers)),
        server.pairing.setup_per_minute,
        Duration::from_secs(60),
    ) {
        return error(StatusCode::TOO_MANY_REQUESTS, "too_many");
    }
    if !valid_name(&request.device_name) {
        return error(StatusCode::BAD_REQUEST, "invalid_device_name");
    }
    let name = request.device_name;
    let recovery = request.recovery_public;
    let chain = request.chain;
    let result = blocking(&server, move |store| {
        store.recover_vault(&name, &recovery, &chain)
    })
    .await;
    match result {
        Ok((vault_id, device_id, token)) => Json(SetupResponse {
            vault_id,
            device_id,
            token,
        })
        .into_response(),
        Err(response) => response,
    }
}

async fn create_pairing(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
) -> Response {
    let result = async {
        let (vault, member) = authorize_device(&server, &vault, &headers).await?;
        not_session(&member)?;
        let device = member.device;
        let ip = server.client_ip(addr, &headers);
        if !server.rate.allow(
            &format!("slot-device:{device}"),
            server.pairing.slots_per_minute,
            Duration::from_secs(60),
        ) || !server.rate.allow(
            &format!("slot-ip:{ip}"),
            server.pairing.slots_per_minute,
            Duration::from_secs(60),
        ) {
            return Err(error(StatusCode::TOO_MANY_REQUESTS, "too_many"));
        }
        let ttl = server.pairing.ttl.as_secs();
        let slot = blocking(&server, move |store| {
            store.create_pairing(vault, device, ttl)
        })
        .await?;
        Ok::<_, Response>(
            Json(PairingResponse {
                join_url: join_url(
                    &headers,
                    &slot.slot,
                    server.trusted_proxies.contains(&addr.ip()),
                ),
                slot: slot.slot,
                expires_at: slot.expires_at,
            })
            .into_response(),
        )
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

struct Viewer {
    sender: &'static str,
    joiner_secret: Option<String>,
}

async fn pairing_viewer(
    server: &Arc<Server>,
    vault: VaultId,
    headers: &HeaderMap,
) -> Result<Viewer, Response> {
    if headers.contains_key(header::AUTHORIZATION) {
        authorize(server, &vault.to_string(), headers).await?;
        Ok(Viewer {
            sender: "member",
            joiner_secret: None,
        })
    } else {
        Ok(Viewer {
            sender: "new",
            joiner_secret: headers
                .get("x-pairing-secret")
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned),
        })
    }
}

async fn find_pairing(
    State(server): State<Arc<Server>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let result = blocking(&server, |store| store.single_pairing()).await;
    match result {
        Ok(Some(slot)) => Json(PairingResponse {
            join_url: join_url(
                &headers,
                &slot.slot,
                server.trusted_proxies.contains(&addr.ip()),
            ),
            slot: slot.slot,
            expires_at: slot.expires_at,
        })
        .into_response(),
        Ok(None) => error_not_found(),
        Err(response) => response,
    }
}

async fn pairing_message(
    State(server): State<Arc<Server>>,
    Path(slot): Path<String>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(request): Json<MessageBody>,
) -> Response {
    let result = async {
        let slot_info = blocking(&server, {
            let slot = slot.clone();
            move |store| store.pairing_slot(&slot)
        })
        .await?;
        if !server.rate.allow(
            &format!("pairing-message:{}", server.client_ip(addr, &headers)),
            60,
            Duration::from_secs(60),
        ) {
            return Err(error(StatusCode::TOO_MANY_REQUESTS, "too_many"));
        }
        let viewer = pairing_viewer(&server, slot_info.vault, &headers).await?;
        let data = STANDARD
            .decode(request.data)
            .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_message"))?;
        let max_body = server.pairing.max_body;
        let max_messages = server.pairing.max_messages;
        let (seq, joiner_secret) = blocking(&server, move |store| {
            store.append_pairing_message(
                &slot,
                viewer.sender,
                &data,
                max_body,
                max_messages,
                viewer.joiner_secret.as_deref(),
            )
        })
        .await?;
        Ok::<_, Response>(Json(MessageResponse { seq, joiner_secret }).into_response())
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

async fn pairing_messages(
    State(server): State<Arc<Server>>,
    Path(slot): Path<String>,
    Query(query): Query<FramesQuery>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let slot_info = blocking(&server, {
            let slot = slot.clone();
            move |store| store.pairing_slot(&slot)
        })
        .await?;
        let viewer = pairing_viewer(&server, slot_info.vault, &headers).await?;
        let frames = blocking(&server, {
            let slot = slot.clone();
            move |store| {
                store.pairing_messages(
                    &slot,
                    viewer.sender,
                    query.after,
                    viewer.joiner_secret.as_deref(),
                )
            }
        })
        .await?;
        let messages = frames
            .into_iter()
            .map(|frame| FrameResponse {
                seq: frame.seq,
                from: frame.sender,
                data: STANDARD.encode(frame.body),
            })
            .collect();
        Ok::<_, Response>(Json(FramesResponse { messages }).into_response())
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

async fn approve_pairing(
    State(server): State<Arc<Server>>,
    Path(slot): Path<String>,
    headers: HeaderMap,
    Json(request): Json<ApproveRequest>,
) -> Response {
    let result = async {
        let slot_info = blocking(&server, {
            let slot = slot.clone();
            move |store| store.pairing_slot(&slot)
        })
        .await?;
        let (_, member) = authorize_device(&server, &slot_info.vault.to_string(), &headers).await?;
        not_session(&member)?;
        if !valid_name(&request.device_name) {
            return Err(error(StatusCode::BAD_REQUEST, "invalid_device_name"));
        }
        if request.device_public.len() != 64
            || !request
                .device_public
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(error(StatusCode::BAD_REQUEST, "invalid_device_public"));
        }
        let session = match request.kind.as_deref() {
            None | Some("device") => false,
            Some("web-session") => true,
            Some(_) => return Err(error(StatusCode::BAD_REQUEST, "invalid_kind")),
        };
        if !session && request.read_only {
            return Err(error(StatusCode::BAD_REQUEST, "invalid_kind"));
        }
        if session != request.lease_seconds.is_some() {
            return Err(error(StatusCode::BAD_REQUEST, "invalid_lease"));
        }
        let mut wraps = Vec::with_capacity(request.wraps.len());
        for wrap in request.wraps {
            let epoch: KeyEpoch = wrap
                .epoch
                .parse()
                .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_wraps"))?;
            wraps.push((epoch, wrap.sealed));
        }
        let approval = Approval {
            lease_seconds: request.lease_seconds,
            read_only: request.read_only,
            wraps,
            chain_add: request.chain_add,
            signing_public: request.signing_public,
            approver: Some(member.device),
        };
        let name = request.device_name;
        let public = request.device_public;
        let (device_id, token, expires_at) = blocking(&server, move |store| {
            store.approve_pairing(&slot, slot_info.vault, &name, &public, &approval)
        })
        .await?;
        Ok::<_, Response>(
            Json(ApproveResponse {
                device_id,
                token,
                expires_at,
            })
            .into_response(),
        )
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

async fn cancel_pairing(
    State(server): State<Arc<Server>>,
    Path(slot): Path<String>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let slot_info = blocking(&server, {
            let slot = slot.clone();
            move |store| store.pairing_slot(&slot)
        })
        .await?;
        if headers.contains_key(header::AUTHORIZATION) {
            authorize(&server, &slot_info.vault.to_string(), &headers).await?;
        }
        blocking(&server, move |store| {
            store.cancel_pairing(&slot, slot_info.vault)
        })
        .await?;
        Ok::<_, Response>(StatusCode::NO_CONTENT.into_response())
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

#[derive(Deserialize)]
struct WrappingKeyBody {
    public: String,
    #[serde(default)]
    signature: Option<String>,
}

async fn set_wrapping_public(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let result = async {
        let (vault, device) = authorize(&server, &vault, &headers).await?;
        let body: WrappingKeyBody = serde_json::from_slice(&body)
            .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_json"))?;
        let signature = body.signature.unwrap_or_default();
        blocking(&server, move |store| {
            store.set_wrapping_public(vault, device, &body.public, &signature)
        })
        .await?;
        Ok::<_, Response>(StatusCode::NO_CONTENT.into_response())
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

async fn wrapping_keys(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let (vault, member) = authorize_device(&server, &vault, &headers).await?;
        not_session(&member)?;
        let keys: WrappingKeys = blocking(&server, move |store| store.wrapping_keys(vault)).await?;
        Ok::<_, Response>(Json(keys).into_response())
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

async fn chain_ops(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let (vault, _) = authorize(&server, &vault, &headers).await?;
        let (ops, owner) = blocking(&server, move |store| store.chain_ops(vault)).await?;
        Ok::<_, Response>(
            Json(json!({
                "ops": ops,
                "owner_signing_public": owner,
            }))
            .into_response(),
        )
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

async fn checkpoints(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let (vault, _) = authorize(&server, &vault, &headers).await?;
        let list = blocking(&server, move |store| store.checkpoints(vault)).await?;
        Ok::<_, Response>(Json(json!({ "checkpoints": list })).into_response())
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

async fn publish_checkpoint(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let result = async {
        let (vault, member) = authorize_device(&server, &vault, &headers).await?;
        not_session(&member)?;
        let checkpoint: Checkpoint = serde_json::from_slice(&body)
            .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_json"))?;
        blocking(&server, move |store| {
            store.publish_checkpoint(vault, &checkpoint)
        })
        .await?;
        Ok::<_, Response>(StatusCode::NO_CONTENT.into_response())
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

async fn append_chain_op(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let result = async {
        let (vault, member) = authorize_device(&server, &vault, &headers).await?;
        not_session(&member)?;
        let op: ChainOp = serde_json::from_slice(&body)
            .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_json"))?;
        blocking(&server, move |store| store.append_chain_op(vault, &op)).await?;
        Ok::<_, Response>(StatusCode::NO_CONTENT.into_response())
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

async fn devices(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let (vault, member) = authorize_device(&server, &vault, &headers).await?;
        not_session(&member)?;
        let devices = blocking(&server, move |store| store.devices(vault)).await?;
        Ok::<_, Response>(Json(json!({ "devices": devices })).into_response())
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

async fn revoke_device(
    State(server): State<Arc<Server>>,
    Path((vault, device)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let (vault, caller) = authorize_device(&server, &vault, &headers).await?;
        let device: DeviceId = device.parse().map_err(|_| error_not_found())?;
        if device != caller.device {
            not_session(&caller)?;
        }
        blocking(&server, move |store| {
            store.revoke_device_in_vault(vault, device)
        })
        .await?;
        server.revoke(device);
        Ok::<_, Response>(StatusCode::NO_CONTENT.into_response())
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

async fn epochs(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let (vault, device) = authorize(&server, &vault, &headers).await?;
        let epochs = blocking(&server, move |store| store.epochs_for(vault, device)).await?;
        Ok::<_, Response>(Json(epochs).into_response())
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

async fn publish_epoch(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let result = async {
        let (vault, member) = authorize_device(&server, &vault, &headers).await?;
        not_session(&member)?;
        let device = member.device;
        let publish: EpochPublish = serde_json::from_slice(&body)
            .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_json"))?;
        let interval = *server
            .epoch_min_interval
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let result = blocking(&server, move |store| {
            store.publish_epoch_limited(vault, device, &publish, interval)
        })
        .await?;
        Ok::<_, Response>(Json(result).into_response())
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

/// Refuses requests for other host names (DNS rebinding) and from web
/// origins that are not allowed, answers CORS preflights for allowed ones,
/// and marks every response unbuffered for reverse proxies.
async fn check_host(State(server): State<Arc<Server>>, request: Request, next: Next) -> Response {
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .map(|host| strip_port(host).to_ascii_lowercase());
    // `None`: no Origin header, as from native clients.
    let origin = request.headers().get(header::ORIGIN).map(|value| {
        value
            .to_str()
            .ok()
            .map(|origin| origin.to_ascii_lowercase())
            .filter(|origin| server.allowed_origins.contains(origin))
    });
    let mut response = if !host.is_some_and(|host| server.allowed_hosts.contains(&host)) {
        error(StatusCode::MISDIRECTED_REQUEST, "unknown_host")
    } else if let Some(None) = origin {
        error(StatusCode::FORBIDDEN, "unknown_origin")
    } else if request.method() == axum::http::Method::OPTIONS && origin.is_some() {
        let mut preflight = StatusCode::NO_CONTENT.into_response();
        let headers = preflight.headers_mut();
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET, POST, PUT, DELETE"),
        );
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static("authorization, content-type, x-pairing-secret"),
        );
        headers.insert(
            header::ACCESS_CONTROL_MAX_AGE,
            HeaderValue::from_static("600"),
        );
        preflight
    } else {
        next.run(request).await
    };
    let headers = response.headers_mut();
    if let Some(Some(origin)) = origin
        && let Ok(value) = HeaderValue::from_str(&origin)
    {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, value);
        // A browser reads `Retry-After` (epoch_rate_limited) only if it is
        // exposed; without it the page retries on its own backoff.
        headers.insert(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            HeaderValue::from_static("retry-after"),
        );
    }
    if !server.allowed_origins.is_empty() {
        headers.insert(header::VARY, HeaderValue::from_static("origin"));
    }
    headers.insert(
        HeaderName::from_static("x-accel-buffering"),
        HeaderValue::from_static("no"),
    );
    response
}

fn strip_port(host: &str) -> &str {
    if host.starts_with('[') {
        return host
            .split_once(']')
            .map_or(host, |(name, _)| &host[..=name.len()]);
    }
    match host.rsplit_once(':') {
        Some((name, port)) if !name.contains(':') && port.bytes().all(|b| b.is_ascii_digit()) => {
            name
        }
        _ => host,
    }
}

fn error(status: StatusCode, code: &str) -> Response {
    (status, Json(json!({ "error": code }))).into_response()
}

fn failure(failed: StoreError) -> Response {
    match failed {
        StoreError::NotFound => error_not_found(),
        StoreError::PassphraseTaken => error(StatusCode::CONFLICT, "passphrase_taken"),
        StoreError::Conflict => error(StatusCode::CONFLICT, "pairing_active"),
        StoreError::Gone => error_not_found(),
        StoreError::TooMany => error(StatusCode::TOO_MANY_REQUESTS, "too_many"),
        StoreError::RateLimited(seconds) => epoch_rate_limited(seconds),
        StoreError::BadBlob => error(StatusCode::BAD_REQUEST, "bad_blob"),
        StoreError::InvalidEpoch => error(StatusCode::BAD_REQUEST, "invalid_epoch"),
        StoreError::SessionExpired => error(StatusCode::UNAUTHORIZED, "session_expired"),
        StoreError::InvalidKind => error(StatusCode::BAD_REQUEST, "invalid_kind"),
        StoreError::InvalidLease => error(StatusCode::BAD_REQUEST, "invalid_lease"),
        StoreError::InvalidWraps => error(StatusCode::BAD_REQUEST, "invalid_wraps"),
        StoreError::Io(io)
            if matches!(
                io.kind(),
                std::io::ErrorKind::StorageFull | std::io::ErrorKind::QuotaExceeded
            ) =>
        {
            error(StatusCode::INSUFFICIENT_STORAGE, "storage_full")
        }
        StoreError::Io(_) | StoreError::Database(_) => {
            error(StatusCode::INTERNAL_SERVER_ERROR, "storage")
        }
    }
}

fn epoch_rate_limited(seconds: u64) -> Response {
    let mut response = error(StatusCode::TOO_MANY_REQUESTS, "epoch_rate_limited");
    if let Ok(value) = HeaderValue::from_str(&seconds.max(1).to_string()) {
        response.headers_mut().insert(header::RETRY_AFTER, value);
    }
    response
}

fn error_not_found() -> Response {
    error(StatusCode::NOT_FOUND, "not_found")
}

/// Runs blocking store work off the async threads.
fn blocking<T, W>(
    server: &Arc<Server>,
    work: W,
) -> impl Future<Output = Result<T, Response>> + use<T, W>
where
    T: Send + 'static,
    W: FnOnce(&Store) -> Result<T, StoreError> + Send + 'static,
{
    let server = server.clone();
    async move {
        tokio::task::spawn_blocking(move || work(&server.store))
            .await
            .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "internal"))?
            .map_err(failure)
    }
}

/// The vault and the authenticated device, or the same 404 for an unknown
/// vault, a missing token, a wrong token, and a revoked device.
async fn authorize(
    server: &Arc<Server>,
    vault: &str,
    headers: &HeaderMap,
) -> Result<(VaultId, DeviceId), Response> {
    authorize_device(server, vault, headers)
        .await
        .map(|(vault, authenticated)| (vault, authenticated.device))
}

/// Like [`authorize`], with the device's kind and lease. A web session past
/// its lease gets `401 session_expired`.
async fn authorize_device(
    server: &Arc<Server>,
    vault: &str,
    headers: &HeaderMap,
) -> Result<(VaultId, Authenticated), Response> {
    let vault: VaultId = vault.parse().map_err(|_| error_not_found())?;
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(str::to_owned)
        .ok_or_else(error_not_found)?;
    let device = blocking(server, move |store| {
        store.authenticate_device(vault, &token)
    })
    .await?;
    Ok((vault, device))
}

/// Refuses administrative routes to a web session: it may read and sync,
/// and remove itself, but not pair, list, or remove devices, or rotate.
fn not_session(device: &Authenticated) -> Result<(), Response> {
    if device.kind == DeviceKind::WebSession {
        return Err(error(StatusCode::FORBIDDEN, "forbidden_for_session"));
    }
    Ok(())
}

/// Refuses writes to a read-only web session.
fn not_read_only(device: &Authenticated) -> Result<(), Response> {
    if device.read_only {
        return Err(error(StatusCode::FORBIDDEN, "read_only"));
    }
    Ok(())
}

/// How long a wait may last for this device: a session's long poll or event
/// stream never outlives its lease.
fn lease_cap(server: &Arc<Server>, device: &Authenticated, wait: Duration) -> Duration {
    match device.expires_at {
        Some(at) => wait.min(Duration::from_secs(at.saturating_sub(server.store().now()))),
        None => wait,
    }
}

/// `DELETE /devices/self`: the caller removes itself (a web session's
/// logout). Its open long polls and event streams end.
async fn remove_self(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let (vault, caller) = authorize_device(&server, &vault, &headers).await?;
        let device = caller.device;
        blocking(&server, move |store| {
            store.revoke_device_in_vault(vault, device)
        })
        .await?;
        server.revoke(device);
        Ok::<_, Response>(StatusCode::NO_CONTENT.into_response())
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

#[derive(Deserialize)]
struct HeadsQuery {
    #[serde(default)]
    after: u64,
    #[serde(default = "default_limit")]
    limit: usize,
}

/// One page of heads by sequence; a vault's heads outgrow one response.
async fn heads(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    Query(query): Query<HeadsQuery>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let (vault, _) = authorize(&server, &vault, &headers).await?;
        let limit = query.limit.clamp(1, crate::store::MAX_PAGE);
        blocking(&server, move |store| {
            store.heads_page(vault, query.after, limit)
        })
        .await
    };
    match result.await {
        Ok(heads) => Json(heads).into_response(),
        Err(response) => response,
    }
}

/// One file's whole retained history (T17), oldest first. The versions
/// are sealed; the server learns nothing from this read.
async fn file_versions(
    State(server): State<Arc<Server>>,
    Path((vault, file)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let (vault, _) = authorize(&server, &vault, &headers).await?;
        let file: FileId = file.parse().map_err(|_| error_not_found())?;
        blocking(&server, move |store| store.file_versions(vault, file)).await
    };
    match result.await {
        Ok(versions) => Json(FileVersions { versions }).into_response(),
        Err(response) => response,
    }
}

#[derive(Deserialize)]
struct ChangesQuery {
    #[serde(default)]
    after: u64,
    /// A version the client knows the server stored, at `at_seq` (default
    /// `after`).
    at: Option<String>,
    at_seq: Option<u64>,
    #[serde(default = "default_limit")]
    limit: usize,
    #[serde(default)]
    wait: u64,
}

fn default_limit() -> usize {
    200
}

async fn changes(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    Query(query): Query<ChangesQuery>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let (vault, caller) = authorize_device(&server, &vault, &headers).await?;
        let device = caller.device;
        let at = match &query.at {
            Some(text) => Some((
                query.at_seq.unwrap_or(query.after),
                text.parse::<VersionId>()
                    .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_version"))?,
            )),
            None => None,
        };
        // Subscribe before reading, so a push in between is not missed.
        let mut receiver = server.sender(vault).subscribe();
        let mut revoked = server.revoked.subscribe();
        let read = |server: &Arc<Server>| {
            let (after, limit) = (query.after, query.limit);
            blocking(server, move |store| store.changes(vault, after, at, limit))
        };
        let page = read(&server).await?;
        let wait = lease_cap(
            &server,
            &caller,
            Duration::from_secs(query.wait.min(MAX_WAIT_SECONDS)),
        );
        if !page.versions.is_empty() || page.rewound || wait.is_zero() {
            return Ok(page);
        }
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            tokio::select! {
                _ = tokio::time::sleep_until(deadline) => break,
                () = server.stopped() => break,
                result = revoked.recv() => {
                    if matches!(result, Ok(revoked) if revoked == device) {
                        return Err(error_not_found());
                    }
                }
                _ = receiver.recv() => break,
            }
        }
        read(&server).await
    };
    match result.await {
        Ok(page) => Json(page).into_response(),
        Err(response) => response,
    }
}

async fn events(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
) -> Response {
    let (vault, caller) = match authorize_device(&server, &vault, &headers).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let device = caller.device;
    // A session's stream ends with its lease; a durable device has none.
    let lease = caller
        .expires_at
        .map(|at| Duration::from_secs(at.saturating_sub(server.store().now())));
    let receiver = server.sender(vault).subscribe();
    let mut revoked = server.revoked.subscribe();
    let current = match blocking(&server, move |store| store.sequence(vault)).await {
        Ok(sequence) => sequence,
        Err(response) => return response,
    };
    let stopped = server.stopped();
    let revoked = async move {
        loop {
            match revoked.recv().await {
                Ok(revoked) if revoked == device => return,
                Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => return,
            }
        }
    };
    let end = async move {
        let lease = async move {
            match lease {
                Some(left) => tokio::time::sleep(left).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            () = stopped => {}
            () = revoked => {}
            () = lease => {}
        }
    };
    let events =
        futures_util::StreamExt::take_until(sequence_events(server, vault, current, receiver), end);
    Sse::new(events)
        .keep_alive(KeepAlive::new().interval(HEARTBEAT).text("heartbeat"))
        .into_response()
}

/// The current sequence first, then each new one. A client that falls
/// behind gets the latest sequence; it reads `/changes` either way.
fn sequence_events(
    server: Arc<Server>,
    vault: VaultId,
    current: u64,
    receiver: broadcast::Receiver<u64>,
) -> impl Stream<Item = Result<Event, Infallible>> {
    let first = stream::once(async move { Ok(sequence_event(current)) });
    let rest = stream::unfold(
        (server, receiver),
        move |(server, mut receiver)| async move {
            let sequence = match receiver.recv().await {
                Ok(sequence) => sequence,
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    blocking(&server, move |store| store.sequence(vault))
                        .await
                        .ok()?
                }
                Err(broadcast::error::RecvError::Closed) => return None,
            };
            Some((Ok(sequence_event(sequence)), (server, receiver)))
        },
    );
    futures_util::StreamExt::chain(first, rest)
}

fn sequence_event(sequence: u64) -> Event {
    Event::default()
        .event("seq")
        .id(sequence.to_string())
        .data(sequence.to_string())
}

async fn conflicts(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let (vault, _) = authorize(&server, &vault, &headers).await?;
        let list = blocking(&server, move |store| store.conflicts(vault)).await?;
        Ok::<_, Response>(Json(json!({ "conflicts": list })).into_response())
    };
    match result.await {
        Ok(r) => r,
        Err(r) => r,
    }
}

async fn publish_conflict(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let result = async {
        let (vault, member) = authorize_device(&server, &vault, &headers).await?;
        not_session(&member)?;
        not_read_only(&member)?;
        let device = member.device;
        let publish: pkm_sync::ConflictPublish = serde_json::from_slice(&body)
            .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_json"))?;
        blocking(&server, move |store| {
            store.publish_conflict(vault, device, &publish)
        })
        .await?;
        Ok::<_, Response>(StatusCode::NO_CONTENT.into_response())
    };
    match result.await {
        Ok(r) => r,
        Err(r) => r,
    }
}

async fn resolve_conflict_handler(
    State(server): State<Arc<Server>>,
    Path((vault, file)): Path<(String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let result = async {
        let (vault, member) = authorize_device(&server, &vault, &headers).await?;
        not_session(&member)?;
        not_read_only(&member)?;
        let file: FileId = file.parse().map_err(|_| error_not_found())?;
        let resolve: pkm_sync::ConflictResolve = if body.is_empty() {
            return Err(error(StatusCode::BAD_REQUEST, "invalid_json"));
        } else {
            serde_json::from_slice(&body)
                .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_json"))?
        };
        blocking(&server, move |store| {
            store.resolve_conflict(vault, file, resolve.pending_revision)
        })
        .await?;
        Ok::<_, Response>(StatusCode::NO_CONTENT.into_response())
    };
    match result.await {
        Ok(r) => r,
        Err(r) => r,
    }
}

async fn push(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let result = async {
        let (vault, writer) = authorize_device(&server, &vault, &headers).await?;
        not_read_only(&writer)?;
        let device = writer.device;
        let push: Push = serde_json::from_slice(&body)
            .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_json"))?;
        let result = blocking(&server, move |store| store.push(vault, device, &push)).await?;
        if let PushResult::Accepted { seqs } = &result
            && let Some(last) = seqs.last()
        {
            let _ = server.sender(vault).send(*last);
        }
        Ok::<_, Response>(result)
    };
    match result.await {
        Ok(result) => Json(result).into_response(),
        Err(response) => response,
    }
}

#[derive(Deserialize)]
struct BlobList {
    blobs: Vec<BlobEntry>,
}

#[derive(Deserialize)]
struct BlobEntry {
    blob: BlobId,
    #[serde(default)]
    epoch: KeyEpoch,
}

#[derive(Deserialize)]
struct BlobQuery {
    #[serde(default)]
    epoch: KeyEpoch,
}

#[derive(Deserialize)]
struct CollectRequest {
    epoch: KeyEpoch,
}

async fn collect_blobs(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let result = async {
        let (vault, _) = authorize(&server, &vault, &headers).await?;
        let request: CollectRequest = serde_json::from_slice(&body)
            .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_json"))?;
        let report: GcReport = blocking(&server, move |store| {
            store.collect_blobs(vault, request.epoch, Duration::from_secs(3600))
        })
        .await?;
        Ok::<_, Response>(Json(report).into_response())
    };
    match result.await {
        Ok(response) => response,
        Err(response) => response,
    }
}

async fn missing_blobs(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let result = async {
        let (vault, device) = authorize(&server, &vault, &headers).await?;
        let list: BlobList = serde_json::from_slice(&body)
            .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_json"))?;
        if list.blobs.len() > 1024 {
            return Err(error(StatusCode::BAD_REQUEST, "too_many_blobs"));
        }
        let pairs: Vec<(BlobId, KeyEpoch)> = list
            .blobs
            .into_iter()
            .map(|entry| (entry.blob, entry.epoch))
            .collect();
        blocking(&server, move |store| {
            store.missing_blobs_for(vault, Some(device), &pairs)
        })
        .await
    };
    match result.await {
        Ok(missing) => Json(json!({ "missing": missing })).into_response(),
        Err(response) => response,
    }
}

async fn put_blob(
    State(server): State<Arc<Server>>,
    Path((vault, blob)): Path<(String, String)>,
    Query(query): Query<BlobQuery>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let result = async {
        let (vault, writer) = authorize_device(&server, &vault, &headers).await?;
        not_read_only(&writer)?;
        let device = writer.device;
        let blob: BlobId = blob
            .parse()
            .map_err(|_| error(StatusCode::BAD_REQUEST, "bad_blob"))?;
        blocking(&server, move |store| {
            store.put_blob_for(vault, Some(device), blob, query.epoch, &body)
        })
        .await
    };
    match result.await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(response) => response,
    }
}

async fn get_blob(
    State(server): State<Arc<Server>>,
    Path((vault, blob)): Path<(String, String)>,
    Query(query): Query<BlobQuery>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let (vault, device) = authorize(&server, &vault, &headers).await?;
        let blob: BlobId = blob.parse().map_err(|_| error_not_found())?;
        blocking(&server, move |store| {
            store.get_blob_for(vault, Some(device), blob, query.epoch)
        })
        .await
    };
    match result.await {
        Ok(bytes) => ([(header::CONTENT_TYPE, "application/octet-stream")], bytes).into_response(),
        Err(response) => response,
    }
}

#[cfg(test)]
mod tests {
    use super::strip_port;

    #[test]
    fn strips_ports() {
        assert_eq!(
            strip_port("sync.example.internal:443"),
            "sync.example.internal"
        );
        assert_eq!(strip_port("localhost"), "localhost");
        assert_eq!(strip_port("[::1]:8766"), "[::1]");
        assert_eq!(strip_port("[::1]"), "[::1]");
        assert_eq!(strip_port("::1"), "::1");
    }
}
