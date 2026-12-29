//! The requests a device makes to a mailbox.

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;

use super::{MailboxError, seal, seal::BoxId};
use crate::{DeviceKey, MemberKey, Signer};

/// One HTTP request.
pub struct Request<'a> {
    pub method: &'static str,
    pub url: String,
    pub token: Option<&'a str>,
    /// The type of the body, when there is one.
    pub content_type: Option<&'static str>,
    pub body: Vec<u8>,
}

/// Sends one request and returns the status and the body. An error means
/// that no answer came.
pub trait Post {
    #[allow(async_fn_in_trait)]
    async fn send(&self, request: Request<'_>) -> Result<(u16, Vec<u8>), String>;
}

/// Where a server is, without a slash at the end.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Address(String);

impl Address {
    /// Reads a typed address; `https://` may be left out. Plain HTTP is taken
    /// only for this computer itself.
    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim().trim_end_matches('/');
        let (scheme, rest) = text.split_once("://").unwrap_or(("https", text));
        let scheme = scheme.to_ascii_lowercase();
        let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
        let host = host.to_ascii_lowercase();
        let odd = |c: char| c.is_whitespace() || c.is_control() || "@?#\\\"<>".contains(c);
        if host.is_empty() || rest.contains(odd) {
            return None;
        }
        let name = without_port(&host);
        let port = host.strip_prefix(name)?.strip_prefix(':');
        if name.is_empty()
            || name.starts_with('[') != name.ends_with(']')
            || port.is_some_and(|port| port.parse::<u16>().is_err())
        {
            return None;
        }
        let here = matches!(name, "localhost" | "[::1]")
            || name
                .parse::<std::net::Ipv4Addr>()
                .is_ok_and(|address| address.is_loopback());
        (scheme == "https" || (scheme == "http" && here)).then_some(())?;
        // As a request carries it: without the port that goes without saying.
        let usual = if scheme == "https" { "443" } else { "80" };
        let host = match port {
            Some(port) if port.trim_start_matches('0') == usual => name,
            _ => &host,
        };
        let path = if path.is_empty() {
            String::new()
        } else {
            format!("/{path}")
        };
        Some(Self(format!("{scheme}://{host}{path}")))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// The server's name and port, as the `Host` of a request says it.
    pub fn host(&self) -> &str {
        let rest = self.0.split_once("://").map_or("", |(_, rest)| rest);
        rest.split('/').next().unwrap_or(rest)
    }

    /// The name and port, for the settings screen.
    pub fn shown(&self) -> &str {
        self.0.strip_prefix("https://").unwrap_or(&self.0)
    }
}

fn without_port(host: &str) -> &str {
    match host.strip_prefix('[') {
        Some(rest) => rest.find(']').map_or(host, |end| &host[..end + 2]),
        None => host.split(':').next().unwrap_or(host),
    }
}

/// Bytes as base64, or nothing.
fn bytes(text: Option<String>) -> Option<Vec<u8>> {
    STANDARD.decode(text?).ok()
}

#[derive(Deserialize)]
struct ListedDevice {
    key: String,
    age: u64,
    seen: bool,
    left: bool,
    note: Option<String>,
}

#[derive(Deserialize)]
struct ListedParcel {
    id: String,
    pieces: u32,
    size: u64,
    label: String,
}

#[derive(Deserialize)]
struct Listed {
    instance: String,
    change: u64,
    /// The row the next part starts from, when this one is not the last.
    #[serde(default)]
    next: Option<u64>,
    #[serde(default)]
    unchanged: bool,
    #[serde(default)]
    number: u64,
    #[serde(default)]
    keys: Option<String>,
    #[serde(default)]
    devices: Vec<ListedDevice>,
    #[serde(default)]
    parcels: Vec<ListedParcel>,
}

/// A device on the box's list.
#[derive(Clone, Debug)]
pub(super) struct BoxDevice {
    /// Seconds since it was last here, or since it was put on the list.
    pub age: u64,
    pub seen: bool,
    pub left: bool,
    pub note: Option<Vec<u8>>,
}

#[derive(Clone, Debug)]
pub(super) struct BoxParcel {
    pub id: [u8; 32],
    pub pieces: u32,
    pub size: u64,
    pub label: Vec<u8>,
}

/// What a box holds.
#[derive(Clone, Debug)]
pub(super) struct Contents {
    pub instance: String,
    pub change: u64,
    pub number: u64,
    pub keys: Option<Vec<u8>>,
    pub devices: std::collections::BTreeMap<MemberKey, BoxDevice>,
    /// In the order they came.
    pub parcels: Vec<BoxParcel>,
}

impl Listed {
    fn opened(self) -> Contents {
        let devices = self.devices.into_iter().filter_map(|device| {
            let row = BoxDevice {
                age: device.age,
                seen: device.seen,
                left: device.left,
                note: bytes(device.note),
            };
            Some((MemberKey::from_hex(&device.key)?, row))
        });
        let parcels = self.parcels.into_iter().filter_map(|parcel| {
            Some(BoxParcel {
                id: to_id(&parcel.id)?,
                pieces: parcel.pieces,
                size: parcel.size,
                label: STANDARD.decode(parcel.label).ok()?,
            })
        });
        Contents {
            instance: self.instance,
            change: self.change,
            number: self.number,
            keys: bytes(self.keys),
            devices: devices.collect(),
            parcels: parcels.collect(),
        }
    }
}

pub(super) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn to_id(text: &str) -> Option<[u8; 32]> {
    MemberKey::from_hex(text).map(|key| key.0)
}

/// A box as this device reaches it.
pub(super) struct Client<'a, P> {
    pub post: &'a P,
    pub address: &'a Address,
    pub at: BoxId,
    pub key: &'a DeviceKey,
    /// From the last login.
    pub token: &'a mut Option<String>,
}

