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
use pkm_sync::engine::{
    Engine, NoGuard, Report, RestoreDecision, RestoreNotice, StateStore, SyncError,
    confirm_restore as confirm_state,
};
use pkm_sync::{KeyEpoch, KeyRing};
use pkm_sync_keys::due::{self, DueRotations};
use pkm_sync_keys::history_guard::DeviceHistory;
use pkm_vault_fs::Vault;
use serde::Serialize;

use crate::{
    FileStateStore, HttpTransport, SyncConfig, VaultReplica,
    rotation::{self, RotationReport},
    wrapping::keyring_from_epochs,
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
    /// The shortest time between two rotations this device starts because
    /// the server reports `rotation_due` (an ended web session or a removed
    /// device still holds the current epoch key). Several session ends in
    /// that window share one rotation.
    pub rotation_spacing: Duration,
}

/// At most this many `rotation_due` rotations per day, a guard against a
/// stream of short sessions; a due rotation over the cap waits.
pub const DUE_ROTATIONS_PER_DAY: usize = due::PER_DAY;

impl Default for Timing {
    fn default() -> Self {
        Self {
            debounce: Duration::from_millis(500),
            interval: Duration::from_secs(30),
            min_backoff: Duration::from_secs(1),
            max_backoff: Duration::from_secs(60),
            poll_seconds: 25,
            rotation_spacing: Duration::from_secs(5 * 60),
        }
    }
}

/// How many recently pended conflicts the status keeps.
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
    /// The note whose edit overlapped; it now shows the incoming version
    /// and its own side pends as a record (no copy file exists).
    pub note: String,
    /// The conflict kind (`same_words`, `binary_or_kind`, ...).
    pub kind: String,
    pub seconds_ago: u64,
    #[serde(skip)]
    at: Instant,
}

