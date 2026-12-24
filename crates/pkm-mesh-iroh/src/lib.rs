//! The mesh across the internet over [iroh](https://www.iroh.computer/):
//! QUIC with hole punching, dialed by public key.
//!
//! A device's iroh key is its device key, so the membership list is also
//! the address book: any member is dialed by its key. Sharing the key is
//! safe because every signature made with it is domain-separated: TLS 1.3
//! signs its fixed CertificateVerify prefix, the iroh relay handshake signs
//! 32-byte BLAKE3 keys derived under its own context, and session proofs
//! sign `pkm-mesh session 1\0` followed by more than 32 bytes. Address
//! lookup through n0's DNS servers is never enabled (it would publish
//! signed records under the key).
//!
//! No third-party server is used: relays are off unless the user gives one
//! (their own `iroh-relay`), and without one devices connect directly (the
//! same network, IPv6, or an address that is reachable). A session runs on
//! one bidirectional stream; messages are framed with a length, as with
//! Noise. The channel binding is TLS keying material exported from the
//! QUIC connection, so a relay or a man in the middle cannot pass a device
//! proof from one connection to another.

mod dns;

use std::{net::SocketAddr, sync::Arc, time::Duration};

use dns::SystemDns;
use iroh::{
    Endpoint, EndpointAddr, PublicKey, RelayConfig, RelayMap, RelayMode, RelayUrl, SecretKey,
    TransportAddr, Watcher,
    dns::DnsResolver,
    endpoint::{Connection, Incoming, RecvStream, SendStream, presets},
    tls::CaTlsConfig,
};
use pkm_mesh::{
    MemberKey,
    session::{AUTH_CAP, Conn, PRE_AUTH_CAP, ROSTER_CAP},
};
use pkm_mesh_native::{
    internet::{Internet, InternetConn, OpenMeeting, RelayState},
    relay::RelayLink,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    runtime::Runtime,
    sync::{Mutex, OwnedSemaphorePermit, Semaphore, mpsc},
    time::timeout,
};

/// The application protocol, so an endpoint never mistakes another
/// iroh application for a device.
pub const ALPN: &[u8] = b"pkm-mesh/1";
const BINDING_LABEL: &[u8] = b"pkm-mesh session binding";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a device that connected may take to open its stream.
const STREAM_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a session waits for the other side's next bytes, as on the
/// local network.
#[cfg(not(test))]
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
#[cfg(test)]
const IDLE_TIMEOUT: Duration = Duration::from_secs(3);
const FINISH_TIMEOUT: Duration = Duration::from_secs(10);
/// Connections from other devices at the same time, counted from the first
/// packet to the end of the session; more are turned away. A key that is
/// not a member cannot be turned away here: it may be one another device
/// has just added.
const MAX_INCOMING: usize = 32;
const CHECK_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug)]
pub enum IrohError {
    Bind(String),
    Connect(String),
    Accept(String),
    /// The endpoint was closed.
    Closed,
}

/// The user's own relay: its URL and, for a private CA (for example
/// Caddy's internal one), the certificates to trust instead of the public
/// roots. The relay's certificate only protects connection metadata: the
/// devices' traffic through it is end-to-end encrypted to their keys.
#[derive(Clone)]
pub struct Relay {
    pub url: RelayUrl,
    /// What the relay asks of its users (`pkm-relay`), if anything.
    pub token: Option<String>,
    /// DER certificates; empty means the public web roots.
    pub ca: Vec<Vec<u8>>,
}

impl Relay {
    /// The relay a link names, trusting `ca` (DER) or the public roots.
    pub fn from_link(link: &RelayLink, ca: Vec<Vec<u8>>) -> Result<Self, IrohError> {
        Ok(Self {
            url: link
                .url()
                .parse()
                .map_err(|_| IrohError::Bind("the relay's address is not a URL".into()))?,
            token: Some(link.token().to_owned()),
            ca,
        })
    }

    fn map(&self) -> RelayMap {
        match &self.token {
            // Our own relay (`pkm-relay`) sits behind an HTTPS proxy and
            // opens no UDP port for address discovery.
            Some(token) => RelayConfig::new(self.url.clone(), None)
                .with_auth_token(token)
                .into(),
            None => RelayMap::from(self.url.clone()),
        }
    }
}

/// Without the token.
impl std::fmt::Debug for Relay {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Relay")
            .field("url", &self.url)
            .finish_non_exhaustive()
    }
}

