//! Setting up serverless sync from an app: the recovery kit, the member
//! side of pairing, and the newcomer's join.
//!
//! The member shows the code and the newcomer types it; LAN discovery only
//! finds the member's address. Recovery words stay in memory and in the one
//! file the user saves; they are never logged, put in status, or written to
//! app settings.

use std::{
    collections::BTreeSet,
    fs::OpenOptions,
    io::{self, Write},
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream, UdpSocket},
    path::Path,
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use pkm_mesh::{
    InvalidKit, MemberKey, RecoveryKit,
    pairing::{self, PairError},
};
use pkm_vault_fs::Vault;
use serde::Serialize;

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

use crate::{
    contacts::{self, Via},
    discovery,
    noise::NoiseConn,
    service::MeshService,
    state::{MeshState, StateError},
};

/// The UDP port docs/p2p.md uses for LAN discovery.
pub const DISCOVERY_PORT: u16 = 7421;

/// The first header line of a saved recovery kit. It says what the file is,
/// not what is in it.
const KIT_HEADER: &str = "Frostflake device group recovery kit. Keep this file private and safe; it can restore access if devices are lost.";

/// The suggested name of the saved kit on every platform.
pub const KIT_FILE_NAME: &str = "Frostflake recovery kit.txt";

/// The exact bytes of a saved kit: one header line, then the words on one
/// line. Kept apart from the file so an Android content URI can write the
/// same bytes; the words never go through a log or an error message.
pub fn kit_file_bytes(words: &[&str]) -> Vec<u8> {
    format!("{KIT_HEADER}\n{}\n", words.join(" ")).into_bytes()
}

/// A recovery kit made for a new device group, kept in memory until the
/// group exists. It deliberately has no Debug, Display, or Serialize.
pub struct KitDraft {
    kit: RecoveryKit,
    challenge: [usize; 3],
}

impl KitDraft {
    pub fn new() -> Self {
        Self {
            kit: RecoveryKit::generate(),
            challenge: random_challenge(),
        }
    }

    /// Restores an existing kit from its words and optional passphrase.
    /// The derived keys are exactly the ones the kit was made with; a wrong
    /// passphrase derives different ones and the vault refuses them, so no
    /// local check can tell a wrong passphrase from a different kit.
    pub fn restore(words: &str, passphrase: &str) -> Result<Self, InvalidKit> {
        let kit = if passphrase.is_empty() {
            RecoveryKit::from_words(words)?
        } else {
            RecoveryKit::from_words_with_passphrase(words, passphrase)?
        };
        Ok(Self {
            kit,
            challenge: random_challenge(),
        })
    }

    /// A draft whose keys need the words and this passphrase. An empty
    /// passphrase is the ordinary, unprotected kit.
    pub fn new_with_passphrase(passphrase: &str) -> Self {
        if passphrase.is_empty() {
            return Self::new();
        }
        Self {
            kit: RecoveryKit::generate_with_passphrase(passphrase),
            challenge: random_challenge(),
        }
    }

