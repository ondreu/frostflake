//! The server setup protocol as a sans-I/O state machine.
//!
//! The core builds one HTTP request at a time and consumes one response. It
//! owns the PAKE machines, the mailbox sequence, polling delays, approval
//! events, and expiry checks; it never opens a socket or sleeps. Secrets are
//! never put in request Debug output, errors, or status text.

use std::{fmt, time::Duration};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use pkm_pairing::{JOINER, PairingSecrets, Pake, PakeHost, PakeJoiner, SystemRng, new_code};
use pkm_sync::{DeviceId, VaultId, envelope::VaultKey};
use rand_core::RngCore;
use serde::{Deserialize, Serialize};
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
}

impl fmt::Debug for Credentials {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Credentials")
            .field("server", &self.server)
            .field("vault_id", &self.vault_id)
            .field("device_id", &self.device_id)
            .field("key", &"[redacted]")
            .field("token", &"[redacted]")
            .finish()
    }
}

pub enum SetupResult {
    Claimed(Credentials),
    Joined(Credentials),
    Approved { name: String },
    Refused,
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
            Self::Devices(devices) => f.debug_tuple("Devices").field(devices).finish(),
            Self::Removed => f.write_str("Removed"),
        }
    }
}

pub enum Next {
    Request(HttpRequest),
    Wait { after: Duration, then: HttpRequest },
    NeedApproval { name: String, fingerprint: String },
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
            Self::NeedApproval { name, fingerprint } => f
                .debug_struct("NeedApproval")
                .field("name", name)
                .field("fingerprint", fingerprint)
                .finish(),
            Self::Done(result) => f.debug_tuple("Done").field(result).finish(),
            Self::Failed(error) => f.debug_tuple("Failed").field(error).finish(),
        }
    }
}

pub struct SetupState {
    inner: Inner,
}

enum Inner {
    Claim(Claim),
    Join(Join),
    Host(Host),
    Devices(Devices),
    Remove(Remove),
}

struct Claim {
    server: String,
    code: String,
    name: String,
    key: [u8; 32],
}

struct Join {
    server: String,
    code: String,
    name: String,
    public: String,
    slot: Option<String>,
    phase: JoinPhase,
    joiner: Option<PakeJoiner>,
    pake: Option<Pake>,
    start: Vec<u8>,
    after: u64,
    secret: Option<String>,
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
    server: String,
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
    new_token: Option<String>,
    envelope: Vec<u8>,
    after: u64,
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
    server: String,
    vault: VaultId,
    token: String,
}

struct Remove {
    server: String,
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
    Ok(
        if input.starts_with("http://") || input.starts_with("https://") {
            input.to_owned()
        } else {
            format!("http://{input}")
        },
    )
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

fn mailbox_message(frame: &[u8]) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!({"data": STANDARD.encode(frame)})).unwrap_or_default()
}

fn parse_message(value: &serde_json::Value) -> Result<Vec<u8>, SetupError> {
    let data = value["messages"]
        .as_array()
        .and_then(|messages| messages.first())
        .and_then(|frame| frame["data"].as_str())
        .ok_or(SetupError::Protocol)?;
    STANDARD.decode(data).map_err(|_| SetupError::Protocol)
}

