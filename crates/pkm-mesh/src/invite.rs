//! What a new device scans or types: the text of the QR code, or the nine
//! letters and digits below it.

use std::net::SocketAddr;

use pkm_pairing::{Code, CodeError};

use crate::relay::{PUBLIC, PUBLIC_HOST, RelayLink};

/// The most addresses a QR code may name.
pub const MAX_ADDRESSES: usize = 8;

/// Everything a new device needs to find and convince the other one. No
/// Debug: it holds the code and the relay's token.
#[derive(Clone)]
pub struct Invite {
    pub code: Code,
    pub addresses: Vec<SocketAddr>,
    pub relay: Option<RelayLink>,
    /// When the window ends, by the other device's clock (Unix seconds).
    pub expires_at: Option<u64>,
}

/// Why scanned or typed text is no invite.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InviteError {
    /// Not nine letters and digits, and not a Frostflake QR code.
    NotACode,
    /// One character is wrong.
    Mistyped,
}

const QR: &str = "FROSTFLAKE/2/";

impl Invite {
    /// The text in the QR code. Only capitals, digits and `/ : . + *`, which
    /// QR codes hold most compactly.
    pub fn text(&self) -> String {
        let relay = match &self.relay {
            Some(link) if link.host() == PUBLIC_HOST => PUBLIC.to_ascii_uppercase(),
            Some(link) => format!("{}*{}", link.host(), link.token()).to_ascii_uppercase(),
            None => String::new(),
        };
        // Without the brackets of an IPv6 address, which QR codes hold badly.
        let addresses: Vec<String> = self
            .addresses
            .iter()
            .map(|address| format!("{}:{}", address.ip(), address.port()).to_ascii_uppercase())
            .collect();
        format!(
            "{QR}{}/{}/{relay}/{}",
            self.code.text(),
            self.expires_at.unwrap_or(0),
            addresses.join("+"),
        )
    }

    /// Reads a scanned QR code or a typed code.
    pub fn parse(text: &str) -> Result<Self, InviteError> {
        let text = text.trim();
        let Some(rest) = text.strip_prefix(QR) else {
            return match Code::parse(text) {
                Ok(code) => Ok(Self {
                    code,
                    addresses: Vec::new(),
                    relay: None,
                    expires_at: None,
                }),
                Err(CodeError::Mistyped) => Err(InviteError::Mistyped),
                Err(CodeError::Length) => Err(InviteError::NotACode),
            };
        };
        Self::scanned(rest).ok_or(InviteError::NotACode)
    }

    fn scanned(rest: &str) -> Option<Self> {
        let fields: Vec<&str> = rest.split('/').collect();
        let [code, expires_at, relay, addresses] = fields[..] else {
            return None;
        };
        let relay = match relay {
            "" => None,
            "PUBLIC" => Some(RelayLink::parse(PUBLIC)?),
            own => {
                let (host, token) = own.split_once('*')?;
                Some(RelayLink::parse(&format!("https://{host}/#token={token}"))?)
            }
        };
        let addresses: Vec<SocketAddr> = addresses
            .split('+')
            .filter(|address| !address.is_empty())
            .map(|address| {
                let (ip, port) = address.rsplit_once(':')?;
                Some(SocketAddr::new(ip.parse().ok()?, port.parse().ok()?))
            })
            .collect::<Option<_>>()?;
        if addresses.len() > MAX_ADDRESSES {
            return None;
        }
        Some(Self {
            code: Code::parse(code).ok()?,
            addresses,
            relay,
            expires_at: Some(expires_at.parse().ok()?).filter(|at| *at != 0),
        })
    }
}
