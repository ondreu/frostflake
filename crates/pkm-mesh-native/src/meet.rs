//! How two devices that hold the same code reach each other. One waits
//! ([`Door`]) on the local network and on a relay at the same time; the other
//! one looks ([`Look`]) everywhere it knows at once. Which of them has the
//! notes makes no difference here: [`crate::pair`] says what they do once
//! they are connected.

use std::{
    collections::BTreeSet,
    io,
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream, UdpSocket},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use pkm_mesh::{
    DeviceKey, Signer,
    handshake::{self, Notice},
    invite::{Invite, MAX_ADDRESSES},
    session::Conn,
};
use pkm_pairing::Code;

use crate::{
    contacts, discovery,
    internet::{Internet, InternetConn, OpenMeeting, RelayState},
    lock,
    noise::NoiseConn,
    pair::{RelayStanding, Way},
    relay::RelayLink,
    service::{MeshService, PairingCall},
    setup::addresses_for,
};

/// How many connections a waiting device serves at once.
const MAX_SERVED: usize = 8;
/// How long a relay may take to answer before the path to it is made anew.
const RELAY_PATIENCE: Duration = Duration::from_secs(6);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(4);

fn relay_word(state: RelayState) -> &'static str {
    match state {
        RelayState::Connecting => "connecting",
        RelayState::Connected => "connected",
        RelayState::Refused => "refused",
        RelayState::Unreachable => "unreachable",
    }
}

/// A connection to the other device that is still open.
pub(crate) enum Link {
    /// With the other device's address.
    Lan(Box<NoiseConn>, IpAddr),
    Relay(Box<dyn InternetConn>, Arc<dyn Internet>),
}

impl Link {
    pub(crate) fn conn(&mut self) -> &mut dyn Conn {
        match self {
            Self::Lan(conn, _) => &mut **conn,
            Self::Relay(conn, _) => &mut **conn,
        }
    }

    pub(crate) fn peer(&self) -> Option<IpAddr> {
        match self {
            Self::Lan(_, peer) => Some(*peer),
            Self::Relay(..) => None,
        }
    }

    /// Lets the other device read the last of it. The path to the relay
    /// stays, for the others that use it.
    pub(crate) fn finish(self) {
        if let Self::Relay(conn, _) = self {
            conn.finish();
        }
    }

    /// Lets the other device read the last of it, then hangs up.
    pub(crate) fn hang_up(self) {
        if let Self::Relay(conn, path) = self {
            conn.finish();
            path.close();
        }
    }
}

// --- calls on the local network -----------------------------------------

const SEEK: &[u8; 8] = b"pkm-seek";
const HERE: &[u8; 8] = b"pkm-here";
const VERSION: u8 = 2;
/// Prefix, version, tag, port. A call has the same length, so an answer is
/// never larger than what asked for it.
pub(crate) const PACKET: usize = 8 + 1 + 8 + 2;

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

// --- the device that shows the code --------------------------------------

/// Where the device can be reached through a relay.
struct Meeting {
    link: RelayLink,
    /// With the time it was opened.
    path: Mutex<Option<(Arc<dyn Internet>, Instant)>>,
    /// A path was given up before.
    failed: AtomicBool,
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

/// How a device waits.
pub(crate) struct DoorOptions {
    pub(crate) listen_host: String,
    pub(crate) listen_port: u16,
    /// Where to call on the local network; `None` for nowhere.
    pub(crate) announce: Option<SocketAddr>,
    pub(crate) relay: Option<RelayLink>,
    /// The service that runs here and hears the calls, when one does.
    pub(crate) service: Option<Arc<MeshService>>,
}

/// The ways in to a waiting device.
pub(crate) struct Door {
    tag: [u8; 8],
    meeting_key: [u8; 32],
    service: Option<Arc<MeshService>>,
    meetings: Vec<Meeting>,
    serving: AtomicUsize,
}

/// The local network's part of a [`Door`], for the thread that waits there.
pub(crate) struct Listening {
    listener: TcpListener,
    caller: Option<Caller>,
}

/// A device that waits at a [`Door`].
pub(crate) trait Waits: Send + Sync + 'static {
    fn door(&self) -> &Door;
    /// Everything stops now.
    fn cancelled(&self) -> bool;
    /// Nobody has to be let in any more.
    fn finished(&self) -> bool;
    /// One connection. `through` is the relay it came over.
    fn serve(&self, link: Link, way: Way, through: Option<&RelayLink>);
}

