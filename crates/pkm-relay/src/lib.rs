//! The user's own relay for device-to-device sync (docs/self-hosting.md):
//! the `iroh-relay` library behind an HTTPS proxy, open only to devices
//! that send its token. It forwards encrypted data between devices that
//! are connected at the same time and stores nothing but the token.
//!
//! The project's own relay runs the same program with [`open_config`]: it
//! serves every device, within limits.

use std::{
    collections::HashMap,
    fs, io,
    io::Write,
    net::SocketAddr,
    num::NonZeroU32,
    path::Path,
    sync::{Arc, Mutex, PoisonError},
};

use iroh_relay::server::{
    Access, AccessControl, ClientRateLimit, ClientRequest, ConnectionId, RelayConfig, RelayUrls,
    Server, ServerConfig,
};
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
        let sent = request.auth_token().unwrap_or_default();
        if bool::from(sent.as_bytes().ct_eq(self.0.as_bytes())) {
            Access::Allow
        } else {
            Access::Deny {
                reason: Some("wrong token".into()),
            }
        }
    }
}

/// Most connections an open relay keeps at once, in all and from one address.
/// A household shares an address; a device holds one connection.
const OPEN_TOTAL: usize = 500;
const OPEN_EACH: usize = 32;
/// What one connection may send, on average and in one go.
const OPEN_BYTES_PER_SECOND: NonZeroU32 = NonZeroU32::new(1 << 20).unwrap();
const OPEN_BURST: NonZeroU32 = NonZeroU32::new(8 << 20).unwrap();
/// The proxy in front (a Cloudflare Tunnel) names the device's address here.
/// The relay must be reachable through it only, or anyone could write it.
const ADDRESS_HEADER: &str = "cf-connecting-ip";

/// Who is connected to an open relay: only counts, in memory.
struct Seats<Id> {
    total: usize,
    each: usize,
    taken: Mutex<HashMap<Id, String>>,
}

impl<Id: Eq + std::hash::Hash> Seats<Id> {
    fn new(total: usize, each: usize) -> Self {
        Self {
            total,
            each,
            taken: Mutex::default(),
        }
    }

    fn take(&self, id: Id, address: &str) -> bool {
        let mut taken = self.taken.lock().unwrap_or_else(PoisonError::into_inner);
        let same = taken.values().filter(|other| *other == address).count();
        let free = taken.len() < self.total && same < self.each;
        if free {
            taken.insert(id, address.to_owned());
        }
        free
    }

    fn leave(&self, id: &Id) {
        let mut taken = self.taken.lock().unwrap_or_else(PoisonError::into_inner);
        taken.remove(id);
    }
}

/// Admits every device while there is room.
struct Open(Seats<ConnectionId>);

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
        if self.0.take(request.connection_id(), address) {
            Access::Allow
        } else {
            Access::Deny {
                reason: Some("the relay is full".into()),
            }
        }
    }

    fn on_disconnect(&self, _: iroh_base::EndpointId, connection: ConnectionId) {
        self.0.leave(&connection);
    }
}

/// [`config`] for a relay that serves everyone, within limits.
pub fn open_config(listen: SocketAddr, url: &str) -> Result<ServerConfig, String> {
    let mut config = config(listen, url, String::new())?;
    if let Some(relay) = &mut config.relay {
        relay.access = Arc::new(Open(Seats::new(OPEN_TOTAL, OPEN_EACH)));
        let mut limit = ClientRateLimit::new(OPEN_BYTES_PER_SECOND);
        limit.max_burst_bytes = Some(OPEN_BURST);
        relay.limits.client_rx = Some(limit);
    }
    Ok(config)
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

/// Runs a relay with [`config`], or [`open_config`] without a token.
pub async fn start(listen: SocketAddr, url: &str, token: Option<String>) -> Result<Server, String> {
    let config = match token {
        Some(token) => config(listen, url, token)?,
        None => open_config(listen, url)?,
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
            if token.len() == 64 && token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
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
    fn an_open_relay_has_limited_room_and_frees_it() {
        let seats = Seats::new(3, 2);
        assert!(seats.take(1, "a") && seats.take(2, "a"));
        assert!(!seats.take(3, "a"), "one address has two seats");
        assert!(seats.take(4, "b"));
        assert!(!seats.take(5, "c"), "three seats in all");
        seats.leave(&3);
        assert!(
            !seats.take(6, "c"),
            "a refused one had no seat to give back"
        );
        seats.leave(&1);
        assert!(seats.take(7, "c"));
        let config = open_config(([127, 0, 0, 1], 0).into(), "https://relay.example.com/").unwrap();
        assert!(config.relay.unwrap().limits.client_rx.is_some());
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
    }
}