    /// The 24 words, for the screen only.
    pub fn words(&self) -> Vec<&'static str> {
        self.kit.words()
    }

    /// The kit itself, for a restore unwrapping the vault's epoch keys
    /// from their recovery wraps at setup time. Never logged or stored.
    pub fn kit(&self) -> &RecoveryKit {
        &self.kit
    }

    /// Three distinct random positions (0-based, sorted) the user re-types
    /// when they did not save the file. Fixed for this draft.
    pub fn challenge(&self) -> [usize; 3] {
        self.challenge
    }

    /// The key that server sync derives from this kit. It is never printed;
    /// the caller stores it in the system keyring.
    pub fn server_content_key(&self) -> [u8; 32] {
        self.kit.server_content_key("")
    }

    /// The public half of the kit's recovery wrapping key, stored with the
    /// server vault so every rotation can seal an epoch to the kit.
    pub fn recovery_public(&self) -> String {
        self.kit.recovery_public("")
    }

    /// The vault owner signing secret derived from this kit (docs 4.9).
    /// Used only to sign the key-chain genesis at claim or root changes
    /// on restore; never printed or stored long-term.
    pub fn owner_signing_key(&self) -> [u8; 32] {
        self.kit.owner_signing_secret("")
    }

    /// Whether `answers` (in challenge order) match, ignoring case and
    /// surrounding spaces.
    pub fn confirms(&self, answers: &[String]) -> bool {
        if answers.len() != self.challenge.len() {
            return false;
        }
        let words = self.kit.words();
        self.challenge
            .iter()
            .zip(answers)
            .all(|(position, answer)| answer.trim().eq_ignore_ascii_case(words[*position]))
    }

    /// The bytes a save dialog writes, whether the target is a path or an
    /// Android content URI.
    pub fn file_bytes(&self) -> Vec<u8> {
        kit_file_bytes(&self.kit.words())
    }

    /// Saves the words to a new file only the user can read. Refuses an
    /// existing file.
    pub fn save(&self, file: &Path) -> io::Result<()> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);
        let mut handle = options.open(file)?;
        handle.write_all(&self.file_bytes())?;
        handle.sync_all()
    }

    /// Creates the group's first device in `state_dir` named `name` (root
    /// key with an empty passphrase, as `pkm-mesh create` does).
    pub fn create_group(&self, state_dir: &Path, name: &str) -> Result<MeshState, StateError> {
        MeshState::create_first(state_dir, &self.kit.root_key(""), name)
    }
}

impl Default for KitDraft {
    fn default() -> Self {
        Self::new()
    }
}

fn random_challenge() -> [usize; 3] {
    loop {
        let mut bytes = [0u8; 8];
        getrandom::fill(&mut bytes).expect("the system random generator works");
        let value = u64::from_be_bytes(bytes);
        let first = (value % 24) as usize;
        let second = ((value / 24) % 24) as usize;
        let third = ((value / (24 * 24)) % 24) as usize;
        if first != second && first != third && second != third {
            let mut positions = [first, second, third];
            positions.sort_unstable();
            return positions;
        }
    }
}

/// What the member device's screen shows while adding a device.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum PairingStatus {
    /// Waiting for the new device; `addresses` are this device's LAN
    /// `IP:PORT` for typing in when discovery cannot find it.
    Waiting {
        code: String,
        addresses: Vec<String>,
        expires_at: u64,
    },
    /// The new device proved the code: approve it by name and fingerprint
    /// (first 16 hex digits of its key, as the device map shows).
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
    /// The pairing window ended without a new device.
    Ended,
    /// The pairing ended with a reason that is safe to show.
    Failed {
        reason: String,
    },
}

