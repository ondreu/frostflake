//! The server setup protocol as a sans-I/O state machine.
//!
//! The core builds one HTTP request at a time and consumes one response. It
//! owns the PAKE machines, the mailbox sequence, polling delays, approval
//! events, and expiry checks; it never opens a socket or sleeps. Secrets are
//! never put in request Debug output, errors, or status text.

use std::{fmt, time::Duration};

use base64::{Engine as _, engine::general_purpose::STANDARD};
pub use pkm_pairing::SessionGrant;
use pkm_pairing::{
    JOINER, PairingSecrets, Pake, PakeHost, PakeJoiner, SystemRng, WRONG_CODE, new_code,
};
use pkm_sync::{ChainOp, DeviceId, VaultId, envelope::VaultKey};
use rand_core::RngCore;
use serde::Serialize;
use sha2::{Digest, Sha256};

pub const MAILBOX_DELAY: Duration = Duration::from_millis(50);
pub const ANSWER_WAIT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SetupError {
    InvalidAddress,
    Unreachable,
    InvalidSetupCode,
    SetupUsed,
    PairingBusy,
    PairingExpired,
    NoSlot,
    WrongCode,
    Declined,
    TooMany,
    Revoked,
    RecoverRefused,
    PassphraseTaken,
    PassphraseUnsupported,
    PassphraseShort,
    Protocol,
    DeviceList,
    DeviceRemove,
    Failed,
}

impl fmt::Display for SetupError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidAddress => "The server address or join link is not valid.",
            Self::Unreachable => "The sync server could not be reached.",
            Self::InvalidSetupCode => "The setup code is not valid.",
            Self::SetupUsed => "This setup code was already used.",
            Self::PairingBusy => "This vault already has a pairing in progress.",
            Self::PairingExpired => "The pairing expired. Start a new one.",
            Self::NoSlot => "No device is waiting to pair. Ask for a new link.",
            Self::WrongCode => "The code did not match. Ask for a new code.",
            Self::Declined => "The other device declined this one.",
            Self::TooMany => "Too many pairing attempts. Try again later.",
            Self::Revoked => "This device was removed from the vault.",
            Self::RecoverRefused => {
                "The words or passphrase do not match. Check both and try again."
            }
            Self::PassphraseTaken => {
                "Another vault on this server has the same recovery passphrase. Choose a different one."
            }
            Self::PassphraseUnsupported => {
                "This sync server is too old for a recovery passphrase. Update the server, or use the 24 words only."
            }
            Self::PassphraseShort => "Use a passphrase of at least 16 characters.",
            Self::Protocol => "The server sent something this app did not understand.",
            Self::DeviceList => "The device list could not be read.",
            Self::DeviceRemove => "The device could not be removed.",
            Self::Failed => "Sync setup failed.",
        })
    }
}

impl std::error::Error for SetupError {}

#[derive(Clone, PartialEq, Eq)]
pub struct HttpRequest {
    pub method: &'static str,
    pub path: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<Vec<u8>>,
}

impl fmt::Debug for HttpRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let headers: Vec<(&str, &str)> = self
            .headers
            .iter()
            .map(|(name, value)| {
                let secret = name.eq_ignore_ascii_case("authorization")
                    || name.eq_ignore_ascii_case("x-pairing-secret");
                (
                    name.as_str(),
                    if secret { "[redacted]" } else { value.as_str() },
                )
            })
            .collect();
        f.debug_struct("HttpRequest")
            .field("method", &self.method)
            .field("path", &self.path)
            .field("headers", &headers)
            .field("body_len", &self.body.as_ref().map_or(0, Vec::len))
            .finish()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PairingOffer {
    pub slot: String,
    pub join_url: String,
    pub code: String,
    pub expires_at: u64,
}

impl PairingOffer {
    pub fn expired(&self, now: u64) -> bool {
        self.expires_at != 0 && now >= self.expires_at
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum MemberStatus {
    Waiting {
        code: String,
        join_url: String,
        expires_at: u64,
    },
    Approve {
        name: String,
        fingerprint: String,
        /// The joiner asked for a web session (web server mode).
        session: bool,
        /// The joiner's full wrapping public key (64 hex digits), so the
        /// member can wrap every epoch key for it before approving.
        public: String,
        /// The joiner's signing public key and chosen device id (docs 4.9).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signing: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        joiner_device: Option<DeviceId>,
    },
    Syncing {
        name: String,
    },
    Added {
        name: String,
    },
    Ended,
    Failed {
        code: &'static str,
        reason: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeviceInfo {
    pub device: DeviceId,
    pub name: String,
    pub revoked: bool,
}

pub struct Credentials {
    pub server: String,
    pub vault_id: VaultId,
    pub device_id: Option<DeviceId>,
    pub key: VaultKey,
    pub token: String,
    /// The lease and bootstrap of a web session; `None` for a device.
    pub session: Option<SessionGrant>,
    /// The vault owner (root) signing public key pinned from the
    /// envelope or derived at claim (docs 4.9).
    pub root_signing_public: Option<String>,
    /// The pinned key-chain trust seeded at claim/join (docs 4.9).
    pub trust: Option<pkm_sync_keys::chain_trust::PinnedTrust>,
    /// This device's own signing public key and pre-chosen device id,
    /// when the caller supplied them (durable join/claim).
    pub signing_public: Option<String>,
    pub chosen_device_id: Option<DeviceId>,
}

/// How a member approves a pending joiner.
#[derive(Clone, Debug, Default)]
pub struct ApproveOptions {
    /// A web session's lease; `None` gives the default of 8 hours. Must be
    /// `None` for a durable device.
    pub lease_seconds: Option<u64>,
    /// Only for a web session.
    pub read_only: bool,
    /// `(epoch, sealed key)` for every stored canonical epoch, sealed to the
    /// joiner's wrapping public key.
    pub wraps: Vec<(String, String)>,
    /// A web session's bootstrap JSON (vault profile and appearance), at
    /// most [`pkm_pairing::MAX_BOOTSTRAP`] bytes.
    pub bootstrap: Option<String>,
    /// The member-signed `Add` op admitting the joiner (docs 4.9).
    pub chain_add: Option<ChainOp>,
    /// The vault owner signing public key to seal for the joiner.
    pub root_signing_public: Option<String>,
    /// The pinned key-chain trust seeded at claim/join (docs 4.9).
    pub trust: Option<pkm_sync_keys::chain_trust::PinnedTrust>,
}

/// The default lease of a web session: 8 hours.
pub const DEFAULT_SESSION_SECONDS: u64 = 8 * 60 * 60;

impl fmt::Debug for Credentials {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Credentials")
            .field("server", &self.server)
            .field("vault_id", &self.vault_id)
            .field("device_id", &self.device_id)
            .field("key", &"[redacted]")
            .field("token", &"[redacted]")
            .field(
                "session",
                &self.session.as_ref().map(|grant| grant.expires_at),
            )
            .finish()
    }
}

pub enum SetupResult {
    Claimed(Credentials),
    Joined(Credentials),
    Approved { name: String },
    Refused,
    Cancelled,
    Devices(Vec<DeviceInfo>),
    Removed,
}

impl fmt::Debug for SetupResult {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Claimed(_) => f.write_str("Claimed([redacted])"),
            Self::Joined(_) => f.write_str("Joined([redacted])"),
            Self::Approved { name } => f.debug_struct("Approved").field("name", name).finish(),
            Self::Refused => f.write_str("Refused"),
            Self::Cancelled => f.write_str("Cancelled"),
            Self::Devices(devices) => f.debug_tuple("Devices").field(devices).finish(),
            Self::Removed => f.write_str("Removed"),
        }
    }
}

#[allow(clippy::large_enum_variant)]
pub enum Next {
    Request(HttpRequest),
    Wait {
        after: Duration,
        then: HttpRequest,
    },
    NeedApproval {
        name: String,
        fingerprint: String,
        session: bool,
        public: String,
        signing: Option<String>,
        joiner_device: Option<DeviceId>,
    },
    Done(SetupResult),
    Failed(SetupError),
}

impl fmt::Debug for Next {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Request(request) => f.debug_tuple("Request").field(request).finish(),
            Self::Wait { after, then } => f
                .debug_struct("Wait")
                .field("after", after)
                .field("then", then)
                .finish(),
            Self::NeedApproval {
                name,
                fingerprint,
                session,
                ..
            } => f
                .debug_struct("NeedApproval")
                .field("name", name)
                .field("fingerprint", fingerprint)
                .field("session", session)
                .finish(),
            Self::Done(result) => f.debug_tuple("Done").field(result).finish(),
            Self::Failed(error) => f.debug_tuple("Failed").field(error).finish(),
        }
    }
}

