//! `/v1/mailbox`: the requests of `crates/pkm-mesh/src/mailbox/client.rs`.

use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{ConnectInfo, DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey};
use serde::Deserialize;
use serde_json::json;

use super::{JSON_LIMIT, SMALL_JSON_LIMIT, Server, error, failure};
use crate::{
    mailbox::{MailboxError, Mailboxes, NewKeys},
    store::random_hex,
};

/// A sealed piece of 1 MiB with its padding (`pkm_mesh::mailbox::MAX_SEALED`).
const MAX_PIECE: usize = (1 << 20) + 4096;
/// A key list: up to 1 MiB of sealed operations and the wraps, in base64.
const KEYS_LIMIT: usize = 2 << 20;
const CHALLENGE_LASTS: Duration = Duration::from_secs(60);
const LOGIN_LASTS: Duration = Duration::from_secs(600);
/// Challenges and logins that are kept at once.
const MOST_LOGINS: usize = 10_000;
/// A device asks for one every ten minutes.
const CHALLENGES_PER_MINUTE: usize = 60;

/// Who is logged in, in memory only: after a restart the devices log in again.
#[derive(Default)]
pub(super) struct Logins {
    challenges: Mutex<HashMap<[u8; 32], (String, Instant)>>,
    tokens: Mutex<HashMap<String, (String, String, Instant)>>,
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poison| poison.into_inner())
}

pub(super) fn routes() -> Router<Arc<Server>> {
    let large = |limit| DefaultBodyLimit::max(limit);
    Router::new()
        .route("/", get(ready))
        .route("/{box}", get(contents))
        .route("/{box}/challenge", post(challenge))
        .route("/{box}/login", post(login).layer(large(SMALL_JSON_LIMIT)))
        .route("/{box}/open", post(open).layer(large(SMALL_JSON_LIMIT)))
        .route("/{box}/keys", put(put_keys).layer(large(KEYS_LIMIT)))
        .route("/{box}/note", put(put_note).layer(large(JSON_LIMIT)))
        .route("/{box}/self", delete(leave))
        .route(
            "/{box}/parcels/{id}",
            get(pieces_of)
                .post(finish_parcel)
                .delete(delete_parcel)
                .layer(large(JSON_LIMIT)),
        )
        .route(
            "/{box}/parcels/{id}/{piece}",
            get(piece).put(put_piece).layer(large(MAX_PIECE)),
        )
}

fn refused(failed: MailboxError) -> Response {
    match failed {
        MailboxError::NotFound => error(StatusCode::NOT_FOUND, "not_found"),
        MailboxError::Refused => error(StatusCode::FORBIDDEN, "refused"),
        MailboxError::Overtaken => error(StatusCode::CONFLICT, "overtaken"),
        MailboxError::Full => error(StatusCode::INSUFFICIENT_STORAGE, "mailbox_full"),
        MailboxError::Invalid => error(StatusCode::BAD_REQUEST, "invalid"),
        MailboxError::Store(failed) => failure(failed),
    }
}

/// Runs blocking work on the mailboxes off the async threads.
async fn blocking<T: Send + 'static>(
    server: &Arc<Server>,
    work: impl FnOnce(&Mailboxes, u64) -> Result<T, MailboxError> + Send + 'static,
) -> Result<T, Response> {
    let server = server.clone();
    tokio::task::spawn_blocking(move || work(server.store.mailbox(), server.store.now()))
        .await
        .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "internal"))?
        .map_err(refused)
}

fn answer(result: Result<(), Response>) -> Response {
    match result {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(response) => response,
    }
}

/// Says that this server has mailboxes, before anything is asked of it.
async fn ready() -> Json<serde_json::Value> {
    Json(json!({ "mailbox": 1 }))
}

async fn challenge(
    State(server): State<Arc<Server>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(at): Path<String>,
    headers: HeaderMap,
) -> Response {
    let who = format!("mailbox-login:{}", server.client_ip(addr, &headers));
    if !server
        .rate
        .allow(&who, CHALLENGES_PER_MINUTE, Duration::from_secs(60))
    {
        return error(StatusCode::TOO_MANY_REQUESTS, "too_many");
    }
    let mut fresh = [0u8; 32];
    if getrandom::fill(&mut fresh).is_err() {
        return error(StatusCode::INTERNAL_SERVER_ERROR, "internal");
    }
    let mut challenges = lock(&server.logins.challenges);
    challenges.retain(|_, (_, at)| at.elapsed() < CHALLENGE_LASTS);
    if challenges.len() >= MOST_LOGINS {
        return error(StatusCode::TOO_MANY_REQUESTS, "too_many");
    }
    challenges.insert(fresh, (at, Instant::now()));
    Json(json!({ "challenge": STANDARD.encode(fresh) })).into_response()
}