/// The member side of one pairing window. Drop or [`PairingHost::cancel`]
/// closes the listener and joins the worker, so no request outlives it.
pub struct PairingHost {
    shared: Arc<HostShared>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

struct HostShared {
    service: Arc<MeshService>,
    server_key: Option<[u8; 32]>,
    status: Mutex<PairingStatus>,
    answer: Mutex<Option<bool>>,
    approved_name: Mutex<Option<String>>,
    cancelled: AtomicBool,
    changed: Condvar,
}

impl PairingHost {
    /// Opens a pairing window on `listen_host:0` for `lifetime`, announcing
    /// a beacon to `announce` when given.
    pub fn open(
        service: Arc<MeshService>,
        listen_host: &str,
        announce: Option<SocketAddr>,
        lifetime: Duration,
        server_key: Option<[u8; 32]>,
    ) -> io::Result<Arc<Self>> {
        let listener = TcpListener::bind((listen_host, 0))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let code = pairing::new_code();
        let expires_at = contacts::now().saturating_add(lifetime.as_secs());
        let shared = Arc::new(HostShared {
            service,
            server_key,
            status: Mutex::new(PairingStatus::Waiting {
                code: code.clone(),
                addresses: addresses_for(listen_host, port),
                expires_at,
            }),
            answer: Mutex::new(None),
            approved_name: Mutex::new(None),
            cancelled: AtomicBool::new(false),
            changed: Condvar::new(),
        });
        let mut beacon = None;
        if let Some(target) = announce {
            let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))?;
            if target.is_ipv4() {
                socket.set_broadcast(true)?;
            }
            // A phone may not hear broadcasts, but it hears an answer to its
            // own call. A port that is taken only costs that second way.
            let calls = discovery::is_broadcast(target)
                .then(|| discovery::socket(target.port()).ok())
                .flatten();
            if let Some(calls) = &calls {
                calls.set_nonblocking(true)?;
            }
            beacon = Some(Beacon {
                socket,
                target,
                calls,
            });
        }
        let deadline = Instant::now() + lifetime;
        let worker_shared = Arc::clone(&shared);
        let worker = thread::spawn(move || {
            run_host(worker_shared, listener, code, deadline, beacon, port);
        });
        Ok(Arc::new(Self {
            shared,
            worker: Mutex::new(Some(worker)),
        }))
    }

    /// The current status, safe to show or serialize: a code only while
    /// waiting, a fingerprint after the code proved, and no key material.
    pub fn status(&self) -> PairingStatus {
        self.shared
            .status
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Approves (`true`) or declines (`false`) the named device.
    pub fn answer(&self, approve: bool) {
        let status = self.shared.status.lock().unwrap_or_else(|e| e.into_inner());
        if matches!(*status, PairingStatus::Approve { .. }) {
            *self.shared.answer.lock().unwrap_or_else(|e| e.into_inner()) = Some(approve);
            self.shared.changed.notify_all();
        }
    }

    /// Ends the window now: closes the listener, stops the beacon, and waits
    /// for the worker.
    pub fn cancel(&self) {
        self.shared.cancelled.store(true, Ordering::SeqCst);
        self.shared.changed.notify_all();
        let worker = self.worker.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(worker) = worker {
            let _ = worker.join();
        }
        *self.shared.status.lock().unwrap_or_else(|e| e.into_inner()) = PairingStatus::Ended;
    }
}

impl Drop for PairingHost {
    fn drop(&mut self) {
        self.cancel();
    }
}

fn set_status(shared: &HostShared, status: PairingStatus) {
    *shared.status.lock().unwrap_or_else(|e| e.into_inner()) = status;
}

/// How a waiting member is found: it calls every second and answers calls.
struct Beacon {
    socket: UdpSocket,
    target: SocketAddr,
    calls: Option<UdpSocket>,
}

fn run_host(
    shared: Arc<HostShared>,
    listener: TcpListener,
    code: String,
    deadline: Instant,
    found_by: Option<Beacon>,
    port: u16,
) {
    let mut next_beacon = Instant::now();
    let packet = beacon(pairing_instance(), port);
    loop {
        if shared.cancelled.load(Ordering::SeqCst) || Instant::now() >= deadline {
            set_status(&shared, PairingStatus::Ended);
            return;
        }
        if let Some(found_by) = &found_by {
            if Instant::now() >= next_beacon {
                let _ = discovery::send(&found_by.socket, &packet, found_by.target);
                next_beacon = Instant::now() + Duration::from_secs(1);
            }
            if let Some(calls) = &found_by.calls {
                let mut buffer = [0u8; 64];
                // At most a few in each turn, so calls never hold up pairing.
                for _ in 0..16 {
                    let Ok((length, from)) = calls.recv_from(&mut buffer) else {
                        break;
                    };
                    if &buffer[..length] == CALL {
                        let _ = found_by.socket.send_to(&packet, from);
                    }
                }
            }
        }
        match listener.accept() {
            Ok((stream, _)) => {
                match serve_member(&shared, stream, &code) {
                    Ok(name) => {
                        set_status(&shared, PairingStatus::Added { name });
                        shared.service.round_soon();
                    }
                    Err(reason) => set_status(&shared, PairingStatus::Failed { reason }),
                }
                return;
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(50));
            }
            Err(error) => {
                set_status(
                    &shared,
                    PairingStatus::Failed {
                        reason: format!("The pairing listener stopped: {error}"),
                    },
                );
                return;
            }
        }
    }
}