/// How often the box is read from the beginning when it changes meanwhile.
const READ_TRIES: usize = 5;
/// More devices and parcels than a server keeps in one box.
const MOST_ROWS: u64 = 10_000;
const JSON: &str = "application/json";
const BYTES: &str = "application/octet-stream";

impl<P: Post> Client<'_, P> {
    fn url(&self, rest: &str) -> String {
        let at = hex(&self.at);
        format!("{}/v1/mailbox/{at}{rest}", self.address.as_str())
    }

    async fn once(
        &self,
        method: &'static str,
        rest: &str,
        token: Option<&str>,
        content_type: Option<&'static str>,
        body: &[u8],
    ) -> Result<(u16, Vec<u8>), MailboxError> {
        self.post
            .send(Request {
                method,
                url: self.url(rest),
                token,
                content_type,
                body: body.to_vec(),
            })
            .await
            .map_err(MailboxError::Offline)
    }

    /// Whether what answers at the address has mailboxes.
    pub async fn about(&self) -> Result<(), MailboxError> {
        let request = Request {
            method: "GET",
            url: format!("{}/v1/mailbox", self.address.as_str()),
            token: None,
            content_type: None,
            body: Vec::new(),
        };
        let answer = self.post.send(request).await;
        let (status, body) = answer.map_err(MailboxError::Offline)?;
        let answer: Option<serde_json::Value> = serde_json::from_slice(&body).ok();
        let ready = answer.is_some_and(|answer| answer["mailbox"] == 1);
        (status == 200 && ready)
            .then_some(())
            .ok_or(MailboxError::NotAServer)
    }

    pub async fn login(&mut self) -> Result<(), MailboxError> {
        #[derive(Deserialize)]
        struct Challenge {
            challenge: String,
        }
        #[derive(Deserialize)]
        struct Token {
            token: String,
        }
        *self.token = None;
        let (status, body) = self.once("POST", "/challenge", None, None, &[]).await?;
        let asked: Challenge = answered(status, &body)?;
        let challenge = STANDARD
            .decode(asked.challenge)
            .map_err(|_| MailboxError::Unexpected(status))?;
        let message = seal::login_message(&self.at, &challenge, self.address.host());
        let body = serde_json::json!({
            "device": self.key.member_key().hex(),
            "challenge": STANDARD.encode(&challenge),
            "signature": STANDARD.encode(self.key.sign(&message)),
        });
        let (status, body) = self
            .once(
                "POST",
                "/login",
                None,
                Some(JSON),
                body.to_string().as_bytes(),
            )
            .await?;
        let token: Token = answered(status, &body)?;
        *self.token = Some(token.token);
        Ok(())
    }

    /// One request of a device that is logged in; logs in again when the
    /// server forgot the last time.
    async fn ask(
        &mut self,
        method: &'static str,
        rest: &str,
        content_type: Option<&'static str>,
        body: &[u8],
    ) -> Result<Vec<u8>, MailboxError> {
        let fresh = self.token.is_none();
        if fresh {
            self.login().await?;
        }
        let token = self.token.clone();
        let (status, answer) = self
            .once(method, rest, token.as_deref(), content_type, body)
            .await?;
        if status != 401 || fresh {
            return accepted(status, answer);
        }
        self.login().await?;
        let token = self.token.clone();
        let (status, answer) = self
            .once(method, rest, token.as_deref(), content_type, body)
            .await?;
        accepted(status, answer)
    }

    /// Opens the box with a one-time code of the server, or empties it.
    pub async fn open_with(&self, code: &str, devices: &[MemberKey]) -> Result<(), MailboxError> {
        let devices: Vec<String> = devices.iter().map(MemberKey::hex).collect();
        let body = serde_json::json!({ "code": code, "devices": devices });
        let (status, answer) = self
            .once(
                "POST",
                "/open",
                None,
                Some(JSON),
                body.to_string().as_bytes(),
            )
            .await?;
        match status {
            403 | 404 => Err(MailboxError::WrongCode),
            _ => accepted(status, answer).map(|_| ()),
        }
    }

    /// What the box holds; `None` when nothing changed since `known`. The
    /// server gives it in parts, all from the same moment: when the box
    /// changes in between, from the beginning.
    pub async fn contents(
        &mut self,
        known: Option<(&str, u64)>,
    ) -> Result<Option<Contents>, MailboxError> {
        'anew: for _ in 0..READ_TRIES {
            let Some((mut all, mut next)) = self.part(known).await? else {
                return Ok(None);
            };
            let mut last = 0;
            while let Some(from) = next {
                if from <= last || from > MOST_ROWS {
                    return Err(MailboxError::Unexpected(200));
                }
                last = from;
                let more = self.listed(&format!("?from={from}")).await?;
                if (&more.instance, more.change) != (&all.instance, all.change) {
                    continue 'anew;
                }
                next = more.next;
                let more = more.opened();
                all.devices.extend(more.devices);
                all.parcels.extend(more.parcels);
            }
            return Ok(Some(all));
        }
        // The others are busy there.
        Err(MailboxError::Overtaken)
    }

    async fn listed(&mut self, query: &str) -> Result<Listed, MailboxError> {
        let body = self.ask("GET", query, None, &[]).await?;
        serde_json::from_slice(&body).map_err(|_| MailboxError::Unexpected(200))
    }

    /// The first part, and where the next one starts.
    async fn part(
        &mut self,
        known: Option<(&str, u64)>,
    ) -> Result<Option<(Contents, Option<u64>)>, MailboxError> {
        let since = known.map_or(String::new(), |(instance, change)| {
            format!("?instance={instance}&since={change}")
        });
        let listed = self.listed(&since).await?;
        if listed.unchanged {
            return match known {
                Some(known) if known == (&*listed.instance, listed.change) => Ok(None),
                _ => Err(MailboxError::Unexpected(200)),
            };
        }
        let next = listed.next;
        Ok(Some((listed.opened(), next)))
    }

    /// Puts the key list `number` in the place of `before`.
    pub async fn put_keys(
        &mut self,
        before: u64,
        number: u64,
        devices: &[MemberKey],
        empty: bool,
        keys: &[u8],
    ) -> Result<(), MailboxError> {
        let devices: Vec<String> = devices.iter().map(MemberKey::hex).collect();
        let body = serde_json::json!({
            "before": before,
            "number": number,
            "devices": devices,
            "empty": empty,
            "keys": STANDARD.encode(keys),
        });
        self.ask("PUT", "/keys", Some(JSON), body.to_string().as_bytes())
            .await
            .map(|_| ())
    }

    pub async fn put_note(&mut self, number: u64, note: &[u8]) -> Result<(), MailboxError> {
        self.ask("PUT", &format!("/note?number={number}"), Some(BYTES), note)
            .await
            .map(|_| ())
    }

    /// Which pieces of an upload that was cut the server has.
    pub async fn pieces_of(&mut self, id: &[u8; 32]) -> Result<Vec<u32>, MailboxError> {
        #[derive(Deserialize)]
        struct Pieces {
            pieces: Vec<u32>,
        }
        let rest = format!("/parcels/{}", hex(id));
        let body = self.ask("GET", &rest, None, &[]).await?;
        serde_json::from_slice(&body)
            .map(|found: Pieces| found.pieces)
            .map_err(|_| MailboxError::Unexpected(200))
    }

    pub async fn put_piece(
        &mut self,
        number: u64,
        id: &[u8; 32],
        piece: u32,
        sealed: &[u8],
    ) -> Result<(), MailboxError> {
        let rest = format!("/parcels/{}/{piece}?number={number}", hex(id));
        self.ask("PUT", &rest, Some(BYTES), sealed)
            .await
            .map(|_| ())
    }

    /// The parcel is whole: from now on the others see it.
    pub async fn finish_parcel(
        &mut self,
        number: u64,
        id: &[u8; 32],
        pieces: u32,
        label: &[u8],
    ) -> Result<(), MailboxError> {
        let rest = format!("/parcels/{}?number={number}&pieces={pieces}", hex(id));
        self.ask("POST", &rest, Some(BYTES), label)
            .await
            .map(|_| ())
    }

    /// `None` when the server has no such piece (any more).
    pub async fn piece(
        &mut self,
        id: &[u8; 32],
        piece: u32,
    ) -> Result<Option<Vec<u8>>, MailboxError> {
        let rest = format!("/parcels/{}/{piece}", hex(id));
        match self.ask("GET", &rest, None, &[]).await {
            Err(MailboxError::Gone) => Ok(None),
            other => other.map(Some),
        }
    }

    pub async fn delete_parcel(&mut self, number: u64, id: &[u8; 32]) -> Result<(), MailboxError> {
        let rest = format!("/parcels/{}?number={number}", hex(id));
        match self.ask("DELETE", &rest, None, &[]).await {
            Err(MailboxError::Gone) => Ok(()),
            other => other.map(|_| ()),
        }
    }

    pub async fn leave(&mut self) -> Result<(), MailboxError> {
        self.ask("DELETE", "/self", None, &[]).await.map(|_| ())
    }
}

