//! A device that keeps running. On the local network it accepts sessions
//! at any time (TCP with Noise), announces itself and listens for the
//! vault's other devices when discovery is on, and every interval
//! reconciles the vault folder and syncs with each peer it knows. Members
//! not met there are then dialed over the internet, when that path is on
//! ([`MeshService::set_internet`]). The
//! `pkm-mesh run` tool and `pkm-mcp --mesh` both use it.

use std::{
    collections::{BTreeMap, BTreeSet, btree_map::Entry},
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream, ToSocketAddrs, UdpSocket},
    sync::{
        Arc, Condvar, Mutex, MutexGuard, TryLockError, Weak,
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
    },
    thread::JoinHandle,
    time::{Duration, Instant},
};

pub use pkm_mesh::ask::AskedVersion;
use pkm_mesh::{
    DeviceKey, MemberKey,
    ask::{self, Asked, Question},
    disk::Report,
    guest::GuestView,
    handshake::PairError,
    link::LinkView,
    map::NotRemoved,
    pace::{self, Mark, Paces},
    private::{self, Records},
    session::{Blocking, Conn, Opened, Purpose, at_once},
};
use pkm_vault_fs::Vault;

use crate::{
    contacts::{self, Via},
    discovery,
    guests::GuestSide,
    internet::{Internet, InternetConn, OpenInternet, RelayState},
    mailbox::{self, Address, Courier, MailboxError, MailboxSide, MailboxStatus, Posting, Run},
    members::Members,
    noise::NoiseConn,
    running,
    state::{DeviceStatus, DeviceView, MeshState},
};

/// Where to listen and whom to reach.
#[derive(Clone, Debug)]
pub struct LanSettings {
    /// `HOST:PORT` to accept sessions on (port 0 picks one).
    pub listen: String,
    /// Peers to dial every interval, as `HOST:PORT`.
    pub peers: Vec<String>,
    /// The UDP port for discovery, when on.
    pub discover: Option<u16>,
    /// Where announcements go; the local network's broadcast address on
    /// the discovery port by default.
    pub announce: Option<SocketAddr>,
    /// Seconds between rounds.
    pub interval: u64,
}

/// The last reconcile on schedule: when, and how many paths it took in,
/// wrote, and found shadowed (or why it failed).
#[derive(Clone, Debug)]
pub struct LastRound {
    pub at: u64,
    pub result: Result<(usize, usize, usize), String>,
}

/// How many recent writes the status keeps.
const RECENT: usize = 20;

/// What the device saw when it last looked (for `sync_status` and the
/// device map). It is a snapshot taken after each round and session, so
/// reading it never waits for a session in progress.
#[derive(Clone, Debug)]
pub struct MeshStatus {
    /// When the snapshot was taken (Unix seconds).
    pub as_of: u64,
    pub device: MemberKey,
    pub listening: SocketAddr,
    pub devices: Vec<DeviceView>,
    pub discovered: Vec<String>,
    pub last_round: Option<LastRound>,
    /// When the next round starts, while rounds run.
    pub next_round_at: Option<u64>,
    /// Paths the mesh wrote to the vault folder, newest last, with when.
    pub recent_writes: Vec<(u64, String)>,
    /// How many files the mesh has written since the service started; see
    /// [`MeshService::wait_for_writes`].
    pub writes: u64,
    /// A removal made here is not in the state folder yet: closing the app
    /// now would undo it.
    pub removal_unsaved: bool,
    /// The private sessions that are let in now.
    pub guests: Vec<GuestView>,
    /// The links that let somebody in now.
    pub links: Vec<LinkView>,
    /// Pending-conflict records at snapshot time (path, shown bytes and the
    /// other side are read from the replica; the list is just paths here).
    pub pending_conflicts: Vec<String>,
}

impl MeshStatus {
    /// Legacy conflict copies never written any more; kept for source
    /// compatibility with older callers (always empty reports).
    pub fn recent_conflict_copies(&self) -> impl Iterator<Item = &(u64, String)> {
        self.recent_writes
            .iter()
            .filter(|(_, path)| path.contains(" (conflict "))
    }

    /// When the mesh last wrote to the vault folder.
    pub fn last_write_at(&self) -> Option<u64> {
        self.recent_writes.last().map(|(at, _)| *at)
    }
}

/// Why [`MeshService::remove_devices`] did not finish. Nothing was removed,
/// except for `Save`.
#[derive(Debug, PartialEq, Eq)]
pub enum RemoveError {
    /// A fingerprint names no current member, or more than one.
    Unknown,
    /// This device was removed itself, so its removals would not count.
    NotAMember,
    /// The list includes this device.
    ThisDevice,
    /// Another device is being added right now, or the user's server does
    /// not answer to a list of members that is on its way.
    Busy,
    /// The devices are removed in memory, but that could not be written to
    /// this device's state folder. Every round tries again.
    Save(String),
}

impl From<NotRemoved> for RemoveError {
    fn from(error: NotRemoved) -> Self {
        match error {
            NotRemoved::Unknown => Self::Unknown,
            NotRemoved::NotAMember => Self::NotAMember,
            NotRemoved::ThisDevice => Self::ThisDevice,
        }
    }
}

/// How long a removal waits for a session, a pairing or the user's server to
/// let go.
const REMOVE_WAIT: Duration = Duration::from_secs(10);

/// Every how many rounds the neighbours are told one by one that this device
/// is here: in the first round, and then while one has not been met.
const SWEEP_EVERY: u64 = 10;

/// How long a local peer may take to answer. Without a limit one address
/// that swallows packets (a laptop away from home) holds up every round for
/// minutes.
const LAN_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);

/// How long after a failed session on the local network the device is tried
/// once more.
const RETRY_AFTER: Duration = Duration::from_millis(300);

/// How often an address that announces a device is answered.
const ANSWER_EVERY: Duration = Duration::from_secs(5);

/// How often an address can start a round before its time. Where devices hear
/// each other and cannot connect, each round would else start the next one.
const WAKE_EVERY: Duration = Duration::from_secs(30);

/// How many heard addresses are kept to be tried. An announcement proves
/// nothing, so whoever sends many must not fill the memory or the rounds.
const MOST_HEARD: usize = 64;

/// The longest pause between attempts to reach a device over the internet
/// that is not answering. It dials the others itself when it comes back, and
/// that ends the pause.
const MAX_BACKOFF: Duration = Duration::from_secs(300);

/// Dialing one member over the internet.
#[derive(Default)]
struct Dial {
    /// An attempt or its session is running.
    busy: bool,
    /// A round wanted to reach it meanwhile: what that round took in may
    /// not be in the running session, so another round follows it.
    again: bool,
    failures: u32,
    not_before: Option<Instant>,
}

/// The answer to a new device's call; see [`crate::pair`].
pub(crate) struct PairingCall {
    pub(crate) tag: [u8; 8],
    pub(crate) port: u16,
}

impl PairingCall {
    pub(crate) fn answer(&self, datagram: &[u8]) -> Option<[u8; crate::meet::PACKET]> {
        (crate::meet::called(datagram)? == self.tag)
            .then(|| crate::meet::here(&self.tag, self.port))
    }
}

/// How long another device may take over each step of an answer. A person
/// waits for it, and a device that sleeps must not keep them.
const ASK_PATIENCE: Duration = Duration::from_secs(15);

/// What this device and the user's other ones tell each other
/// ([`pkm_mesh::private`]). In memory only: the app has it from its secret
/// store and puts there what comes.
#[derive(Default)]
struct Private {
    /// The devices the user called their own.
    own: BTreeSet<MemberKey>,
    records: Records,
    /// Of one name, what a device sent last.
    received: BTreeMap<MemberKey, Records>,
    /// Which own devices say the same of this one, as they last said.
    says: BTreeMap<MemberKey, bool>,
    /// How often what they get from this device has changed.
    changes: u64,
}

/// What came from the user's other devices since it was last taken.
#[derive(Default)]
pub struct Received {
    /// Which device, and its records.
    pub records: BTreeMap<MemberKey, Records>,
    pub says: BTreeMap<MemberKey, bool>,
    /// How many records of this device are held for them: none after a start.
    pub held: usize,
}

fn listed(row: pkm_vault_fs::Snapshot) -> AskedVersion {
    AskedVersion {
        revision: row.hash,
        time: row.time,
        size: row.size,
        kind: row.kind,
        deleted: row.deleted,
    }
}

/// Why [`MeshService::set_mailbox`] changed nothing.
#[derive(Debug, PartialEq, Eq)]
pub enum SetMailbox {
    /// The address cannot be read, or is not HTTPS.
    Address,
    Server(MailboxError),
    /// This device could not keep it.
    Save,
}

impl SetMailbox {
    /// Its name in the app's texts.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Address => "address",
            Self::Server(error) => error.code(),
            Self::Save => "save",
        }
    }
}

/// Why a question to another device has no answer.
#[derive(Debug, PartialEq, Eq)]
pub enum AskError {
    /// It is no member any more, or this device is none.
    NotAMember,
    /// It is off, or cannot be reached from here.
    NotReached,
}

/// Addresses by when they were last answered, or started a round. Without the
/// port, which anyone can change at will.
#[derive(Default)]
struct Callers {
    answered: BTreeMap<IpAddr, Instant>,
    woken: BTreeMap<IpAddr, Instant>,
}

/// Every service of this process that hears announcements. The system gives a
/// datagram meant for this device alone to one of the sockets on a port, so a
/// phone that keeps several notebooks in sync hands it to the one it is for.
static HEARING: Mutex<Vec<Weak<MeshService>>> = Mutex::new(Vec::new());

/// Told when the first of this service's sessions begins (`true`) and when the
/// last one ends.
type Busy = Box<dyn Fn(bool) + Send + Sync>;

/// A session, while it runs.
struct Active<'a>(&'a MeshService);

impl<'a> Active<'a> {
    fn begin(service: &'a MeshService) -> Self {
        let mut active = lock(&service.active);
        active.0 += 1;
        if let (1, Some(told)) = (active.0, &active.1) {
            told(true);
        }
        drop(active);
        Self(service)
    }
}