/// A connection whose peer has opened its stream.
struct Ready {
    connection: Connection,
    send: SendStream,
    recv: RecvStream,
    place: OwnedSemaphorePermit,
}

/// A device's endpoint: a runtime of its own, so callers stay blocking.
pub struct Node {
    runtime: Arc<Runtime>,
    endpoint: Endpoint,
    ready: Mutex<mpsc::UnboundedReceiver<Ready>>,
    relay: Option<RelayUrl>,
}

/// Where to reach a device: its key, the relay it uses, and addresses.
#[derive(Clone, Debug)]
pub struct Address {
    pub key: [u8; 32],
    pub relay: Option<RelayUrl>,
    pub direct: Vec<SocketAddr>,
}

impl Node {
    /// Binds an endpoint with the device's secret key on `bind` (port 0
    /// picks one), using `relay` (the user's own) or none.
    pub fn bind(
        secret: [u8; 32],
        bind: SocketAddr,
        relay: Option<Relay>,
    ) -> Result<Self, IrohError> {
        Self::bind_with(secret, bind, relay, false)
    }

    /// Like [`Node::bind`]; `relay_only` keeps every connection on the
    /// relay (no direct paths), as a browser must, having no UDP.
    pub fn bind_with(
        secret: [u8; 32],
        bind: SocketAddr,
        relay: Option<Relay>,
        relay_only: bool,
    ) -> Result<Self, IrohError> {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .map_err(|error| IrohError::Bind(error.to_string()))?;
        let relay_mode = match &relay {
            Some(relay) => RelayMode::Custom(relay.map()),
            None => RelayMode::Disabled,
        };
        let ca = match &relay {
            Some(relay) if !relay.ca.is_empty() => CaTlsConfig::custom_roots(
                relay
                    .ca
                    .iter()
                    .map(|der| rustls_pki_types::CertificateDer::from(der.clone())),
            ),
            _ => CaTlsConfig::embedded(),
        };
        let endpoint = runtime.block_on(async {
            let builder = Endpoint::builder(presets::Minimal)
                .secret_key(SecretKey::from_bytes(&secret))
                .alpns(vec![ALPN.to_vec()])
                .relay_mode(relay_mode)
                .ca_tls_config(ca)
                .dns_resolver(DnsResolver::custom(SystemDns::default()))
                .clear_address_lookup();
            let builder = if relay_only {
                builder.clear_ip_transports()
            } else {
                builder
                    .bind_addr(bind)
                    .map_err(|error| IrohError::Bind(error.to_string()))?
            };
            builder
                .bind()
                .await
                .map_err(|error| IrohError::Bind(error.to_string()))
        })?;
        let (sender, ready) = mpsc::unbounded_channel();
        runtime.spawn(take_connections(endpoint.clone(), sender));
        Ok(Self {
            runtime: Arc::new(runtime),
            endpoint,
            ready: Mutex::new(ready),
            relay: relay.map(|relay| relay.url),
        })
    }

    /// This device's address as others should dial it.
    pub fn address(&self) -> Address {
        let addr = self.endpoint.addr();
        Address {
            key: *addr.id.as_bytes(),
            relay: self.relay.clone(),
            direct: addr.ip_addrs().copied().collect(),
        }
    }

    /// Dials a device and opens the session's stream; the caller then runs
    /// the session as the initiator.
    pub fn connect(&self, to: &Address) -> Result<IrohConn, IrohError> {
        let key = PublicKey::from_bytes(&to.key).map_err(|e| IrohError::Connect(e.to_string()))?;
        let mut addrs: Vec<TransportAddr> =
            to.direct.iter().copied().map(TransportAddr::Ip).collect();
        if let Some(relay) = &to.relay {
            addrs.push(TransportAddr::Relay(relay.clone()));
        }
        let addr = EndpointAddr::from_parts(key, addrs);
        self.runtime.block_on(async {
            // A member that is offline, or that lets no stream open, must
            // not hold up the others.
            let opened = async {
                let connection = self
                    .endpoint
                    .connect(addr, ALPN)
                    .await
                    .map_err(|error| IrohError::Connect(error.to_string()))?;
                let (send, recv) = connection
                    .open_bi()
                    .await
                    .map_err(|error| IrohError::Connect(error.to_string()))?;
                Ok((connection, send, recv))
            };
            let (connection, send, recv) = timeout(CONNECT_TIMEOUT, opened)
                .await
                .map_err(|_| IrohError::Connect("timed out".into()))??;
            IrohConn::new(&self.runtime, connection, send, recv, None)
                .map_err(|error| IrohError::Connect(error.to_string()))
        })
    }

