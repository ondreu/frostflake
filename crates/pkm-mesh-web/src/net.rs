//! This device on the internet: iroh over a WebSocket to the relay. A
//! browser has no UDP, so there is no direct path; the relay carries what the
//! two devices encrypt for each other. The other end is `pkm-mesh-iroh`.

use std::{io, time::Duration};

use iroh::{
    Endpoint, EndpointAddr, PublicKey, RelayConfig, RelayMap, RelayMode, RelayUrl, SecretKey,
    TransportAddr, Watcher,
    endpoint::{Connection, Incoming, RecvStream, SendStream, presets},
};
use n0_future::time::{sleep, timeout};
use pkm_mesh::{
    MemberKey,
    relay::RelayLink,
    session::{ALPN, AUTH_CAP, BINDING_LABEL, PRE_AUTH_CAP, ROSTER_CAP},
};
use pkm_pairing::AsyncConn;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a device that connected may take to open its stream.
const STREAM_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a session waits for the other side's next bytes.
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const FINISH_TIMEOUT: Duration = Duration::from_secs(10);
const CHECK_TIMEOUT: Duration = Duration::from_secs(15);

/// How the relay last answered.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Standing {
    Connecting,
    Connected,
    Refused,
    Unreachable,
}

impl Standing {
    pub fn word(self) -> &'static str {
        match self {
            Self::Connecting => "connecting",
            Self::Connected => "connected",
            Self::Refused => "refused",
            Self::Unreachable => "unreachable",
        }
    }
}

#[derive(Clone)]
pub struct Node {
    endpoint: Endpoint,
    relay: RelayUrl,
}

impl Node {
    /// `secret` is the device's key, so others dial it by its name in the
    /// group.
    pub async fn bind(secret: [u8; 32], link: &RelayLink) -> Result<Self, String> {
        let relay: RelayUrl = link
            .url()
            .parse()
            .map_err(|_| "the relay's address is not a URL".to_owned())?;
        // The page takes the token out of the address again and sends it as
        // a subprotocol (`mesh-socket.ts`).
        let map: RelayMap = RelayConfig::new(relay.clone(), None)
            .with_auth_token(link.token())
            .into();
        let endpoint = Endpoint::builder(presets::Minimal)
            .secret_key(SecretKey::from_bytes(&secret))
            .alpns(vec![ALPN.to_vec()])
            .relay_mode(RelayMode::Custom(map))
            .clear_address_lookup()
            .bind()
            .await
            .map_err(|_| "the connection could not be opened".to_owned())?;
        Ok(Self { endpoint, relay })
    }

    pub async fn connect(&self, to: MemberKey) -> Result<WebConn, String> {
        let key = PublicKey::from_bytes(&to.0).map_err(|error| error.to_string())?;
        let to = EndpointAddr::from_parts(key, [TransportAddr::Relay(self.relay.clone())]);
        let opened = async {
            let connection = self.endpoint.connect(to, ALPN).await.map_err(text)?;
            let (send, recv) = connection.open_bi().await.map_err(text)?;
            WebConn::new(connection, send, recv)
        };
        timeout(CONNECT_TIMEOUT, opened)
            .await
            .map_err(|_| "timed out".to_owned())?
    }

    /// The next device that dials this one; `None` once closed.
    pub async fn incoming(&self) -> Option<Incoming> {
        self.endpoint.accept().await
    }

    pub fn standing(&self) -> Standing {
        let relays = self.endpoint.home_relay_status().get();
        if relays.iter().any(|relay| relay.is_connected()) {
            Standing::Connected
        } else if relays.iter().any(|r| r.auth_denied_reason().is_some()) {
            Standing::Refused
        } else if relays.iter().any(|relay| relay.last_error().is_some()) {
            Standing::Unreachable
        } else {
            Standing::Connecting
        }
    }

    /// The browser is online again: try the relay now.
    pub async fn network_changed(&self) {
        self.endpoint.network_change().await;
    }