impl Door {
    /// Takes a place on the network. Also returns the addresses it has there.
    pub(crate) fn bind(
        code: &Code,
        options: DoorOptions,
    ) -> io::Result<(Self, Listening, Vec<SocketAddr>)> {
        let listener = TcpListener::bind((options.listen_host.as_str(), options.listen_port))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let mut addresses: Vec<SocketAddr> = addresses_for(&options.listen_host, port)
            .iter()
            .filter_map(|address| address.parse().ok())
            .collect();
        addresses.truncate(MAX_ADDRESSES);
        let (tag, service) = (code.lan_tag(), options.service);
        let hears = |to: &SocketAddr| service.as_ref().is_some_and(|it| it.hears(to.port()));
        let caller = options
            .announce
            .map(|to| Caller::open(to, tag, port, hears(&to)))
            .transpose()?;
        if let Some(service) = &service {
            service.answer_calls(PairingCall { tag, port });
        }
        let door = Self {
            tag,
            meeting_key: code.meeting_key(),
            service,
            meetings: options
                .relay
                .into_iter()
                .map(|link| Meeting {
                    link,
                    path: Mutex::new(None),
                    failed: AtomicBool::new(false),
                })
                .collect(),
            serving: AtomicUsize::new(0),
        };
        Ok((door, Listening { listener, caller }, addresses))
    }

    pub(crate) fn relays(&self) -> Vec<RelayStanding> {
        self.meetings.iter().map(Meeting::standing).collect()
    }

    /// Nobody gets in from now on.
    pub(crate) fn close(&self) {
        self.answer_no_calls();
        self.close_relays();
    }

    /// Leaves the relay paths to the connection that came over one.
    pub(crate) fn hand_over(&self) {
        for meeting in &self.meetings {
            lock(&meeting.path).take();
        }
    }

    fn answer_no_calls(&self) {
        if let Some(service) = &self.service {
            service.answer_no_calls(self.tag);
        }
    }