/// Rotation progress for status. No key material is part of this type.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RotationProgress {
    pub epoch: Option<KeyEpoch>,
    pub rotated: usize,
    pub skipped: usize,
    pub done: bool,
    pub attempts: u64,
    pub last_error: Option<String>,
    pub retry_in_seconds: Option<u64>,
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
    /// Conflicts pended since this process started, newest first.
    pub recent_conflicts: Vec<Conflict>,
    /// Files over the size limit at the last round, which stay on this
    /// device.
    pub too_large: Vec<String>,
    /// A durable rotation checkpoint is incomplete; no key material is here.
    pub key_rotation_pending: bool,
    /// The latest rotation attempt and its progress, without key material.
    pub key_rotation: Option<RotationProgress>,
    /// A signed server history older than this device's pin, awaiting the
    /// user's explicit confirmation. Sequence numbers and a code only.
    pub restore_notice: Option<RestoreNotice>,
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
    key_rotation: Option<RotationProgress>,
    rotation_requested: bool,
    rotation_force: bool,
    rotation_retry_at: Option<Instant>,
    rotation_attempts: u64,
    restore_notice: Option<RestoreNotice>,
    /// When this device started rotations for `rotation_due`, last 24 h.
    due_rotations: DueRotations,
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
    /// The clock the rotation schedule counts from: milliseconds since this.
    started: Instant,
    /// Kept so list/resolve can run an engine call on demand; the rounds
    /// mutex gates them against a round in progress. The round thread
    /// holds it for the whole `engine.sync()` call, so an on-demand
    /// resolve cannot interleave with a round's load-modify-save of the
    /// same state file (which would lose the resolve entirely).
    rounds_gate: Mutex<()>,
    vault: Arc<Vault>,
    config: SyncConfig,
    store: FileStateStore,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn elapsed_ms(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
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
    rotation: Mutex<Option<thread::JoinHandle<()>>>,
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
        let rotation_settings = RotationSettings::from_config(&config);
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
                key_rotation: None,
                rotation_requested: rotation_pending,
                rotation_force: false,
                rotation_retry_at: None,
                rotation_attempts: 0,
                restore_notice: None,
                due_rotations: DueRotations::new(
                    timing.rotation_spacing.as_millis() as u64,
                    DUE_ROTATIONS_PER_DAY,
                ),
                remote_changes: true,
                again: false,
                stop: false,
            }),
            changed: Condvar::new(),
            device: config.device.clone(),
            token: config.token.clone(),
            timing,
            started: Instant::now(),
            rounds_gate: Mutex::new(()),
            vault: Arc::new(vault.view().expect("the vault has views")),
            config: config.clone(),
            store: store.clone_for_service(),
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
        let rotations = Arc::clone(&shared);
        let rotation = thread::Builder::new()
            .name("pkm-sync-rotation".into())
            .spawn(move || run_rotations(rotations, rotation_settings))
            .expect("the rotation thread starts");
        Self {
            shared,
            rounds: Mutex::new(Some(rounds)),
            rotation: Mutex::new(Some(rotation)),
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
        let rotation = self
            .rotation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(rotation) = rotation {
            let _ = rotation.join();
        }
    }

    /// Reports a local write: a round starts once writes pause for the
    /// debounce time.
    /// Starts a fresh rotation after a device removal. The worker runs in
    /// the background; progress appears in `SyncStatus`. A pending checkpoint
    /// is resumed rather than replaced.
    pub fn request_rotation(&self) {
        let mut inner = self.shared.lock();
        inner.rotation_requested = true;
        inner.rotation_force = true;
        inner.key_rotation_pending = true;
        inner.rotation_retry_at = None;
        drop(inner);
        self.shared.changed.notify_all();
    }

    /// The pending-conflict records in the sync state (paths sorted).
    pub fn pending_conflicts(&self) -> Vec<pkm_sync::engine::PendingRecord> {
        let _hold = self
            .shared
            .rounds_gate
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (transport, keys, replica) = self.pending_parts();
        let engine = self.pending_engine(&transport, &keys, &replica);
        block_on(engine.list_pending_conflicts()).unwrap_or_default()
    }

    /// Answers a pending conflict (keep shown / other / both) as one
    /// revision-checked write, then schedules a round to push it.
    pub fn resolve_pending(
        &self,
        path: &str,
        choice: pkm_core::merge::ConflictChoice,
    ) -> Result<bool, pkm_sync::engine::SyncError> {
        let _hold = self
            .shared
            .rounds_gate
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (transport, keys, replica) = self.pending_parts();
        let engine = self.pending_engine(&transport, &keys, &replica);
        let done = block_on(engine.resolve_pending_conflict(path, choice))?;
        if done {
            self.notify_write();
        }
        Ok(done)
    }

    /// A note's retained versions on the server (T17), newest first.
    /// Holds the rounds gate like the pending-conflict reads, so the
    /// listing cannot interleave with a round's state save.
    pub fn note_versions(
        &self,
        path: &str,
    ) -> Result<Vec<pkm_core::versions::NoteVersion>, pkm_vault_fs::HistoryError> {
        let _hold = self
            .shared
            .rounds_gate
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (transport, keys, replica) = self.pending_parts();
        let engine = self.pending_engine(&transport, &keys, &replica);
        block_on(engine.list_note_versions(path)).map_err(history_error)
    }

    /// One retained version's bytes by its listing revision (T17).
    pub fn read_note_version(
        &self,
        path: &str,
        revision: &str,
    ) -> Result<Vec<u8>, pkm_vault_fs::HistoryError> {
        let _hold = self
            .shared
            .rounds_gate
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (transport, keys, replica) = self.pending_parts();
        let engine = self.pending_engine(&transport, &keys, &replica);
        block_on(engine.read_note_version(path, revision)).map_err(history_error)
    }

    fn pending_engine<'a>(
        &'a self,
        transport: &'a HttpTransport,
        keys: &'a KeyRing,
        replica: &'a VaultReplica<'_>,
    ) -> Engine<'a, HttpTransport, VaultReplica<'a>, FileStateStore> {
        Engine {
            vault: self.shared.config.vault_id,
            keys,
            device: self.shared.config.device.clone(),
            device_id: Some(self.shared.config.device_id),
            now_ms: now_ms(),
            transport,
            replica,
            store: &self.shared.store,
            lazy: None,
        }
    }

    fn pending_parts(&self) -> (HttpTransport, KeyRing, VaultReplica<'_>) {
        let transport = self.shared.config.transport();
        let mut canonical: Vec<pkm_sync::EpochInfo> = Vec::new();
        let keys = match self.shared.store.wrapping_key() {
            Ok(wrapping) => match load_trust(&transport, &self.shared.store) {
                Some(trust) => match block_on(transport.epochs()) {
                    Ok(epochs) => {
                        canonical = epochs.epochs.clone();
                        crate::wrapping::keyring_from_epochs(
                            &wrapping,
                            self.shared.config.key.clone(),
                            &epochs,
                            &trust,
                            self.shared.config.vault_id,
                            self.shared.config.device_id,
                        )
                        .unwrap_or_else(|_| KeyRing::single(self.shared.config.key.clone()))
                    }
                    Err(_) => KeyRing::single(self.shared.config.key.clone()),
                },
                None => KeyRing::single(self.shared.config.key.clone()),
            },
            Err(_) => KeyRing::single(self.shared.config.key.clone()),
        };
        let keys = with_persisted_epoch_keys(&self.shared.store, keys, &canonical);
        let replica = VaultReplica::new(&self.shared.vault, self.shared.config.max_file_bytes);
        (transport, keys, replica)
    }

    pub fn notify_write(&self) {
        let mut inner = self.shared.lock();
        inner.writes += 1;
        inner.last_write = Some(Instant::now());
        drop(inner);
        self.shared.changed.notify_all();
    }

    /// Records a user's explicit decision to continue after a server
    /// restore. Writes sync state only; no note bytes are touched. The next
    /// round re-publishes this device's newer versions.
    pub fn confirm_restore(&self, notice: &RestoreNotice) -> Result<RestoreDecision, SyncError> {
        let shared = &self.shared;
        let transport = shared.config.transport();
        let trust = load_trust(&transport, &shared.store);
        let signing = shared.store.signing_key().ok();
        let decision = match &trust {
            Some(trust) if !trust.members().is_empty() => {
                let guard = DeviceHistory::new(trust, signing.as_ref());
                block_on(confirm_state(
                    shared.config.vault_id,
                    &transport,
                    &shared.store,
                    notice,
                    &guard,
                ))
            }
            _ => block_on(confirm_state(
                shared.config.vault_id,
                &transport,
                &shared.store,
                notice,
                &NoGuard,
            )),
        }?;
        let mut inner = shared.lock();
        inner.restore_notice = None;
        inner.phase = Phase::Syncing;
        inner.again = true;
        inner.retry_at = None;
        shared.changed.notify_all();
        Ok(decision)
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
            restore_notice: inner.restore_notice.clone(),
            key_rotation_pending: inner.key_rotation_pending,
            key_rotation: inner.key_rotation.clone().map(|mut progress| {
                progress.retry_in_seconds = inner
                    .rotation_retry_at
                    .filter(|_| progress.last_error.is_some())
                    .map(|at| at.saturating_duration_since(now).as_secs_f64().ceil() as u64);
                progress
            }),
        }
    }
}

