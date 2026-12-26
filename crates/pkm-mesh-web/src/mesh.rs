//! A device that runs in a tab: the counterpart of `pkm-mesh-native`'s
//! `state`, `running` and `service`, with the same rules. Nothing leaves
//! before it is saved, and a session runs beside the device without holding
//! it, on a copy that is merged back whatever the outcome was.

use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
    rc::Rc,
    time::Duration,
};

use n0_future::time::{Instant, timeout};
use pkm_core::merge::ConflictChoice;
use pkm_mesh::{
    Device, DeviceKey, MemberKey,
    contacts::{Contacts, Via},
    disk::{Applied, AsyncDisk, ReconcileError, Report, Unsettled, reconcile_async},
    map::{self, DeviceMap, DeviceStatus, DeviceView, NotRemoved, map_devices},
    relay::RelayLink,
    session::{NoSave, run_async},
};
use tokio::sync::{Mutex, Notify, Semaphore};
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::spawn_local;

use crate::{
    host::{DiskError, MeshHost, WebDisk, revision},
    net::{Node, Standing, WebConn, open_incoming},
};

/// Seconds between rounds, as in the apps; a write starts one at once.
const INTERVAL: u64 = 30;
const MAX_BACKOFF: Duration = Duration::from_secs(300);
/// Sessions other devices start here at the same time; more are turned away.
const MAX_INCOMING: usize = 32;
/// The saved history is shortened past this, as in the apps.
const LOG_BUDGET: usize = 32 * 1024 * 1024;
/// How long a session waits for another one to be written down.
const BUSY: Duration = Duration::from_secs(20);

pub fn now() -> u64 {
    (js_sys::Date::now() / 1000.0) as u64
}

