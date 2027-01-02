//! A device that runs in a tab: the counterpart of `pkm-mesh-native`'s
//! `state`, `running` and `service`, with the same rules. Nothing leaves
//! before it is saved, and a session runs beside the device without holding
//! it, on a copy that is merged back whatever the outcome was.

use std::{
    cell::{Cell, RefCell},
    collections::{BTreeMap, BTreeSet},
    rc::Rc,
    time::Duration,
};

use n0_future::time::{Instant, timeout};
use pkm_core::merge::ConflictChoice;
use pkm_mesh::{
    Device, DeviceKey, MemberKey, Signer,
    ask::{self, Asked, AskedVersion, Question},
    contacts::{Contacts, Via},
    disk::{Applied, AsyncDisk, ReconcileError, Report, Unsettled, reconcile_async},
    guest::Terms,
    handshake::PairError,
    map::{self, DeviceMap, DeviceStatus, DeviceView, NotRemoved, map_devices},
    membership::Op,
    pace::{self, Mark, Paces},
    private::{self, Records},
    relay::RelayLink,
    session::{NoSave, Opened, Purpose, SessionError, run_async},
};
use pkm_pairing::AsyncConn;
use tokio::sync::{Notify, Semaphore};
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::spawn_local;

use crate::{
    guests,
    host::{MeshHost, WebDisk, revision},
    live::{HasDevice, Live},
    net::{Node, Standing, WebConn, open_incoming},
    pair::Window,
};

mod mailbox;

/// Seconds between rounds, as in the apps; a write starts one at once.
const INTERVAL: u64 = 30;
const MAX_BACKOFF: Duration = Duration::from_secs(300);
/// How long a removal waits for a session or the user's server to let go.
const REMOVE_WAIT: Duration = Duration::from_secs(10);
/// Sessions other devices start here at the same time; more are turned away.
const MAX_INCOMING: usize = 32;
/// The saved history is shortened past this, as in the apps.
const LOG_BUDGET: usize = 32 * 1024 * 1024;
/// How long a session waits for another one to be written down.
const BUSY: Duration = Duration::from_secs(20);

/// How long another device may take over each step of an answer.
const ASK_PATIENCE: Duration = Duration::from_secs(15);

pub fn now() -> u64 {
    (js_sys::Date::now() / 1000.0) as u64
}

pub struct State {
    pub device: Device,
    /// How much of the device's bytes the saved log holds.
    persisted: usize,
    /// The device was shortened but the log was not rewritten yet: only a
    /// rewrite may follow.
    outdated: bool,
    compacted_at: usize,
    pub applied: Applied,
    unsettled: Unsettled,
    /// Whether [`Unsettled::heal`] ran since the start.
    healed: bool,
    /// Whether the last pass stopped half way: it may have left a file it
    /// made without its text.
    stopped: bool,
    contacts: Contacts,
}

impl HasDevice for State {
    fn device(&self) -> &Device {
        &self.device
    }
}

impl State {
    /// Saves what changed. Call before anything leaves the device.
    async fn flush(&mut self, host: &MeshHost) -> Result<(), String> {
        self.device.sync();
        let size = self.device.bytes().len();
        if size > LOG_BUDGET && size >= self.compacted_at.saturating_mul(2) {
            self.device
                .compact(0)
                .map_err(|error| format!("{error:?}"))?;
            self.outdated = true;
        }
        if self.outdated {
            host.log_anew(self.device.bytes()).await?;
            self.persisted = self.device.bytes().len();
            self.compacted_at = self.persisted;
            self.outdated = false;
        } else if self.device.bytes().len() > self.persisted {
            let new = &self.device.bytes()[self.persisted..];
            host.log_at(self.persisted, new).await?;
            self.persisted = self.device.bytes().len();
        }
        Ok(())
    }

    fn is_saved(&self) -> bool {
        !self.outdated && self.persisted == self.device.bytes().len()
    }

    async fn save_applied(&self, host: &MeshHost) -> Result<(), String> {
        let (applied, unsettled) = (self.applied.to_bytes(), self.unsettled.to_text());
        host.keep_applied(&applied, &unsettled).await
    }

