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

use std::net::SocketAddr;

use iroh::{
    Endpoint, EndpointAddr, PublicKey, RelayMap, RelayMode, RelayUrl, SecretKey, TransportAddr,
    endpoint::{Connection, RecvStream, SendStream, presets},
    tls::CaTlsConfig,
};
use pkm_mesh::session::{AUTH_CAP, Conn, PRE_AUTH_CAP};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    runtime::Runtime,
};

/// The application protocol, so an endpoint never mistakes another
/// iroh application for a device.
pub const ALPN: &[u8] = b"pkm-mesh/1";
const BINDING_LABEL: &[u8] = b"pkm-mesh session binding";
const CONNECT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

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
#[derive(Clone, Debug)]
pub struct Relay {
    pub url: RelayUrl,
    /// DER certificates; empty means the public web roots.
    pub ca: Vec<Vec<u8>>,
}

/// A device's endpoint: a runtime of its own, so callers stay blocking.
pub struct Node {
    runtime: Runtime,
    endpoint: Endpoint,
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
            Some(relay) => RelayMode::Custom(RelayMap::from(relay.url.clone())),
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
        Ok(Self {
            runtime,
            endpoint,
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
    pub fn connect(&self, to: &Address) -> Result<IrohConn<'_>, IrohError> {
        let key = PublicKey::from_bytes(&to.key).map_err(|e| IrohError::Connect(e.to_string()))?;
        let mut addrs: Vec<TransportAddr> =
            to.direct.iter().copied().map(TransportAddr::Ip).collect();
        if let Some(relay) = &to.relay {
            addrs.push(TransportAddr::Relay(relay.clone()));
        }
        let addr = EndpointAddr::from_parts(key, addrs);
        self.runtime.block_on(async {
            // A member that is offline must not hold up the others.
            let connection =
                tokio::time::timeout(CONNECT_TIMEOUT, self.endpoint.connect(addr, ALPN))
                    .await
                    .map_err(|_| IrohError::Connect("timed out".into()))?
                    .map_err(|error| IrohError::Connect(error.to_string()))?;
            let (send, recv) = connection
                .open_bi()
                .await
                .map_err(|error| IrohError::Connect(error.to_string()))?;
            IrohConn::new(&self.runtime, connection, send, recv)
                .map_err(|error| IrohError::Connect(error.to_string()))
        })
    }

    /// Waits for a device to connect and open its stream; the caller then
    /// runs the session as the responder. Returns the peer's key too.
    pub fn accept(&self) -> Result<(IrohConn<'_>, [u8; 32]), IrohError> {
        self.runtime.block_on(async {
            let incoming = self.endpoint.accept().await.ok_or(IrohError::Closed)?;
            let connection = incoming
                .await
                .map_err(|error| IrohError::Accept(error.to_string()))?;
            let peer = *connection.remote_id().as_bytes();
            let (send, recv) = connection
                .accept_bi()
                .await
                .map_err(|error| IrohError::Accept(error.to_string()))?;
            let conn = IrohConn::new(&self.runtime, connection, send, recv)
                .map_err(|error| IrohError::Accept(error.to_string()))?;
            Ok((conn, peer))
        })
    }

    pub fn close(self) {
        self.runtime.block_on(self.endpoint.close());
    }
}

/// One session's stream.
pub struct IrohConn<'a> {
    runtime: &'a Runtime,
    // Kept open while the stream is used, and asked for its path.
    connection: Connection,
    send: SendStream,
    recv: RecvStream,
    binding: [u8; 32],
    /// The largest message this end will buffer, before the header is
    /// trusted. Starts at [`PRE_AUTH_CAP`]; the session raises it to
    /// [`AUTH_CAP`] only after the peer's proof verifies. The buffer
    /// itself grows only as bytes arrive (see `recv`), never in
    /// proportion to the announced length.
    cap: u64,
}

impl<'a> IrohConn<'a> {
    fn new(
        runtime: &'a Runtime,
        connection: Connection,
        send: SendStream,
        recv: RecvStream,
    ) -> Result<Self, String> {
        let mut binding = [0u8; 32];
        connection
            .export_keying_material(&mut binding, BINDING_LABEL, b"")
            .map_err(|error| format!("{error:?}"))?;
        Ok(Self {
            runtime,
            connection,
            send,
            recv,
            binding,
            cap: PRE_AUTH_CAP,
        })
    }

    /// Finishes the stream and waits until the peer has read everything.
    pub fn finish(mut self) {
        let _ = self.send.finish();
        self.runtime.block_on(async {
            let _ = self.send.stopped().await;
        });
    }
}

fn io(error: impl std::fmt::Display) -> std::io::Error {
    std::io::Error::other(error.to_string())
}

impl Conn for IrohConn<'_> {
    fn send(&mut self, message: &[u8]) -> std::io::Result<()> {
        let Self { runtime, send, .. } = self;
        runtime.block_on(async {
            send.write_all(&(message.len() as u64).to_be_bytes())
                .await
                .map_err(io)?;
            send.write_all(message).await.map_err(io)?;
            send.flush().await.map_err(io)
        })
    }

    fn recv(&mut self) -> std::io::Result<Vec<u8>> {
        let Self {
            runtime,
            recv,
            cap,
            ..
        } = self;
        let cap = *cap;
        runtime.block_on(async {
            let length = recv.read_u64().await?;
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
                let read = AsyncReadExt::read(recv, &mut chunk[..want]).await?;
                if read == 0 {
                    return Err(std::io::ErrorKind::UnexpectedEof.into());
                }
                message.extend_from_slice(&chunk[..read]);
                remaining -= read as u64;
            }
            Ok(message)
        })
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
}
