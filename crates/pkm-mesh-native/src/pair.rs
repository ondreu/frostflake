//! Adding a device: one shows a code, the other scans or types it, both
//! confirm (`pkm_mesh::handshake` is what they say to each other).
//!
//! Nobody picks a way to connect. The waiting device can be reached on the
//! local network and on a relay at the same time, and the new device tries
//! everything it knows at once: the addresses in the QR code, a call on the
//! local network (to everybody, and to each neighbour for routers that pass
//! no broadcasts), and the relay. The first way that leads to a device with
//! the same code wins.
//!
//! Connections that fail before the code was proved cost nothing: the window
//! stays open for the next one. Five wrong codes or ten minutes end it. The
//! new device counts too: see [`Tries`].

use std::{
    collections::BTreeSet,
    io,
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream, UdpSocket},
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex, MutexGuard,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use pkm_mesh::{
    Device, DeviceKey, MemberKey, Signer,
    handshake::{self, Answer, Gift, GreetError, Host, Info, Notice, PairError, Say},
    session::Conn,
};
use pkm_pairing::{Code, CodeError, MAX_WRONG};
use pkm_vault_fs::Vault;
use serde::Serialize;

use crate::{
    contacts::{self, Via},
    discovery,
    internet::{Internet, InternetConn, OpenMeeting, RelayState},
    noise::{IDLE_TIMEOUT, NoiseConn},
    relay::{PUBLIC, PUBLIC_HOST, RelayChoice, RelayLink},
    service::{MeshService, PairingCall},
    setup::addresses_for,
    state::{MeshState, StateError, create_private, sync_folder},
};

/// How long a code works.
pub const LIFETIME: Duration = Duration::from_secs(10 * 60);
/// How long after its end a window still tells callers that it is over.
const AFTERWARDS: Duration = Duration::from_secs(10 * 60);
/// How many connections a window serves at once.
const MAX_SERVED: usize = 8;
/// How long the new device looks for the other one.
pub const SEARCH: Duration = Duration::from_secs(30);
/// How long a relay may take to answer before the path to it is made anew.
const RELAY_PATIENCE: Duration = Duration::from_secs(6);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(4);
/// The most addresses a QR code may name.
const MAX_ADDRESSES: usize = 8;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

// --- what is scanned or typed -------------------------------------------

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

// --- finding each other on the local network ----------------------------

const SEEK: &[u8; 8] = b"pkm-seek";
const HERE: &[u8; 8] = b"pkm-here";
const VERSION: u8 = 2;
/// Prefix, version, tag, port. A call has the same length, so an answer is
/// never larger than what asked for it.
pub const PACKET: usize = 8 + 1 + 8 + 2;

fn packet(prefix: &[u8; 8], tag: &[u8; 8], port: u16) -> [u8; PACKET] {
    let mut out = [0u8; PACKET];
    out[..8].copy_from_slice(prefix);
    out[8] = VERSION;
    out[9..17].copy_from_slice(tag);
    out[17..].copy_from_slice(&port.to_be_bytes());
    out
}

fn unpack(datagram: &[u8], prefix: &[u8; 8]) -> Option<([u8; 8], u16)> {
    let datagram: &[u8; PACKET] = datagram.try_into().ok()?;
    if &datagram[..8] != prefix || datagram[8] != VERSION {
        return None;
    }
    let port = u16::from_be_bytes([datagram[17], datagram[18]]);
    Some((datagram[9..17].try_into().ok()?, port))
}

/// The tag a new device calls for, if the datagram is such a call.
pub(crate) fn called(datagram: &[u8]) -> Option<[u8; 8]> {
    unpack(datagram, SEEK).map(|(tag, _)| tag)
}

/// "The device with this tag waits here, on this port."
pub(crate) fn here(tag: &[u8; 8], port: u16) -> [u8; PACKET] {
    packet(HERE, tag, port)
}

// --- the member's side ---------------------------------------------------

/// How the other device was reached.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Way {
    Network,
    Relay,
}

/// What the screen of the device that shows the code shows.
#[derive(Clone, Serialize, PartialEq)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum PairingStatus {
    Waiting {
        /// To type, as `ABC-DEF-GHJ`.
        code: String,
        /// The text of the QR code, for whoever draws it. It holds the relay's
        /// token, so it goes nowhere else.
        #[serde(skip)]
        invite: String,
        expires_at: u64,
        /// Wrong codes so far.
        wrong: u8,
        /// A device proved the code and then went away.
        left: bool,
        /// The relays the window can also be reached through.
        relays: Vec<RelayStanding>,
    },
    /// A device proved the code. `fingerprint` is shown on both screens.
    Approve {
        name: String,
        fingerprint: String,
        way: Way,
        /// The host of a relay both devices will use from now on, when this
        /// one used none and they met there.
        relay_added: Option<String>,
        /// This side's user has confirmed; the other one has not.
        confirmed: bool,
    },
    Syncing {
        name: String,
    },
    Added {
        name: String,
        /// The project's relay is used from now on, because it is the only
        /// way these two devices met and none was set.
        relay_added: Option<String>,
    },
    /// Closed on this device.
    Ended,
    Failed {
        problem: HostProblem,
    },
}

/// Without the code.
impl std::fmt::Debug for PairingStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Waiting { .. } => "Waiting",
            Self::Approve { .. } => "Approve",
            Self::Syncing { .. } => "Syncing",
            Self::Added { .. } => "Added",
            Self::Ended => "Ended",
            Self::Failed { problem } => return write!(f, "Failed({problem:?})"),
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RelayStanding {
    pub host: String,
    /// `connecting`, `connected`, `refused` or `unreachable`.
    pub state: &'static str,
}

/// Why a window ended without a new device.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HostProblem {
    Expired,
    TooManyWrong,
    /// Declined here.
    Declined,
    /// Declined on the new device.
    DeclinedThere,
    /// This device was removed from the group.
    NotAMember,
    /// The approval could not be saved.
    NotSaved,
}

fn relay_word(state: RelayState) -> &'static str {
    match state {
        RelayState::Connecting => "connecting",
        RelayState::Connected => "connected",
        RelayState::Refused => "refused",
        RelayState::Unreachable => "unreachable",
    }
}