impl SetupState {
    pub fn claim(
        server: &str,
        setup_code: &str,
        name: &str,
        key: [u8; 32],
    ) -> Result<Self, SetupError> {
        let code = setup_code.trim();
        if code.is_empty() {
            return Err(SetupError::InvalidSetupCode);
        }
        Ok(Self {
            inner: Inner::Claim(Claim {
                server: clean_base(server)?,
                code: code.to_owned(),
                name: name.to_owned(),
                key,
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
        let public = random_public(rng);
        let phase = if slot.is_some() {
            JoinPhase::SendStart
        } else {
            JoinPhase::Discover
        };
        Ok(Self {
            inner: Inner::Join(Join {
                server,
                code,
                name: name.to_owned(),
                public,
                slot,
                phase,
                joiner,
                pake: None,
                start,
                after: 0,
                secret: None,
            }),
        })
    }

    pub fn add(
        server: &str,
        vault: VaultId,
        token: &str,
        key: [u8; 32],
        rng: &mut (impl RngCore + rand_core::CryptoRng),
    ) -> Result<Self, SetupError> {
        let server = clean_base(server)?;
        let _ = rng;
        Ok(Self {
            inner: Inner::Host(Host {
                server,
                vault,
                token: token.to_owned(),
                key,
                slot: String::new(),
                code: new_code(),
                phase: HostPhase::CreateSlot,
                host: None,
                host_message: Vec::new(),
                pake: None,
                name: None,
                public: None,
                new_token: None,
                envelope: Vec::new(),
                after: 0,
            }),
        })
    }

    pub fn devices(server: &str, vault: VaultId, token: &str) -> Result<Self, SetupError> {
        Ok(Self {
            inner: Inner::Devices(Devices {
                server: clean_base(server)?,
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
        Ok(Self {
            inner: Inner::Remove(Remove {
                server: clean_base(server)?,
                vault,
                token: token.to_owned(),
                device,
            }),
        })
    }

    pub fn offer(&self) -> Option<(String, String)> {
        let Inner::Host(host) = &self.inner else {
            return None;
        };
        Some((host.slot.clone(), host.code.clone()))
    }

    pub fn approve(&mut self, approve: bool) -> Result<(), SetupError> {
        let Inner::Host(host) = &mut self.inner else {
            return Err(SetupError::Protocol);
        };
        if !matches!(host.phase, HostPhase::Approval) {
            return Err(SetupError::Protocol);
        }
        host.phase = if approve {
            HostPhase::Approve
        } else {
            HostPhase::Cancel
        };
        Ok(())
    }

    pub fn build_request(&self) -> Result<HttpRequest, SetupError> {
        match &self.inner {
            Inner::Claim(claim) => Ok(HttpRequest {
                method: "POST", path: "/v1/setup".into(), headers: Vec::new(),
                body: Some(serde_json::to_vec(&serde_json::json!({"setup_code": claim.code, "device_name": claim.name})).map_err(|_| SetupError::Protocol)?),
            }),
            Inner::Join(join) => match join.phase {
                JoinPhase::Discover => Ok(HttpRequest { method: "GET", path: "/v1/pairing".into(), headers: Vec::new(), body: None }),
                JoinPhase::SendStart => {
                    let slot = join.slot.as_deref().ok_or(SetupError::Protocol)?;
                    Ok(HttpRequest { method: "POST", path: format!("/v1/pairing/{slot}/messages"), headers: join.secret.as_ref().map(|s| vec![("X-Pairing-Secret".into(), s.clone())]).unwrap_or_default(), body: Some(mailbox_message(&join.start)) })
                }
                JoinPhase::WaitHost | JoinPhase::WaitEnvelope => {
                    let slot = join.slot.as_deref().ok_or(SetupError::Protocol)?;
                    Ok(HttpRequest { method: "GET", path: format!("/v1/pairing/{slot}/messages?after={}", join.after), headers: join.secret.as_ref().map(|s| vec![("X-Pairing-Secret".into(), s.clone())]).unwrap_or_default(), body: None })
                }
                JoinPhase::SendConfirm => {
                    let slot = join.slot.as_deref().ok_or(SetupError::Protocol)?;
                    let pake = join.pake.as_ref().ok_or(SetupError::Protocol)?;
                    let body = format!("{}\n{}", join.public, join.name);
                    Ok(HttpRequest { method: "POST", path: format!("/v1/pairing/{slot}/messages"), headers: join.secret.as_ref().map(|s| vec![("X-Pairing-Secret".into(), s.clone())]).unwrap_or_default(), body: Some(mailbox_message(&pake.seal(JOINER, body.as_bytes()))) })
                }
            },
            Inner::Host(host) => match host.phase {
                HostPhase::CreateSlot => Ok(HttpRequest { method: "POST", path: format!("/v1/vaults/{}/pairing", host.vault), headers: vec![("Authorization".into(), format!("Bearer {}", host.token))], body: Some(b"{}".to_vec()) }),
                HostPhase::WaitJoiner | HostPhase::WaitConfirm => Ok(HttpRequest { method: "GET", path: format!("/v1/pairing/{}/messages?after={}", host.slot, host.after), headers: vec![("Authorization".into(), format!("Bearer {}", host.token))], body: None }),
                HostPhase::SendHost => Ok(HttpRequest { method: "POST", path: format!("/v1/pairing/{}/messages", host.slot), headers: vec![("Authorization".into(), format!("Bearer {}", host.token))], body: Some(mailbox_message(&host.host_message)) }),
                HostPhase::Approve => Ok(HttpRequest { method: "POST", path: format!("/v1/pairing/{}/approve", host.slot), headers: vec![("Authorization".into(), format!("Bearer {}", host.token))], body: Some(serde_json::to_vec(&serde_json::json!({"device_name": host.name, "device_public": host.public})).map_err(|_| SetupError::Protocol)?) }),
                HostPhase::SendEnvelope => Ok(HttpRequest { method: "POST", path: format!("/v1/pairing/{}/messages", host.slot), headers: vec![("Authorization".into(), format!("Bearer {}", host.token))], body: Some(mailbox_message(&host.envelope)) }),
                HostPhase::Cancel => Ok(HttpRequest { method: "DELETE", path: format!("/v1/pairing/{}", host.slot), headers: vec![("Authorization".into(), format!("Bearer {}", host.token))], body: None }),
                HostPhase::Approval => Err(SetupError::Protocol),
            },
            Inner::Devices(devices) => Ok(HttpRequest { method: "GET", path: format!("/v1/vaults/{}/devices", devices.vault), headers: vec![("Authorization".into(), format!("Bearer {}", devices.token))], body: None }),
            Inner::Remove(remove) => Ok(HttpRequest { method: "DELETE", path: format!("/v1/vaults/{}/devices/{}", remove.vault, remove.device), headers: vec![("Authorization".into(), format!("Bearer {}", remove.token))], body: None }),
        }
    }

    pub fn handle_response(
        &mut self,
        status: u16,
        _headers: &[(String, String)],
        body: &[u8],
    ) -> Next {
        match &mut self.inner {
            Inner::Claim(claim) => match json(status, body, SetupError::InvalidSetupCode) {
                Ok(value) => match parse_credentials(&claim.server, &value, claim.key) {
                    Ok(credentials) => Next::Done(SetupResult::Claimed(credentials)),
                    Err(error) => Next::Failed(error),
                },
                Err(error) => Next::Failed(error),
            },
            Inner::Join(join) => self.handle_join(status, body),
            Inner::Host(host) => self.handle_host(status, body),
            Inner::Devices(devices) => match json(status, body, SetupError::Revoked) {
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
                        match PakeJoiner::start_with_rng(&join.code, binding(slot), &mut SystemRng)
                        {
                            (machine, message) => {
                                join.joiner = Some(machine);
                                join.start = message;
                                Next::Request(
                                    self.build_request().unwrap_or_else(|_| empty_request()),
                                )
                            }
                        }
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
                    Ok(frame) => {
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
                    Ok(sealed) => {
                        let Some(pake) = join.pake.as_ref() else {
                            return Next::Failed(SetupError::Protocol);
                        };
                        match pake.open_secrets(&sealed) {
                            Ok(secrets) => {
                                let Ok(vault_id) = secrets.vault_id.parse() else {
                                    return Next::Failed(SetupError::Protocol);
                                };
                                Next::Done(SetupResult::Joined(Credentials {
                                    server: join.server.clone(),
                                    vault_id,
                                    device_id: None,
                                    key: VaultKey::from_bytes(secrets.server_content_key),
                                    token: secrets.device_token,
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
                    Ok(frame) => {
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
                    Ok(frame) => {
                        let Some(pake) = host.pake.as_ref() else {
                            return Next::Failed(SetupError::Protocol);
                        };
                        let body = match pake.open(JOINER, &frame) {
                            Ok(body) => body,
                            Err(_) => return Next::Failed(SetupError::WrongCode),
                        };
                        let text = String::from_utf8_lossy(body);
                        let Some((public, name)) = text.split_once('\n') else {
                            return Next::Failed(SetupError::Protocol);
                        };
                        host.public = Some(public.to_owned());
                        host.name = Some(name.to_owned());
                        host.phase = HostPhase::Approval;
                        Next::NeedApproval {
                            name: name.to_owned(),
                            fingerprint: public.chars().take(16).collect(),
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
                    let secrets = PairingSecrets {
                        vault_id: host.vault.to_string(),
                        server_content_key: host.key,
                        device_token: token,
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
                    Next::Done(SetupResult::Approved {
                        name: host.name.clone().unwrap_or_default(),
                    })
                } else {
                    Next::Failed(SetupError::Failed)
                }
            }
            HostPhase::Cancel => Next::Done(SetupResult::Refused),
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
    use rand_core::{RngCore, SeedableRng};

    fn status(error: SetupError) -> u16 {
        match error {
            SetupError::NoSlot | SetupError::InvalidSetupCode => 404,
            SetupError::PairingBusy => 409,
            SetupError::PairingExpired => 410,
            SetupError::TooMany => 429,
            SetupError::Revoked => 401,
            _ => 500,
        }
    }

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

    #[test]
    fn a_marker_secret_is_absent_from_debug_errors_and_requests() {
        let mut state =
            SetupState::claim("http://127.0.0.1:1", "marker-secret-code", "Desk", [7; 32]).unwrap();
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

        let mut claim = SetupState::claim("http://server", "setup-code", "Desk", key).unwrap();
        assert_eq!(claim.build_request().unwrap().path, "/v1/setup");
        let claimed = claim.handle_response(200, &[], br#"{"vault_id":"11111111111111111111111111111111","device_id":"22222222222222222222222222222222","token":"claim-token"}"#);
        assert!(
            matches!(claimed, Next::Done(SetupResult::Claimed(_))),
            "{claimed:?}"
        );

        let mut join = SetupState::join_with_rng(
            "http://server/v1/pairing/slot-a",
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
            "http://server",
            vault,
            "member-token",
            key,
            &mut FixedRng(2),
        )
        .unwrap();
        let next = add.handle_response(
            200,
            &[],
            br#"{"slot":"slot-b","join_url":"http://server/v1/pairing/slot-b","expires_at":1}"#,
        );
        assert!(matches!(next, Next::Wait { .. }), "{next:?}");
        let code = add.offer().unwrap().1;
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
        add.approve(true).unwrap();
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

        let mut remove = SetupState::remove(
            "http://server",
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

    #[test]
    fn constructors_and_secret_redaction_are_safe() {
        let mut join =
            SetupState::join("http://127.0.0.1:1/v1/pairing/slot", "123456", "Phone").unwrap();
        let request = join.build_request().unwrap();
        assert!(!format!("{request:?}").contains("123456"));
        let mut remove = SetupState::remove(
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
}