    /// Takes the vault's edits in and writes the mesh's view there.
    async fn reconcile(&mut self, host: &MeshHost) -> Result<Report, String> {
        self.flush(host).await?;
        let disk = WebDisk {
            host,
            written: RefCell::default(),
        };
        let since = js_sys::Date::now() as u64;
        if !self.healed {
            let listed = disk.list().await?;
            let times = disk.written.take();
            self.unsettled.heal(
                &self.device,
                &mut self.applied,
                &listed,
                &|path| times.get(path).copied(),
                &revision(b""),
            );
            self.healed = true;
        } else if self.stopped {
            let listed = disk.list().await?;
            self.applied
                .finish_begun(&self.device, &listed, &revision(b""));
        }
        // Until it ends well.
        self.stopped = true;
        let before = self.applied.clone();
        let Self {
            device,
            persisted,
            applied,
            ..
        } = self;
        let result = reconcile_async(device, applied, &disk, &mut async |bytes: &[u8]| {
            host.log_at(*persisted, bytes).await?;
            *persisted += bytes.len();
            Ok(())
        })
        .await;
        // Never ahead of the log: after a restart, an edit marked as taken
        // that the log does not hold would be overwritten.
        if !matches!(result, Err(ReconcileError::Save(_))) && self.applied != before {
            self.unsettled.note(&before, &self.applied, since, now());
            self.save_applied(host).await?;
        } else if self.unsettled.settle(now()) {
            self.save_applied(host).await?;
        }
        self.stopped = result.is_err();
        result.map_err(|error| match error {
            ReconcileError::Disk(message) | ReconcileError::Save(message) => message,
        })
    }
}

/// Attempts to reach one member.
#[derive(Default)]
struct Dial {
    busy: bool,
    /// Asked for while one was running.
    again: bool,
    failures: u32,
    not_before: Option<Instant>,
}

/// What the page shows, kept apart from the state so that asking for it
/// never waits.
#[derive(Default)]
struct Shown {
    devices: Vec<DeviceView>,
    problem: Option<String>,
    last_round: Option<u64>,
    next_round: Option<u64>,
    writes: u64,
    removal_unsaved: bool,
    conflicts: usize,
}

/// What this device and the user's other ones tell each other, in memory
/// only; as `MeshService` in `pkm-mesh-native` keeps it.
#[derive(Default)]
struct Private {
    own: BTreeSet<MemberKey>,
    records: Records,
    /// Of one name, what a device sent last.
    received: BTreeMap<MemberKey, Records>,
    says: BTreeMap<MemberKey, bool>,
    /// How often what they get from this device has changed.
    changes: u64,
}

pub struct Inner {
    paces: RefCell<Paces>,
    private: RefCell<Private>,
    mailbox: mailbox::Side,
    pub guests: guests::Side,
    pub host: MeshHost,
    pub secret: [u8; 32],
    pub state: Live<State>,
    node: RefCell<Option<Node>>,
    link: RefCell<Option<RelayLink>>,
    /// Since when the relay has not answered.
    down_since: Cell<Option<Instant>>,
    dials: RefCell<BTreeMap<MemberKey, Dial>>,
    shown: RefCell<Shown>,
    places: std::sync::Arc<Semaphore>,
    pub soon: Notify,
    started: Cell<bool>,
    pub stopping: Cell<bool>,
    /// A new device that is being added.
    window: RefCell<Option<Rc<Window>>>,
}

impl Inner {
    /// This device's name and key.
    pub fn this_device(&self) -> (String, MemberKey) {
        let key = DeviceKey::from_secret(self.secret).member_key();
        let shown = self.shown.borrow();
        let own = shown.devices.iter().find(|device| device.key == key);
        (own.map(|own| own.name.clone()).unwrap_or_default(), key)
    }

    /// See `countTry` in the page's `MeshHost`; what cannot be counted is
    /// none left.
    pub async fn count_try(&self, tag: &[u8], change: i32) -> bool {
        let tag: String = tag.iter().map(|byte| format!("{byte:02x}")).collect();
        let counted = self.host.count_try(&tag, change).await;
        counted.is_ok_and(|left| left.as_bool() == Some(true))
    }

    /// Saves the approval of a new member; the group's first operation for
    /// it. The users confirmed by now, so the device is held only for this
    /// and not while anyone decides.
    pub async fn admit(&self, key: MemberKey, name: &str) -> Result<Op, PairError> {
        let failed = |message: String| PairError::Io(std::io::Error::other(message));
        let mut state = self.state.lock().await;
        if self.stopping.get() {
            return Err(failed("stopped".into()));
        }
        self.reconcile(&mut state).await.map_err(failed)?;
        state
            .change(|state| state.device.approve(key, name))
            .map_err(|_| PairError::NotAMember)?;
        state.flush(&self.host).await.map_err(failed)?;
        self.show(&state, Vec::new());
        Ok(state.device.roster.create_op().clone())
    }

    /// The first session with a device just admitted, over the connection it
    /// was paired on. It is a member now: a failure here only delays its
    /// copy of the vault until the next round.
    pub async fn first_session(self: Rc<Self>, conn: WebConn) {
        self.session(conn, false).await;
        self.soon.notify_one();
    }

    /// Puts `window` in the place of the one before it, which ends.
    async fn put_window(&self, window: Option<Rc<Window>>) {
        let before = std::mem::replace(&mut *self.window.borrow_mut(), window);
        if let Some(before) = before {
            before.cancel().await;
        }
    }