/// How a window is opened.
pub struct HostOptions {
    /// Where to listen, for example `0.0.0.0`.
    pub listen_host: String,
    /// The port to listen on; 0 takes any free one.
    pub listen_port: u16,
    /// Where to call on the local network; `None` for nowhere.
    pub announce: Option<SocketAddr>,
    pub lifetime: Duration,
    /// The notebook's name, for the new device's screen.
    pub notebook: String,
    pub server_key: Option<[u8; 32]>,
    /// What this device's user chose. An own relay is in the QR code; the
    /// new device gets the choice.
    pub relay: RelayChoice,
    /// A relay both apps know, so that a typed code works too when the
    /// devices share no network. Used only when the user chose nothing.
    pub common_relay: Option<RelayLink>,
    /// How to reach relays, on platforms that can.
    pub meeting: Option<OpenMeeting>,
    /// Told of the relay both apps know when a device was added through it
    /// and this device used none: it keeps the relay, or the two would not
    /// meet again.
    pub adopt: Option<Adopt>,
}

pub type Adopt = Box<dyn Fn(&RelayLink) + Send + Sync>;

/// Where the window is reachable through a relay.
struct Meeting {
    link: RelayLink,
    /// With the time it was opened.
    path: Mutex<Option<(Arc<dyn Internet>, Instant)>>,
    /// A path was given up before.
    failed: AtomicBool,
}

struct Shared {
    service: Arc<MeshService>,
    code: Code,
    info: Info,
    server_key: Option<[u8; 32]>,
    /// What this device's user chose.
    relay: RelayChoice,
    meetings: Vec<Meeting>,
    expires_at: u64,
    deadline: Instant,
    invite: String,
    stage: Mutex<Stage>,
    /// How many wrong codes were tried; held while one is checked.
    wrong: Mutex<u8>,
    serving: AtomicUsize,
    cancelled: AtomicBool,
    changed: Condvar,
    adopt: Option<Adopt>,
}

/// How a confirmation ended without a new member.
enum HostEnd {
    Declined,
    /// It stopped answering.
    Away,
    Problem(HostProblem),
}

impl From<PairError> for HostEnd {
    fn from(error: PairError) -> Self {
        match error {
            PairError::Declined => Self::Declined,
            _ => Self::Away,
        }
    }
}

enum Stage {
    Waiting {
        left: bool,
    },
    Confirming {
        name: String,
        fingerprint: String,
        way: Way,
        relay_added: Option<String>,
        answer: Option<bool>,
    },
    Done(PairingStatus),
}

/// The member side of one pairing window. Drop or [`PairingHost::cancel`]
/// closes it and joins its threads, so nothing outlives it.
pub struct PairingHost {
    shared: Arc<Shared>,
    threads: Mutex<Vec<JoinHandle<()>>>,
}

impl PairingHost {
    pub fn open(service: Arc<MeshService>, options: HostOptions) -> io::Result<Arc<Self>> {
        let listener = TcpListener::bind((options.listen_host.as_str(), options.listen_port))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        // Whoever turned relays off or named their own is never on another.
        let link = match &options.relay {
            RelayChoice::Unset => options.common_relay.clone(),
            RelayChoice::Off => None,
            RelayChoice::On(own) => Some(own.clone()),
        }
        .filter(|_| options.meeting.is_some());
        let code = if link.is_some() && link == options.common_relay {
            Code::random()
        } else {
            Code::random_apart()
        };
        let expires_at = contacts::now().saturating_add(options.lifetime.as_secs());
        let mut addresses: Vec<SocketAddr> = addresses_for(&options.listen_host, port)
            .iter()
            .filter_map(|address| address.parse().ok())
            .collect();
        addresses.truncate(MAX_ADDRESSES);
        let invite = Invite {
            code: code.clone(),
            addresses,
            relay: link.clone(),
            expires_at: Some(expires_at),
        };
        let shared = Arc::new(Shared {
            info: Info {
                device: service.device_name(),
                notebook: options.notebook,
            },
            service,
            server_key: options.server_key,
            relay: options.relay,
            meetings: link
                .into_iter()
                .map(|link| Meeting {
                    link,
                    path: Mutex::new(None),
                    failed: AtomicBool::new(false),
                })
                .collect(),
            expires_at,
            deadline: Instant::now() + options.lifetime,
            invite: invite.text(),
            code,
            stage: Mutex::new(Stage::Waiting { left: false }),
            wrong: Mutex::new(0),
            serving: AtomicUsize::new(0),
            cancelled: AtomicBool::new(false),
            changed: Condvar::new(),
            adopt: options.adopt,
        });
        let tag = shared.code.lan_tag();
        shared.service.answer_calls(Some(PairingCall { tag, port }));
        let caller = options
            .announce
            .map(|to| Caller::open(to, tag, port, shared.service.hears(to.port())))
            .transpose()?;
        let mut threads = Vec::new();
        let lan = Arc::clone(&shared);
        threads.push(thread::spawn(move || {
            lan.wait_on_network(&listener, caller)
        }));
        for at in 0..shared.meetings.len() {
            let open = Arc::clone(options.meeting.as_ref().expect("links need it"));
            let shared = Arc::clone(&shared);
            threads.push(thread::spawn(move || shared.wait_at_relay(at, &open)));
        }
        Ok(Arc::new(Self {
            shared,
            threads: Mutex::new(threads),
        }))
    }

    /// What to show now. Only a waiting window tells its code.
    pub fn status(&self) -> PairingStatus {
        self.shared.status()
    }

    /// The user confirms (`true`) or declines the named device.
    pub fn answer(&self, approve: bool) {
        if let Stage::Confirming { answer, .. } = &mut *lock(&self.shared.stage) {
            *answer = Some(approve);
        }
    }

    /// Ends the window now.
    pub fn cancel(&self) {
        self.shared.cancelled.store(true, Ordering::SeqCst);
        self.shared.changed.notify_all();
        self.shared.service.answer_calls(None);
        self.shared.close_relays();
        let threads: Vec<_> = lock(&self.threads).drain(..).collect();
        for thread in threads {
            let _ = thread.join();
        }
        let mut stage = lock(&self.shared.stage);
        if !matches!(*stage, Stage::Done(PairingStatus::Added { .. })) {
            *stage = Stage::Done(PairingStatus::Ended);
        }
    }
}

impl Drop for PairingHost {
    fn drop(&mut self) {
        self.cancel();
    }
}

