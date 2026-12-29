//! Plays files of the vault on Linux. `WebKitGTK` hands a sound or a video to
//! `GStreamer`, which opens no address of the app's own (`tauri://`,
//! `vaultvideo://`), only http, https and blob. A blob is the whole file in
//! memory. So this device serves the file that is open to itself, on 127.0.0.1.
//!
//! What keeps everything else out:
//! - the address holds 32 random bytes, made anew for each file that is
//!   opened, and is worth nothing once the file is closed, the page is loaded
//!   again, or another vault is opened;
//! - it stands for one file. No path is ever taken from a request;
//! - the vault checks the path, the read scope and links each time it opens it;
//! - a request that names another host (a name that leads here), or that says
//!   it comes from a page on the web, gets the same bare 404 as a wrong address;
//! - no answer allows another origin to read it, and nothing is logged.

use std::io::{BufRead, BufReader, ErrorKind, Read, Seek, SeekFrom, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use crate::video_range;

/// What is read from the file at a time: all that is ever in memory of it.
const PIECE: usize = 256 * 1024;
/// So many requests at once; a player has one or two open.
const REQUESTS: usize = 64;
/// How often a request nobody reads from (a paused video) looks whether its
/// file is still open.
const LOOK: Duration = Duration::from_millis(500);
/// The address the app's own pages have on Linux.
const APP: &str = "tauri://localhost";

/// The bytes of an open file.
pub trait Bytes: Read + Seek {}
impl<T: Read + Seek> Bytes for T {}

/// The files that may be played now.
pub trait Files: Send + Sync + 'static {
    type File: Bytes;
    /// The file of an address, its size and MIME type; `None` when the address
    /// stands for nothing, or no longer.
    fn open(&self, token: &str) -> Option<(Self::File, u64, String)>;
    /// Whether the address still stands for a file.
    fn holds(&self, token: &str) -> bool;
}

/// Starts to serve on a free port of 127.0.0.1 and returns the port.
pub fn start(files: Arc<impl Files>) -> std::io::Result<u16> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let port = listener.local_addr()?.port();
    let open = Arc::new(AtomicUsize::new(0));
    std::thread::Builder::new()
        .name("media".into())
        .spawn(move || {
            for stream in listener.incoming().flatten() {
                let slot = Slot::take(&open);
                let Some(slot) = slot else { continue };
                let files = Arc::clone(&files);
                let _ = std::thread::Builder::new()
                    .name("media".into())
                    .spawn(move || {
                        let _slot = slot;
                        // The player closes the connection for every seek: no error worth a word.
                        let _ = answer(stream, port, files.as_ref());
                    });
            }
        })?;
    Ok(port)
}

struct Slot(Arc<AtomicUsize>);
impl Slot {
    fn take(open: &Arc<AtomicUsize>) -> Option<Self> {
        let slot = Self(Arc::clone(open));
        (open.fetch_add(1, Ordering::AcqRel) < REQUESTS).then_some(slot)
    }
}
impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

struct Asked {
    token: String,
    range: Option<String>,
    /// Only the size and the type are wanted.
    head: bool,
}

/// The request, when it is one a player of the app's own page makes.
fn read_request(input: impl Read, port: u16) -> Option<Asked> {
    let mut lines = BufReader::new(input.take(16 * 1024)).lines();
    let first = lines.next()?.ok()?;
    let mut words = first.split(' ');
    let head = match words.next()? {
        "GET" => false,
        "HEAD" => true,
        _ => return None,
    };
    let token = words.next()?.strip_prefix("/media/")?.to_owned();
    if !words.next()?.starts_with("HTTP/1.") || words.next().is_some() {
        return None;
    }
    if token.len() != 64 || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let (mut own, mut range) = (false, None);
    loop {
        // Cut off or too long: no end of the head, no answer.
        let line = lines.next()?.ok()?;
        if line.is_empty() {
            break;
        }
        let (name, value) = line.split_once(':')?;
        let value = value.trim();
        match name.to_ascii_lowercase().as_str() {
            "host" => {
                if own || value != format!("127.0.0.1:{port}") {
                    return None;
                }
                own = true;
            }
            "origin" if value != APP => return None,
            "referer" if value != APP && !value.starts_with("tauri://localhost/") => return None,
            // Never a page, a frame or a script's own request.
            "sec-fetch-dest" if !matches!(value, "video" | "audio") => return None,
            "range" => range = Some(value.to_owned()),
            _ => {}
        }
    }
    own.then_some(Asked { token, range, head })
}

