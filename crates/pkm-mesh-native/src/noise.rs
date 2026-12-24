//! The LAN transport (Iris's advice, December 6): one TCP connection,
//! encrypted with Noise, carrying the session's messages in order. Noise
//! uses fresh keys on both sides (pattern NN); the session then proves
//! each device key by signing the Noise handshake hash, so a relay that
//! terminates two handshakes and forwards between them is refused. The
//! internet path moves the same messages onto one iroh stream later.
//!
//! Framing: a session message is a u64 length and its bytes, split into
//! Noise transport messages of at most 65,535 bytes, each sent with a u16
//! length.

use std::{
    io::{self, Read, Write},
    net::TcpStream,
    time::Duration,
};

use pkm_mesh::session::{AUTH_CAP, Conn, PRE_AUTH_CAP, ROSTER_CAP};

const PATTERN: &str = "Noise_NN_25519_ChaChaPoly_BLAKE2s";
const MAX_NOISE: usize = 65_535;
const TAG: usize = 16;

pub struct NoiseConn {
    stream: TcpStream,
    transport: snow::TransportState,
    binding: [u8; 32],
    /// The largest message this end will buffer, before the header is
    /// trusted. Starts at [`PRE_AUTH_CAP`]; the session raises it to
    /// [`ROSTER_CAP`] once the peer's proof verifies and to [`AUTH_CAP`]
    /// once it is known to be a member.
    cap: u64,
}

fn other(error: snow::Error) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, error.to_string())
}

/// How long a peer may stay silent in a session.
#[cfg(not(test))]
pub(crate) const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
#[cfg(test)]
pub(crate) const IDLE_TIMEOUT: Duration = Duration::from_secs(3);

fn send_frame(stream: &mut TcpStream, bytes: &[u8]) -> io::Result<()> {
    let length = u16::try_from(bytes.len()).map_err(|_| io::ErrorKind::InvalidInput)?;
    let mut frame = length.to_be_bytes().to_vec();
    frame.extend(bytes);
    stream.write_all(&frame)
}

fn recv_frame(stream: &mut TcpStream) -> io::Result<Vec<u8>> {
    let mut length = [0u8; 2];
    stream.read_exact(&mut length)?;
    let mut frame = vec![0u8; u16::from_be_bytes(length) as usize];
    stream.read_exact(&mut frame)?;
    Ok(frame)
}

impl NoiseConn {
    /// Runs the Noise handshake on a connected stream. `initiator` is the
    /// side that opened the connection.
    pub fn handshake(stream: TcpStream, initiator: bool) -> io::Result<Self> {
        Self::handshake_within(stream, initiator, IDLE_TIMEOUT)
    }

    /// [`NoiseConn::handshake`] with a peer that may stay silent for `limit`
    /// at most, then and later; see [`Conn::patience`].
    pub fn handshake_within(
        mut stream: TcpStream,
        initiator: bool,
        limit: Duration,
    ) -> io::Result<Self> {
        // A listener's non-blocking flag can be inherited by an accepted
        // socket. The session protocol is blocking, so clear it explicitly
        // instead of turning EAGAIN into a failed session.
        stream.set_nonblocking(false)?;
        stream.set_nodelay(true)?;
        // A peer that stops answering, or stops reading, does not hold the
        // device forever.
        stream.set_read_timeout(Some(limit))?;
        stream.set_write_timeout(Some(limit))?;
        let builder = snow::Builder::new(PATTERN.parse().map_err(other)?);
        let mut state = if initiator {
            builder.build_initiator()
        } else {
            builder.build_responder()
        }
        .map_err(other)?;
        let mut buffer = vec![0u8; MAX_NOISE];
        // NN: initiator -> e, responder -> e, ee.
        if initiator {
            let length = state.write_message(&[], &mut buffer).map_err(other)?;
            send_frame(&mut stream, &buffer[..length])?;
            let frame = recv_frame(&mut stream)?;
            state.read_message(&frame, &mut buffer).map_err(other)?;
        } else {
            let frame = recv_frame(&mut stream)?;
            state.read_message(&frame, &mut buffer).map_err(other)?;
            let length = state.write_message(&[], &mut buffer).map_err(other)?;
            send_frame(&mut stream, &buffer[..length])?;
        }
        let binding: [u8; 32] = state
            .get_handshake_hash()
            .try_into()
            .map_err(|_| io::Error::other("unexpected handshake hash length"))?;
        let transport = state.into_transport_mode().map_err(other)?;
        Ok(Self {
            stream,
            transport,
            binding,
            cap: PRE_AUTH_CAP,
        })
    }

