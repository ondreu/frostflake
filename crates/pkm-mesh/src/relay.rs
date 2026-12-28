//! The link to the user's own relay: `https://HOST/#token=TOKEN`, printed
//! by `pkm-relay link` and pasted into the app. The token lets a device use
//! the relay; it reads no notes. It is kept in the device's private state
//! folder next to its key (in a browser: sealed like the key), never in
//! `mesh.json`, status, or logs.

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
        // Its address says as much: a person who types it means this relay.
        let address = text.strip_prefix("https://").unwrap_or(&text);
        let address = address.strip_suffix('/').unwrap_or(address);
        if text == PUBLIC || address.eq_ignore_ascii_case(PUBLIC_HOST) {
            return Some(Self::public());
        }
        let (host, token) = text.strip_prefix("https://")?.split_once("/#token=")?;
        let valid = is_host(host)
            && token.len() == TOKEN_HEX
            && token.bytes().all(|byte| byte.is_ascii_hexdigit());
        // One relay, one link, whatever token it was saved with: two links to
        // it that differ would pass for two relays.
        if valid && host.eq_ignore_ascii_case(PUBLIC_HOST) {
            return Some(Self::public());
        }
        valid.then(|| Self {
            host: host.to_ascii_lowercase(),
            token: token.to_ascii_lowercase(),
        })
    }

    /// Whether this is the relay every app knows.
    pub fn is_public(&self) -> bool {
        self.host == PUBLIC_HOST
    }

    /// It asks for no token; the field keeps the saved form the same.
    fn public() -> Self {
        Self {
            host: PUBLIC_HOST.into(),
            token: "0".repeat(TOKEN_HEX),
        }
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
        for typed in [
            "https://relay.frostflake.dev/",
            " https://Relay.frostflake.dev\n",
            "relay.frostflake.dev",
        ] {
            assert_eq!(RelayLink::parse(typed), Some(public.clone()), "{typed}");
        }
        for other in [
            "http://relay.frostflake.dev/",
            "https://relay.frostflake.dev/x",
        ] {
            assert!(RelayLink::parse(other).is_none(), "{other}");
        }
        assert_eq!(RelayLink::parse(&saved), Some(public.clone()));
        let with_token = format!("https://Relay.frostflake.dev/#token={token}");
        assert_eq!(RelayLink::parse(&with_token), Some(public));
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
}