fn answer(mut stream: TcpStream, port: u16, files: &impl Files) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(LOOK))?;
    let asked = read_request(&stream, port);
    let found = asked.and_then(|asked| files.open(&asked.token).map(|file| (asked, file)));
    let Some((asked, (mut file, size, mime))) = found else {
        return stream.write_all(
            b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        );
    };
    let common = "Accept-Ranges: bytes\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n";
    let range = match asked.range.as_deref() {
        // An empty file has no first byte to ask for.
        None => 0..size,
        Some(header) => match video_range::parse(header, size) {
            Some(range) => range,
            None => {
                return stream.write_all(
                    format!("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{size}\r\nContent-Length: 0\r\n{common}\r\n").as_bytes(),
                );
            }
        },
    };
    let status = if asked.range.is_some() {
        format!(
            "206 Partial Content\r\nContent-Range: bytes {}-{}/{size}",
            range.start,
            range.end - 1
        )
    } else {
        "200 OK".to_owned()
    };
    let length = range.end - range.start;
    stream.write_all(
        format!(
            "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {length}\r\n{common}\r\n"
        )
        .as_bytes(),
    )?;
    if asked.head {
        return Ok(());
    }
    file.seek(SeekFrom::Start(range.start))?;
    let mut file = file.take(length);
    let mut piece = vec![0; PIECE];
    loop {
        let read = file.read(&mut piece)?;
        // The file may have become shorter: the player sees a connection that ends early.
        if read == 0 || !send(&mut stream, &piece[..read], || files.holds(&asked.token))? {
            return Ok(());
        }
    }
}

