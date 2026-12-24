//! The link to the user's own relay: `https://HOST/#token=TOKEN`, printed
//! by `pkm-relay link` and pasted into the app. The token lets a device use
//! the relay; it reads no notes. It is kept in the device's private state
//! folder next to its key, never in `mesh.json`, status, or logs.

use std::{fs, io, path::Path};

use crate::state::{create_private, sync_folder};

const FILE: &str = "relay";
const TOKEN_HEX: usize = 64;

/// The project's relay, which serves every device within limits. The user
/// turns it on, or a pairing does that could meet nowhere else, while the
/// user has chosen nothing (`pair.rs`).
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

    /// The whole link, as `pkm-relay` prints it. It holds the token.
    pub fn text(&self) -> String {
        format!("{}#token={}", self.url(), self.token)
    }
}

/// What the user chose for this device.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum RelayChoice {
    /// Nothing yet: adding a device may use the relay every app knows, and
    /// keeps it when the devices met nowhere else.
    #[default]
    Unset,
    /// No relay at all.
    Off,
    /// This relay and no other.
    On(RelayLink),
}

/// How "no relay" is kept and told to a new device.
const OFF: &str = "off";

impl RelayChoice {
    /// Reads what [`Self::text`] gave.
    pub fn parse(text: &str) -> Option<Self> {
        match text.trim() {
            "" => Some(Self::Unset),
            OFF => Some(Self::Off),
            link => RelayLink::parse(link).map(Self::On),
        }
    }

    /// Holds the relay's token, if there is one.
    pub fn text(&self) -> String {
        match self {
            Self::Unset => String::new(),
            Self::Off => OFF.into(),
            Self::On(link) => link.text(),
        }
    }

    pub fn link(&self) -> Option<&RelayLink> {
        match self {
            Self::On(link) => Some(link),
            Self::Unset | Self::Off => None,
        }
    }

    /// The choice kept in the device's state folder.
    pub fn load(state: &Path) -> io::Result<Self> {
        let damaged = || {
            io::Error::new(
                io::ErrorKind::InvalidData,
                "the saved relay link is damaged",
            )
        };
        match fs::read_to_string(state.join(FILE)) {
            // An empty file says nothing; it must not pass for no choice.
            Ok(text) if text.trim().is_empty() => Err(damaged()),
            Ok(text) => Self::parse(&text).ok_or_else(damaged),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Self::Unset),
            Err(error) => Err(error),
        }
    }

    /// Keeps a choice in the state folder: owner-only, replaced whole. The
    /// link of a relay that was used before is gone afterwards.
    pub fn save(&self, state: &Path) -> io::Result<()> {
        if *self == Self::Unset {
            return Ok(());
        }
        let aside = state.join(format!("{FILE}.new"));
        // A save that was cut short may have left one: it holds a token too.
        match fs::remove_file(&aside) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
        create_private(&aside, format!("{}\n", self.text()).as_bytes())?;
        fs::rename(&aside, state.join(FILE))?;
        sync_folder(state)
    }

    /// Keeps the relay two devices met on, unless the user chose something:
    /// also "off" is a choice. Says whether it was kept.
    pub fn adopt(state: &Path, link: &RelayLink) -> io::Result<bool> {
        if Self::load(state)? != Self::Unset {
            return Ok(false);
        }
        Self::On(link.clone()).save(state)?;
        Ok(true)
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

    fn link(host: &str, digit: &str) -> RelayLink {
        RelayLink::parse(&format!("https://{host}/#token={}", digit.repeat(64))).unwrap()
    }

    #[test]
    fn the_choice_is_saved_privately_and_leaves_no_token_when_turned_off() {
        let dir = tempfile::tempdir().unwrap();
        let load = || RelayChoice::load(dir.path()).unwrap();
        assert_eq!(load(), RelayChoice::Unset);
        let second = RelayChoice::On(link("b.example:444", "b"));
        RelayChoice::On(link("a.example", "a"))
            .save(dir.path())
            .unwrap();
        second.save(dir.path()).unwrap();
        assert_eq!(load(), second);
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
        RelayChoice::Off.save(dir.path()).unwrap();
        assert_eq!(load(), RelayChoice::Off);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        assert_eq!(fs::read_to_string(dir.path().join(FILE)).unwrap(), "off\n");
        for damaged in ["torn", ""] {
            fs::write(dir.path().join(FILE), damaged).unwrap();
            assert!(RelayChoice::load(dir.path()).is_err());
        }
    }

    #[test]
    fn a_relay_is_adopted_only_when_nothing_was_chosen() {
        let met = link("met.example", "c");
        for (chosen, kept) in [
            (RelayChoice::Unset, RelayChoice::On(met.clone())),
            (RelayChoice::Off, RelayChoice::Off),
            (
                RelayChoice::On(link("own.example", "d")),
                RelayChoice::On(link("own.example", "d")),
            ),
        ] {
            let dir = tempfile::tempdir().unwrap();
            chosen.save(dir.path()).unwrap();
            let adopted = RelayChoice::adopt(dir.path(), &met).unwrap();
            assert_eq!(adopted, chosen == RelayChoice::Unset);
            assert_eq!(RelayChoice::load(dir.path()).unwrap(), kept);
        }
    }
}
