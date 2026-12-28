// The media element gets a temporary opaque URL. No URL can name a vault
// path directly, and switching notebooks invalidates outstanding grants.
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

#[derive(Default)]
pub struct Streams(Mutex<HashMap<String, Grant>>);

/// `None` on Linux: WebKitGTK's player (GStreamer) opens only http, https and
/// blob addresses, so there the page plays the file's bytes from a blob.
#[tauri::command]
pub async fn start_video(
    session: State<'_, Session>,
    streams: State<'_, Streams>,
    path: String,
) -> Result<Option<String>, CommandError> {
    if cfg!(target_os = "linux") {
        return Ok(None);
    }
    let open = session.current()?;
    let vault = Arc::clone(&open.vault);
    let name = path.clone();
    let kind = vault_task(move || vault.file_kind(&name)).await?;
    let mime = match kind {
        FileKind::Media { mime } if mime.starts_with("video/") => mime,
        _ => return Err(failed("not_video", "This file is not a video.")),
    };
    let mut random = [0; 24];
    getrandom::fill(&mut random).map_err(|_| failed("video", "Cannot start video."))?;
    let id = random.map(|byte| format!("{byte:02x}")).concat();
    let mut streams = streams
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    streams.retain(|_, grant| grant.open.ptr_eq(&Arc::downgrade(&open)));
    streams.insert(
        id.clone(),
        Grant {
            open: Arc::downgrade(&open),
            path,
            mime,
        },
    );
    Ok(Some(id))
}

#[tauri::command]
pub fn stop_video(streams: State<'_, Streams>, id: String) {
    streams
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .remove(&id);
}

fn serve(app: &tauri::AppHandle, request: &Request<Vec<u8>>) -> Option<Response<Vec<u8>>> {
    if request.method() != Method::GET && request.method() != Method::HEAD {
        return None;
    }
    let id = request.uri().path().strip_prefix('/')?;
    let grant = app.state::<Streams>().0.lock().ok()?.get(id)?.clone();
    let open = app.state::<Session>().get()?;
    if !grant.open.ptr_eq(&Arc::downgrade(&open)) {
        return None;
    }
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