impl Drop for Active<'_> {
    fn drop(&mut self) {
        let mut active = lock(&self.0.active);
        active.0 -= 1;
        if let (0, Some(told)) = (active.0, &active.1) {
            told(false);
        }
    }
}

pub struct MeshService {
    /// This device's key, for the internet path (it is dialed by it).
    pub(crate) key: Arc<DeviceKey>,
    internet: Mutex<Option<Arc<dyn Internet>>>,
    dials: Mutex<BTreeMap<MemberKey, Dial>>,
    pub(crate) state: Mutex<MeshState>,
    members: Arc<Members>,
    pub(crate) vault: Vault,
    settings: LanSettings,
    log: Box<dyn Fn(&str) + Send + Sync>,
    listening: SocketAddr,
    pub(crate) vault_id: String,
    instance: u64,
    announce: Option<(UdpSocket, SocketAddr)>,
    /// What a new device calling with the tag is answered, while a pairing
    /// window is open.
    calls: Mutex<Option<PairingCall>>,
    heard: Mutex<BTreeSet<String>>,
    /// Which device answered at an address of the local network.
    met_at: Mutex<BTreeMap<String, MemberKey>>,
    private: Mutex<Private>,
    /// How often this device wants to be called; see [`MeshService::set_quiet`].
    quiet: AtomicU32,
    paces: Mutex<Paces>,
    callers: Mutex<Callers>,
    /// How many sessions run, and who wants to know whether any does.
    active: Mutex<(usize, Option<Busy>)>,
    /// The connections of the local network that are open now, by number.
    lan: Mutex<(u64, BTreeMap<u64, TcpStream>)>,
    pub(crate) guests: GuestSide,
    mailbox: MailboxSide,
    snapshot: Mutex<MeshStatus>,
    /// Wakes [`MeshService::wait_for_writes`]; goes with `snapshot`.
    written: Condvar,
    /// Rounds so far, for [`SWEEP_EVERY`].
    rounds: AtomicU64,
    /// Set by [`MeshService::stop`]; every thread of the service ends.
    stopping: AtomicBool,
    /// Set by [`MeshService::round_soon`]: the pause between rounds ends.
    soon: AtomicBool,
    /// Wakes the pause between rounds when stopping or asked for a round.
    wake: (Mutex<()>, Condvar),
    threads: Mutex<Vec<JoinHandle<()>>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Connects to a peer on the local network, trying each of its addresses.
fn connect_lan(peer: &str) -> std::io::Result<TcpStream> {
    let mut last = std::io::ErrorKind::AddrNotAvailable.into();
    for address in peer.to_socket_addrs()? {
        match TcpStream::connect_timeout(&address, LAN_CONNECT_TIMEOUT) {
            Ok(stream) => return Ok(stream),
            Err(error) => last = error,
        }
    }
    Err(last)
}

/// The pause after `failures` attempts in a row: the interval doubled each
/// time, up to [`MAX_BACKOFF`].
fn backoff(interval: u64, failures: u32) -> Duration {
    Duration::from_secs(interval.saturating_mul(1 << failures.min(16))).min(MAX_BACKOFF)
}

impl MeshService {
    /// Binds the listener (and the discovery socket) and starts accepting
    /// sessions and hearing announcements in the background. Rounds run
    /// with [`MeshService::run`] or [`MeshService::spawn`].
    pub fn start(
        state: MeshState,
        vault: Vault,
        settings: LanSettings,
        log: Box<dyn Fn(&str) + Send + Sync>,
    ) -> Result<Arc<Self>, String> {
        let listener = TcpListener::bind(&settings.listen)
            .map_err(|error| format!("listen on {}: {error}", settings.listen))?;
        let listening = listener.local_addr().map_err(|error| error.to_string())?;
        let announce = match settings.discover {
            Some(port) => {
                let socket = discovery::socket(port)
                    .map_err(|error| format!("discovery on UDP {port}: {error}"))?;
                let to = settings
                    .announce
                    .unwrap_or_else(|| SocketAddr::from(([255, 255, 255, 255], port)));
                Some((socket, to))
            }
            None => None,
        };
        let snapshot = MeshStatus {
            as_of: contacts::now(),
            device: state.device.member_key(),
            listening,
            devices: state.devices(),
            discovered: Vec::new(),
            last_round: None,
            next_round_at: None,
            recent_writes: Vec::new(),
            writes: 0,
            removal_unsaved: false,
            guests: Vec::new(),
            links: Vec::new(),
            pending_conflicts: Vec::new(),
        };
        let guests = GuestSide::load(state.dir());
        state.members.set(&state.device.roster);
        let service = Arc::new(Self {
            vault_id: state.device.roster.create_op().id().hex(),
            key: Arc::clone(&state.device.key),
            internet: Mutex::new(None),
            dials: Mutex::new(BTreeMap::new()),
            members: Arc::clone(&state.members),
            state: Mutex::new(state),
            vault,
            settings,
            log,
            listening,
            instance: discovery::instance(),
            announce,
            calls: Mutex::new(None),
            heard: Mutex::new(BTreeSet::new()),
            met_at: Mutex::new(BTreeMap::new()),
            private: Mutex::default(),
            quiet: AtomicU32::new(0),
            paces: Mutex::default(),
            callers: Mutex::default(),
            active: Mutex::default(),
            lan: Mutex::default(),
            guests,
            mailbox: MailboxSide::default(),
            snapshot: Mutex::new(snapshot),
            written: Condvar::new(),
            rounds: AtomicU64::new(0),
            stopping: AtomicBool::new(false),
            soon: AtomicBool::new(false),
            wake: (Mutex::new(()), Condvar::new()),
            threads: Mutex::new(Vec::new()),
        });
        let accepting = Arc::clone(&service);
        let accept = std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                if accepting.stopped() {
                    break;
                }
                // One thread per connection: a long incoming session must
                // not block the handshakes queued behind it (that head-of-
                // line stall, with sessions holding the state while large
                // histories transfer, starved every dialer — bug B1).
                // Sessions still serialize on the state lock inside
                // `running::session`; finished handles are swept here so
                // `stop` joins only what is live.
                let service = Arc::clone(&accepting);
                accepting.track(std::thread::spawn(move || {
                    service.session(stream, false);
                }));
            }
        });
        lock(&service.threads).push(accept);
        if let Some((socket, _)) = &service.announce {
            let socket = socket.try_clone().map_err(|error| error.to_string())?;
            // Here a stop ends the read ([`MeshService::stop`]), so a phone
            // at rest is not woken by it. Elsewhere reads time out, and the
            // thread sees a stop within a second.
            #[cfg(not(any(target_os = "linux", target_os = "android")))]
            socket
                .set_read_timeout(Some(Duration::from_secs(1)))
                .map_err(|error| error.to_string())?;
            {
                let mut all = lock(&HEARING);
                all.retain(|service| service.strong_count() > 0);
                all.push(Arc::downgrade(&service));
            }
            let hearing = Arc::clone(&service);
            let hear = std::thread::spawn(move || hearing.hear(socket));
            lock(&service.threads).push(hear);
        }
        Ok(service)
    }

    pub(crate) fn log(&self, message: &str) {
        (self.log)(message);
    }

    pub fn listening(&self) -> SocketAddr {
        self.listening
    }

    fn session(&self, stream: TcpStream, initiator: bool) -> Option<MemberKey> {
        let number = {
            let handle = stream.try_clone().ok()?;
            let mut lan = lock(&self.lan);
            // Under the lock under which `stop_now` cuts them.
            if self.stopped() {
                return None;
            }
            lan.0 += 1;
            let number = lan.0;
            lan.1.insert(number, handle);
            number
        };
        let met = self.session_on(stream, initiator);
        lock(&self.lan).1.remove(&number);
        met
    }

    fn session_on(&self, stream: TcpStream, initiator: bool) -> Option<MemberKey> {
        match NoiseConn::handshake(stream, initiator) {
            Ok(mut conn) => self.serve(&mut conn, initiator, Via::Lan),
            Err(error) => {
                self.log(&format!("session failed: {error}"));
                None
            }
        }
    }

    /// What the other device wants of this connection: a question is
    /// answered, a session runs, and the user's own devices then tell each
    /// other what is theirs alone. Last, both say how often they want to be
    /// called. Returns the device a session was with.
    fn serve(&self, conn: &mut dyn Conn, initiator: bool, via: Via) -> Option<MemberKey> {
        let _active = Active::begin(self);
        let met = if initiator {
            self.sync_over(conn, true, via)?
        } else {
            let first = match conn.recv() {
                Ok(first) => first,
                Err(error) => {
                    self.log(&format!("session failed: {error}"));
                    return None;
                }
            };
            let purpose = Purpose::of(&first);
            let mut opened = Opened::new(&mut *conn, first);
            match purpose {
                Purpose::Ask => {
                    self.answer(&mut opened);
                    return None;
                }
                Purpose::Guest => {
                    self.serve_guest(&mut opened);
                    return None;
                }
                Purpose::Link => {
                    self.answer_link(&mut opened);
                    return None;
                }
                Purpose::Sync => {}
            }
            self.sync_over(&mut opened, false, via)?
        };
        let peer = met.peer;
        let had = Mark {
            frontier: met.frontier,
            roster: met.roster,
            private: lock(&self.private).changes,
            guests: self.guests.mark(),
        };
        let said = lock(&self.private).says.get(&peer).copied();
        self.share_private(conn, initiator, peer);
        self.share_guests(conn, initiator);
        self.share_pace(conn, initiator, peer, had, said);
        Some(peer)
    }

    /// Learns how often `peer` wants to be called, now that it has all that
    /// `had` names. When the connection ended before this, nothing changes.
    /// A quiet one runs without its app, which alone knows whose devices are
    /// whose: what it `said` of this one before goes on to count.
    fn share_pace(
        &self,
        conn: &mut dyn Conn,
        initiator: bool,
        peer: MemberKey,
        had: Mark,
        said: Option<bool>,
    ) {
        let mine = self.quiet.load(Ordering::SeqCst);
        let Ok(every) = at_once(pace::share(&mut Blocking(conn), initiator, mine)) else {
            return;
        };
        let mut paces = lock(&self.paces);
        paces.told(peer, every, contacts::now(), had);
        let every = paces.every(&peer);
        drop(paces);
        if every > 0
            && let Some(said) = said
        {
            lock(&self.private).says.insert(peer, said);
        }
        let mut snapshot = lock(&self.snapshot);
        for device in &mut snapshot.devices {
            if device.key == peer {
                device.quiet = every;
            }
        }
    }

    /// Asks the other devices to call this one only when they have something
    /// new for it, and every `seconds` at most otherwise; 0 takes that back.
    /// They hear of it in the next session with each. Rounds then come from
    /// [`MeshService::round_soon`]: a phone at rest has no clock that runs on.
    pub fn set_quiet(&self, seconds: u32) {
        self.quiet.store(seconds, Ordering::SeqCst);
        self.round_soon();
    }

    pub(crate) fn is_member(&self, key: &MemberKey) -> bool {
        self.members.is_member(key)
    }

    /// Exchanges what only the user's own devices know. A failure costs
    /// nothing: the next session does it again.
    fn share_private(&self, conn: &mut dyn Conn, initiator: bool, peer: MemberKey) {
        let mine = {
            let private = lock(&self.private);
            private.own.contains(&peer).then(|| private.records.clone())
        };
        // Also ends when the user says meanwhile that it is not theirs.
        let goes_on =
            || self.is_member(&peer) && !self.stopped() && lock(&self.private).own.contains(&peer);
        let shared = at_once(private::share(
            &mut Blocking(conn),
            initiator,
            mine.as_ref(),
            &goes_on,
        ));
        // Nothing about the records, and an earlier version just hangs up.
        let Ok(shared) = shared else { return };
        let mut private = lock(&self.private);
        private.says.insert(peer, shared.own);
        // Not when the user took it back meanwhile.
        if !shared.received.is_empty() && private.own.contains(&peer) {
            let from = private.received.entry(peer).or_default();
            from.extend(shared.received);
        }
    }

    /// The devices the user calls their own, by the fingerprints the device
    /// map shows, and what this device has for them: `changed` replaces the
    /// records of the same names. They hear of it now.
    pub fn set_private(&self, own: &[String], changed: Records) {
        let members: BTreeMap<String, MemberKey> = {
            let status = lock(&self.snapshot);
            let others = status
                .devices
                .iter()
                .filter(|device| device.status == DeviceStatus::Member);
            others
                .map(|device| (device.key.hex()[..16].to_owned(), device.key))
                .collect()
        };
        let own = own.iter().filter_map(|name| members.get(name).copied());
        let news = {
            let mut private = lock(&self.private);
            let own: BTreeSet<MemberKey> = own.collect();
            let news = private.own != own || !changed.is_empty();
            private.received.retain(|from, _| own.contains(from));
            private.own = own;
            private.changes += u64::from(news);
            let fits = changed
                .into_iter()
                .filter(|(name, b)| private::fits(name, b));
            private.records.extend(fits);
            news
        };
        if news {
            self.round_soon();
        }
    }

    /// Takes what the user's other devices sent.
    pub fn take_private(&self) -> Received {
        let mut private = lock(&self.private);
        Received {
            records: std::mem::take(&mut private.received),
            says: private.says.clone(),
            held: private.records.len(),
        }
    }

    /// Answers one question of a member, from the versions this device keeps
    /// ([`Vault::note_snapshots`]): never about a file that does not sync,
    /// or that the vault does not let this process read.
    fn answer(&self, conn: &mut dyn Conn) {
        conn.patience(ASK_PATIENCE);
        let mut copy = lock(&self.state).device.session_snapshot();
        let member = |peer: &MemberKey| self.is_member(peer);
        let result = at_once(ask::answer(
            &mut copy,
            &mut Blocking(conn),
            &member,
            async |question: &Question| self.find(question),
        ));
        match result {
            Ok(peer) => self.log(&format!("answered {}", &peer.hex()[..16])),
            Err(error) => self.log(&format!("a question was not answered: {error:?}")),
        }
    }

    fn find(&self, question: &Question) -> Option<Vec<u8>> {
        let path = question.path();
        if pkm_mesh::disk::stays_here(path) || !self.vault.sync_kept_apart(&[path]).is_empty() {
            return None;
        }
        let mut kept = self.vault.note_snapshots(path);
        // Not one written while the note was to stay here.
        kept.retain(|row| {
            let bytes = self.vault.read_note_snapshot(row);
            bytes.is_ok_and(|bytes| self.vault.sync_may_tell(path, &bytes))
        });
        match question {
            Question::Versions { .. } => {
                let rows: Vec<AskedVersion> = kept.into_iter().map(listed).collect();
                serde_json::to_vec(&rows).ok()
            }
            Question::Version { revision, .. } => {
                let row = kept.into_iter().find(|row| row.hash == *revision)?;
                self.vault.read_note_snapshot(&row).ok()
            }
        }
    }

    /// The versions of the note at `path` that the member `device` (its
    /// fingerprint) keeps itself, newest first. Waits for its answer.
    pub fn device_versions(&self, device: &str, path: &str) -> Result<Vec<AskedVersion>, AskError> {
        let question = Question::Versions {
            path: path.to_owned(),
        };
        let answer = self.ask(device, &question)?;
        Ok(AskedVersion::listed(answer.as_deref()))
    }

    /// The bytes of one of them; `None` when it is not kept any more.
    pub fn device_version(
        &self,
        device: &str,
        path: &str,
        revision: &str,
    ) -> Result<Option<Vec<u8>>, AskError> {
        let question = Question::Version {
            path: path.to_owned(),
            revision: revision.to_owned(),
        };
        let answer = self.ask(device, &question)?;
        // Exactly the bytes the list named.
        Ok(answer.filter(|bytes| pkm_core::Revision::of(bytes).to_string() == revision))
    }

    /// Asks one member: at an address of the local network where it was met,
    /// at those where nobody was met yet, and over the internet.
    fn ask(&self, device: &str, question: &Question) -> Result<Option<Vec<u8>>, AskError> {
        let to = {
            let status = lock(&self.snapshot);
            let mut named = status.devices.iter().filter(|other| {
                other.status == DeviceStatus::Member && other.key.hex()[..16] == *device
            });
            match (named.next(), named.next()) {
                (Some(device), None) => device.key,
                _ => return Err(AskError::NotAMember),
            }
        };
        let mut addresses: Vec<String> = self.settings.peers.clone();
        addresses.extend(lock(&self.heard).iter().cloned());
        addresses.sort();
        addresses.dedup();
        {
            let met = lock(&self.met_at);
            addresses.retain(|address| met.get(address).is_none_or(|key| *key == to));
            addresses.sort_by_key(|address| !met.contains_key(address));
        }
        for address in addresses {
            let Ok(stream) = connect_lan(&address) else {
                continue;
            };
            let Ok(mut conn) = NoiseConn::handshake(stream, true) else {
                continue;
            };
            match self.ask_over(&mut conn, to, question) {
                Ok(Asked::Answer(answer)) => {
                    lock(&self.met_at).insert(address, to);
                    return Ok(answer);
                }
                Ok(Asked::Other(other)) => {
                    lock(&self.met_at).insert(address, other);
                }
                // Another device of the network, or this one's address then.
                Err(error) => self.log(&format!("a question had no answer: {error:?}")),
            }
        }
        let Some(internet) = lock(&self.internet).clone() else {
            return Err(AskError::NotReached);
        };
        let mut conn = internet.connect(to).map_err(|_| AskError::NotReached)?;
        let asked = self.ask_over(&mut *conn, to, question);
        conn.finish();
        match asked {
            Ok(Asked::Answer(answer)) => Ok(answer),
            Ok(Asked::Other(_)) => Err(AskError::NotReached),
            Err(pkm_mesh::session::SessionError::NotMember(_)) => Err(AskError::NotAMember),
            Err(error) => {
                self.log(&format!("a question had no answer: {error:?}"));
                Err(AskError::NotReached)
            }
        }
    }

    fn ask_over(
        &self,
        conn: &mut dyn Conn,
        to: MemberKey,
        question: &Question,
    ) -> Result<Asked, pkm_mesh::session::SessionError> {
        conn.patience(ASK_PATIENCE);
        let mut copy = lock(&self.state).device.session_snapshot();
        at_once(ask::ask(&mut copy, &mut Blocking(conn), &to, question))
    }

    /// One session over an open connection: with whom, and what both had at
    /// its end, when it completed.
    fn sync_over(
        &self,
        conn: &mut dyn pkm_mesh::session::Conn,
        initiator: bool,
        via: Via,
    ) -> Option<running::Met> {
        let (reports, met) =
            running::session(&self.state, &self.vault, conn, initiator, via, &|message| {
                self.log(message)
            });
        self.wrote(&reports);
        let peer = met.as_ref().map(|met| met.peer);
        if let Some(met) = &met {
            let since = (contacts::now(), met.frontier.clone());
            lock(&self.mailbox.met).insert(met.peer, since);
        }
        // It is there again, whoever dialed: what is written here next must
        // not wait for the end of a pause from when it was away.
        if let Some(peer) = peer
            && let Some(dial) = lock(&self.dials).get_mut(&peer)
        {
            (dial.failures, dial.not_before) = (0, None);
        }
        // The device list changes with the session's contact; a
        // session that has started since is left alone (its own
        // end refreshes it).
        if let Ok(state) = self.state.try_lock() {
            self.refresh(&state);
        }
        met
    }

    /// Keeps a thread for [`MeshService::stop`] to join.
    fn track(&self, handle: JoinHandle<()>) {
        let mut threads = lock(&self.threads);
        threads.retain(|handle| !handle.is_finished());
        threads.push(handle);
    }

    /// Turns the path beyond the local network on, replaces it, or turns it
    /// off (`None`). `open` gets this device's secret key. Sessions running
    /// over the previous path are cut; what they delivered is kept. When
    /// `open` fails the path is off.
    pub fn set_internet(self: &Arc<Self>, open: Option<OpenInternet<'_>>) -> Result<(), String> {
        let mut current = lock(&self.internet);
        if let Some(previous) = current.take() {
            previous.close();
        }
        lock(&self.dials).retain(|_, dial| {
            (dial.failures, dial.not_before) = (0, None);
            dial.busy
        });
        // Checked under the lock `stop` takes to close the path.
        if self.stopped() {
            return Ok(());
        }
        let Some(open) = open else { return Ok(()) };
        let internet = open(self.key.secret())?;
        *current = Some(Arc::clone(&internet));
        drop(current);
        let service = Arc::clone(self);
        self.track(std::thread::spawn(move || {
            while let Some(conn) = internet.accept() {
                let (session, path) = (Arc::clone(&service), Arc::clone(&internet));
                service.track(std::thread::spawn(move || {
                    session.internet_session(conn, false);
                    drop(path);
                }));
            }
        }));
        self.round_soon();
        Ok(())
    }

    /// How this device stands with its relay; `None` when the path beyond
    /// the local network is off.
    pub fn relay_state(&self) -> Option<RelayState> {
        let internet = lock(&self.internet).clone();
        internet.map(|internet| internet.relay())
    }

    fn internet_session(&self, mut conn: Box<dyn InternetConn>, initiator: bool) {
        self.serve(&mut *conn, initiator, Via::Internet);
        conn.finish();
    }

    /// Dials the members that are not in `met` over the internet, each on a
    /// thread of its own, so one that is off holds up neither the others
    /// nor the round. One that did not answer is tried less and less often,
    /// and one that rests is left alone.
    fn dial_internet(self: &Arc<Self>, met: &BTreeSet<MemberKey>, mark: &Mark) {
        let Some(internet) = lock(&self.internet).clone() else {
            return;
        };
        let devices = lock(&self.snapshot).devices.clone();
        // Removed: the others refuse it.
        if devices
            .iter()
            .any(|device| device.status == DeviceStatus::RemovedSelf)
        {
            return;
        }
        let now = Instant::now();
        for device in devices {
            if device.status != DeviceStatus::Member || met.contains(&device.key) {
                continue;
            }
            {
                let mut dials = lock(&self.dials);
                let dial = dials.entry(device.key).or_default();
                if dial.busy {
                    dial.again = true;
                    continue;
                }
                if dial.not_before.is_some_and(|at| at > now) || self.rests(&device.key, mark) {
                    continue;
                }
                dial.busy = true;
            }
            let (service, internet) = (Arc::clone(self), Arc::clone(&internet));
            self.track(std::thread::spawn(move || {
                let reached = match internet.connect(device.key) {
                    Ok(conn) => {
                        service.internet_session(conn, true);
                        true
                    }
                    Err(error) => {
                        service.log(&format!(
                            "{} not reached over the internet: {error}",
                            &device.key.hex()[..16]
                        ));
                        false
                    }
                };
                // Without the relay nobody can be reached: that says
                // nothing about the other device.
                let counts = internet.relay() == RelayState::Connected;
                let mut dials = lock(&service.dials);
                let dial = dials.entry(device.key).or_default();
                dial.busy = false;
                let again = std::mem::take(&mut dial.again);
                if reached {
                    (dial.failures, dial.not_before) = (0, None);
                    if again {
                        service.round_soon();
                    }
                } else if counts {
                    dial.failures += 1;
                    dial.not_before =
                        Some(Instant::now() + backoff(service.settings.interval, dial.failures));
                }
            }));
        }
    }

    /// Lets this device use the user's own server as a mailbox, through
    /// `courier`, and goes on with the server that is kept in the state
    /// folder, if there is one.
    pub fn use_mailbox(self: &Arc<Self>, courier: Courier) {
        *lock(&self.mailbox.courier) = Some(courier);
        let kept = Run::load(lock(&self.state).dir());
        let status = |address: &str, state| MailboxStatus {
            address: address.to_owned(),
            state,
            last: None,
            went_back: false,
            trouble: false,
            other_version: false,
        };
        match kept {
            Ok(None) => return,
            Ok(Some(run)) => {
                let shown = status(run.mailbox.address().shown(), "connecting");
                *lock(&self.mailbox.status) = Some(shown);
                *lock(&self.mailbox.run) = Some(run);
            }
            Err(error) => {
                self.log(&format!("the saved server could not be read: {error}"));
                *lock(&self.mailbox.status) = Some(status("", "unreadable"));
            }
        }
        self.round_soon();
    }

    /// How this device stands with the server; `None` when it uses none.
    pub fn mailbox_status(&self) -> Option<MailboxStatus> {
        lock(&self.mailbox.status).clone()
    }

    /// Ends a visit that runs and returns the connection.
    fn take_mailbox(&self) -> MutexGuard<'_, Option<Run>> {
        self.mailbox.cancel.store(true, Ordering::SeqCst);
        let run = lock(&self.mailbox.run);
        self.mailbox.cancel.store(false, Ordering::SeqCst);
        run
    }

    /// Also uses the server at `address`: with a one-time code from it, when
    /// it does not know this device yet. Waits for the server's answers. When
    /// this fails, all stays as it was.
    pub fn set_mailbox(self: &Arc<Self>, address: &str, code: &str) -> Result<(), SetMailbox> {
        let courier = lock(&self.mailbox.courier).clone();
        let courier = courier.ok_or(SetMailbox::Server(MailboxError::NotAServer))?;
        let address = Address::parse(address).ok_or(SetMailbox::Address)?;
        let mut run = self.take_mailbox();
        let (device, folder) = {
            let state = lock(&self.state);
            (state.device.session_snapshot(), state.dir().to_owned())
        };
        let ended = || self.stopped();
        let post = Posting::new(courier, &ended, &self.members);
        let before = run.as_ref().map(|run| &run.mailbox);
        let mailbox = at_once(pkm_mesh::mailbox::Mailbox::connect(
            before, address, code, &device, &post, &post,
        ))
        .map_err(SetMailbox::Server)?;
        let mut next = Run::new(mailbox);
        next.save(&folder).map_err(|error| {
            self.log(&format!("the server could not be kept: {error}"));
            SetMailbox::Save
        })?;
        let moved = run
            .as_ref()
            .is_some_and(|run| run.mailbox.address() != next.mailbox.address());
        if moved && let Some(old) = run.as_mut() {
            // The one before waits for this device no longer; without an
            // answer it stops waiting by itself, after two months.
            let _ = at_once(old.mailbox.leave(&device, &post));
        }
        *lock(&self.mailbox.status) = Some(MailboxStatus {
            address: next.mailbox.address().shown().to_owned(),
            state: "connecting",
            last: None,
            went_back: false,
            trouble: false,
            other_version: false,
        });
        *run = Some(next);
        drop(run);
        {
            let mut timing = lock(&self.mailbox.timing);
            (timing.failures, timing.not_before) = (0, None);
        }
        self.round_soon();
        Ok(())
    }

    /// Stops using the server and tells it, if it can be reached. What only
    /// the server had for others stays there for them.
    pub fn leave_mailbox(&self) -> std::io::Result<()> {
        let mut run = self.take_mailbox();
        let (device, folder) = {
            let state = lock(&self.state);
            (state.device.session_snapshot(), state.dir().to_owned())
        };
        // First here: also without an answer it is off.
        mailbox::forget(&folder)?;
        let left = run.take();
        *lock(&self.mailbox.status) = None;
        let courier = lock(&self.mailbox.courier).clone();
        if let (Some(mut left), Some(courier)) = (left, courier) {
            let ended = || self.stopped();
            let post = Posting::new(courier, &ended, &self.members);
            if let Err(error) = at_once(left.mailbox.leave(&device, &post)) {
                self.log(&format!("the server was not told: {error}"));
            }
        }
        Ok(())
    }

    /// Goes to the server on a thread of its own, when it is time. A round
    /// that comes too soon after a visit is made up for by one more.
    fn visit_soon(self: &Arc<Self>) {
        if lock(&self.mailbox.status).is_none() {
            return;
        }
        {
            let mut timing = lock(&self.mailbox.timing);
            if timing.busy {
                timing.again = true;
                return;
            }
            let now = Instant::now();
            if timing.failures > 0 && timing.not_before.is_some_and(|at| at > now) {
                return;
            }
            timing.busy = true;
        }
        let service = Arc::clone(self);
        self.track(std::thread::spawn(move || service.visits()));
    }

    fn visits(&self) {
        let mut reconcile = false;
        loop {
            // The pause after the visit before, unless the service stops.
            while !self.stopped()
                && lock(&self.mailbox.timing)
                    .not_before
                    .is_some_and(|at| at > Instant::now())
            {
                reconcile = true;
                std::thread::sleep(Duration::from_millis(100));
            }
            lock(&self.mailbox.timing).again = false;
            let result = if self.stopped() {
                Ok(())
            } else {
                self.visit(reconcile)
            };
            let mut timing = lock(&self.mailbox.timing);
            match result {
                Ok(()) => {
                    timing.failures = 0;
                    timing.not_before = Some(Instant::now() + mailbox::PAUSE);
                }
                // Another device was faster: again, from what it left.
                Err(MailboxError::Overtaken | MailboxError::MembersChanged)
                    if timing.failures < 5 =>
                {
                    timing.failures += 1;
                    timing.not_before = Some(Instant::now() + mailbox::PAUSE);
                    timing.again = true;
                }
                Err(_) => {
                    timing.failures += 1;
                    timing.not_before =
                        Some(Instant::now() + backoff(self.settings.interval, timing.failures));
                    timing.again = false;
                }
            }
            if !timing.again || self.stopped() {
                timing.busy = false;
                return;
            }
        }
    }

    /// One visit to the server: takes what is there, saves it, shows it in the
    /// folder, and leaves what the others lack. Requests go out with nothing
    /// locked but the connection itself.
    fn visit(&self, reconcile: bool) -> Result<(), MailboxError> {
        let Some(courier) = lock(&self.mailbox.courier).clone() else {
            return Ok(());
        };
        let mut guard = lock(&self.mailbox.run);
        let Some(run) = guard.as_mut() else {
            return Ok(());
        };
        let ended = || self.stopped() || self.mailbox.cancelled();
        let post = Posting::new(courier, &ended, &self.members);
        for (peer, (at, frontier)) in std::mem::take(&mut *lock(&self.mailbox.met)) {
            run.mailbox.met(peer, frontier, at);
        }
        let result = self.visit_with(run, reconcile, &post);
        if ended() {
            return Ok(());
        }
        let folder = lock(&self.state).dir().to_owned();
        if let Err(error) = run.save(&folder) {
            self.log(&format!(
                "what is known of the server was not kept: {error}"
            ));
        }
        let now = contacts::now();
        if let Some(status) = &mut *lock(&self.mailbox.status) {
            match &result {
                Ok(()) => (status.state, status.last) = ("on", Some(now)),
                Err(MailboxError::Overtaken | MailboxError::MembersChanged) => {}
                Err(error) => status.state = error.code(),
            }
            status.went_back = run.mailbox.went_back(now);
            status.trouble = run.mailbox.trouble();
            status.other_version = run.mailbox.other_version();
        }
        if let Err(error) = &result {
            self.log(&format!("server: {error}"));
        }
        result
    }

    fn visit_with(
        &self,
        run: &mut Run,
        reconcile: bool,
        post: &Posting<'_>,
    ) -> Result<(), MailboxError> {
        let own = |message: String| {
            self.log(&format!("server: {message}"));
            MailboxError::Local
        };
        let mut snapshot = lock(&self.state).device.session_snapshot();
        let before = snapshot.replica.frontier();
        let known = snapshot.roster.ids();
        let fetched = at_once(run.mailbox.fetch(&mut snapshot, contacts::now(), post));
        // Also a removal that came from there waits for a list that is on its
        // way: one of a server that was left just now.
        let turn = if snapshot.roster.ids() == known {
            None
        } else {
            let turn = self.members.turn(&|| !(post.ended)());
            Some(turn.ok_or(MailboxError::MembersChanged)?)
        };
        let snapshot = {
            let mut state = lock(&self.state);
            let news = fetched != Ok(Default::default()) || snapshot.replica.frontier() != before;
            let taken = state.device.take_over(&snapshot);
            self.members.set(&state.device.roster);
            taken.map_err(own)?;
            // On disk before the others hear that it is here.
            state.flush().map_err(|error| own(error.to_string()))?;
            if news || reconcile {
                let report =
                    running::report(&mut state, &self.vault, "with the server", &|m| self.log(m))
                        .map_err(own)?;
                self.wrote(std::slice::from_ref(&report));
            }
            self.refresh(&state);
            state.device.session_snapshot()
        };
        drop(turn);
        fetched?;
        let sent = run.mailbox.send(&snapshot, contacts::now(), post, post);
        at_once(sent).map(|_| ())
    }

    /// Notes the paths the mesh wrote to the folder.
    pub(crate) fn wrote(&self, reports: &[Report]) {
        let written = reports.iter().flat_map(|report| &report.written);
        self.wrote_files(written);
    }

    /// [`Self::wrote`] for files that a guest changed.
    pub(crate) fn wrote_files<'a>(&self, paths: impl Iterator<Item = &'a String>) {
        let now = contacts::now();
        let mut snapshot = lock(&self.snapshot);
        let before = snapshot.writes;
        for path in paths {
            snapshot.recent_writes.push((now, path.clone()));
            snapshot.writes += 1;
        }
        if snapshot.writes != before {
            self.written.notify_all();
        }
        let excess = snapshot.recent_writes.len().saturating_sub(RECENT);
        snapshot.recent_writes.drain(..excess);
    }

    /// Waits until the mesh has written other than `seen` files to the vault
    /// folder (see [`MeshStatus::writes`]), the service stops, or `most` is
    /// over; returns the count then. What the app shows follows from this
    /// at once, not on the next round.
    pub fn wait_for_writes(&self, seen: u64, most: Duration) -> u64 {
        let (snapshot, _) = self
            .written
            .wait_timeout_while(lock(&self.snapshot), most, |snapshot| {
                snapshot.writes == seen && !self.stopped()
            })
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        snapshot.writes
    }

    /// Takes a new snapshot of what the state shows (the caller holds it).
    pub(crate) fn refresh(&self, state: &MeshState) {
        self.list_for_guests(state);
        let mut devices = state.devices();
        {
            let paces = lock(&self.paces);
            for device in &mut devices {
                device.quiet = paces.every(&device.key);
            }
        }
        let discovered = lock(&self.heard).iter().cloned().collect();
        let pending: Vec<String> = state
            .device
            .replica
            .pending_conflicts()
            .into_iter()
            .map(|record| record.path)
            .collect();
        let mut snapshot = lock(&self.snapshot);
        snapshot.as_of = contacts::now();
        snapshot.devices = devices;
        snapshot.discovered = discovered;
        snapshot.pending_conflicts = pending;
        snapshot.removal_unsaved &= !state.is_saved();
    }

    /// The pending-conflict records held by this device, fresh from the
    /// replica (waits for a session in progress on the state lock).
    pub fn pending_conflicts(&self) -> Vec<pkm_core::merge::PendingConflict> {
        let state = lock(&self.state);
        state.device.replica.pending_conflicts()
    }

    /// Answers a pending mesh conflict: appends the chosen side as a new
    /// version (for keep-shown/other/both alike; both sides stay in history),
    /// makes it durable, and wakes a round so the
    /// vault folder shows it. Returns whether a conflict pended.
    pub fn resolve_pending(
        &self,
        path: &str,
        choice: pkm_core::merge::ConflictChoice,
    ) -> Result<bool, String> {
        let mut state = lock(&self.state);
        let mut done = false;
        if choice == pkm_core::merge::ConflictChoice::KeepShown
            && state.device.replica.pending_conflict(path).is_some()
        {
            // What is shown is what the file holds now. The app writes the
            // chosen text there first; taken in, that write is the answer.
            state.device.replica.answering(Some(path));
            let report = running::report(&mut state, &self.vault, "before an answer", &|m| {
                self.log(m)
            });
            state.device.replica.answering(None);
            let report = report?;
            self.wrote(std::slice::from_ref(&report));
            done = state.device.replica.pending_conflict(path).is_none();
        }
        done = state.device.replica.resolve_pending(path, choice) || done;
        if done {
            state.flush().map_err(|error| error.to_string())?;
        }
        drop(state);
        if done {
            self.round_soon();
        }
        Ok(done)
    }

    /// Removes the members with these fingerprints (as the device map shows
    /// them): all of them or, when one cannot be removed, none. The removal
    /// is saved before this returns; the others learn of it in the round
    /// that starts now, or whenever they next meet a device that knows.
    pub fn remove_devices(&self, fingerprints: &[String]) -> Result<(), RemoveError> {
        let until = Instant::now() + REMOVE_WAIT;
        // Held until the removal is saved: no list with the device on it goes
        // to the server meanwhile, or is on its way.
        let _turn = self
            .members
            .turn(&|| Instant::now() < until)
            .ok_or(RemoveError::Busy)?;
        let left = until.saturating_duration_since(Instant::now());
        let mut state = self.lock_within(left).ok_or(RemoveError::Busy)?;
        let removed = pkm_mesh::map::remove(&mut state.device, fingerprints);
        self.members.set(&state.device.roster);
        let count = removed?;
        let saved = state.flush();
        self.log(&format!("removed {} device(s)", count));
        lock(&self.snapshot).removal_unsaved |= saved.is_err();
        self.refresh(&state);
        drop(state);
        self.round_soon();
        saved.map_err(|error| RemoveError::Save(error.to_string()))
    }

    /// The state, if it becomes free within `wait` (pairing holds it while
    /// the user decides).
    fn lock_within(&self, wait: Duration) -> Option<MutexGuard<'_, MeshState>> {
        let deadline = std::time::Instant::now() + wait;
        loop {
            match self.state.try_lock() {
                Ok(guard) => return Some(guard),
                Err(TryLockError::Poisoned(poisoned)) => return Some(poisoned.into_inner()),
                Err(TryLockError::WouldBlock) if std::time::Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(TryLockError::WouldBlock) => return None,
            }
        }
    }

    /// A note's retained mesh versions (T17), newest first. The writing
    /// device's roster name replaces the author label the replica
    /// reports; a removed or unknown author's label is kept as is.
    pub fn note_versions(
        &self,
        path: &str,
    ) -> Result<Vec<pkm_core::versions::NoteVersion>, pkm_vault_fs::HistoryError> {
        let state = lock(&self.state);
        let versions = pkm_mesh::map::note_versions(&state.device, path);
        if versions.is_empty() {
            return Err(pkm_vault_fs::HistoryError::NoHistory);
        }
        Ok(versions)
    }

    /// One retained mesh version's bytes by its listing revision (T17).
    pub fn read_note_version(
        &self,
        path: &str,
        revision: &str,
    ) -> Result<Vec<u8>, pkm_vault_fs::HistoryError> {
        let state = lock(&self.state);
        state
            .device
            .replica
            .read_note_version(path, revision)
            .ok_or(pkm_vault_fs::HistoryError::NotFound)
    }

    pub(crate) fn stopped(&self) -> bool {
        self.stopping.load(Ordering::SeqCst)
    }

    fn hear(&self, socket: UdpSocket) {
        let mut buffer = [0u8; 64];
        while !self.stopped() {
            let (length, from) = match socket.recv_from(&mut buffer) {
                // What a stop makes of it, without an address on Linux.
                _ if self.stopped() => break,
                Ok(received) => received,
                Err(error)
                    if matches!(
                        error.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) =>
                {
                    continue;
                }
                Err(_) => break,
            };
            let datagram = &buffer[..length];
            if self.heard_one(&socket, datagram, from) {
                continue;
            }
            let others: Vec<Arc<Self>> = lock(&HEARING).iter().filter_map(Weak::upgrade).collect();
            others
                .iter()
                .filter(|other| other.hears_as(self))
                .any(|other| other.heard_one(&socket, datagram, from));
        }
    }

    /// Whether this service runs beside `other` on the same port.
    fn hears_as(&self, other: &Self) -> bool {
        !std::ptr::eq(self, other)
            && !self.stopped()
            && self.settings.discover == other.settings.discover
    }

    /// Takes one datagram from `from`; false when it is not for this service.
    fn heard_one(&self, socket: &UdpSocket, datagram: &[u8], from: SocketAddr) -> bool {
        if let Some(answer) = lock(&self.calls)
            .as_ref()
            .and_then(|call| call.answer(datagram))
        {
            let _ = socket.send_to(&answer, from);
            return true;
        }
        let hour = discovery::hour_now();
        let Some(port) = discovery::decode(datagram, self.instance, &self.vault_id, hour) else {
            return false;
        };
        let mut callers = lock(&self.callers);
        let Callers { answered, woken } = &mut *callers;
        let peer = SocketAddr::new(from.ip(), port).to_string();
        // It may not hear this device: many phones get no broadcasts.
        // Told directly it can send what it has at once, and need not
        // wait to be dialed. The limit also ends the exchange, since
        // the answer is an announcement too.
        answered.retain(|_, at| at.elapsed() < ANSWER_EVERY);
        if let Entry::Vacant(first) = answered.entry(from.ip()) {
            first.insert(Instant::now());
            let tag = discovery::tag(&self.vault_id, hour);
            let answer = discovery::encode(self.instance, &tag, self.listening.port());
            let _ = socket.send_to(&answer, from);
        }
        let new = {
            let mut heard = lock(&self.heard);
            heard.len() < MOST_HEARD && heard.insert(peer.clone())
        };
        if new {
            self.log(&format!("discovered {peer}"));
            // What was written while it was away goes out now.
            woken.retain(|_, at| at.elapsed() < WAKE_EVERY);
            if let Entry::Vacant(first) = woken.entry(from.ip()) {
                first.insert(Instant::now());
                self.round_soon();
            }
        }
        true
    }

    /// One round: announce, reconcile, sync with every known peer on the
    /// local network, then dial the members not met there over the internet.
    pub fn round(self: &Arc<Self>) {
        if let Some((socket, to)) = &self.announce {
            let tag = discovery::tag(&self.vault_id, discovery::hour_now());
            let datagram = discovery::encode(self.instance, &tag, self.listening.port());
            if let Err(error) = discovery::send(socket, &datagram, *to) {
                self.log(&format!("announce failed: {error}"));
            }
            // Some routers pass no broadcasts between their devices, so now
            // and then every neighbour is told by itself.
            let turn = self.rounds.fetch_add(1, Ordering::Relaxed);
            if turn.is_multiple_of(SWEEP_EVERY)
                && to.ip() == Ipv4Addr::BROADCAST
                && (turn == 0 || self.misses_someone())
            {
                discovery::sweep(socket, &datagram, to.port());
            }
        }
        let mut peers = self.settings.peers.clone();
        peers.extend(lock(&self.heard).iter().cloned());
        peers.sort();
        peers.dedup();
        let mark = {
            let mut state = lock(&self.state);
            let result = running::report(&mut state, &self.vault, "on schedule", &|m| self.log(m));
            let last = LastRound {
                at: contacts::now(),
                result: match &result {
                    Ok(report) => Ok((
                        report.taken.len(),
                        report.written.len(),
                        report.shadowed.len(),
                    )),
                    Err(message) => {
                        self.log(message);
                        Err(message.clone())
                    }
                },
            };
            if let Ok(report) = &result {
                self.wrote(std::slice::from_ref(report));
            }
            lock(&self.snapshot).last_round = Some(last);
            self.refresh(&state);
            Mark::of(
                &state.device,
                lock(&self.private).changes,
                self.guests.mark(),
            )
        };
        let mut met = BTreeSet::new();
        for peer in &peers {
            if self.stopped() {
                break;
            }
            let there = lock(&self.met_at).get(peer).copied();
            if let Some(there) = there.filter(|there| self.rests(there, &mark)) {
                met.insert(there);
                continue;
            }
            match connect_lan(peer) {
                Ok(stream) => {
                    // A device that answers and soon drops the session is
                    // most likely in the middle of another one.
                    let began = Instant::now();
                    let reached = self.session(stream, true).or_else(|| {
                        if self.stopped() || began.elapsed() > LAN_CONNECT_TIMEOUT {
                            return None;
                        }
                        std::thread::sleep(RETRY_AFTER);
                        self.session(connect_lan(peer).ok()?, true)
                    });
                    if let Some(key) = reached {
                        lock(&self.met_at).insert(peer.clone(), key);
                    }
                    met.extend(reached);
                }
                Err(error) => {
                    self.log(&format!("{peer} unreachable: {error}"));
                    // A device that is still here announces itself again;
                    // one that left must not be dialed forever.
                    lock(&self.heard).remove(peer);
                    lock(&self.met_at).remove(peer);
                }
            }
        }
        if !self.stopped() {
            self.dial_internet(&met, &mark);
            self.visit_soon();
        }
        // Auto-compaction trigger (mesh stress hunt, MESH-STRESS-03):
        // `flush()` is where a log past its byte budget is rewritten.
        // Sessions only append via `Save`; without this per-round flush
        // a continuously running device never compacts and `mesh.log`
        // grows without bound across churn. The doubling rule inside
        // `flush()` keeps the rewrite amortized.
        {
            let mut state = lock(&self.state);
            if let Err(error) = state.flush() {
                self.log(&format!("flush failed: {error}"));
            }
        }
    }

    /// Whether `peer` asked to be left alone and lacks nothing of `mark`.
    fn rests(&self, peer: &MemberKey, mark: &Mark) -> bool {
        lock(&self.paces).rests(peer, contacts::now(), mark)
    }

    /// Runs rounds on this thread, `rounds` of them or forever, until
    /// [`MeshService::stop`]. A given number of rounds also waits for the
    /// internet sessions they started.
    pub fn run(self: &Arc<Self>, rounds: Option<u64>) {
        let mut round = 0;
        while !self.stopped() {
            self.round();
            round += 1;
            if rounds.is_some_and(|rounds| round >= rounds) || self.stopped() {
                break;
            }
            let quiet = u64::from(self.quiet.load(Ordering::SeqCst));
            let (next, most) = match quiet {
                0 => (self.settings.interval, self.settings.interval),
                // Only in case nobody asks for a round.
                quiet => (quiet, 2 * quiet),
            };
            lock(&self.snapshot).next_round_at = Some(contacts::now() + next);
            let pause = running::pause_length(most);
            let (gate, wake) = &self.wake;
            let guard = lock(gate);
            // Woken early by a stop or a request for a round.
            let _ = wake
                .wait_timeout_while(guard, pause, |_| {
                    !self.stopped() && !self.soon.load(Ordering::SeqCst)
                })
                .map_err(|_| ());
            self.soon.store(false, Ordering::SeqCst);
        }
        lock(&self.snapshot).next_round_at = None;
        while rounds.is_some()
            && (lock(&self.dials).values().any(|dial| dial.busy) || lock(&self.mailbox.timing).busy)
        {
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// One round now, then waits until nothing of it runs any more, and at
    /// least for `least`: who was waiting for this device comes by itself.
    /// Ends after `most` at the latest.
    pub fn round_to_end(self: &Arc<Self>, least: Duration, most: Duration) {
        let began = Instant::now();
        self.round();
        let busy = || {
            lock(&self.active).0 > 0
                || lock(&self.dials).values().any(|dial| dial.busy)
                || lock(&self.mailbox.timing).busy
        };
        while !self.stopped() && began.elapsed() < most && (began.elapsed() < least || busy()) {
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    /// Calls `told` when the first session begins and when the last one ends,
    /// so that a phone can stay awake in between.
    pub fn on_busy(&self, told: impl Fn(bool) + Send + Sync + 'static) {
        let mut active = lock(&self.active);
        if active.0 > 0 {
            told(true);
        }
        active.1 = Some(Box::new(told));
    }

    /// Runs rounds forever on a thread of its own.
    pub fn spawn(self: &Arc<Self>) {
        let service = Arc::clone(self);
        let rounds = std::thread::spawn(move || service.run(None));
        lock(&self.threads).push(rounds);
    }

    /// Stops the service: no new round or session starts, a session in
    /// progress on the local network finishes (one over the internet is
    /// cut; what it delivered is kept), the listener closes, and every
    /// thread ends. Once
    /// the last handle to the service is dropped, its device (and owner
    /// lock) is free for another process or a new service.
    pub fn stop(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        self.members.close();
        self.wake.1.notify_all();
        drop(lock(&self.snapshot));
        self.written.notify_all();
        if let Some(internet) = lock(&self.internet).take() {
            internet.close();
        }
        // Unblocks the listener; it sees the stop and closes.
        #[cfg(any(target_os = "linux", target_os = "android"))]
        if let Some((socket, _)) = &self.announce {
            // Ends the read in `hear`. It answers that the socket is not
            // connected, and does it all the same.
            let _ = socket2::SockRef::from(socket).shutdown(std::net::Shutdown::Both);
        }
        let _ = TcpStream::connect_timeout(
            &SocketAddr::new(
                if self.listening.ip().is_unspecified() {
                    std::net::Ipv4Addr::LOCALHOST.into()
                } else {
                    self.listening.ip()
                },
                self.listening.port(),
            ),
            Duration::from_secs(1),
        );
        let current = std::thread::current().id();
        loop {
            // Until none is left: a connection accepted just before the
            // stop may have started one more.
            let threads: Vec<JoinHandle<()>> = lock(&self.threads).drain(..).collect();
            if threads.is_empty() {
                break;
            }
            for thread in threads {
                if thread.thread().id() != current {
                    let _ = thread.join();
                }
            }
        }
        drop(lock(&self.state));
    }

    /// [`MeshService::stop`] for a caller that somebody waits for: a session
    /// in progress on the local network is cut too. What it delivered is
    /// kept, and the next one goes on from there.
    pub fn stop_now(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        for stream in lock(&self.lan).1.values() {
            let _ = stream.shutdown(std::net::Shutdown::Both);
        }
        self.stop();
    }

    /// Ends the pause between rounds, so the next round (reconcile, then
    /// every known peer) starts now; for example after a device was added.
    pub fn round_soon(&self) {
        let (gate, wake) = &self.wake;
        let _guard = lock(gate);
        self.soon.store(true, Ordering::SeqCst);
        wake.notify_all();
    }

    /// Answers calls for a pairing window on the discovery port, which this
    /// service holds already, or stops (`None`).
    pub(crate) fn answer_calls(&self, call: PairingCall) {
        *lock(&self.calls) = Some(call);
    }

    /// The window with this tag is closed; one opened since is not.
    pub(crate) fn answer_no_calls(&self, tag: [u8; 8]) {
        lock(&self.calls).take_if(|call| call.tag == tag);
    }

    /// Whether this service holds the discovery port `port`. The system gives
    /// a datagram meant for one device to only one of the sockets on a port,
    /// so nothing else in this process may listen there.
    pub(crate) fn hears(&self, port: u16) -> bool {
        self.settings.discover == Some(port)
    }

    /// Whether a member of the group has not been met in the last rounds.
    fn misses_someone(&self) -> bool {
        let now = contacts::now();
        lock(&self.snapshot).devices.iter().any(|device| {
            device.status == DeviceStatus::Member
                && device.contact.as_ref().is_none_or(|contact| {
                    let pause = (self.settings.interval * SWEEP_EVERY).max(2 * device.quiet);
                    contact.last < now.saturating_sub(pause)
                })
        })
    }

    /// Where a device of this group accepts sessions, as pairing learned.
    /// Tried in the next round and forgotten when it does not answer.
    pub fn try_at(&self, address: SocketAddr) {
        lock(&self.heard).insert(address.to_string());
        self.round_soon();
    }

    /// This device's name, as the group knows it.
    pub fn device_name(&self) -> String {
        let status = lock(&self.snapshot);
        status
            .devices
            .iter()
            .find(|device| device.key == status.device)
            .map(|device| device.name.clone())
            .unwrap_or_default()
    }

    /// Makes `key` a member called `name`: the vault is reconciled first, so
    /// the new device gets the current notes, and the approval is on disk
    /// when this returns the group's create operation. Both users have
    /// confirmed by now, so the device is held only for this and not while
    /// anyone decides.
    pub fn admit(&self, key: MemberKey, name: &str) -> Result<pkm_mesh::membership::Op, PairError> {
        let log = |message: &str| self.log(message);
        let mut state = lock(&self.state);
        let before = running::report(&mut state, &self.vault, "before pairing", &log)
            .map_err(|message| PairError::Io(std::io::Error::other(message)))?;
        self.wrote(std::slice::from_ref(&before));
        state
            .device
            .approve(key, name)
            .map_err(|_| PairError::NotAMember)?;
        self.members.set(&state.device.roster);
        state.flush()?;
        self.log(&format!("approved {}", key.hex()));
        self.refresh(&state);
        Ok(state.device.roster.create_op().clone())
    }

    /// The first session with a device just admitted, over the connection it
    /// was paired on. It is a member now: a failure here only delays its
    /// copy of the vault until the next round.
    pub(crate) fn first_session(&self, conn: &mut dyn pkm_mesh::session::Conn, via: Via) {
        self.sync_over(conn, false, via);
    }

    /// Waits for a session in progress and holds the state, so the process
    /// can exit without cutting one short.
    pub fn quiet(&self) -> MutexGuard<'_, MeshState> {
        lock(&self.state)
    }

    /// The latest snapshot; never waits for a session.
    pub fn status(&self) -> MeshStatus {
        let mut status = lock(&self.snapshot).clone();
        status.guests = self.guests();
        status.links = self.links();
        status
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use pkm_mesh::{RecoveryKit, connect};

    use super::*;
    use crate::{map::device_map, state::DeviceStatus};

    fn settings() -> LanSettings {
        LanSettings {
            listen: "127.0.0.1:0".into(),
            peers: Vec::new(),
            discover: None,
            announce: None,
            interval: 1,
        }
    }

    /// This device with one more member, running on a synthetic vault.
    fn running() -> (Arc<MeshService>, MemberKey, [tempfile::TempDir; 3]) {
        let dirs = [(); 3].map(|()| tempfile::tempdir().unwrap());
        let root = RecoveryKit::generate().root_key("pass");
        let mut a = MeshState::create_first(dirs[0].path(), &root, "Desktop").unwrap();
        let create = a.device.roster.create_op().clone();
        let mut b = MeshState::create_joining(dirs[1].path(), create).unwrap();
        let laptop = b.device.member_key();
        a.device.approve(laptop, "Laptop").unwrap();
        connect(&mut a.device, &mut b.device, None).unwrap();
        a.flush().unwrap();
        fs::write(dirs[2].path().join("Plan.md"), "first\n").unwrap();
        let vault = Vault::open(dirs[2].path()).unwrap();
        let service = MeshService::start(a, vault, settings(), Box::new(|_| {})).unwrap();
        service.round();
        (service, laptop, dirs)
    }

    /// Whoever repeats an announcement with other ports, or cannot be
    /// connected to, starts one round and not one after another.
    #[test]
    fn announcements_do_not_drive_the_rounds() {
        let dirs = [(); 2].map(|()| tempfile::tempdir().unwrap());
        let root = RecoveryKit::generate().root_key("pass");
        let state = MeshState::create_first(dirs[0].path(), &root, "Desktop").unwrap();
        let free = UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = free.local_addr().unwrap().port();
        drop(free);
        let calling = LanSettings {
            discover: Some(port),
            announce: Some(([127, 0, 0, 1], 9).into()),
            interval: 300,
            ..settings()
        };
        let vault = Vault::open(dirs[1].path()).unwrap();
        let service = MeshService::start(state, vault, calling, Box::new(|_| {})).unwrap();
        service.spawn();
        let rounds = || service.rounds.load(Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(rounds(), 1);
        let caller = UdpSocket::bind("127.0.0.1:0").unwrap();
        caller
            .set_read_timeout(Some(Duration::from_millis(1)))
            .unwrap();
        let tag = discovery::tag(&service.vault_id, discovery::hour_now());
        let mut answers = 0;
        for port in 1..=200u16 {
            let call = discovery::encode(7, &tag, port);
            caller
                .send_to(&call, ("127.0.0.1", service.settings.discover.unwrap()))
                .unwrap();
            answers += usize::from(caller.recv(&mut [0; 64]).is_ok());
        }
        std::thread::sleep(Duration::from_millis(500));
        assert!(answers <= 1, "{answers}");
        assert_eq!(rounds(), 2);
        assert!(lock(&service.heard).len() <= MOST_HEARD);
        service.stop();
    }

    /// A path on which nobody answers.
    #[derive(Default)]
    struct Silent(AtomicU64);

    impl Internet for Silent {
        fn accept(&self) -> Option<Box<dyn InternetConn>> {
            None
        }
        fn connect(&self, _: MemberKey) -> Result<Box<dyn InternetConn>, String> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Err("away".into())
        }
        fn relay(&self) -> RelayState {
            RelayState::Connected
        }
        fn close(&self) {}
    }

    /// A device that was away is dialed less and less often. Once it comes
    /// by itself, the next save here goes to it at once.
    #[test]
    fn a_device_that_comes_back_is_dialed_again_at_once() {
        let (service, laptop, dirs) = running();
        let path = Arc::new(Silent::default());
        let open = Arc::clone(&path);
        service
            .set_internet(Some(&move |_| Ok(Arc::clone(&open) as Arc<dyn Internet>)))
            .unwrap();
        let round = || {
            service.round();
            while lock(&service.dials).values().any(|dial| dial.busy) {
                std::thread::sleep(Duration::from_millis(5));
            }
            path.0.load(Ordering::SeqCst)
        };
        assert_eq!(round(), 1);
        assert_eq!(round(), 1, "it is away, so it is left alone for a while");
        // Away for long: this pause does not end by itself during the test.
        lock(&service.dials).get_mut(&laptop).unwrap().not_before =
            Some(Instant::now() + MAX_BACKOFF);

        let folder = tempfile::tempdir().unwrap();
        let back = MeshService::start(
            MeshState::open(dirs[1].path()).unwrap(),
            Vault::open(folder.path()).unwrap(),
            settings(),
            Box::new(|_| {}),
        )
        .unwrap();
        lock(&back.heard).insert(service.listening().to_string());
        back.round();
        let until = Instant::now() + Duration::from_secs(5);
        while lock(&service.dials)[&laptop].not_before.is_some() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(round(), 2);
        back.stop();
        service.stop();
    }

    /// A phone whose app is closed is woken when there is something new for
    /// it, and not by every round of the others.
    #[test]
    fn a_quiet_device_is_called_only_when_there_is_news() {
        let (service, phone, dirs) = running();
        let folder = tempfile::tempdir().unwrap();
        let quiet = MeshService::start(
            MeshState::open(dirs[1].path()).unwrap(),
            Vault::open(folder.path()).unwrap(),
            settings(),
            Box::new(|_| {}),
        )
        .unwrap();
        quiet.set_quiet(900);
        lock(&service.heard).insert(quiet.listening().to_string());
        let sessions = || {
            let devices = service.status().devices;
            let seen = devices.iter().find(|device| device.key == phone).unwrap();
            (seen.contact.as_ref().unwrap().sessions, seen.quiet)
        };
        service.round();
        assert_eq!(sessions(), (1, 900));
        for _ in 0..3 {
            service.round();
        }
        assert_eq!(sessions().0, 1, "nothing is new, so it rests");
        fs::write(dirs[2].path().join("Plan.md"), "second\n").unwrap();
        service.round();
        assert_eq!(sessions().0, 2);
        assert_eq!(
            fs::read(folder.path().join("Plan.md")).unwrap(),
            b"second\n"
        );
        service.round();
        assert_eq!(sessions().0, 2);
        // What only the user's own devices know is news, too.
        let name = phone.hex()[..16].to_owned();
        let records = Records::from([("ai".to_owned(), b"setup".to_vec().into())]);
        service.set_private(&[name], records);
        service.round();
        assert_eq!(sessions().0, 3);
        // Its app is open again.
        quiet.set_quiet(0);
        fs::write(dirs[2].path().join("Plan.md"), "third\n").unwrap();
        service.round();
        service.round();
        assert_eq!(sessions(), (5, 0));
        quiet.stop();
        service.stop();
    }

    /// The phone's app alone knows whose devices are whose. While it is
    /// closed, what it said before goes on to count.
    #[test]
    fn a_quiet_device_takes_nothing_back_about_whose_it_is() {
        let (service, phone, dirs) = running();
        let folder = tempfile::tempdir().unwrap();
        let other = MeshService::start(
            MeshState::open(dirs[1].path()).unwrap(),
            Vault::open(folder.path()).unwrap(),
            settings(),
            Box::new(|_| {}),
        )
        .unwrap();
        lock(&service.heard).insert(other.listening().to_string());
        let desktop = service.status().device.hex()[..16].to_owned();
        other.set_private(std::slice::from_ref(&desktop), Records::new());
        service.round();
        assert!(service.take_private().says[&phone]);
        other.set_private(&[], Records::new());
        other.set_quiet(900);
        service.round();
        assert!(service.take_private().says[&phone]);
        other.set_quiet(0);
        fs::write(dirs[2].path().join("Plan.md"), "second\n").unwrap();
        service.round();
        assert!(!service.take_private().says[&phone]);
        other.stop();
        service.stop();
    }

    /// The thread that hears announcements sleeps until one comes. A stop
    /// must end that, or the app would never let go of the vault.
    #[test]
    fn a_stop_does_not_wait_for_an_announcement() {
        let dirs = [(); 2].map(|()| tempfile::tempdir().unwrap());
        let root = RecoveryKit::generate().root_key("pass");
        let state = MeshState::create_first(dirs[0].path(), &root, "Phone").unwrap();
        let free = UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = free.local_addr().unwrap().port();
        drop(free);
        let hearing = LanSettings {
            discover: Some(port),
            announce: Some(([127, 0, 0, 1], 9).into()),
            ..settings()
        };
        let vault = Vault::open(dirs[1].path()).unwrap();
        let service = MeshService::start(state, vault, hearing, Box::new(|_| {})).unwrap();
        std::thread::sleep(Duration::from_millis(100));
        let (done, stopped) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            service.stop();
            let _ = done.send(());
        });
        assert!(stopped.recv_timeout(Duration::from_secs(5)).is_ok());
    }

    /// A phone with two notebooks: a datagram meant for it alone reaches one
    /// socket, whichever the system picks, and must still find its notebook.
    #[test]
    fn a_datagram_finds_the_notebook_it_is_for() {
        let free = UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = free.local_addr().unwrap().port();
        drop(free);
        let dirs = [(); 4].map(|()| tempfile::tempdir().unwrap());
        let started = |state: usize, vault: usize| {
            let root = RecoveryKit::generate().root_key("pass");
            let state = MeshState::create_first(dirs[state].path(), &root, "Phone").unwrap();
            let hearing = LanSettings {
                discover: Some(port),
                announce: Some(([127, 0, 0, 1], 9).into()),
                interval: 300,
                ..settings()
            };
            let vault = Vault::open(dirs[vault].path()).unwrap();
            MeshService::start(state, vault, hearing, Box::new(|_| {})).unwrap()
        };
        let services = [started(0, 1), started(2, 3)];
        let caller = UdpSocket::bind("127.0.0.1:0").unwrap();
        for (number, service) in (1..).zip(&services) {
            let tag = discovery::tag(&service.vault_id, discovery::hour_now());
            let call = discovery::encode(7, &tag, number);
            caller.send_to(&call, ("127.0.0.1", port)).unwrap();
        }
        let until = Instant::now() + Duration::from_secs(5);
        let all = || services.iter().all(|one| lock(&one.heard).len() == 1);
        while !all() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(all());
        for service in &services {
            service.stop();
        }
    }

    /// The app waits for this when it opens: a device that fell asleep in the
    /// middle of a session must not keep it.
    #[test]
    fn a_stop_that_somebody_waits_for_cuts_a_session() {
        let (service, _, _dirs) = running();
        let silent = TcpStream::connect(service.listening()).unwrap();
        while lock(&service.lan).1.is_empty() {
            std::thread::sleep(Duration::from_millis(5));
        }
        let started = Instant::now();
        service.stop_now();
        assert!(started.elapsed() < Duration::from_secs(2));
        drop(silent);
    }

    fn view(state: &MeshState, path: &str) -> Option<Vec<u8>> {
        state.device.replica.view().get(path).cloned()
    }

    /// A removal whose save failed, then a change and a round: the log must
    /// hold both, in order, when the device is opened again.
    #[test]
    fn a_removal_that_could_not_be_saved_is_saved_by_the_next_round() {
        let (service, laptop, dirs) = running();
        lock(&service.state).saves_work(false);
        let refused = service.remove_devices(&[laptop.hex()[..16].to_owned()]);
        assert!(matches!(refused, Err(RemoveError::Save(_))), "{refused:?}");
        let warns = || device_map(&service.status(), 0, 1).removal_unsaved;
        assert!(warns());
        fs::write(dirs[2].path().join("Plan.md"), "second\n").unwrap();
        service.round();
        assert!(warns(), "the warning stays while saving fails");
        // The failed write left part of its bytes in the file.
        let log = dirs[0].path().join("mesh.log");
        let mut torn = fs::read(&log).unwrap();
        torn.extend(b"torn");
        fs::write(&log, torn).unwrap();
        lock(&service.state).saves_work(true);
        service.round();
        assert!(!warns(), "saved, so the warning goes");
        service.stop();
        drop(service);

        let again = MeshState::open(dirs[0].path()).unwrap();
        let devices = again.devices();
        let removed = devices.iter().find(|d| d.key == laptop).unwrap();
        assert_eq!(removed.status, DeviceStatus::Removed);
        assert_eq!(view(&again, "Plan.md").unwrap(), b"second\n");
    }

    /// The app closes while saving still fails: the edit is not in the log,
    /// so it must be taken again, not overwritten with the older version.
    #[test]
    fn an_edit_whose_save_failed_survives_a_restart() {
        let (service, _, dirs) = running();
        lock(&service.state).saves_work(false);
        let note = dirs[2].path().join("Plan.md");
        fs::write(&note, "edited\n").unwrap();
        service.round();
        service.stop();
        drop(service);

        let mut again = MeshState::open(dirs[0].path()).unwrap();
        let vault = Vault::open(dirs[2].path()).unwrap();
        again.reconcile(&vault).unwrap();
        assert_eq!(fs::read(&note).unwrap(), b"edited\n");
        assert_eq!(view(&again, "Plan.md").unwrap(), b"edited\n");
    }

    /// Compaction changes the device's bytes in memory first. When the
    /// rewrite fails, the next save must rewrite the file, not append.
    #[test]
    fn a_compaction_that_could_not_be_saved_is_finished_by_the_next_save() {
        let (service, _, dirs) = running();
        for n in 0..5 {
            fs::write(
                dirs[2].path().join("Plan.md"),
                format!("{n}{}\n", "x".repeat(2000)),
            )
            .unwrap();
            service.round();
        }
        {
            let mut state = lock(&service.state);
            // A folder in the way of the file written aside.
            let aside = dirs[0].path().join("mesh.log.new");
            fs::create_dir(&aside).unwrap();
            assert!(state.compact().is_err());
            assert!(!state.is_saved());
            fs::remove_dir(&aside).unwrap();
        }
        fs::write(dirs[2].path().join("Plan.md"), "after\n").unwrap();
        service.round();
        service.stop();
        drop(service);
        let again = MeshState::open(dirs[0].path()).unwrap();
        assert_eq!(view(&again, "Plan.md").unwrap(), b"after\n");
        assert_eq!(again.devices().len(), 2);
    }

    /// A laptop away from home: an address that swallows packets must not
    /// hold the round up for minutes, and one only ever heard is forgotten.
    #[test]
    #[cfg(target_os = "linux")]
    fn a_peer_that_left_does_not_stall_the_rounds() {
        // A listener whose queue is full ignores further connections, as an
        // absent host does.
        let silent =
            socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::STREAM, None).unwrap();
        silent
            .bind(&SocketAddr::from(([127, 0, 0, 1], 0)).into())
            .unwrap();
        silent.listen(0).unwrap();
        let address = silent.local_addr().unwrap().as_socket().unwrap();
        let mut queued = Vec::new();
        while let Ok(stream) = TcpStream::connect_timeout(&address, Duration::from_millis(300)) {
            queued.push(stream);
        }
        let (service, _, _dirs) = running();
        let service = &service;
        lock(&service.heard).insert(address.to_string());
        let started = Instant::now();
        service.round();
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "{:?}",
            started.elapsed()
        );
        assert!(
            lock(&service.heard).is_empty(),
            "it announces itself when it is back"
        );
        service.stop();
    }

    #[test]
    fn a_device_that_is_off_is_tried_less_and_less_often() {
        let pauses: Vec<u64> = [1, 2, 3, 4, 40].map(|n| backoff(30, n).as_secs()).into();
        assert_eq!(pauses, [60, 120, 240, 300, 300]);
    }
}