/// Calls out on the local network and answers calls.
struct Caller {
    socket: UdpSocket,
    /// The discovery port, when it can be shared and the running service
    /// does not answer calls there itself.
    port: Option<UdpSocket>,
    to: SocketAddr,
    packet: [u8; PACKET],
    tag: [u8; 8],
    next: Instant,
}

impl Caller {
    fn open(to: SocketAddr, tag: [u8; 8], port: u16, answered: bool) -> io::Result<Self> {
        let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))?;
        socket.set_broadcast(true)?;
        let shared = (!answered && discovery::is_broadcast(to))
            .then(|| discovery::socket(to.port()).ok())
            .flatten();
        if let Some(shared) = &shared {
            shared.set_nonblocking(true)?;
        }
        Ok(Self {
            socket,
            port: shared,
            to,
            packet: here(&tag, port),
            tag,
            next: Instant::now(),
        })
    }

    fn turn(&mut self) {
        if Instant::now() >= self.next {
            let _ = discovery::send(&self.socket, &self.packet, self.to);
            self.next = Instant::now() + Duration::from_secs(1);
        }
        let Some(port) = &self.port else { return };
        let mut buffer = [0u8; 64];
        // At most a few in each turn, so calls never hold up pairing.
        for _ in 0..16 {
            let Ok((length, from)) = port.recv_from(&mut buffer) else {
                break;
            };
            if called(&buffer[..length]) == Some(self.tag) {
                let _ = self.socket.send_to(&self.packet, from);
            }
        }
    }
}

impl Shared {
    fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// Ends the window when its time is over, unless someone is confirming.
    fn check_time(&self) {
        let mut stage = lock(&self.stage);
        if Instant::now() >= self.deadline && matches!(*stage, Stage::Waiting { .. }) {
            *stage = Stage::Done(PairingStatus::Failed {
                problem: HostProblem::Expired,
            });
        }
    }

    /// What a caller is told instead of a pairing, once the window is over.
    fn over(&self) -> Option<Notice> {
        self.check_time();
        match &*lock(&self.stage) {
            Stage::Done(PairingStatus::Failed {
                problem: HostProblem::TooManyWrong,
            }) => Some(Notice::TooManyWrong),
            Stage::Done(_) => Some(Notice::Expired),
            _ => None,
        }
    }

    /// Whether the window needs its threads no more. One that expired or was
    /// closed by wrong codes still says so to who asks, for a while.
    fn finished(&self) -> bool {
        if self.cancelled() || Instant::now() >= self.deadline + AFTERWARDS {
            return true;
        }
        match &*lock(&self.stage) {
            Stage::Done(PairingStatus::Syncing { .. })
            | Stage::Done(PairingStatus::Failed {
                problem: HostProblem::Expired | HostProblem::TooManyWrong,
            }) => false,
            Stage::Done(_) => true,
            _ => false,
        }
    }

    fn status(&self) -> PairingStatus {
        self.check_time();
        let wrong = *lock(&self.wrong);
        match &*lock(&self.stage) {
            Stage::Waiting { left } => PairingStatus::Waiting {
                code: self.code.shown(),
                invite: self.invite.clone(),
                expires_at: self.expires_at,
                wrong,
                left: *left,
                relays: self.meetings.iter().map(Meeting::standing).collect(),
            },
            Stage::Confirming {
                name,
                fingerprint,
                way,
                relay_added,
                answer,
            } => PairingStatus::Approve {
                name: name.clone(),
                fingerprint: fingerprint.clone(),
                way: *way,
                relay_added: relay_added.clone(),
                confirmed: *answer == Some(true),
            },
            Stage::Done(status) => status.clone(),
        }
    }

    fn close_relays(&self) {
        for meeting in &self.meetings {
            if let Some((path, _)) = lock(&meeting.path).take() {
                path.close();
            }
        }
    }

    fn wait_on_network(self: Arc<Self>, listener: &TcpListener, mut caller: Option<Caller>) {
        let mut serving: Vec<JoinHandle<()>> = Vec::new();
        while !self.finished() {
            if let Some(caller) = &mut caller {
                caller.turn();
            }
            if self.serving.load(Ordering::SeqCst) == 0 {
                self.retry_relays();
            }
            serving.retain(|thread| !thread.is_finished());
            match listener.accept() {
                Ok((stream, _)) => {
                    if let Some(place) = Place::take(&self) {
                        serving.push(thread::spawn(move || {
                            let shared = Arc::clone(&place.0);
                            if let Ok(mut conn) =
                                NoiseConn::handshake_within(stream, false, handshake::PATIENCE)
                            {
                                shared.serve(&mut conn, Way::Network, None);
                            }
                        }));
                    }
                }
                // A connection cut before it was taken is no reason to stop.
                Err(_) => thread::sleep(Duration::from_millis(50)),
            }
        }
        for thread in serving {
            let _ = thread.join();
        }
        self.service.answer_calls(None);
        // A connection through a relay may still hand over its last bytes.
        let patience = Instant::now() + Duration::from_secs(15);
        while !self.cancelled()
            && self.serving.load(Ordering::SeqCst) > 0
            && Instant::now() < patience
        {
            thread::sleep(Duration::from_millis(50));
        }
        self.close_relays();
    }

    fn wait_at_relay(self: Arc<Self>, at: usize, open: &OpenMeeting) {
        let meeting = &self.meetings[at];
        let mut serving: Vec<JoinHandle<()>> = Vec::new();
        while !self.finished() {
            // Fails without any network; one may come back.
            let Ok(path) = open(&meeting.link, self.code.meeting_key()) else {
                meeting.failed.store(true, Ordering::SeqCst);
                self.pause(Duration::from_secs(2));
                continue;
            };
            {
                let mut place = lock(&meeting.path);
                // `cancel` closes what it finds here.
                if self.cancelled() {
                    path.close();
                    break;
                }
                *place = Some((Arc::clone(&path), Instant::now()));
            }
            // Ends when the path is closed: by a cancel, at the end, or by
            // `retry_relays`.
            while let Some(mut conn) = path.accept() {
                serving.retain(|thread| !thread.is_finished());
                if let Some(place) = Place::take(&self) {
                    let link = meeting.link.clone();
                    serving.push(thread::spawn(move || {
                        place.0.serve(&mut *conn, Way::Relay, Some(&link));
                        conn.finish();
                    }));
                }
            }
        }
        for thread in serving {
            let _ = thread.join();
        }
    }

