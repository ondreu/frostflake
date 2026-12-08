//! A background sync service for a process that owns a vault's replica,
//! such as `pkm-mcp --sync`: one thread runs sync rounds, another long-polls
//! the server to learn when to run one. Writes never wait for sync.
//!
//! A round runs at start, about half a second after a local write
//! ([`SyncService::notify_write`]), when the server reports new versions,
//! and every 30 seconds for edits made outside the core. Transport and
//! replica errors back off from 1 to 60 seconds; state, envelope, and
//! protocol errors stop the service, and its status says why.

use std::{
    collections::VecDeque,
    sync::{Arc, Condvar, Mutex, MutexGuard},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use futures_executor::block_on;
use pkm_sync::KeyRing;
use pkm_sync::engine::{Engine, Report, StateStore, SyncError};
use pkm_vault_fs::Vault;
use serde::Serialize;

use crate::{
    FileStateStore, HttpTransport, SyncConfig, VaultReplica, wrapping::keyring_from_epochs,
};

/// Timing of the service; [`Timing::default`] is the production schedule.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// The quiet time after a local write before a round starts.
    pub debounce: Duration,
    /// The longest time between rounds.
    pub interval: Duration,
    pub min_backoff: Duration,
    pub max_backoff: Duration,
    /// How long one long poll waits on the server (it caps the wait at 25 s).
    pub poll_seconds: u64,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            debounce: Duration::from_millis(500),
            interval: Duration::from_secs(30),
            min_backoff: Duration::from_secs(1),
            max_backoff: Duration::from_secs(60),
            poll_seconds: 25,
        }
    }
}

/// How many recent conflict copies the status keeps.
const RECENT_CONFLICTS: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    /// The first round has not finished.
    Starting,
    Syncing,
    /// The last round succeeded.
    Idle,
    /// The last round failed; another is scheduled.
    Retrying,
    /// Sync stopped on an error that a retry cannot fix; the replica keeps
    /// working locally.
    Stopped,
}

#[derive(Debug, Clone, Serialize)]
pub struct Conflict {
    /// The conflict copy that holds this device's version.
    pub copy: String,
    /// The note it belongs to, which now holds the other version.
    pub note: String,
    pub seconds_ago: u64,
    #[serde(skip)]
    at: Instant,
}

/// What the service is doing, for `sync_status`. Holds no secrets.
#[derive(Debug, Clone, Serialize)]
pub struct SyncStatus {
    pub state: Phase,
    pub device: String,
    /// The last server sequence applied to the replica.
    pub server_sequence: u64,
    /// Local writes, or an unfinished push, not yet confirmed by a round.
    pub pending: bool,
    pub last_success_seconds_ago: Option<u64>,
    pub last_error: Option<String>,
    /// The server no longer accepts this device's token.
    pub removed: bool,
    pub retry_in_seconds: Option<u64>,
    /// The server lost history this device had seen (restored from an older
    /// backup) since this process started; the device sent it back.
    pub rewound: bool,
    pub rounds: u64,
    pub pulled: u64,
    pub pushed: u64,
    /// Conflict copies made since this process started, newest first.
    pub recent_conflicts: Vec<Conflict>,
    /// Files over the size limit at the last round, which stay on this
    /// device.
    pub too_large: Vec<String>,
    /// A durable rotation checkpoint is incomplete; no key material is here.
    pub key_rotation_pending: bool,
}

struct Inner {
    phase: Phase,
    server_sequence: u64,
    /// Local writes reported, and how many of them a successful round has
    /// covered.
    writes: u64,
    synced_writes: u64,
    last_write: Option<Instant>,
    unfinished_push: bool,
    last_success: Option<Instant>,
    last_error: Option<String>,
    removed: bool,
    retry_at: Option<Instant>,
    rewound: bool,
    rounds: u64,
    pulled: u64,
    pushed: u64,
    conflicts: VecDeque<Conflict>,
    too_large: Vec<String>,
    key_rotation_pending: bool,
    /// The server reported versions the replica has not pulled.
    remote_changes: bool,
    /// Another round is due at once (the last one did not converge).
    again: bool,
    stop: bool,
}

struct Shared {
    inner: Mutex<Inner>,
    changed: Condvar,
    device: String,
    token: String,
    timing: Timing,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// An error message with the token removed, should a transport ever
    /// echo it.
    fn message(&self, error: &SyncError) -> String {
        let text = error.to_string();
        if self.token.is_empty() {
            text
        } else {
            text.replace(&self.token, "[token]")
        }
    }
}

/// The running service. Dropping it stops the round thread after its
/// current round; the poll thread ends after its current long poll.
/// [`SyncService::stop`] also waits for the round thread, which owns the
/// replica's state.
pub struct SyncService {
    shared: Arc<Shared>,
    rounds: Mutex<Option<thread::JoinHandle<()>>>,
}

impl SyncService {
    /// Starts syncing `vault` (a handle with whole-vault scopes: a replica
    /// holds every file) through the state store, which should be opened
    /// with [`FileStateStore::open_owned`].
    pub fn start(vault: Vault, config: SyncConfig, store: FileStateStore) -> Self {
        Self::start_with(vault, config, store, Timing::default())
    }