    /// Notes what a reconcile did and tells the page.
    fn note(&self, state: &State, report: &Result<Report, String>) {
        let mut written = Vec::new();
        {
            let mut shown = self.shown.borrow_mut();
            shown.problem = report.as_ref().err().cloned();
            if let Ok(report) = report {
                shown.writes += report.written.len() as u64;
                written.clone_from(&report.written);
            }
        }
        self.show(state, written);
    }

    pub fn show(&self, state: &State, written: Vec<String>) {
        self.list_for_guests(&state.device, &state.applied);
        {
            let mut shown = self.shown.borrow_mut();
            shown.devices = map::views(&state.device, &state.contacts);
            let paces = self.paces.borrow();
            for device in &mut shown.devices {
                device.quiet = paces.every(&device.key);
            }
            shown.conflicts = state.device.replica.pending_conflicts().len();
            shown.removal_unsaved &= !state.is_saved();
        }
        self.host.changed(written);
    }

    /// The page shows what a guest changed as what came from a device.
    pub fn wrote_for_guest(&self, written: Vec<String>) {
        self.shown.borrow_mut().writes += written.len() as u64;
        self.host.changed(written);
    }

    pub async fn reconcile(&self, state: &mut State) -> Result<Report, String> {
        let report = state.reconcile(&self.host).await;
        self.note(state, &report);
        report
    }

    /// One session over an open connection. Returns whether it completed.
    async fn session(&self, mut conn: WebConn, initiator: bool) -> bool {
        let result = self.serve(&mut conn, initiator).await;
        conn.finish().await;
        result.is_ok()
    }

    /// What the other device wants of this connection: a question is
    /// answered, a session runs, and the user's own devices then tell each
    /// other what is theirs alone. Last, the other one says how often it
    /// wants to be called.
    async fn serve(&self, conn: &mut WebConn, initiator: bool) -> Result<(), String> {
        let (peer, had) = if initiator {
            self.exchange(conn, true).await?
        } else {
            let first = conn.recv().await.map_err(|error| error.to_string())?;
            let purpose = Purpose::of(&first);
            let mut opened = Opened::new(conn, first);
            match purpose {
                Purpose::Ask => return self.answer(&mut opened).await,
                Purpose::Guest => return self.serve_guest(&mut opened).await,
                Purpose::Link => return self.answer_link(&mut opened).await,
                Purpose::Sync => {}
            }
            self.exchange(&mut opened, false).await?
        };
        let said = self.private.borrow().says.get(&peer).copied();
        self.share_private(conn, initiator, peer).await;
        self.share_guests(conn, initiator).await;
        // An earlier version hangs up before this.
        if let Ok(every) = pace::share(conn, initiator, 0).await {
            self.paces.borrow_mut().told(peer, every, now(), had);
            // Its app, which knows whose devices are whose, is closed.
            if let (1.., Some(said)) = (every, said) {
                self.private.borrow_mut().says.insert(peer, said);
            }
            let every = self.paces.borrow().every(&peer);
            for device in &mut self.shown.borrow_mut().devices {
                if device.key == peer {
                    device.quiet = every;
                }
            }
        }
        Ok(())
    }

    /// What the others would get from this device now.
    fn mark(&self, device: &Device) -> Mark {
        Mark::of(device, self.private.borrow().changes, self.guests.mark())
    }

    /// Whether `peer` still gets anything: a member, as this device knows it
    /// at this moment, also while a pass or another session holds it.
    pub fn is_member(&self, peer: &MemberKey) -> bool {
        !self.stopping.get() && self.state.is_member(peer)
    }

    /// A failure costs nothing: the next session does it again.
    async fn share_private(&self, conn: &mut WebConn, initiator: bool, peer: MemberKey) {
        let mine = {
            let private = self.private.borrow();
            private.own.contains(&peer).then(|| private.records.clone())
        };
        // Also ends when the user says meanwhile that it is not theirs.
        let goes_on = || self.is_member(&peer) && self.private.borrow().own.contains(&peer);
        let shared = private::share(conn, initiator, mine.as_ref(), &goes_on).await;
        // An earlier version just hangs up.
        let Ok(shared) = shared else { return };
        let mut private = self.private.borrow_mut();
        private.says.insert(peer, shared.own);
        // Not when the user took it back meanwhile.
        if !shared.received.is_empty() && private.own.contains(&peer) {
            let from = private.received.entry(peer).or_default();
            from.extend(shared.received);
        }
    }

    async fn answer(&self, conn: &mut impl AsyncConn) -> Result<(), String> {
        conn.patience(ASK_PATIENCE);
        let mut copy = self.state.lock().await.device.session_snapshot();
        ask::answer(
            &mut copy,
            conn,
            &|peer: &MemberKey| self.is_member(peer),
            async |question: &Question| self.host.find(question).await,
        )
        .await
        .map(|_| ())
        .map_err(|error| format!("{error:?}"))
    }

