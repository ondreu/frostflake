// A sound or a video plays from a temporary opaque address, piece by piece, so
// a file of any size is never in memory. No address names a vault path, and
// closing the file or switching vaults ends it. Windows, macOS and Android play
// the app's own scheme (`vaultvideo`); Linux needs `media_server`.
use crate::{CommandError, Open, Session, failed, vault_task, video_range};
use pkm_core::file_kind::FileKind;
use std::{
    collections::HashMap,
    io::{Read, Seek, SeekFrom},
    sync::{Arc, Mutex, Weak},
};
use tauri::{
    Manager, State,
    http::{Method, Request, Response},
};

/// Track identifiers usually live in the header or a trailing MOV/MP4 moov box.
/// Read bounded samples only when the player reports a failure.
#[tauri::command]
pub async fn video_sample(
    session: State<'_, Session>,
    path: String,
) -> Result<tauri::ipc::Response, CommandError> {
    let open = session.current()?;
    let bytes = vault_task(move || {
        const WINDOW: u64 = 256 * 1024;
        let (mut file, size) = open.vault.stream_attachment(&path)?;
        let mut bytes = Vec::new();
        file.by_ref().take(WINDOW).read_to_end(&mut bytes)?;
        if size > WINDOW {
            file.seek(SeekFrom::Start((size - WINDOW).max(WINDOW)))?;
            file.take(WINDOW).read_to_end(&mut bytes)?;
        }
        Ok(bytes)
    })
    .await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[derive(Clone)]
struct Grant {
    open: Weak<Open>,
    path: String,
    mime: String,
}

/// The files being played, by the address each was given.
#[derive(Default)]
pub struct Streams(Mutex<HashMap<String, Grant>>);

impl Streams {
    fn grants(&self) -> std::sync::MutexGuard<'_, HashMap<String, Grant>> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The file of an address, while the vault it is in is the open one.
    fn grant(&self, id: &str, session: &Session) -> Option<(Arc<Open>, Grant)> {
        let grant = self.grants().get(id)?.clone();
        let open = session.get()?;
        grant
            .open
            .ptr_eq(&Arc::downgrade(&open))
            .then_some((open, grant))
    }
}

/// Where a file is played from until `stop_media`.
#[derive(serde::Serialize)]
pub struct Playing {
    id: String,
    /// The whole address, on Linux; elsewhere the page makes one of the app's
    /// own (`vaultvideo`) from the id.
    url: Option<String>,
}

#[tauri::command]
pub async fn start_media(
    app: tauri::AppHandle,
    session: State<'_, Session>,
    streams: State<'_, Streams>,
    path: String,
) -> Result<Playing, CommandError> {
    let open = session.current()?;
    let vault = Arc::clone(&open.vault);
    let name = path.clone();
    let kind = vault_task(move || vault.file_kind(&name)).await?;
    let mime = match kind {
        FileKind::Media { mime } => mime,
        _ => return Err(failed("not_media", "This file is not sound or video.")),
    };
    let mut random = [0; 32];
    getrandom::fill(&mut random).map_err(|_| failed("media", "Cannot play this file."))?;
    let id = random.map(|byte| format!("{byte:02x}")).concat();
    let url = address(&app, &id)?;
    let mut grants = streams.grants();
    grants.retain(|_, grant| grant.open.ptr_eq(&Arc::downgrade(&open)));
    grants.insert(
        id.clone(),
        Grant {
            open: Arc::downgrade(&open),
            path,
            mime,
        },
    );
    Ok(Playing { id, url })
}

#[tauri::command]
pub fn stop_media(streams: State<'_, Streams>, id: String) {
    streams.grants().remove(&id);
}

/// `WebKitGTK`'s player opens no address of the app's own; see `media_server`.
#[cfg(target_os = "linux")]
fn address(app: &tauri::AppHandle, id: &str) -> Result<Option<String>, CommandError> {
    static PORT: Mutex<Option<u16>> = Mutex::new(None);
    let mut port = PORT
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let port = match *port {
        Some(port) => port,
        None => {
            let started = crate::media_server::start(Arc::new(Playable(app.clone())))
                .map_err(|_| failed("media", "Cannot play this file."))?;
            *port.insert(started)
        }
    };
    Ok(Some(format!("http://127.0.0.1:{port}/media/{id}")))
}

#[cfg(not(target_os = "linux"))]
#[allow(clippy::unnecessary_wraps)]
fn address(_app: &tauri::AppHandle, _id: &str) -> Result<Option<String>, CommandError> {
    Ok(None)
}

#[cfg(target_os = "linux")]
struct Playable(tauri::AppHandle);

#[cfg(target_os = "linux")]
impl crate::media_server::Files for Playable {
    type File = Box<dyn crate::media_server::Bytes>;

    fn open(&self, token: &str) -> Option<(Self::File, u64, String)> {
        let (open, grant) = self
            .0
            .state::<Streams>()
            .grant(token, &self.0.state::<Session>())?;
        // The read scope and every folder on the way are checked with every seek.
        let (file, size) = open.vault.stream_attachment(&grant.path).ok()?;
        Some((Box::new(file), size, grant.mime))
    }

    fn holds(&self, token: &str) -> bool {
        self.0
            .state::<Streams>()
            .grant(token, &self.0.state::<Session>())
            .is_some()
    }
}

fn serve(app: &tauri::AppHandle, request: &Request<Vec<u8>>) -> Option<Response<Vec<u8>>> {
    if request.method() != Method::GET && request.method() != Method::HEAD {
        return None;
    }
    let id = request.uri().path().strip_prefix('/')?;
    let (open, grant) = app.state::<Streams>().grant(id, &app.state::<Session>())?;
    // Recheck the read scope and every directory component on every seek.
    let (mut file, size) = open.vault.stream_attachment(&grant.path).ok()?;
    let header = request
        .headers()
        .get("range")
        .map(|v| v.to_str().unwrap_or(""));
    let mut reply = Response::builder()
        .header("Accept-Ranges", "bytes")
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Type", grant.mime);
    if request.method() == Method::HEAD {
        return reply.header("Content-Length", size).body(Vec::new()).ok();
    }
    let Some(range) = video_range::select(header, size) else {
        return reply
            .status(416)
            .header("Content-Range", format!("bytes */{size}"))
            .body(Vec::new())
            .ok();
    };
    if header.is_some() || range.end < size {
        reply = reply.status(206).header(
            "Content-Range",
            format!("bytes {}-{}/{size}", range.start, range.end - 1),
        );
    }
    file.seek(SeekFrom::Start(range.start)).ok()?;
    let mut body = vec![0; (range.end - range.start) as usize];
    file.read_exact(&mut body).ok()?;
    reply.header("Content-Length", body.len()).body(body).ok()
}

pub fn register(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder
        .manage(Streams::default())
        // A page that is loaded again closed no file before it went.
        .on_page_load(|webview, load| {
            if load.event() == tauri::webview::PageLoadEvent::Started {
                webview.state::<Streams>().grants().clear();
            }
        })
        .register_asynchronous_uri_scheme_protocol("vaultvideo", |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let response = serve(&app, &request).unwrap_or_else(|| {
                    let mut missing = Response::new(Vec::new());
                    *missing.status_mut() = tauri::http::StatusCode::NOT_FOUND;
                    missing
                });
                responder.respond(response);
            });
        })
}