fn serve_member(shared: &HostShared, stream: TcpStream, code: &str) -> Result<String, String> {
    stream
        .set_nonblocking(false)
        .map_err(|error| error.to_string())?;
    let control = stream.try_clone().map_err(|error| error.to_string())?;
    let mut conn = NoiseConn::handshake(stream, false).map_err(|error| {
        if shared.cancelled.load(Ordering::SeqCst) {
            "The pairing was cancelled.".to_owned()
        } else {
            format!("The new device did not complete a secure connection: {error}")
        }
    })?;
    control
        .set_read_timeout(Some(Duration::from_secs(30)))
        .map_err(|error| error.to_string())?;
    control
        .set_write_timeout(Some(Duration::from_secs(30)))
        .map_err(|error| error.to_string())?;
    let mut approve = |name: &str, key: &MemberKey| shared.approve(name, key);
    match shared
        .service
        .host_pairing(&mut conn, code, shared.server_key, &mut approve)
    {
        Ok(_) => shared
            .approved_name
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| "The new device was added without a name.".to_owned()),
        Err(error) => Err(pair_error_text(error, shared)),
    }
}

impl HostShared {
    fn approve(&self, name: &str, key: &MemberKey) -> Option<String> {
        if self.cancelled.load(Ordering::SeqCst) {
            return None;
        }
        let fingerprint = key.hex()[..16].to_owned();
        *self.status.lock().unwrap_or_else(|e| e.into_inner()) = PairingStatus::Approve {
            name: name.to_owned(),
            fingerprint,
        };
        let deadline = Instant::now() + Duration::from_secs(120);
        let mut answer = self.answer.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if self.cancelled.load(Ordering::SeqCst) {
                return None;
            }
            if let Some(approve) = *answer {
                if approve {
                    *self.approved_name.lock().unwrap_or_else(|e| e.into_inner()) =
                        Some(name.to_owned());
                    *self.status.lock().unwrap_or_else(|e| e.into_inner()) =
                        PairingStatus::Syncing {
                            name: name.to_owned(),
                        };
                    return Some(name.to_owned());
                }
                return None;
            }
            let now = Instant::now();
            if now >= deadline {
                return None;
            }
            let wait = (deadline - now).min(Duration::from_millis(250));
            let (guard, _) = self
                .changed
                .wait_timeout(answer, wait)
                .unwrap_or_else(|e| e.into_inner());
            answer = guard;
        }
    }
}

fn pair_error_text(error: PairError, shared: &HostShared) -> String {
    if shared.cancelled.load(Ordering::SeqCst) {
        return "The pairing was cancelled.".to_owned();
    }
    match error {
        PairError::WrongCode => "The code did not match. Start a new pairing.".to_owned(),
        PairError::Declined => "The new device was declined.".to_owned(),
        PairError::NotAMember => "This device is no longer a member of the group.".to_owned(),
        PairError::Protocol => {
            "The new device sent something this device did not understand.".to_owned()
        }
        PairError::Io(error) => format!("The connection to the new device failed: {error}"),
        PairError::Roster(_) => "The group did not accept the new device.".to_owned(),
    }
}

/// A bad result from [`join_group`], with text safe to show and log.
#[derive(Debug)]
pub enum JoinError {
    /// The member could not be reached at that address.
    Unreachable(String),
    WrongCode,
    Declined,
    /// This folder already holds a device.
    Exists,
    /// The pairing started but did not finish.
    Failed(String),
}