impl Drop for SyncService {
    fn drop(&mut self) {
        self.shared.lock().stop = true;
        self.shared.changed.notify_all();
    }
}

/// Maps an engine history error to the vault's typed shape, keeping the
/// message free of keys and note bytes (the engine's messages already
/// are; only their kind is mapped here).
fn history_error(error: SyncError) -> pkm_vault_fs::HistoryError {
    match error {
        SyncError::State(message) if message.contains("is not synced") => {
            pkm_vault_fs::HistoryError::NoHistory
        }
        SyncError::State(message) if message.contains("has no version") => {
            pkm_vault_fs::HistoryError::NotFound
        }
        other => pkm_vault_fs::HistoryError::Failed(other.to_string()),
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

/// Requests a fresh rotation for `rotation_due` unless one is already
/// requested or running, or the spacing or daily cap says wait. Returns
/// whether it requested one.
fn request_due_rotation(shared: &Shared) -> bool {
    let mut inner = shared.lock();
    if inner.rotation_requested
        || inner.key_rotation_pending
        || !inner.due_rotations.try_start(shared.elapsed_ms())
    {
        return false;
    }
    inner.rotation_requested = true;
    inner.rotation_force = true;
    inner.key_rotation_pending = true;
    inner.rotation_retry_at = None;
    true
}

/// The next wait: the ordinary backoff, or the server's `Retry-After` when
/// it is longer. The header is only meaningful on a rate-limited answer.
fn retry_delay(backoff: Duration, retry_after: Option<u64>) -> Duration {
    backoff.max(
        retry_after
            .map(Duration::from_secs)
            .unwrap_or(Duration::ZERO),
    )
}

fn rate_limit_retry_after(message: &str, retry_after: Option<u64>) -> Option<u64> {
    message
        .contains("HTTP 429")
        .then_some(retry_after)
        .flatten()
}

/// Merges the epoch keys a kit restore persisted (see
/// [`FileStateStore::load_epoch_keys`]) into a ring built from device
/// wraps: epochs published before this device was restored have no wrap
/// for it. `canonical` is the server's epoch list in chain order; the
/// deepest canonical epoch present in the merged ring becomes current,
/// so new writes seal at the live epoch.
fn with_persisted_epoch_keys(
    store: &FileStateStore,
    mut ring: KeyRing,
    canonical: &[pkm_sync::EpochInfo],
) -> KeyRing {
    let Ok(persisted) = store.load_epoch_keys() else {
        return ring;
    };
    if persisted.is_empty() {
        return ring;
    }
    for (epoch, key) in persisted {
        ring.insert(epoch, key);
    }
    // Walk the canonical parent chain to its head, as keyring_from_epochs
    // does, and seal at the deepest epoch the ring can read.
    let mut parent: Option<KeyEpoch> = None;
    let mut seen = std::collections::BTreeSet::new();
    let mut deepest: Option<KeyEpoch> = None;
    loop {
        let next = canonical
            .iter()
            .filter(|info| info.parent == parent && !seen.contains(&info.epoch))
            .min_by_key(|info| info.epoch);
        let Some(info) = next else { break };
        seen.insert(info.epoch);
        parent = Some(info.epoch);
        if ring.get(info.epoch).is_some() {
            deepest = Some(info.epoch);
        }
    }
    if let Some(epoch) = deepest {
        let _ = ring.set_current(epoch);
    }
    ring
}

/// Loads the pinned trust (if any) and advances it with the served
/// chain, persisting the result. Returns the trust to verify with.
fn load_trust(
    transport: &crate::HttpTransport,
    store: &crate::FileStateStore,
) -> Option<crate::PinnedTrust> {
    let stored = store.load_trust().ok().flatten()?;
    let chain = match futures_executor::block_on(transport.chain()) {
        Ok(chain) => chain,
        Err(_) => return Some(stored),
    };
    if chain.ops.is_empty() {
        return Some(stored);
    }
    match stored.advance_chain(&chain.ops) {
        Ok(next) => {
            let _ = store.save_trust(&next);
            Some(next)
        }
        Err(_) => Some(stored),
    }
}

fn register_signed(
    transport: &crate::HttpTransport,
    wrapping: &crate::WrappingKey,
    signing: &crate::DeviceSigningKey,
    vault_id: pkm_sync::VaultId,
    device_id: pkm_sync::DeviceId,
) -> Result<(), pkm_sync::engine::SyncError> {
    let signature = signing.sign_wrapping_registration(vault_id, device_id, &wrapping.public_hex());
    futures_executor::block_on(transport.register_wrapping(&wrapping.public_hex(), &signature))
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
    let signing = match store.signing_key() {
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
            registered = register_signed(
                &transport,
                &wrapping,
                &signing,
                config.vault_id,
                config.device_id,
            )
            .is_ok();
        }
        let trust = load_trust(&transport, store);
        if let Ok(epochs) = block_on(transport.epochs()) {
            if epochs.rotation_due && request_due_rotation(shared) {
                shared.changed.notify_all();
            }
            let ring_result = match &trust {
                Some(trust) => keyring_from_epochs(
                    &wrapping,
                    config.key.clone(),
                    &epochs,
                    trust,
                    config.vault_id,
                    config.device_id,
                ),
                None => Err(pkm_sync::engine::SyncError::State(
                    "this device has no pinned key chain; claim or pair it first".into(),
                )),
            };
            match ring_result {
                Ok(next) => keys = with_persisted_epoch_keys(store, next, &epochs.epochs),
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
            device_id: Some(self.shared.config.device_id),
            now_ms: now_ms(),
            transport: &transport,
            replica: &replica,
            store,
            lazy: None,
        };
        // Hold the rounds gate for the whole round: list/resolve take the
        // same gate, so their load-modify-save cannot interleave with
        // this round's and lose either update.
        let _round = shared
            .rounds_gate
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let result = match &trust {
            Some(trust) if !trust.members().is_empty() => {
                let guard = DeviceHistory::new(trust, Some(&signing));
                block_on(engine.sync_with(&guard))
            }
            _ => block_on(engine.sync()),
        };
        if let Some(trust) = &trust
            && let Ok(Some(now)) = block_on(store.load())
            && let Some(pin) = now.history_checkpoint
        {
            let mut next = trust.clone();
            next.checkpoint = Some(pin);
            let _ = store.save_trust(&next);
        }
        drop(_round);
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
                    message.clone()
                });
                if removed {
                    inner.phase = Phase::Stopped;
                    inner.removed = true;
                    inner.retry_at = None;
                } else {
                    match error {
                        SyncError::Transport(_) | SyncError::Replica(_) => {
                            inner.phase = Phase::Retrying;
                            let retry_after =
                                rate_limit_retry_after(&message, transport.http().retry_after());
                            inner.retry_at =
                                Some(Instant::now() + retry_delay(backoff, retry_after));
                            backoff = (backoff * 2).min(shared.timing.max_backoff);
                        }
                        SyncError::RestoreRequired(notice) => {
                            // A restored server is a decision for the user,
                            // never an automatic rewind or a retry loop.
                            inner.phase = Phase::Stopped;
                            inner.retry_at = None;
                            inner.restore_notice = Some(notice);
                        }
                        SyncError::State(_)
                        | SyncError::Envelope(_)
                        | SyncError::Invalid(_)
                        | SyncError::Untrusted(_) => {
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
    for (note, kind) in &report.conflicts {
        inner.conflicts.push_front(Conflict {
            note: note.clone(),
            kind: kind.clone(),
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
/// The values the rotation thread needs from `SyncConfig`, copied before the
/// config moves into the sync thread. No key is printed or serialized.
struct RotationSettings {
    server: String,
    vault_id: pkm_sync::VaultId,
    token: String,
    key: pkm_sync::VaultKey,
    state: std::path::PathBuf,
    ca_pem: Option<Vec<u8>>,
    device_id: pkm_sync::DeviceId,
}

impl RotationSettings {
    fn from_config(config: &SyncConfig) -> Self {
        Self {
            server: config.server.clone(),
            vault_id: config.vault_id,
            token: config.token.clone(),
            key: config.key.clone(),
            state: config.state.clone(),
            ca_pem: config.ca_pem.clone(),
            device_id: config.device_id,
        }
    }

    fn transport(&self) -> HttpTransport {
        crate::http_transport(
            &self.server,
            self.vault_id,
            &self.token,
            self.ca_pem.as_deref(),
        )
        .expect("the CA file was checked when the settings were loaded")
    }
}

fn rotation_error(shared: &Shared, message: String) {
    let mut inner = shared.lock();
    inner.key_rotation_pending = true;
    let previous = inner.key_rotation.take();
    let epoch = previous.as_ref().and_then(|progress| progress.epoch);
    let rotated = previous.as_ref().map_or(0, |progress| progress.rotated);
    let skipped = previous.as_ref().map_or(0, |progress| progress.skipped);
    let attempts = inner.rotation_attempts;
    inner.key_rotation = Some(RotationProgress {
        epoch,
        rotated,
        skipped,
        done: false,
        attempts,
        last_error: Some(message),
        retry_in_seconds: None,
    });
}

fn rotation_report(shared: &Shared, report: RotationReport) {
    let mut inner = shared.lock();
    inner.key_rotation_pending = !report.done;
    inner.key_rotation = Some(RotationProgress {
        epoch: Some(report.epoch),
        rotated: report.rotated,
        skipped: report.skipped,
        done: report.done,
        attempts: inner.rotation_attempts,
        last_error: None,
        retry_in_seconds: None,
    });
}

/// Waits for a rotation request (including one saved at start), runs the job
/// in the background, and backs off before retrying a failed run.
fn run_rotations(shared: Arc<Shared>, settings: RotationSettings) {
    let store = loop {
        match FileStateStore::open(&settings.state) {
            Ok(store) => break store,
            Err(error) => {
                rotation_error(shared.as_ref(), format!("rotation state: {error}"));
                if !wait_rotation_retry(&shared, shared.timing.min_backoff) {
                    return;
                }
            }
        }
    };
    let wrapping = loop {
        match store.wrapping_key() {
            Ok(key) => break key,
            Err(error) => {
                rotation_error(shared.as_ref(), shared.message(&error));
                if !wait_rotation_retry(&shared, shared.timing.min_backoff) {
                    return;
                }
            }
        }
    };
    let signing = loop {
        match store.signing_key() {
            Ok(key) => break key,
            Err(error) => {
                rotation_error(shared.as_ref(), shared.message(&error));
                if !wait_rotation_retry(&shared, shared.timing.min_backoff) {
                    return;
                }
            }
        }
    };
    let transport = settings.transport();
    loop {
        match register_signed(
            &transport,
            &wrapping,
            &signing,
            settings.vault_id,
            settings.device_id,
        ) {
            Ok(()) => break,
            Err(error) => {
                let message = shared.message(&error);
                rotation_error(shared.as_ref(), message.clone());
                let retry_after = rate_limit_retry_after(&message, transport.http().retry_after());
                if !wait_rotation_retry(
                    &shared,
                    retry_delay(shared.timing.min_backoff, retry_after),
                ) {
                    return;
                }
            }
        }
    }
    let mut backoff = shared.timing.min_backoff;
    loop {
        let force = {
            let mut inner = shared.lock();
            loop {
                if inner.stop {
                    return;
                }
                if !inner.rotation_requested {
                    inner = shared
                        .changed
                        .wait(inner)
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    continue;
                }
                if let Some(at) = inner.rotation_retry_at {
                    let now = Instant::now();
                    if at > now {
                        inner = shared
                            .changed
                            .wait_timeout(inner, at - now)
                            .unwrap_or_else(|poisoned| poisoned.into_inner())
                            .0;
                        continue;
                    }
                }
                inner.rotation_requested = false;
                inner.rotation_retry_at = None;
                let force = inner.rotation_force;
                inner.rotation_force = false;
                inner.rotation_attempts += 1;
                break force;
            }
        };
        let trust_now = load_trust(&transport, &store);
        let result = match &trust_now {
            Some(trust) => {
                let device = settings.device_id;
                if force {
                    block_on(rotation::rotate_fresh(
                        &transport,
                        settings.vault_id,
                        device,
                        &wrapping,
                        &signing,
                        trust,
                        settings.key.clone(),
                        &store,
                        None,
                    ))
                } else {
                    block_on(rotation::rotate(
                        &transport,
                        settings.vault_id,
                        device,
                        &wrapping,
                        &signing,
                        trust,
                        settings.key.clone(),
                        &store,
                        None,
                    ))
                }
            }
            None => Err(pkm_sync::engine::SyncError::State(
                "this device has no pinned key chain; claim or pair it first".into(),
            )),
        };
        let mut inner = shared.lock();
        match result {
            Ok(report) => {
                let done = report.done;
                backoff = shared.timing.min_backoff;
                drop(inner);
                rotation_report(shared.as_ref(), report);
                if !done {
                    let mut inner = shared.lock();
                    inner.rotation_requested = true;
                    inner.rotation_retry_at = Some(Instant::now() + backoff);
                    drop(inner);
                    backoff = (backoff * 2).min(shared.timing.max_backoff);
                }
                shared.changed.notify_all();
            }
            Err(error) => {
                let message = shared.message(&error);
                let retry_after = rate_limit_retry_after(&message, transport.http().retry_after());
                inner.rotation_requested = true;
                inner.rotation_retry_at = Some(Instant::now() + retry_delay(backoff, retry_after));
                drop(inner);
                rotation_error(shared.as_ref(), message);
                shared.changed.notify_all();
                backoff = (backoff * 2).min(shared.timing.max_backoff);
            }
        }
    }
}

/// Waits for a retry request, or returns false when the service stops.
fn wait_rotation_retry(shared: &Shared, delay: Duration) -> bool {
    let mut inner = shared.lock();
    let deadline = Instant::now() + delay;
    while !inner.stop && Instant::now() < deadline {
        inner = shared
            .changed
            .wait_timeout(inner, deadline - Instant::now())
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .0;
    }
    !inner.stop
}