/// The third line of a joiner's confirm message that asks for a web session.
const SESSION_REQUEST: &str = "web-session";

/// The approval request body for the pending joiner.
fn approve_body(host: &Host) -> serde_json::Value {
    let mut body = serde_json::json!({"device_name": host.name, "device_public": host.public});
    if host.session {
        body["kind"] = "web-session".into();
        body["lease_seconds"] = host
            .options
            .lease_seconds
            .unwrap_or(DEFAULT_SESSION_SECONDS)
            .into();
        body["read_only"] = host.options.read_only.into();
    }
    if let Some(op) = &host.options.chain_add {
        body["chain_add"] = serde_json::to_value(op).unwrap_or(serde_json::Value::Null);
    }
    if let Some(signing) = &host.joiner_signing {
        body["signing_public"] = signing.clone().into();
    }
    if !host.options.wraps.is_empty() {
        body["wraps"] = host
            .options
            .wraps
            .iter()
            .map(|(epoch, sealed)| serde_json::json!({"epoch": epoch, "sealed": sealed}))
            .collect::<Vec<_>>()
            .into();
    }
    body
}

pub struct SetupState {
    inner: Inner,
}

enum Inner {
    Claim(Claim),
    Join(Box<Join>),
    Host(Box<Host>),
    Devices(Devices),
    Remove(Remove),
}

struct Claim {
    server: String,
    code: String,
    name: String,
    key: [u8; 32],
    recovery_public: Option<String>,
    chain: Option<Box<ChainOp>>,
    /// What a recovery passphrase shows the server, and the words it opens.
    passphrase: Option<(String, Vec<u8>)>,
    /// Kit restore instead of a first-device claim: the request goes to
    /// `/v1/recover` with the owner-signed `Add` op and no setup code.
    recover: bool,
}

struct Join {
    server: String,
    code: String,
    name: String,
    public: String,
    signing_public: Option<String>,
    chosen_device_id: Option<DeviceId>,
    slot: Option<String>,
    phase: JoinPhase,
    joiner: Option<PakeJoiner>,
    pake: Option<Pake>,
    start: Vec<u8>,
    after: u64,
    secret: Option<String>,
    /// Asks the member for a web session instead of a durable device.
    session: bool,
}

#[derive(Clone, Copy)]
enum JoinPhase {
    Discover,
    SendStart,
    WaitHost,
    SendConfirm,
    WaitEnvelope,
}

struct Host {
    vault: VaultId,
    token: String,
    key: [u8; 32],
    slot: String,
    code: String,
    phase: HostPhase,
    host: Option<PakeHost>,
    host_message: Vec<u8>,
    pake: Option<Pake>,
    name: Option<String>,
    public: Option<String>,
    joiner_signing: Option<String>,
    joiner_device: Option<DeviceId>,
    session: bool,
    options: ApproveOptions,
    new_token: Option<String>,
    envelope: Vec<u8>,
    after: u64,
    now: u64,
    expires_at: u64,
    offer: Option<PairingOffer>,
    status: MemberStatus,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum HostPhase {
    CreateSlot,
    WaitJoiner,
    SendHost,
    WaitConfirm,
    Approval,
    Approve,
    SendEnvelope,
    Cancel,
}

struct Devices {
    vault: VaultId,
    token: String,
}

struct Remove {
    vault: VaultId,
    token: String,
    device: DeviceId,
}

fn clean_base(input: &str) -> Result<String, SetupError> {
    let input = input.trim().trim_end_matches('/');
    if input.is_empty()
        || input.contains(' ')
        || input.contains('\n')
        || input.contains('\r')
        || (input.contains("://")
            && !(input.starts_with("http://") || input.starts_with("https://")))
    {
        return Err(SetupError::InvalidAddress);
    }
    let with_scheme = if input.starts_with("http://") || input.starts_with("https://") {
        input.to_owned()
    } else {
        format!("http://{input}")
    };
    if !is_secure_base(&with_scheme) {
        return Err(SetupError::InvalidAddress);
    }
    Ok(with_scheme)
}

/// Plain HTTP carries the bearer token and the setup code in the clear, so
/// it is accepted only for loopback hosts. Everything else needs HTTPS.
fn is_secure_base(url: &str) -> bool {
    if url.starts_with("https://") {
        return true;
    }
    let Some(host) = url.strip_prefix("http://") else {
        return false;
    };
    let host = host.split('/').next().unwrap_or("");
    // Strip port and userinfo; keep bracketed IPv6 whole.
    let host = if let Some(rest) = host.rsplit('@').next() {
        rest
    } else {
        host
    };
    let host = if host.starts_with('[') {
        host.split(']')
            .next()
            .unwrap_or(host)
            .trim_start_matches('[')
    } else {
        host.split(':').next().unwrap_or(host)
    };
    host.eq_ignore_ascii_case("localhost") || host == "::1" || is_ipv4_loopback(host)
}

/// Whether `host` is a numeric IPv4 loopback address (127.0.0.0/8) --
/// a hostname that merely starts with "127." is not loopback.
fn is_ipv4_loopback(host: &str) -> bool {
    let mut parts = host.split('.');
    let Some(first) = parts.next() else {
        return false;
    };
    if first != "127" {
        return false;
    }
    parts.all(|part| {
        !part.is_empty()
            && part.len() <= 3
            && part.bytes().all(|byte| byte.is_ascii_digit())
            && part.parse::<u16>().is_ok_and(|value| value <= 255)
    }) && host.matches('.').count() == 3
}

fn split_address(input: &str) -> Result<(String, Option<String>), SetupError> {
    let input = input.trim();
    if let Some((base, rest)) = input.split_once("/v1/pairing/") {
        let slot = rest.trim_matches('/');
        if slot.is_empty() || slot.contains('/') {
            return Err(SetupError::InvalidAddress);
        }
        return Ok((clean_base(base)?, Some(slot.to_owned())));
    }
    Ok((clean_base(input)?, None))
}

fn binding(slot: &str) -> [u8; 32] {
    Sha256::digest(format!("pkm-sync pairing slot {slot}").as_bytes()).into()
}

fn map_status(status: u16, not_found: SetupError) -> Option<SetupError> {
    match status {
        404 => Some(not_found),
        409 => Some(SetupError::PairingBusy),
        410 => Some(SetupError::PairingExpired),
        429 => Some(SetupError::TooMany),
        401 | 403 => Some(SetupError::Revoked),
        _ => None,
    }
}

fn json(status: u16, body: &[u8], not_found: SetupError) -> Result<serde_json::Value, SetupError> {
    if let Some(error) = map_status(status, not_found) {
        return Err(error);
    }
    if !(200..300).contains(&status) {
        return Err(SetupError::Failed);
    }
    serde_json::from_slice(body).map_err(|_| SetupError::Protocol)
}

/// Asks for the salt this server's passphrases are derived with (docs 4.12).
pub fn salt_request() -> HttpRequest {
    HttpRequest {
        method: "GET",
        path: "/v1/recover/salt".into(),
        headers: Vec::new(),
        body: None,
    }
}

pub fn read_salt(status: u16, body: &[u8]) -> Result<[u8; 32], SetupError> {
    let value = json(status, body, SetupError::PassphraseUnsupported)?;
    read_base64(&value["salt"])?
        .try_into()
        .map_err(|_| SetupError::Protocol)
}

/// Asks for the words sealed for the passphrase that gives `shown`.
pub fn box_request(shown: &str) -> HttpRequest {
    HttpRequest {
        method: "POST",
        path: "/v1/recover/passphrase".into(),
        headers: Vec::new(),
        body: serde_json::to_vec(&serde_json::json!({ "shown": shown })).ok(),
    }
}

pub fn read_box(status: u16, body: &[u8]) -> Result<Vec<u8>, SetupError> {
    read_base64(&json(status, body, SetupError::RecoverRefused)?["sealed"])
}

fn read_base64(value: &serde_json::Value) -> Result<Vec<u8>, SetupError> {
    value
        .as_str()
        .and_then(|text| STANDARD.decode(text).ok())
        .ok_or(SetupError::Protocol)
}

fn mailbox_message(frame: &[u8]) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!({"data": STANDARD.encode(frame)})).unwrap_or_default()
}