    /// Asks the member with this fingerprint. Fails with `not_a_member` or
    /// `not_reached`.
    async fn ask(&self, device: &str, question: &Question) -> Result<Option<Vec<u8>>, JsError> {
        let not_reached = || JsError::new("not_reached");
        let to = self
            .named(device)
            .ok_or_else(|| JsError::new("not_a_member"))?;
        let node = self.node.borrow().clone().ok_or_else(not_reached)?;
        let mut copy = self.state.lock().await.device.session_snapshot();
        let mut conn = node.connect(to).await.map_err(|_| not_reached())?;
        conn.patience(ASK_PATIENCE);
        let asked = ask::ask(&mut copy, &mut conn, &to, question).await;
        conn.finish().await;
        match asked {
            Ok(Asked::Answer(answer)) => Ok(answer),
            Err(SessionError::NotMember(_)) => Err(JsError::new("not_a_member")),
            Ok(Asked::Other(_)) | Err(_) => Err(not_reached()),
        }
    }

    /// The other member whose fingerprint the device map shows.
    fn named(&self, fingerprint: &str) -> Option<MemberKey> {
        let shown = self.shown.borrow();
        let mut named = shown.devices.iter().filter(|device| {
            device.status == DeviceStatus::Member && device.key.hex()[..16] == *fingerprint
        });
        let found = named.next()?.key;
        named.next().is_none().then_some(found)
    }

    async fn exchange(
        &self,
        conn: &mut impl AsyncConn,
        initiator: bool,
    ) -> Result<(MemberKey, Mark), String> {
        let (mut snapshot, meeting) = {
            let mut state = timeout(BUSY, self.state.lock())
                .await
                .map_err(|_| "busy".to_owned())?;
            if self.stopping.get() {
                return Err("stopped".into());
            }
            // Edits made since the last pass go out in this session. What
            // the copy holds is saved, so it may leave.
            self.reconcile(&mut state).await?;
            let meeting = state.applied.meets();
            (state.device.session_snapshot(), meeting)
        };
        // Ends the session once this device learned that the other one was
        // removed.
        let gate = |peer: &MemberKey| self.is_member(peer);
        let known = snapshot.roster.ids();
        let outcome = run_async(&mut snapshot, &mut NoSave, conn, initiator, &gate).await;
        // A removal among what came waits for a list of members that is on
        // its way to the user's server.
        let _turn = if snapshot.roster.ids() == known {
            None
        } else {
            let turn = self.turn_unless(&|| self.stopping.get()).await;
            Some(turn.ok_or("stopped")?)
        };
        let mut state = self.state.lock().await;
        if self.stopping.get() {
            return Err("stopped".into());
        }
        let entries = snapshot
            .replica
            .missing_for(&state.device.replica.frontier());
        state
            .device
            .replica
            .receive(&entries)
            .map_err(|error| format!("merge back: {error:?}"))?;
        let ops = snapshot.roster.missing_for(&state.device.roster.ids());
        state
            .change(|state| state.device.roster.receive(&ops))
            .map_err(|error| format!("merge back roster: {error:?}"))?;
        state.device.refresh_cutoffs();
        state.device.replica.take_answers(&snapshot.replica);
        state.flush(&self.host).await?;
        let peer = outcome.map_err(|error| format!("{error:?}"));
        if let Ok(outcome) = &peer {
            state.applied.met(meeting);
            let since = (now(), snapshot.replica.frontier());
            self.mailbox.met.borrow_mut().insert(outcome.peer, since);
            let (received, sent) = (outcome.received, outcome.sent);
            state
                .contacts
                .record(outcome.peer, Via::Relay, received, sent, now());
            // Only history; the session counts without it.
            let _ = self.host.keep_contacts(&state.contacts.to_text()).await;
        }
        let had = self.mark(&snapshot);
        self.reconcile(&mut state).await?;
        peer.map(|outcome| (outcome.peer, had))
    }