    /// Starts over with relays that do not answer: a path waits longer and
    /// longer between its own attempts, and the user waits at the screen.
    fn retry_relays(&self) {
        for meeting in &self.meetings {
            let stuck = lock(&meeting.path).take_if(|(path, since)| {
                since.elapsed() > RELAY_PATIENCE
                    && matches!(
                        path.relay(),
                        RelayState::Connecting | RelayState::Unreachable
                    )
            });
            if let Some((path, _)) = stuck {
                meeting.failed.store(true, Ordering::SeqCst);
                path.close();
            }
        }
    }

    /// Sleeps, but not past a cancel.
    fn pause(&self, time: Duration) {
        let stage = lock(&self.stage);
        if !self.cancelled() {
            drop(self.changed.wait_timeout(stage, time));
        }
    }

    /// One connection, from the first message to the first sync.
    fn serve(&self, conn: &mut dyn Conn, way: Way, through: Option<&RelayLink>) {
        if let Some(notice) = self.over() {
            let _ = handshake::refuse(conn, notice);
            return;
        }
        let greeted = Host::greet(conn, &self.code, &mut |right| {
            // Held during the check: of many guesses at once, only as many
            // as are left are looked at.
            let mut wrong = lock(&self.wrong);
            if *wrong >= MAX_WRONG {
                return None;
            }
            let right = right();
            if !right {
                *wrong += 1;
                if *wrong == MAX_WRONG {
                    // A device that is being confirmed had the right code
                    // and is not disturbed.
                    let mut stage = lock(&self.stage);
                    if matches!(*stage, Stage::Waiting { .. }) {
                        *stage = Stage::Done(PairingStatus::Failed {
                            problem: HostProblem::TooManyWrong,
                        });
                    }
                }
            }
            Some(right)
        });
        let Ok(host) = greeted else { return };
        {
            let mut stage = lock(&self.stage);
            if !matches!(*stage, Stage::Waiting { .. }) {
                let _ = host.busy(conn);
                return;
            }
            *stage = Stage::Confirming {
                name: host.name.clone(),
                fingerprint: fingerprint(&host.key),
                way,
                relay_added: through
                    .filter(|_| self.relay == RelayChoice::Unset)
                    .map(|link| link.host().to_owned()),
                answer: None,
            };
        }
        let result = self.confirm(&host, conn, through);
        let next = match result {
            Ok(adopted) => {
                *lock(&self.stage) = Stage::Done(PairingStatus::Syncing {
                    name: host.name.clone(),
                });
                conn.patience(IDLE_TIMEOUT);
                let via = match way {
                    Way::Network => Via::Lan,
                    Way::Relay => Via::Relay,
                };
                self.service.first_session(conn, via);
                self.service.round_soon();
                Stage::Done(PairingStatus::Added {
                    name: host.name,
                    relay_added: adopted,
                })
            }
            Err(HostEnd::Declined) => {
                let here = matches!(
                    &*lock(&self.stage),
                    Stage::Confirming {
                        answer: Some(false),
                        ..
                    }
                );
                Stage::Done(PairingStatus::Failed {
                    problem: if here {
                        HostProblem::Declined
                    } else {
                        HostProblem::DeclinedThere
                    },
                })
            }
            Err(HostEnd::Problem(problem)) => Stage::Done(PairingStatus::Failed { problem }),
            Err(HostEnd::Away) if *lock(&self.wrong) >= MAX_WRONG => {
                Stage::Done(PairingStatus::Failed {
                    problem: HostProblem::TooManyWrong,
                })
            }
            // The window waits for it to come back.
            Err(HostEnd::Away) => Stage::Waiting { left: true },
        };
        *lock(&self.stage) = next;
    }

    /// Returns the host of the relay both devices use from now on, when that
    /// is new.
    fn confirm(
        &self,
        host: &Host,
        conn: &mut dyn Conn,
        through: Option<&RelayLink>,
    ) -> Result<Option<String>, HostEnd> {
        // The relay they met on becomes theirs when the user chose nothing.
        let adopted = through
            .filter(|_| self.relay == RelayChoice::Unset)
            .cloned();
        let relay = adopted
            .clone()
            .map_or_else(|| self.relay.clone(), RelayChoice::On);
        // Saving the approval waits for a sync in progress, so it runs aside
        // while the new device is still answered.
        let mut admitting: Option<JoinHandle<Result<pkm_mesh::membership::Op, PairError>>> = None;
        let mut created = None;
        host.confirm(conn, &self.info, &mut |theirs| {
            if self.cancelled() {
                return Answer::Say(Say::No);
            }
            let mine = match &*lock(&self.stage) {
                Stage::Confirming { answer, .. } => *answer,
                _ => Some(false),
            };
            match (mine, theirs) {
                (Some(false), _) => Answer::Say(Say::No),
                (Some(true), Say::Yes) => {
                    let running = admitting.get_or_insert_with(|| {
                        let service = Arc::clone(&self.service);
                        let (key, name) = (host.key, host.name.clone());
                        thread::spawn(move || service.admit(key, &name))
                    });
                    if running.is_finished() {
                        created = admitting.take().map(JoinHandle::join);
                        Answer::Admit
                    } else {
                        Answer::Say(Say::Yes)
                    }
                }
                (Some(true), _) => Answer::Say(Say::Yes),
                (None, _) => Answer::Say(Say::Undecided),
            }
        })
        .map_err(HostEnd::from)?;
        let create = match created {
            Some(Ok(Ok(create))) => create,
            Some(Ok(Err(PairError::NotAMember))) => {
                return Err(HostEnd::Problem(HostProblem::NotAMember));
            }
            _ => return Err(HostEnd::Problem(HostProblem::NotSaved)),
        };
        host.admit(
            conn,
            &create,
            &Gift {
                server_key: self.server_key,
                relay: Some(relay.text()),
                port: self.service.listening().port(),
            },
        )
        .map_err(HostEnd::from)?;
        if let (Some(link), Some(adopt)) = (&adopted, &self.adopt) {
            adopt(link);
        }
        Ok(adopted.map(|link| link.host().to_owned()))
    }
}

impl Meeting {
    fn standing(&self) -> RelayStanding {
        let path = lock(&self.path).clone();
        let mut state = path.map_or(RelayState::Connecting, |(path, _)| path.relay());
        if state == RelayState::Connecting && self.failed.load(Ordering::SeqCst) {
            state = RelayState::Unreachable;
        }
        RelayStanding {
            host: self.link.host().to_owned(),
            state: relay_word(state),
        }
    }
}