    /// Waits for a device to connect and open its stream; the caller then
    /// runs the session as the responder. Returns the peer's key too.
    pub fn accept(&self) -> Result<(IrohConn, [u8; 32]), IrohError> {
        let ready = self
            .runtime
            .block_on(async { self.ready.lock().await.recv().await })
            .ok_or(IrohError::Closed)?;
        let peer = *ready.connection.remote_id().as_bytes();
        let conn = IrohConn::new(
            &self.runtime,
            ready.connection,
            ready.send,
            ready.recv,
            Some(ready.place),
        )
        .map_err(IrohError::Accept)?;
        Ok((conn, peer))
    }

    /// Ends every connection; a waiting [`Node::accept`] returns.
    pub fn close(&self) {
        self.runtime.block_on(self.endpoint.close());
    }

    /// How the relay last answered. [`RelayState::Connecting`] without one.
    pub fn relay_state(&self) -> RelayState {
        let relays = self.endpoint.home_relay_status().get();
        if relays.iter().any(|relay| relay.is_connected()) {
            RelayState::Connected
        } else if relays.iter().any(|r| r.auth_denied_reason().is_some()) {
            RelayState::Refused
        } else if relays.iter().any(|relay| relay.last_error().is_some()) {
            RelayState::Unreachable
        } else {
            RelayState::Connecting
        }
    }
}

/// Takes connections in, each on a task of its own: one that never
/// finishes its handshake or never opens a stream keeps nobody else
/// waiting, and is dropped after [`STREAM_TIMEOUT`].
async fn take_connections(endpoint: Endpoint, ready: mpsc::UnboundedSender<Ready>) {
    let places = Arc::new(Semaphore::new(MAX_INCOMING));
    while let Some(incoming) = endpoint.accept().await {
        let Ok(place) = Arc::clone(&places).try_acquire_owned() else {
            incoming.refuse();
            continue;
        };
        let ready = ready.clone();
        tokio::spawn(async move {
            if let Ok(Some((connection, send, recv))) =
                timeout(STREAM_TIMEOUT, open_stream(incoming)).await
            {
                let _ = ready.send(Ready {
                    connection,
                    send,
                    recv,
                    place,
                });
            }
        });
    }
}

async fn open_stream(incoming: Incoming) -> Option<(Connection, SendStream, RecvStream)> {
    let connection = incoming.await.ok()?;
    let (send, recv) = connection.accept_bi().await.ok()?;
    Some((connection, send, recv))
}

impl Internet for Node {
    fn accept(&self) -> Option<Box<dyn InternetConn>> {
        loop {
            match Node::accept(self) {
                Ok((conn, _)) => return Some(Box::new(conn)),
                Err(IrohError::Closed) => return None,
                Err(_) => {}
            }
        }
    }

    fn connect(&self, device: MemberKey) -> Result<Box<dyn InternetConn>, String> {
        let to = Address {
            key: device.0,
            relay: self.relay.clone(),
            direct: Vec::new(),
        };
        match Node::connect(self, &to) {
            Ok(conn) => Ok(Box::new(conn)),
            Err(IrohError::Connect(error)) => Err(error),
            Err(error) => Err(format!("{error:?}")),
        }
    }

    fn relay(&self) -> RelayState {
        self.relay_state()
    }

    fn close(&self) {
        Node::close(self);
    }
}

/// The certificates in a PEM file, for [`Relay::ca`].
pub fn certificates(file: &std::path::Path) -> Result<Vec<Vec<u8>>, String> {
    use rustls_pki_types::pem::PemObject;
    rustls_pki_types::CertificateDer::pem_file_iter(file)
        .and_then(|certs| certs.map(|cert| cert.map(|cert| cert.to_vec())).collect())
        .map_err(|error| error.to_string())
}