    /// Dials every member that is due, each on its own, so one that is off
    /// holds up neither the others nor the round. One that rests and lacks
    /// nothing of `mark` is left alone.
    fn dial(self: &Rc<Self>, mark: &Mark) {
        let Some(node) = self.node.borrow().clone() else {
            return;
        };
        let now = Instant::now();
        let shown = self.shown.borrow();
        // Removed: the others refuse it.
        if map::this_removed(&shown.devices) {
            return;
        }
        for device in &shown.devices {
            if device.status != DeviceStatus::Member {
                continue;
            }
            let key = device.key;
            {
                let mut dials = self.dials.borrow_mut();
                let dial = dials.entry(key).or_default();
                if dial.busy {
                    dial.again = true;
                    continue;
                }
                let rests = self.paces.borrow().rests(&key, self::now(), mark);
                if rests || dial.not_before.is_some_and(|at| at > now) {
                    continue;
                }
                dial.busy = true;
            }
            let (inner, node) = (Rc::clone(self), node.clone());
            spawn_local(async move {
                let reached = match node.connect(key).await {
                    Ok(conn) => {
                        inner.session(conn, true).await;
                        true
                    }
                    Err(_) => false,
                };
                // Without the relay nobody can be reached: that says
                // nothing about the other device.
                let counts = node.standing() == Standing::Connected;
                let mut dials = inner.dials.borrow_mut();
                let dial = dials.entry(key).or_default();
                dial.busy = false;
                let again = std::mem::take(&mut dial.again);
                if reached {
                    (dial.failures, dial.not_before) = (0, None);
                    if again {
                        inner.soon.notify_one();
                    }
                } else if counts {
                    dial.failures += 1;
                    let pause = INTERVAL.saturating_mul(1 << dial.failures.min(16));
                    dial.not_before =
                        Some(Instant::now() + Duration::from_secs(pause).min(MAX_BACKOFF));
                }
            });
        }
    }

    /// Opens the way to the relay, closing the one before.
    async fn reopen(self: &Rc<Self>) {
        let previous = self.node.borrow_mut().take();
        if let Some(previous) = previous {
            previous.close().await;
        }
        for dial in self.dials.borrow_mut().values_mut() {
            (dial.failures, dial.not_before) = (0, None);
        }
        self.down_since.set(None);
        let Some(link) = self.link.borrow().clone() else {
            return;
        };
        let Ok(node) = Node::bind(self.secret, &link).await else {
            return;
        };
        if self.stopping.get() {
            node.close().await;
            return;
        }
        *self.node.borrow_mut() = Some(node.clone());
        let inner = Rc::clone(self);
        spawn_local(async move {
            while let Some(incoming) = node.incoming().await {
                let Ok(place) = std::sync::Arc::clone(&inner.places).try_acquire_owned() else {
                    incoming.refuse();
                    continue;
                };
                let inner = Rc::clone(&inner);
                spawn_local(async move {
                    if let Some(conn) = open_incoming(incoming).await {
                        inner.session(conn, false).await;
                    }
                    drop(place);
                });
            }
        });
    }

    /// A way to the relay that stays down waits longer and longer between
    /// its own attempts (after a night asleep, say); a new one does not.
    async fn mend(self: &Rc<Self>) {
        let standing = self.node.borrow().as_ref().map(Node::standing);
        match standing {
            None if self.link.borrow().is_some() => self.reopen().await,
            None | Some(Standing::Connected | Standing::Refused) => self.down_since.set(None),
            Some(_) => match self.down_since.get() {
                None => self.down_since.set(Some(Instant::now())),
                Some(since) if since.elapsed() > Duration::from_secs(INTERVAL) => {
                    self.reopen().await;
                }
                Some(_) => {}
            },
        }
    }

    async fn run(self: Rc<Self>) {
        self.reopen().await;
        while !self.stopping.get() {
            {
                let mut state = self.state.lock().await;
                if self.stopping.get() {
                    break;
                }
                let done = self.reconcile(&mut state).await;
                let mut shown = self.shown.borrow_mut();
                shown.last_round = Some(now());
                shown.next_round = Some(now() + INTERVAL);
                drop(shown);
                if done.is_ok() {
                    self.dial(&self.mark(&state.device));
                    self.visit_soon();
                }
                self.host.changed(Vec::new());
            }
            let _ = timeout(Duration::from_secs(INTERVAL), self.soon.notified()).await;
            self.mend().await;
        }
    }
}

fn choice(text: &str) -> Option<ConflictChoice> {
    match text {
        "keep_shown" => Some(ConflictChoice::KeepShown),
        "keep_other" => Some(ConflictChoice::KeepOther),
        "keep_both" => Some(ConflictChoice::KeepBoth),
        _ => None,
    }
}

/// This device while its tab is open.
#[wasm_bindgen]
pub struct Mesh(Rc<Inner>);