    fn send_chunk(&mut self, plain: &[u8]) -> io::Result<()> {
        let mut sealed = vec![0u8; plain.len() + TAG];
        let length = self
            .transport
            .write_message(plain, &mut sealed)
            .map_err(other)?;
        send_frame(&mut self.stream, &sealed[..length])
    }

    fn recv_chunk(&mut self) -> io::Result<Vec<u8>> {
        let sealed = recv_frame(&mut self.stream)?;
        let mut plain = vec![0u8; sealed.len()];
        let length = self
            .transport
            .read_message(&sealed, &mut plain)
            .map_err(other)?;
        plain.truncate(length);
        Ok(plain)
    }
}

impl Conn for NoiseConn {
    fn send(&mut self, message: &[u8]) -> io::Result<()> {
        let mut framed = (message.len() as u64).to_be_bytes().to_vec();
        framed.extend(message);
        for chunk in framed.chunks(MAX_NOISE - TAG) {
            self.send_chunk(chunk)?;
        }
        Ok(())
    }

    fn recv(&mut self) -> io::Result<Vec<u8>> {
        let mut data = self.recv_chunk()?;
        let header: [u8; 8] = data
            .get(..8)
            .and_then(|bytes| bytes.try_into().ok())
            .ok_or(io::ErrorKind::InvalidData)?;
        let length = u64::from_be_bytes(header);
        if length > self.cap {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let total = 8 + length as usize;
        while data.len() < total {
            data.extend(self.recv_chunk()?);
        }
        if data.len() != total {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(data.split_off(8))
    }

    fn patience(&mut self, limit: Duration) {
        // An unusable limit keeps the one from the handshake.
        let _ = self.stream.set_read_timeout(Some(limit));
        let _ = self.stream.set_write_timeout(Some(limit));
    }

    fn proved(&mut self) {
        self.cap = ROSTER_CAP;
    }

    fn authenticate(&mut self) {
        self.cap = AUTH_CAP;
    }

    fn binding(&self) -> [u8; 32] {
        self.binding
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{TcpListener, TcpStream};
    use std::sync::mpsc;
    use std::thread;
    use std::time::Duration;

    /// Regression (crypto review 2026-12-11, checklist 10): a peer that
    /// has completed only the unauthenticated Noise handshake must not be
    /// able to make the device buffer an unbounded message. The length
    /// header is checked, and the grow loop stops at the cap instead of
    /// accumulating chunks until `total`.
    #[test]
    fn an_oversized_announcement_is_refused_before_buffering() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server_thread = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            NoiseConn::handshake(stream, false)
        });
        let mut client = NoiseConn::handshake(TcpStream::connect(address).unwrap(), true).unwrap();
        let mut server = server_thread.join().unwrap().unwrap();
        // Announce more than any cap allows, with no body: recv must
        // refuse at the header instead of looping for chunks that
        // never arrive validly.
        let header = (AUTH_CAP + 1).to_be_bytes();
        let mut framed = header.to_vec();
        framed.extend_from_slice(b"payload");
        for chunk in framed.chunks(MAX_NOISE - TAG) {
            client.send_chunk(chunk).unwrap();
        }
        let started = std::time::Instant::now();
        let error = server.recv().unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData, "{error}");
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "recv must refuse promptly, took {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn handshake_and_session_work_when_an_accepted_stream_is_nonblocking() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let address = listener.local_addr().unwrap();
        let (client_done, wait) = mpsc::channel();
        let client = thread::spawn(move || {
            let stream = TcpStream::connect(address).unwrap();
            stream.set_nonblocking(true).unwrap();
            let result = NoiseConn::handshake(stream, true);
            let _ = client_done.send(());
            result
        });
        let (stream, _) = loop {
            match listener.accept() {
                Ok(accepted) => break accepted,
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(1));
                }
                Err(error) => panic!("accept: {error}"),
            }
        };
        stream.set_nonblocking(true).unwrap();
        let server = NoiseConn::handshake(stream, false);
        let _ = wait.recv_timeout(Duration::from_secs(5));
        let client = client.join().unwrap();
        let mut server = server.expect("server handshake must clear O_NONBLOCK");
        let mut client = client.expect("client handshake must clear O_NONBLOCK");
        server.send(b"one").unwrap();
        assert_eq!(client.recv().unwrap(), b"one");
    }

    /// Crypto issue 4 (pre-auth announcement): the peer has completed only
    /// the unauthenticated Noise handshake — no device proof yet. A
    /// message announcing more than the small pre-auth cap must be refused
    /// at the header, before the body is buffered, instead of waiting for
    /// chunks up to the old 4 GiB bound. The announcement here (2 MiB) is
    /// above the pre-auth cap but far below the old bound, and only the
    /// header is sent: with the old bound `recv` waits for the body (the
    /// short read timeout turns that wait into a fast failure).
    #[test]
    fn a_message_above_the_preauth_cap_is_refused_before_buffering() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server_thread = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut server = NoiseConn::handshake(stream, false).unwrap();
            server
                .stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            server.recv()
        });
        let mut client = NoiseConn::handshake(TcpStream::connect(address).unwrap(), true).unwrap();
        let header = (2u64 * 1024 * 1024).to_be_bytes();
        client.send_chunk(&header).unwrap();
        let started = std::time::Instant::now();
        let error = server_thread.join().unwrap().unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData, "{error}");
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "recv must refuse promptly, took {:?}",
            started.elapsed()
        );
    }

    /// Crypto issue 4, post-auth half (Noise): the same 2 MiB message
    /// that the pre-auth cap refuses is accepted once the session has
    /// raised the cap after the proof (`authenticate`). This is the
    /// size a history round carrying a single large attachment can
    /// reach; it must still arrive whole.
    #[test]
    fn a_message_above_the_preauth_cap_is_accepted_after_authentication() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server_thread = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut server = NoiseConn::handshake(stream, false).unwrap();
            server.authenticate();
            server.recv()
        });
        let mut client = NoiseConn::handshake(TcpStream::connect(address).unwrap(), true).unwrap();
        let message = vec![0x5au8; 2 * 1024 * 1024];
        client.send(&message).unwrap();
        let received = server_thread.join().unwrap().unwrap();
        assert_eq!(received, message);
    }

    /// A peer that keeps the connection open but reads nothing: sending
    /// gives up instead of holding the device.
    #[test]
    fn sending_to_a_peer_that_reads_nothing_gives_up() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            NoiseConn::handshake(stream, false).unwrap()
        });
        let mut client = NoiseConn::handshake(TcpStream::connect(address).unwrap(), true).unwrap();
        let held = server.join().unwrap();
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let _ = tx.send(client.send(&vec![1u8; 64 * 1024 * 1024]));
        });
        let sent = rx
            .recv_timeout(IDLE_TIMEOUT * 5)
            .expect("send must not wait for ever");
        assert!(sent.is_err());
        drop(held);
    }

    /// A stranger can prove a key of its own; that alone does not let it
    /// announce a history round.
    #[test]
    fn a_proof_alone_leaves_room_for_the_roster_only() {
        for (announced, accepted) in [(ROSTER_CAP, true), (ROSTER_CAP + 1, false)] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let server = thread::spawn(move || {
                let (stream, _) = listener.accept().unwrap();
                let mut server = NoiseConn::handshake(stream, false).unwrap();
                server.proved();
                server.recv().map(|message| message.len() as u64)
            });
            let mut client =
                NoiseConn::handshake(TcpStream::connect(address).unwrap(), true).unwrap();
            // Refused at the header, so the rest may not get through.
            let _ = client.send(&vec![0u8; announced as usize]);
            let received = server.join().unwrap();
            assert_eq!(received.is_ok(), accepted, "{announced}: {received:?}");
        }
    }
}