impl std::fmt::Display for JoinError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unreachable(reason) => {
                write!(formatter, "Could not reach the other device: {reason}")
            }
            Self::WrongCode => write!(
                formatter,
                "The code did not match. Ask for a new code and try again."
            ),
            Self::Declined => write!(formatter, "The other device declined this device."),
            Self::Exists => write!(formatter, "This folder already holds a device."),
            Self::Failed(reason) => write!(formatter, "Pairing failed: {reason}"),
        }
    }
}

impl std::error::Error for JoinError {}

/// Joins a group from the newcomer's side: connect to the member, type its
/// code, and receive the vault over the same connection.
pub fn join_group(
    state_dir: &Path,
    vault: &Vault,
    address: &str,
    code: &str,
    name: &str,
) -> Result<MeshState, JoinError> {
    join_group_with_server_key(state_dir, vault, address, code, name).map(|(state, _)| state)
}

/// Joins a group and returns the server content key when the member sent
/// it in the version 2 pairing payload.
pub fn join_group_with_server_key(
    state_dir: &Path,
    vault: &Vault,
    address: &str,
    code: &str,
    name: &str,
) -> Result<(MeshState, Option<[u8; 32]>), JoinError> {
    if MeshState::exists(state_dir) {
        return Err(JoinError::Exists);
    }
    let address: SocketAddr = address
        .parse()
        .map_err(|_| JoinError::Unreachable("The address is not valid.".to_owned()))?;
    let stream =
        TcpStream::connect_timeout(&address, Duration::from_secs(15)).map_err(|error| {
            JoinError::Unreachable(format!("Could not connect to {address}: {error}"))
        })?;
    let control = stream
        .try_clone()
        .map_err(|error| JoinError::Unreachable(error.to_string()))?;
    let mut conn = NoiseConn::handshake(stream, true)
        .map_err(|error| JoinError::Unreachable(format!("Secure connection failed: {error}")))?;
    control
        .set_read_timeout(Some(Duration::from_secs(180)))
        .map_err(|error| JoinError::Unreachable(error.to_string()))?;
    control
        .set_write_timeout(Some(Duration::from_secs(30)))
        .map_err(|error| JoinError::Unreachable(error.to_string()))?;
    let (device, server_key) =
        pairing::join_with_server_key(&mut conn, code, name, pkm_mesh::DeviceKey::generate())
            .map_err(join_error)?;
    let mut state = MeshState::create_paired(state_dir, device).map_err(|error| match error {
        StateError::Exists => JoinError::Exists,
        other => JoinError::Failed(other.to_string()),
    })?;
    let outcome = state
        .sync_over(&mut conn, true)
        .map_err(|error| JoinError::Failed(format!("The first sync failed: {error:?}")))?;
    state
        .reconcile(vault)
        .map_err(|error| JoinError::Failed(format!("The first vault sync failed: {error}")))?;
    state
        .record_contact(outcome.peer, Via::Lan, &outcome)
        .map_err(|error| {
            JoinError::Failed(format!(
                "The device was added but its contact was not saved: {error}"
            ))
        })?;
    Ok((state, server_key))
}

fn join_error(error: PairError) -> JoinError {
    match error {
        PairError::WrongCode => JoinError::WrongCode,
        PairError::Declined => JoinError::Declined,
        PairError::NotAMember => {
            JoinError::Failed("The other device is no longer a member.".into())
        }
        PairError::Protocol => {
            JoinError::Failed("The other device sent something unexpected.".into())
        }
        PairError::Io(error) => JoinError::Failed(format!("The connection failed: {error}")),
        PairError::Roster(_) => JoinError::Failed("The group did not accept this device.".into()),
    }
}

/// What this device can suggest as its name, without a dialog: the machine's
/// own name, shortened and stripped of control characters.
pub fn suggested_device_name() -> String {
    let raw = std::fs::read_to_string("/etc/hostname")
        .ok()
        .or_else(|| std::env::var("HOSTNAME").ok())
        .or_else(|| std::env::var("COMPUTERNAME").ok())
        .unwrap_or_default();
    let mut name = String::new();
    for character in raw.trim().chars() {
        if character.is_control() || name.len() + character.len_utf8() > pkm_mesh::pairing::MAX_NAME
        {
            continue;
        }
        name.push(character);
    }
    if name.trim().is_empty() {
        "This device".to_owned()
    } else {
        name
    }
}