#[wasm_bindgen]
impl Mesh {
    /// Opens the saved device. `applied` is what the vault last agreed with,
    /// or nothing when this is another vault than the one it was saved for.
    #[wasm_bindgen(constructor)]
    #[allow(clippy::too_many_arguments)] // each is one part of what the page kept
    pub fn open(
        host: MeshHost,
        secret: Vec<u8>,
        relay: &str,
        log: Vec<u8>,
        applied: Option<Vec<u8>>,
        unsettled: &str,
        contacts: &str,
        mailbox: &str,
        guests: Option<Vec<u8>>,
    ) -> Result<Mesh, JsError> {
        let secret: [u8; 32] = secret
            .try_into()
            .map_err(|_| JsError::new("the device key does not read"))?;
        let key = std::sync::Arc::new(DeviceKey::from_secret(secret));
        let (device, kept) = Device::open(key, &log).map_err(|error| {
            JsError::new(&format!("the device's records do not open: {error:?}"))
        })?;
        let applied = applied.and_then(|bytes| Applied::from_bytes(&bytes));
        let unsettled = match &applied {
            Some(_) => Unsettled::from_text(unsettled),
            None => Unsettled::default(),
        };
        let contacts = Contacts::from_text(contacts);
        let shown = Shown {
            devices: map::views(&device, &contacts),
            conflicts: device.replica.pending_conflicts().len(),
            ..Shown::default()
        };
        Ok(Self(Rc::new(Inner {
            host,
            secret,
            paces: RefCell::default(),
            private: RefCell::default(),
            mailbox: mailbox::Side::open(mailbox),
            guests: guests::Side::open(guests.as_deref()),
            state: Live::new(State {
                // A record that was cut off is dropped by the next save.
                persisted: kept,
                outdated: kept < log.len(),
                compacted_at: 0,
                device,
                applied: applied.unwrap_or_default(),
                unsettled,
                healed: false,
                stopped: false,
                contacts,
            }),
            node: RefCell::new(None),
            link: RefCell::new(RelayLink::parse(relay)),
            down_since: Cell::new(None),
            dials: RefCell::default(),
            shown: RefCell::new(shown),
            places: std::sync::Arc::new(Semaphore::new(MAX_INCOMING)),
            soon: Notify::new(),
            started: Cell::new(false),
            stopping: Cell::new(false),
            window: RefCell::new(None),
        })))
    }

    /// Starts rounds and takes other devices in, until [`Mesh::stop`].
    pub fn start(&self) {
        if !self.0.started.replace(true) {
            spawn_local(Rc::clone(&self.0).run());
        }
    }

    /// Starts a round now: after a write, or when the browser is back online
    /// (`online`), which also ends every wait.
    pub async fn round_soon(&self, online: bool) {
        if online {
            self.0.mailbox.no_wait();
            for dial in self.0.dials.borrow_mut().values_mut() {
                (dial.failures, dial.not_before) = (0, None);
            }
            let node = self.0.node.borrow().clone();
            if let Some(node) = node {
                node.network_changed().await;
            }
        }
        self.0.soon.notify_one();
    }

    /// Uses another relay from now on; an empty link means none.
    pub async fn set_relay(&self, link: &str) {
        *self.0.link.borrow_mut() = RelayLink::parse(link);
        self.0.reopen().await;
        self.0.soon.notify_one();
        // A code on the screen names the place it was made for: the new
        // device would look for this one where it is no longer.
        let shown = self.0.window.borrow().clone();
        if let Some(shown) = shown.filter(|window| window.shows_code()) {
            let _ = self.add_device(shown.notebook()).await;
        }
    }

    /// Also uses the user's own server at `address`, with a one-time code from
    /// it when it does not know this device yet. Rejects with a code.
    pub async fn set_mailbox(&self, address: String, code: String) -> Result<(), JsError> {
        let set = self.0.set_mailbox(&address, &code).await;
        set.map_err(JsError::new)
    }

    pub async fn leave_mailbox(&self) -> Result<(), JsError> {
        self.0.leave_mailbox().await.map_err(JsError::new)
    }

    /// Shows a code for a new device, in place of one before it;
    /// [`Mesh::pairing`] tells it.
    pub async fn add_device(&self, notebook: String) -> Result<(), JsError> {
        let link = self.link()?;
        let window = Window::open(Rc::clone(&self.0), link, notebook);
        self.0.put_window(Some(window)).await;
        Ok(())
    }

    /// Looks for the new device whose code was scanned or typed. Rejects as
    /// [`Window::call`] does, or with `no_relay`.
    pub async fn call_device(&self, notebook: String, code: String) -> Result<(), JsError> {
        let link = self.link()?;
        let window = Window::call(Rc::clone(&self.0), link, notebook, &code);
        let window = window.map_err(JsError::new)?;
        self.0.put_window(Some(window)).await;
        Ok(())
    }

    /// How adding a device stands, as JSON; nothing when none is added.
    pub fn pairing(&self) -> Option<String> {
        self.0.window.borrow().as_ref().map(|it| it.status())
    }

    /// `lasts` (seconds) and `read_only` are for a private session.
    pub fn answer_pairing(&self, approve: bool, lasts: Option<f64>, read_only: Option<bool>) {
        if let Some(window) = &*self.0.window.borrow() {
            let usual = Terms::default();
            let terms = Terms {
                lasts: lasts.map_or(usual.lasts, |lasts| lasts as u64),
                read_only: read_only.unwrap_or(usual.read_only),
            };
            window.answer(approve, terms);
        }
    }