/// How two devices that are not in one group yet meet on a relay. They stay
/// on it: a stranger who guesses where they meet learns no address of
/// theirs. `ca` as in [`Relay::from_link`].
pub fn open_meeting(ca: Vec<Vec<u8>>) -> OpenMeeting {
    Arc::new(move |link: &RelayLink, secret| {
        let relay = Relay::from_link(link, ca.clone()).map_err(|error| format!("{error:?}"))?;
        let any = SocketAddr::from(([0, 0, 0, 0], 0));
        let node = Node::bind_with(secret, any, Some(relay), true)
            .map_err(|error| format!("{error:?}"))?;
        Ok(Arc::new(node) as Arc<dyn Internet>)
    })
}

/// Whether a relay answers and accepts the link's token, before the link
/// is saved: [`RelayState::Connected`], `Refused` or `Unreachable`. It
/// connects under a key made for this check, so the relay sees no device
/// and a connection already in use is left alone.
pub fn check_relay(relay: Relay) -> Result<RelayState, IrohError> {
    let key = pkm_mesh::DeviceKey::generate().secret();
    let any = SocketAddr::from(([0, 0, 0, 0], 0));
    let node = Node::bind_with(key, any, Some(relay), true)?;
    let started = std::time::Instant::now();
    let state = loop {
        match node.relay_state() {
            state @ (RelayState::Connected | RelayState::Refused) => break state,
            // One failed attempt may be a passing one; iroh tries again.
            _ if started.elapsed() > CHECK_TIMEOUT => break RelayState::Unreachable,
            _ => std::thread::sleep(Duration::from_millis(50)),
        }
    };
    node.close();
    Ok(state)
}

/// One session's stream.
pub struct IrohConn {
    runtime: Arc<Runtime>,
    // Kept open while the stream is used, and asked for its path.
    connection: Connection,
    send: SendStream,
    recv: RecvStream,
    binding: [u8; 32],
    /// The largest message this end will buffer, before the header is
    /// trusted. Starts at [`PRE_AUTH_CAP`]; the session raises it to
    /// [`ROSTER_CAP`] once the peer's proof verifies and to [`AUTH_CAP`]
    /// once it is known to be a member. The buffer
    /// itself grows only as bytes arrive (see `recv`), never in
    /// proportion to the announced length.
    cap: u64,
    /// How long the peer may stay silent; see [`Conn::patience`].
    patience: Duration,
    /// Its place among [`MAX_INCOMING`], for a connection from outside.
    _place: Option<OwnedSemaphorePermit>,
}

impl IrohConn {
    fn new(
        runtime: &Arc<Runtime>,
        connection: Connection,
        send: SendStream,
        recv: RecvStream,
        place: Option<OwnedSemaphorePermit>,
    ) -> Result<Self, String> {
        let mut binding = [0u8; 32];
        connection
            .export_keying_material(&mut binding, BINDING_LABEL, b"")
            .map_err(|error| format!("{error:?}"))?;
        Ok(Self {
            runtime: Arc::clone(runtime),
            connection,
            send,
            recv,
            binding,
            cap: PRE_AUTH_CAP,
            patience: IDLE_TIMEOUT,
            _place: place,
        })
    }

    /// Finishes the stream and waits until the peer has read everything.
    pub fn finish(mut self) {
        let _ = self.send.finish();
        self.runtime.block_on(async {
            let _ = timeout(FINISH_TIMEOUT, self.send.stopped()).await;
        });
    }
}

fn io(error: impl std::fmt::Display) -> std::io::Error {
    std::io::Error::other(error.to_string())
}

/// Fails a step the other side does not get on with.
async fn within<T>(
    limit: Duration,
    step: impl Future<Output = std::io::Result<T>>,
) -> std::io::Result<T> {
    timeout(limit, step)
        .await
        .unwrap_or_else(|_| Err(std::io::ErrorKind::TimedOut.into()))
}

impl InternetConn for IrohConn {
    fn finish(self: Box<Self>) {
        IrohConn::finish(*self);
    }
}

impl Conn for IrohConn {
    fn send(&mut self, message: &[u8]) -> std::io::Result<()> {
        let Self {
            runtime,
            send,
            patience,
            ..
        } = self;
        let patience = *patience;
        runtime.block_on(async {
            let header = (message.len() as u64).to_be_bytes();
            within(patience, async {
                send.write_all(&header).await.map_err(io)
            })
            .await?;
            for part in message.chunks(64 * 1024) {
                within(patience, async { send.write_all(part).await.map_err(io) }).await?;
            }
            within(patience, async { send.flush().await.map_err(io) }).await
        })
    }