    pub fn start_with(
        vault: Vault,
        config: SyncConfig,
        store: FileStateStore,
        timing: Timing,
    ) -> Self {
        let state = block_on(store.load()).ok().flatten();
        let rotation_pending = store.rotation_pending();
        let shared = Arc::new(Shared {
            inner: Mutex::new(Inner {
                phase: Phase::Starting,
                server_sequence: state.as_ref().map_or(0, |state| state.applied),
                writes: 0,
                synced_writes: 0,
                last_write: None,
                unfinished_push: state.is_some_and(|state| state.pending.is_some()),
                last_success: None,
                last_error: None,
                removed: false,
                retry_at: None,
                rewound: false,
                rounds: 0,
                pulled: 0,
                pushed: 0,
                conflicts: VecDeque::new(),
                too_large: Vec::new(),
                key_rotation_pending: rotation_pending,
                remote_changes: true,
                again: false,
                stop: false,
            }),
            changed: Condvar::new(),
            device: config.device.clone(),
            token: config.token.clone(),
            timing,
        });
        let poller = config.transport();
        let rounds = Arc::clone(&shared);
        let rounds = thread::Builder::new()
            .name("pkm-sync".into())
            .spawn(move || run_rounds(&rounds, &vault, &config, &store))
            .expect("the sync thread starts");
        let polls = Arc::clone(&shared);
        thread::Builder::new()
            .name("pkm-sync-poll".into())
            .spawn(move || run_polls(&polls, &poller))
            .expect("the sync poll thread starts");
        Self {
            shared,
            rounds: Mutex::new(Some(rounds)),
        }
    }

    /// Stops the service and waits for a round in progress to end, so the
    /// replica's state (and its owner lock) is released on return. A long
    /// poll in progress ends on its own; it holds no state.
    pub fn stop(&self) {
        self.shared.lock().stop = true;
        self.shared.changed.notify_all();
        let rounds = self
            .rounds
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(rounds) = rounds {
            let _ = rounds.join();
        }
    }

    /// Reports a local write: a round starts once writes pause for the
    /// debounce time.
    pub fn notify_write(&self) {
        let mut inner = self.shared.lock();
        inner.writes += 1;
        inner.last_write = Some(Instant::now());
        drop(inner);
        self.shared.changed.notify_all();
    }

    pub fn status(&self) -> SyncStatus {
        let inner = self.shared.lock();
        let now = Instant::now();
        SyncStatus {
            state: inner.phase,
            device: self.shared.device.clone(),
            server_sequence: inner.server_sequence,
            pending: inner.writes > inner.synced_writes || inner.unfinished_push,
            last_success_seconds_ago: inner.last_success.map(|at| (now - at).as_secs()),
            last_error: inner.last_error.clone(),
            removed: inner.removed,
            retry_in_seconds: inner
                .retry_at
                .filter(|_| inner.phase == Phase::Retrying)
                .map(|at| at.saturating_duration_since(now).as_secs_f64().ceil() as u64),
            rewound: inner.rewound,
            rounds: inner.rounds,
            pulled: inner.pulled,
            pushed: inner.pushed,
            recent_conflicts: inner
                .conflicts
                .iter()
                .map(|conflict| Conflict {
                    seconds_ago: (now - conflict.at).as_secs(),
                    ..conflict.clone()
                })
                .collect(),
            too_large: inner.too_large.clone(),
            key_rotation_pending: inner.key_rotation_pending,
        }
    }
}