fn accepted(status: u16, body: Vec<u8>) -> Result<Vec<u8>, MailboxError> {
    match status {
        200..=299 => Ok(body),
        401 | 403 => Err(MailboxError::Refused),
        404 => Err(MailboxError::Gone),
        409 => Err(MailboxError::Overtaken),
        413 | 507 => Err(MailboxError::Full),
        429 => Err(MailboxError::TooMany),
        // A proxy whose server is down.
        502..=504 => Err(MailboxError::Offline(format!("status {status}"))),
        other => Err(MailboxError::Unexpected(other)),
    }
}

fn answered<T: serde::de::DeserializeOwned>(status: u16, body: &[u8]) -> Result<T, MailboxError> {
    let body = accepted(status, body.to_vec())?;
    serde_json::from_slice(&body).map_err(|_| MailboxError::Unexpected(status))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_is_read_as_typed() {
        for (typed, address, host) in [
            (
                "sync.example.home",
                "https://sync.example.home",
                "sync.example.home",
            ),
            (
                " https://Sync.Example.home/ ",
                "https://sync.example.home",
                "sync.example.home",
            ),
            (
                "sync.example.home:8443",
                "https://sync.example.home:8443",
                "sync.example.home:8443",
            ),
            (
                "https://sync.example.home:443/",
                "https://sync.example.home",
                "sync.example.home",
            ),
            (
                "https://example.home/sync/",
                "https://example.home/sync",
                "example.home",
            ),
            (
                "http://127.0.0.1:8080",
                "http://127.0.0.1:8080",
                "127.0.0.1:8080",
            ),
            ("http://localhost:80", "http://localhost", "localhost"),
            ("http://[::1]:8080", "http://[::1]:8080", "[::1]:8080"),
        ] {
            let read = Address::parse(typed).unwrap_or_else(|| panic!("{typed}"));
            assert_eq!((read.as_str(), read.host()), (address, host));
        }
        for refused in [
            "",
            "https://",
            "http://sync.example.home",
            "http://127.0.0.1.example.home",
            "ftp://sync.example.home",
            "https://name@sync.example.home",
            "https://sync.example.home?x",
            "sync example",
            "sync.example.home:port",
            "https://[::1",
        ] {
            assert_eq!(Address::parse(refused), None, "{refused}");
        }
    }
}