/// The LAN address to show while discovery cannot find the member. A
/// concrete listen host is used as written; an unspecified one uses the
/// address a UDP route to TEST-NET-1 would leave from, without sending a
/// packet. A loopback, unspecified, or failed probe produces no address.
pub(crate) fn addresses_for(host: &str, port: u16) -> Vec<String> {
    if let Ok(ip) = host.parse::<IpAddr>()
        && !ip.is_unspecified()
    {
        return vec![SocketAddr::new(ip, port).to_string()];
    }
    let primary = primary_lan_ip();
    // With a VPN on, the usual route leaves from an address the other device
    // cannot reach, so every local network's address is shown.
    let mut own: Vec<IpAddr> = discovery::networks()
        .into_iter()
        .map(|(address, _)| IpAddr::V4(address))
        .collect();
    if own.is_empty() {
        own.extend(primary);
    }
    own.sort_by_key(|ip| Some(*ip) != primary);
    own.into_iter()
        .map(|ip| SocketAddr::new(ip, port).to_string())
        .collect()
}

pub(crate) fn primary_lan_ip() -> Option<IpAddr> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
    let ip = socket.local_addr().ok()?.ip();
    if ip.is_unspecified() || ip.is_loopback() {
        return None;
    }
    Some(ip)
}

/// The fixed, unencrypted pairing beacon: a prefix, version, process
/// instance, and listener port. No code, name, address, or key.
pub const BEACON: usize = 8 + 1 + 8 + 2;
const BEACON_PREFIX: &[u8; 8] = b"pkm-pair";
const BEACON_VERSION: u8 = 1;

/// What a newcomer calls out; a waiting member answers with its beacon. It
/// says nothing about the device that calls.
const CALL: &[u8] = b"pkm-seek\x01";

/// Pairing beacons use an instance that is deliberately not the service's
/// discovery instance, so a member and a newcomer in one process (tests)
/// do not discard each other's datagrams.
fn pairing_instance() -> u64 {
    discovery::instance().wrapping_add(1)
}

pub fn beacon(instance: u64, port: u16) -> [u8; BEACON] {
    let mut packet = [0u8; BEACON];
    packet[..8].copy_from_slice(BEACON_PREFIX);
    packet[8] = BEACON_VERSION;
    packet[9..17].copy_from_slice(&instance.to_be_bytes());
    packet[17..].copy_from_slice(&port.to_be_bytes());
    packet
}

pub fn decode_beacon(datagram: &[u8], own_instance: u64) -> Option<u16> {
    if datagram.len() != BEACON || &datagram[..8] != BEACON_PREFIX || datagram[8] != BEACON_VERSION
    {
        return None;
    }
    let instance = u64::from_be_bytes(datagram[9..17].try_into().ok()?);
    if instance == own_instance {
        return None;
    }
    let port = u16::from_be_bytes(datagram[17..].try_into().ok()?);
    (port != 0).then_some(port)
}

/// Calls for waiting members on `port` and listens for their beacons,
/// returning each sender's address with the listener port from its packet.
pub fn find_pairing(port: u16, wait: Duration) -> io::Result<Vec<SocketAddr>> {
    find_pairing_at(SocketAddr::from((Ipv4Addr::BROADCAST, port)), wait)
}