    pub async fn close(&self) {
        self.endpoint.close().await;
    }
}

/// Takes one device in, if it opens its stream in time.
pub async fn open_incoming(incoming: Incoming) -> Option<WebConn> {
    let opened = async {
        let connection = incoming.await.ok()?;
        let (send, recv) = connection.accept_bi().await.ok()?;
        WebConn::new(connection, send, recv).ok()
    };
    timeout(STREAM_TIMEOUT, opened).await.ok().flatten()
}

/// Whether a relay answers and accepts the link's token. It connects under a
/// key made for this check, so the relay sees no device.
pub async fn check(link: &RelayLink) -> Result<Standing, String> {
    let node = Node::bind(pkm_mesh::DeviceKey::generate().secret(), link).await?;
    let settled = timeout(CHECK_TIMEOUT, async {
        loop {
            match node.standing() {
                state @ (Standing::Connected | Standing::Refused) => break state,
                // One failed attempt may be a passing one; iroh tries again.
                _ => sleep(Duration::from_millis(50)).await,
            }
        }
    });
    let state = settled.await.unwrap_or(Standing::Unreachable);
    node.close().await;
    Ok(state)
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn io(error: impl std::fmt::Display) -> io::Error {
    io::Error::other(error.to_string())
}

/// Fails a step the other side does not get on with.
async fn within<T, E: std::fmt::Display>(
    limit: Duration,
    step: impl Future<Output = Result<T, E>>,
) -> io::Result<T> {
    match timeout(limit, step).await {
        Ok(done) => done.map_err(io),
        Err(_) => Err(io::ErrorKind::TimedOut.into()),
    }
}

/// One session's stream: each message is its length (8 bytes) and its bytes.
pub struct WebConn {
    // Kept open while the stream is used.
    _connection: Connection,
    send: SendStream,
    recv: RecvStream,
    binding: [u8; 32],
    /// The largest message this end buffers; it grows as the peer proves
    /// who it is. The buffer itself grows only as bytes arrive.
    cap: u64,
    patience: Duration,
}

impl WebConn {
    fn new(connection: Connection, send: SendStream, recv: RecvStream) -> Result<Self, String> {
        let mut binding = [0u8; 32];
        connection
            .export_keying_material(&mut binding, BINDING_LABEL, b"")
            .map_err(|error| format!("{error:?}"))?;
        Ok(Self {
            _connection: connection,
            send,
            recv,
            binding,
            cap: PRE_AUTH_CAP,
            patience: IDLE_TIMEOUT,
        })
    }

    /// Finishes the stream and waits until the peer has read everything.
    pub async fn finish(mut self) {
        let _ = self.send.finish();
        let _ = timeout(FINISH_TIMEOUT, self.send.stopped()).await;
    }
}

impl AsyncConn for WebConn {
    async fn send(&mut self, message: &[u8]) -> io::Result<()> {
        let header = (message.len() as u64).to_be_bytes();
        within(self.patience, self.send.write_all(&header)).await?;
        for part in message.chunks(64 * 1024) {
            within(self.patience, self.send.write_all(part)).await?;
        }
        Ok(())
    }

    async fn recv(&mut self) -> io::Result<Vec<u8>> {
        let mut header = [0u8; 8];
        within(self.patience, self.recv.read_exact(&mut header)).await?;
        let length = u64::from_be_bytes(header);
        if length > self.cap {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut message = Vec::new();
        let mut left = length as usize;
        while left > 0 {
            let mut part = [0u8; 8 * 1024];
            let part = &mut part[..left.min(8 * 1024)];
            within(self.patience, self.recv.read_exact(part)).await?;
            message.extend_from_slice(part);
            left -= part.len();
        }
        Ok(message)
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

    fn patience(&mut self, limit: Duration) {
        self.patience = limit;
    }

    async fn pause(&mut self, time: Duration) {
        sleep(time).await;
    }
}
