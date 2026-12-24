//! Setting up server sync from an app: claiming a server, the member side
//! of pairing, joining with a link or bare address, and the device list.
//!
//! The server is only a blind mailbox for the PAKE exchange. The protocol
//! itself is `pkm-sync-setup`; this module is the ureq driver around it. It
//! never logs a code, token, or key, and its errors carry only plain codes.

use std::{
    fmt,
    sync::{
        Arc, Condvar, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use pkm_mesh::{PassphraseKey, RecoveryKit};
use pkm_pairing::{SystemRng, WRONG_CODE};
use pkm_sync::{DeviceId, VaultId, envelope::VaultKey};
use pkm_sync_setup::{
    Credentials as CoreCredentials, DeviceInfo as CoreDeviceInfo, HttpRequest, Next, SetupResult,
    SetupState,
};
pub use pkm_sync_setup::{MemberStatus, PairingOffer};
use serde::{Deserialize, Serialize};
use ureq::Agent;

use crate::WrappingKey;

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
            Self::RecoverRefused => {
                "The words or passphrase do not match. Check both and try again."
            }
            Self::PassphraseTaken => {
                return pkm_sync_setup::SetupError::PassphraseTaken.fmt(formatter);
            }
            Self::PassphraseUnsupported => {
                return pkm_sync_setup::SetupError::PassphraseUnsupported.fmt(formatter);
            }
            Self::PassphraseShort => {
                return pkm_sync_setup::SetupError::PassphraseShort.fmt(formatter);
            }
            Self::Protocol => "The server sent something this app did not understand.",
            Self::DeviceList => "The device list could not be read.",
            Self::DeviceRemove => "The device could not be removed.",
            Self::Failed => "Sync setup failed.",
        })
    }
}

impl std::error::Error for SetupError {}