fn parse_message(value: &serde_json::Value) -> Result<(u64, Vec<u8>), SetupError> {
    let frame = value["messages"]
        .as_array()
        .and_then(|messages| messages.first())
        .ok_or(SetupError::Protocol)?;
    let data = frame["data"].as_str().ok_or(SetupError::Protocol)?;
    let seq = frame["seq"].as_u64().unwrap_or(0);
    let frame = STANDARD.decode(data).map_err(|_| SetupError::Protocol)?;
    Ok((seq, frame))
}

impl SetupState {
    /// Claims a vault with a signed genesis op (docs 4.9): `chain` is
    /// the `Create` op signed by the owner key over this device's
    /// signing and wrapping keys. Every vault has a chain from setup
    /// on; there is no chain-less claim.
    pub fn claim(
        server: &str,
        setup_code: &str,
        name: &str,
        key: [u8; 32],
        recovery_public: Option<String>,
        chain: ChainOp,
    ) -> Result<Self, SetupError> {
        let code = setup_code.trim();
        if code.is_empty() {
            return Err(SetupError::InvalidSetupCode);
        }
        if let Some(public) = &recovery_public
            && (public.len() != 64 || !public.bytes().all(|byte| byte.is_ascii_hexdigit()))
        {
            return Err(SetupError::Protocol);
        }
        Ok(Self {
            inner: Inner::Claim(Claim {
                server: clean_base(server)?,
                code: code.to_owned(),
                name: name.to_owned(),
                key,
                recovery_public,
                chain: Some(Box::new(chain)),
                passphrase: None,
                recover: false,
            }),
        })
    }

    /// Lets a passphrase open the claimed vault as well as the words
    /// (docs 4.12): `shown` finds the box on the server, `sealed` is the box.
    pub fn with_passphrase(mut self, shown: String, sealed: Vec<u8>) -> Self {
        if let Inner::Claim(claim) = &mut self.inner {
            claim.passphrase = Some((shown, sealed));
        }
        self
    }