    /// Ends a private session by the fingerprint the map shows. Rejects with
    /// `unknown`, `not_a_member` or `not_saved`; in the last case this
    /// browser answers it no more all the same.
    pub async fn end_guest(&self, fingerprint: String) -> Result<(), JsError> {
        let ended = self.0.end_guest(&fingerprint).await;
        ended.map_err(JsError::new)
    }

    /// Makes a link that is called `title`: for the note at the first of
    /// `notes` and the files at the others, or for the whole vault when there
    /// are none. `terms` is a `LinkTerms` as JSON. Returns its fingerprint, or
    /// rejects with a word of `NotMade`.
    pub async fn make_link(
        &self,
        title: String,
        notes: Option<Vec<String>>,
        terms: String,
        password: String,
    ) -> Result<String, JsError> {
        let terms = serde_json::from_str(&terms).map_err(|_| JsError::new("not terms"))?;
        let made = self.0.make_link(&title, notes, terms, &password).await;
        made.map_err(|why| {
            let word = serde_json::to_value(why).ok();
            let word = word.and_then(|word| word.as_str().map(str::to_owned));
            JsError::new(&word.unwrap_or_default())
        })
    }

    /// What goes behind the `#` of a link's address, a secret; nothing when
    /// another device made the link, or it is over.
    pub async fn link_address(&self, fingerprint: String) -> Option<String> {
        self.0.link_address(&fingerprint).await
    }

    /// The user's answer to somebody who waits with a link. Returns whether
    /// that one still waits.
    pub fn answer_knock(&self, fingerprint: String, yes: bool) -> bool {
        self.0.answer_knock(&fingerprint, yes)
    }

    pub async fn cancel_pairing(&self) {
        self.0.put_window(None).await;
    }

    fn link(&self) -> Result<RelayLink, JsError> {
        let link = self.0.link.borrow().clone();
        link.ok_or_else(|| JsError::new("no_relay"))
    }

    /// The device map, the relay and how many conflicts wait, as JSON.
    pub fn status(&self) -> String {
        let shown = self.0.shown.borrow();
        let now = now();
        let map = DeviceMap {
            as_of: now,
            state: match (&shown.problem, shown.last_round) {
                (Some(_), _) => "error",
                (None, None) => "starting",
                (None, Some(_)) => "running",
            },
            this_removed: map::this_removed(&shown.devices),
            removal_unsaved: shown.removal_unsaved,
            devices: map_devices(&shown.devices, now, INTERVAL),
            guests: self.0.guests(),
            links: self.0.links(),
            last_round_at: shown.last_round,
            next_round_at: shown.next_round,
            writes: shown.writes,
        };
        let link = self.0.link.borrow();
        let standing = self.0.node.borrow().as_ref().map(Node::standing);
        let relay = link.as_ref().map(|link| {
            serde_json::json!({
                "host": link.host(),
                "state": standing.unwrap_or(Standing::Connecting).word(),
            })
        });
        serde_json::json!({
            "map": map,
            "relay": relay,
            "mailbox": self.0.mailbox.status(),
            "conflicts": shown.conflicts,
            "problem": shown.problem,
        })
        .to_string()
    }

    /// The conflicts that wait for an answer, as JSON.
    pub async fn conflicts(&self) -> String {
        let state = self.0.state.lock().await;
        serde_json::to_string(&state.device.replica.pending_conflicts())
            .unwrap_or_else(|_| "[]".into())
    }

    /// Answers a conflict; false when none was waiting.
    pub async fn resolve(&self, path: String, answer: String) -> Result<bool, JsError> {
        let choice = choice(&answer).ok_or_else(|| JsError::new("invalid_choice"))?;
        let mut state = self.0.state.lock().await;
        let mut done = false;
        if choice == ConflictChoice::KeepShown
            && state.device.replica.pending_conflict(&path).is_some()
        {
            // What is shown is what the file holds now. The app writes the
            // chosen text there first; taken in, that write is the answer.
            state.device.replica.answering(Some(&path));
            let taken = self.0.reconcile(&mut state).await;
            state.device.replica.answering(None);
            taken.map_err(|error| JsError::new(&error))?;
            done = state.device.replica.pending_conflict(&path).is_none();
        }
        done = state.device.replica.resolve_pending(&path, choice) || done;
        if done {
            let saved = state.flush(&self.0.host).await;
            saved.map_err(|error| JsError::new(&error))?;
            // So the vault shows the answer when this returns.
            let _ = self.0.reconcile(&mut state).await;
            self.0.soon.notify_one();
        }
        Ok(done)
    }