#[derive(Deserialize)]
struct Login {
    device: String,
    challenge: String,
    signature: String,
}

fn from_hex(text: &str) -> Option<[u8; 32]> {
    let mut out = [0; 32];
    (text.len() == 64 && text.is_ascii()).then_some(())?;
    for (index, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).ok()?;
    }
    Some(out)
}

/// Whether `login` answers a challenge of this server for this box. The host
/// is the name and port the device used, so that an answer meant for another server
/// does not open this one.
fn proves(server: &Server, at: &str, host: &str, login: &Login) -> Option<()> {
    let challenge = STANDARD.decode(&login.challenge).ok()?;
    let challenge: [u8; 32] = challenge.try_into().ok()?;
    let (asked, since) = lock(&server.logins.challenges).remove(&challenge)?;
    (asked == at && since.elapsed() < CHALLENGE_LASTS).then_some(())?;
    // `pkm_mesh::mailbox::login_message`.
    let mut message = b"frostflake mailbox login 1\0".to_vec();
    message.extend(from_hex(at)?);
    message.extend((challenge.len() as u64).to_be_bytes());
    message.extend(challenge);
    message.extend(host.as_bytes());
    let key = VerifyingKey::from_bytes(&from_hex(&login.device)?).ok()?;
    let signature = STANDARD.decode(&login.signature).ok()?;
    let signature = Signature::from_bytes(&signature.try_into().ok()?);
    key.verify_strict(&message, &signature).ok()
}

async fn login(
    State(server): State<Arc<Server>>,
    Path(at): Path<String>,
    headers: HeaderMap,
    Json(request): Json<Login>,
) -> Response {
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if proves(&server, &at, &host, &request).is_none() {
        return error(StatusCode::FORBIDDEN, "refused");
    }
    let (box_name, key) = (at.clone(), request.device.clone());
    if let Err(response) = blocking(&server, move |store, _| store.may_enter(&at, &key)).await {
        return response;
    }
    let Ok(token) = random_hex(32) else {
        return error(StatusCode::INTERNAL_SERVER_ERROR, "internal");
    };
    let mut tokens = lock(&server.logins.tokens);
    tokens.retain(|_, (_, _, at)| at.elapsed() < LOGIN_LASTS);
    if tokens.len() >= MOST_LOGINS {
        return error(StatusCode::TOO_MANY_REQUESTS, "too_many");
    }
    tokens.insert(token.clone(), (box_name, request.device, Instant::now()));
    Json(json!({ "token": token })).into_response()
}

/// The key of the device that asks, if it is logged in and still on the
/// box's list.
async fn enter(server: &Arc<Server>, at: &str, headers: &HeaderMap) -> Result<String, Response> {
    let logged_out = || error(StatusCode::UNAUTHORIZED, "login");
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .ok_or_else(logged_out)?;
    let key = match lock(&server.logins.tokens).get(token) {
        Some((named, key, since)) if named == at && since.elapsed() < LOGIN_LASTS => key.clone(),
        _ => return Err(logged_out()),
    };
    let (at, asked) = (at.to_owned(), key.clone());
    blocking(server, move |store, _| store.may_enter(&at, &asked)).await?;
    Ok(key)
}

#[derive(Deserialize)]
struct Open {
    code: String,
    devices: Vec<String>,
}

async fn open(
    State(server): State<Arc<Server>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(at): Path<String>,
    headers: HeaderMap,
    Json(request): Json<Open>,
) -> Response {
    let who = format!("mailbox-open:{}", server.client_ip(addr, &headers));
    let tries = server.pairing.setup_per_minute;
    if !server.rate.allow(&who, tries, Duration::from_secs(60)) {
        return error(StatusCode::TOO_MANY_REQUESTS, "too_many");
    }
    answer(
        blocking(&server, move |store, now| {
            store.open_box(&at, &request.code, &request.devices, now)
        })
        .await,
    )
}

#[derive(Deserialize)]
struct Known {
    instance: Option<String>,
    since: Option<u64>,
    /// The row to go on from, for the parts after the first.
    from: Option<u64>,
}