    /// Restores an existing vault from its recovery kit (docs 4.9):
    /// `chain` is the owner-signed `Add` op for this device, and
    /// `recovery_public` names the vault. A kit that derives different
    /// material matches no vault and is refused with
    /// [`SetupError::RecoverRefused`]; nothing is admitted either way
    /// until the server accepts the owner signature.
    pub fn recover(
        server: &str,
        name: &str,
        key: [u8; 32],
        recovery_public: String,
        chain: ChainOp,
    ) -> Result<Self, SetupError> {
        if recovery_public.len() != 64
            || !recovery_public.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(SetupError::RecoverRefused);
        }
        Ok(Self {
            inner: Inner::Claim(Claim {
                server: clean_base(server)?,
                code: String::new(),
                name: name.to_owned(),
                key,
                recovery_public: Some(recovery_public),
                chain: Some(Box::new(chain)),
                passphrase: None,
                recover: true,
            }),
        })
    }

    pub fn join(input: &str, code: &str, name: &str) -> Result<Self, SetupError> {
        Self::join_with_rng(input, code, name, &mut SystemRng)
    }

    pub fn join_with_rng(
        input: &str,
        code: &str,
        name: &str,
        rng: &mut (impl RngCore + rand_core::CryptoRng),
    ) -> Result<Self, SetupError> {
        let public = random_public(rng);
        Self::join_with_public_rng(input, code, name, public, rng)
    }

    /// Joins with the caller's advertised 32-byte public value, such as an
    /// X25519 wrapping public key. The caller keeps the private half.
    pub fn join_with_public(
        input: &str,
        code: &str,
        name: &str,
        public: String,
    ) -> Result<Self, SetupError> {
        Self::join_with_public_rng(input, code, name, public, &mut SystemRng)
    }

    pub fn join_with_public_rng(
        input: &str,
        code: &str,
        name: &str,
        public: String,
        rng: &mut (impl RngCore + rand_core::CryptoRng),
    ) -> Result<Self, SetupError> {
        if public.len() != 64 || !public.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(SetupError::Protocol);
        }
        let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        if code.len() != 6 || !code.chars().all(|c| c.is_ascii_digit()) {
            return Err(SetupError::WrongCode);
        }
        let (server, slot) = split_address(input)?;
        let (joiner, start) = match slot {
            Some(_) => {
                let (joiner, start) =
                    PakeJoiner::start_with_rng(&code, binding(slot.as_deref().unwrap_or("")), rng);
                (Some(joiner), start)
            }
            None => (None, Vec::new()),
        };
        let phase = if slot.is_some() {
            JoinPhase::SendStart
        } else {
            JoinPhase::Discover
        };
        Ok(Self {
            inner: Inner::Join(Box::new(Join {
                server,
                code,
                name: name.to_owned(),
                public,
                signing_public: None,
                chosen_device_id: None,
                slot,
                phase,
                joiner,
                pake: None,
                start,
                after: 0,
                secret: None,
                session: false,
            })),
        })
    }

    /// Joins a chained vault (docs 4.9): announces this device's signing
    /// public key and pre-chosen device id in the confirm body. The
    /// server device id will be this chosen id.
    pub fn join_chained(
        input: &str,
        code: &str,
        name: &str,
        wrapping_public: String,
        signing_public: String,
        device_id: DeviceId,
    ) -> Result<Self, SetupError> {
        if signing_public.len() != 64
            || !signing_public.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(SetupError::Protocol);
        }
        let mut state = Self::join_with_public(input, code, name, wrapping_public)?;
        if let Inner::Join(join) = &mut state.inner {
            join.signing_public = Some(signing_public);
            join.chosen_device_id = Some(device_id);
        }
        Ok(state)
    }

    /// Joins as a web session (web server mode): the member sees the request
    /// as a session and approves it with a lease; the envelope then carries
    /// a [`SessionGrant`].
    pub fn join_session(
        input: &str,
        code: &str,
        name: &str,
        public: String,
        signing_public: String,
    ) -> Result<Self, SetupError> {
        if signing_public.len() != 64
            || !signing_public.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(SetupError::Protocol);
        }
        let mut state = Self::join_with_public(input, code, name, public)?;
        if let Inner::Join(join) = &mut state.inner {
            join.session = true;
            join.signing_public = Some(signing_public);
        }
        Ok(state)
    }

    pub fn add(
        server: &str,
        vault: VaultId,
        token: &str,
        key: [u8; 32],
        now: u64,
        rng: &mut (impl RngCore + rand_core::CryptoRng),
    ) -> Result<Self, SetupError> {
        let _ = clean_base(server)?;
        let _ = rng;
        let code = new_code();
        Ok(Self {
            inner: Inner::Host(Box::new(Host {
                vault,
                token: token.to_owned(),
                key,
                slot: String::new(),
                code: code.clone(),
                phase: HostPhase::CreateSlot,
                host: None,
                host_message: Vec::new(),
                pake: None,
                name: None,
                public: None,
                joiner_signing: None,
                joiner_device: None,
                session: false,
                options: ApproveOptions::default(),
                new_token: None,
                envelope: Vec::new(),
                after: 0,
                now,
                expires_at: 0,
                offer: None,
                status: MemberStatus::Waiting {
                    code,
                    join_url: String::new(),
                    expires_at: 0,
                },
            })),
        })
    }

    pub fn devices(server: &str, vault: VaultId, token: &str) -> Result<Self, SetupError> {
        let _ = clean_base(server)?;
        Ok(Self {
            inner: Inner::Devices(Devices {
                vault,
                token: token.to_owned(),
            }),
        })
    }

    pub fn remove(
        server: &str,
        vault: VaultId,
        token: &str,
        device: DeviceId,
    ) -> Result<Self, SetupError> {
        let _ = clean_base(server)?;
        Ok(Self {
            inner: Inner::Remove(Remove {
                vault,
                token: token.to_owned(),
                device,
            }),
        })
    }

    pub fn offer(&self) -> Option<PairingOffer> {
        let Inner::Host(host) = &self.inner else {
            return None;
        };
        host.offer.clone()
    }

    pub fn status(&self) -> Option<MemberStatus> {
        let Inner::Host(host) = &self.inner else {
            return None;
        };
        Some(host.status.clone())
    }

    /// Injects the current time and fails a host offer whose server expiry
    /// has passed. Drivers call this before each request.
    pub fn tick(&mut self, now: u64) -> Option<Next> {
        let Inner::Host(host) = &mut self.inner else {
            return None;
        };
        host.now = now;
        if host.offer.as_ref().is_some_and(|offer| offer.expired(now)) {
            host.status = MemberStatus::Failed {
                code: "pairing_expired",
                reason: SetupError::PairingExpired.to_string(),
            };
            return Some(Next::Failed(SetupError::PairingExpired));
        }
        None
    }

    /// Cancels a host offer. The driver sends the returned DELETE; a success
    /// becomes `SetupResult::Cancelled`.
    pub fn cancel(&mut self) -> Result<(), SetupError> {
        let Inner::Host(host) = &mut self.inner else {
            return Err(SetupError::Protocol);
        };
        if host.slot.is_empty() {
            host.status = MemberStatus::Ended;
            return Ok(());
        }
        host.phase = HostPhase::Cancel;
        host.status = MemberStatus::Ended;
        Ok(())
    }

    pub fn approve(&mut self, approve: bool) -> Result<(), SetupError> {
        self.approve_with(approve, ApproveOptions::default())
    }

    /// Approves (or refuses) with options: a web session's lease, read-only
    /// flag, and bootstrap, and the epoch wraps for the joiner. A session
    /// request is always approved as a session and a device request as a
    /// device; the member cannot turn one into the other.
    pub fn approve_with(
        &mut self,
        approve: bool,
        options: ApproveOptions,
    ) -> Result<(), SetupError> {
        let Inner::Host(host) = &mut self.inner else {
            return Err(SetupError::Protocol);
        };
        if !matches!(host.phase, HostPhase::Approval) {
            return Err(SetupError::Protocol);
        }
        if approve {
            let lease_ok = options
                .lease_seconds
                .is_none_or(|lease| (1..=DEFAULT_SESSION_SECONDS).contains(&lease));
            let session_only =
                options.lease_seconds.is_some() || options.read_only || options.bootstrap.is_some();
            if !lease_ok
                || (!host.session && session_only)
                || options
                    .bootstrap
                    .as_ref()
                    .is_some_and(|text| text.len() > pkm_pairing::MAX_BOOTSTRAP)
            {
                return Err(SetupError::Protocol);
            }
            host.options = options;
        }
        host.phase = if approve {
            host.status = MemberStatus::Syncing {
                name: host.name.clone().unwrap_or_default(),
            };
            HostPhase::Approve
        } else {
            host.status = MemberStatus::Ended;
            HostPhase::Cancel
        };
        Ok(())
    }

    pub fn build_request(&self) -> Result<HttpRequest, SetupError> {
        if let Inner::Host(host) = &self.inner
            && host.phase != HostPhase::CreateSlot
            && host.expires_at != 0
            && host.now >= host.expires_at
        {
            return Err(SetupError::PairingExpired);
        }
        match &self.inner {
            Inner::Claim(claim) => {
                if claim.recover {
                    Ok(HttpRequest {
                        method: "POST", path: "/v1/recover".into(), headers: Vec::new(),
                        body: Some(serde_json::to_vec(&serde_json::json!({"device_name": claim.name, "recovery_public": claim.recovery_public, "chain": claim.chain})).map_err(|_| SetupError::Protocol)?),
                    })
                } else {
                    let mut body = serde_json::json!({"setup_code": claim.code, "device_name": claim.name, "recovery_public": claim.recovery_public, "chain": claim.chain});
                    if let Some((shown, sealed)) = &claim.passphrase {
                        body["passphrase"] =
                            serde_json::json!({"shown": shown, "sealed": STANDARD.encode(sealed)});
                    }
                    Ok(HttpRequest {
                        method: "POST",
                        path: "/v1/setup".into(),
                        headers: Vec::new(),
                        body: Some(serde_json::to_vec(&body).map_err(|_| SetupError::Protocol)?),
                    })
                }
            }
            Inner::Join(join) => match join.phase {
                JoinPhase::Discover => Ok(HttpRequest {
                    method: "GET",
                    path: "/v1/pairing".into(),
                    headers: Vec::new(),
                    body: None,
                }),
                JoinPhase::SendStart => {
                    let slot = join.slot.as_deref().ok_or(SetupError::Protocol)?;
                    Ok(HttpRequest {
                        method: "POST",
                        path: format!("/v1/pairing/{slot}/messages"),
                        headers: join
                            .secret
                            .as_ref()
                            .map(|s| vec![("X-Pairing-Secret".into(), s.clone())])
                            .unwrap_or_default(),
                        body: Some(mailbox_message(&join.start)),
                    })
                }
                JoinPhase::WaitHost | JoinPhase::WaitEnvelope => {
                    let slot = join.slot.as_deref().ok_or(SetupError::Protocol)?;
                    Ok(HttpRequest {
                        method: "GET",
                        path: format!("/v1/pairing/{slot}/messages?after={}", join.after),
                        headers: join
                            .secret
                            .as_ref()
                            .map(|s| vec![("X-Pairing-Secret".into(), s.clone())])
                            .unwrap_or_default(),
                        body: None,
                    })
                }
                JoinPhase::SendConfirm => {
                    let slot = join.slot.as_deref().ok_or(SetupError::Protocol)?;
                    let pake = join.pake.as_ref().ok_or(SetupError::Protocol)?;
                    let mut body = format!("{}\n{}", join.public, join.name);
                    if let Some(signing) = &join.signing_public {
                        body.push_str(&format!("\n{signing}"));
                        if let Some(device) = join.chosen_device_id {
                            body.push_str(&format!("\n{device}"));
                        }
                    }
                    if join.session {
                        body.push_str(&format!("\n{SESSION_REQUEST}"));
                    }
                    Ok(HttpRequest {
                        method: "POST",
                        path: format!("/v1/pairing/{slot}/messages"),
                        headers: join
                            .secret
                            .as_ref()
                            .map(|s| vec![("X-Pairing-Secret".into(), s.clone())])
                            .unwrap_or_default(),
                        body: Some(mailbox_message(&pake.seal(JOINER, body.as_bytes()))),
                    })
                }
            },
            Inner::Host(host) => match host.phase {
                HostPhase::CreateSlot => Ok(HttpRequest {
                    method: "POST",
                    path: format!("/v1/vaults/{}/pairing", host.vault),
                    headers: vec![("Authorization".into(), format!("Bearer {}", host.token))],
                    body: Some(b"{}".to_vec()),
                }),
                HostPhase::WaitJoiner | HostPhase::WaitConfirm => Ok(HttpRequest {
                    method: "GET",
                    path: format!("/v1/pairing/{}/messages?after={}", host.slot, host.after),
                    headers: vec![("Authorization".into(), format!("Bearer {}", host.token))],
                    body: None,
                }),
                HostPhase::SendHost => Ok(HttpRequest {
                    method: "POST",
                    path: format!("/v1/pairing/{}/messages", host.slot),
                    headers: vec![("Authorization".into(), format!("Bearer {}", host.token))],
                    body: Some(mailbox_message(&host.host_message)),
                }),
                HostPhase::Approve => Ok(HttpRequest {
                    method: "POST",
                    path: format!("/v1/pairing/{}/approve", host.slot),
                    headers: vec![("Authorization".into(), format!("Bearer {}", host.token))],
                    body: Some(
                        serde_json::to_vec(&approve_body(host))
                            .map_err(|_| SetupError::Protocol)?,
                    ),
                }),
                HostPhase::SendEnvelope => Ok(HttpRequest {
                    method: "POST",
                    path: format!("/v1/pairing/{}/messages", host.slot),
                    headers: vec![("Authorization".into(), format!("Bearer {}", host.token))],
                    body: Some(mailbox_message(&host.envelope)),
                }),
                HostPhase::Cancel => Ok(HttpRequest {
                    method: "DELETE",
                    path: format!("/v1/pairing/{}", host.slot),
                    headers: vec![("Authorization".into(), format!("Bearer {}", host.token))],
                    body: None,
                }),
                HostPhase::Approval => Err(SetupError::Protocol),
            },
            Inner::Devices(devices) => Ok(HttpRequest {
                method: "GET",
                path: format!("/v1/vaults/{}/devices", devices.vault),
                headers: vec![("Authorization".into(), format!("Bearer {}", devices.token))],
                body: None,
            }),
            Inner::Remove(remove) => Ok(HttpRequest {
                method: "DELETE",
                path: format!("/v1/vaults/{}/devices/{}", remove.vault, remove.device),
                headers: vec![("Authorization".into(), format!("Bearer {}", remove.token))],
                body: None,
            }),
        }
    }

    pub fn handle_response(
        &mut self,
        status: u16,
        _headers: &[(String, String)],
        body: &[u8],
    ) -> Next {
        match &mut self.inner {
            Inner::Claim(claim) => {
                let not_found = if claim.recover {
                    SetupError::RecoverRefused
                } else {
                    SetupError::InvalidSetupCode
                };
                // The only conflict a claim can meet.
                if status == 409 && claim.passphrase.is_some() {
                    return Next::Failed(SetupError::PassphraseTaken);
                }
                match json(status, body, not_found) {
                    Ok(value) => match parse_credentials(&claim.server, &value, claim.key) {
                        Ok(mut credentials) => {
                            // A claim pins its genesis; a restore seeds
                            // trust from the kit's root instead (the host
                            // completes the member set from the chain).
                            if !claim.recover
                                && let Some(genesis) = &claim.chain
                            {
                                let gid = genesis.id();
                                let bytes = pkm_sync::chain::decode_hex_32(&gid).unwrap_or([0; 32]);
                                credentials.trust =
                                    Some(pkm_sync_keys::chain_trust::PinnedTrust::new(
                                        genesis.signer.clone(),
                                        bytes,
                                    ));
                            }
                            Next::Done(SetupResult::Claimed(credentials))
                        }
                        Err(error) => Next::Failed(error),
                    },
                    Err(error) => Next::Failed(error),
                }
            }
            Inner::Join(_join) => self.handle_join(status, body),
            Inner::Host(_host) => self.handle_host(status, body),
            Inner::Devices(_devices) => match json(status, body, SetupError::Revoked) {
                Ok(value) => match parse_devices(&value) {
                    Ok(list) => Next::Done(SetupResult::Devices(list)),
                    Err(error) => Next::Failed(error),
                },
                Err(error) => Next::Failed(if error == SetupError::Revoked {
                    error
                } else {
                    SetupError::DeviceList
                }),
            },
            Inner::Remove(_) => {
                if (200..300).contains(&status) {
                    Next::Done(SetupResult::Removed)
                } else {
                    Next::Failed(SetupError::DeviceRemove)
                }
            }
        }
    }

    fn handle_join(&mut self, status: u16, body: &[u8]) -> Next {
        let Inner::Join(join) = &mut self.inner else {
            return Next::Failed(SetupError::Protocol);
        };
        match join.phase {
            JoinPhase::Discover => match json(status, body, SetupError::NoSlot) {
                Ok(value) => match value["slot"].as_str() {
                    Some(slot) => {
                        join.slot = Some(slot.to_owned());
                        join.phase = JoinPhase::SendStart;
                        let (machine, message) =
                            PakeJoiner::start_with_rng(&join.code, binding(slot), &mut SystemRng);
                        join.joiner = Some(machine);
                        join.start = message;
                        Next::Request(self.build_request().unwrap_or_else(|_| empty_request()))
                    }
                    None => Next::Failed(SetupError::Protocol),
                },
                Err(error) => Next::Failed(error),
            },
            JoinPhase::SendStart => match json(status, body, SetupError::PairingExpired) {
                Ok(value) => {
                    join.secret = value["joiner_secret"].as_str().map(str::to_owned);
                    join.phase = JoinPhase::WaitHost;
                    let request = self.build_request().unwrap_or_else(|_| empty_request());
                    Next::Wait {
                        after: MAILBOX_DELAY,
                        then: request,
                    }
                }
                Err(error) => Next::Failed(error),
            },
            JoinPhase::WaitHost => match json(status, body, SetupError::PairingExpired) {
                Ok(value) => match parse_message(&value) {
                    Ok((seq, frame)) => {
                        join.after = seq;
                        if frame == WRONG_CODE {
                            return Next::Failed(SetupError::WrongCode);
                        }
                        let Some(machine) = join.joiner.take() else {
                            return Next::Failed(SetupError::Protocol);
                        };
                        match machine.step(&frame) {
                            Ok(pake) => {
                                join.pake = Some(pake);
                                join.phase = JoinPhase::SendConfirm;
                                Next::Request(
                                    self.build_request().unwrap_or_else(|_| empty_request()),
                                )
                            }
                            Err(_) => Next::Failed(SetupError::WrongCode),
                        }
                    }
                    Err(_) => {
                        let request = self.build_request().unwrap_or_else(|_| empty_request());
                        Next::Wait {
                            after: MAILBOX_DELAY,
                            then: request,
                        }
                    }
                },
                Err(error) => Next::Failed(error),
            },
            JoinPhase::SendConfirm => match json(status, body, SetupError::PairingExpired) {
                Ok(_) => {
                    join.phase = JoinPhase::WaitEnvelope;
                    let request = self.build_request().unwrap_or_else(|_| empty_request());
                    Next::Wait {
                        after: MAILBOX_DELAY,
                        then: request,
                    }
                }
                Err(error) => Next::Failed(error),
            },
            JoinPhase::WaitEnvelope => match json(status, body, SetupError::PairingExpired) {
                Ok(value) => match parse_message(&value) {
                    Ok((seq, sealed)) => {
                        join.after = seq;
                        if sealed == WRONG_CODE {
                            return Next::Failed(SetupError::WrongCode);
                        }
                        let Some(pake) = join.pake.as_ref() else {
                            return Next::Failed(SetupError::Protocol);
                        };
                        match pake.open_secrets(&sealed) {
                            Ok(secrets) => {
                                let Ok(vault_id) = secrets.vault_id.parse() else {
                                    return Next::Failed(SetupError::Protocol);
                                };
                                // A session must get a lease, and a device must not.
                                if join.session != secrets.session.is_some() {
                                    return Next::Failed(SetupError::Protocol);
                                }
                                let device_id = match &secrets.session {
                                    Some(grant) => match grant.device_id.parse() {
                                        Ok(id) => Some(id),
                                        Err(_) => return Next::Failed(SetupError::Protocol),
                                    },
                                    None => None,
                                };
                                Next::Done(SetupResult::Joined(Credentials {
                                    server: join.server.clone(),
                                    vault_id,
                                    device_id: device_id.or(join.chosen_device_id),
                                    key: VaultKey::from_bytes(secrets.server_content_key),
                                    token: secrets.device_token,
                                    session: secrets.session.clone(),
                                    root_signing_public: secrets.root_signing_public.clone(),
                                    trust: secrets.root_signing_public.clone().map(
                                        pkm_sync_keys::chain_trust::PinnedTrust::new_from_root,
                                    ),
                                    signing_public: join.signing_public.clone(),
                                    chosen_device_id: join.chosen_device_id,
                                }))
                            }
                            Err(_) => Next::Failed(SetupError::Protocol),
                        }
                    }
                    Err(_) => {
                        let request = self.build_request().unwrap_or_else(|_| empty_request());
                        Next::Wait {
                            after: MAILBOX_DELAY,
                            then: request,
                        }
                    }
                },
                Err(error) => Next::Failed(error),
            },
        }
    }

    fn handle_host(&mut self, status: u16, body: &[u8]) -> Next {
        let Inner::Host(host) = &mut self.inner else {
            return Next::Failed(SetupError::Protocol);
        };
        match host.phase {
            HostPhase::CreateSlot => match json(status, body, SetupError::PairingExpired) {
                Ok(value) => {
                    host.slot = value["slot"].as_str().unwrap_or_default().to_owned();
                    host.expires_at = value["expires_at"].as_u64().unwrap_or(0);
                    let offer = PairingOffer {
                        slot: host.slot.clone(),
                        join_url: value["join_url"].as_str().unwrap_or_default().to_owned(),
                        code: host.code.clone(),
                        expires_at: host.expires_at,
                    };
                    host.status = MemberStatus::Waiting {
                        code: offer.code.clone(),
                        join_url: offer.join_url.clone(),
                        expires_at: offer.expires_at,
                    };
                    host.offer = Some(offer);
                    let (machine, message) = PakeHost::start(&host.code, binding(&host.slot));
                    host.host = Some(machine);
                    host.host_message = message;
                    host.phase = HostPhase::WaitJoiner;
                    let request = self.build_request().unwrap_or_else(|_| empty_request());
                    Next::Wait {
                        after: MAILBOX_DELAY,
                        then: request,
                    }
                }
                Err(error) => Next::Failed(error),
            },
            HostPhase::WaitJoiner => match json(status, body, SetupError::PairingExpired) {
                Ok(value) => match parse_message(&value) {
                    Ok((seq, frame)) => {
                        host.after = seq;
                        let Some(machine) = host.host.take() else {
                            return Next::Failed(SetupError::Protocol);
                        };
                        match machine.step(&frame) {
                            Ok(pake) => {
                                host.pake = Some(pake);
                                host.phase = HostPhase::SendHost;
                                Next::Request(
                                    self.build_request().unwrap_or_else(|_| empty_request()),
                                )
                            }
                            Err(_) => Next::Failed(SetupError::WrongCode),
                        }
                    }
                    Err(_) => {
                        let request = self.build_request().unwrap_or_else(|_| empty_request());
                        Next::Wait {
                            after: MAILBOX_DELAY,
                            then: request,
                        }
                    }
                },
                Err(error) => Next::Failed(error),
            },
            HostPhase::SendHost => {
                if (200..300).contains(&status) {
                    host.phase = HostPhase::WaitConfirm;
                    let request = self.build_request().unwrap_or_else(|_| empty_request());
                    Next::Wait {
                        after: MAILBOX_DELAY,
                        then: request,
                    }
                } else {
                    Next::Failed(SetupError::Failed)
                }
            }
            HostPhase::WaitConfirm => match json(status, body, SetupError::PairingExpired) {
                Ok(value) => match parse_message(&value) {
                    Ok((seq, frame)) => {
                        host.after = seq;
                        let Some(pake) = host.pake.as_ref() else {
                            return Next::Failed(SetupError::Protocol);
                        };
                        let body = match pake.open(JOINER, &frame) {
                            Ok(body) => body,
                            Err(_) => return Next::Failed(SetupError::WrongCode),
                        };
                        let text = String::from_utf8_lossy(body);
                        let Some((public, rest)) = text.split_once('\n') else {
                            return Next::Failed(SetupError::Protocol);
                        };
                        let lines: Vec<&str> = rest.split('\n').collect();
                        let mut idx = 0;
                        let name = lines.first().copied().unwrap_or_default();
                        idx += 1;
                        let mut session = false;
                        let mut joiner_signing: Option<String> = None;
                        let mut joiner_device: Option<DeviceId> = None;
                        while idx < lines.len() {
                            let line = lines[idx];
                            if line == SESSION_REQUEST {
                                session = true;
                            } else if line.len() == 64
                                && line.bytes().all(|byte| byte.is_ascii_hexdigit())
                                && joiner_signing.is_none()
                            {
                                joiner_signing = Some(line.to_owned());
                            } else if line.len() == 32
                                && line.bytes().all(|byte| byte.is_ascii_hexdigit())
                                && joiner_device.is_none()
                            {
                                joiner_device = line.parse().ok();
                            } else {
                                return Next::Failed(SetupError::Protocol);
                            }
                            idx += 1;
                        }
                        host.joiner_signing = joiner_signing;
                        host.joiner_device = joiner_device;
                        host.public = Some(public.to_owned());
                        host.name = Some(name.to_owned());
                        host.session = session;
                        host.phase = HostPhase::Approval;
                        host.status = MemberStatus::Approve {
                            name: name.to_owned(),
                            fingerprint: public.chars().take(16).collect(),
                            session,
                            public: public.to_owned(),
                            signing: host.joiner_signing.clone(),
                            joiner_device: host.joiner_device,
                        };
                        Next::NeedApproval {
                            name: name.to_owned(),
                            fingerprint: public.chars().take(16).collect(),
                            session,
                            public: public.to_owned(),
                            signing: host.joiner_signing.clone(),
                            joiner_device: host.joiner_device,
                        }
                    }
                    Err(_) => {
                        let request = self.build_request().unwrap_or_else(|_| empty_request());
                        Next::Wait {
                            after: MAILBOX_DELAY,
                            then: request,
                        }
                    }
                },
                Err(error) => Next::Failed(error),
            },
            HostPhase::Approve => match json(status, body, SetupError::PairingExpired) {
                Ok(value) => {
                    host.new_token = value["token"].as_str().map(str::to_owned);
                    let Some(token) = host.new_token.clone() else {
                        return Next::Failed(SetupError::Protocol);
                    };
                    let Some(pake) = host.pake.as_ref() else {
                        return Next::Failed(SetupError::Protocol);
                    };
                    let session = if host.session {
                        let (Some(device_id), Some(expires_at)) =
                            (value["device_id"].as_str(), value["expires_at"].as_u64())
                        else {
                            return Next::Failed(SetupError::Protocol);
                        };
                        Some(SessionGrant {
                            device_id: device_id.to_owned(),
                            expires_at,
                            read_only: host.options.read_only,
                            bootstrap: host.options.bootstrap.clone(),
                        })
                    } else {
                        None
                    };
                    let secrets = PairingSecrets {
                        vault_id: host.vault.to_string(),
                        server_content_key: host.key,
                        device_token: token,
                        session: session.clone(),
                        root_signing_public: host.options.root_signing_public.clone(),
                    };
                    host.envelope = match pake.seal_secrets(&secrets) {
                        Ok(envelope) => envelope,
                        Err(_) => return Next::Failed(SetupError::Protocol),
                    };
                    host.phase = HostPhase::SendEnvelope;
                    Next::Request(self.build_request().unwrap_or_else(|_| empty_request()))
                }
                Err(error) => Next::Failed(error),
            },
            HostPhase::SendEnvelope => {
                if (200..300).contains(&status) {
                    let name = host.name.clone().unwrap_or_default();
                    host.status = MemberStatus::Added { name: name.clone() };
                    Next::Done(SetupResult::Approved { name })
                } else {
                    Next::Failed(SetupError::Failed)
                }
            }
            HostPhase::Cancel => {
                host.status = MemberStatus::Ended;
                Next::Done(SetupResult::Cancelled)
            }
            HostPhase::Approval => Next::Failed(SetupError::Protocol),
        }
    }
}

