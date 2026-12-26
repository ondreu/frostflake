//! The user's own relay for device-to-device sync (docs/self-hosting.md):
//! the `iroh-relay` library behind an HTTPS proxy, open only to devices
//! that send its token. It forwards encrypted data between devices that
//! are connected at the same time and stores nothing but the token.
//!
//! The project's own relay runs the same program with [`open_config`]: it
//! serves every device, within limits.

mod memory;

use std::{
    collections::HashMap,
    fs, io,
    io::Write,
    net::SocketAddr,
    num::NonZeroU32,
    path::Path,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use iroh_base::EndpointId;
use iroh_relay::server::{
    Access, AccessControl, ClientRateLimit, ClientRequest, ConnectionId, RelayConfig, RelayUrls,
    Server, ServerConfig,
};
pub use memory::Counted;
use subtle::ConstantTimeEq;

const TOKEN_FILE: &str = "token";

/// Admits whoever sends the token; one token serves all the devices.
struct TokenRequired(String);

/// Without the token.
impl std::fmt::Debug for TokenRequired {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TokenRequired")
    }
}

impl AccessControl for TokenRequired {
    async fn on_connect(&self, request: &ClientRequest) -> Access {
        let sent = subprotocol_token(request.headers())
            .or_else(|| request.auth_token())
            .unwrap_or_default();
        if bool::from(sent.as_bytes().ct_eq(self.0.as_bytes())) {
            Access::Allow
        } else {
            Access::Deny {
                reason: Some("wrong token".into()),
            }
        }
    }
}

/// How a browser sends the token: among the WebSocket's subprotocols. It can
/// set no other header, and in the address the token would be printed in its
/// console and in the log of a proxy.
pub const TOKEN_PROTOCOL: &str = "frostflake-token.";

fn subprotocol_token(headers: &http::HeaderMap) -> Option<String> {
    headers
        .get_all(http::header::SEC_WEBSOCKET_PROTOCOL)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .find_map(|entry| entry.trim().strip_prefix(TOKEN_PROTOCOL))
        .map(str::to_owned)
}

/// What an open relay allows.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// Most connections at once, in all.
    pub total: usize,
    /// Most connections from one address. A household shares an address; a
    /// device holds one connection.
    pub each: usize,
    /// What one connection may send, on average and in one go.
    pub bytes_per_second: NonZeroU32,
    pub burst: NonZeroU32,
    /// The memory at which every device is disconnected and none admitted
    /// until it is free again. `iroh-relay` queues up to 32 MiB for each
    /// device that reads slowly and bounds only each queue, not their sum.
    /// Counted only in a program whose allocator is [`Counted`].
    pub memory: usize,
}

/// Between two looks at the memory every connection can add its burst and
/// what it sends meanwhile, so the relay stays under
/// 96 + 200 * (0.25 + 0.05) = 156 MiB, below the 256 MiB it is given.
pub const OPEN: Limits = Limits {
    total: 200,
    each: 32,
    bytes_per_second: NonZeroU32::new(1 << 20).unwrap(),
    burst: NonZeroU32::new(256 << 10).unwrap(),
    memory: 96 << 20,
};
const LOOK_EVERY: Duration = Duration::from_millis(50);
/// The proxy in front (a Cloudflare Tunnel) names the device's address here.
/// The relay must be reachable through it only, or anyone could write it.
const ADDRESS_HEADER: &str = "cf-connecting-ip";

/// Who is connected to an open relay, in memory only.
struct Seats<Id> {
    total: usize,
    each: usize,
    taken: Mutex<HashMap<Id, (EndpointId, String)>>,
}

impl<Id: Eq + std::hash::Hash> Seats<Id> {
    fn new(total: usize, each: usize) -> Self {
        Self {
            total,
            each,
            taken: Mutex::default(),
        }
    }

    fn take(&self, id: Id, device: EndpointId, address: &str) -> bool {
        let mut taken = self.taken.lock().unwrap_or_else(PoisonError::into_inner);
        let same = taken.values().filter(|(_, other)| other == address).count();
        let free = taken.len() < self.total && same < self.each;
        if free {
            taken.insert(id, (device, address.to_owned()));
        }
        free
    }

    fn leave(&self, id: &Id) {
        let mut taken = self.taken.lock().unwrap_or_else(PoisonError::into_inner);
        taken.remove(id);
    }

    fn devices(&self) -> Vec<EndpointId> {
        let taken = self.taken.lock().unwrap_or_else(PoisonError::into_inner);
        taken.values().map(|(device, _)| *device).collect()
    }
}