async fn contents(
    State(server): State<Arc<Server>>,
    Path(at): Path<String>,
    Query(known): Query<Known>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let key = enter(&server, &at, &headers).await?;
        blocking(&server, move |store, now| {
            let from = known.from.unwrap_or(0);
            let known = known.instance.as_deref().zip(known.since);
            store.contents(&at, &key, known, from, now)
        })
        .await
    };
    let found = match result.await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let Some(all) = found.all else {
        return Json(json!({
            "instance": found.instance,
            "change": found.change,
            "unchanged": true,
        }))
        .into_response();
    };
    let text = |bytes: Vec<u8>| STANDARD.encode(bytes);
    let devices: Vec<_> = all
        .devices
        .into_iter()
        .map(|device| {
            json!({
                "key": device.key,
                "age": device.age,
                "seen": device.seen,
                "left": device.left,
                "note": device.note.map(text),
            })
        })
        .collect();
    let parcels: Vec<_> = all
        .parcels
        .into_iter()
        .map(|parcel| {
            json!({
                "id": parcel.id,
                "pieces": parcel.pieces,
                "size": parcel.size,
                "label": text(parcel.label),
            })
        })
        .collect();
    Json(json!({
        "instance": found.instance,
        "change": found.change,
        "number": all.number,
        "keys": all.keys.map(text),
        "devices": devices,
        "parcels": parcels,
        "next": found.next,
    }))
    .into_response()
}

#[derive(Deserialize)]
struct Keys {
    before: u64,
    number: u64,
    devices: Vec<String>,
    empty: bool,
    keys: String,
}

async fn put_keys(
    State(server): State<Arc<Server>>,
    Path(at): Path<String>,
    headers: HeaderMap,
    Json(request): Json<Keys>,
) -> Response {
    let Ok(keys) = STANDARD.decode(&request.keys) else {
        return error(StatusCode::BAD_REQUEST, "invalid");
    };
    let new = NewKeys {
        before: request.before,
        number: request.number,
        devices: request.devices,
        empty: request.empty,
        keys,
    };
    let result = async {
        let key = enter(&server, &at, &headers).await?;
        blocking(&server, move |store, now| {
            store.put_keys(&at, &key, &new, now)
        })
        .await
    };
    answer(result.await)
}

/// The key list a change was sealed under.
#[derive(Deserialize)]
struct Under {
    number: u64,
}

async fn put_note(
    State(server): State<Arc<Server>>,
    Path(at): Path<String>,
    Query(under): Query<Under>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let result = async {
        let key = enter(&server, &at, &headers).await?;
        blocking(&server, move |store, _| {
            store.put_note(&at, &key, under.number, &body)
        })
        .await
    };
    answer(result.await)
}

async fn leave(
    State(server): State<Arc<Server>>,
    Path(at): Path<String>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let key = enter(&server, &at, &headers).await?;
        blocking(&server, move |store, now| store.leave(&at, &key, now)).await
    };
    answer(result.await)
}

async fn pieces_of(
    State(server): State<Arc<Server>>,
    Path((at, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        enter(&server, &at, &headers).await?;
        blocking(&server, move |store, _| store.pieces_of(&at, &id)).await
    };
    match result.await {
        Ok(pieces) => Json(json!({ "pieces": pieces })).into_response(),
        Err(response) => response,
    }
}

async fn put_piece(
    State(server): State<Arc<Server>>,
    Path((at, id, piece)): Path<(String, String, u32)>,
    Query(under): Query<Under>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let result = async {
        let key = enter(&server, &at, &headers).await?;
        blocking(&server, move |store, now| {
            store.put_piece(&at, &key, under.number, &id, piece, &body, now)
        })
        .await
    };
    answer(result.await)
}

#[derive(Deserialize)]
struct Whole {
    number: u64,
    pieces: u32,
}

async fn finish_parcel(
    State(server): State<Arc<Server>>,
    Path((at, id)): Path<(String, String)>,
    Query(whole): Query<Whole>,
    headers: HeaderMap,
    label: Bytes,
) -> Response {
    let result = async {
        let key = enter(&server, &at, &headers).await?;
        blocking(&server, move |store, _| {
            store.finish_parcel(&at, &key, whole.number, &id, whole.pieces, &label)
        })
        .await
    };
    answer(result.await)
}

async fn piece(
    State(server): State<Arc<Server>>,
    Path((at, id, piece)): Path<(String, String, u32)>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        enter(&server, &at, &headers).await?;
        blocking(&server, move |store, _| store.piece(&at, &id, piece)).await
    };
    match result.await {
        Ok(body) => ([(header::CONTENT_TYPE, "application/octet-stream")], body).into_response(),
        Err(response) => response,
    }
}

async fn delete_parcel(
    State(server): State<Arc<Server>>,
    Path((at, id)): Path<(String, String)>,
    Query(under): Query<Under>,
    headers: HeaderMap,
) -> Response {
    let result = async {
        let key = enter(&server, &at, &headers).await?;
        blocking(&server, move |store, _| {
            store.delete_parcel(&at, &key, under.number, &id)
        })
        .await
    };
    answer(result.await)
}