/// One of the [`MAX_SERVED`] places, given back when dropped.
struct Place(Arc<Shared>);

impl Place {
    fn take(shared: &Arc<Shared>) -> Option<Self> {
        let taken = shared.serving.fetch_add(1, Ordering::SeqCst);
        let place = Self(Arc::clone(shared));
        (taken < MAX_SERVED).then_some(place)
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        self.0.serving.fetch_sub(1, Ordering::SeqCst);
    }
}

/// The first 16 hex digits of a device key, as the device map shows it.
fn fingerprint(key: &MemberKey) -> String {
    key.hex()[..16].to_owned()
}

// --- the new device's side ----------------------------------------------

/// Which step did not work, for a screen that says what to do.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "problem", rename_all = "snake_case")]
pub enum JoinProblem {
    /// The other device was not found in [`SEARCH`].
    NotFound {
        /// Something answered or refused on the local network, or nothing
        /// did (`silent`), or this device was not allowed to look
        /// (`blocked`).
        network: &'static str,
        /// A VPN is on here, which may keep this device off its network.
        vpn: bool,
        /// How the relay stood, when one was tried; `connected` means the
        /// other device was not there.
        relay: Option<RelayStanding>,
    },
    Expired,
    WrongCode,
    TooManyWrong,
    /// Declined on the other device.
    Declined,
    /// Closed on this device.
    Cancelled,
    /// It stopped answering while the users confirmed.
    Left,
}

/// What the new device's screen shows until it is a member.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum JoinStatus {
    Searching {
        /// Seconds until it gives up.
        seconds: u64,
    },
    Confirm {
        device: String,
        notebook: String,
        /// This device's fingerprint, as the other screen shows it.
        fingerprint: String,
        way: Way,
        confirmed: bool,
    },
    Admitted,
    Failed(JoinProblem),
}

/// How a new device looks for the other one.
pub struct JoinOptions {
    pub invite: Invite,
    /// This device's name.
    pub name: String,
    /// Where to call on the local network; `None` for nowhere.
    pub call: Option<SocketAddr>,
    /// Tried when the invite names no relay (a typed code) and the code
    /// says that the other device is on it.
    pub common_relay: Option<RelayLink>,
    /// Where [`Tries`] are counted; the same file for every attempt.
    pub tries: PathBuf,
    pub meeting: Option<OpenMeeting>,
    pub search: Duration,
}

/// A connection to the other device that is still open.
enum Link {
    Lan(NoiseConn),
    Relay(Box<dyn InternetConn>, Arc<dyn Internet>),
}

impl Link {
    fn conn(&mut self) -> &mut dyn Conn {
        match self {
            Self::Lan(conn) => conn,
            Self::Relay(conn, _) => &mut **conn,
        }
    }
}

impl Link {
    /// Lets the other device read the last of it, then hangs up.
    fn hang_up(self) {
        if let Self::Relay(conn, path) = self {
            conn.finish();
            path.close();
        }
    }
}

/// A device that both users let in. The connection stays open for the first
/// sync ([`Admitted::settle`]).
pub struct Admitted {
    device: Device,
    pub server_key: Option<[u8; 32]>,
    /// What the group's user chose, to keep for this device.
    pub relay: RelayChoice,
    /// Where the other device accepts sessions, when it is on this network.
    pub peer: Option<SocketAddr>,
    pub notebook: String,
    way: Way,
    link: Link,
}

impl Admitted {
    /// Gives the device its home in `state_dir` and brings the notes to
    /// `vault` over the same connection. The device is a member whatever
    /// happens to that first sync: `false` when it was cut short and the
    /// next round has to finish it.
    pub fn settle(self, state_dir: &Path, vault: &Vault) -> Result<(MeshState, bool), StateError> {
        let Self {
            device,
            way,
            mut link,
            ..
        } = self;
        let mut state = MeshState::create_paired(state_dir, device)?;
        let outcome = state.sync_over(link.conn(), true);
        // What arrived before a cut is kept and shown.
        let written = state.reconcile(vault);
        let via = match way {
            Way::Network => Via::Lan,
            Way::Relay => Via::Relay,
        };
        let synced = outcome.is_ok() && written.is_ok();
        if let Ok(outcome) = outcome {
            let _ = state.record_contact(outcome.peer, via, &outcome);
        }
        link.hang_up();
        Ok((state, synced))
    }
}

/// How many proofs of one code this device sent to someone who did not show
/// that they have it too. Whoever takes the member's place on the network
/// can test one guess with each, so there are [`MAX_WRONG`] of them for a
/// code, however often the user tries again and also after a restart: the
/// count is in a file. The file names the code by its meeting tag, which the
/// device calls out on the network anyway.
struct Tries {
    file: PathBuf,
    tag: String,
}

/// How long a count is kept: much longer than any code works.
const TRIES_KEPT: u64 = 24 * 60 * 60;
/// Held while a count changes; attempts overlap when one is replaced.
static COUNTING: Mutex<()> = Mutex::new(());

impl Tries {
    fn of(file: PathBuf, code: &Code) -> Self {
        let tag = code.lan_tag();
        Self {
            file,
            tag: tag.iter().map(|byte| format!("{byte:02x}")).collect(),
        }
    }

    /// The counts still kept: tag, count, and when it last changed.
    fn read(&self) -> io::Result<Vec<(String, u8, u64)>> {
        let text = match std::fs::read_to_string(&self.file) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
            text => text?,
        };
        let now = contacts::now();
        Ok(text
            .lines()
            .filter_map(|line| {
                let mut fields = line.split(' ');
                let (tag, count, at) = (fields.next()?, fields.next()?, fields.next()?);
                Some((tag.to_owned(), count.parse().ok()?, at.parse::<u64>().ok()?))
            })
            .filter(|(_, _, at)| at.saturating_add(TRIES_KEPT) > now)
            .collect())
    }

    /// Changes the count of this code; `None` leaves it.
    fn change(&self, next: impl FnOnce(u8) -> Option<u8>) -> io::Result<bool> {
        let _counting = lock(&COUNTING);
        let mut counts = self.read()?;
        let here = counts.iter().position(|(tag, _, _)| *tag == self.tag);
        let count = here.map_or(0, |at| counts.remove(at).1);
        let Some(next) = next(count) else {
            return Ok(false);
        };
        if next > 0 {
            counts.push((self.tag.clone(), next, contacts::now()));
        }
        let text: String = counts
            .iter()
            .map(|(tag, count, at)| format!("{tag} {count} {at}\n"))
            .collect();
        let folder = self.file.parent().unwrap_or(Path::new("."));
        std::fs::create_dir_all(folder)?;
        let mut aside = self.file.clone().into_os_string();
        aside.push(".new");
        match std::fs::remove_file(&aside) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
        create_private(Path::new(&aside), text.as_bytes())?;
        std::fs::rename(&aside, &self.file)?;
        sync_folder(folder)?;
        Ok(true)
    }

    /// Whether one more proof may be sent. It is counted on disk first, and
    /// what cannot be counted is not sent.
    fn take(&self) -> bool {
        self.change(|count| (count < MAX_WRONG).then(|| count + 1))
            .unwrap_or(false)
    }

    fn give_back(&self) {
        let _ = self.change(|count| count.checked_sub(1));
    }

    fn spent(&self) -> bool {
        let _counting = lock(&COUNTING);
        self.read().is_ok_and(|counts| {
            counts
                .iter()
                .any(|(tag, count, _)| *tag == self.tag && *count >= MAX_WRONG)
        })
    }
}

