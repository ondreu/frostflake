//! Pages from the internet on a canvas: whether a site lets the app show it
//! in a frame, what a card says of one that does not, and the small page of
//! our own a YouTube video needs around it.

use crate::ai::{Answer, ask};
use crate::{CommandError, worker_failed};
use serde::Serialize;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::OnceLock;
use std::time::Duration;

/// The head of a page, with its title and picture, is in its first bytes.
const HEAD: u64 = 512 * 1024;

/// What a card shows of a page.
#[derive(Debug, Serialize)]
pub struct PageCard {
    /// Where the address leads in the end.
    url: String,
    /// Whether the page may be shown in a frame of the app; `None` when it
    /// did not answer as a page would, so nobody knows.
    frames: Option<bool>,
    /// The start of the page, for its title and picture.
    html: String,
}

/// Whether one source of a `frame-ancestors` list lets the app itself be the
/// page around. The app is `tauri://localhost` on Linux and macOS and
/// `http://tauri.localhost` elsewhere; a list that names sites never means it.
fn admits(source: &str, app_is_http: bool) -> bool {
    match source.to_ascii_lowercase().as_str() {
        "*" | "http:" => app_is_http,
        "tauri:" => !app_is_http,
        _ => false,
    }
}

/// Whether a page with these headers may be framed by the app, as browsers
/// decide it: every policy with `frame-ancestors` must allow it, and only
/// without one does `X-Frame-Options` count.
fn may_frame(policies: &[String], options: &[String], app_is_http: bool) -> bool {
    let mut named = false;
    for policy in policies.iter().flat_map(|header| header.split(',')) {
        // The first directive of a name counts.
        let ancestors = policy.split(';').find_map(|directive| {
            let mut words = directive.split_ascii_whitespace();
            words
                .next()
                .filter(|name| name.eq_ignore_ascii_case("frame-ancestors"))
                .map(|_| words)
        });
        if let Some(mut sources) = ancestors {
            named = true;
            if !sources.any(|source| admits(source, app_is_http)) {
                return false;
            }
        }
    }
    named
        || !options
            .iter()
            .flat_map(|header| header.split(','))
            .any(|value| {
                let value = value.trim();
                value.eq_ignore_ascii_case("deny") || value.eq_ignore_ascii_case("sameorigin")
            })
}

/// Whether the app's own pages have an http address on this system.
const APP_IS_HTTP: bool = cfg!(any(target_os = "android", windows));

fn card(url: &str) -> Result<PageCard, CommandError> {
    let mut answer = ask(url, Duration::from_secs(12))?;
    let all = |answer: &Answer, name: &str| -> Vec<String> {
        answer
            .response
            .headers()
            .get_all(name)
            .iter()
            .filter_map(|value| value.to_str().ok().map(str::to_owned))
            .collect()
    };
    let allowed = may_frame(
        &all(&answer, "content-security-policy"),
        &all(&answer, "x-frame-options"),
        APP_IS_HTTP,
    );
    let kind = answer.header("content-type").unwrap_or_default();
    let page = kind.starts_with("text/html") || kind.contains("xhtml");
    let shown = page || kind.starts_with("text/plain") || kind.starts_with("image/");
    let frames = if !allowed || (!shown && !kind.is_empty()) {
        Some(false)
    } else if (200..300).contains(&answer.status()) {
        Some(true)
    } else {
        None
    };
    // A page that breaks off still has the title it began with.
    let html = if page {
        answer.text(HEAD).unwrap_or_default()
    } else {
        String::new()
    };
    Ok(PageCard {
        url: answer.url.to_string(),
        frames,
        html,
    })
}

/// Reads what a card says of a public web page, and whether it may be framed.
#[tauri::command]
pub async fn page_card(url: String) -> Result<PageCard, CommandError> {
    tauri::async_runtime::spawn_blocking(move || card(&url))
        .await
        .map_err(|error| worker_failed("page_card", &error))?
}

// ---- A YouTube video ----------------------------------------------------
//
// YouTube plays only for a page that says where it is, by the referrer. Pages
// of `tauri://localhost` have none to send. So the video's frame stands in a
// page of its own, which this device serves to itself on 127.0.0.1 and which
// holds nothing but that frame.

const PLAYER: &str = "https://www.youtube-nocookie.com/embed/";

/// The video and start of a YouTube embed address, or `None` for any other.
fn video(src: &str) -> Option<(&str, u32)> {
    let rest = src.strip_prefix(PLAYER)?;
    let (id, query) = rest.split_once('?').unwrap_or((rest, ""));
    let good = id.len() == 11
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
    let start = match query {
        "" => 0,
        _ => query.strip_prefix("start=")?.parse().ok()?,
    };
    good.then_some((id, start))
}

fn player_page(id: &str, start: u32) -> String {
    let start = if start > 0 {
        format!("?start={start}")
    } else {
        String::new()
    };
    format!(
        "<!doctype html><meta charset=\"utf-8\"><title>YouTube</title>\
         <style>html,body,iframe{{margin:0;width:100%;height:100%;border:0;display:block;overflow:hidden;background:#000}}</style>\
         <iframe src=\"{PLAYER}{id}{start}\" title=\"YouTube\" allow=\"fullscreen; autoplay; encrypted-media\" allowfullscreen referrerpolicy=\"strict-origin\"></iframe>"
    )
}