fn empty_request() -> HttpRequest {
    HttpRequest {
        method: "GET",
        path: "/".into(),
        headers: Vec::new(),
        body: None,
    }
}

fn random_public(rng: &mut impl RngCore) -> String {
    let mut public = [0u8; 32];
    rng.fill_bytes(&mut public);
    public.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn parse_credentials(
    server: &str,
    value: &serde_json::Value,
    key: [u8; 32],
) -> Result<Credentials, SetupError> {
    let vault = value["vault_id"].as_str().ok_or(SetupError::Protocol)?;
    let vault_id = vault.parse().map_err(|_| SetupError::Protocol)?;
    let token = value["token"]
        .as_str()
        .ok_or(SetupError::Protocol)?
        .to_owned();
    let device_id = value["device_id"].as_str().and_then(|id| id.parse().ok());
    Ok(Credentials {
        server: server.to_owned(),
        vault_id,
        device_id,
        key: VaultKey::from_bytes(key),
        token,
        session: None,
        root_signing_public: value["owner_signing_public"].as_str().map(str::to_owned),
        trust: None,
        signing_public: None,
        chosen_device_id: None,
    })
}

fn parse_devices(value: &serde_json::Value) -> Result<Vec<DeviceInfo>, SetupError> {
    value["devices"]
        .as_array()
        .ok_or(SetupError::DeviceList)?
        .iter()
        .map(|item| {
            Ok(DeviceInfo {
                device: item["device"]
                    .as_str()
                    .ok_or(SetupError::DeviceList)?
                    .parse()
                    .map_err(|_| SetupError::DeviceList)?,
                name: item["name"]
                    .as_str()
                    .ok_or(SetupError::DeviceList)?
                    .to_owned(),
                revoked: item["revoked"].as_bool().unwrap_or(false),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand_core::RngCore;

    #[test]
    fn error_status_mapping_is_plain() {
        let request = HttpRequest {
            method: "POST",
            path: "/x".into(),
            headers: vec![("Authorization".into(), "Bearer marker-token".into())],
            body: None,
        };
        assert!(!format!("{request:?}").contains("marker-token"));
        assert!(!format!("{request:?}").contains("marker-key"));
        for (error, status) in [
            (SetupError::NoSlot, 404),
            (SetupError::PairingBusy, 409),
            (SetupError::PairingExpired, 410),
            (SetupError::TooMany, 429),
            (SetupError::Revoked, 401),
        ] {
            assert_eq!(map_status(status, SetupError::NoSlot), Some(error));
            assert!(!error.to_string().contains("marker"));
        }
    }

    fn dummy_genesis() -> ChainOp {
        ChainOp {
            parents: Vec::new(),
            change: pkm_sync::ChainChange::Create {
                root: "11".repeat(32),
                device: "22".repeat(16).parse().unwrap(),
                signing: "33".repeat(32),
                wrapping: "44".repeat(32),
            },
            signer: "11".repeat(32),
            signature: STANDARD.encode([9u8; 64]),
        }
    }

    #[test]
    fn a_marker_secret_is_absent_from_debug_errors_and_requests() {
        let mut state = SetupState::claim(
            "http://127.0.0.1:1",
            "marker-secret-code",
            "Desk",
            [7; 32],
            None,
            dummy_genesis(),
        )
        .unwrap();
        let request = state.build_request().unwrap();
        let debug = format!("{request:?}");
        assert!(!debug.contains("marker-secret-code"));
        assert!(!debug.contains("2d2d2d2d"));
        assert!(debug.contains("[redacted]") || !debug.contains("Authorization"));
        let result = state.handle_response(500, &[], b"");
        assert!(matches!(result, Next::Failed(SetupError::Failed)));
        assert!(!format!("{result:?}").contains("marker-secret-code"));
    }

    struct FixedRng(u64);
    impl RngCore for FixedRng {
        fn next_u32(&mut self) -> u32 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1);
            self.0 as u32
        }
        fn next_u64(&mut self) -> u64 {
            ((self.next_u32() as u64) << 32) | self.next_u32() as u64
        }
        fn fill_bytes(&mut self, dest: &mut [u8]) {
            for byte in dest {
                *byte = self.next_u32() as u8;
            }
        }
        fn try_fill_bytes(&mut self, dest: &mut [u8]) -> Result<(), rand_core::Error> {
            self.fill_bytes(dest);
            Ok(())
        }
    }
    impl rand_core::CryptoRng for FixedRng {}

    fn frame(request: &HttpRequest) -> Vec<u8> {
        let value: serde_json::Value =
            serde_json::from_slice(request.body.as_ref().unwrap()).unwrap();
        STANDARD.decode(value["data"].as_str().unwrap()).unwrap()
    }

    fn mailbox(frame: &[u8]) -> Vec<u8> {
        serde_json::to_vec(
            &serde_json::json!({"messages":[{"seq":1,"data":STANDARD.encode(frame)}]}),
        )
        .unwrap()
    }

    #[test]
    fn a_full_claim_join_add_and_remove_transcript() {
        let key = [7u8; 32];
        let vault: VaultId = "11111111111111111111111111111111".parse().unwrap();

        let mut claim = SetupState::claim(
            "https://server",
            "setup-code",
            "Desk",
            key,
            None,
            dummy_genesis(),
        )
        .unwrap();
        assert_eq!(claim.build_request().unwrap().path, "/v1/setup");
        let claimed = claim.handle_response(200, &[], br#"{"vault_id":"11111111111111111111111111111111","device_id":"22222222222222222222222222222222","token":"claim-token"}"#);
        assert!(
            matches!(claimed, Next::Done(SetupResult::Claimed(_))),
            "{claimed:?}"
        );

        let mut join = SetupState::join_with_rng(
            "https://server/v1/pairing/slot-a",
            "123456",
            "Phone",
            &mut FixedRng(1),
        )
        .unwrap();
        let start_request = join.build_request().unwrap();
        let start_frame = frame(&start_request);
        let (host_machine, host_message) = PakeHost::start("123456", binding("slot-a"));
        let host_pake = host_machine.step(&start_frame).unwrap();
        let next = join.handle_response(200, &[], br#"{"joiner_secret":"join-secret"}"#);
        assert!(matches!(next, Next::Wait { .. }), "{next:?}");
        let next = join.handle_response(200, &[], &mailbox(&host_message));
        assert!(matches!(next, Next::Request(_)), "{next:?}");
        let confirm_frame = frame(match &next {
            Next::Request(request) => request,
            _ => unreachable!(),
        });
        assert!(host_pake.open(JOINER, &confirm_frame).is_ok());
        let secrets = PairingSecrets {
            vault_id: vault.to_string(),
            server_content_key: [9; 32],
            device_token: "joined-token".into(),
            root_signing_public: None,
            session: None,
        };
        let sealed = host_pake.seal_secrets(&secrets).unwrap();
        let next = join.handle_response(200, &[], br#"{}"#);
        assert!(matches!(next, Next::Wait { .. }), "{next:?}");
        let next = join.handle_response(200, &[], &mailbox(&sealed));
        match next {
            Next::Done(SetupResult::Joined(credentials)) => {
                assert_eq!(credentials.token, "joined-token");
                assert_eq!(credentials.key.as_bytes(), &[9; 32]);
            }
            other => panic!("unexpected joined result: {other:?}"),
        }

        let mut add = SetupState::add(
            "https://server",
            vault,
            "member-token",
            key,
            0,
            &mut FixedRng(2),
        )
        .unwrap();
        let next = add.handle_response(
            200,
            &[],
            br#"{"slot":"slot-b","join_url":"https://server/v1/pairing/slot-b","expires_at":1}"#,
        );
        assert!(matches!(next, Next::Wait { .. }), "{next:?}");
        let code = add.offer().unwrap().code;
        let (phone, phone_start) = PakeJoiner::start(&code, binding("slot-b"));
        let next = add.handle_response(200, &[], &mailbox(&phone_start));
        let host_frame = frame(match &next {
            Next::Request(request) => request,
            _ => panic!("expected host frame"),
        });
        let phone_pake = phone.step(&host_frame).unwrap();
        let next = add.handle_response(200, &[], br#"{}"#);
        assert!(matches!(next, Next::Wait { .. }), "{next:?}");
        let public = "aaaaaaaaaaaaaaaa";
        let confirmation = phone_pake.seal(JOINER, format!("{public}\nLaptop").as_bytes());
        let next = add.handle_response(200, &[], &mailbox(&confirmation));
        match next {
            Next::NeedApproval { name, .. } => assert_eq!(name, "Laptop"),
            other => panic!("expected approval: {other:?}"),
        }
        assert_eq!(
            add.status(),
            Some(MemberStatus::Approve {
                name: "Laptop".into(),
                fingerprint: "aaaaaaaaaaaaaaaa".into(),
                session: false,
                public: "aaaaaaaaaaaaaaaa".into(),
                signing: None,
                joiner_device: None,
            })
        );
        add.approve(true).unwrap();
        assert_eq!(
            add.status(),
            Some(MemberStatus::Syncing {
                name: "Laptop".into()
            })
        );
        let approve = add.build_request().unwrap();
        assert_eq!(approve.path, "/v1/pairing/slot-b/approve");
        let next = add.handle_response(
            200,
            &[],
            br#"{"device_id":"33333333333333333333333333333333","token":"new-token"}"#,
        );
        let request = match next {
            Next::Request(request) => request,
            _ => panic!("expected envelope"),
        };
        let envelope = frame(&request);
        let received = phone_pake.open_secrets(&envelope).unwrap();
        assert_eq!(received.device_token, "new-token");
        let next = add.handle_response(200, &[], br#"{}"#);
        assert!(matches!(next, Next::Done(SetupResult::Approved { .. })));
        assert_eq!(
            add.status(),
            Some(MemberStatus::Added {
                name: "Laptop".into()
            })
        );

        let mut remove = SetupState::remove(
            "https://server",
            vault,
            "member-token",
            "33333333333333333333333333333333".parse().unwrap(),
        )
        .unwrap();
        assert!(matches!(
            remove.handle_response(204, &[], b""),
            Next::Done(SetupResult::Removed)
        ));
    }

    /// The member side of a web-session request: the joiner's third line asks
    /// for a session, the approval carries the lease and wraps, and the
    /// envelope carries the grant. A device request cannot get a lease.
    fn host_at_approval(confirm: &str) -> (SetupState, Pake) {
        let vault: VaultId = "11111111111111111111111111111111".parse().unwrap();
        let mut add = SetupState::add(
            "https://server",
            vault,
            "member-token",
            [7; 32],
            0,
            &mut FixedRng(4),
        )
        .unwrap();
        add.handle_response(
            200,
            &[],
            br#"{"slot":"slot-s","join_url":"https://server/v1/pairing/slot-s","expires_at":0}"#,
        );
        let code = add.offer().unwrap().code;
        let (joiner, start) = PakeJoiner::start(&code, binding("slot-s"));
        let next = add.handle_response(200, &[], &mailbox(&start));
        let host_frame = frame(match &next {
            Next::Request(request) => request,
            _ => panic!("expected host frame"),
        });
        let pake = joiner.step(&host_frame).unwrap();
        add.handle_response(200, &[], br#"{}"#);
        let sealed = pake.seal(JOINER, confirm.as_bytes());
        let next = add.handle_response(200, &[], &mailbox(&sealed));
        assert!(matches!(next, Next::NeedApproval { .. }), "{next:?}");
        (add, pake)
    }

    #[test]
    fn a_web_session_request_is_approved_with_a_lease_and_receives_a_grant() {
        let public = "ab".repeat(32);
        let (mut add, pake) = host_at_approval(&format!("{public}\nBrowser\nweb-session"));
        assert!(matches!(
            add.status(),
            Some(MemberStatus::Approve { session: true, ref public, .. }) if public.len() == 64
        ));
        let too_long = ApproveOptions {
            lease_seconds: Some(DEFAULT_SESSION_SECONDS + 1),
            ..ApproveOptions::default()
        };
        assert!(add.approve_with(true, too_long).is_err());
        let options = ApproveOptions {
            lease_seconds: Some(600),
            read_only: true,
            wraps: vec![("05".repeat(16), "AQID".into())],
            bootstrap: Some(r#"{"theme":"dark"}"#.into()),
            chain_add: None,
            root_signing_public: None,
            trust: None,
        };
        add.approve_with(true, options).unwrap();
        let request = add.build_request().unwrap();
        let body: serde_json::Value =
            serde_json::from_slice(request.body.as_ref().unwrap()).unwrap();
        assert_eq!(body["kind"], "web-session");
        assert_eq!(body["lease_seconds"], 600);
        assert_eq!(body["read_only"], true);
        assert_eq!(body["wraps"][0]["epoch"], "05".repeat(16));
        let next = add.handle_response(
            200,
            &[],
            br#"{"device_id":"44444444444444444444444444444444","token":"session-token","expires_at":1800000600}"#,
        );
        let envelope = frame(match &next {
            Next::Request(request) => request,
            _ => panic!("expected envelope"),
        });
        let grant = pake.open_secrets(&envelope).unwrap().session.unwrap();
        assert_eq!(grant.expires_at, 1_800_000_600);
        assert!(grant.read_only);
        assert_eq!(grant.device_id, "44444444444444444444444444444444");
        assert_eq!(grant.bootstrap.as_deref(), Some(r#"{"theme":"dark"}"#));
    }

    #[test]
    fn a_device_request_cannot_be_approved_as_a_session() {
        let (mut add, _) = host_at_approval(&format!("{}\nLaptop", "ab".repeat(32)));
        for options in [
            ApproveOptions {
                lease_seconds: Some(60),
                ..ApproveOptions::default()
            },
            ApproveOptions {
                read_only: true,
                ..ApproveOptions::default()
            },
            ApproveOptions {
                bootstrap: Some("{}".into()),
                ..ApproveOptions::default()
            },
        ] {
            assert!(add.approve_with(true, options).is_err());
        }
        add.approve(true).unwrap();
        let request = add.build_request().unwrap();
        let body: serde_json::Value =
            serde_json::from_slice(request.body.as_ref().unwrap()).unwrap();
        assert!(body.get("kind").is_none());
    }

    #[test]
    fn offer_expiry_and_cancellation_are_visible() {
        let vault: VaultId = "11111111111111111111111111111111".parse().unwrap();
        let mut host = SetupState::add(
            "https://server",
            vault,
            "member-token",
            [7; 32],
            100,
            &mut FixedRng(3),
        )
        .unwrap();
        let next = host.handle_response(
            200,
            &[],
            br#"{"slot":"slot-c","join_url":"https://server/v1/pairing/slot-c","expires_at":160}"#,
        );
        assert!(matches!(next, Next::Wait { .. }));
        let offer = host.offer().unwrap();
        assert_eq!(offer.slot, "slot-c");
        assert_eq!(offer.join_url, "https://server/v1/pairing/slot-c");
        assert_eq!(offer.expires_at, 160);
        assert_eq!(
            host.status(),
            Some(MemberStatus::Waiting {
                code: offer.code.clone(),
                join_url: offer.join_url.clone(),
                expires_at: 160
            })
        );
        assert!(host.tick(159).is_none());
        assert!(matches!(
            host.tick(160),
            Some(Next::Failed(SetupError::PairingExpired))
        ));
        assert!(matches!(
            host.status(),
            Some(MemberStatus::Failed {
                code: "pairing_expired",
                ..
            })
        ));

        let mut cancelled = SetupState::add(
            "https://server",
            vault,
            "member-token",
            [7; 32],
            0,
            &mut FixedRng(4),
        )
        .unwrap();
        let next = cancelled.handle_response(
            200,
            &[],
            br#"{"slot":"slot-d","join_url":"https://server/v1/pairing/slot-d","expires_at":0}"#,
        );
        assert!(matches!(next, Next::Wait { .. }));
        cancelled.cancel().unwrap();
        let request = cancelled.build_request().unwrap();
        assert_eq!(request.method, "DELETE");
        assert_eq!(request.path, "/v1/pairing/slot-d");
        assert!(matches!(
            cancelled.handle_response(204, &[], b""),
            Next::Done(SetupResult::Cancelled)
        ));
        assert_eq!(cancelled.status(), Some(MemberStatus::Ended));
    }

    #[test]
    fn constructors_and_secret_redaction_are_safe() {
        let join =
            SetupState::join("http://127.0.0.1:1/v1/pairing/slot", "123456", "Phone").unwrap();
        let request = join.build_request().unwrap();
        assert!(!format!("{request:?}").contains("123456"));
        let remove = SetupState::remove(
            "http://127.0.0.1:1",
            "00000000000000000000000000000000".parse().unwrap(),
            "marker-token",
            "00000000000000000000000000000001".parse().unwrap(),
        )
        .unwrap();
        let request = remove.build_request().unwrap();
        assert!(format!("{request:?}").contains("[redacted]"));
        assert!(!format!("{request:?}").contains("marker-token"));
    }

    /// Regression (crypto review 2026-12-11): setup carries setup codes,
    /// pairing codes and bearer tokens, so plain HTTP off loopback is
    /// refused by every constructor; HTTPS and loopback HTTP still work.
    #[test]
    fn plain_http_off_loopback_is_refused_in_setup() {
        use pkm_sync::VaultId;
        let vault: VaultId = "11111111111111111111111111111111".parse().unwrap();
        for host in ["http://sync.example.com", "sync.example.com:8080"] {
            assert!(
                matches!(
                    SetupState::claim(host, "code", "Desk", [7; 32], None, dummy_genesis()),
                    Err(SetupError::InvalidAddress)
                ),
                "claim {host}"
            );
            assert!(
                matches!(
                    SetupState::join(host, "123456", "Phone"),
                    Err(SetupError::InvalidAddress)
                ),
                "join {host}"
            );
            assert!(
                matches!(
                    SetupState::add(host, vault, "tok", [7; 32], 0, &mut FixedRng(1)),
                    Err(SetupError::InvalidAddress)
                ),
                "add {host}"
            );
            assert!(
                matches!(
                    SetupState::devices(host, vault, "tok"),
                    Err(SetupError::InvalidAddress)
                ),
                "devices {host}"
            );
            assert!(
                matches!(
                    SetupState::remove(
                        host,
                        vault,
                        "tok",
                        "22222222222222222222222222222222".parse().unwrap()
                    ),
                    Err(SetupError::InvalidAddress)
                ),
                "remove {host}"
            );
        }
        // The pairing offer's join URL comes from the server, not the
        // user, so it is not re-validated here; the constructors above
        // are the gate for typed addresses and links.
        assert!(
            SetupState::claim(
                "https://sync.example.com",
                "code",
                "Desk",
                [7; 32],
                None,
                dummy_genesis()
            )
            .is_ok()
        );
        assert!(
            SetupState::claim(
                "http://127.0.0.1:9",
                "code",
                "Desk",
                [7; 32],
                None,
                dummy_genesis()
            )
            .is_ok()
        );
        assert!(
            SetupState::claim(
                "http://localhost:9",
                "code",
                "Desk",
                [7; 32],
                None,
                dummy_genesis()
            )
            .is_ok()
        );
        assert!(SetupState::join("http://[::1]:9", "123456", "Phone").is_ok());
    }
}