impl Drop for SyncService {
    fn drop(&mut self) {
        self.shared.lock().stop = true;
        self.shared.changed.notify_all();
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

/// Waits until a round is due, and returns the write count it covers, or
/// `None` when the service stops.
fn next_round(shared: &Shared, last_round: Option<Instant>) -> Option<u64> {
    let timing = shared.timing;
    let mut inner = shared.lock();
    loop {
        if inner.stop {
            return None;
        }
        let now = Instant::now();
        let mut due = match (inner.phase, inner.retry_at) {
            (Phase::Stopped, _) => None,
            (Phase::Retrying, Some(at)) => Some(at),
            _ if inner.again || inner.remote_changes || last_round.is_none() => Some(now),
            _ => Some(last_round.map_or(now, |at| at + timing.interval)),
        };
        // A write starts a round after the debounce; a retry keeps its time.
        if inner.writes > inner.synced_writes
            && matches!(inner.phase, Phase::Starting | Phase::Syncing | Phase::Idle)
            && let Some(write) = inner.last_write
        {
            let after_write = write + timing.debounce;
            due = Some(due.map_or(after_write, |due| due.min(after_write)));
        }
        match due {
            Some(at) if at <= now => {
                inner.again = false;
                inner.remote_changes = false;
                inner.phase = if inner.phase == Phase::Starting {
                    Phase::Starting
                } else {
                    Phase::Syncing
                };
                return Some(inner.writes);
            }
            Some(at) => {
                inner = shared
                    .changed
                    .wait_timeout(inner, at - now)
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .0;
            }
            None => {
                inner = shared
                    .changed
                    .wait(inner)
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
            }
        }
    }
}

fn run_rounds(shared: &Shared, vault: &Vault, config: &SyncConfig, store: &FileStateStore) {
    let transport = config.transport();
    let replica = VaultReplica::new(vault, config.max_file_bytes);
    let mut keys = KeyRing::single(config.key.clone());
    let wrapping = match store.wrapping_key() {
        Ok(key) => key,
        Err(error) => {
            let mut inner = shared.lock();
            inner.phase = Phase::Stopped;
            inner.last_error = Some(shared.message(&error));
            return;
        }
    };
    let mut registered = false;
    let mut last_round = None;
    let mut backoff = shared.timing.min_backoff;
    while let Some(writes) = next_round(shared, last_round) {
        if !registered {
            registered = block_on(transport.register_wrapping(&wrapping.public_hex())).is_ok();
        }
        if let Ok(epochs) = block_on(transport.epochs()) {
            match keyring_from_epochs(&wrapping, config.key.clone(), &epochs) {
                Ok(next) => keys = next,
                Err(error) => {
                    let mut inner = shared.lock();
                    inner.phase = Phase::Stopped;
                    inner.last_error = Some(shared.message(&error));
                    return;
                }
            }
        }
        let engine = Engine {
            vault: config.vault_id,
            keys: &keys,
            device: config.device.clone(),
            now_ms: now_ms(),
            transport: &transport,
            replica: &replica,
            store,
        };
        let result = block_on(engine.sync());
        let state = block_on(store.load()).ok().flatten();
        last_round = Some(Instant::now());
        let mut inner = shared.lock();
        inner.rounds += 1;
        if let Some(state) = &state {
            inner.server_sequence = state.applied;
            inner.unfinished_push = state.pending.is_some();
        }
        inner.key_rotation_pending = store.rotation_pending();
        match result {
            Ok(report) => {
                backoff = shared.timing.min_backoff;
                record(&mut inner, &report);
                inner.synced_writes = inner.synced_writes.max(writes);
                inner.phase = Phase::Idle;
                inner.last_success = last_round;
                inner.last_error = None;
                inner.removed = false;
                inner.retry_at = None;
                inner.again = !report.converged;
            }
            Err(error) => {
                let message = shared.message(&error);
                let removed = message.contains("HTTP 404 not_found");
                inner.last_error = Some(if removed {
                    "This device was removed from the vault.".to_owned()
                } else {
                    message
                });
                if removed {
                    inner.phase = Phase::Stopped;
                    inner.removed = true;
                    inner.retry_at = None;
                } else {
                    match error {
                        SyncError::Transport(_) | SyncError::Replica(_) => {
                            inner.phase = Phase::Retrying;
                            inner.retry_at = Some(Instant::now() + backoff);
                            backoff = (backoff * 2).min(shared.timing.max_backoff);
                        }
                        SyncError::State(_) | SyncError::Envelope(_) | SyncError::Invalid(_) => {
                            inner.phase = Phase::Stopped;
                            inner.retry_at = None;
                        }
                    }
                }
            }
        }
        drop(inner);
        shared.changed.notify_all();
    }
}

fn record(inner: &mut Inner, report: &Report) {
    inner.pulled += report.pulled as u64;
    inner.pushed += report.pushed as u64;
    inner.rewound |= report.rewound;
    inner.too_large.clone_from(&report.skipped);
    let at = Instant::now();
    for (copy, note) in &report.conflicts {
        inner.conflicts.push_front(Conflict {
            copy: copy.clone(),
            note: note.clone(),
            seconds_ago: 0,
            at,
        });
    }
    inner.conflicts.truncate(RECENT_CONFLICTS);
}

/// Long-polls the server and wakes the round thread when it reports
/// versions after the replica's sequence. After a wake it waits for that
/// round, so it does not report the same versions again.
fn run_polls(shared: &Shared, transport: &HttpTransport) {
    let mut backoff = shared.timing.min_backoff;
    loop {
        let (after, rounds) = {
            let inner = shared.lock();
            if inner.stop || inner.phase == Phase::Stopped {
                return;
            }
            (inner.server_sequence, inner.rounds)
        };
        match block_on(transport.wait_for_changes(after, shared.timing.poll_seconds)) {
            Ok(false) => backoff = shared.timing.min_backoff,
            Ok(true) => {
                backoff = shared.timing.min_backoff;
                let mut inner = shared.lock();
                inner.remote_changes = true;
                shared.changed.notify_all();
                // Wait for a round to finish, or a while if none runs.
                let deadline = Instant::now() + shared.timing.interval;
                while inner.rounds == rounds && !inner.stop && Instant::now() < deadline {
                    inner = shared
                        .changed
                        .wait_timeout(inner, deadline - Instant::now())
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .0;
                }
            }
            Err(_) => {
                // The round thread reports server errors; just slow down.
                thread::sleep(backoff);
                backoff = (backoff * 2).min(shared.timing.max_backoff);
            }
        }
    }
}