    fn close_relays(&self) {
        for meeting in &self.meetings {
            if let Some((path, _)) = lock(&meeting.path).take() {
                path.close();
            }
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
}

/// Waits at every way in, each in a thread of its own.
pub(crate) fn wait<W: Waits>(
    device: &Arc<W>,
    listening: Listening,
    meeting: Option<&OpenMeeting>,
) -> Vec<JoinHandle<()>> {
    let lan = Arc::clone(device);
    let mut threads = vec![thread::spawn(move || wait_on_network(&lan, listening))];
    if let Some(open) = meeting {
        for at in 0..device.door().meetings.len() {
            let (open, device) = (Arc::clone(open), Arc::clone(device));
            threads.push(thread::spawn(move || wait_at_relay(&device, at, &open)));
        }
    }
    threads
}

fn wait_on_network<W: Waits>(device: &Arc<W>, listening: Listening) {
    let Listening {
        listener,
        mut caller,
    } = listening;
    let door = device.door();
    let mut serving: Vec<JoinHandle<()>> = Vec::new();
    while !device.finished() {
        if let Some(caller) = &mut caller {
            caller.turn();
        }
        if door.serving.load(Ordering::SeqCst) == 0 {
            door.retry_relays();
        }
        serving.retain(|thread| !thread.is_finished());
        match listener.accept() {
            Ok((stream, from)) => {
                if let Some(place) = Place::take(device) {
                    serving.push(thread::spawn(move || {
                        if let Ok(conn) =
                            NoiseConn::handshake_within(stream, false, handshake::PATIENCE)
                        {
                            place
                                .0
                                .serve(Link::Lan(Box::new(conn), from.ip()), Way::Network, None);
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
    door.answer_no_calls();
    // A connection through a relay may still hand over its last bytes.
    let patience = Instant::now() + Duration::from_secs(15);
    while !device.cancelled()
        && door.serving.load(Ordering::SeqCst) > 0
        && Instant::now() < patience
    {
        thread::sleep(Duration::from_millis(50));
    }
    door.close_relays();
}

fn wait_at_relay<W: Waits>(device: &Arc<W>, at: usize, open: &OpenMeeting) {
    let door = device.door();
    let meeting = &door.meetings[at];
    let mut serving: Vec<JoinHandle<()>> = Vec::new();
    while !device.finished() {
        // Fails without any network; one may come back.
        let Ok(path) = open(&meeting.link, door.meeting_key) else {
            meeting.failed.store(true, Ordering::SeqCst);
            let until = Instant::now() + Duration::from_secs(2);
            while !device.cancelled() && Instant::now() < until {
                thread::sleep(Duration::from_millis(50));
            }
            continue;
        };
        {
            let mut place = lock(&meeting.path);
            // `Door::close` closes what it finds here.
            if device.cancelled() {
                path.close();
                break;
            }
            *place = Some((Arc::clone(&path), Instant::now()));
        }
        // Ends when the path is closed: by a cancel, at the end, or by
        // `retry_relays`.
        while let Some(conn) = path.accept() {
            serving.retain(|thread| !thread.is_finished());
            if let Some(place) = Place::take(device) {
                let (link, relay) = (Link::Relay(conn, Arc::clone(&path)), meeting.link.clone());
                serving.push(thread::spawn(move || {
                    place.0.serve(link, Way::Relay, Some(&relay));
                }));
            }
        }
    }
    for thread in serving {
        let _ = thread.join();
    }
}

/// One of the [`MAX_SERVED`] places, given back when dropped.
struct Place<W: Waits>(Arc<W>);

impl<W: Waits> Place<W> {
    fn take(device: &Arc<W>) -> Option<Self> {
        let taken = device.door().serving.fetch_add(1, Ordering::SeqCst);
        let place = Self(Arc::clone(device));
        (taken < MAX_SERVED).then_some(place)
    }
}

impl<W: Waits> Drop for Place<W> {
    fn drop(&mut self) {
        self.0.door().serving.fetch_sub(1, Ordering::SeqCst);
    }
}

// --- the device that scans or types it -----------------------------------

/// What one connection came to.
pub(crate) enum Greeted<F> {
    /// The other device has the code.
    Right(F),
    /// Looking further makes no sense.
    Over(Notice),
    /// Somebody else, or it is busy.
    Again,
}

/// What the other device said first.
pub(crate) trait Hello: Send + 'static {
    /// It was reached on another way already.
    fn not_needed(&self, _: &mut dyn Conn) {}
}

/// The other device.
pub(crate) struct Found<F> {
    pub(crate) link: Link,
    pub(crate) hello: F,
    pub(crate) way: Way,
}

/// Why looking ended without it.
pub(crate) enum Lost {
    Cancelled,
    Over(Notice),
    Nowhere {
        /// See [`crate::pair::JoinProblem::NotFound`].
        network: &'static str,
        vpn: bool,
        relay: Option<RelayStanding>,
    },
}

/// What a looking device says on each connection.
pub(crate) type Greet<F> = Arc<dyn Fn(&mut dyn Conn) -> Greeted<F> + Send + Sync>;

struct RelayTried {
    host: String,
    /// `None` while there is no way to it; asked for how it stands.
    path: Option<Arc<dyn Internet>>,
}

pub(crate) struct Look<F> {
    invite: Invite,
    greet: Greet<F>,
    deadline: Instant,
    cancelled: AtomicBool,
    /// Set when one way won or the search is over.
    decided: AtomicBool,
    found: Mutex<Option<Found<F>>>,
    over: Mutex<Option<Notice>>,
    changed: Condvar,
    /// The best the local network has done.
    answered: AtomicBool,
    allowed: AtomicBool,
    relay: Mutex<Option<RelayTried>>,
    /// The relay path that won; it carries the connection.
    won: Mutex<Option<Arc<dyn Internet>>>,
}

impl<F: Hello> Look<F> {
    pub(crate) fn new(invite: Invite, search: Duration, greet: Greet<F>) -> Arc<Self> {
        Arc::new(Self {
            invite,
            greet,
            deadline: Instant::now() + search,
            cancelled: AtomicBool::new(false),
            decided: AtomicBool::new(false),
            found: Mutex::new(None),
            over: Mutex::new(None),
            changed: Condvar::new(),
            answered: AtomicBool::new(false),
            allowed: AtomicBool::new(true),
            relay: Mutex::new(None),
            won: Mutex::new(None),
        })
    }

    /// Until it gives up.
    pub(crate) fn seconds(&self) -> u64 {
        self.deadline
            .saturating_duration_since(Instant::now())
            .as_secs()
    }

    pub(crate) fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.changed.notify_all();
    }

    /// Looks on the local network (`call` is where to call there) and on
    /// `relay`, and returns the first connection to the device with the code.
    pub(crate) fn run(
        self: &Arc<Self>,
        call: Option<SocketAddr>,
        relay: Option<(OpenMeeting, RelayLink)>,
    ) -> Result<Found<F>, Lost> {
        for &address in &self.invite.addresses {
            let look = Arc::clone(self);
            thread::spawn(move || look.try_address(address));
        }
        if let Some(to) = call {
            let look = Arc::clone(self);
            thread::spawn(move || look.look_around(to));
        }
        if let Some((open, link)) = relay {
            let look = Arc::clone(self);
            *lock(&self.relay) = Some(RelayTried {
                host: link.host().to_owned(),
                path: None,
            });
            thread::spawn(move || look.try_relay(&open, &link));
        }
        let mut found = lock(&self.found);
        loop {
            if self.cancelled.load(Ordering::SeqCst) {
                return Err(Lost::Cancelled);
            }
            if let Some(found) = found.take() {
                return Ok(found);
            }
            if let Some(notice) = *lock(&self.over) {
                return Err(Lost::Over(notice));
            }
            // A connection may be in the middle of its proof: the ways end by
            // themselves, and one that wins now still counts.
            if Instant::now() >= self.deadline && !self.decided.swap(true, Ordering::SeqCst) {
                return Err(self.nowhere());
            }
            found = self
                .changed
                .wait_timeout(found, Duration::from_millis(100))
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .0;
        }
    }

    fn done(&self) -> bool {
        self.decided.load(Ordering::SeqCst)
            || self.cancelled.load(Ordering::SeqCst)
            || Instant::now() >= self.deadline
    }

    fn nowhere(&self) -> Lost {
        if self
            .invite
            .expires_at
            .is_some_and(|at| contacts::now() > at)
        {
            return Lost::Over(Notice::Expired);
        }
        Lost::Nowhere {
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
        while !self.done() {
            match TcpStream::connect_timeout(&address, CONNECT_TIMEOUT) {
                Ok(stream) => {
                    self.answered.store(true, Ordering::SeqCst);
                    if let Ok(conn) = NoiseConn::handshake_within(stream, true, handshake::PATIENCE)
                        && self.meets(Link::Lan(Box::new(conn), address.ip()), Way::Network)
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
        while !self.done() {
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
                        let look = Arc::clone(self);
                        thread::spawn(move || look.try_address(at));
                    }
                }
            }
            thread::sleep(Duration::from_millis(25));
        }
    }

    fn try_relay(self: &Arc<Self>, open: &OpenMeeting, link: &RelayLink) {
        while !self.done() {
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
            while !self.done() {
                attempts.retain(|attempt| !attempt.is_finished());
                let (look, path_there) = (Arc::clone(self), Arc::clone(&path));
                attempts.push(thread::spawn(move || look.meet(&path_there)));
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
            if !matches!(&*lock(&self.won), Some(won) if Arc::ptr_eq(won, &path)) {
                // Ends the attempts, too.
                path.close();
            }
        }
    }

    /// One attempt to reach the other device on the relay.
    fn meet(&self, path: &Arc<dyn Internet>) {
        let there = DeviceKey::from_secret(self.invite.code.meeting_key()).member_key();
        if let Ok(conn) = path.connect(there) {
            self.meets(Link::Relay(conn, Arc::clone(path)), Way::Relay);
        }
    }

    /// Sleeps, but not past the end of the look.
    fn pause(&self, time: Duration) {
        let until = Instant::now() + time;
        while !self.done() && Instant::now() < until {
            thread::sleep(Duration::from_millis(50));
        }
    }

    /// Whether this way needs no further attempt.
    fn meets(&self, mut link: Link, way: Way) -> bool {
        match (self.greet)(link.conn()) {
            Greeted::Right(hello) => {
                // Only one connection gets this far: the other device keeps
                // the others busy.
                // Held until the winner is noted, for `try_relay`.
                let mut won = lock(&self.won);
                if !self.decided.swap(true, Ordering::SeqCst) {
                    if let Link::Relay(_, path) = &link {
                        *won = Some(Arc::clone(path));
                    }
                    *lock(&self.found) = Some(Found { link, hello, way });
                    self.changed.notify_all();
                } else {
                    drop(won);
                    hello.not_needed(link.conn());
                }
                true
            }
            Greeted::Over(notice) => {
                if !self.decided.swap(true, Ordering::SeqCst) {
                    *lock(&self.over) = Some(notice);
                    self.changed.notify_all();
                }
                true
            }
            Greeted::Again => false,
        }
    }
}