struct Found {
    link: Link,
    joiner: handshake::Joiner,
    way: Way,
    peer: Option<IpAddr>,
}

/// Looks for the other device and carries the user's answer to it.
pub struct Joiner {
    shared: Arc<Search>,
}

struct Search {
    invite: Invite,
    name: String,
    key: DeviceKey,
    call: Option<SocketAddr>,
    common_relay: Option<RelayLink>,
    meeting: Option<OpenMeeting>,
    deadline: Instant,
    status: Mutex<JoinStatus>,
    answer: Mutex<Option<bool>>,
    cancelled: AtomicBool,
    /// Set when one way won or the search is over.
    decided: AtomicBool,
    found: Mutex<Option<Found>>,
    changed: Condvar,
    tries: Tries,
    /// Proofs whose answer is still awaited.
    proving: AtomicUsize,
    /// The best the local network has done; see [`JoinProblem::NotFound`].
    answered: AtomicBool,
    allowed: AtomicBool,
    relay: Mutex<Option<RelayTried>>,
    /// The relay path that won; it carries the connection.
    found_relay: Mutex<Option<Arc<dyn Internet>>>,
}

struct RelayTried {
    host: String,
    /// `None` while there is no way to it; asked for how it stands.
    path: Option<Arc<dyn Internet>>,
}

impl Joiner {
    pub fn new(options: JoinOptions) -> Self {
        Self {
            shared: Arc::new(Search {
                tries: Tries::of(options.tries, &options.invite.code),
                invite: options.invite,
                name: options.name,
                key: DeviceKey::generate(),
                call: options.call,
                common_relay: options.common_relay,
                meeting: options.meeting,
                deadline: Instant::now() + options.search,
                status: Mutex::new(JoinStatus::Searching {
                    seconds: options.search.as_secs(),
                }),
                answer: Mutex::new(None),
                cancelled: AtomicBool::new(false),
                decided: AtomicBool::new(false),
                found: Mutex::new(None),
                changed: Condvar::new(),
                proving: AtomicUsize::new(0),
                answered: AtomicBool::new(false),
                allowed: AtomicBool::new(true),
                relay: Mutex::new(None),
                found_relay: Mutex::new(None),
            }),
        }
    }

    pub fn status(&self) -> JoinStatus {
        let status = lock(&self.shared.status).clone();
        match status {
            JoinStatus::Searching { .. } => JoinStatus::Searching {
                seconds: self
                    .shared
                    .deadline
                    .saturating_duration_since(Instant::now())
                    .as_secs(),
            },
            other => other,
        }
    }

    /// The user confirms (`true`) or declines the device on the screen.
    pub fn answer(&self, join: bool) {
        if matches!(*lock(&self.shared.status), JoinStatus::Confirm { .. }) {
            *lock(&self.shared.answer) = Some(join);
            if let JoinStatus::Confirm { confirmed, .. } = &mut *lock(&self.shared.status) {
                *confirmed = join;
            }
        }
    }

    pub fn cancel(&self) {
        self.shared.cancelled.store(true, Ordering::SeqCst);
        self.shared.changed.notify_all();
    }

    /// Runs the search and the confirmation; returns once this device was
    /// admitted or a step failed.
    pub fn run(&self) -> Result<Admitted, JoinProblem> {
        let result = self.shared.run();
        *lock(&self.shared.status) = match &result {
            Ok(_) => JoinStatus::Admitted,
            Err(problem) => JoinStatus::Failed(problem.clone()),
        };
        result
    }
}

impl Search {
    fn over(&self) -> bool {
        self.decided.load(Ordering::SeqCst)
            || self.cancelled.load(Ordering::SeqCst)
            || Instant::now() >= self.deadline
    }

    fn fail(&self, problem: JoinProblem) {
        if !self.decided.swap(true, Ordering::SeqCst) {
            *lock(&self.status) = JoinStatus::Failed(problem);
            self.changed.notify_all();
        }
    }

    fn run(self: &Arc<Self>) -> Result<Admitted, JoinProblem> {
        if self.tries.spent() {
            return Err(JoinProblem::TooManyWrong);
        }
        for &address in &self.invite.addresses {
            let search = Arc::clone(self);
            thread::spawn(move || search.try_address(address));
        }
        if let Some(to) = self.call {
            let search = Arc::clone(self);
            thread::spawn(move || search.look_around(to));
        }
        if let Some(open) = &self.meeting
            && let Some(link) = self.invite.relay.as_ref().or(self
                .common_relay
                .as_ref()
                .filter(|_| self.invite.code.on_known_relay()))
        {
            let (search, open, link) = (Arc::clone(self), Arc::clone(open), link.clone());
            *lock(&self.relay) = Some(RelayTried {
                host: link.host().to_owned(),
                path: None,
            });
            thread::spawn(move || search.try_relay(&open, &link));
        }
        let mut found = lock(&self.found);
        loop {
            if self.cancelled.load(Ordering::SeqCst) {
                return Err(JoinProblem::Cancelled);
            }
            if let Some(found) = found.take() {
                return self.confirm(found);
            }
            if let JoinStatus::Failed(problem) = &*lock(&self.status) {
                return Err(problem.clone());
            }
            // A connection may be in the middle of its proof: the ways end by
            // themselves, and one that wins now still counts.
            if Instant::now() >= self.deadline && !self.decided.swap(true, Ordering::SeqCst) {
                return Err(self.not_found());
            }
            found = self
                .changed
                .wait_timeout(found, Duration::from_millis(100))
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .0;
        }
    }

