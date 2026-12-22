//! The user's own relay for device-to-device sync (docs/self-hosting.md):
//! the `iroh-relay` library behind an HTTPS proxy, open only to devices
//! that send its token. It forwards encrypted data between devices that
//! are connected at the same time and stores nothing but the token.

use std::{fs, io, io::Write, net::SocketAddr, path::Path, sync::Arc};

use iroh_relay::server::{
    Access, AccessControl, ClientRequest, RelayConfig, RelayUrls, Server, ServerConfig,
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

/// Runs a relay with [`config`].
pub async fn start(listen: SocketAddr, url: &str, token: String) -> Result<Server, String> {
    Server::spawn(config(listen, url, token)?)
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