/// Answers one request: the player for a video's address, nothing else.
fn serve(stream: TcpStream, port: u16) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    let mut lines = BufReader::new(stream.try_clone()?.take(16 * 1024)).lines();
    let first = lines.next().transpose()?.unwrap_or_default();
    let mut own = false;
    for line in lines {
        let line = line?;
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("host")
        {
            own = value.trim() == format!("127.0.0.1:{port}");
        }
    }
    let asked = first
        .strip_prefix("GET /youtube/")
        .and_then(|rest| rest.split(' ').next())
        .map(|rest| format!("{PLAYER}{rest}"));
    let page = asked
        .as_deref()
        .filter(|_| own)
        .and_then(video)
        .map(|(id, start)| player_page(id, start));
    let (status, body) = match page {
        Some(page) => ("200 OK", page),
        None => ("404 Not Found", String::new()),
    };
    let mut stream = stream;
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; frame-src https://www.youtube-nocookie.com\r\n\
         X-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )?;
    stream.flush()
}

/// The port of the player page, started with the first video.
fn player_port() -> Option<u16> {
    static PORT: OnceLock<Option<u16>> = OnceLock::new();
    *PORT.get_or_init(|| {
        let listener = TcpListener::bind(("127.0.0.1", 0)).ok()?;
        let port = listener.local_addr().ok()?.port();
        std::thread::Builder::new()
            .name("player-page".into())
            .spawn(move || {
                for stream in listener.incoming().flatten() {
                    // One that does not ask in time holds up no other.
                    let _ = std::thread::Builder::new()
                        .name("player-page".into())
                        .spawn(move || serve(stream, port));
                }
            })
            .ok()?;
        Some(port)
    })
}

/// The address a frame loads for a YouTube embed: the embed itself where the
/// app's pages have a web address to send along, else our page around it.
#[tauri::command]
pub fn video_frame(src: String) -> Option<String> {
    let (id, start) = video(&src)?;
    if APP_IS_HTTP {
        return Some(src);
    }
    let port = player_port()?;
    let start = if start > 0 {
        format!("?start={start}")
    } else {
        String::new()
    };
    Some(format!("http://127.0.0.1:{port}/youtube/{id}{start}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frames(policies: &[&str], options: &[&str], app_is_http: bool) -> bool {
        let own = |list: &[&str]| list.iter().map(|item| item.to_string()).collect::<Vec<_>>();
        may_frame(&own(policies), &own(options), app_is_http)
    }

    #[test]
    fn a_site_that_forbids_frames_is_known_by_its_headers() {
        assert!(frames(&[], &[], false));
        for refusal in ["SAMEORIGIN", "deny", " Deny ", "SAMEORIGIN, SAMEORIGIN"] {
            assert!(!frames(&[], &[refusal], false), "{refusal}");
            assert!(!frames(&[], &[refusal], true), "{refusal}");
        }
        // Browsers do not know this one, so it forbids nothing.
        assert!(frames(&[], &["ALLOWALL"], false));
        for refusal in [
            "frame-ancestors 'none'",
            "default-src *; Frame-Ancestors 'self' https://*.example.com;",
            "script-src 'self', frame-ancestors 'self'",
            "frame-ancestors",
        ] {
            assert!(!frames(&[refusal], &[], true), "{refusal}");
        }
        assert!(frames(&["default-src 'self'"], &[], false));
        // `frame-ancestors` decides alone where it is given.
        assert!(frames(&["frame-ancestors *"], &["DENY"], true));
        assert!(
            !frames(&["frame-ancestors *"], &[], false),
            "* is http and https only"
        );
        assert!(!frames(
            &["frame-ancestors *", "frame-ancestors 'self'"],
            &[],
            true
        ));
    }

    #[test]
    fn a_card_never_reads_the_users_own_network() {
        for url in [
            "http://127.0.0.1:9/",
            "http://localhost:9/",
            "file:///etc/passwd",
        ] {
            assert!(card(url).is_err(), "{url}");
        }
    }

    #[test]
    fn only_a_youtube_embed_gets_a_player_page() {
        let embed = |rest: &str| format!("{PLAYER}{rest}");
        assert_eq!(video(&embed("dQw4w9WgXcQ")), Some(("dQw4w9WgXcQ", 0)));
        assert_eq!(
            video(&embed("dQw4w9WgXcQ?start=42")),
            Some(("dQw4w9WgXcQ", 42))
        );
        for bad in [
            embed("short"),
            embed("dQw4w9WgXc\""),
            embed("dQw4w9WgXcQ?start=1\"><script>"),
            embed("dQw4w9WgXcQ?autoplay=1"),
            "https://example.com/embed/dQw4w9WgXcQ".into(),
        ] {
            assert_eq!(video(&bad), None, "{bad}");
        }
    }

    #[test]
    fn the_player_page_answers_for_videos_and_nothing_else() {
        let port = player_port().unwrap();
        let ask = |path: &str, host: &str| {
            let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
            write!(stream, "GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
            let mut answer = String::new();
            stream.read_to_string(&mut answer).unwrap();
            answer
        };
        let own = format!("127.0.0.1:{port}");
        let page = ask("/youtube/dQw4w9WgXcQ?start=42", &own);
        assert!(page.starts_with("HTTP/1.1 200 OK"), "{page}");
        assert!(
            page.contains("youtube-nocookie.com/embed/dQw4w9WgXcQ?start=42\""),
            "{page}"
        );
        assert!(page.contains("referrerpolicy=\"strict-origin\""), "{page}");
        for (path, host) in [
            ("/", own.as_str()),
            ("/youtube/../../etc/passwd", &own),
            ("/youtube/dQw4w9WgXcQ", "evil.example"),
        ] {
            assert!(ask(path, host).starts_with("HTTP/1.1 404"), "{path} {host}");
        }
    }
}
