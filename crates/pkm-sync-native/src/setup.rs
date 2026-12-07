//! Setting up server sync from an app: claiming a server, the member side
//! of pairing, joining with a link or bare address, and the device list.
//!
//! The server is only a blind mailbox for the PAKE exchange. This module
//! never logs a code, token, or key, and its errors carry only plain codes.

use std::{
    cell::Cell,
    fmt,
    sync::{
        Arc, Condvar, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use pkm_mesh::RecoveryKit;
use pkm_pairing::{
    Conn, JOINER, PairingSecrets, PakeError, WRONG_CODE, accept_joiner, establish, new_code,
};
use pkm_sync::{DeviceId, VaultId, envelope::VaultKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ureq::Agent;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const PAIRING_WAIT: Duration = Duration::from_secs(300);
const ANSWER_WAIT: Duration = Duration::from_secs(120);

/// A safe error from setup. It never holds a token, key, code, or the
/// server's response body.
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
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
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

impl From<std::io::Error> for SetupError {
    fn from(_: std::io::Error) -> Self {
        Self::Unreachable
    }
}

impl From<PakeError> for SetupError {
    fn from(error: PakeError) -> Self {
        match error {
            PakeError::Io(_) => Self::Unreachable,
            PakeError::Protocol => Self::Protocol,
            PakeError::WrongCode => Self::WrongCode,
        }
    }
}

/// The server, vault, key, and token a device needs after setup. It has no
/// `Debug` or `Display`, so it cannot be printed by accident.
pub struct ServerCredentials {
    pub server: String,
    pub vault_id: VaultId,
    pub device_id: Option<DeviceId>,
    pub key: VaultKey,
    pub token: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceInfo {
    pub device: DeviceId,
    pub name: String,
    pub revoked: bool,
}

/// What the member screen shows while a pairing window is open.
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

/// A slot the server created, with the code only this device knows.
#[derive(Clone, Debug)]
pub struct PairingOffer {
    pub slot: String,
    pub join_url: String,
    pub code: String,
    pub expires_at: u64,
}

#[derive(Clone)]
struct Client {
    base: String,
    agent: Agent,
}

impl Client {
    fn new(base: &str) -> Result<Self, SetupError> {
        let base = clean_base(base)?;
        Ok(Self {
            base,
            agent: Agent::config_builder()
                .http_status_as_error(false)
                .timeout_global(Some(REQUEST_TIMEOUT))
                .build()
                .new_agent(),
        })
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }

    fn request(
        &self,
        method: &str,
        path: &str,
        token: Option<&str>,
        secret: Option<&str>,
        body: Option<&[u8]>,
    ) -> Result<(u16, Vec<u8>), SetupError> {
        let mut request = ureq::http::Request::builder()
            .method(method)
            .uri(self.url(path));
        if let Some(token) = token {
            request = request.header("Authorization", format!("Bearer {token}"));
        }
        if let Some(secret) = secret {
            request = request.header("X-Pairing-Secret", secret);
        }
        if body.is_some() {
            request = request.header("Content-Type", "application/json");
        }
        let request = request
            .body(body.unwrap_or_default().to_vec())
            .map_err(|_| SetupError::InvalidAddress)?;
        let mut response = self
            .agent
            .run(request)
            .map_err(|_| SetupError::Unreachable)?;
        let status = response.status().as_u16();
        let bytes = response
            .body_mut()
            .with_config()
            .limit(2 << 20)
            .read_to_vec()
            .map_err(|_| SetupError::Unreachable)?;
        Ok((status, bytes))
    }

    fn json(
        &self,
        status: u16,
        bytes: &[u8],
        not_found: SetupError,
    ) -> Result<serde_json::Value, SetupError> {
        match status {
            200..=299 => serde_json::from_slice(bytes).map_err(|_| SetupError::Protocol),
            404 => Err(not_found),
            409 => Err(SetupError::PairingBusy),
            410 => Err(SetupError::PairingExpired),
            429 => Err(SetupError::TooMany),
            401 | 403 => Err(SetupError::Revoked),
            _ => Err(SetupError::Failed),
        }
    }

    fn post_json(
        &self,
        path: &str,
        token: Option<&str>,
        body: &serde_json::Value,
        not_found: SetupError,
    ) -> Result<serde_json::Value, SetupError> {
        let bytes = serde_json::to_vec(body).map_err(|_| SetupError::Protocol)?;
        let (status, body) = self.request("POST", path, token, None, Some(&bytes))?;
        self.json(status, &body, not_found)
    }

    fn get_json(
        &self,
        path: &str,
        token: Option<&str>,
        not_found: SetupError,
    ) -> Result<serde_json::Value, SetupError> {
        let (status, body) = self.request("GET", path, token, None, None)?;
        self.json(status, &body, not_found)
    }

    fn delete(
        &self,
        path: &str,
        token: Option<&str>,
        not_found: SetupError,
    ) -> Result<(), SetupError> {
        let (status, _) = self.request("DELETE", path, token, None, None)?;
        if (200..300).contains(&status) {
            Ok(())
        } else if status == 404 {
            Err(not_found)
        } else {
            Err(SetupError::DeviceRemove)
        }
    }

    fn create_pairing(
        &self,
        vault: VaultId,
        token: &str,
    ) -> Result<(String, String, u64), SetupError> {
        let value = self.post_json(
            &format!("/v1/vaults/{vault}/pairing"),
            Some(token),
            &serde_json::json!({}),
            SetupError::PairingExpired,
        )?;
        Ok((
            value["slot"]
                .as_str()
                .ok_or(SetupError::Protocol)?
                .to_owned(),
            value["join_url"]
                .as_str()
                .ok_or(SetupError::Protocol)?
                .to_owned(),
            value["expires_at"].as_u64().ok_or(SetupError::Protocol)?,
        ))
    }

    fn approve(
        &self,
        slot: &str,
        token: &str,
        name: &str,
        public: &str,
    ) -> Result<(DeviceId, String), SetupError> {
        let value = self.post_json(
            &format!("/v1/pairing/{slot}/approve"),
            Some(token),
            &serde_json::json!({"device_name": name, "device_public": public}),
            SetupError::PairingExpired,
        )?;
        let device = value["device_id"]
            .as_str()
            .ok_or(SetupError::Protocol)?
            .parse()
            .map_err(|_| SetupError::Protocol)?;
        let token = value["token"]
            .as_str()
            .ok_or(SetupError::Protocol)?
            .to_owned();
        Ok((device, token))
    }

    fn cancel(&self, slot: &str, token: Option<&str>) {
        let _ = self.delete(
            &format!("/v1/pairing/{slot}"),
            token,
            SetupError::PairingExpired,
        );
    }
}

fn clean_base(input: &str) -> Result<String, SetupError> {
    let input = input.trim().trim_end_matches('/');
    if input.is_empty()
        || input.contains(' ')
        || input.contains('\n')
        || input.contains('\r')
        || input.contains("://") && !(input.starts_with("http://") || input.starts_with("https://"))
    {
        return Err(SetupError::InvalidAddress);
    }
    // A typed bare address, such as `192.168.1.10:8787`, means the same
    // self-hosted server without TLS that the join link carries explicitly.
    Ok(
        if input.starts_with("http://") || input.starts_with("https://") {
            input.to_owned()
        } else {
            format!("http://{input}")
        },
    )
}

/// Splits a join link from a member into the server base and its slot.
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

/// Claims a server with the one-time setup code and derives the server
/// content key from the recovery kit. The caller stores the token in the OS
/// keyring and the key beside it; neither belongs in plain config.
pub fn first_device(
    server: &str,
    setup_code: &str,
    device_name: &str,
    kit: &RecoveryKit,
) -> Result<ServerCredentials, SetupError> {
    first_device_with_key(server, setup_code, device_name, kit.server_content_key(""))
}

/// Like [`first_device`], for a caller that already holds the server content
/// key (for example a device that joined earlier).
pub fn first_device_with_key(
    server: &str,
    setup_code: &str,
    device_name: &str,
    key: [u8; 32],
) -> Result<ServerCredentials, SetupError> {
    let code = setup_code.trim();
    if code.is_empty() {
        return Err(SetupError::InvalidSetupCode);
    }
    let client = Client::new(server)?;
    let value = client.post_json(
        "/v1/setup",
        None,
        &serde_json::json!({"setup_code": code, "device_name": device_name}),
        SetupError::InvalidSetupCode,
    )?;
    Ok(ServerCredentials {
        server: client.base,
        vault_id: value["vault_id"]
            .as_str()
            .ok_or(SetupError::Protocol)?
            .parse()
            .map_err(|_| SetupError::Protocol)?,
        device_id: Some(
            value["device_id"]
                .as_str()
                .ok_or(SetupError::Protocol)?
                .parse()
                .map_err(|_| SetupError::Protocol)?,
        ),
        key: VaultKey::from_bytes(key),
        token: value["token"]
            .as_str()
            .ok_or(SetupError::Protocol)?
            .to_owned(),
    })
}

/// Opens a pairing slot and starts the member worker. The returned offer is
/// also available from [`PairingHost::offer`].
pub fn open_pairing(
    server: &str,
    vault: VaultId,
    token: &str,
    key: &VaultKey,
) -> Result<(Arc<PairingHost>, PairingOffer), SetupError> {
    let client = Client::new(server)?;
    let (slot, join_url, expires_at) = client.create_pairing(vault, token)?;
    let code = new_code();
    let offer = PairingOffer {
        slot: slot.clone(),
        join_url,
        code: code.clone(),
        expires_at,
    };
    let host = PairingHost::start(client, slot, vault, token.to_owned(), key, code, expires_at)?;
    Ok((host, offer))
}

/// The member side of one pairing window.
pub struct PairingHost {
    shared: Arc<HostShared>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

struct HostShared {
    client: Client,
    slot: String,
    token: String,
    status: Mutex<MemberStatus>,
    answer: Mutex<Option<bool>>,
    changed: Condvar,
    cancelled: Arc<AtomicBool>,
}

impl PairingHost {
    fn start(
        client: Client,
        slot: String,
        vault: VaultId,
        token: String,
        key: &VaultKey,
        code: String,
        expires_at: u64,
    ) -> Result<Arc<Self>, SetupError> {
        let shared = Arc::new(HostShared {
            client: client.clone(),
            slot: slot.clone(),
            token: token.clone(),
            status: Mutex::new(MemberStatus::Waiting {
                code: code.clone(),
                join_url: client.url(&format!("/v1/pairing/{slot}")),
                expires_at,
            }),
            answer: Mutex::new(None),
            changed: Condvar::new(),
            cancelled: Arc::new(AtomicBool::new(false)),
        });
        let worker_shared = Arc::clone(&shared);
        let key = key.as_bytes().to_owned();
        let worker = thread::Builder::new()
            .name("pkm-sync-pairing".into())
            .spawn(move || run_member(worker_shared, client, slot, vault, token, key, code))
            .map_err(|_| SetupError::Failed)?;
        Ok(Arc::new(Self {
            shared,
            worker: Mutex::new(Some(worker)),
        }))
    }

    pub fn status(&self) -> MemberStatus {
        lock(&self.shared.status).clone()
    }

    pub fn offer(&self) -> Option<PairingOffer> {
        match self.status() {
            MemberStatus::Waiting {
                code,
                join_url,
                expires_at,
            } => Some(PairingOffer {
                slot: self.shared.slot.clone(),
                join_url,
                code,
                expires_at,
            }),
            _ => None,
        }
    }

    /// Approves (`true`) or declines (`false`) the name shown by the worker.
    pub fn answer(&self, approve: bool) {
        let status = lock(&self.shared.status);
        if matches!(*status, MemberStatus::Approve { .. }) {
            *lock(&self.shared.answer) = Some(approve);
            self.shared.changed.notify_all();
        }
    }

    pub fn cancel(&self) {
        self.shared
            .client
            .cancel(&self.shared.slot, Some(&self.shared.token));
        self.shared.cancelled.store(true, Ordering::SeqCst);
        self.shared.changed.notify_all();
        let worker = lock(&self.worker).take();
        if let Some(worker) = worker {
            let _ = worker.join();
        }
        *lock(&self.shared.status) = MemberStatus::Ended;
    }
}

impl Drop for PairingHost {
    fn drop(&mut self) {
        self.cancel();
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poison| poison.into_inner())
}

fn set_status(shared: &HostShared, status: MemberStatus) {
    *lock(&shared.status) = status;
}

fn run_member(
    shared: Arc<HostShared>,
    client: Client,
    slot: String,
    vault: VaultId,
    token: String,
    key: [u8; 32],
    code: String,
) {
    let mut mailbox = Mailbox::new(
        client.clone(),
        &slot,
        Some(token.clone()),
        shared.cancelled.clone(),
    );
    let accepted = match accept_joiner(&mut mailbox, &code, &mut || {}) {
        Ok(accepted) => accepted,
        Err(error) => {
            if matches!(error, PakeError::WrongCode) {
                let _ = mail_send(&mut mailbox, WRONG_CODE);
            }
            let code = match error {
                PakeError::WrongCode => "wrong_code",
                PakeError::Protocol => "protocol",
                PakeError::Io(_) => "unreachable",
            };
            set_status(
                &shared,
                MemberStatus::Failed {
                    code,
                    reason: SetupError::from(error).to_string(),
                },
            );
            return;
        }
    };
    let (name, public) = match std::str::from_utf8(&accepted.body)
        .ok()
        .and_then(|text| text.split_once('\n'))
    {
        Some((public, name)) => (name.to_owned(), public.to_owned()),
        None => {
            client.cancel(&slot, Some(&token));
            set_status(
                &shared,
                MemberStatus::Failed {
                    code: "protocol",
                    reason: SetupError::Protocol.to_string(),
                },
            );
            return;
        }
    };
    let fingerprint: String = public.chars().take(16).collect();
    set_status(
        &shared,
        MemberStatus::Approve {
            name: name.clone(),
            fingerprint,
        },
    );
    let deadline = Instant::now() + ANSWER_WAIT;
    let approved = loop {
        if shared.cancelled.load(Ordering::SeqCst) {
            return;
        }
        if let Some(answer) = *lock(&shared.answer) {
            break answer;
        }
        let now = Instant::now();
        if now >= deadline {
            break false;
        }
        let wait = (deadline - now).min(Duration::from_millis(200));
        let guard = lock(&shared.answer);
        let _ = shared.changed.wait_timeout(guard, wait);
    };
    if !approved {
        client.cancel(&slot, Some(&token));
        set_status(&shared, MemberStatus::Ended);
        return;
    }
    set_status(&shared, MemberStatus::Syncing { name: name.clone() });
    let (_, new_token) = match client.approve(&slot, &token, &name, &public) {
        Ok(found) => found,
        Err(error) => {
            client.cancel(&slot, Some(&token));
            set_status(
                &shared,
                MemberStatus::Failed {
                    code: "approve_failed",
                    reason: error.to_string(),
                },
            );
            return;
        }
    };
    let secrets = PairingSecrets {
        vault_id: vault.to_string(),
        server_content_key: key,
        device_token: new_token,
    };
    match accepted.pake.seal_secrets(&secrets) {
        Ok(sealed) => {
            if mail_send(&mut mailbox, &sealed).is_err() {
                client.cancel(&slot, Some(&token));
                set_status(
                    &shared,
                    MemberStatus::Failed {
                        code: "send_failed",
                        reason: "The new device did not receive the setup data.".into(),
                    },
                );
                return;
            }
            set_status(&shared, MemberStatus::Added { name });
        }
        Err(_) => {
            client.cancel(&slot, Some(&token));
            set_status(
                &shared,
                MemberStatus::Failed {
                    code: "envelope_failed",
                    reason: "The setup data could not be sealed.".into(),
                },
            );
        }
    }
}

/// Joins a server vault from a link, or from a bare server address while
/// exactly one slot is active. The code is typed by the user; it is never
/// logged or put in an error.
pub fn join(input: &str, code: &str, device_name: &str) -> Result<ServerCredentials, SetupError> {
    let code: String = code
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect();
    if code.len() != 6 || !code.chars().all(|character| character.is_ascii_digit()) {
        return Err(SetupError::WrongCode);
    }
    let (base, slot) = split_address(input)?;
    let client = Client::new(&base)?;
    let slot = match slot {
        Some(slot) => slot,
        None => discover_slot(&client)?,
    };
    let mut mailbox = Mailbox::new(
        client.clone(),
        &slot,
        None,
        Arc::new(AtomicBool::new(false)),
    );
    let pake = match establish(&mut mailbox, &code, true) {
        Ok(pake) => pake,
        Err(PakeError::Io(_)) => return Err(mailbox.failure_error()),
        Err(error) => return Err(error.into()),
    };
    let mut public = [0u8; 32];
    getrandom::fill(&mut public).map_err(|_| SetupError::Failed)?;
    let public: String = public.iter().map(|byte| format!("{byte:02x}")).collect();
    let body = format!("{public}\n{}", device_name.trim());
    let sealed = pake.seal(JOINER, body.as_bytes());
    mailbox.send(&sealed)?;
    let answer = match mailbox.recv() {
        Ok(answer) => answer,
        Err(_) => return Err(mailbox.failure_error()),
    };
    if answer == WRONG_CODE {
        return Err(SetupError::WrongCode);
    }
    let secrets = pake
        .open_secrets(&answer)
        .map_err(|_| SetupError::Protocol)?;
    let vault_id = secrets.vault_id.parse().map_err(|_| SetupError::Protocol)?;
    Ok(ServerCredentials {
        server: base,
        vault_id,
        device_id: None,
        key: VaultKey::from_bytes(secrets.server_content_key),
        token: secrets.device_token,
    })
}

fn discover_slot(client: &Client) -> Result<String, SetupError> {
    let value = client.get_json("/v1/pairing", None, SetupError::NoSlot)?;
    value["slot"]
        .as_str()
        .map(str::to_owned)
        .ok_or(SetupError::Protocol)
}

/// The server's device list for Settings → Sync.
pub fn devices(server: &str, vault: VaultId, token: &str) -> Result<Vec<DeviceInfo>, SetupError> {
    let client = Client::new(server)?;
    let value = client
        .get_json(
            &format!("/v1/vaults/{vault}/devices"),
            Some(token),
            SetupError::Revoked,
        )
        .map_err(|error| match error {
            SetupError::Revoked => SetupError::Revoked,
            _ => SetupError::DeviceList,
        })?;
    let list = value["devices"].as_array().ok_or(SetupError::DeviceList)?;
    list.iter()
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

pub fn revoke(
    server: &str,
    vault: VaultId,
    token: &str,
    device: DeviceId,
) -> Result<(), SetupError> {
    let client = Client::new(server)?;
    client
        .delete(
            &format!("/v1/vaults/{vault}/devices/{device}"),
            Some(token),
            SetupError::Revoked,
        )
        .map_err(|_| SetupError::DeviceRemove)
}

fn mail_send(mailbox: &mut Mailbox, message: &[u8]) -> std::io::Result<()> {
    Conn::send(mailbox, message)
}

struct Mailbox {
    client: Client,
    slot: String,
    token: Option<String>,
    secret: Option<String>,
    after: Cell<u64>,
    cancelled: Arc<AtomicBool>,
    failure: Arc<Mutex<Option<u16>>>,
}

impl Mailbox {
    fn new(client: Client, slot: &str, token: Option<String>, cancelled: Arc<AtomicBool>) -> Self {
        Self {
            client,
            slot: slot.to_owned(),
            token,
            secret: None,
            after: Cell::new(0),
            cancelled,
            failure: Arc::new(Mutex::new(None)),
        }
    }

    fn auth(&self) -> Option<&str> {
        self.token.as_deref()
    }

    fn secret(&self) -> Option<&str> {
        self.secret.as_deref()
    }

    fn failure(&self) -> Option<u16> {
        *lock(&self.failure)
    }

    fn failure_error(&self) -> SetupError {
        match self.failure() {
            Some(404 | 410) => SetupError::PairingExpired,
            _ => SetupError::Unreachable,
        }
    }
}

impl Conn for Mailbox {
    fn send(&mut self, message: &[u8]) -> std::io::Result<()> {
        let body = serde_json::json!({"data": STANDARD.encode(message)});
        let bytes = serde_json::to_vec(&body).map_err(std::io::Error::other)?;
        let (status, response) = self
            .client
            .request(
                "POST",
                &format!("/v1/pairing/{}/messages", self.slot),
                self.auth(),
                self.secret(),
                Some(&bytes),
            )
            .map_err(std::io::Error::other)?;
        if !(200..300).contains(&status) {
            *lock(&self.failure) = Some(status);
            return Err(std::io::Error::other("pairing message was not accepted"));
        }
        let value: serde_json::Value =
            serde_json::from_slice(&response).map_err(std::io::Error::other)?;
        if let Some(secret) = value["joiner_secret"].as_str() {
            self.secret = Some(secret.to_owned());
        }
        Ok(())
    }

    fn recv(&mut self) -> std::io::Result<Vec<u8>> {
        let deadline = Instant::now() + PAIRING_WAIT;
        loop {
            if self.cancelled.load(Ordering::SeqCst) {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "pairing cancelled",
                ));
            }
            if Instant::now() >= deadline {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    "pairing timed out",
                ));
            }
            let (status, body) = self
                .client
                .request(
                    "GET",
                    &format!(
                        "/v1/pairing/{}/messages?after={}",
                        self.slot,
                        self.after.get()
                    ),
                    self.auth(),
                    self.secret(),
                    None,
                )
                .map_err(std::io::Error::other)?;
            if !(200..300).contains(&status) {
                *lock(&self.failure) = Some(status);
                return Err(std::io::Error::other("pairing message was not accepted"));
            }
            let value: serde_json::Value =
                serde_json::from_slice(&body).map_err(std::io::Error::other)?;
            if let Some(frame) = value["messages"]
                .as_array()
                .and_then(|frames| frames.first())
            {
                self.after.set(frame["seq"].as_u64().unwrap_or(0));
                return STANDARD
                    .decode(frame["data"].as_str().unwrap_or_default())
                    .map_err(|_| {
                        std::io::Error::new(
                            std::io::ErrorKind::InvalidData,
                            "invalid pairing frame",
                        )
                    });
            }
            thread::sleep(Duration::from_millis(50));
        }
    }

    fn binding(&self) -> [u8; 32] {
        Sha256::digest(format!("pkm-sync pairing slot {}", self.slot).as_bytes()).into()
    }
}

/// A small helper for tests and callers that want the fingerprint style the
/// member screen shows.
pub fn fingerprint(public_hex: &str) -> String {
    public_hex.chars().take(16).collect()
}