struct State {
    device: Device,
    /// How much of the device's bytes the saved log holds.
    persisted: usize,
    /// The device was shortened but the log was not rewritten yet: only a
    /// rewrite may follow.
    outdated: bool,
    compacted_at: usize,
    applied: Applied,
    unsettled: Unsettled,
    /// Whether [`Unsettled::heal`] ran since the start.
    healed: bool,
    /// Whether the last pass stopped half way: it may have left a file it
    /// made without its text.
    stopped: bool,
    contacts: Contacts,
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
        match self.reconcile_once(host).await {
            Err(DiskError::Emptied) => {
                // Lost storage, not a user who deleted everything, and only
                // here: the notes come back from the group.
                self.applied = Applied::default();
                self.unsettled = Unsettled::default();
                self.save_applied(host).await?;
                self.reconcile_once(host).await
            }
            result => result,
        }
        .map_err(|error| match error {
            DiskError::Host(message) => message,
            DiskError::Emptied => "the vault has no files".into(),
        })
    }

    async fn reconcile_once(&mut self, host: &MeshHost) -> Result<Report, DiskError> {
        self.flush(host).await.map_err(DiskError::Host)?;
        let disk = WebDisk {
            host,
            expects_files: Cell::new(false),
        };
        let paths = self.applied.paths();
        let apart = disk.kept_apart(&paths).await?.len();
        disk.expects_files.set(paths.len() > apart);
        if !self.healed {
            let listed = disk.list().await?;
            self.unsettled
                .heal(&self.device, &mut self.applied, &listed, &revision(b""));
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
            let unknown;
            let report = match &result {
                Ok(report) => report,
                // Which files it still wrote is not known: any may have been.
                Err(_) => {
                    unknown = Report {
                        written: self
                            .applied
                            .paths()
                            .into_iter()
                            .map(str::to_owned)
                            .collect(),
                        ..Report::default()
                    };
                    &unknown
                }
            };
            self.unsettled.note(&before, &self.applied, report, now());
            self.save_applied(host).await.map_err(DiskError::Host)?;
        } else if self.unsettled.settle(now()) {
            self.save_applied(host).await.map_err(DiskError::Host)?;
        }
        self.stopped = result.is_err();
        result.map_err(|error| match error {
            ReconcileError::Disk(error) => error,
            ReconcileError::Save(message) => DiskError::Host(message),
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

struct Inner {
    host: MeshHost,
    secret: [u8; 32],
    state: Mutex<State>,
    node: RefCell<Option<Node>>,
    link: RefCell<Option<RelayLink>>,
    /// Since when the relay has not answered.
    down_since: Cell<Option<Instant>>,
    dials: RefCell<BTreeMap<MemberKey, Dial>>,
    shown: RefCell<Shown>,
    places: std::sync::Arc<Semaphore>,
    soon: Notify,
    started: Cell<bool>,
    stopping: Cell<bool>,
}

impl Inner {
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

    fn show(&self, state: &State, written: Vec<String>) {
        {
            let mut shown = self.shown.borrow_mut();
            shown.devices = map::views(&state.device, &state.contacts);
            shown.conflicts = state.device.replica.pending_conflicts().len();
            shown.removal_unsaved &= !state.is_saved();
        }
        self.host.changed(written);
    }

    async fn reconcile(&self, state: &mut State) -> Result<Report, String> {
        let report = state.reconcile(&self.host).await;
        self.note(state, &report);
        report
    }

    /// One session over an open connection. Returns whether it completed.
    async fn session(&self, mut conn: WebConn, initiator: bool) -> bool {
        let result = self.exchange(&mut conn, initiator).await;
        conn.finish().await;
        result.is_ok()
    }

    async fn exchange(&self, conn: &mut WebConn, initiator: bool) -> Result<(), String> {
        let mut snapshot = {
            let mut state = timeout(BUSY, self.state.lock())
                .await
                .map_err(|_| "busy".to_owned())?;
            if self.stopping.get() {
                return Err("stopped".into());
            }
            // Edits made since the last pass go out in this session. What
            // the copy holds is saved, so it may leave.
            self.reconcile(&mut state).await?;
            state.device.session_snapshot()
        };
        // Ends the session once this device learned that the other one was
        // removed.
        let gate = |peer: &MemberKey| {
            !self.stopping.get()
                && self
                    .state
                    .try_lock()
                    .map_or(true, |state| state.device.roster.is_member(peer))
        };
        let outcome = run_async(&mut snapshot, &mut NoSave, conn, initiator, &gate).await;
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
            .device
            .roster
            .receive(&ops)
            .map_err(|error| format!("merge back roster: {error:?}"))?;
        state.device.refresh_cutoffs();
        state.device.replica.take_answers(&snapshot.replica);
        state.flush(&self.host).await?;
        let peer = outcome.map_err(|error| format!("{error:?}"));
        if let Ok(outcome) = &peer {
            let (received, sent) = (outcome.received, outcome.sent);
            state
                .contacts
                .record(outcome.peer, Via::Relay, received, sent, now());
            // Only history; the session counts without it.
            let _ = self.host.keep_contacts(&state.contacts.to_text()).await;
        }
        self.reconcile(&mut state).await?;
        peer.map(|_| ())
    }

    /// Dials every member that is due, each on its own, so one that is off
    /// holds up neither the others nor the round.
    fn dial(self: &Rc<Self>) {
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
                if dial.not_before.is_some_and(|at| at > now) {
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
                    self.dial();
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
    pub fn open(
        host: MeshHost,
        secret: Vec<u8>,
        relay: &str,
        log: Vec<u8>,
        applied: Option<Vec<u8>>,
        unsettled: &str,
        contacts: &str,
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
            state: Mutex::new(State {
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
            self.0
                .reconcile(&mut state)
                .await
                .map_err(|error| JsError::new(&error))?;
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

    /// Removes members by the fingerprints the map shows, all or none.
    /// Rejects with `unknown`, `not_a_member`, `this_device`, or `not_saved`.
    pub async fn remove_devices(&self, fingerprints: Vec<String>) -> Result<(), JsError> {
        let mut state = self.0.state.lock().await;
        map::remove(&mut state.device, &fingerprints).map_err(|error| {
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
        let node = self.0.node.borrow_mut().take();
        let state = self.0.state.lock().await;
        drop(state);
        if let Some(node) = node {
            node.close().await;
        }
    }
}
