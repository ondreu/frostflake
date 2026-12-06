//! The HTTP API from `docs/sync.md`, under `/v1/vaults/{vault}`, with a
//! device bearer token. Unknown and forbidden vaults answer the same 404.

use std::{
    collections::HashMap,
    convert::Infallible,
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::{get, post, put},
};
use futures_util::{Stream, stream};
use pkm_sync::{BlobId, DeviceId, Push, PushResult, VaultId, VersionId, envelope::MAX_BLOB};
use serde::Deserialize;
use serde_json::json;
use tokio::sync::broadcast;

use crate::store::{Store, StoreError};

/// The longest long poll a client may ask for.
pub const MAX_WAIT_SECONDS: u64 = 25;
/// The interval of SSE heartbeat comments.
pub const HEARTBEAT: Duration = Duration::from_secs(15);
const JSON_LIMIT: usize = 1 << 20;

pub struct Server {
    store: Store,
    events: Mutex<HashMap<VaultId, broadcast::Sender<u64>>>,
    allowed_hosts: Vec<String>,
    /// Web app origins (`https://app.example.com`) that may call the API
    /// from a browser. Requests carrying any other `Origin` are refused.
    allowed_origins: Vec<String>,
    /// Set once the process is stopping: open long polls and event streams
    /// end at once, so a graceful shutdown does not wait for them.
    stopping: tokio::sync::watch::Sender<bool>,
}

impl Server {
    /// `allowed_hosts` are host names (without ports) accepted in the Host
    /// header besides the loopback names.
    pub fn new(store: Store, allowed_hosts: Vec<String>) -> Arc<Self> {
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
            allowed_hosts: hosts,
            allowed_origins: Vec::new(),
            stopping: tokio::sync::watch::Sender::new(false),
        })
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
        let mut server = Arc::into_inner(Self::new(store, allowed_hosts)).expect("a new server");
        server.allowed_origins = origins
            .into_iter()
            .map(|origin| origin.trim_end_matches('/').to_ascii_lowercase())
            .collect();
        Arc::new(server)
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
        .route("/events", get(events))
        .route(
            "/versions",
            post(push).layer(DefaultBodyLimit::max(JSON_LIMIT)),
        )
        .route(
            "/blobs/missing",
            post(missing_blobs).layer(DefaultBodyLimit::max(JSON_LIMIT)),
        )
        .route(
            "/blobs/{blob}",
            put(put_blob)
                .get(get_blob)
                .layer(DefaultBodyLimit::max(MAX_BLOB)),
        );
    Router::new()
        .nest("/v1/vaults/{vault}", vault)
        .layer(middleware::from_fn_with_state(server.clone(), check_host))
        .with_state(server)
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
            HeaderValue::from_static("GET, POST, PUT"),
        );
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static("authorization, content-type"),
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
        StoreError::BadBlob => error(StatusCode::BAD_REQUEST, "bad_blob"),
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
    let vault: VaultId = vault.parse().map_err(|_| error_not_found())?;
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(str::to_owned)
        .ok_or_else(error_not_found)?;
    let device = blocking(server, move |store| store.authenticate(vault, &token)).await?;
    Ok((vault, device))
}

async fn heads(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let (vault, _) = authorize(&server, &vault, &headers).await?;
        blocking(&server, move |store| store.heads(vault)).await
    };
    match result.await {
        Ok(heads) => Json(heads).into_response(),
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
        let (vault, _) = authorize(&server, &vault, &headers).await?;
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
        let read = |server: &Arc<Server>| {
            let (after, limit) = (query.after, query.limit);
            blocking(server, move |store| store.changes(vault, after, at, limit))
        };
        let page = read(&server).await?;
        let wait = Duration::from_secs(query.wait.min(MAX_WAIT_SECONDS));
        if !page.versions.is_empty() || page.rewound || wait.is_zero() {
            return Ok(page);
        }
        tokio::select! {
            _ = tokio::time::timeout(wait, receiver.recv()) => {}
            () = server.stopped() => {}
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
    let (vault, _) = match authorize(&server, &vault, &headers).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let receiver = server.sender(vault).subscribe();
    let current = match blocking(&server, move |store| store.sequence(vault)).await {
        Ok(sequence) => sequence,
        Err(response) => return response,
    };
    let stopped = server.stopped();
    let events = futures_util::StreamExt::take_until(
        sequence_events(server, vault, current, receiver),
        stopped,
    );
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

async fn push(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let result = async {
        let (vault, device) = authorize(&server, &vault, &headers).await?;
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
    blobs: Vec<BlobId>,
}

async fn missing_blobs(
    State(server): State<Arc<Server>>,
    Path(vault): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let result = async {
        let (vault, _) = authorize(&server, &vault, &headers).await?;
        let list: BlobList = serde_json::from_slice(&body)
            .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_json"))?;
        if list.blobs.len() > 1024 {
            return Err(error(StatusCode::BAD_REQUEST, "too_many_blobs"));
        }
        blocking(&server, move |store| {
            store.missing_blobs(vault, &list.blobs)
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
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let result = async {
        let (vault, _) = authorize(&server, &vault, &headers).await?;
        let blob: BlobId = blob
            .parse()
            .map_err(|_| error(StatusCode::BAD_REQUEST, "bad_blob"))?;
        blocking(&server, move |store| store.put_blob(vault, blob, &body)).await
    };
    match result.await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(response) => response,
    }
}

async fn get_blob(
    State(server): State<Arc<Server>>,
    Path((vault, blob)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let (vault, _) = authorize(&server, &vault, &headers).await?;
        let blob: BlobId = blob.parse().map_err(|_| error_not_found())?;
        blocking(&server, move |store| store.get_blob(vault, blob)).await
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