    fn not_found(&self) -> JoinProblem {
        if self
            .invite
            .expires_at
            .is_some_and(|at| contacts::now() > at)
        {
            return JoinProblem::Expired;
        }
        JoinProblem::NotFound {
            network: if self.answered.load(Ordering::SeqCst) {
                "answered"
            } else if self.allowed.load(Ordering::SeqCst) {
                "silent"
            } else {
                "blocked"
            },
            vpn: discovery::tunnel(),
            relay: lock(&self.relay).as_ref().map(|tried| RelayStanding {
                host: tried.host.clone(),
                state: relay_word(
                    tried
                        .path
                        .as_ref()
                        .map_or(RelayState::Unreachable, |path| path.relay()),
                ),
            }),
        }
    }

    /// Notes what a failed attempt on the local network says about it.
    fn note(&self, error: &io::Error) {
        match error.kind() {
            io::ErrorKind::PermissionDenied => self.allowed.store(false, Ordering::SeqCst),
            io::ErrorKind::ConnectionRefused => self.answered.store(true, Ordering::SeqCst),
            _ => {}
        }
    }

    fn try_address(self: &Arc<Self>, address: SocketAddr) {
        while !self.over() {
            match TcpStream::connect_timeout(&address, CONNECT_TIMEOUT) {
                Ok(stream) => {
                    self.answered.store(true, Ordering::SeqCst);
                    if let Ok(conn) = NoiseConn::handshake_within(stream, true, handshake::PATIENCE)
                        && self.greet(Link::Lan(conn), Way::Network, Some(address.ip()))
                    {
                        return;
                    }
                }
                Err(error) => self.note(&error),
            }
            self.pause(Duration::from_secs(1));
        }
    }

