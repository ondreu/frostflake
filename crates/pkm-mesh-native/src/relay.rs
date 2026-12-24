//! The link to the user's own relay: `https://HOST/#token=TOKEN`, printed
//! by `pkm-relay link` and pasted into the app. The token lets a device use
//! the relay; it reads no notes. It is kept in the device's private state
//! folder next to its key, never in `mesh.json`, status, or logs.

use std::{fs, io, path::Path};

use crate::state::{create_private, sync_folder};

const FILE: &str = "relay";
const TOKEN_HEX: usize = 64;

/// The project's relay, which serves every device within limits. The user
/// turns it on, or a pairing does that could meet nowhere else (`pair.rs`).
pub const PUBLIC_HOST: &str = "relay.frostflake.dev";
/// What the app sends instead of a link to choose it.
pub const PUBLIC: &str = "public";

#[derive(Clone, PartialEq, Eq)]
pub struct RelayLink {
    host: String,
    token: String,
}

/// Without the token, so it cannot reach a log by accident.
impl std::fmt::Debug for RelayLink {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RelayLink")
            .field("host", &self.host)
            .finish_non_exhaustive()
    }
}

fn is_host(host: &str) -> bool {
    let (name, port) = host.split_once(':').unwrap_or((host, "443"));
    port.parse::<u16>().is_ok_and(|port| port != 0)
        && name.len() <= 253
        && name.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

impl RelayLink {
    /// Reads a pasted link; white space (a line break from a terminal) is
    /// ignored. Only `https` is accepted.
    pub fn parse(text: &str) -> Option<Self> {
        let text: String = text.chars().filter(|c| !c.is_whitespace()).collect();
        if text == PUBLIC {
            // It asks for no token; the field keeps the saved form the same.
            return Some(Self {
                host: PUBLIC_HOST.into(),
                token: "0".repeat(TOKEN_HEX),
            });
        }
        let (host, token) = text.strip_prefix("https://")?.split_once("/#token=")?;
        let valid = is_host(host)
            && token.len() == TOKEN_HEX
            && token.bytes().all(|byte| byte.is_ascii_hexdigit());
        valid.then(|| Self {
            host: host.to_ascii_lowercase(),
            token: token.to_ascii_lowercase(),
        })
    }

    /// The host (and port, when not 443), for the settings screen.
    pub fn host(&self) -> &str {
        &self.host
    }

    pub fn url(&self) -> String {
        format!("https://{}/", self.host)
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    /// The relay this device uses, from its state folder.
    pub fn load(state: &Path) -> io::Result<Option<Self>> {
        match fs::read_to_string(state.join(FILE)) {
            Ok(text) => Self::parse(&text).map(Some).ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    "the saved relay link is damaged",
                )
            }),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Keeps the link in the state folder: owner-only, replaced whole.
    pub fn save(&self, state: &Path) -> io::Result<()> {
        let aside = state.join(format!("{FILE}.new"));
        match fs::remove_file(&aside) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
        create_private(
            &aside,
            format!("{}#token={}\n", self.url(), self.token).as_bytes(),
        )?;
        fs::rename(&aside, state.join(FILE))?;
        sync_folder(state)
    }

    /// Forgets the link (the setting is off), and the copy a save that was
    /// cut short may have left: it holds a token too.
    pub fn forget(state: &Path) -> io::Result<()> {
        for name in [format!("{FILE}.new"), FILE.to_owned()] {
            match fs::remove_file(state.join(name)) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => {}
            }
        }
        sync_folder(state)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_whole_https_link_with_a_token_is_accepted() {
        let token = "0123456789abcdef".repeat(4);
        let link =
            RelayLink::parse(&format!(" https://Relay.example.com/#token={token}\n")).unwrap();
        assert_eq!(
            (link.host(), link.url().as_str()),
            ("relay.example.com", "https://relay.example.com/")
        );
        assert_eq!(link.token(), token);
        let public = RelayLink::parse(PUBLIC).unwrap();
        assert_eq!(public.url(), format!("https://{PUBLIC_HOST}/"));
        let saved = format!("{}#token={}", public.url(), public.token());
        assert_eq!(RelayLink::parse(&saved), Some(public));
        assert_eq!(
            RelayLink::parse(&format!("https://localhost:8443/#to\n ken={token}"))
                .unwrap()
                .host(),
            "localhost:8443"
        );
        for bad in [
            format!("http://relay.example.com/#token={token}"),
            format!("https://relay.example.com/#token={}", &token[1..]),
            format!("https://user@relay.example.com/#token={token}"),
            format!("https://relay.example.com/path/#token={token}"),
            format!("https://-relay.example.com/#token={token}"),
            format!("https:///#token={token}"),
            format!("https://relay.example.com:0/#token={token}"),
            "https://relay.example.com/".into(),
            String::new(),
        ] {
            assert!(RelayLink::parse(&bad).is_none(), "{bad}");
        }
        assert!(
            !format!("{link:?}").contains(&token),
            "no token in debug output"
        );
    }

    #[test]
    fn the_link_is_saved_privately_and_forgotten() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(RelayLink::load(dir.path()).unwrap(), None);
        let first =
            RelayLink::parse(&format!("https://a.example/#token={}", "a".repeat(64))).unwrap();
        let second =
            RelayLink::parse(&format!("https://b.example:444/#token={}", "b".repeat(64))).unwrap();
        first.save(dir.path()).unwrap();
        second.save(dir.path()).unwrap();
        assert_eq!(RelayLink::load(dir.path()).unwrap(), Some(second));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.path().join(FILE))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        // A save that was cut short.
        fs::write(dir.path().join("relay.new"), "half a link").unwrap();
        RelayLink::forget(dir.path()).unwrap();
        RelayLink::forget(dir.path()).unwrap();
        assert_eq!(RelayLink::load(dir.path()).unwrap(), None);
        assert_eq!(
            fs::read_dir(dir.path()).unwrap().count(),
            0,
            "nothing is left behind"
        );
        fs::write(dir.path().join(FILE), "torn").unwrap();
        assert!(RelayLink::load(dir.path()).is_err());
    }
}