    /// A note's kept versions, newest first, as JSON.
    pub async fn versions(&self, path: String) -> String {
        let state = self.0.state.lock().await;
        serde_json::to_string(&map::note_versions(&state.device, &path))
            .unwrap_or_else(|_| "[]".into())
    }

    /// One kept version's bytes, or nothing when it is not kept here.
    pub async fn read_version(&self, path: String, revision: String) -> Option<Vec<u8>> {
        let state = self.0.state.lock().await;
        state.device.replica.read_note_version(&path, &revision)
    }

    /// The versions of a note that another member keeps itself (JSON).
    /// Rejects with `not_reached` or `not_a_member`.
    pub async fn device_versions(&self, device: String, path: String) -> Result<String, JsError> {
        let answer = self.0.ask(&device, &Question::Versions { path }).await?;
        let rows = AskedVersion::listed(answer.as_deref());
        Ok(serde_json::to_string(&rows).unwrap_or_else(|_| "[]".into()))
    }

    /// The bytes of one of them, exactly those its list named.
    pub async fn device_version(
        &self,
        device: String,
        path: String,
        revision: String,
    ) -> Result<Option<Vec<u8>>, JsError> {
        let wanted = revision.clone();
        let question = Question::Version { path, revision };
        let answer = self.0.ask(&device, &question).await?;
        Ok(answer.filter(|bytes| crate::host::revision(bytes) == wanted))
    }

    /// Which members the user calls their own, by fingerprint, and what
    /// changed for them: names and texts in turn. They hear of it now.
    pub fn set_private(&self, own: Vec<String>, changed: Vec<String>) {
        let own: BTreeSet<MemberKey> = own.iter().filter_map(|name| self.0.named(name)).collect();
        let mut private = self.0.private.borrow_mut();
        let news = private.own != own || !changed.is_empty();
        private.received.retain(|from, _| own.contains(from));
        private.own = own;
        private.changes += u64::from(news);
        let mut changed = changed.into_iter();
        while let (Some(name), Some(text)) = (changed.next(), changed.next()) {
            if private::fits(&name, text.as_bytes()) {
                private.records.insert(name, text.into_bytes().into());
            }
        }
        if news {
            self.0.soon.notify_one();
        }
    }

    /// Takes what the user's other devices sent, as JSON:
    /// `{"records":[[device,[[name,text],…]],…],"says":{device:bool},"held":n}`,
    /// with how many records of this one are held for them: none after a start.
    pub fn take_private(&self) -> String {
        let mut private = self.0.private.borrow_mut();
        let name = |key: &MemberKey| key.hex()[..16].to_owned();
        let records: Vec<_> = std::mem::take(&mut private.received)
            .into_iter()
            .map(|(from, records)| {
                let texts = records
                    .into_iter()
                    .filter_map(|(id, bytes)| Some((id, String::from_utf8(bytes.to_vec()).ok()?)));
                (name(&from), texts.collect::<Vec<_>>())
            })
            .collect();
        let says = private.says.iter();
        let says: BTreeMap<_, _> = says.map(|(key, own)| (name(key), *own)).collect();
        serde_json::json!({ "records": records, "says": says, "held": private.records.len() })
            .to_string()
    }

    /// Removes members by the fingerprints the map shows, all or none.
    /// Rejects with `unknown`, `not_a_member`, `this_device`, `busy`, or
    /// `not_saved`.
    pub async fn remove_devices(&self, fingerprints: Vec<String>) -> Result<(), JsError> {
        let busy = |_| JsError::new("busy");
        // Held until the removal is saved: no list with the device on it goes
        // to the user's server meanwhile, or is on its way.
        let _turn = timeout(REMOVE_WAIT, self.0.state.turn())
            .await
            .map_err(busy)?;
        let mut state = timeout(REMOVE_WAIT, self.0.state.lock())
            .await
            .map_err(busy)?;
        let removed = state.change(|state| map::remove(&mut state.device, &fingerprints));
        removed.map_err(|error| {
            JsError::new(match error {
                NotRemoved::Unknown => "unknown",
                NotRemoved::NotAMember => "not_a_member",
                NotRemoved::ThisDevice => "this_device",
            })
        })?;
        let saved = state.flush(&self.0.host).await;
        self.0.shown.borrow_mut().removal_unsaved |= saved.is_err();
        self.0.show(&state, Vec::new());
        drop(state);
        self.0.soon.notify_one();
        saved.map_err(|_| JsError::new("not_saved"))
    }

    /// Stops: no new round or session starts, and what is being written is
    /// finished before this returns.
    pub async fn stop(&self) {
        self.0.stopping.set(true);
        self.0.soon.notify_one();
        self.0.put_window(None).await;
        let node = self.0.node.borrow_mut().take();
        let state = self.0.state.lock().await;
        drop(state);
        if let Some(node) = node {
            node.close().await;
        }
    }
}