/// Admits every device while there is room.
struct Open {
    seats: Seats<ConnectionId>,
    memory: usize,
    origins: Vec<String>,
}

impl Open {
    fn crowded(&self) -> bool {
        memory::held() >= self.memory
    }

    fn welcomes(&self, headers: &http::HeaderMap) -> bool {
        self.origins.is_empty()
            || headers
                .get_all(http::header::ORIGIN)
                .iter()
                .all(|origin| self.origins.iter().any(|known| origin == known.as_str()))
    }
}

/// Without the addresses.
impl std::fmt::Debug for Open {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Open")
    }
}

impl AccessControl for Open {
    async fn on_connect(&self, request: &ClientRequest) -> Access {
        let address = request.headers().get(ADDRESS_HEADER);
        let address = address.and_then(|value| value.to_str().ok()).unwrap_or("");
        let device = request.endpoint_id();
        if !self.welcomes(request.headers()) {
            return Access::Deny {
                reason: Some("not from this address".into()),
            };
        }
        if !self.crowded() && self.seats.take(request.connection_id(), device, address) {
            Access::Allow
        } else {
            Access::Deny {
                reason: Some("the relay is full".into()),
            }
        }
    }

    fn on_disconnect(&self, _: EndpointId, connection: ConnectionId) {
        self.seats.leave(&connection);
    }
}

/// [`config`] for a relay that serves everyone, within limits. [`start_open`]
/// also watches the memory.
pub fn open_config(listen: SocketAddr, url: &str) -> Result<ServerConfig, String> {
    Ok(open_parts(listen, url, OPEN, Vec::new())?.0)
}

fn open_parts(
    listen: SocketAddr,
    url: &str,
    limits: Limits,
    origins: Vec<String>,
) -> Result<(ServerConfig, Arc<Open>), String> {
    let mut config = config(listen, url, String::new())?;
    let open = Arc::new(Open {
        seats: Seats::new(limits.total, limits.each),
        memory: limits.memory,
        origins,
    });
    if let Some(relay) = &mut config.relay {
        relay.access = open.clone();
        let mut limit = ClientRateLimit::new(limits.bytes_per_second);
        limit.max_burst_bytes = Some(limits.burst);
        relay.limits.client_rx = Some(limit);
    }
    Ok((config, open))
}

/// Runs a relay with [`open_config`] and keeps its memory under the limit.
///
/// With `origins`, a web page may use it only from one of those addresses:
/// any other site could take the seats with its visitors' browsers. The apps
/// send no origin. A relay with a token needs none of this.
pub async fn start_open(
    listen: SocketAddr,
    url: &str,
    limits: Limits,
    origins: Vec<String>,
) -> Result<Server, String> {
    let (config, open) = open_parts(listen, url, limits, origins)?;
    let server = Server::spawn(config)
        .await
        .map_err(|error| error.to_string())?;
    if let Some(service) = server.relay_service().cloned() {
        tokio::spawn(async move {
            let mut told = false;
            loop {
                tokio::time::sleep(LOOK_EVERY).await;
                let crowded = open.crowded();
                if crowded {
                    // Again at every look: a device admitted just before the
                    // limit may not have been there to disconnect yet.
                    for device in open.seats.devices() {
                        service.clients().disconnect(device, None);
                    }
                    if !told {
                        eprintln!("pkm-relay: memory limit reached, disconnecting all devices");
                    }
                }
                told = crowded;
            }
        });
    }
    Ok(server)
}

/// The relay on `listen` over plain HTTP; `url` is the address devices use,
/// served by the HTTPS proxy in front. It must be exactly theirs: they prove
/// their keys for that address.
pub fn config(listen: SocketAddr, url: &str, token: String) -> Result<ServerConfig, String> {
    let url = url
        .parse()
        .map_err(|_| format!("{url} is not a relay address"))?;
    let mut relay = RelayConfig::new(listen);
    relay.relay_urls = Some(RelayUrls::new([url]).map_err(|error| error.to_string())?);
    relay.access = Arc::new(TokenRequired(token));
    let mut config = ServerConfig::default();
    config.relay = Some(relay);
    Ok(config)
}

/// Runs a relay with [`config`], or [`start_open`] without a token.
pub async fn start(listen: SocketAddr, url: &str, token: Option<String>) -> Result<Server, String> {
    let config = match token {
        Some(token) => config(listen, url, token)?,
        None => return start_open(listen, url, OPEN, Vec::new()).await,
    };
    Server::spawn(config)
        .await
        .map_err(|error| error.to_string())
}