    /// Calls everybody on the local network, and each neighbour, until the
    /// device with this code answers.
    fn look_around(self: &Arc<Self>, to: SocketAddr) {
        let tag = self.invite.code.lan_tag();
        let call = packet(SEEK, &tag, 0);
        let shared = discovery::socket(to.port()).ok();
        let mut known: BTreeSet<SocketAddr> = self.invite.addresses.iter().copied().collect();
        let mut next = Instant::now();
        let mut own: Option<UdpSocket> = None;
        while !self.over() {
            if Instant::now() >= next {
                next = Instant::now() + Duration::from_secs(1);
                // A new socket each time: where several share the port at the
                // other end, only one of them gets a call to that device
                // alone, and which one depends on where it came from.
                if let Ok(socket) = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)) {
                    let _ = socket.set_broadcast(true);
                    let _ = socket.set_nonblocking(true);
                    let sent = discovery::send(&socket, &call, to);
                    if let Err(error) = &sent {
                        self.note(error);
                    }
                    if to.ip() == Ipv4Addr::BROADCAST {
                        discovery::sweep(&socket, &call, to.port());
                    }
                    own = Some(socket);
                }
            }
            if let Some(shared) = &shared {
                let _ = shared.set_nonblocking(true);
            }
            for socket in [&shared, &own].into_iter().flatten() {
                let mut buffer = [0u8; 64];
                while let Ok((length, from)) = socket.recv_from(&mut buffer) {
                    let Some((theirs, port)) = unpack(&buffer[..length], HERE) else {
                        continue;
                    };
                    let at = SocketAddr::new(from.ip(), port);
                    // A few at most: anyone on the network can answer.
                    if theirs == tag
                        && port != 0
                        && known.len() < 2 * MAX_ADDRESSES
                        && known.insert(at)
                    {
                        let search = Arc::clone(self);
                        thread::spawn(move || search.try_address(at));
                    }
                }
            }
            thread::sleep(Duration::from_millis(25));
        }
    }

    fn try_relay(self: &Arc<Self>, open: &OpenMeeting, link: &RelayLink) {
        while !self.over() {
            let Ok(path) = open(link, DeviceKey::generate().secret()) else {
                self.pause(Duration::from_secs(2));
                continue;
            };
            if let Some(tried) = &mut *lock(&self.relay) {
                tried.path = Some(Arc::clone(&path));
            }
            // An attempt made before the other device is there takes long to
            // notice when it comes, so a new one starts every few seconds.
            let mut attempts: Vec<JoinHandle<()>> = Vec::new();
            let since = Instant::now();
            while !self.over() {
                attempts.retain(|attempt| !attempt.is_finished());
                let (search, path_there) = (Arc::clone(self), Arc::clone(&path));
                attempts.push(thread::spawn(move || search.meet(&path_there)));
                self.pause(Duration::from_secs(3));
                let standing = path.relay();
                if since.elapsed() > RELAY_PATIENCE
                    && !matches!(standing, RelayState::Connected | RelayState::Refused)
                {
                    // Made anew: a path waits longer and longer between its
                    // own attempts to reach the relay.
                    break;
                }
            }
            if !matches!(&*lock(&self.found_relay), Some(won) if Arc::ptr_eq(won, &path)) {
                // Ends the attempts, too.
                path.close();
            }
        }
    }

    /// One attempt to reach the other device on the relay.
    fn meet(&self, path: &Arc<dyn Internet>) {
        let there = DeviceKey::from_secret(self.invite.code.meeting_key()).member_key();
        if let Ok(conn) = path.connect(there) {
            self.greet(Link::Relay(conn, Arc::clone(path)), Way::Relay, None);
        }
    }

    /// Sleeps, but not past the end of the search.
    fn pause(&self, time: Duration) {
        let until = Instant::now() + time;
        while !self.over() && Instant::now() < until {
            thread::sleep(Duration::from_millis(50));
        }
    }

    /// Whether this way needs no further attempt.
    fn greet(&self, mut link: Link, way: Way, peer: Option<IpAddr>) -> bool {
        // Counted before it is sent: of many strangers that answer at once,
        // only as many get a proof as are left.
        let mut proving = false;
        let mut may_prove = || {
            self.proving.fetch_add(1, Ordering::SeqCst);
            proving = self.tries.take();
            if !proving {
                self.proving.fetch_sub(1, Ordering::SeqCst);
            }
            proving
        };
        let greeted = handshake::Joiner::greet(
            link.conn(),
            &self.invite.code,
            &self.key,
            &self.name,
            &mut may_prove,
        );
        if matches!(greeted, Ok(_) | Err(GreetError::Busy)) {
            // It showed that it has the code, so its proof was no guess.
            self.tries.give_back();
        }
        if proving {
            self.proving.fetch_sub(1, Ordering::SeqCst);
        }
        match greeted {
            Ok(joiner) => {
                // Only one connection gets this far: the member keeps the
                // others busy.
                // Held until the winner is noted, for `try_relay`.
                let mut won = lock(&self.found_relay);
                if !self.decided.swap(true, Ordering::SeqCst) {
                    if let Link::Relay(_, path) = &link {
                        *won = Some(Arc::clone(path));
                    }
                    *lock(&self.found) = Some(Found {
                        link,
                        joiner,
                        way,
                        peer,
                    });
                    self.changed.notify_all();
                }
                true
            }
            Err(GreetError::Refused(notice)) => {
                self.fail(match notice {
                    Notice::Expired => JoinProblem::Expired,
                    Notice::TooManyWrong => JoinProblem::TooManyWrong,
                    Notice::WrongCode => JoinProblem::WrongCode,
                });
                true
            }
            Err(GreetError::Busy) => false,
            Err(GreetError::Nobody) => {
                // One of the others may still turn out to be the member.
                if self.proving.load(Ordering::SeqCst) == 0 && self.tries.spent() {
                    self.fail(JoinProblem::TooManyWrong);
                    return true;
                }
                false
            }
        }
    }

    fn confirm(&self, mut found: Found) -> Result<Admitted, JoinProblem> {
        *lock(&self.status) = JoinStatus::Confirm {
            device: found.joiner.info.device.clone(),
            notebook: found.joiner.info.notebook.clone(),
            fingerprint: fingerprint(&self.key.member_key()),
            way: found.way,
            confirmed: false,
        };
        let key = DeviceKey::from_secret(self.key.secret());
        let result = found.joiner.confirm(found.link.conn(), key, &mut |_| {
            if self.cancelled.load(Ordering::SeqCst) {
                return Say::No;
            }
            match *lock(&self.answer) {
                Some(true) => Say::Yes,
                Some(false) => Say::No,
                None => Say::Undecided,
            }
        });
        let (device, gift) = result.map_err(|error| match error {
            PairError::Declined if *lock(&self.answer) == Some(false) => JoinProblem::Cancelled,
            PairError::Declined if self.cancelled.load(Ordering::SeqCst) => JoinProblem::Cancelled,
            PairError::Declined => JoinProblem::Declined,
            _ => JoinProblem::Left,
        })?;
        found.link.conn().patience(IDLE_TIMEOUT);
        Ok(Admitted {
            device,
            server_key: gift.server_key,
            relay: gift
                .relay
                .as_deref()
                .and_then(RelayChoice::parse)
                .unwrap_or_default(),
            peer: found
                .peer
                .filter(|_| gift.port != 0)
                .map(|ip| SocketAddr::new(ip, gift.port)),
            notebook: found.joiner.info.notebook,
            way: found.way,
            link: found.link,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{service::LanSettings, state::MeshState};

    /// Where no broadcasts pass, a device tells each neighbour by itself. A
    /// pairing window that is open here must not take what is meant for the
    /// service.
    #[test]
    fn an_open_window_leaves_announcements_to_the_service() {
        let dirs = [(); 2].map(|()| tempfile::tempdir().unwrap());
        let root = pkm_mesh::RecoveryKit::generate().root_key("pass");
        let state = MeshState::create_first(dirs[0].path(), &root, "Desk").unwrap();
        let vault = state.device.roster.create_op().id().hex();
        let port = UdpSocket::bind(("127.0.0.1", 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let heard = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&heard);
        let service = MeshService::start(
            state,
            pkm_vault_fs::Vault::open(dirs[1].path()).unwrap(),
            LanSettings {
                listen: "127.0.0.1:0".into(),
                peers: Vec::new(),
                discover: Some(port),
                announce: Some(([127, 0, 0, 1], port).into()),
                interval: 30,
            },
            Box::new(move |line| {
                if line.starts_with("discovered") {
                    count.fetch_add(1, Ordering::SeqCst);
                }
            }),
        )
        .unwrap();
        let window = PairingHost::open(
            Arc::clone(&service),
            HostOptions {
                listen_host: "127.0.0.1".into(),
                listen_port: 0,
                announce: Some(([127, 255, 255, 255], port).into()),
                lifetime: Duration::from_secs(60),
                notebook: "Garden".into(),
                server_key: None,
                relay: RelayChoice::Unset,
                common_relay: None,
                meeting: None,
                adopt: None,
            },
        )
        .unwrap();
        // The system picks the listener by the sender, so there are many.
        let tag = discovery::tag(&vault, discovery::hour_now());
        for device in 1..=32 {
            let phone = UdpSocket::bind(("127.0.0.1", 0)).unwrap();
            let packet = discovery::encode(u64::from(device), &tag, device);
            phone.send_to(&packet, ("127.0.0.1", port)).unwrap();
        }
        let until = Instant::now() + Duration::from_secs(5);
        while heard.load(Ordering::SeqCst) < 32 && Instant::now() < until {
            thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(heard.load(Ordering::SeqCst), 32);
        window.cancel();
        service.stop();
    }

    #[test]
    fn proofs_are_counted_in_the_file_and_given_back() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("app/tries");
        let code = Code::random();
        let tries = || Tries::of(file.clone(), &code);
        // A member that showed the code costs nothing.
        for _ in 0..20 {
            assert!(tries().take());
            tries().give_back();
        }
        for _ in 0..MAX_WRONG {
            assert!(!tries().spent());
            assert!(tries().take());
        }
        assert!(tries().spent() && !tries().take());
        tries().give_back();
        assert!(!tries().spent() && tries().take() && !tries().take());
        // What cannot be counted is not sent.
        let nowhere = Tries::of(dir.path().join("app/tries/below"), &code);
        assert!(!nowhere.take());
        // Codes from long ago make room.
        let old = contacts::now() - TRIES_KEPT - 1;
        std::fs::write(&file, format!("{} 5 {old}\n", tries().tag)).unwrap();
        assert!(tries().take());
        assert_eq!(std::fs::read_to_string(&file).unwrap().lines().count(), 1);
    }
}