    fn recv(&mut self) -> std::io::Result<Vec<u8>> {
        let Self {
            runtime,
            recv,
            cap,
            patience,
            ..
        } = self;
        let (cap, patience) = (*cap, *patience);
        runtime.block_on(async {
            let length = within(patience, recv.read_u64()).await?;
            if length > cap {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "message too long",
                ));
            }
            // Grow only as bytes arrive: never allocate in proportion
            // to the announced length, so a bare header costs nothing
            // beyond the (already capped) promise itself.
            let mut message = Vec::new();
            let mut chunk = [0u8; 8 * 1024];
            let mut remaining = length;
            while remaining > 0 {
                let want = usize::try_from(remaining.min(chunk.len() as u64))
                    .map_err(|_| std::io::ErrorKind::InvalidData)?;
                let read = within(patience, AsyncReadExt::read(recv, &mut chunk[..want])).await?;
                if read == 0 {
                    return Err(std::io::ErrorKind::UnexpectedEof.into());
                }
                message.extend_from_slice(&chunk[..read]);
                remaining -= read as u64;
            }
            Ok(message)
        })
    }

    fn patience(&mut self, limit: Duration) {
        self.patience = limit;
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

    fn through_relay(&self) -> bool {
        self.connection
            .paths()
            .iter()
            .any(|path| path.is_selected() && path.is_relay())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pkm_mesh::membership::DeviceKey;
    use std::sync::mpsc;

    fn test_node() -> Node {
        Node::bind(
            DeviceKey::generate().secret(),
            "127.0.0.1:0".parse().unwrap(),
            None,
        )
        .unwrap()
    }

    /// Crypto issue 4 (pre-auth announcement), iroh side: a peer that has
    /// connected but not yet proved its device key announces a 2 MiB
    /// message (above the pre-auth cap, far below the old 4 GiB bound)
    /// and sends no body. `recv` must refuse at the header promptly —
    /// neither waiting for the body nor allocating in proportion to the
    /// announced length. With the old bound this waits for the body and
    /// the receive timeout below fires instead.
    #[test]
    fn a_preauth_announcement_above_the_cap_is_refused_without_waiting_for_the_body() {
        let server_node = test_node();
        let address = server_node.address();
        let (tx, rx) = mpsc::channel();
        let server = std::thread::spawn(move || {
            let (mut conn, _) = server_node.accept().unwrap();
            let result = conn.recv().map_err(|error| error.kind());
            let _ = tx.send(result);
            conn.finish();
        });
        let client_node = test_node();
        let mut client = client_node.connect(&address).unwrap();
        let header = (2u64 * 1024 * 1024).to_be_bytes();
        let IrohConn { runtime, send, .. } = &mut client;
        runtime.block_on(async move {
            send.write_all(&header)
                .await
                .expect("write the bare announcement header");
        });
        let started = std::time::Instant::now();
        let result = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("recv must refuse the announcement promptly, not wait for its body");
        assert_eq!(
            result.unwrap_err(),
            std::io::ErrorKind::InvalidData,
            "recv must refuse above the pre-auth cap"
        );
        assert!(
            started.elapsed() < std::time::Duration::from_secs(5),
            "refusal must be prompt, took {:?}",
            started.elapsed()
        );
        let _ = server.join();
        client_node.close();
    }

    /// Crypto issue 4, post-auth half (iroh): the same 2 MiB announcement
    /// refused before the proof is accepted (and reassembled by the
    /// grow-as-you-read loop) once `authenticate` raises the cap — the
    /// single-large-attachment history round still arrives whole.
    #[test]
    fn a_message_above_the_preauth_cap_is_accepted_after_authentication() {
        let server_node = test_node();
        let address = server_node.address();
        let message = vec![0xa5u8; 2 * 1024 * 1024];
        let expected = message.clone();
        let server = std::thread::spawn(move || {
            let (mut conn, _) = server_node.accept().unwrap();
            conn.authenticate();
            let received = conn.recv();
            conn.finish();
            received
        });
        let client_node = test_node();
        let mut client = client_node.connect(&address).unwrap();
        client.send(&message).unwrap();
        client.finish();
        let received = server.join().unwrap().unwrap();
        assert_eq!(received, expected);
        client_node.close();
    }

    /// A device that connects but lets no stream open is given up on.
    #[test]
    fn a_peer_that_lets_no_stream_open_is_given_up_on() {
        let node = test_node();
        let peer = node.runtime.block_on(async {
            let none = iroh::endpoint::QuicTransportConfig::builder()
                .max_concurrent_bidi_streams(0u32.into())
                .build();
            Endpoint::builder(presets::Minimal)
                .alpns(vec![ALPN.to_vec()])
                .relay_mode(RelayMode::Disabled)
                .transport_config(none)
                .bind_addr("127.0.0.1:0".parse::<SocketAddr>().unwrap())
                .unwrap()
                .bind()
                .await
                .unwrap()
        });
        let address = Address {
            key: *peer.addr().id.as_bytes(),
            relay: None,
            direct: peer.addr().ip_addrs().copied().collect(),
        };
        let accepting = peer.clone();
        node.runtime.spawn(async move {
            let held = accepting.accept().await.unwrap().await;
            tokio::time::sleep(Duration::from_secs(60)).await;
            drop(held);
        });
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(node.connect(&address).map(|_| ()));
        });
        let result = rx
            .recv_timeout(CONNECT_TIMEOUT * 2)
            .expect("connect must not wait for ever");
        assert!(matches!(result, Err(IrohError::Connect(error)) if error == "timed out"));
    }

    /// The peer reads nothing and its window is full: even the header of
    /// the next message gives up in time.
    #[test]
    fn a_header_to_a_peer_that_reads_nothing_gives_up() {
        let server = test_node();
        let address = server.address();
        let client = test_node();
        let mut conn = client.connect(&address).unwrap();
        conn.send(b"first").unwrap();
        let (held, _) = server.accept().unwrap();
        let IrohConn { runtime, send, .. } = &mut conn;
        runtime.block_on(async {
            let block = [0u8; 1024];
            while timeout(Duration::from_millis(500), send.write(&block))
                .await
                .is_ok()
            {}
        });
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(conn.send(b"").map_err(|error| error.kind()));
        });
        let sent = rx
            .recv_timeout(IDLE_TIMEOUT * 4)
            .expect("the header must not wait for ever");
        assert_eq!(sent, Err(std::io::ErrorKind::TimedOut));
        drop(held);
        client.close();
    }

    /// One client that connects and then says nothing must not keep the
    /// others from being accepted (before, `accept` waited for its stream).
    #[test]
    fn a_silent_client_does_not_keep_others_waiting() {
        let server = test_node();
        let address = server.address();
        let silent = test_node();
        let to = EndpointAddr::from_parts(
            PublicKey::from_bytes(&address.key).unwrap(),
            address.direct.iter().copied().map(TransportAddr::Ip),
        );
        let held = silent
            .runtime
            .block_on(silent.endpoint.connect(to, ALPN))
            .unwrap();
        let (tx, rx) = mpsc::channel();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                if let Ok((mut conn, _)) = server.accept() {
                    let _ = tx.send(conn.recv());
                }
            });
            let client = test_node();
            let start = std::time::Instant::now();
            let mut conn = client.connect(&address).unwrap();
            conn.send(b"hello").unwrap();
            let heard = rx.recv_timeout(Duration::from_secs(5));
            server.close();
            assert_eq!(heard.expect("the second client waits").unwrap(), b"hello");
            // Connecting waits too when connections are taken one by one.
            assert!(
                start.elapsed() < STREAM_TIMEOUT / 2,
                "{:?}",
                start.elapsed()
            );
        });
        drop(held);
    }

    /// Clients that only connect take at most [`MAX_INCOMING`] places, and
    /// give them back: afterwards a device gets through again.
    #[test]
    fn silent_clients_are_limited_and_time_out() {
        let server = test_node();
        let address = server.address();
        let silent = test_node();
        let to = EndpointAddr::from_parts(
            PublicKey::from_bytes(&address.key).unwrap(),
            address.direct.iter().copied().map(TransportAddr::Ip),
        );
        let held: Vec<_> = silent.runtime.block_on(async {
            let mut held = Vec::new();
            for _ in 0..MAX_INCOMING {
                held.push(silent.endpoint.connect(to.clone(), ALPN).await.unwrap());
            }
            held
        });
        let client = test_node();
        assert!(client.connect(&address).is_err(), "every place is taken");
        std::thread::sleep(STREAM_TIMEOUT);
        let mut conn = client.connect(&address).unwrap();
        conn.send(b"hello").unwrap();
        let (mut other, _) = server.accept().unwrap();
        assert_eq!(other.recv().unwrap(), b"hello");
        drop(held);
    }
}