/// Sends all of it as fast as it is taken; false once the file was closed.
fn send(
    stream: &mut TcpStream,
    mut bytes: &[u8],
    holds: impl Fn() -> bool,
) -> std::io::Result<bool> {
    while !bytes.is_empty() {
        if !holds() {
            return Ok(false);
        }
        match stream.write(bytes) {
            Ok(0) => return Ok(false),
            Ok(sent) => bytes = &bytes[sent..],
            Err(error)
                if matches!(
                    error.kind(),
                    ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted
                ) => {}
            Err(error) => return Err(error),
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::time::Instant;

    /// 3 GiB that exist nowhere: each byte tells where it is.
    const LONG: u64 = 3 << 30;
    struct Made {
        at: u64,
        size: u64,
    }
    fn byte(at: u64) -> u8 {
        (at.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 56) as u8
    }
    impl Read for Made {
        fn read(&mut self, into: &mut [u8]) -> std::io::Result<usize> {
            let count = into
                .len()
                .min(usize::try_from(self.size - self.at).unwrap_or(usize::MAX));
            for slot in &mut into[..count] {
                *slot = byte(self.at);
                self.at += 1;
            }
            Ok(count)
        }
    }
    impl Seek for Made {
        fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
            let SeekFrom::Start(at) = to else {
                unreachable!()
            };
            self.at = at;
            Ok(at)
        }
    }

    #[derive(Default)]
    struct Shelf(Mutex<HashMap<String, u64>>);
    impl Files for Shelf {
        type File = Made;
        fn open(&self, token: &str) -> Option<(Made, u64, String)> {
            let size = *self.0.lock().unwrap().get(token)?;
            Some((Made { at: 0, size }, size, "video/mp4".into()))
        }
        fn holds(&self, token: &str) -> bool {
            self.0.lock().unwrap().contains_key(token)
        }
    }

    fn token(of: char) -> String {
        of.to_string().repeat(64)
    }
    fn serving() -> (Arc<Shelf>, u16) {
        let shelf = Arc::new(Shelf::default());
        shelf.0.lock().unwrap().insert(token('a'), LONG);
        let port = start(Arc::clone(&shelf)).unwrap();
        (shelf, port)
    }
    fn send_raw(port: u16, text: &str) -> TcpStream {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        stream.write_all(text.as_bytes()).unwrap();
        stream
    }
    fn get(port: u16, path: &str, more: &str) -> (String, Vec<u8>) {
        let mut stream = send_raw(
            port,
            &format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{more}\r\n"),
        );
        let mut reply = Vec::new();
        stream.read_to_end(&mut reply).unwrap();
        let end = reply.windows(4).position(|four| four == b"\r\n\r\n");
        let end = end.expect("a whole head");
        (
            String::from_utf8(reply[..end].to_vec()).unwrap(),
            reply[end + 4..].to_vec(),
        )
    }

    #[test]
    fn plays_any_part_of_a_file_over_2_gb() {
        let (_shelf, port) = serving();
        let path = format!("/media/{}", token('a'));
        for start in [0, 700_000, (2 << 30) + 5, LONG - 1000] {
            let last = (start + 599_999).min(LONG - 1);
            let (head, body) = get(port, &path, &format!("Range: bytes={start}-{last}\r\n"));
            assert!(head.starts_with("HTTP/1.1 206 "), "{head}");
            assert!(head.contains(&format!("Content-Range: bytes {start}-{last}/{LONG}")));
            assert_eq!(body.len() as u64, last - start + 1);
            assert!(body.iter().zip(start..).all(|(got, at)| *got == byte(at)));
        }
        let (head, body) = get(port, &path, &format!("Range: bytes={LONG}-\r\n"));
        assert!(head.starts_with("HTTP/1.1 416 ") && body.is_empty());
    }

    #[test]
    fn an_answer_is_as_long_as_was_asked_and_waits_for_its_reader() {
        let (_shelf, port) = serving();
        let request = format!(
            "GET /media/{} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nRange: bytes=0-\r\n\r\n",
            token('a')
        );
        let mut slow = send_raw(port, &request);
        let mut head = [0; 512];
        let read = slow.read(&mut head).unwrap();
        assert!(
            String::from_utf8_lossy(&head[..read]).contains(&format!("Content-Length: {LONG}"))
        );
        // Longer than the server waits for one write: a paused video goes on.
        std::thread::sleep(LOOK * 3);
        let mut more = vec![0; 8 * 1024 * 1024];
        slow.read_exact(&mut more).unwrap();
    }

    #[test]
    fn closing_the_file_ends_its_address_and_what_is_being_sent() {
        let (shelf, port) = serving();
        let path = format!("/media/{}", token('a'));
        let mut playing = send_raw(
            port,
            &format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
        );
        playing.read_exact(&mut [0; 4096]).unwrap();
        shelf.0.lock().unwrap().clear();
        let since = Instant::now();
        let rest = std::io::copy(&mut playing, &mut std::io::sink()).unwrap_or(0);
        assert!(rest < 64 * 1024 * 1024 && since.elapsed() < Duration::from_secs(5));
        assert!(get(port, &path, "").0.starts_with("HTTP/1.1 404 "));
    }

    #[test]
    fn answers_nobody_but_the_apps_own_player() {
        let (_shelf, port) = serving();
        let good = format!("/media/{}", token('a'));
        let app = "Origin: tauri://localhost\r\nReferer: tauri://localhost/\r\nSec-Fetch-Dest: video\r\nRange: bytes=0-1\r\n";
        assert!(get(port, &good, app).0.starts_with("HTTP/1.1 206 "));
        let refused = |path: &str, more: &str| {
            let (head, body) = get(port, path, more);
            assert!(head.starts_with("HTTP/1.1 404 "), "{path} {more}: {head}");
            assert!(body.is_empty() && !head.contains("Access-Control"));
        };
        for path in [
            "/".to_owned(),
            "/media/".to_owned(),
            format!("/media/{}", token('b')),
            "/media/../../etc/passwd".to_owned(),
            "/media/%2e%2e%2fetc%2fpasswd".to_owned(),
            format!("{good}/../Film.mp4"),
            format!("{good}?path=Film.mp4"),
            "/etc/passwd".to_owned(),
        ] {
            refused(&path, "");
        }
        for more in [
            "Origin: https://example.com\r\n",
            "Origin: null\r\n",
            "Referer: https://example.com/tauri://localhost/\r\n",
            "Referer: tauri://localhost.example.com/\r\n",
            "Sec-Fetch-Dest: iframe\r\n",
            "Sec-Fetch-Dest: document\r\n",
            "Sec-Fetch-Dest: empty\r\n",
            "Host: example.com\r\n",
        ] {
            refused(&good, more);
        }
        // A name that leads to this device, and a request without a host.
        for text in [
            format!("GET {good} HTTP/1.1\r\nHost: example.com:{port}\r\n\r\n"),
            format!("GET {good} HTTP/1.1\r\n\r\n"),
            format!("POST {good} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
        ] {
            let mut reply = String::new();
            send_raw(port, &text).read_to_string(&mut reply).unwrap();
            assert!(reply.starts_with("HTTP/1.1 404 "), "{text}: {reply}");
        }
    }

    #[test]
    fn listens_on_this_device_only() {
        let (_shelf, port) = serving();
        // Another address of the same device is not served, so the network is not.
        assert!(TcpStream::connect((Ipv4Addr::new(127, 0, 0, 2), port)).is_err());
    }
}