/// The link a device is given. `host` is a name, with a port unless 443.
pub fn link(host: &str, token: &str) -> String {
    format!("https://{host}/#token={token}")
}

/// The relay's token, or `None` before its first start.
pub fn read_token(dir: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(dir.join(TOKEN_FILE)) {
        Ok(text) => {
            let token = text.trim();
            // An empty or cut token would let anyone in.
            // The app sends 64 zeros to the open relay, so they are no secret.
            let known = token.bytes().all(|byte| byte == b'0');
            if token.len() == 64 && !known && token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                Ok(Some(token.to_owned()))
            } else {
                Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "the token file is damaged; make a new one with new-token",
                ))
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Makes a new token, replacing the one there; only the owner can read it.
pub fn new_token(dir: &Path) -> io::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|error| io::Error::other(error.to_string()))?;
    let token: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    let aside = dir.join("token.new");
    match fs::remove_file(&aside) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&aside)?;
    file.write_all(format!("{token}\n").as_bytes())?;
    file.sync_all()?;
    drop(file);
    fs::rename(&aside, dir.join(TOKEN_FILE))?;
    Ok(token)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_open_relay_can_turn_web_pages_from_elsewhere_away() {
        let from = |known: &[&str], origins: &[&str]| {
            let (_, open) = open_parts(
                ([127, 0, 0, 1], 0).into(),
                "https://relay.example.com/",
                OPEN,
                known.iter().map(|&origin| origin.to_owned()).collect(),
            )
            .unwrap();
            let mut headers = http::HeaderMap::new();
            for origin in origins {
                headers.append(http::header::ORIGIN, origin.parse().unwrap());
            }
            open.welcomes(&headers)
        };
        let app = "https://app.example.com";
        assert!(from(&[app], &[app]));
        assert!(from(&[app], &[]), "the apps send none");
        for other in [
            "https://example.com",
            "https://app.example.com.evil.example",
            "null",
        ] {
            assert!(!from(&[app], &[other]), "{other}");
            assert!(from(&[], &[other]), "anywhere unless told otherwise");
        }
        assert!(!from(&[app], &[app, "https://evil.example"]));
    }

    #[test]
    fn an_open_relay_has_limited_room_and_frees_it() {
        let seats = Seats::new(3, 2);
        let device = iroh_base::SecretKey::from_bytes(&[7; 32]).public();
        assert!(seats.take(1, device, "a") && seats.take(2, device, "a"));
        assert!(!seats.take(3, device, "a"), "one address has two seats");
        assert!(seats.take(4, device, "b"));
        assert!(!seats.take(5, device, "c"), "three seats in all");
        seats.leave(&3);
        assert!(
            !seats.take(6, device, "c"),
            "a refused one had no seat to give back"
        );
        seats.leave(&1);
        assert!(seats.take(7, device, "c"));
        let config = open_config(([127, 0, 0, 1], 0).into(), "https://relay.example.com/").unwrap();
        assert!(config.relay.unwrap().limits.client_rx.is_some());
    }

    #[test]
    fn a_browser_sends_the_token_among_the_subprotocols() {
        let token = |values: &[&str]| {
            let mut headers = http::HeaderMap::new();
            for value in values {
                headers.append(http::header::SEC_WEBSOCKET_PROTOCOL, value.parse().unwrap());
            }
            subprotocol_token(&headers)
        };
        assert_eq!(token(&[]), None);
        assert_eq!(token(&["iroh-relay-v2, iroh-relay-v1"]), None);
        assert_eq!(
            token(&["iroh-relay-v2, frostflake-token.ab12, iroh-relay-v1"]).as_deref(),
            Some("ab12")
        );
        assert_eq!(
            token(&["iroh-relay-v2", "frostflake-token.ab12"]).as_deref(),
            Some("ab12")
        );
    }

    #[test]
    fn the_token_is_private_kept_and_replaced() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read_token(dir.path()).unwrap(), None);
        let first = new_token(dir.path()).unwrap();
        assert_eq!(read_token(dir.path()).unwrap(), Some(first.clone()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.path().join(TOKEN_FILE))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let second = new_token(dir.path()).unwrap();
        assert_ne!(first, second);
        assert_eq!(read_token(dir.path()).unwrap(), Some(second));
        // Never open to everyone because of a damaged file.
        fs::write(dir.path().join(TOKEN_FILE), "").unwrap();
        assert!(read_token(dir.path()).is_err());
        fs::write(dir.path().join(TOKEN_FILE), "0".repeat(64)).unwrap();
        assert!(
            read_token(dir.path()).is_err(),
            "what the app sends to every open relay"
        );
    }
}