/// [`find_pairing`] with the address the calls go to.
pub fn find_pairing_at(to: SocketAddr, wait: Duration) -> io::Result<Vec<SocketAddr>> {
    if wait.is_zero() {
        return Ok(Vec::new());
    }
    let calling = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))?;
    calling.set_broadcast(true)?;
    // Hearing beacons needs the shared port; answers to calls do not.
    let shared = discovery::socket(to.port()).ok();
    let sockets: Vec<&UdpSocket> = shared.iter().chain([&calling]).collect();
    for socket in &sockets {
        socket.set_nonblocking(true)?;
    }
    let deadline = Instant::now() + wait;
    let own = crate::discovery::instance();
    let mut found = BTreeSet::new();
    let mut buffer = [0u8; 64];
    let mut next_call = Instant::now();
    let mut called = shared.is_some();
    while Instant::now() < deadline {
        if Instant::now() >= next_call {
            match discovery::send(&calling, CALL, to) {
                Ok(()) => called = true,
                // Neither way works, so nothing could ever be found.
                Err(error) if !called => return Err(error),
                Err(_) => {}
            }
            next_call = Instant::now() + Duration::from_millis(500);
        }
        for socket in &sockets {
            // A refused earlier call may show up here on Windows; it is no answer.
            while let Ok((length, from)) = socket.recv_from(&mut buffer) {
                if let Some(listener_port) = decode_beacon(&buffer[..length], own) {
                    found.insert(SocketAddr::new(from.ip(), listener_port));
                }
                if Instant::now() >= deadline {
                    break;
                }
            }
        }
        thread::sleep(Duration::from_millis(25));
    }
    Ok(found.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_concrete_host_is_shown_as_written() {
        assert_eq!(addresses_for("127.0.0.1", 7421), vec!["127.0.0.1:7421"]);
        assert_eq!(addresses_for("::1", 7421), vec!["[::1]:7421"]);
    }

    #[test]
    fn restoring_a_kit_round_trips_its_derived_keys() {
        let made = KitDraft::new_with_passphrase("a private phrase");
        let words = made.words().join(" ");
        let restored = KitDraft::restore(&words, "a private phrase").expect("the kit restores");
        assert_eq!(restored.server_content_key(), made.server_content_key());
        assert_eq!(restored.recovery_public(), made.recovery_public());
        assert_eq!(restored.owner_signing_key(), made.owner_signing_key());

        let plain = KitDraft::new();
        let plain_words = plain.words().join(" ");
        let restored =
            KitDraft::restore(&plain_words, "").expect("a kit without a passphrase restores");
        assert_eq!(restored.server_content_key(), plain.server_content_key());
        assert_eq!(restored.recovery_public(), plain.recovery_public());
    }

    #[test]
    fn a_wrong_or_missing_passphrase_derives_different_keys() {
        let made = KitDraft::new_with_passphrase("a private phrase");
        let words = made.words().join(" ");
        let wrong = KitDraft::restore(&words, "another phrase").expect("the words still parse");
        assert_ne!(wrong.recovery_public(), made.recovery_public());
        assert_ne!(wrong.server_content_key(), made.server_content_key());
        let missing = KitDraft::restore(&words, "").expect("the words still parse");
        assert_ne!(missing.recovery_public(), made.recovery_public());
    }

    #[test]
    fn kit_file_name_is_stable() {
        assert_eq!(KIT_FILE_NAME, "Frostflake recovery kit.txt");
    }

    #[test]
    fn kit_bytes_have_one_header_line_and_one_word_line() {
        let bytes = kit_file_bytes(&["alpha", "beta", "gamma"]);
        let text = String::from_utf8(bytes).expect("the kit is UTF-8");
        assert_eq!(text, format!("{KIT_HEADER}\nalpha beta gamma\n"));
    }

    #[test]
    fn save_writes_the_same_bytes_and_refuses_to_overwrite() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = dir.path().join(KIT_FILE_NAME);
        let draft = KitDraft::new();
        draft.save(&path).expect("the first save works");
        assert!(
            std::fs::read(&path).expect("the file is readable") == draft.file_bytes(),
            "saved bytes differ from the kit bytes"
        );
        assert!(
            draft.save(&path).is_err(),
            "a second save must not overwrite a kit"
        );
    }
}