impl From<pkm_sync_setup::SetupError> for SetupError {
    fn from(error: pkm_sync_setup::SetupError) -> Self {
        match error {
            pkm_sync_setup::SetupError::InvalidAddress => Self::InvalidAddress,
            pkm_sync_setup::SetupError::Unreachable => Self::Unreachable,
            pkm_sync_setup::SetupError::InvalidSetupCode => Self::InvalidSetupCode,
            pkm_sync_setup::SetupError::SetupUsed => Self::SetupUsed,
            pkm_sync_setup::SetupError::PairingBusy => Self::PairingBusy,
            pkm_sync_setup::SetupError::PairingExpired => Self::PairingExpired,
            pkm_sync_setup::SetupError::NoSlot => Self::NoSlot,
            pkm_sync_setup::SetupError::WrongCode => Self::WrongCode,
            pkm_sync_setup::SetupError::Declined => Self::Declined,
            pkm_sync_setup::SetupError::TooMany => Self::TooMany,
            pkm_sync_setup::SetupError::Revoked => Self::Revoked,
            pkm_sync_setup::SetupError::RecoverRefused => Self::RecoverRefused,
            pkm_sync_setup::SetupError::PassphraseTaken => Self::PassphraseTaken,
            pkm_sync_setup::SetupError::PassphraseUnsupported => Self::PassphraseUnsupported,
            pkm_sync_setup::SetupError::PassphraseShort => Self::PassphraseShort,
            pkm_sync_setup::SetupError::Protocol => Self::Protocol,
            pkm_sync_setup::SetupError::DeviceList => Self::DeviceList,
            pkm_sync_setup::SetupError::DeviceRemove => Self::DeviceRemove,
            pkm_sync_setup::SetupError::Failed => Self::Failed,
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
    /// The private half of the public key advertised at pairing. The caller
    /// saves it beside the other device secrets; it is never sent anywhere.
    pub wrapping_key: WrappingKey,
    /// The lease and bootstrap when this joined as a web session.
    pub session: Option<pkm_sync_setup::SessionGrant>,
    /// This device's Ed25519 signing key (docs 4.9). The caller saves
    /// it beside the wrapping key; it is never sent anywhere.
    pub signing_key: crate::DeviceSigningKey,
    /// The vault owner signing public key pinned at claim/pairing.
    pub root_signing_public: Option<String>,
    /// The pinned trust to persist after setup, when chained.
    pub trust: Option<crate::PinnedTrust>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceInfo {
    pub device: DeviceId,
    pub name: String,
    pub revoked: bool,
}

#[derive(Clone)]
struct Client {
    base: String,
    agent: Agent,
}

impl Client {
    fn new_with_ca(base: &str, ca_pem: Option<&[u8]>) -> Result<Self, SetupError> {
        let base = clean_base(base)?;
        let roots = crate::trusted_roots(ca_pem).map_err(|_| SetupError::Unreachable)?;
        let mut config = Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(REQUEST_TIMEOUT));
        if let Some(roots) = roots {
            config = config.tls_config(
                ureq::tls::TlsConfig::builder()
                    .root_certs(ureq::tls::RootCerts::Specific(Arc::new(roots)))
                    .build(),
            );
        }
        Ok(Self {
            base,
            agent: config.build().new_agent(),
        })
    }

    fn send(&self, request: &HttpRequest) -> Result<(u16, Vec<u8>), SetupError> {
        let mut builder = ureq::http::Request::builder()
            .method(request.method)
            .uri(format!("{}{}", self.base, request.path));
        for (name, value) in &request.headers {
            builder = builder.header(name.as_str(), value.as_str());
        }
        if request.body.is_some() {
            builder = builder.header("Content-Type", "application/json");
        }
        let request = builder
            .body(request.body.clone().unwrap_or_default())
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

fn core_error(error: pkm_sync_setup::SetupError) -> SetupError {
    error.into()
}

/// Drives the stateless request/response steps that have no approval event.
fn drive(mut state: SetupState, client: &Client) -> Result<SetupResult, SetupError> {
    loop {
        let request = state.build_request().map_err(core_error)?;
        let (status, body) = client.send(&request)?;
        match state.handle_response(status, &[], &body) {
            Next::Request(_) => {}
            Next::Wait { after, .. } => thread::sleep(after),
            Next::Done(result) => return Ok(result),
            Next::Failed(error) => return Err(core_error(error)),
            Next::NeedApproval { .. } => return Err(SetupError::Protocol),
        }
    }
}

fn credentials(
    server: String,
    credentials: CoreCredentials,
    wrapping_key: WrappingKey,
    signing_key: crate::DeviceSigningKey,
) -> ServerCredentials {
    ServerCredentials {
        server,
        vault_id: credentials.vault_id,
        device_id: credentials.device_id,
        key: credentials.key,
        token: credentials.token,
        wrapping_key,
        session: credentials.session,
        signing_key,
        root_signing_public: credentials.root_signing_public.clone(),
        trust: None,
    }
}

pub fn first_device(
    server: &str,
    setup_code: &str,
    device_name: &str,
    kit: &RecoveryKit,
) -> Result<ServerCredentials, SetupError> {
    first_device_with_ca(server, setup_code, device_name, kit, None)
}

/// Like [`first_device`], trusting an additional private CA.
pub fn first_device_with_ca(
    server: &str,
    setup_code: &str,
    device_name: &str,
    kit: &RecoveryKit,
    ca_pem: Option<&[u8]>,
) -> Result<ServerCredentials, SetupError> {
    let signing_key = crate::DeviceSigningKey::generate().map_err(|_| SetupError::Failed)?;
    let owner = crate::DeviceSigningKey::from_bytes(kit.owner_signing_secret(""));
    let wrapping_key = WrappingKey::generate().map_err(|_| SetupError::Failed)?;
    let device_id = DeviceId::from_bytes({
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes).map_err(|_| SetupError::Failed)?;
        bytes
    });
    let genesis = owner.sign_create(
        &owner.public_hex(),
        device_id,
        &signing_key.public_hex(),
        &wrapping_key.public_hex(),
    );
    first_device_genesis(
        ClaimParams {
            server: server.to_owned(),
            setup_code: setup_code.to_owned(),
            device_name: device_name.to_owned(),
            key: kit.server_content_key(""),
            recovery_public: Some(kit.recovery_public("")),
            passphrase: None,
        },
        genesis,
        ClaimKeys {
            wrapping: wrapping_key,
            signing: signing_key,
            device_id,
        },
        ca_pem,
    )
}

/// The keys a claiming device generated for itself (docs 4.9).
pub struct ClaimKeys {
    pub wrapping: WrappingKey,
    pub signing: crate::DeviceSigningKey,
    pub device_id: DeviceId,
}

/// The claim request itself (everything but the genesis op and keys).
pub struct ClaimParams {
    pub server: String,
    pub setup_code: String,
    pub device_name: String,
    pub key: [u8; 32],
    pub recovery_public: Option<String>,
    /// Lets a passphrase open the vault too; from [`seal_for_passphrase`].
    pub passphrase: Option<SealedWords>,
}

/// The recovery words as the server keeps them for a passphrase.
pub struct SealedWords {
    shown: String,
    sealed: Vec<u8>,
}

/// Derives what `passphrase` gives on this server: slow on purpose.
fn passphrase_key(client: &Client, passphrase: &str) -> Result<PassphraseKey, SetupError> {
    let (status, body) = client.send(&pkm_sync_setup::salt_request())?;
    let salt = pkm_sync_setup::read_salt(status, &body).map_err(core_error)?;
    Ok(PassphraseKey::derive(passphrase, &salt))
}

/// Seals the kit's words so that `passphrase` alone opens them too
/// (docs/crypto.md 4.12).
pub fn seal_for_passphrase(
    server: &str,
    kit: &RecoveryKit,
    passphrase: &str,
    ca_pem: Option<&[u8]>,
) -> Result<SealedWords, SetupError> {
    // `seal` refuses it too; this is before the slow part.
    pkm_mesh::check_passphrase(passphrase).map_err(|_| SetupError::PassphraseShort)?;
    let key = passphrase_key(&Client::new_with_ca(server, ca_pem)?, passphrase)?;
    Ok(SealedWords {
        shown: key.shown(),
        sealed: key.seal(kit).map_err(|_| SetupError::PassphraseShort)?,
    })
}

/// Reads the recovery kit with the passphrase alone. The wrong passphrase
/// and a server without a box for it give the same answer.
pub fn kit_from_passphrase(
    server: &str,
    passphrase: &str,
    ca_pem: Option<&[u8]>,
) -> Result<RecoveryKit, SetupError> {
    let client = Client::new_with_ca(server, ca_pem)?;
    let key = match passphrase_key(&client, passphrase) {
        // An older server has no vault that opens with a passphrase alone.
        Err(SetupError::PassphraseUnsupported) => return Err(SetupError::RecoverRefused),
        key => key?,
    };
    let (status, body) = client.send(&pkm_sync_setup::box_request(&key.shown()))?;
    let sealed = pkm_sync_setup::read_box(status, &body).map_err(core_error)?;
    key.open(&sealed).ok_or(SetupError::RecoverRefused)
}

/// Opens an existing vault with its recovery words, its passphrase, or both,
/// and says which kit it was: its keys read the older epochs.
///
/// The words alone open every vault, except one made before the passphrase
/// opened a vault by itself: that one needs both, and is tried second.
pub fn restore_vault(
    server: &str,
    device_name: &str,
    words: &str,
    passphrase: &str,
    ca_pem: Option<&[u8]>,
) -> Result<(RecoveryKit, ServerCredentials), SetupError> {
    let recover = |kit: RecoveryKit| {
        let credentials = recover_device_with_ca(
            server,
            device_name,
            kit.server_content_key(""),
            &kit.recovery_public(""),
            kit.owner_signing_secret(""),
            ca_pem,
        )?;
        Ok((kit, credentials))
    };
    let has_passphrase = !passphrase.trim().is_empty();
    if words.trim().is_empty() {
        if !has_passphrase {
            return Err(SetupError::RecoverRefused);
        }
        return recover(kit_from_passphrase(server, passphrase, ca_pem)?);
    }
    let kit = RecoveryKit::from_words(words).map_err(|_| SetupError::RecoverRefused)?;
    match recover(kit) {
        Err(SetupError::RecoverRefused) if has_passphrase => recover(
            RecoveryKit::from_words_with_passphrase(words, passphrase)
                .map_err(|_| SetupError::RecoverRefused)?,
        ),
        result => result,
    }
}

/// Claims with a caller-built genesis op (docs 4.9).
pub fn first_device_genesis(
    params: ClaimParams,
    genesis: pkm_sync::ChainOp,
    keys: ClaimKeys,
    ca_pem: Option<&[u8]>,
) -> Result<ServerCredentials, SetupError> {
    let ClaimParams {
        server,
        setup_code,
        device_name,
        key,
        recovery_public,
        passphrase,
    } = params;
    let server = server.as_str();
    let setup_code = setup_code.as_str();
    let device_name = device_name.as_str();
    let ClaimKeys {
        wrapping: wrapping_key,
        signing: signing_key,
        device_id,
    } = keys;
    let client = Client::new_with_ca(server, ca_pem)?;
    let mut state = SetupState::claim(
        server,
        setup_code,
        device_name,
        key,
        recovery_public,
        genesis.clone(),
    )
    .map_err(core_error)?;
    if let Some(SealedWords { shown, sealed }) = passphrase {
        state = state.with_passphrase(shown, sealed);
    }
    match drive(state, &client)? {
        SetupResult::Claimed(found) => {
            let mut out = credentials(client.base, found, wrapping_key, signing_key);
            out.device_id = Some(device_id);
            let gid = genesis.id();
            let bytes = pkm_sync::chain::decode_hex_32(&gid).unwrap_or([0; 32]);
            let mut trust = crate::PinnedTrust::new(genesis.signer.clone(), bytes);
            if let Ok(members) = trust.verify_chain(&[genesis], out.vault_id) {
                trust.members = members;
            }
            out.trust = Some(trust);
            Ok(out)
        }
        _ => Err(SetupError::Protocol),
    }
}

/// Restores an existing vault from its recovery kit (docs 4.9): the
/// caller derives `key`, `recovery_public` and the owner secret from the
/// kit words and passphrase; this device signs an `Add` for itself with
/// the owner key and the server admits it to the vault those derivations
/// name. A wrong passphrase derives different material, matches no
/// vault, and is refused as [`SetupError::RecoverRefused`] — the same
/// answer wrong words get. Trust is seeded from the kit's root public
/// (never adopted from the server); the first sync completes the member
/// set from the fetched chain, as for a pairing joiner.
pub fn recover_device(
    server: &str,
    device_name: &str,
    key: [u8; 32],
    recovery_public: &str,
    owner_secret: [u8; 32],
) -> Result<ServerCredentials, SetupError> {
    recover_device_with_ca(
        server,
        device_name,
        key,
        recovery_public,
        owner_secret,
        None,
    )
}

/// Like [`recover_device`], trusting an additional private CA.
pub fn recover_device_with_ca(
    server: &str,
    device_name: &str,
    key: [u8; 32],
    recovery_public: &str,
    owner_secret: [u8; 32],
    ca_pem: Option<&[u8]>,
) -> Result<ServerCredentials, SetupError> {
    let client = Client::new_with_ca(server, ca_pem)?;
    let signing_key = crate::DeviceSigningKey::generate().map_err(|_| SetupError::Failed)?;
    let wrapping_key = WrappingKey::generate().map_err(|_| SetupError::Failed)?;
    let device_id = DeviceId::from_bytes({
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes).map_err(|_| SetupError::Failed)?;
        bytes
    });
    let owner = crate::DeviceSigningKey::from_bytes(owner_secret);
    let add = owner.sign_add(
        Vec::new(),
        device_id,
        &signing_key.public_hex(),
        &wrapping_key.public_hex(),
    );
    let state = SetupState::recover(server, device_name, key, recovery_public.to_owned(), add)
        .map_err(core_error)?;
    match drive(state, &client)? {
        SetupResult::Claimed(found) => {
            let mut out = credentials(client.base, found, wrapping_key, signing_key);
            out.device_id = Some(device_id);
            let mut trust = crate::PinnedTrust::new_from_root(owner.public_hex());
            trust.members.insert(
                device_id,
                pkm_sync::chain::MemberKeys {
                    signing: out.signing_key.public_hex(),
                    wrapping: out.wrapping_key.public_hex(),
                },
            );
            out.trust = Some(trust);
            out.root_signing_public = Some(owner.public_hex());
            Ok(out)
        }
        _ => Err(SetupError::Protocol),
    }
}

/// Unwraps every existing epoch key from its recovery wrap for a device
/// that just restored its vault from the kit: epochs published before
/// the restore have no device wrap for this fresh device, so the kit is
/// the only way in. The served chain is verified against the seeded
/// trust pin first, and the advanced pin comes back with the keys. The
/// caller persists both; the words and passphrase never leave the kit.
pub fn recover_epoch_keys(
    server: &str,
    vault: VaultId,
    token: &str,
    kit: &RecoveryKit,
    initial: &VaultKey,
    trust: &crate::PinnedTrust,
) -> Result<
    (
        std::collections::BTreeMap<pkm_sync::KeyEpoch, VaultKey>,
        crate::PinnedTrust,
    ),
    SetupError,
> {
    let transport =
        crate::http_transport(server, vault, token, None).map_err(|_| SetupError::Failed)?;
    let epochs = futures_executor::block_on(transport.epochs()).map_err(|_| SetupError::Failed)?;
    let chain = futures_executor::block_on(transport.chain()).map_err(|_| SetupError::Failed)?;
    let mut advanced = trust.clone();
    advanced
        .verify_chain(&chain.ops, vault)
        .map_err(|_| SetupError::Failed)?;
    let ring =
        crate::wrapping::keyring_from_recovery(kit, initial.clone(), &epochs, &advanced, vault)
            .map_err(|_| SetupError::Failed)?;
    Ok((ring.keys().clone(), advanced))
}

/// Opens a pairing slot as a chained member (docs 4.9): the host signs
/// the joiner's `Add` op and seals the pinned root public key. The
/// returned offer is also available from [`PairingHost::offer`].
///
/// `wrapping` is this device's wrapping key: on approval the host wraps
/// every epoch key it holds for the new device, so a device or web session
/// approved after a rotation can read the current epoch. Without it,
/// approval works only while the vault is at its root epoch.
/// The host member's keys for approving joiners (docs 4.9).
pub struct HostKeys {
    pub wrapping: Option<WrappingKey>,
    pub signing: crate::DeviceSigningKey,
    pub trust: crate::PinnedTrust,
}

pub fn open_pairing(
    server: &str,
    vault: VaultId,
    token: &str,
    key: &VaultKey,
    keys: HostKeys,
    ca_pem: Option<&[u8]>,
) -> Result<(Arc<PairingHost>, PairingOffer), SetupError> {
    let HostKeys {
        wrapping,
        signing,
        trust,
    } = keys;
    let client = Client::new_with_ca(server, ca_pem)?;
    let mut state = SetupState::add(
        server,
        vault,
        token,
        key.as_bytes().to_owned(),
        now_seconds(),
        &mut SystemRng,
    )
    .map_err(core_error)?;
    let request = state.build_request().map_err(core_error)?;
    let (status, body) = client.send(&request)?;
    match state.handle_response(status, &[], &body) {
        Next::Wait { .. } => {
            let offer = state.offer().ok_or(SetupError::Protocol)?;
            let host = PairingHost::start(
                client,
                state,
                offer.clone(),
                token.to_owned(),
                vault,
                HostKeys {
                    wrapping,
                    signing,
                    trust,
                },
            );
            Ok((host, offer))
        }
        Next::Failed(error) => Err(core_error(error)),
        _ => Err(SetupError::Protocol),
    }
}

/// The member side of one pairing window.
pub struct PairingHost {
    shared: Arc<HostShared>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

/// How the member answers a web-session request (web server mode).
#[derive(Clone, Debug, Default)]
pub struct SessionApproval {
    /// `None`: the default 8 hours.
    pub lease_seconds: Option<u64>,
    pub read_only: bool,
    /// The vault profile and appearance settings for the session, as JSON.
    pub bootstrap: Option<String>,
}

struct HostShared {
    client: Client,
    token: String,
    vault: VaultId,
    wrapping: Option<WrappingKey>,
    signing: Option<crate::DeviceSigningKey>,
    trust: Option<crate::PinnedTrust>,
    status: Mutex<MemberStatus>,
    offer: Option<PairingOffer>,
    answer: Mutex<Option<(bool, SessionApproval)>>,
    changed: Condvar,
    cancelled: Arc<AtomicBool>,
}

impl PairingHost {
    fn start(
        client: Client,
        state: SetupState,
        offer: PairingOffer,
        token: String,
        vault: VaultId,
        keys: HostKeys,
    ) -> Arc<Self> {
        let HostKeys {
            wrapping,
            signing,
            trust,
        } = keys;
        let status = state.status().unwrap_or(MemberStatus::Ended);
        let shared = Arc::new(HostShared {
            client: client.clone(),
            token,
            vault,
            wrapping,
            signing: Some(signing),
            trust: Some(trust),
            status: Mutex::new(status),
            offer: Some(offer),
            answer: Mutex::new(None),
            changed: Condvar::new(),
            cancelled: Arc::new(AtomicBool::new(false)),
        });
        let worker_shared = Arc::clone(&shared);
        let worker = thread::Builder::new()
            .name("pkm-sync-pairing".into())
            .spawn(move || run_member(worker_shared, state, client))
            .expect("a pairing worker thread");
        Arc::new(Self {
            shared,
            worker: Mutex::new(Some(worker)),
        })
    }

    pub fn status(&self) -> MemberStatus {
        lock(&self.shared.status).clone()
    }

    pub fn offer(&self) -> Option<PairingOffer> {
        self.shared.offer.clone()
    }

    /// Approves (`true`) or declines (`false`) the name shown by the worker.
    pub fn answer(&self, approve: bool) {
        self.answer_with(approve, SessionApproval::default());
    }

    /// Approves or declines; `session` sets a web session's lease, read-only
    /// flag, and bootstrap (ignored for a device request).
    pub fn answer_with(&self, approve: bool, session: SessionApproval) {
        let status = lock(&self.shared.status);
        if matches!(*status, MemberStatus::Approve { .. }) {
            *lock(&self.shared.answer) = Some((approve, session));
            self.shared.changed.notify_all();
        }
    }

    pub fn cancel(&self) {
        self.shared.cancelled.store(true, Ordering::SeqCst);
        self.shared.changed.notify_all();
        let worker = lock(&self.worker).take();
        if let Some(worker) = worker {
            let _ = worker.join();
        }
        // An approved pairing leaves its slot: the joiner still has to read
        // the sealed envelope, and the server expires the slot on its own.
        let approved = matches!(*lock(&self.shared.status), MemberStatus::Added { .. });
        if let Some(offer) = self.shared.offer.as_ref().filter(|_| !approved) {
            let request = HttpRequest {
                method: "DELETE",
                path: format!("/v1/pairing/{}", offer.slot),
                headers: vec![(
                    "Authorization".into(),
                    format!("Bearer {}", self.shared.token),
                )],
                body: None,
            };
            let _ = self.shared.client.send(&request);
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

fn run_member(shared: Arc<HostShared>, mut state: SetupState, client: Client) {
    run_member_with(shared, &mut state, &client);
}

fn run_member_with(shared: Arc<HostShared>, state: &mut SetupState, client: &Client) {
    let deadline = Instant::now() + PAIRING_WAIT;
    loop {
        if shared.cancelled.load(Ordering::SeqCst) {
            let _ = state.cancel();
            let _ = state.build_request().map(|request| client.send(&request));
            set_status(&shared, MemberStatus::Ended);
            return;
        }
        if Instant::now() >= deadline {
            set_status(
                &shared,
                MemberStatus::Failed {
                    code: "unreachable",
                    reason: "The pairing timed out.".into(),
                },
            );
            return;
        }
        if let Some(Next::Failed(error)) = state.tick(now_seconds()) {
            set_status(
                &shared,
                MemberStatus::Failed {
                    code: "pairing_expired",
                    reason: error.to_string(),
                },
            );
            return;
        }
        let request = match state.build_request() {
            Ok(request) => request,
            Err(error) => {
                set_status(
                    &shared,
                    MemberStatus::Failed {
                        code: "pairing_expired",
                        reason: error.to_string(),
                    },
                );
                return;
            }
        };
        let (status, body) = match client.send(&request) {
            Ok(response) => response,
            Err(error) => {
                set_status(
                    &shared,
                    MemberStatus::Failed {
                        code: "unreachable",
                        reason: error.to_string(),
                    },
                );
                return;
            }
        };
        match state.handle_response(status, &[], &body) {
            Next::Request(_) => {}
            Next::Wait { after, .. } => thread::sleep(after),
            Next::NeedApproval {
                name,
                fingerprint,
                session,
                public,
                signing: joiner_signing,
                joiner_device,
            } => {
                set_status(
                    &shared,
                    MemberStatus::Approve {
                        name: name.clone(),
                        fingerprint,
                        session,
                        public: public.clone(),
                        signing: joiner_signing.clone(),
                        joiner_device,
                    },
                );
                let (approved, grant) = match answer(&shared) {
                    Some(answer) => answer,
                    None => {
                        set_status(&shared, MemberStatus::Ended);
                        return;
                    }
                };
                let mut options = pkm_sync_setup::ApproveOptions::default();
                if approved {
                    match epoch_wraps(&shared, client, &public) {
                        Ok(wraps) => options.wraps = wraps,
                        Err(reason) => {
                            set_status(
                                &shared,
                                MemberStatus::Failed {
                                    code: "missing_epoch_key",
                                    reason,
                                },
                            );
                            let _ = state.approve(false);
                            let _ = state.build_request().map(|request| client.send(&request));
                            return;
                        }
                    }
                    if session {
                        options.lease_seconds = grant.lease_seconds;
                        options.read_only = grant.read_only;
                        options.bootstrap = grant.bootstrap;
                    }
                    // Chained member: sign the joiner's Add op and seal
                    // the pinned root for it (docs 4.9).
                    if !session {
                        if let (
                            Some(signing),
                            Some(trust),
                            Some(joiner_signing),
                            Some(joiner_device),
                        ) = (
                            &shared.signing,
                            &shared.trust,
                            &joiner_signing,
                            joiner_device,
                        ) {
                            let parents: Vec<String> = trust.op_ids.clone();
                            options.chain_add = Some(signing.sign_add(
                                parents,
                                joiner_device,
                                joiner_signing,
                                &public,
                            ));
                            options.root_signing_public = Some(trust.root_public.clone());
                        }
                    } else if let Some(trust) = &shared.trust {
                        options.root_signing_public = Some(trust.root_public.clone());
                    }
                }
                if state.approve_with(approved, options).is_err() {
                    set_status(&shared, MemberStatus::Ended);
                    return;
                }
            }
            Next::Done(SetupResult::Approved { name }) => {
                set_status(&shared, MemberStatus::Added { name });
                return;
            }
            Next::Done(SetupResult::Cancelled | SetupResult::Refused) => {
                set_status(&shared, MemberStatus::Ended);
                return;
            }
            Next::Done(_) => {
                set_status(
                    &shared,
                    MemberStatus::Failed {
                        code: "protocol",
                        reason: SetupError::Protocol.to_string(),
                    },
                );
                return;
            }
            Next::Failed(error) => {
                if error == pkm_sync_setup::SetupError::WrongCode {
                    send_wrong_code(client, &request);
                }
                let (code, reason) = failure(error);
                set_status(&shared, MemberStatus::Failed { code, reason });
                return;
            }
        }
    }
}

fn send_wrong_code(client: &Client, request: &HttpRequest) {
    let Some(slot) = request.path.split("/v1/pairing/").nth(1) else {
        return;
    };
    let Some(slot) = slot.split('/').next() else {
        return;
    };
    let body = serde_json::to_vec(&serde_json::json!({"data": STANDARD.encode(WRONG_CODE)}))
        .unwrap_or_default();
    let wrong = HttpRequest {
        method: "POST",
        path: format!("/v1/pairing/{slot}/messages"),
        headers: request.headers.clone(),
        body: Some(body),
    };
    let _ = client.send(&wrong);
}

/// The approval wraps: every stored canonical epoch key, sealed to the
/// joiner's wrapping public key.
fn epoch_wraps(
    shared: &HostShared,
    client: &Client,
    public: &str,
) -> Result<Vec<(String, String)>, String> {
    let request = HttpRequest {
        method: "GET",
        path: format!("/v1/vaults/{}/epochs", shared.vault),
        headers: vec![("Authorization".into(), format!("Bearer {}", shared.token))],
        body: None,
    };
    let (status, body) = client.send(&request).map_err(|error| error.to_string())?;
    if !(200..300).contains(&status) {
        return Err(format!("the epochs could not be read (HTTP {status})"));
    }
    let epochs: pkm_sync::Epochs =
        serde_json::from_slice(&body).map_err(|_| "the epochs are not valid".to_string())?;
    if epochs.epochs.is_empty() {
        return Ok(Vec::new());
    }
    let wrapping = shared
        .wrapping
        .as_ref()
        .ok_or_else(|| "this device has no wrapping key for the rotated vault key".to_string())?;
    crate::wrapping::wraps_for_new_device(wrapping, &epochs, public)
}

fn answer(shared: &HostShared) -> Option<(bool, SessionApproval)> {
    let deadline = Instant::now() + ANSWER_WAIT;
    loop {
        if shared.cancelled.load(Ordering::SeqCst) {
            return None;
        }
        if let Some(answer) = lock(&shared.answer).clone() {
            return Some(answer);
        }
        let now = Instant::now();
        if now >= deadline {
            return Some((false, SessionApproval::default()));
        }
        let wait = (deadline - now).min(Duration::from_millis(200));
        let guard = lock(&shared.answer);
        let _ = shared.changed.wait_timeout(guard, wait);
    }
}

fn failure(error: pkm_sync_setup::SetupError) -> (&'static str, String) {
    let code = match error {
        pkm_sync_setup::SetupError::WrongCode => "wrong_code",
        pkm_sync_setup::SetupError::PairingExpired => "pairing_expired",
        pkm_sync_setup::SetupError::Unreachable => "unreachable",
        _ => "protocol",
    };
    (code, error.to_string())
}

/// Joins as a web session, as the browser does in web server mode. Native
/// clients use it only in tests and tools; the credentials carry the grant.
pub fn join_session(
    input: &str,
    code: &str,
    device_name: &str,
) -> Result<ServerCredentials, SetupError> {
    join_session_with_ca(input, code, device_name, None)
}

/// Like [`join_session`], trusting an additional private CA.
pub fn join_session_with_ca(
    input: &str,
    code: &str,
    device_name: &str,
    ca_pem: Option<&[u8]>,
) -> Result<ServerCredentials, SetupError> {
    let (base, _) = split_address(input)?;
    let client = Client::new_with_ca(&base, ca_pem)?;
    let wrapping_key = WrappingKey::generate().map_err(|_| SetupError::Failed)?;
    let signing_key = crate::DeviceSigningKey::generate().map_err(|_| SetupError::Failed)?;
    let state = SetupState::join_session(
        input,
        code,
        device_name,
        wrapping_key.public_hex(),
        signing_key.public_hex(),
    )
    .map_err(core_error)?;
    match drive(state, &client)? {
        SetupResult::Joined(found) => {
            Ok(credentials(client.base, found, wrapping_key, signing_key))
        }
        _ => Err(SetupError::Protocol),
    }
}

/// Joins a server vault from a link, or from a bare server address while
/// exactly one slot is active. The code is typed by the user; it is never
/// logged or put in an error.
pub fn join(input: &str, code: &str, device_name: &str) -> Result<ServerCredentials, SetupError> {
    join_with_ca(input, code, device_name, None)
}

/// Like [`join`], trusting an additional private CA.
pub fn join_with_ca(
    input: &str,
    code: &str,
    device_name: &str,
    ca_pem: Option<&[u8]>,
) -> Result<ServerCredentials, SetupError> {
    let (base, _) = split_address(input)?;
    let client = Client::new_with_ca(&base, ca_pem)?;
    let wrapping_key = WrappingKey::generate().map_err(|_| SetupError::Failed)?;
    let signing_key = crate::DeviceSigningKey::generate().map_err(|_| SetupError::Failed)?;
    let device_id = DeviceId::from_bytes({
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes).map_err(|_| SetupError::Failed)?;
        bytes
    });
    let state = SetupState::join_chained(
        input,
        code,
        device_name,
        wrapping_key.public_hex(),
        signing_key.public_hex(),
        device_id,
    )
    .map_err(core_error)?;
    match drive(state, &client)? {
        SetupResult::Joined(found) => {
            // Seed trust from the envelope root; the chain fetch on
            // first sync completes the member set (docs 4.9).
            let mut out = credentials(client.base, found, wrapping_key, signing_key);
            if let Some(root) = out.root_signing_public.clone() {
                let mut trust = crate::PinnedTrust::new_from_root(root);
                trust.members.insert(
                    device_id,
                    pkm_sync::chain::MemberKeys {
                        signing: out.signing_key.public_hex(),
                        wrapping: out.wrapping_key.public_hex(),
                    },
                );
                out.trust = Some(trust);
            }
            Ok(out)
        }
        _ => Err(SetupError::Protocol),
    }
}

fn now_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// The server's device list for Settings → Sync.
pub fn devices(server: &str, vault: VaultId, token: &str) -> Result<Vec<DeviceInfo>, SetupError> {
    devices_with_ca(server, vault, token, None)
}

/// Like [`devices`], trusting an additional private CA.
pub fn devices_with_ca(
    server: &str,
    vault: VaultId,
    token: &str,
    ca_pem: Option<&[u8]>,
) -> Result<Vec<DeviceInfo>, SetupError> {
    let client = Client::new_with_ca(server, ca_pem)?;
    let state = SetupState::devices(server, vault, token).map_err(core_error)?;
    match drive(state, &client)? {
        SetupResult::Devices(list) => Ok(list.into_iter().map(device_info).collect()),
        _ => Err(SetupError::DeviceList),
    }
}

fn device_info(info: CoreDeviceInfo) -> DeviceInfo {
    DeviceInfo {
        device: info.device,
        name: info.name,
        revoked: info.revoked,
    }
}

pub fn revoke(
    server: &str,
    vault: VaultId,
    token: &str,
    device: DeviceId,
) -> Result<(), SetupError> {
    revoke_with_ca(server, vault, token, device, None)
}

/// Like [`revoke`], trusting an additional private CA.
pub fn revoke_with_ca(
    server: &str,
    vault: VaultId,
    token: &str,
    device: DeviceId,
    ca_pem: Option<&[u8]>,
) -> Result<(), SetupError> {
    let client = Client::new_with_ca(server, ca_pem)?;
    let state = SetupState::remove(server, vault, token, device).map_err(core_error)?;
    match drive(state, &client)? {
        SetupResult::Removed => Ok(()),
        _ => Err(SetupError::DeviceRemove),
    }
}

/// A small helper for tests and callers that want the fingerprint style the
/// member screen shows.
pub fn fingerprint(public_hex: &str) -> String {
    public_hex.chars().take(16).collect()
}
