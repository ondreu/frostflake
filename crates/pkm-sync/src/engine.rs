//! The sync client as an engine without I/O of its own: it talks to the
//! server through [`Transport`], to the local vault through [`Replica`],
//! and keeps its state through [`StateStore`], so desktop, Android, web,
//! and `pkm-mcp` share one implementation.
//!
//! One round ([`Engine::sync`]) sends an unfinished push, pulls and applies
//! remote versions (merging into local edits), then scans the replica and
//! pushes each local change against the version it was based on. A push
//! that loses the compare-and-swap is dropped; the next pull merges the
//! winner into the local file, and the next scan pushes the merge.

use std::collections::{BTreeMap, BTreeSet};

use pkm_core::merge::Merge;

pub use pkm_core::merge::ConflictChoice;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    BlobId, Changes, Checkpoint, Content, DeviceId, EnvelopeError, FileId, GroupId, Heads,
    HistoryListing, KeyEpoch, KeyRing, Metadata, Push, PushResult, Sequenced, Source, VaultId,
    Version, VersionId, chain,
    excludes::{SETTINGS_PATH, SyncRules, SyncSettings, syncable},
    naming::{Placed, free_numbered, path_key, resolve_collisions},
    protocol::{MAX_GROUP, open_content, open_metadata, seal_content, seal_metadata},
};

/// Rounds of push, pull, and merge before [`Engine::sync`] gives up on
/// converging for now.
pub const MAX_ROUNDS: usize = 4;

/// Changes prepared and pushed per batch. A batch of independent changes
/// goes out as one server-grouped push (the server applies a group in a
/// single transaction and answers a replay with the earlier result), so
/// an initial sync of n files costs n/64 pushes and a constant number of
/// full-state saves instead of one durable save per file (B4).
pub(crate) const PUSH_BATCH: usize = MAX_GROUP;

/// The sync server's API.
#[allow(async_fn_in_trait)]
pub trait Transport {
    async fn heads(&self) -> Result<Heads, SyncError>;
    /// Versions after `after`. `checkpoint` is the newest version this
    /// device knows to be in the history, pulled or pushed, with its
    /// sequence, so the server can tell a device whose history it no longer
    /// has.
    async fn changes(
        &self,
        after: u64,
        checkpoint: Option<(u64, VersionId)>,
    ) -> Result<Changes, SyncError>;
    async fn missing_blobs(
        &self,
        blobs: &[(BlobId, KeyEpoch)],
    ) -> Result<Vec<(BlobId, KeyEpoch)>, SyncError>;
    async fn put_blob(&self, blob: BlobId, epoch: KeyEpoch, bytes: &[u8]) -> Result<(), SyncError>;
    async fn get_blob(&self, blob: BlobId, epoch: KeyEpoch) -> Result<Vec<u8>, SyncError>;
    async fn push(&self, push: &Push) -> Result<PushResult, SyncError>;
    /// One file's whole retained history, oldest first by sequence (T17).
    async fn file_versions(&self, file: crate::FileId) -> Result<Vec<Sequenced>, SyncError>;
    /// The latest member-signed checkpoint per signer, for the listing gate.
    async fn checkpoints(&self) -> Result<Vec<Checkpoint>, SyncError>;
    /// Stores a checkpoint signed by this device after an accepted push.
    async fn publish_checkpoint(&self, checkpoint: &Checkpoint) -> Result<(), SyncError>;
    /// Every shared pending-conflict record, with its seal. Default empty
    /// for transports that do not serve them.
    async fn conflicts(&self) -> Result<Vec<crate::ConflictPublish>, SyncError> {
        Ok(Vec::new())
    }
    /// Publishes one shared pending-conflict record. Default no-op.
    async fn publish_conflict(&self, _publish: &crate::ConflictPublish) -> Result<(), SyncError> {
        Ok(())
    }
    /// Answers a shared record. Default no-op.
    async fn resolve_conflict(
        &self,
        _file: crate::FileId,
        _pending: crate::VersionId,
    ) -> Result<(), SyncError> {
        Ok(())
    }
}

/// The device's pinned history trust, supplied by `pkm-sync-keys` so native,
/// web, server-mode and MCP hosts share one implementation (CMR-03).
#[allow(async_fn_in_trait)]
pub trait HistoryGuard {
    /// Verifies every served checkpoint: signature, signer membership and
    /// monotonicity against this device's pin. A replay or a fork is refused.
    fn check_served(
        &self,
        vault: VaultId,
        pin: Option<&Checkpoint>,
        served: &[Checkpoint],
    ) -> Result<(), SyncError>;
    /// Verifies the listing about to be applied, before any of it is visible.
    fn check_listing(
        &self,
        vault: VaultId,
        listing: &HistoryListing,
        served: &[Checkpoint],
        pin: Option<&Checkpoint>,
    ) -> Result<(), SyncError>;
    /// Signs a checkpoint over the server's current head set. `None` when
    /// this device has no signing key and therefore cannot attest history.
    fn sign(
        &self,
        vault: VaultId,
        sequence: u64,
        head_digest: &str,
        epoch: KeyEpoch,
    ) -> Option<Checkpoint>;
}

/// Read-only callers (history views, legacy tests) opt out explicitly.
pub struct NoGuard;

impl HistoryGuard for NoGuard {
    fn check_served(
        &self,
        _vault: VaultId,
        _pin: Option<&Checkpoint>,
        _served: &[Checkpoint],
    ) -> Result<(), SyncError> {
        Ok(())
    }

    fn check_listing(
        &self,
        _vault: VaultId,
        _listing: &HistoryListing,
        _served: &[Checkpoint],
        _pin: Option<&Checkpoint>,
    ) -> Result<(), SyncError> {
        Ok(())
    }

    fn sign(
        &self,
        _vault: VaultId,
        _sequence: u64,
        _head_digest: &str,
        _epoch: KeyEpoch,
    ) -> Option<Checkpoint> {
        None
    }
}

/// The local vault. Paths are vault-relative with `/` separators. Writes
/// are revision-checked like every write through the core: `expected` is
/// the revision the caller saw, or `None` when the file must not exist.
#[allow(async_fn_in_trait)]
pub trait Replica {
    /// Every synced file and the SHA-256 of its bytes.
    async fn list(&self) -> Result<Vec<(String, String)>, SyncError>;
    /// Files the last [`Replica::list`] left out for being over the
    /// replica's size limit. They are never pushed; a synced file that
    /// grew past the limit keeps its last synced version everywhere, and
    /// a remote version for its path pends as a conflict record instead
    /// of being written over the large local file.
    async fn oversized(&self) -> Result<Vec<String>, SyncError> {
        Ok(Vec::new())
    }
    /// Files the last [`Replica::list`] left out for what is in them (a tag
    /// that is not to sync). They are not sent, they are not deleted, and
    /// what others write to them waits until they sync again.
    async fn left_out(&self) -> Result<Vec<String>, SyncError> {
        Ok(Vec::new())
    }
    /// Whether files that other devices have are kept off this one, as the
    /// sync between devices offers. This engine does not: it brings them back
    /// first, or their absence would read as a deletion.
    async fn hides(&self) -> Result<bool, SyncError> {
        Ok(false)
    }
    /// They are all back: nothing is kept off this device any more.
    async fn stop_hiding(&self) -> Result<(), SyncError> {
        Ok(())
    }
    async fn read(&self, path: &str) -> Result<Vec<u8>, SyncError>;
    async fn write(
        &self,
        path: &str,
        bytes: &[u8],
        expected: Option<&str>,
    ) -> Result<(), SyncError>;
    async fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), SyncError>;
    async fn delete(&self, path: &str, expected: &str) -> Result<(), SyncError>;
}

/// Durable sync state outside the vault.
#[allow(async_fn_in_trait)]
pub trait StateStore {
    async fn load(&self) -> Result<Option<SyncState>, SyncError>;
    /// Replaces the state durably before returning.
    async fn save(&self, state: &SyncState) -> Result<(), SyncError>;
    /// The plaintext of a synced revision, kept as a merge base.
    async fn save_base(&self, revision: &str, bytes: &[u8]) -> Result<(), SyncError>;
    async fn load_base(&self, revision: &str) -> Result<Option<Vec<u8>>, SyncError>;
    /// The revisions whose plaintext is stored.
    async fn list_bases(&self) -> Result<Vec<String>, SyncError>;
    async fn remove_base(&self, revision: &str) -> Result<(), SyncError>;
    /// The part `shard` (two hex digits) of the list of revisions this device
    /// had once and gave up the text of, empty when there is none.
    async fn load_seen(&self, shard: &str) -> Result<Vec<u8>, SyncError>;
    /// Replaces that part durably before returning.
    async fn save_seen(&self, shard: &str, bytes: &[u8]) -> Result<(), SyncError>;
    /// Sealed blobs of the unfinished push, so a retry sends the same ids.
    async fn save_outgoing(&self, blob: BlobId, bytes: &[u8]) -> Result<(), SyncError>;
    async fn load_outgoing(&self, blob: BlobId) -> Result<Vec<u8>, SyncError>;
    async fn clear_outgoing(&self) -> Result<(), SyncError>;
}

/// The host-side confirmation, without a replica: usable by native, web,
/// MCP and the CLI. Only state is written; no note bytes are read or changed.
pub async fn confirm_restore<T: Transport, S: StateStore>(
    vault: VaultId,
    transport: &T,
    store: &S,
    notice: &RestoreNotice,
    guard: &dyn HistoryGuard,
) -> Result<RestoreDecision, SyncError> {
    let mut state = store
        .load()
        .await?
        .ok_or_else(|| SyncError::State("no sync state to re-baseline".into()))?;
    let served = transport.checkpoints().await?;
    let newest = served.iter().max_by_key(|checkpoint| checkpoint.sequence);
    if notice.new_sequence != newest.map_or(0, |checkpoint| checkpoint.sequence)
        || notice.old_sequence
            != state
                .history_checkpoint
                .as_ref()
                .map_or(0, |checkpoint| checkpoint.sequence)
    {
        return Err(SyncError::Invalid(
            "the restore offer changed; check again".into(),
        ));
    }
    // Verify signatures and signer membership, but not the high-water
    // rule we are deliberately re-baselining with the user's consent.
    guard.check_served(vault, None, &served)?;
    let decision = RestoreDecision {
        code: notice.code.clone(),
        old_sequence: notice.old_sequence,
        new_sequence: notice.new_sequence,
    };
    state.restore_decisions.push(decision.clone());
    state.history_checkpoint = newest.cloned();
    state.restore_rewind = true;
    store.save(&state).await?;
    Ok(decision)
}

/// A signed history listing that is older than this devices pin.
/// host must show this and ask the user before any restore is accepted.
/// Carries only sequence numbers and a stable code, never note bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RestoreNotice {
    pub code: String,
    pub old_sequence: u64,
    pub new_sequence: u64,
}

/// The user's recorded decision to re-baseline after a server restore.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RestoreDecision {
    pub code: String,
    pub old_sequence: u64,
    pub new_sequence: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncError {
    /// The server or the network failed; try again later.
    Transport(String),
    /// The replica refused a write: its revision changed (an edit raced the
    /// sync), or the file system failed. The next round retries.
    Replica(String),
    State(String),
    /// A version could not be opened or does not match its metadata: the
    /// wrong key, or tampering.
    Envelope(String),
    /// The server refused a push as malformed.
    Invalid(String),
    /// The server's epochs, wraps, or chain failed device-side
    /// verification (docs/crypto.md 4.9). The code is stable.
    Untrusted(String),
    /// The server's history is older than this device has seen. The user
    /// must explicitly confirm before sync can continue.
    RestoreRequired(RestoreNotice),
}

impl std::fmt::Display for SyncError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Transport(message) => write!(formatter, "sync server: {message}"),
            Self::Replica(message) => write!(formatter, "vault: {message}"),
            Self::State(message) => write!(formatter, "sync state: {message}"),
            Self::Envelope(message) => write!(formatter, "encryption: {message}"),
            Self::Invalid(message) => write!(formatter, "refused push: {message}"),
            Self::Untrusted(code) => write!(formatter, "untrusted server data: {code}"),
            Self::RestoreRequired(notice) => write!(
                formatter,
                "restore confirmation required: {} ({} -> {})",
                notice.code, notice.old_sequence, notice.new_sequence
            ),
        }
    }
}

impl std::error::Error for SyncError {}

impl From<EnvelopeError> for SyncError {
    fn from(error: EnvelopeError) -> Self {
        Self::Envelope(error.to_string())
    }
}

/// Where the bytes of a lazy file can be fetched when it is opened.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum LazyContent {
    Chunks {
        blobs: Vec<BlobId>,
        key_epoch: KeyEpoch,
    },
    Inherit {
        source: Source,
    },
}

/// What the device knows about a synced file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileState {
    pub path: String,
    pub version: VersionId,
    /// SHA-256 of the synced bytes; the local file differs when edited.
    pub revision: String,
    pub created: u64,
    pub deleted: bool,
    /// This device sent the version; it was not pulled from another one.
    #[serde(default)]
    pub pushed: bool,
    /// False only for a web-server-mode attachment known from its head but
    /// intentionally not downloaded yet.
    #[serde(default = "default_true")]
    pub materialized: bool,
    /// The size the head recorded, so a lazy open can be checked against the
    /// session memory budget before any blob is fetched.
    #[serde(default)]
    pub size: u64,
    /// The head's content reference, kept for [`Engine::materialize`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<LazyContent>,
    /// A path still needs re-asserting on the server: either a local file
    /// survived an incoming tombstone (an edit or an unpushed rename beat
    /// the delete, SSS-02/SSS-10), or `apply_once` recorded a local winning
    /// path that differs from the incoming metadata path (an unpushed
    /// rename+edit whose bytes a later collision reset to the recorded
    /// revision). In both cases the next scan re-asserts the file under the
    /// recorded head even when its revision already matches. Cleared when
    /// the re-assert push lands.
    #[serde(default)]
    pub revive: bool,
}

fn default_true() -> bool {
    true
}

/// A push sent but not yet answered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pending {
    pub push: Push,
    /// Per version: the path and the plaintext revision it records.
    pub records: Vec<(String, String)>,
}

/// The pending-conflict record in sync state: revision strings (SHA-256
/// hex) for the base and both sides, never note bytes. The bytes live in
/// the server history (and in the bases store); the record only names
/// them. Persisted in `SyncState` so a pending conflict survives restarts
/// until the user answers or the sides agree again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingRecord {
    /// The note's path at record time.
    pub path: String,
    /// Revision of the common ancestor, when there is one.
    pub base_revision: Option<String>,
    /// Revision of the version shown at the path (the incoming one).
    pub shown_revision: String,
    /// Revision of the other side, kept in history.
    pub other_revision: String,
    /// The record's kind, as its `snake_case` name.
    pub kind: String,
    /// The overlapping ranges, `(base, ours, theirs)` byte ranges.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ranges: Vec<(u64, u64, u64)>,
    /// The version ids the conflict was made from (shown, then other).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub heads: Vec<String>,
    /// `true` when either side is binary content (see
    /// `pkm_core::file_kind::is_binary_content`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub binary: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncState {
    /// The last vault sequence applied to the replica.
    pub applied: u64,
    /// The newest version this device knows the server stored, pulled or
    /// pushed, with its sequence; the server checks it on every pull. Own
    /// pushes count: a server that lost an acknowledged push must be found
    /// out even when this device pulled nothing after it.
    #[serde(default)]
    pub checkpoint: Option<(u64, VersionId)>,
    /// The highest member-signed history checkpoint this device accepted.
    /// Persisted with the rest of the sync state, so the high-water mark
    /// survives restarts on native, web and server-mode hosts alike.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history_checkpoint: Option<Checkpoint>,
    pub files: BTreeMap<FileId, FileState>,
    pub pending: Option<Pending>,
    /// Pending conflicts per file id, by path key when the file is gone.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub conflicts: BTreeMap<FileId, PendingRecord>,
    /// Revisions this device resolved a pending conflict to (the other
    /// side's revision per file id), remembered until the resolution is
    /// pushed. The next pull can re-offer the shown side (its parent is
    /// still the pre-edit base) before the push lands; without this the
    /// resolution would re-pend as a fresh conflict.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub resolved: BTreeMap<FileId, String>,
    /// Both sides of the conflicts settled here, newest last, at most
    /// [`SETTLED_SIDES`] per file. A listing of a note's versions always shows
    /// them: the side that was not chosen is where its text still is.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub settled: BTreeMap<FileId, Vec<String>>,
    /// Decisions to re-baseline after a server restore, with both sequence
    /// numbers. Written only after the user confirms; never note bytes.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub restore_decisions: Vec<RestoreDecision>,
    /// The confirmed restore still needs one rewind of the local view.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub restore_rewind: bool,
    /// The files left out for what is in them, by path key, and those of them
    /// that went from their path since: none of this is a deletion, and what
    /// they are here stays as it was when they last synced.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub left_out: BTreeSet<String>,
}

impl SyncState {
    /// Ends a file's pending conflict and remembers its two sides.
    fn settle(&mut self, file: &FileId) {
        let Some(record) = self.conflicts.remove(file) else {
            return;
        };
        self.remember(file, record.shown_revision);
        self.remember(file, record.other_revision);
    }

    /// Keeps the text of `revision` findable in the history of `file`.
    fn remember(&mut self, file: &FileId, revision: String) {
        let sides = self.settled.entry(*file).or_default();
        sides.retain(|known| *known != revision);
        sides.push(revision);
        let old = sides.len().saturating_sub(SETTLED_SIDES);
        sides.drain(..old);
    }

    /// Records a pending conflict. The sides of an unanswered one it takes the
    /// place of are remembered.
    fn pend(&mut self, file: FileId, record: PendingRecord) {
        self.settle(&file);
        self.conflicts.insert(file, record);
    }

    /// Every revision this state still needs the text of: what each file was
    /// last synced as, the push on its way, the open conflicts with their
    /// bases, answers not pushed yet, and the sides of settled conflicts.
    fn needed_bases(&self) -> BTreeSet<String> {
        let files = self.files.values().filter(|file| !file.deleted);
        let pending = self.pending.iter().flat_map(|pending| &pending.records);
        let conflicts = self.conflicts.values().flat_map(|record| {
            [&record.shown_revision, &record.other_revision]
                .into_iter()
                .chain(&record.base_revision)
        });
        files
            .map(|file| &file.revision)
            .chain(pending.map(|(_, revision)| revision))
            .chain(conflicts)
            .chain(self.resolved.values())
            .chain(self.settled.values().flatten())
            .cloned()
            .collect()
    }

    fn advance(&mut self, seq: u64, version: VersionId) {
        if self.checkpoint.is_none_or(|(known, _)| seq > known) {
            self.checkpoint = Some((seq, version));
        }
    }
}

/// The local replica as one pull sees it. It starts with one listing and is
/// kept current from the engine's own writes; a failed conditional write
/// means someone else changed the replica, so the caller lists it again.
struct LocalView {
    revisions: BTreeMap<String, String>,
    /// The first path (in byte order) for each case- and normalization-folded
    /// key, so a new remote path finds an occupant without scanning the vault.
    by_key: BTreeMap<String, String>,
}

impl LocalView {
    fn new(revisions: BTreeMap<String, String>) -> Self {
        let mut by_key = BTreeMap::new();
        for path in revisions.keys() {
            by_key.entry(path_key(path)).or_insert_with(|| path.clone());
        }
        Self { revisions, by_key }
    }

    fn get(&self, path: &str) -> Option<&String> {
        self.revisions.get(path)
    }

    fn occupant(&self, key: &str) -> Option<(String, String)> {
        let path = self.by_key.get(key)?;
        Some((path.clone(), self.revisions.get(path)?.clone()))
    }

    fn has_key(&self, key: &str) -> bool {
        self.by_key.contains_key(key)
    }

    fn taken(&self) -> BTreeSet<String> {
        self.by_key.keys().cloned().collect()
    }

    fn wrote(&mut self, path: &str, bytes: &[u8]) {
        self.revisions.insert(path.to_owned(), revision_of(bytes));
        let key = path_key(path);
        match self.by_key.get(&key) {
            None => {
                self.by_key.insert(key, path.to_owned());
            }
            Some(old) if old.as_str() > path => {
                self.by_key.insert(key, path.to_owned());
            }
            Some(_) => {}
        }
    }

    fn removed(&mut self, path: &str) {
        self.revisions.remove(path);
        let key = path_key(path);
        if self.by_key.get(&key).is_some_and(|old| old == path) {
            self.by_key.remove(&key);
            if let Some(next) = self
                .revisions
                .keys()
                .find(|candidate| path_key(candidate) == key)
            {
                self.by_key.insert(key, next.clone());
            }
        }
    }

    fn renamed(&mut self, from: &str, to: &str) {
        if let Some(revision) = self.revisions.remove(from) {
            self.revisions.insert(to.to_owned(), revision);
        }
        self.removed(from);
        if self.revisions.contains_key(to) {
            let key = path_key(to);
            match self.by_key.get(&key) {
                None => {
                    self.by_key.insert(key, to.to_owned());
                }
                Some(old) if old.as_str() > to => {
                    self.by_key.insert(key, to.to_owned());
                }
                Some(_) => {}
            }
        }
    }
}

/// What one call to [`Engine::sync`] did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Report {
    pub pulled: usize,
    pub pushed: usize,
    pub merged: Vec<String>,
    /// Notes whose edit overlapped and now pend a conflict record (the
    /// note's path and the conflict kind), newest last.
    pub conflicts: Vec<(String, String)>,
    /// Files moved because another file claimed their path.
    pub renamed: Vec<(String, String)>,
    /// False when changes kept racing and another round is needed.
    pub converged: bool,
    /// The server had lost history this device had seen (a restore from an
    /// older backup); the device rebuilt its state from the heads and sent
    /// what the server was missing.
    pub rewound: bool,
    /// Files over the replica's size limit, which stay on this device.
    pub skipped: Vec<String>,
}

pub struct Engine<'a, T, R, S> {
    pub vault: VaultId,
    /// Every epoch key this device holds; new writes use its current epoch.
    pub keys: &'a KeyRing,
    /// The device name recorded in version metadata. Rename-versus-rename
    /// ties break toward the smaller device name (step 3).
    pub device: String,
    /// This device's id, publisher of shared conflict records. `None` on
    /// read-only/history engines that cannot publish.
    pub device_id: Option<DeviceId>,
    /// The device's clock for display only, in milliseconds.
    pub now_ms: u64,
    pub transport: &'a T,
    pub replica: &'a R,
    pub store: &'a S,
    /// Web server mode: attachments that are pulled as metadata only and
    /// fetched by [`Engine::materialize`] when opened. None everywhere else.
    pub lazy: Option<fn(&Metadata) -> bool>,
}

/// A signed-history refusal becomes a typed restore decision once we can
/// name both sides. Every other trust failure stays as it was.
fn restore_error(error: SyncError, pin: Option<&Checkpoint>, new_sequence: u64) -> SyncError {
    if let SyncError::Untrusted(code) = &error
        && matches!(code.as_str(), "checkpoint_replay" | "history_rollback")
    {
        return SyncError::RestoreRequired(RestoreNotice {
            code: code.clone(),
            old_sequence: pin.map_or(0, |checkpoint| checkpoint.sequence),
            new_sequence,
        });
    }
    error
}

pub fn revision_of(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// How much of a revision (a SHA-256) is kept to recognise it by.
const SEEN_BYTES: usize = 16;

/// Where a revision this device had is noted, and as what. `None` for a name
/// that is no revision.
fn seen_as(revision: &str) -> Option<(String, [u8; SEEN_BYTES])> {
    let digits = revision.get(..SEEN_BYTES * 2)?;
    let mut short = [0; SEEN_BYTES];
    for (at, byte) in short.iter_mut().enumerate() {
        *byte = u8::from_str_radix(digits.get(at * 2..at * 2 + 2)?, 16).ok()?;
    }
    Some((digits[..2].to_owned(), short))
}

impl<T: Transport, R: Replica, S: StateStore> Engine<'_, T, R, S> {
    /// The rule for this vault, read from `.frostflake/sync.json`. A missing
    /// or invalid file means the defaults, on every device alike.
    async fn rules(&self) -> SyncRules {
        let bytes = self.replica.read(SETTINGS_PATH).await.ok();
        SyncRules::new(SyncSettings::parse(bytes.as_deref()))
    }

    pub async fn sync(&self) -> Result<Report, SyncError> {
        self.sync_with(&NoGuard).await
    }

    /// One round with the device's history guard. Unlike `sync`, this
    /// checks every served listing before applying any of it and signs a
    /// checkpoint after each accepted push (CMR-03).
    pub async fn sync_with(&self, guard: &dyn HistoryGuard) -> Result<Report, SyncError> {
        let stored = self.store.list_bases().await.unwrap_or_default();
        let mut state = self.store.load().await?.unwrap_or_default();
        let report = self.rounds(&mut state, guard).await?;
        // The sync itself is done; what could not be tidied is next time.
        let _ = self.drop_bases(&state, stored).await;
        Ok(report)
    }

    /// Gives up the text of every synced version nothing refers to any more.
    /// While someone types there is a new one every second; the server has
    /// them all. Only what was `stored` before this sync goes, and only if
    /// the saved state does not need it either: another handle on the state
    /// (a conflict being answered) may have stored a text just now.
    ///
    /// That this device had the version is remembered without its text:
    /// [`Self::rewind`] tells an older state of a note from news by it.
    async fn drop_bases(&self, state: &SyncState, stored: Vec<String>) -> Result<(), SyncError> {
        let mut needed = state.needed_bases();
        if stored.iter().all(|revision| needed.contains(revision)) {
            return Ok(());
        }
        needed.extend(self.store.load().await?.unwrap_or_default().needed_bases());
        let mut shards: BTreeMap<String, Vec<(String, [u8; SEEN_BYTES])>> = BTreeMap::new();
        for revision in stored {
            if let Some((shard, short)) = seen_as(&revision)
                && !needed.contains(&revision)
            {
                shards.entry(shard).or_default().push((revision, short));
            }
        }
        for (shard, gone) in shards {
            let mut seen = self.store.load_seen(&shard).await?;
            let before = seen.len();
            for (_, short) in &gone {
                if !seen.chunks(SEEN_BYTES).any(|known| known == short) {
                    seen.extend(short);
                }
            }
            if seen.len() > before {
                self.store.save_seen(&shard, &seen).await?;
            }
            for (revision, _) in gone {
                self.store.remove_base(&revision).await?;
            }
        }
        Ok(())
    }

    /// Whether this device had the text of `revision` once.
    async fn had(&self, revision: &str) -> Result<bool, SyncError> {
        if self.store.load_base(revision).await?.is_some() {
            return Ok(true);
        }
        let Some((shard, short)) = seen_as(revision) else {
            return Ok(false);
        };
        let seen = self.store.load_seen(&shard).await?;
        Ok(seen.chunks(SEEN_BYTES).any(|known| known == short))
    }

    async fn rounds(
        &self,
        state: &mut SyncState,
        guard: &dyn HistoryGuard,
    ) -> Result<Report, SyncError> {
        let mut report = Report::default();
        let rules = self.rules().await;
        for _ in 0..MAX_ROUNDS {
            if let Some(pending) = state.pending.clone() {
                self.send(state, pending, &mut report, guard).await?;
            }
            self.pull(state, &mut report, &rules, guard).await?;
            self.publish_shared(state).await;
            let changes = self.scan(state, &mut report, &rules).await?;
            // As that listing left them out, before anything else happens.
            let left_out = self.left_out_now().await?;
            if !left_out.is_subset(&state.left_out) {
                state.left_out.extend(left_out);
                self.store.save(state).await?;
            }
            if changes.is_empty() {
                report.converged = true;
                return Ok(report);
            }
            // The server rejects two versions of one file in a push, so a
            // file the scan produced twice goes out one change at a time;
            // everything else batches (B4). A create names a fresh file id
            // in `prepare_one`, so creates can never collide.
            let mut by_file: BTreeMap<FileId, Vec<Change>> = BTreeMap::new();
            let mut creates: Vec<Change> = Vec::new();
            for change in changes {
                match change.file_id() {
                    Some(id) => by_file.entry(id).or_default().push(change),
                    None => creates.push(change),
                }
            }
            let mut batches: Vec<Vec<Change>> = Vec::new();
            let mut pool: Vec<Change> = creates;
            for mine in by_file.into_values() {
                if mine.len() > 1 {
                    batches.extend(mine.into_iter().map(|change| vec![change]));
                } else {
                    pool.extend(mine);
                }
            }
            batches.extend(pool.chunks(PUSH_BATCH).map(|chunk| chunk.to_vec()));
            for batch in batches {
                // All of them changed since they were listed: the next scan
                // sees them as they are.
                let Some(pending) = self.prepare_batch(batch).await? else {
                    continue;
                };
                state.pending = Some(pending.clone());
                self.store.save(state).await?;
                if !self.send(state, pending, &mut report, guard).await? {
                    // Lost a compare-and-swap: pull and merge first.
                    break;
                }
            }
            self.publish_shared(state).await;
        }
        Ok(report)
    }

    /// Sends the pending push. Returns false when a parent was no longer the
    /// head; the push is dropped and the next pull merges.
    async fn send(
        &self,
        state: &mut SyncState,
        pending: Pending,
        report: &mut Report,
        guard: &dyn HistoryGuard,
    ) -> Result<bool, SyncError> {
        let blobs: Vec<(BlobId, KeyEpoch)> = pending
            .push
            .versions
            .iter()
            .flat_map(|version| match &version.content {
                Content::Chunks { blobs } => blobs
                    .iter()
                    .map(|blob| (*blob, version.key_epoch))
                    .collect::<Vec<_>>(),
                _ => Vec::new(),
            })
            .collect();
        for (blob, epoch) in self.transport.missing_blobs(&blobs).await? {
            let bytes = self.store.load_outgoing(blob).await?;
            self.transport.put_blob(blob, epoch, &bytes).await?;
        }
        let accepted = match self.transport.push(&pending.push).await? {
            PushResult::Accepted { seqs } => {
                for ((version, (path, revision)), seq) in
                    pending.push.versions.iter().zip(&pending.records).zip(seqs)
                {
                    state.advance(seq, version.version_id);
                    let previous = state.files.get(&version.file_id).cloned();
                    let created = previous.as_ref().map_or(seq, |f| f.created);
                    let deleted = version.content == Content::Tombstone;
                    // The resolution marker has served its purpose once
                    // this push lands; a later genuine conflict must pend.
                    if state.resolved.get(&version.file_id) == Some(revision) {
                        state.resolved.remove(&version.file_id);
                    }
                    // A push carrying neither recorded side supersedes the
                    // record (a large file shrunk back under the limit and
                    // edited on top of the shown head): the sides no longer
                    // pend against each other. A push carrying the other
                    // side is a resolution: the record is answered and the
                    // shown side stays as the parent version in history.
                    let superseded = matches!(
                        state.conflicts.get(&version.file_id),
                        Some(record) if revision != &record.shown_revision
                            && revision != &record.other_revision
                    );
                    let answered = matches!(
                        state.conflicts.get(&version.file_id),
                        Some(record) if revision == &record.other_revision
                    );
                    if superseded || answered {
                        if let Some(record) = state.conflicts.get(&version.file_id).cloned() {
                            let _ = record;
                        }
                        state.settle(&version.file_id);
                    }
                    // A lazy rename has no bytes of its own: keep its
                    // unmaterialized state and content reference, otherwise
                    // the next scan would mistake the absent replica file for
                    // a delete.
                    let materialized = previous.as_ref().is_none_or(|f| f.materialized);
                    state.files.insert(
                        version.file_id,
                        FileState {
                            path: path.clone(),
                            version: version.version_id,
                            revision: revision.clone(),
                            created,
                            deleted,
                            pushed: true,
                            materialized,
                            size: previous.as_ref().map_or(0, |f| f.size),
                            content: if deleted || materialized {
                                None
                            } else {
                                previous.and_then(|f| f.content)
                            },
                            revive: false,
                        },
                    );
                }
                report.pushed += pending.push.versions.len();
                true
            }
            PushResult::Conflict { .. } => false,
            PushResult::MissingBlobs { blobs } => {
                return Err(SyncError::Transport(format!(
                    "server still lacks {} blobs after upload",
                    blobs.len()
                )));
            }
            PushResult::Invalid { reason } => return Err(SyncError::Invalid(reason)),
        };
        if accepted {
            self.attest_push(state, &pending, guard).await?;
        }
        state.pending = None;
        self.store.save(state).await?;
        self.store.clear_outgoing().await?;
        Ok(accepted)
    }

    /// After an accepted push, attests the server's current head set with a
    /// signed checkpoint. The pin rises only once the server stored it.
    async fn attest_push(
        &self,
        state: &mut SyncState,
        pending: &Pending,
        guard: &dyn HistoryGuard,
    ) -> Result<(), SyncError> {
        let heads = self.transport.heads().await?;
        // Attest only what this device actually knows. Signing arbitrary
        // wire heads would let a relay make a member pin a history it
        // never verified.
        let known: BTreeSet<VersionId> = state
            .files
            .values()
            .map(|file| file.version)
            .chain(
                pending
                    .push
                    .versions
                    .iter()
                    .map(|version| version.version_id),
            )
            .collect();
        if heads
            .heads
            .iter()
            .any(|head| !known.contains(&head.version.version_id))
        {
            return Ok(());
        }
        let digest = chain::heads_digest_of(self.vault, &heads);
        let Some(checkpoint) = guard.sign(
            self.vault,
            heads.sequence,
            &digest,
            self.keys.current_epoch(),
        ) else {
            return Ok(());
        };
        let pin = state.history_checkpoint.clone();
        guard.check_served(self.vault, pin.as_ref(), std::slice::from_ref(&checkpoint))?;
        self.transport.publish_checkpoint(&checkpoint).await?;
        state.history_checkpoint = Some(checkpoint);
        Ok(())
    }

    /// The gate every pull passes before a single remote version is applied.
    /// A refusal leaves the replica and the applied sequence untouched.
    async fn check_history(
        &self,
        state: &mut SyncState,
        guard: &dyn HistoryGuard,
    ) -> Result<(), SyncError> {
        // The signed checkpoints first: when another device saves in between,
        // the list is newer than they are, never older. The other way round an
        // honest server looked as if it held versions back.
        let served = self.transport.checkpoints().await?;
        let heads = self.transport.heads().await?;
        let listing = HistoryListing {
            vault: self.vault,
            sequence: heads.sequence,
            head_digest: chain::heads_digest_of(self.vault, &heads),
            epoch: self.keys.current_epoch(),
        };
        let pin = state.history_checkpoint.clone();
        if let Err(error) = guard.check_served(self.vault, pin.as_ref(), &served) {
            let offered = served
                .iter()
                .map(|checkpoint| checkpoint.sequence)
                .max()
                .unwrap_or(0);
            return Err(restore_error(error, pin.as_ref(), offered));
        }
        if let Err(error) = guard.check_listing(self.vault, &listing, &served, pin.as_ref()) {
            // The same versions, but signed under another key epoch: the vault's
            // key was changed, and no version was saved under the new one yet.
            let mut signed = served
                .iter()
                .chain(pin.iter())
                .filter(|checkpoint| checkpoint.sequence == listing.sequence);
            if error != SyncError::Untrusted("history_mismatch".into())
                || signed
                    .clone()
                    .any(|checkpoint| checkpoint.head_digest != listing.head_digest)
            {
                return Err(restore_error(error, pin.as_ref(), listing.sequence));
            }
            // Under an epoch this device does not have, the signer is ahead:
            // nothing is applied or sent, and the next round fetches the keys
            // again. Under one it has and left behind, the signer is behind,
            // and there is nothing to wait for.
            if signed.any(|checkpoint| self.keys.get(checkpoint.epoch).is_none()) {
                return Err(SyncError::Transport(
                    "the vault's key is being changed; trying again".into(),
                ));
            }
        }
        for checkpoint in served {
            if state
                .history_checkpoint
                .as_ref()
                .is_none_or(|pinned| checkpoint.sequence > pinned.sequence)
            {
                state.history_checkpoint = Some(checkpoint);
            }
        }
        self.store.save(state).await?;
        Ok(())
    }

    /// An explicit user confirmation of a restored server: record the old
    /// and new sequence in sync state, re-base the pin on the offered
    /// checkpoints, and let the next round push local versions back. This
    /// never reads, writes, or deletes a note in the replica.
    pub async fn confirm_restore(
        &self,
        notice: &RestoreNotice,
        guard: &dyn HistoryGuard,
    ) -> Result<RestoreDecision, SyncError> {
        confirm_restore(self.vault, self.transport, self.store, notice, guard).await
    }

    async fn pull(
        &self,
        state: &mut SyncState,
        report: &mut Report,
        rules: &SyncRules,
        guard: &dyn HistoryGuard,
    ) -> Result<(), SyncError> {
        self.check_history(state, guard).await?;
        self.refresh_shared(state).await;
        let listed = self.local_revisions(rules).await?;
        let left_out = self.left_out_now().await?;
        let there: BTreeSet<String> = listed.keys().map(|path| path_key(path)).collect();
        let known: BTreeSet<String> = state.files.values().map(|f| path_key(&f.path)).collect();
        // Saved before anything else: a later round must know that they were.
        if !left_out.is_subset(&state.left_out) {
            state.left_out.extend(left_out.iter().cloned());
            self.store.save(state).await?;
        }
        // Those that sync again meet what the others wrote meanwhile. The
        // shorter list is saved once they have.
        let (mut back, waiting): (BTreeSet<String>, BTreeSet<String>) =
            std::mem::take(&mut state.left_out)
                .into_iter()
                .partition(|key| {
                    !left_out.contains(key) && (there.contains(key) || !known.contains(key))
                });
        // No rule keeps any of them here now: those that are not in the folder
        // either come back.
        let released = if rules.looks_inside() {
            BTreeSet::new()
        } else {
            // Unless this listing still kept it: the rule may have come since.
            waiting.difference(&left_out).cloned().collect()
        };
        state.left_out = waiting;
        state.left_out.retain(|key| !released.contains(key));
        let hides = self.replica.hides().await?;
        if hides || !released.is_empty() {
            let left_out = &state.left_out;
            let oversized = self.replica.oversized().await?;
            let oversized: BTreeSet<String> = oversized.iter().map(|p| path_key(p)).collect();
            state.files.retain(|_, file| {
                let key = path_key(&file.path);
                let stays = file.deleted
                    || !file.materialized
                    || there.contains(&key)
                    || left_out.contains(&key)
                    || oversized.contains(&key)
                    || !syncable(&file.path, rules)
                    || !(hides || released.contains(&key));
                if !stays {
                    back.insert(key);
                }
                stays
            });
        }
        let mut local = LocalView::new(listed);
        if state.restore_rewind {
            state.restore_rewind = false;
            self.rewind(state, report, &mut local, rules).await?;
            self.store.save(state).await?;
        } else if !back.is_empty() {
            self.catch_up(state, &back, report, &mut local, rules)
                .await?;
            self.store.save(state).await?;
        }
        if hides {
            self.replica.stop_hiding().await?;
        }
        let fresh = state.applied == 0 && state.files.is_empty();
        if state.applied == 0 && state.files.is_empty() {
            // A new device starts from the heads, not the whole history.
            let heads = self.transport.heads().await?;
            for head in &heads.heads {
                self.apply(state, head, report, &mut local, rules).await?;
            }
            self.applied_heads(state, &heads);
            self.settle(state, report, &mut local).await?;
            self.store.save(state).await?;
        }
        loop {
            let page = self
                .transport
                .changes(state.applied, state.checkpoint)
                .await?;
            if page.rewound {
                if report.rewound {
                    return Err(SyncError::Invalid(
                        "the server's history changed again while rebuilding".into(),
                    ));
                }
                self.rewind(state, report, &mut local, rules).await?;
                continue;
            }
            for sequenced in &page.versions {
                // The gate only covers the checked heads. A change feed
                // replaying versions this device already applied is a
                // rollback even when the heads look current; refuse it
                // before a single byte is written to the replica.
                if !fresh && !page.rewound && sequenced.seq <= state.applied {
                    return Err(restore_error(
                        SyncError::Untrusted("history_rollback".into()),
                        state.history_checkpoint.as_ref(),
                        page.sequence,
                    ));
                }
                self.apply(state, sequenced, report, &mut local, rules)
                    .await?;
                state.applied = sequenced.seq;
                state.advance(sequenced.seq, sequenced.version.version_id);
            }
            if !page.versions.is_empty() {
                self.settle(state, report, &mut local).await?;
                self.store.save(state).await?;
            }
            if !page.more {
                self.refresh_shared(state).await;
                return Ok(());
            }
        }
    }

    async fn chunks(&self, version: &Version, blobs: &[BlobId]) -> Result<Vec<u8>, SyncError> {
        let mut sealed = Vec::with_capacity(blobs.len());
        for blob in blobs {
            sealed.push(self.transport.get_blob(*blob, version.key_epoch).await?);
        }
        Ok(open_content(self.keys, self.vault, version, &sealed)?)
    }

    /// The newest version is always a head, so the heads name the version
    /// at their sequence.
    fn applied_heads(&self, state: &mut SyncState, heads: &Heads) {
        state.applied = heads.sequence;
        state.checkpoint = heads
            .heads
            .iter()
            .find(|head| head.seq == heads.sequence)
            .map(|head| (head.seq, head.version.version_id));
    }

    /// Applies what others wrote to the files at `back` while this device
    /// passed over them. Nothing was lost on the server, as [`Self::rewind`]
    /// has to assume, so each head is news like any other. What came after
    /// the last round is left to the change feed.
    async fn catch_up(
        &self,
        state: &mut SyncState,
        back: &BTreeSet<String>,
        report: &mut Report,
        local: &mut LocalView,
        rules: &SyncRules,
    ) -> Result<(), SyncError> {
        let heads = self.transport.heads().await?;
        let applied = state.applied;
        for head in heads.heads.iter().filter(|head| head.seq <= applied) {
            let known = state.files.get(&head.version.file_id);
            if known.is_some_and(|file| file.version == head.version.version_id) {
                continue;
            }
            let waited = known.is_some_and(|file| back.contains(&path_key(&file.path))) || {
                let metadata = open_metadata(self.keys, self.vault, &head.version)?;
                back.contains(&path_key(&metadata.path))
            };
            if waited {
                self.apply(state, head, report, local, rules).await?;
            }
        }
        self.settle(state, report, local).await
    }

    /// The server lost versions this device had applied or pushed. Every
    /// file the server still has is set back to its head there, keeping the
    /// local bytes, so the next scan pushes whatever the server lacks as an
    /// edit of that head; files the server never kept become new files
    /// again. Nothing local is written or lost.
    async fn rewind(
        &self,
        state: &mut SyncState,
        report: &mut Report,
        local: &mut LocalView,
        rules: &SyncRules,
    ) -> Result<(), SyncError> {
        report.rewound = true;
        state.pending = None;
        self.store.clear_outgoing().await?;
        let heads = self.transport.heads().await?;
        let mut unknown = Vec::new();
        let mut remote = Vec::new();
        let mut kept = BTreeSet::new();
        for head in &heads.heads {
            let version = &head.version;
            let Some(file) = state.files.get_mut(&version.file_id) else {
                unknown.push(head);
                continue;
            };
            kept.insert(version.file_id);
            let left_out = state.left_out.contains(&path_key(&file.path));
            if file.version == version.version_id {
                continue;
            }
            let metadata = open_metadata(self.keys, self.vault, version)?;
            // A head whose bytes this device has synced before is an older
            // state of the note: the server lost what came after, so the
            // local bytes go back as an edit of it. Anything else is news
            // from another device and is applied like any remote version.
            let seen =
                version.content != Content::Tombstone && self.had(&metadata.revision).await?;
            if !seen {
                // One that is left out here takes it once it syncs again.
                if !left_out {
                    remote.push(head);
                }
                continue;
            }
            // It is the base of the next merge again.
            if file.materialized && self.store.load_base(&metadata.revision).await?.is_none() {
                let bytes = self.content(head, &metadata).await?;
                self.store.save_base(&metadata.revision, &bytes).await?;
            }
            // Keep the local path when the local bytes differ (the edit then
            // carries the path); take the server's path when they match, so
            // a later local rename is found as a rename.
            let local_revision = local.get(&file.path);
            let differs = local_revision.is_some_and(|ours| *ours != metadata.revision);
            let path = if left_out || differs {
                file.path.clone()
            } else {
                metadata.path.clone()
            };
            *file = FileState {
                path,
                version: version.version_id,
                revision: metadata.revision,
                created: head.file_created,
                deleted: false,
                pushed: false,
                materialized: file.materialized,
                size: metadata.size,
                content: file.content.clone(),
                revive: false,
            };
        }
        // Files the server lost. Another device may have sent the same note
        // again as a new file; it is then merged with the bytes this device
        // last synced as the base, as if it were the same file.
        let mut lost: BTreeMap<String, FileState> = BTreeMap::new();
        state.files.retain(|id, file| {
            if !kept.contains(id) && !file.deleted {
                lost.insert(path_key(&file.path), file.clone());
            }
            kept.contains(id)
        });
        for head in remote {
            let file = state.files[&head.version.file_id].clone();
            if file.pushed && !file.deleted && local.get(&file.path) == Some(&file.revision) {
                // This device's own accepted bytes, which the server lost,
                // and a newer version from elsewhere that may not contain
                // them: keep them in history and pend a record; the remote
                // head is shown. Nothing is dropped and no copy is written.
                let bytes = self.replica.read(&file.path).await?;
                self.store.save_base(&file.revision, &bytes).await?;
                let binary = pkm_core::is_binary_content(&file.path, &bytes);
                let shown_revision = open_metadata(self.keys, self.vault, &head.version)
                    .map(|metadata| metadata.revision)
                    .unwrap_or_default();
                state.pend(
                    head.version.file_id,
                    PendingRecord {
                        path: file.path.clone(),
                        base_revision: None,
                        shown_revision,
                        other_revision: file.revision.clone(),
                        kind: if binary {
                            "binary_or_kind".to_owned()
                        } else {
                            "no_base".to_owned()
                        },
                        ranges: Vec::new(),
                        heads: vec![head.version.version_id.to_string()],
                        binary,
                    },
                );
                report
                    .conflicts
                    .push((file.path.clone(), "no_base".to_owned()));
            }
            self.apply(state, head, report, local, rules).await?;
        }
        for head in unknown {
            let metadata = open_metadata(self.keys, self.vault, &head.version)?;
            if let Some(old) = lost.remove(&path_key(&metadata.path)) {
                state.files.insert(
                    head.version.file_id,
                    FileState {
                        created: head.file_created,
                        ..old
                    },
                );
            }
            self.apply(state, head, report, local, rules).await?;
        }
        self.applied_heads(state, &heads);
        self.settle(state, report, local).await?;
        self.store.save(state).await
    }

    async fn content(
        &self,
        sequenced: &Sequenced,
        metadata: &Metadata,
    ) -> Result<Vec<u8>, SyncError> {
        let version = &sequenced.version;
        let bytes = match (&version.content, &sequenced.source) {
            (Content::Chunks { blobs }, _) => self.chunks(version, blobs).await?,
            (Content::Inherit, source) => match self.store.load_base(&metadata.revision).await? {
                Some(bytes) => bytes,
                None => {
                    let source = source.as_ref().ok_or_else(|| {
                        SyncError::State("the inherited content is not known".into())
                    })?;
                    let from = Version {
                        version_id: source.version_id,
                        key_epoch: source.key_epoch,
                        content: Content::Chunks {
                            blobs: source.blobs.clone(),
                        },
                        ..version.clone()
                    };
                    self.chunks(&from, &source.blobs).await?
                }
            },
            (Content::Tombstone, _) => return Ok(Vec::new()),
        };
        if revision_of(&bytes) != metadata.revision {
            return Err(SyncError::Envelope(
                "content does not match its revision".into(),
            ));
        }
        Ok(bytes)
    }

    /// Fetches a lazy attachment's stored bytes, checks them against the
    /// revision, writes them into the replica, and marks the file materialized.
    pub async fn materialize(&self, path: &str) -> Result<bool, SyncError> {
        let mut state = self.store.load().await?.unwrap_or_default();
        let Some((id, file)) = state
            .files
            .iter()
            .find(|(_, file)| !file.deleted && file.path == path)
            .map(|(id, file)| (*id, file.clone()))
        else {
            return Err(SyncError::State(
                "the lazy file is not in the sync state".into(),
            ));
        };
        if file.materialized {
            return Ok(true);
        }
        let rules = self.rules().await;
        let local = self.local_revisions(&rules).await?;
        if let Some(current) = local.get(path) {
            if *current == file.revision {
                if let Some(file) = state.files.get_mut(&id) {
                    file.materialized = true;
                    file.content = None;
                }
                self.store.save(&state).await?;
                return Ok(true);
            }
            return Err(SyncError::State(format!(
                "{path} already has different local bytes"
            )));
        }
        let content = file
            .content
            .clone()
            .ok_or_else(|| SyncError::State("a lazy file has no content reference".into()))?;
        let bytes = match content {
            LazyContent::Chunks { blobs, key_epoch } => {
                let version = Version {
                    version_id: file.version,
                    file_id: id,
                    key_epoch,
                    parent: None,
                    group: None,
                    content: Content::Chunks {
                        blobs: blobs.clone(),
                    },
                    metadata: String::new(),
                };
                self.chunks(&version, &blobs).await?
            }
            LazyContent::Inherit { source } => {
                let version = Version {
                    version_id: source.version_id,
                    file_id: id,
                    key_epoch: source.key_epoch,
                    parent: None,
                    group: None,
                    content: Content::Chunks {
                        blobs: source.blobs.clone(),
                    },
                    metadata: String::new(),
                };
                self.chunks(&version, &source.blobs).await?
            }
        };
        if revision_of(&bytes) != file.revision {
            return Err(SyncError::Envelope(
                "the lazy content does not match its revision".into(),
            ));
        }
        self.replica.write(path, &bytes, None).await?;
        if let Some(file) = state.files.get_mut(&id) {
            file.materialized = true;
            file.content = None;
        }
        self.store.save(&state).await?;
        Ok(true)
    }

    /// Queues a delete of an unopened lazy file without fetching its bytes.
    pub async fn delete_lazy(&self, path: &str) -> Result<bool, SyncError> {
        let mut state = self.store.load().await?.unwrap_or_default();
        let Some((id, file)) = state
            .files
            .iter()
            .find(|(_, file)| !file.deleted && file.path == path)
            .map(|(id, file)| (*id, file.clone()))
        else {
            return Err(SyncError::State(
                "the lazy file is not in the sync state".into(),
            ));
        };
        if file.materialized {
            return Ok(false);
        }
        let pending = self
            .prepare_batch(vec![Change::Delete {
                file: id,
                parent: file.version,
                path: file.path.clone(),
                revision: file.revision.clone(),
            }])
            .await?;
        state.pending = pending;
        if let Some(file) = state.files.get_mut(&id) {
            file.deleted = true;
        }
        self.store.save(&state).await?;
        Ok(true)
    }

    /// Queues a rename of an unopened lazy file without fetching its bytes.
    pub async fn rename_lazy(&self, from: &str, to: &str) -> Result<bool, SyncError> {
        let mut state = self.store.load().await?.unwrap_or_default();
        let Some((id, file)) = state
            .files
            .iter()
            .find(|(_, file)| !file.deleted && file.path == from)
            .map(|(id, file)| (*id, file.clone()))
        else {
            return Err(SyncError::State(
                "the lazy file is not in the sync state".into(),
            ));
        };
        if file.materialized {
            return Ok(false);
        }
        let pending = self
            .prepare_batch(vec![Change::Rename {
                file: id,
                parent: file.version,
                to: to.to_owned(),
                revision: file.revision.clone(),
            }])
            .await?;
        state.pending = pending;
        self.store.save(&state).await?;
        Ok(true)
    }

    /// Applies one remote version to the replica, merging into a local edit.
    /// A conditional write can lose to an external edit; then the replica is
    /// listed again and the version is decided from the fresh view, as if the
    /// edit had been there when the pull started.
    async fn apply(
        &self,
        state: &mut SyncState,
        sequenced: &Sequenced,
        report: &mut Report,
        local: &mut LocalView,
        rules: &SyncRules,
    ) -> Result<(), SyncError> {
        let files_before = state.files.clone();
        let conflicts_before = state.conflicts.clone();
        let report_before = report.clone();
        match self
            .apply_once(state, sequenced, report, local, rules)
            .await
        {
            Err(SyncError::Replica(_)) => {
                state.files = files_before;
                state.conflicts = conflicts_before;
                *report = report_before;
                *local = LocalView::new(self.local_revisions(rules).await?);
                self.apply_once(state, sequenced, report, local, rules)
                    .await
            }
            result => result,
        }
    }

    /// The content reference a lazy attachment needs for a later open.
    fn lazy_content(sequenced: &Sequenced) -> Option<LazyContent> {
        match &sequenced.version.content {
            Content::Chunks { blobs } => Some(LazyContent::Chunks {
                blobs: blobs.clone(),
                key_epoch: sequenced.version.key_epoch,
            }),
            Content::Inherit => sequenced
                .source
                .clone()
                .map(|source| LazyContent::Inherit { source }),
            Content::Tombstone => None,
        }
    }

    async fn apply_once(
        &self,
        state: &mut SyncState,
        sequenced: &Sequenced,
        report: &mut Report,
        local: &mut LocalView,
        rules: &SyncRules,
    ) -> Result<(), SyncError> {
        let version = &sequenced.version;
        let known = state.files.get(&version.file_id).cloned();
        if known
            .as_ref()
            .is_some_and(|file| file.version == version.version_id)
        {
            return Ok(()); // Our own push, coming back.
        }
        let metadata = open_metadata(self.keys, self.vault, version)?;
        if !syncable(&metadata.path, rules) {
            // A hidden path, pushed by an older device that carried them:
            // this device keeps its own hidden files and ignores it.
            return Ok(());
        }
        // Left out here: it stays as it last synced, and when it syncs again
        // the heads are gone through anew (`pull`).
        let here = known.as_ref().map(|file| path_key(&file.path));
        if let Some(key) = &here
            && state.left_out.contains(key)
        {
            return Ok(());
        }
        if state.left_out.contains(&path_key(&metadata.path)) {
            // The file it would take the name from waits with it.
            state.left_out.extend(here);
            return Ok(());
        }
        let deleted = version.content == Content::Tombstone;
        // Set by the known-file branch when the recorded path after this
        // version differs from the metadata path (a winning local rename).
        let mut state_path_override: Option<String> = None;
        // Set when the local file survives an incoming tombstone (an edit
        // or an unpushed rename beat the delete, SSS-02). The state tail
        // then keeps the file alive under the tombstone head so the next
        // scan re-asserts it (rename or edit) instead of dropping it.
        let mut delete_survived = false;
        // Set by the known-file branch when a local winning path differs
        // from the incoming metadata path and still has to be pushed.
        let mut path_reassert = false;
        // Web server mode does not download attachments until they are opened.
        // Keep the head's content reference in the state, and leave the replica
        // without a file; `scan` knows that is not a delete.
        if !deleted && self.lazy.is_some_and(|lazy| lazy(&metadata)) {
            let known_lazy = known
                .as_ref()
                .is_some_and(|file| !file.deleted && !file.materialized);
            let new_file = known.as_ref().is_none_or(|file| file.deleted);
            let absent = known.as_ref().map_or_else(
                || local.occupant(&path_key(&metadata.path)).is_none(),
                |file| local.get(&file.path).is_none() && local.get(&metadata.path).is_none(),
            );
            if let (true, true, Some(content)) = (
                known_lazy || new_file,
                absent,
                Self::lazy_content(sequenced),
            ) {
                report.pulled += 1;
                state.files.insert(
                    version.file_id,
                    FileState {
                        path: metadata.path,
                        version: version.version_id,
                        revision: metadata.revision,
                        created: sequenced.file_created,
                        deleted: false,
                        pushed: false,
                        materialized: false,
                        size: metadata.size,
                        content: Some(content),
                        revive: false,
                    },
                );
                return Ok(());
            }
        }
        let theirs = self.content(sequenced, &metadata).await?;
        report.pulled += 1;

        match known.filter(|file| !file.deleted) {
            None => {
                let key = path_key(&metadata.path);
                let occupant = local.occupant(&key);
                let tracked = occupant.as_ref().is_some_and(|(path, _)| {
                    state.files.values().any(|file| {
                        !file.deleted && path_key(&file.path) == key && file.path == *path
                    })
                });
                let same = occupant.as_ref().is_some_and(|(path, current)| {
                    *path == metadata.path && *current == metadata.revision
                });
                if !deleted && !tracked && !same {
                    // An untracked local file in the way keeps its bytes
                    // under a free name; the next scan pushes it. Its bytes
                    // also enter the bases store now: the scan's rename
                    // attribution may be ambiguous later (several missing
                    // files), and a create-push would seal new bytes
                    // without them; the bases entry is what makes the
                    // recreate visible to history even then.
                    if let Some((ref path, ref current)) = occupant {
                        if let Ok(bytes) = self.replica.read(path).await
                            && revision_of(&bytes) == *current
                        {
                            let _ = self.store.save_base(current, &bytes).await;
                            state.remember(&version.file_id, current.clone());
                        }
                        let aside = free_numbered(path, &local.taken());
                        self.replica.rename(path, &aside, current).await?;
                        local.renamed(path, &aside);
                    }
                    self.write_new(
                        state,
                        version.file_id,
                        &metadata.path,
                        &theirs,
                        local,
                        report,
                    )
                    .await?;
                }
                // A tracked file in the way is a path collision: `settle`
                // decides who keeps the path once the base is saved. Keep
                // the occupant's bytes in the bases store regardless, so a
                // recreate is never silently dropped (see above).
                if let Some((path, current)) = &occupant
                    && *current != metadata.revision
                    && let Ok(bytes) = self.replica.read(path).await
                    && revision_of(&bytes) == *current
                {
                    let _ = self.store.save_base(current, &bytes).await;
                    state.remember(&version.file_id, current.clone());
                }
            }
            Some(file) => {
                let current = local.get(&file.path).cloned();
                // A local rename that has not been pushed yet (its push lost
                // the compare-and-swap, or the pull runs first): the synced
                // bytes sit at another path. The scan finds renames the same
                // way, so a pull must look there too, or the incoming version
                // would be written at the old path next to the renamed file
                // and the next scan would split one file into two.
                let in_flight = if current.is_none() {
                    let claimed: BTreeSet<&str> = state
                        .files
                        .values()
                        .filter(|f| !f.deleted && f.path != file.path)
                        .map(|f| f.path.as_str())
                        .collect();
                    local
                        .revisions
                        .iter()
                        .find(|(path, revision)| {
                            **revision == file.revision
                                && path.as_str() != file.path
                                && !claimed.contains(path.as_str())
                        })
                        .map(|(path, _)| path.clone())
                } else {
                    None
                };
                // Rename+edit on this device: the moved file's bytes changed
                // too, so no revision matches. When exactly one unclaimed
                // local file exists and it merges cleanly over the base
                // with the incoming version, it is the moved file — the
                // trial merge is what keeps a brand-new note the user just
                // created from being mistaken for it.
                let in_flight = match in_flight {
                    Some(found) => Some(found),
                    // Only against an incoming version: against an incoming
                    // pure rename the revision search above is the whole
                    // rule (a merely deleted file plus one new note must
                    // never be read as a move). Against an incoming
                    // rename+edit the same trial merge attributes a
                    // moved+edited local file (SSS-04); a brand-new note
                    // still fails the clean-merge test whenever the
                    // incoming edit overlaps it, and the single-candidate
                    // rule keeps the attribution unambiguous.
                    None if current.is_none() && !deleted => {
                        let claimed: BTreeSet<&str> = state
                            .files
                            .values()
                            .filter(|f| !f.deleted && f.path != file.path)
                            .map(|f| f.path.as_str())
                            .collect();
                        let candidates: Vec<&String> = local
                            .revisions
                            .keys()
                            .filter(|path| {
                                path.as_str() != file.path && !claimed.contains(path.as_str())
                            })
                            .collect();
                        match candidates.as_slice() {
                            [only] => {
                                let candidate = self.replica.read(only).await.ok();
                                let base =
                                    self.store.load_base(&file.revision).await.ok().flatten();
                                let clean = match (&candidate, &base) {
                                    (Some(bytes), Some(base_bytes)) => {
                                        let binary = pkm_core::is_binary_content(only, bytes)
                                            || pkm_core::is_binary_content(only, &theirs)
                                            || pkm_core::is_binary_content(only, base_bytes);
                                        match (
                                            std::str::from_utf8(base_bytes),
                                            std::str::from_utf8(bytes),
                                            std::str::from_utf8(&theirs),
                                        ) {
                                            (Ok(b), Ok(o), Ok(t)) if !binary => {
                                                matches!(
                                                    pkm_core::hearth::merge3_for_path(
                                                        only, b, o, t
                                                    ),
                                                    Merge::Clean(_)
                                                )
                                            }
                                            _ => false,
                                        }
                                    }
                                    _ => false,
                                };
                                if clean { Some((*only).clone()) } else { None }
                            }
                            _ => None,
                        }
                    }
                    None => None,
                };
                let at = in_flight.clone().unwrap_or_else(|| file.path.clone());
                let current = current.or_else(|| local.get(&at).cloned());
                let edited = current.as_ref() != Some(&file.revision);
                // Where the state records the file after this version. The
                // remote metadata path wins, except when this device's own
                // rename beats the incoming one (below): then the local name
                // is recorded and the scan pushes it under the new head.
                let mut final_path = metadata.path.clone();
                if deleted {
                    if let Some(current) = &current {
                        if edited || in_flight.is_some() {
                            // An edit concurrent with a delete wins: the file
                            // stays at its path (the next scan pushes it as a
                            // new version); the delete stays in history. A
                            // local rename that has not landed yet wins the
                            // same way (SSS-02): record the file at its OLD
                            // path so the scan finds it missing there and
                            // re-asserts the rename under the tombstone head
                            // (recording the new path with the tombstone's
                            // revision would look already-synced and the
                            // rename would never be pushed).
                            delete_survived = true;
                            state_path_override = Some(file.path.clone());
                        } else {
                            self.replica.delete(&at, current).await?;
                            local.removed(&at);
                        }
                    }
                } else {
                    // A path a large local file holds is never written over
                    // and never merged into: the incoming version pends as a
                    // record (see `pend_oversized`) and the state tail below
                    // still advances to the remote head.
                    let oversized = self.replica.oversized().await?;
                    let blocked = oversized.iter().any(|large| {
                        path_key(large) == path_key(&at)
                            || path_key(large) == path_key(&metadata.path)
                    });
                    // A different live file already claims the incoming
                    // target path (a remote rename onto a claimed path,
                    // SSS-08): renaming or writing onto it would fail in
                    // the vault and wedge every later round on the same
                    // version. Resolve the collision here, with the same
                    // deterministic rule `settle` uses: when this file
                    // loses, its (merged) bytes land at the sibling name
                    // and the state records that path; when the occupant
                    // loses, its replica file moves aside to the sibling
                    // first and the version applies normally below. A pure
                    // rename-versus-rename (device-name rule) keeps its
                    // own branch and is not pre-empted here.
                    let pure_rename_race = in_flight.is_some()
                        && metadata.path != at
                        && metadata.revision == file.revision;
                    let occupant = if metadata.path != at {
                        local.occupant(&path_key(&metadata.path))
                    } else {
                        None
                    };
                    let occupant_tracked = occupant.as_ref().is_some_and(|(path, _)| {
                        state.files.iter().any(|(other_id, other)| {
                            *other_id != version.file_id
                                && !other.deleted
                                && path_key(&other.path) == path_key(path)
                        })
                    });
                    let target_claimed =
                        !pure_rename_race && metadata.path != at && occupant_tracked;
                    let mut handled_collision = false;
                    if target_claimed && !blocked {
                        let placed: Vec<Placed> = state
                            .files
                            .iter()
                            .filter(|(_, f)| !f.deleted)
                            .map(|(id, f)| Placed {
                                file: *id,
                                path: if *id == version.file_id {
                                    metadata.path.clone()
                                } else {
                                    f.path.clone()
                                },
                                created: f.created,
                            })
                            .collect();
                        let moves = resolve_collisions(&placed);
                        if let Some(sibling0) = moves.get(&version.file_id).cloned() {
                            // resolve_collisions only sees state paths. A
                            // replica may already hold files at the
                            // deterministic sibling (crash residue or an
                            // earlier copy), so pick the first name free
                            // in the replica listing; EEXIST here wedges
                            // every later round (SSS-11).
                            let sibling = free_numbered(
                                if sibling0 == at { &sibling0 } else { &at },
                                &local.taken(),
                            );
                            // This file loses the path: land its bytes at
                            // the sibling and record that path. The tail
                            // below still saves the incoming base.
                            if edited && let Some(cur) = &current {
                                self.merge_into(
                                    state,
                                    version.file_id,
                                    &file,
                                    &at,
                                    cur,
                                    &theirs,
                                    report,
                                    local,
                                )
                                .await?;
                            } else if current.is_none() {
                                self.write_new(state, version.file_id, &at, &theirs, local, report)
                                    .await?;
                            } else if current.as_deref() != Some(metadata.revision.as_str())
                                && let Some(cur) = &current
                            {
                                self.replica.write(&at, &theirs, Some(cur)).await?;
                                local.wrote(&at, &theirs);
                            }
                            if let Some(rev) = local.get(&at).cloned() {
                                self.replica.rename(&at, &sibling, &rev).await?;
                                local.renamed(&at, &sibling);
                            }
                            if let Some(record) = state.conflicts.get_mut(&version.file_id)
                                && record.path == at
                            {
                                record.path = sibling.clone();
                            }
                            state_path_override = Some(sibling);
                            handled_collision = true;
                        } else if let Some((_occupant_id, _)) =
                            state.files.iter().find(|(other_id, other)| {
                                **other_id != version.file_id
                                    && !other.deleted
                                    && path_key(&other.path) == path_key(&metadata.path)
                            })
                            && let Some((occupant, occupant_rev)) =
                                local.occupant(&path_key(&metadata.path))
                            && occupant != at
                        {
                            // Same disk-aware sibling choice as above:
                            // settle's state-only name may be occupied
                            // by an untracked copy (SSS-11).
                            let sibling = free_numbered(&occupant, &local.taken());
                            // The occupant loses: move its replica file to
                            // its sibling; settle/scan push its rename.
                            self.replica
                                .rename(&occupant, &sibling, &occupant_rev)
                                .await?;
                            local.renamed(&occupant, &sibling);
                        }
                    }
                    // An untracked (or deleted-file) occupant at the target
                    // wedges the same way (SSS-09): move it aside under a
                    // free sibling, exactly as the unknown-file branch does,
                    // and let the scan push it as its own file.
                    if !blocked
                        && !handled_collision
                        && let Some((occupant, occupant_rev)) = occupant.clone()
                        && occupant != at
                        && !occupant_tracked
                    {
                        let aside = free_numbered(&occupant, &local.taken());
                        self.replica
                            .rename(&occupant, &aside, &occupant_rev)
                            .await?;
                        local.renamed(&occupant, &aside);
                    }
                    if blocked {
                        // Pend at the path the large file actually holds:
                        // the incoming target when the rename landed on it,
                        // else the local path. Reading the wrong path would
                        // record the small synced bytes as the other side.
                        let held = if oversized
                            .iter()
                            .any(|large| path_key(large) == path_key(&metadata.path))
                        {
                            &metadata.path
                        } else {
                            &at
                        };
                        self.pend_oversized(state, version.file_id, held, &theirs, report)
                            .await?;
                    } else if handled_collision {
                        // Bytes already landed at the sibling above; the
                        // state tail records that path.
                    } else if in_flight.is_some() && metadata.path == file.path {
                        // Rename (ours, unpushed) versus an incoming edit at
                        // the old path: the edit lands at our new name. The
                        // state keeps the metadata path when the merged
                        // bytes are exactly the incoming ones, so the scan
                        // pushes our rename under the edit head; when a
                        // local edit merged too, the state records our name
                        // and the scan pushes the edit there instead.
                        let current = current.expect("in flight means present");
                        if edited {
                            self.merge_into(
                                state,
                                version.file_id,
                                &file,
                                &at,
                                &current,
                                &theirs,
                                report,
                                local,
                            )
                            .await?;
                            if local.get(&at) != Some(&metadata.revision) {
                                final_path = at.clone();
                            }
                        } else if current != metadata.revision {
                            self.replica.write(&at, &theirs, Some(&current)).await?;
                            local.wrote(&at, &theirs);
                        }
                    } else if in_flight.is_some()
                        && metadata.path != at
                        && (metadata.revision == file.revision || edited)
                    {
                        // Rename versus rename (step 3): this device renamed
                        // locally to `at`, the incoming version renamed to
                        // `metadata.path` (purely, or with its own edit on
                        // top). The smaller device name wins, on every
                        // device, whatever order the server accepted the
                        // pushes in: when ours is smaller the local name
                        // stands (and a scan rename or edit push follows it
                        // under the new head); otherwise the incoming name
                        // takes the file, merging any local edit there
                        // (SSS-04). A pure incoming rename against an
                        // unedited local move still takes the revision
                        // search above as the whole rule: the `edited` arm
                        // only fires when this device also edited.
                        let mine_wins = match self.device.cmp(&metadata.device) {
                            std::cmp::Ordering::Less => true,
                            std::cmp::Ordering::Greater => false,
                            // Two devices sharing one display name: the
                            // smaller target path wins, computed identically
                            // on both, so the names cannot ping-pong.
                            std::cmp::Ordering::Equal => at < metadata.path,
                        };
                        if mine_wins {
                            if edited {
                                if let Some(current) = &current {
                                    self.merge_into(
                                        state,
                                        version.file_id,
                                        &file,
                                        &at,
                                        current,
                                        &theirs,
                                        report,
                                        local,
                                    )
                                    .await?;
                                }
                                final_path = at.clone();
                            }
                            // Unedited: the local bytes already match the
                            // incoming revision at `at`; the state tail keeps
                            // the remote path and the scan pushes our rename.
                        } else {
                            let current = current.expect("in flight means present");
                            self.replica.rename(&at, &metadata.path, &current).await?;
                            local.renamed(&at, &metadata.path);
                            if edited {
                                self.merge_into(
                                    state,
                                    version.file_id,
                                    &file,
                                    &metadata.path,
                                    &current,
                                    &theirs,
                                    report,
                                    local,
                                )
                                .await?;
                            } else if current != metadata.revision {
                                self.replica
                                    .write(&metadata.path, &theirs, Some(&current))
                                    .await?;
                                local.wrote(&metadata.path, &theirs);
                            }
                        }
                    } else {
                        let mut path = at.clone();
                        if metadata.path != path {
                            if let Some(current) = &current {
                                self.replica.rename(&path, &metadata.path, current).await?;
                                local.renamed(&path, &metadata.path);
                            }
                            path = metadata.path.clone();
                        }
                        match &current {
                            None => {
                                self.write_new(
                                    state,
                                    version.file_id,
                                    &path,
                                    &theirs,
                                    local,
                                    report,
                                )
                                .await?
                            }
                            Some(current) if !edited => {
                                if *current != metadata.revision {
                                    self.replica.write(&path, &theirs, Some(current)).await?;
                                    local.wrote(&path, &theirs);
                                }
                            }
                            Some(current) => {
                                self.merge_into(
                                    state,
                                    version.file_id,
                                    &file,
                                    &path,
                                    current,
                                    &theirs,
                                    report,
                                    local,
                                )
                                .await?;
                            }
                        }
                    }
                }
                // A local name that beat the incoming path must still reach
                // the server: a later collision can reset the replica to the
                // recorded revision before scan runs. Compute the flag here,
                // before `final_path` moves into the state tail below.
                path_reassert = !deleted && final_path != metadata.path;
                // Record the winning path for the state tail below. A
                // collision handled above already recorded the sibling.
                if state_path_override.is_none() {
                    state_path_override = Some(final_path);
                }
            }
        }
        if !deleted {
            self.store.save_base(&metadata.revision, &theirs).await?;
        }
        // When the local file survived a tombstone (an edit or a rename
        // beat the delete), the state keeps it alive at its recorded path
        // so the next scan re-asserts it under the tombstone head (SSS-02).
        let survived_delete = deleted && delete_survived;
        let revive = survived_delete || path_reassert;
        state.files.insert(
            version.file_id,
            FileState {
                path: state_path_override
                    .take()
                    .unwrap_or_else(|| metadata.path.clone()),
                version: version.version_id,
                revision: metadata.revision,
                created: sequenced.file_created,
                deleted: deleted && !survived_delete,
                pushed: false,
                materialized: true,
                size: metadata.size,
                content: None,
                revive,
            },
        );
        Ok(())
    }

    /// Writes a file where the replica holds none. When a local file over
    /// the size limit holds the path, the remote version is never written
    /// over it and no copy file is made either: it pends as a conflict
    /// record (the large bytes stay readable in place as the other side),
    /// and the state tail in `apply_once` still records the remote head.
    async fn write_new(
        &self,
        state: &mut SyncState,
        file_id: FileId,
        path: &str,
        bytes: &[u8],
        local: &mut LocalView,
        report: &mut Report,
    ) -> Result<(), SyncError> {
        let key = path_key(path);
        let oversized = self.replica.oversized().await?;
        if !oversized.iter().any(|large| path_key(large) == key) {
            self.replica.write(path, bytes, None).await?;
            local.wrote(path, bytes);
            return Ok(());
        }
        self.pend_oversized(state, file_id, path, bytes, report)
            .await?;
        Ok(())
    }

    /// Records the pending conflict for a path a large local file holds:
    /// the incoming version is shown (its bytes are in the base store),
    /// the local file's revision is the other side. Reported once per
    /// shown revision, so repeated pulls do not spam the report. A
    /// resolution marker for exactly these local bytes (the user already
    /// answered keep-other) suppresses the record until the bytes change.
    async fn pend_oversized(
        &self,
        state: &mut SyncState,
        file_id: FileId,
        path: &str,
        shown_bytes: &[u8],
        report: &mut Report,
    ) -> Result<(), SyncError> {
        // The large file may have vanished between the listing and here;
        // then there is no other side to record and the next scan decides.
        let Ok(local_bytes) = self.replica.read(path).await else {
            return Ok(());
        };
        let other_revision = revision_of(&local_bytes);
        if state.resolved.get(&file_id) == Some(&other_revision) {
            return Ok(());
        }
        let shown_revision = revision_of(shown_bytes);
        let binary = pkm_core::is_binary_content(path, shown_bytes)
            || pkm_core::is_binary_content(path, &local_bytes);
        let kind = if binary { "binary_or_kind" } else { "no_base" };
        let changed = state.conflicts.get(&file_id).is_none_or(|record| {
            record.shown_revision != shown_revision || record.other_revision != other_revision
        });
        state.pend(
            file_id,
            PendingRecord {
                path: path.to_owned(),
                base_revision: None,
                shown_revision,
                other_revision,
                kind: kind.to_owned(),
                ranges: Vec::new(),
                heads: Vec::new(),
                binary,
            },
        );
        if changed {
            report.conflicts.push((path.to_owned(), kind.to_owned()));
        }
        Ok(())
    }

    /// Merges a remote version into a locally edited file. A clean merge is
    /// written and pushed by the next scan; an overlap records a pending
    /// conflict (the local side stays in history) and takes the remote
    /// version into the vault.
    #[allow(clippy::too_many_arguments)]
    async fn merge_into(
        &self,
        state: &mut SyncState,
        file_id: FileId,
        file: &FileState,
        path: &str,
        current: &str,
        theirs: &[u8],
        report: &mut Report,
        local: &mut LocalView,
    ) -> Result<(), SyncError> {
        let ours = self.replica.read(path).await?;
        let base = self.store.load_base(&file.revision).await?;
        // Binary follows the vault's file classification, not UTF-8 validity
        // alone, so a `.png` (even with valid-UTF-8 toy bytes) never merges
        // as text, exactly as in the mesh view.
        let binary = pkm_core::is_binary_content(path, &ours)
            || pkm_core::is_binary_content(path, theirs)
            || base
                .as_deref()
                .is_some_and(|b| pkm_core::is_binary_content(path, b));
        let merged = match (
            base.as_deref().map(std::str::from_utf8),
            std::str::from_utf8(&ours),
            std::str::from_utf8(theirs),
        ) {
            (Some(Ok(base)), Ok(ours), Ok(theirs)) if !binary => {
                pkm_core::hearth::merge3_for_path(path, base, ours, theirs)
            }
            // Binary content or a lost base is never merged.
            _ => Merge::Conflict,
        };
        match merged {
            Merge::Clean(text) => {
                self.replica
                    .write(path, text.as_bytes(), Some(current))
                    .await?;
                local.wrote(path, text.as_bytes());
                report.merged.push(path.to_owned());
                state.settle(&file_id);
                state.resolved.remove(&file_id);
            }
            Merge::Conflict => {
                // A resolution already written locally is not a new
                // conflict: `resolve_pending_conflict` cleared the record
                // and left the chosen bytes in the vault, but the next
                // round can pull the other device's version again (its
                // parent is still the pre-edit base) before the local
                // edit is pushed. When the local bytes are exactly the
                // remembered resolution, the sides agree again: keep
                // them, forget the marker only once pushed, and let the
                // scan push.
                let settled = state
                    .resolved
                    .get(&file_id)
                    .is_some_and(|revision| *revision == revision_of(&ours));
                if settled {
                    return Ok(());
                }
                // Nothing is lost: the local side stays in history (its base
                // is stored, and the server holds the incoming version). The
                // vault shows the incoming version, which every device
                // computes the same way; the local side pends as a record.
                self.store.save_base(&revision_of(&ours), &ours).await?;
                self.pending_conflict(state, file, file_id, path, base.as_deref(), &ours, theirs)
                    .await;
                // Preserve the losing side as a real server version: seal
                // and push it under `file.version` (the base head). The
                // push loses the CAS against the shown head, so the server
                // keeps it as retained history only; every device can then
                // fetch the other side. History holds versions the heads
                // table does not name (file_versions lists them).
                {
                    let loser_id = match VersionId::random() {
                        Ok(id) => id,
                        Err(_) => {
                            self.replica.write(path, theirs, Some(current)).await?;
                            return Ok(());
                        }
                    };
                    let blobs = seal_content(
                        self.keys,
                        self.vault,
                        file_id,
                        loser_id,
                        self.keys.current_epoch(),
                        &ours,
                    )?;
                    for (blob, sealed) in &blobs {
                        let _ = self
                            .transport
                            .put_blob(*blob, self.keys.current_epoch(), sealed)
                            .await;
                    }
                    let mut loser = Version {
                        version_id: loser_id,
                        file_id,
                        key_epoch: self.keys.current_epoch(),
                        parent: Some(file.version),
                        group: None,
                        content: Content::Chunks {
                            blobs: blobs.into_iter().map(|(b, _)| b).collect(),
                        },
                        metadata: String::new(),
                    };
                    let metadata = Metadata {
                        path: path.to_owned(),
                        revision: revision_of(&ours),
                        size: ours.len() as u64,
                        device: self.device.clone(),
                        display_time_ms: self.now_ms,
                    };
                    loser.metadata = seal_metadata(self.keys, self.vault, &loser, &metadata)?;
                    let _ = self.transport.push(&Push::new(vec![loser])).await;
                }
                self.replica.write(path, theirs, Some(current)).await?;
                local.wrote(path, theirs);
                let kind = state
                    .conflicts
                    .get(&file_id)
                    .map(|record| record.kind.clone())
                    .unwrap_or_else(|| "same_words".to_owned());
                report.conflicts.push((path.to_owned(), kind));
            }
        }
        Ok(())
    }

    /// Puts files that lost a path collision under their deterministic
    /// names and the winner's bytes at the path. The next scan pushes each
    /// loser's rename.
    async fn settle(
        &self,
        state: &mut SyncState,
        report: &mut Report,
        local: &mut LocalView,
    ) -> Result<(), SyncError> {
        let live: Vec<Placed> = state
            .files
            .iter()
            .filter(|(_, file)| !file.deleted)
            .map(|(id, file)| Placed {
                file: *id,
                path: file.path.clone(),
                created: file.created,
            })
            .collect();
        let moves = resolve_collisions(&live);
        for (loser, to) in moves {
            let lost = state.files[&loser].clone();
            let key = path_key(&lost.path);
            let winner_placed = live
                .iter()
                .filter(|placed| placed.file != loser && path_key(&placed.path) == key)
                .min_by_key(|placed| (placed.created, placed.file))
                .expect("a collision has a winner");
            let winner_file = winner_placed.file;
            let winner = state.files[&winner_file].clone();
            if !local.has_key(&path_key(&to)) {
                let bytes = self.collision_base(&lost.revision).await?;
                self.replica.write(&to, &bytes, None).await?;
                local.wrote(&to, &bytes);
            }
            // On a case-sensitive file system the loser may sit next to the
            // winner under a case variant of the path.
            if lost.path != winner.path && local.get(&lost.path) == Some(&lost.revision) {
                self.replica.delete(&lost.path, &lost.revision).await?;
                local.removed(&lost.path);
            }
            match local.get(&winner.path) {
                Some(current) if *current == winner.revision => {}
                Some(current) if *current == lost.revision => {
                    let current = current.clone();
                    let bytes = self.collision_base(&winner.revision).await?;
                    self.replica
                        .write(&winner.path, &bytes, Some(&current))
                        .await?;
                    local.wrote(&winner.path, &bytes);
                }
                Some(current) => {
                    let current = current.clone();
                    // Locally edited bytes at a collision winner's path: they
                    // stay in the bases store (history) and pend a record;
                    // the winner's synced bytes are shown.
                    let bytes = self.replica.read(&winner.path).await?;
                    self.store.save_base(&current, &bytes).await?;
                    // The pending record below is pruned once the shown head
                    // moves; the local side must reach server history now, or
                    // its bytes survive only as an orphaned local base.
                    self.retain_in_history(winner_file, &winner.path, &current, &bytes)
                        .await?;
                    let binary = pkm_core::is_binary_content(&winner.path, &bytes);
                    state.pend(
                        winner_file,
                        PendingRecord {
                            path: winner.path.clone(),
                            base_revision: None,
                            shown_revision: winner.revision.clone(),
                            other_revision: current.clone(),
                            kind: if binary {
                                "binary_or_kind".to_owned()
                            } else {
                                "no_base".to_owned()
                            },
                            ranges: Vec::new(),
                            heads: vec![winner.version.to_string()],
                            binary,
                        },
                    );
                    report
                        .conflicts
                        .push((winner.path.clone(), "no_base".to_owned()));
                    let winner_bytes = self.collision_base(&winner.revision).await?;
                    self.replica
                        .write(&winner.path, &winner_bytes, Some(&current))
                        .await?;
                    local.wrote(&winner.path, &winner_bytes);
                }
                None => {
                    let bytes = self.collision_base(&winner.revision).await?;
                    self.replica.write(&winner.path, &bytes, None).await?;
                    local.wrote(&winner.path, &bytes);
                }
            }
            report.renamed.push((lost.path, to));
        }
        Ok(())
    }

    /// Keeps local bytes as a retained server-history version of an
    /// existing file without moving its head. The version deliberately names
    /// no parent, so against an existing head the server answers `Conflict`
    /// and stores it at seq 0 (retained history, no sequence bump) where
    /// every device can fetch the bytes. Best effort like the loser push in
    /// [`Self::merge_into`]: without a head, or if the transport refuses, the
    /// caller's local base and pending record still hold the bytes.
    async fn retain_in_history(
        &self,
        file_id: FileId,
        path: &str,
        revision: &str,
        bytes: &[u8],
    ) -> Result<(), SyncError> {
        let Ok(heads) = self.transport.heads().await else {
            return Ok(());
        };
        if !heads
            .heads
            .iter()
            .any(|head| head.version.file_id == file_id)
        {
            return Ok(());
        }
        let version_id =
            VersionId::random().map_err(|error| SyncError::State(error.to_string()))?;
        let key_epoch = self.keys.current_epoch();
        let blobs = seal_content(self.keys, self.vault, file_id, version_id, key_epoch, bytes)?;
        for (blob, sealed) in &blobs {
            let _ = self.transport.put_blob(*blob, key_epoch, sealed).await;
        }
        let mut version = Version {
            version_id,
            file_id,
            key_epoch,
            parent: None,
            group: None,
            content: Content::Chunks {
                blobs: blobs.into_iter().map(|(blob, _)| blob).collect(),
            },
            metadata: String::new(),
        };
        let metadata = Metadata {
            path: path.to_owned(),
            revision: revision.to_owned(),
            size: bytes.len() as u64,
            device: self.device.clone(),
            display_time_ms: self.now_ms,
        };
        version.metadata = seal_metadata(self.keys, self.vault, &version, &metadata)?;
        let _ = self.transport.push(&Push::new(vec![version])).await;
        Ok(())
    }

    /// The path keys of what the last listing left out.
    async fn left_out_now(&self) -> Result<BTreeSet<String>, SyncError> {
        let left_out = self.replica.left_out().await?;
        Ok(left_out.iter().map(|path| path_key(path)).collect())
    }

    async fn collision_base(&self, revision: &str) -> Result<Vec<u8>, SyncError> {
        self.store.load_base(revision).await?.ok_or_else(|| {
            SyncError::State("a collision needs a synced version that is not stored".into())
        })
    }

    async fn local_revisions(
        &self,
        rules: &SyncRules,
    ) -> Result<BTreeMap<String, String>, SyncError> {
        Ok(self
            .replica
            .list()
            .await?
            .into_iter()
            .filter(|(path, _)| syncable(path, rules))
            .collect())
    }

    /// Records the pending conflict for a merge that refused: revisions
    /// only, with the incoming version shown and the local side in history.
    /// A clean merge clears any record for the file (the sides agreed).
    #[allow(clippy::too_many_arguments)]
    async fn pending_conflict(
        &self,
        state: &mut SyncState,
        file: &FileState,
        file_id: FileId,
        shown_path: &str,
        base: Option<&[u8]>,
        ours: &[u8],
        theirs: &[u8],
    ) {
        // Binary follows the vault's file classification, as in `merge_into`:
        // a `.png` with valid-UTF-8 toy bytes is still binary, and a lost or
        // invalid base never reaches `conflict_info` as an empty text.
        let binary = pkm_core::is_binary_content(shown_path, ours)
            || pkm_core::is_binary_content(shown_path, theirs)
            || base.is_some_and(|b| pkm_core::is_binary_content(shown_path, b));
        let info = match (base, std::str::from_utf8(ours), std::str::from_utf8(theirs)) {
            (Some(b), Ok(o), Ok(t)) if !binary => pkm_core::hearth::conflict_info_for_path(
                shown_path,
                std::str::from_utf8(b).unwrap_or(""),
                o,
                t,
            ),
            _ => None,
        };
        let (kind, ranges, binary) = match info {
            Some(info) => {
                let ranges = info
                    .ranges
                    .iter()
                    .map(|r| {
                        (
                            r.base.start as u64,
                            r.ours.start as u64,
                            r.theirs.start as u64,
                        )
                    })
                    .collect();
                (info.kind, ranges, false)
            }
            None => (
                pkm_core::merge::ConflictKind::BinaryOrKind,
                Vec::new(),
                binary,
            ),
        };
        let kind_name = match kind {
            pkm_core::merge::ConflictKind::SameWords => "same_words",
            pkm_core::merge::ConflictKind::SyntaxTouch => "syntax_touch",
            pkm_core::merge::ConflictKind::BinaryOrKind => "binary_or_kind",
            pkm_core::merge::ConflictKind::Structure => "structure",
            pkm_core::merge::ConflictKind::NoBase => "no_base",
        };
        state.pend(
            file_id,
            PendingRecord {
                path: shown_path.to_owned(),
                base_revision: base
                    .map(revision_of)
                    .or_else(|| Some(file.revision.clone())),
                shown_revision: revision_of(theirs),
                other_revision: revision_of(ours),
                kind: kind_name.to_owned(),
                ranges,
                heads: vec![file.version.to_string(), String::new()],
                binary,
            },
        );
    }

    /// The record to publish for a local pending conflict, sealed for the
    /// server. `None` when this engine cannot publish (no device id).
    fn shared_record(
        &self,
        file: FileId,
        record: &PendingRecord,
        state: &SyncState,
    ) -> Option<crate::ConflictPublish> {
        let publisher = self.device_id?;
        let head = state.files.get(&file)?;
        if head.deleted {
            return None;
        }
        let shared = crate::ConflictRecord {
            file,
            path: record.path.clone(),
            kind: record.kind.clone(),
            ranges: record.ranges.clone(),
            base_revision: record.base_revision.clone(),
            shown_revision: record.shown_revision.clone(),
            other_revision: record.other_revision.clone(),
            binary: record.binary,
            pending_revision: head.version,
            publisher,
            key_epoch: self.keys.current_epoch(),
        };
        let sealed = crate::protocol::seal_conflict_record(self.keys, self.vault, &shared).ok()?;
        let digest = shared.digest(self.vault);
        Some(crate::ConflictPublish {
            record: shared,
            sealed,
            digest,
        })
    }

    /// Adopts shared records and prunes local ones the server no longer
    /// holds for the current head (answered elsewhere, or superseded).
    async fn refresh_shared(&self, state: &mut SyncState) {
        let Ok(publishes) = self.transport.conflicts().await else {
            return;
        };
        let mut changed = false;
        let shared_files: std::collections::BTreeSet<FileId> =
            publishes.iter().map(|p| p.record.file).collect();
        // Prune stale local records: head moved past the record's shown
        // revision (a resolution or a newer edit landed).
        let stale: Vec<FileId> = state
            .conflicts
            .iter()
            .filter(|(id, record)| {
                match state.files.get(*id) {
                    // The head moved past the shown revision (a resolution or
                    // a newer edit landed): the record is answered. Its own
                    // resolution marker never keeps it alive past the push.
                    Some(file) => !file.deleted && file.revision != record.shown_revision,
                    None => false,
                }
            })
            .map(|(id, _)| *id)
            .collect();
        for id in stale {
            state.settle(&id);
            changed = true;
        }
        let _ = shared_files;
        // Prune local records whose file is gone or whose shown side is
        // no longer the head (superseded by a newer edit, resolution, or
        // delete). This also covers records created by merges in earlier
        // rounds of this same sync.
        let stale_now: Vec<FileId> = state
            .conflicts
            .iter()
            .filter(|(id, record)| match state.files.get(*id) {
                Some(file) => !file.deleted && file.revision != record.shown_revision,
                None => true,
            })
            .map(|(id, _)| *id)
            .collect();
        for id in &stale_now {
            state.settle(id);
        }
        if !stale_now.is_empty() {
            changed = true;
        }
        // Answer shared records the head has moved past (a resolution push
        // landed): delete them server-side so no device re-adopts them.
        // refresh_shared cannot borrow publishes while mutating state, so
        // recompute the stale list from state first.
        let stale_shared: Vec<(crate::FileId, VersionId)> = state
            .conflicts
            .iter()
            .filter_map(|(id, record)| {
                let file = state.files.get(id)?;
                if !file.deleted && file.revision != record.shown_revision {
                    Some((*id, file.version))
                } else {
                    None
                }
            })
            .collect();
        for (file, pending_head) in stale_shared {
            let _ = self.transport.resolve_conflict(file, pending_head).await;
        }
        // Re-fetch after answering: the list above still holds answered
        // records whose pending head no longer matches; the adopt loop's
        // head check skips them.
        let publishes = match self.transport.conflicts().await {
            Ok(list) => list,
            Err(_) => publishes,
        };
        for publish in publishes {
            let Some(file) = state.files.get(&publish.record.file).cloned() else {
                continue;
            };
            if file.deleted || file.version != publish.record.pending_revision {
                continue;
            }
            if state.conflicts.contains_key(&publish.record.file) {
                continue;
            }
            if crate::protocol::open_conflict_record(
                self.keys,
                self.vault,
                &publish.sealed,
                &publish.record,
            )
            .is_err()
            {
                continue;
            }
            if publish.digest != publish.record.digest(self.vault) {
                continue;
            }
            // Fetch-or-skip: a record whose other side this device cannot
            // obtain is not adopted (its publisher still holds it locally).
            let mut retained = self
                .store
                .load_base(&publish.record.other_revision)
                .await
                .ok()
                .flatten()
                .is_some();
            if !retained
                && let Ok(bytes) = self
                    .read_note_version(&file.path, &publish.record.other_revision)
                    .await
            {
                retained = self
                    .store
                    .save_base(&publish.record.other_revision, &bytes)
                    .await
                    .is_ok();
            }
            if !retained {
                continue;
            }
            if let Some(base_rev) = &publish.record.base_revision
                && self
                    .store
                    .load_base(base_rev)
                    .await
                    .ok()
                    .flatten()
                    .is_none()
                && let Ok(bytes) = self.read_note_version(&file.path, base_rev).await
            {
                let _ = self.store.save_base(base_rev, &bytes).await;
            }
            state.pend(
                publish.record.file,
                PendingRecord {
                    path: if publish.record.path.is_empty() {
                        file.path.clone()
                    } else {
                        publish.record.path.clone()
                    },
                    base_revision: publish.record.base_revision.clone(),
                    shown_revision: publish.record.shown_revision.clone(),
                    other_revision: publish.record.other_revision.clone(),
                    kind: publish.record.kind.clone(),
                    ranges: publish.record.ranges.clone(),
                    heads: vec![publish.record.pending_revision.to_string()],
                    binary: publish.record.binary,
                },
            );
            changed = true;
        }
        if changed {
            let _ = self.store.save(state).await;
        }
    }

    /// Publishes every local pending record (best effort: a transport
    /// without the endpoint is a no-op in the trait default).
    async fn publish_shared(&self, state: &SyncState) {
        let records: Vec<(FileId, PendingRecord)> = state
            .conflicts
            .iter()
            .map(|(id, r)| (*id, r.clone()))
            .collect();
        for (file, record) in records {
            if let Some(publish) = self.shared_record(file, &record, state) {
                let _ = self.transport.publish_conflict(&publish).await;
            }
        }
    }

    /// The pending-conflict records this device holds, sorted by path.
    /// Each entry names both revisions; the bytes are in server history.
    pub async fn list_pending_conflicts(&self) -> Result<Vec<PendingRecord>, SyncError> {
        let mut state = self.store.load().await?.unwrap_or_default();
        // Adopt shared records published by other devices: the showing
        // side must be the current head revision; the other side's bytes
        // are fetched from history / bases on demand by resolve.
        let mut adopted = false;
        if let Ok(publishes) = self.transport.conflicts().await {
            for publish in publishes {
                let Some(file) = state.files.get(&publish.record.file).cloned() else {
                    continue;
                };
                if file.deleted || file.version != publish.record.pending_revision {
                    continue;
                }
                if state.conflicts.contains_key(&publish.record.file) {
                    continue;
                }
                // Verify the seal before trusting any field.
                match crate::protocol::open_conflict_record(
                    self.keys,
                    self.vault,
                    &publish.sealed,
                    &publish.record,
                ) {
                    Ok(_) => {}
                    Err(_) => continue,
                }
                if publish.digest != publish.record.digest(self.vault) {
                    continue;
                }
                let mut retained = self
                    .store
                    .load_base(&publish.record.other_revision)
                    .await
                    .ok()
                    .flatten()
                    .is_some();
                if !retained
                    && let Ok(bytes) = self
                        .read_note_version(&file.path, &publish.record.other_revision)
                        .await
                {
                    retained = self
                        .store
                        .save_base(&publish.record.other_revision, &bytes)
                        .await
                        .is_ok();
                }
                if !retained {
                    continue;
                }
                state.pend(
                    publish.record.file,
                    PendingRecord {
                        path: if publish.record.path.is_empty() {
                            file.path.clone()
                        } else {
                            publish.record.path.clone()
                        },
                        base_revision: publish.record.base_revision.clone(),
                        shown_revision: publish.record.shown_revision.clone(),
                        other_revision: publish.record.other_revision.clone(),
                        kind: publish.record.kind.clone(),
                        ranges: publish.record.ranges.clone(),
                        heads: vec![publish.record.pending_revision.to_string()],
                        binary: publish.record.binary,
                    },
                );
                adopted = true;
            }
        }
        if adopted {
            let _ = self.store.save(&state).await;
        }
        let mut out: Vec<PendingRecord> = state.conflicts.values().cloned().collect();
        out.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(out)
    }

    /// Answers a pending conflict as an ordinary revision-checked write:
    /// the chosen side's bytes go to the note's path, checked against the
    /// bytes found there now, and the record clears. `KeepBoth` leaves the
    /// shown side as the parent version in history (the server keeps it),
    /// so nothing is deleted; for a binary record, `KeepBoth` instead
    /// keeps both byte sets as files: the shown side at the path and the
    /// other side under a sibling name chosen at resolve time. The next
    /// sync round pushes the answer (and the sibling, as a new file).
    pub async fn resolve_pending_conflict(
        &self,
        path: &str,
        choice: ConflictChoice,
    ) -> Result<bool, SyncError> {
        let mut state = self.store.load().await?.unwrap_or_default();
        let Some((file_id, record)) = state
            .conflicts
            .iter()
            .find(|(_, record)| record.path == path)
            .map(|(id, record)| (*id, record.clone()))
        else {
            return Ok(false);
        };
        let shared_pending = state.files.get(&file_id).map(|f| f.version);
        // Other side may not be in this device's bases (adopted record):
        // fetch it from server history before any write.
        if self
            .store
            .load_base(&record.other_revision)
            .await?
            .is_none()
            && let Ok(bytes) = self.read_note_version(path, &record.other_revision).await
        {
            let _ = self.store.save_base(&record.other_revision, &bytes).await;
        }
        // Read the bytes at the path rather than listing: a path held by a
        // large local file is absent from the listing but very much there.
        let current_bytes = self
            .replica
            .read(path)
            .await
            .map_err(|_| SyncError::State(format!("{path} is not in the vault")))?;
        let current_revision = revision_of(&current_bytes);
        let oversized = self
            .replica
            .oversized()
            .await?
            .iter()
            .any(|large| path_key(large) == path_key(path));
        match choice {
            ConflictChoice::KeepShown => {
                if current_revision == record.shown_revision {
                    state.settle(&file_id);
                    if let Some(p) = shared_pending {
                        let _ = self.transport.resolve_conflict(file_id, p).await;
                    }
                    return self.store.save(&state).await.map(|_| true);
                }
                if !oversized && current_revision == record.other_revision {
                    // The user edited the shown side to the other side's
                    // bytes: the sides agree again and the record dissolves
                    // without touching the file.
                    state.settle(&file_id);
                    if let Some(p) = shared_pending {
                        let _ = self.transport.resolve_conflict(file_id, p).await;
                    }
                    return self.store.save(&state).await.map(|_| true);
                }
                if !oversized {
                    // A third byte set: the edit stands (saved to history)
                    // and the marker keeps a re-pull of the shown side from
                    // re-pending against it; the record clears because the
                    // user answered for these bytes.
                    self.store
                        .save_base(&current_revision, &current_bytes)
                        .await?;
                    state.settle(&file_id);
                    if let Some(p) = shared_pending {
                        let _ = self.transport.resolve_conflict(file_id, p).await;
                    }
                    state.resolved.insert(file_id, current_revision);
                    return self.store.save(&state).await.map(|_| true);
                }
                // A large local file holds the path: keeping the shown side
                // replaces it with the shown bytes, checked against them.
                let bytes = self
                    .store
                    .load_base(&record.shown_revision)
                    .await?
                    .ok_or_else(|| SyncError::State("the shown side is not in history".into()))?;
                self.replica
                    .write(path, &bytes, Some(&current_revision))
                    .await?;
                state.settle(&file_id);
                if let Some(p) = shared_pending {
                    let _ = self.transport.resolve_conflict(file_id, p).await;
                }
                self.store.save(&state).await?;
                Ok(true)
            }
            ConflictChoice::KeepOther => {
                if current_revision == record.other_revision {
                    // The other side is already the file (a large local file
                    // kept as-is): remember it until the next round so a
                    // pull does not re-pend the answer.
                    state.settle(&file_id);
                    if let Some(p) = shared_pending {
                        let _ = self.transport.resolve_conflict(file_id, p).await;
                    }
                    state
                        .resolved
                        .insert(file_id, record.other_revision.clone());
                    return self.store.save(&state).await.map(|_| true);
                }
                if current_revision != record.shown_revision {
                    return Err(SyncError::Replica(format!(
                        "{path} changed since the conflict was recorded; resolve it again"
                    )));
                }
                let bytes = self
                    .store
                    .load_base(&record.other_revision)
                    .await?
                    .ok_or_else(|| SyncError::State("the other side is not in history".into()))?;
                self.replica
                    .write(path, &bytes, Some(&current_revision))
                    .await?;
                state.settle(&file_id);
                if let Some(p) = shared_pending {
                    let _ = self.transport.resolve_conflict(file_id, p).await;
                }
                // Remember the chosen revision until the push lands, so a pull
                // that re-offers the shown side does not re-pend the answer.
                state
                    .resolved
                    .insert(file_id, record.other_revision.clone());
                self.store.save(&state).await?;
                Ok(true)
            }
            ConflictChoice::KeepBoth => {
                if !record.binary {
                    // Text: the other side at the path, the shown side in
                    // history — exactly `KeepOther`.
                    if current_revision != record.shown_revision {
                        return Err(SyncError::Replica(format!(
                            "{path} changed since the conflict was recorded; resolve it again"
                        )));
                    }
                    let bytes = self
                        .store
                        .load_base(&record.other_revision)
                        .await?
                        .ok_or_else(|| {
                            SyncError::State("the other side is not in history".into())
                        })?;
                    self.replica
                        .write(path, &bytes, Some(&current_revision))
                        .await?;
                    state.settle(&file_id);
                    if let Some(p) = shared_pending {
                        let _ = self.transport.resolve_conflict(file_id, p).await;
                    }
                    state
                        .resolved
                        .insert(file_id, record.other_revision.clone());
                    return self.store.save(&state).await.map(|_| true);
                }
                // Binary: both byte sets become files. The side already at
                // the path stays there; the other side goes under a sibling
                // name chosen now, at resolve time, never before.
                let (sibling_bytes, marker) = if current_revision == record.shown_revision {
                    let bytes = self
                        .store
                        .load_base(&record.other_revision)
                        .await?
                        .ok_or_else(|| {
                            SyncError::State("the other side is not in history".into())
                        })?;
                    (bytes, false)
                } else if current_revision == record.other_revision {
                    let bytes = self
                        .store
                        .load_base(&record.shown_revision)
                        .await?
                        .ok_or_else(|| {
                            SyncError::State("the shown side is not in history".into())
                        })?;
                    (bytes, true)
                } else {
                    return Err(SyncError::Replica(format!(
                        "{path} changed since the conflict was recorded; resolve it again"
                    )));
                };
                let mut taken: BTreeSet<String> = self
                    .replica
                    .list()
                    .await?
                    .into_iter()
                    .map(|(listed, _)| path_key(&listed))
                    .collect();
                taken.extend(
                    self.replica
                        .oversized()
                        .await?
                        .iter()
                        .map(|large| path_key(large)),
                );
                let sibling = free_numbered(path, &taken);
                self.replica.write(&sibling, &sibling_bytes, None).await?;
                state.settle(&file_id);
                if let Some(p) = shared_pending {
                    let _ = self.transport.resolve_conflict(file_id, p).await;
                }
                if marker {
                    state
                        .resolved
                        .insert(file_id, record.other_revision.clone());
                }
                self.store.save(&state).await?;
                Ok(true)
            }
        }
    }

    /// A note's retained versions on the server (T17), newest first:
    /// every version this file has had, heads and superseded alike, so
    /// the absent side of a pending conflict is listed too. `revision`
    /// is the version's plaintext hash (the one `read_note` reports);
    /// `time` is the writing device's display clock, never ordering.
    /// A path this device never synced has no history.
    ///
    /// While someone writes there is a version every second. Of those a
    /// device wrote within [`SESSION_MS`] only the last is listed, and any
    /// that a rename or a clearly shorter version replaced; the server keeps the others, and
    /// [`Self::read_note_version`] still reads them.
    pub async fn list_note_versions(
        &self,
        path: &str,
    ) -> Result<Vec<pkm_core::versions::NoteVersion>, SyncError> {
        let sequenced = self.file_history(path).await?;
        let state = self.store.load().await?.unwrap_or_default();
        let in_question: BTreeSet<&str> = state
            .conflicts
            .values()
            .flat_map(|record| {
                let sides = [&record.other_revision, &record.shown_revision];
                sides.into_iter().chain(record.base_revision.as_ref())
            })
            .chain(state.settled.values().flatten())
            .map(String::as_str)
            .collect();
        let mut out = Vec::new();
        let mut thinned = Thinned::default();
        for item in sequenced.iter().rev() {
            let metadata = open_metadata(self.keys, self.vault, &item.version)?;
            let asked = in_question.contains(metadata.revision.as_str());
            if !thinned.lists(&metadata) && !asked {
                continue;
            }
            out.push(pkm_core::versions::NoteVersion {
                revision: metadata.revision,
                time: display_time(metadata.display_time_ms),
                device: metadata.device,
                size: metadata.size,
            });
        }
        Ok(out)
    }

    /// One retained version's bytes by revision (T17). A pending side
    /// can still be in the local bases store before it reaches server
    /// history. Both sources are checked against the requested revision.
    pub async fn read_note_version(
        &self,
        path: &str,
        revision: &str,
    ) -> Result<Vec<u8>, SyncError> {
        let state = self.store.load().await?.unwrap_or_default();
        let pending = state.conflicts.values().any(|record| {
            record.path == path
                && (record.other_revision == revision || record.shown_revision == revision)
        });
        if pending
            && let Some(bytes) = self.store.load_base(revision).await?
            && revision_of(&bytes) == revision
        {
            return Ok(bytes);
        }
        let sequenced = self.file_history(path).await?;
        let mut found = None;
        for item in &sequenced {
            let metadata = open_metadata(self.keys, self.vault, &item.version)?;
            if metadata.revision == revision {
                found = Some((item.clone(), metadata));
                break;
            }
        }
        let Some((item, metadata)) = found else {
            return Err(SyncError::State(format!(
                "{path} has no version {revision}"
            )));
        };
        self.content(&item, &metadata).await
    }

    /// The file's full server history, oldest first, from the dedicated
    /// versions endpoint. A server error is an error.
    async fn file_history(&self, path: &str) -> Result<Vec<Sequenced>, SyncError> {
        let state = self.store.load().await?.unwrap_or_default();
        let Some((file_id, _)) = state
            .files
            .iter()
            .find(|(_, file)| file.path == path)
            .map(|(id, file)| (*id, file.clone()))
        else {
            return Err(SyncError::State(format!(
                "{path} is not synced on this device"
            )));
        };
        let mut versions = self.transport.file_versions(file_id).await?;
        versions.retain(|item| item.version.file_id == file_id);
        versions.sort_by_key(|item| item.seq);
        Ok(versions)
    }

    /// Local changes against the synced state, one version each.
    async fn scan(
        &self,
        state: &SyncState,
        report: &mut Report,
        rules: &SyncRules,
    ) -> Result<Vec<Change>, SyncError> {
        let local = self.local_revisions(rules).await?;
        let mut left_out = self.left_out_now().await?;
        left_out.extend(state.left_out.iter().cloned());
        let oversized: BTreeSet<String> = self.replica.oversized().await?.into_iter().collect();
        report.skipped = oversized.iter().cloned().collect();
        let mut claimed: BTreeSet<&str> = BTreeSet::new();
        let mut changes = Vec::new();
        let mut missing = Vec::new();
        // A path claimed by two live files belongs to the one created first.
        let mut owners: BTreeMap<String, (u64, FileId)> = BTreeMap::new();
        for (id, file) in state
            .files
            .iter()
            .filter(|(_, file)| !file.deleted && syncable(&file.path, rules))
        {
            let entry = owners
                .entry(path_key(&file.path))
                .or_insert((file.created, *id));
            if (file.created, *id) < *entry {
                *entry = (file.created, *id);
            }
        }
        for (id, file) in state
            .files
            .iter()
            .filter(|(_, file)| !file.deleted && syncable(&file.path, rules))
        {
            if owners.get(&path_key(&file.path)) != Some(&(file.created, *id)) {
                missing.push((*id, file));
                continue;
            }
            if !file.materialized && !local.contains_key(&file.path) {
                // A lazy attachment that was never opened is not a local
                // delete or rename; it is simply still on the server.
                continue;
            }
            if left_out.contains(&path_key(&file.path)) {
                // Left out for what is in it, moved away since, or waiting for
                // a name that such a file has: the others keep what they have.
                claimed.insert(&file.path);
                continue;
            }
            if oversized.contains(&file.path) {
                // Grew past the size limit: its last synced version stays.
                continue;
            }
            match local.get(&file.path) {
                Some(revision) => {
                    claimed.insert(&file.path);
                    // A file that survived an incoming tombstone is
                    // re-asserted even when its bytes already match the
                    // recorded revision (SSS-10): the server head is the
                    // tombstone, so silence would leave this device
                    // holding a file every other device deleted.
                    if *revision != file.revision || file.revive {
                        changes.push(Change::Edit {
                            file: *id,
                            parent: file.version,
                            path: file.path.clone(),
                            listed: revision.clone(),
                        });
                    }
                }
                None => missing.push((*id, file)),
            }
        }
        // A lone missing file with a lone unclaimed local file is a
        // rename+edit, not a delete plus a create (SSS-04): the moved
        // file's bytes changed, so the revision search below cannot
        // attribute it, and pushing delete+create would split one file
        // into two ids that never reunite. With several missing or
        // several unclaimed files the attribution is ambiguous and the
        // revision search (then delete+create) decides as before.
        let lone_move = if missing.len() == 1 {
            let unclaimed: Vec<&String> = local
                .keys()
                .filter(|path| !claimed.contains(path.as_str()))
                .collect();
            match unclaimed.as_slice() {
                [only] if **only != missing[0].1.path => Some((*only).clone()),
                _ => None,
            }
        } else {
            None
        };
        for (id, file) in missing {
            if let Some(to) = &lone_move {
                // The lone unclaimed file is this file, moved and edited:
                // one edit version at the new path (prepare reads the
                // bytes there).
                claimed.insert(local.get_key_value(to).expect("listed").0);
                changes.push(Change::Edit {
                    file: id,
                    parent: file.version,
                    path: to.clone(),
                    listed: local[to].clone(),
                });
                continue;
            }
            // Gone from its path: renamed if a new path holds its bytes.
            let renamed = local
                .iter()
                .find(|(path, revision)| {
                    !claimed.contains(path.as_str()) && **revision == file.revision
                })
                .map(|(path, _)| path.clone());
            match renamed {
                Some(to) => {
                    claimed.insert(local.get_key_value(&to).expect("listed").0);
                    changes.push(if file.revive {
                        // The head may be a tombstone, and a rename takes over
                        // its parent's content: the bytes have to go along, or
                        // the note stays deleted on every other device.
                        Change::Edit {
                            file: id,
                            parent: file.version,
                            path: to,
                            listed: file.revision.clone(),
                        }
                    } else {
                        Change::Rename {
                            file: id,
                            parent: file.version,
                            to,
                            revision: file.revision.clone(),
                        }
                    });
                }
                None => changes.push(Change::Delete {
                    file: id,
                    parent: file.version,
                    path: file.path.clone(),
                    revision: file.revision.clone(),
                }),
            }
        }
        for (path, revision) in &local {
            if !claimed.contains(path.as_str()) {
                changes.push(Change::Create {
                    path: path.clone(),
                    listed: revision.clone(),
                });
            }
        }
        Ok(changes)
    }

    /// Seals a batch of independent changes into one pending push. A batch
    /// of more than one version carries a shared group id, which the
    /// server requires for multi-version pushes and applies atomically;
    /// a single version needs none. The caller rejects a batch where two
    /// changes touch one file (the server requires a file once per push).
    /// `None` when every file changed since it was listed.
    async fn prepare_batch(&self, changes: Vec<Change>) -> Result<Option<Pending>, SyncError> {
        debug_assert!(!changes.is_empty() && changes.len() <= PUSH_BATCH);
        let mut prepared = Vec::with_capacity(changes.len());
        for change in changes {
            prepared.extend(self.prepare_one(change).await?);
        }
        if prepared.is_empty() {
            return Ok(None);
        }
        let group = (prepared.len() > 1)
            .then_some(())
            .map(|()| GroupId::random())
            .transpose()
            .map_err(|error| SyncError::State(error.to_string()))?;
        let mut versions = Vec::with_capacity(prepared.len());
        let mut records = Vec::with_capacity(prepared.len());
        for (mut version, record) in prepared {
            version.group = group;
            versions.push(version);
            records.push(record);
        }
        Ok(Some(Pending {
            push: Push::new(versions),
            records,
        }))
    }

    /// Seals one change (without a group) into a version and its record;
    /// its blobs go to the outbox. [`Self::prepare_batch`] groups them.
    /// `None` when the file is no longer as it was listed: it may have been
    /// written since, and now say that it is not to sync.
    async fn prepare_one(
        &self,
        change: Change,
    ) -> Result<Option<(Version, (String, String))>, SyncError> {
        let version_id =
            VersionId::random().map_err(|error| SyncError::State(error.to_string()))?;
        let (file, parent, path, bytes, content) = match change {
            Change::Create { path, listed } => {
                let file = FileId::random().map_err(|error| SyncError::State(error.to_string()))?;
                let bytes = self.replica.read(&path).await?;
                if revision_of(&bytes) != listed {
                    return Ok(None);
                }
                (file, None, path, Some(bytes), None)
            }
            Change::Edit {
                file,
                parent,
                path,
                listed,
            } => {
                let bytes = self.replica.read(&path).await?;
                if revision_of(&bytes) != listed {
                    return Ok(None);
                }
                (file, Some(parent), path, Some(bytes), None)
            }
            Change::Rename {
                file,
                parent,
                to,
                revision,
            } => (
                file,
                Some(parent),
                to,
                None,
                Some((Content::Inherit, revision)),
            ),
            Change::Delete {
                file,
                parent,
                path,
                revision,
            } => (
                file,
                Some(parent),
                path,
                None,
                Some((Content::Tombstone, revision)),
            ),
        };
        let key_epoch = self.keys.current_epoch();
        let (content, revision, size) = match (bytes, content) {
            (Some(bytes), _) => {
                let blobs =
                    seal_content(self.keys, self.vault, file, version_id, key_epoch, &bytes)?;
                for (blob, sealed) in &blobs {
                    self.store.save_outgoing(*blob, sealed).await?;
                }
                self.store.save_base(&revision_of(&bytes), &bytes).await?;
                (
                    Content::Chunks {
                        blobs: blobs.into_iter().map(|(blob, _)| blob).collect(),
                    },
                    revision_of(&bytes),
                    bytes.len() as u64,
                )
            }
            (None, Some((content, revision))) => (content, revision, 0),
            (None, None) => unreachable!("every change has content"),
        };
        let mut version = Version {
            version_id,
            file_id: file,
            key_epoch,
            parent,
            group: None,
            content,
            metadata: String::new(),
        };
        let metadata = Metadata {
            path: path.clone(),
            revision: revision.clone(),
            size,
            device: self.device.clone(),
            display_time_ms: self.now_ms,
        };
        version.metadata = seal_metadata(self.keys, self.vault, &version, &metadata)?;
        Ok(Some((version, (path, revision))))
    }
}

#[derive(Clone)]
enum Change {
    Create {
        path: String,
        /// Its revision when it was listed: only these bytes go out.
        listed: String,
    },
    Edit {
        file: FileId,
        parent: VersionId,
        path: String,
        listed: String,
    },
    Rename {
        file: FileId,
        parent: VersionId,
        to: String,
        revision: String,
    },
    Delete {
        file: FileId,
        parent: VersionId,
        path: String,
        revision: String,
    },
}

/// `2026-12-06 14.03` in UTC, for display in version listings.
impl Change {
    /// The file this change edits, renames, or deletes; a create brings a
    /// fresh id of its own, so it has none here.
    fn file_id(&self) -> Option<FileId> {
        match self {
            Self::Create { .. } => None,
            Self::Edit { file, .. } | Self::Rename { file, .. } | Self::Delete { file, .. } => {
                Some(*file)
            }
        }
    }
}

/// Versions of one device closer together than this are one writing session.
const SESSION_MS: u64 = 120_000;

/// A version longer than the one after it by less than this lost no more than
/// a correction.
const SHORT_REMOVAL: u64 = 16;

/// The sides of settled conflicts remembered per file.
const SETTLED_SIDES: usize = 32;

/// Which versions of a note a listing shows, asked newest first.
#[derive(Default)]
struct Thinned {
    /// Per device, when the last one shown was written.
    shown: BTreeMap<String, u64>,
    /// The path and the size of the version after the one asked about.
    newer: Option<(String, u64)>,
}

impl Thinned {
    fn lists(&mut self, version: &Metadata) -> bool {
        let (time, size) = (version.display_time_ms, version.size);
        // Without a clock nothing says which ones belong together.
        let same_session = time > 0
            && self
                .shown
                .get(&version.device)
                .is_some_and(|newer| newer.abs_diff(time) < SESSION_MS);
        let replaced = self
            .newer
            .replace((version.path.clone(), size))
            .is_some_and(|(path, newer)| path != version.path || size >= newer + SHORT_REMOVAL);
        if same_session && !replaced {
            return false;
        }
        self.shown.insert(version.device.clone(), time);
        true
    }
}

pub fn display_time(ms: u64) -> String {
    let minutes = ms / 60_000;
    let (days, minute_of_day) = (minutes / 1440, minutes % 1440);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}.{:02}",
        minute_of_day / 60,
        minute_of_day % 60
    )
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};

    use super::*;
    use crate::protocol::{seal_content, seal_metadata};
    use crate::{
        BlobId, Changes, Content, FileId, Heads, KeyEpoch, KeyRing, Metadata, PushResult,
        Sequenced, VaultId, VaultKey, Version, VersionId,
    };

    #[test]
    fn formats_display_times() {
        assert_eq!(display_time(0), "1970-01-01 00.00");
        assert_eq!(display_time(1_796_556_180_000), "2026-12-06 11.23");
        assert_eq!(display_time(951_782_400_000), "2000-02-29 00.00");
    }

    #[derive(Default)]
    struct CountingReplica {
        files: RefCell<BTreeMap<String, Vec<u8>>>,
        lists: Cell<usize>,
    }

    impl Replica for CountingReplica {
        async fn list(&self) -> Result<Vec<(String, String)>, SyncError> {
            self.lists.set(self.lists.get() + 1);
            Ok(self
                .files
                .borrow()
                .iter()
                .map(|(path, bytes)| (path.clone(), revision_of(bytes)))
                .collect())
        }
        async fn read(&self, path: &str) -> Result<Vec<u8>, SyncError> {
            self.files
                .borrow()
                .get(path)
                .cloned()
                .ok_or_else(|| SyncError::Replica(format!("{path} missing")))
        }
        async fn write(
            &self,
            path: &str,
            bytes: &[u8],
            expected: Option<&str>,
        ) -> Result<(), SyncError> {
            let current = self
                .files
                .borrow()
                .get(path)
                .map(|bytes| revision_of(bytes));
            if current.as_deref() != expected {
                return Err(SyncError::Replica(format!("{path} changed")));
            }
            self.files.borrow_mut().insert(path.into(), bytes.to_vec());
            Ok(())
        }
        async fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), SyncError> {
            let current = self
                .files
                .borrow()
                .get(from)
                .map(|bytes| revision_of(bytes));
            if current.as_deref() != Some(expected) || self.files.borrow().contains_key(to) {
                return Err(SyncError::Replica(format!("{from} changed")));
            }
            let bytes = self.files.borrow_mut().remove(from).unwrap();
            self.files.borrow_mut().insert(to.into(), bytes);
            Ok(())
        }
        async fn delete(&self, path: &str, expected: &str) -> Result<(), SyncError> {
            let current = self
                .files
                .borrow()
                .get(path)
                .map(|bytes| revision_of(bytes));
            if current.as_deref() != Some(expected) {
                return Err(SyncError::Replica(format!("{path} changed")));
            }
            self.files.borrow_mut().remove(path);
            Ok(())
        }
    }

    #[derive(Default)]
    struct MemoryState {
        state: RefCell<Option<SyncState>>,
        bases: RefCell<BTreeMap<String, Vec<u8>>>,
        seen: RefCell<BTreeMap<String, Vec<u8>>>,
        outgoing: RefCell<BTreeMap<BlobId, Vec<u8>>>,
    }

    impl StateStore for MemoryState {
        async fn load(&self) -> Result<Option<SyncState>, SyncError> {
            Ok(self.state.borrow().clone())
        }
        async fn save(&self, state: &SyncState) -> Result<(), SyncError> {
            *self.state.borrow_mut() = Some(state.clone());
            Ok(())
        }
        async fn save_base(&self, revision: &str, bytes: &[u8]) -> Result<(), SyncError> {
            self.bases
                .borrow_mut()
                .insert(revision.into(), bytes.to_vec());
            Ok(())
        }
        async fn list_bases(&self) -> Result<Vec<String>, SyncError> {
            Ok(self.bases.borrow().keys().cloned().collect())
        }
        async fn remove_base(&self, revision: &str) -> Result<(), SyncError> {
            self.bases.borrow_mut().remove(revision);
            Ok(())
        }
        async fn load_seen(&self, shard: &str) -> Result<Vec<u8>, SyncError> {
            Ok(self.seen.borrow().get(shard).cloned().unwrap_or_default())
        }
        async fn save_seen(&self, shard: &str, bytes: &[u8]) -> Result<(), SyncError> {
            self.seen.borrow_mut().insert(shard.into(), bytes.to_vec());
            Ok(())
        }
        async fn load_base(&self, revision: &str) -> Result<Option<Vec<u8>>, SyncError> {
            Ok(self.bases.borrow().get(revision).cloned())
        }
        async fn save_outgoing(&self, blob: BlobId, bytes: &[u8]) -> Result<(), SyncError> {
            self.outgoing.borrow_mut().insert(blob, bytes.to_vec());
            Ok(())
        }
        async fn load_outgoing(&self, blob: BlobId) -> Result<Vec<u8>, SyncError> {
            self.outgoing
                .borrow()
                .get(&blob)
                .cloned()
                .ok_or_else(|| SyncError::State("outgoing blob missing".into()))
        }
        async fn clear_outgoing(&self) -> Result<(), SyncError> {
            self.outgoing.borrow_mut().clear();
            Ok(())
        }
    }

    struct FakeTransport {
        heads: Vec<Sequenced>,
        blobs: BTreeMap<BlobId, Vec<u8>>,
    }

    impl Transport for FakeTransport {
        async fn heads(&self) -> Result<Heads, SyncError> {
            Ok(Heads {
                sequence: self.heads.last().map_or(0, |head| head.seq),
                heads: self.heads.clone(),
                more: false,
            })
        }
        async fn changes(
            &self,
            after: u64,
            _checkpoint: Option<(u64, VersionId)>,
        ) -> Result<Changes, SyncError> {
            Ok(Changes {
                versions: self
                    .heads
                    .iter()
                    .filter(|head| head.seq > after)
                    .cloned()
                    .collect(),
                sequence: self.heads.last().map_or(0, |head| head.seq),
                more: false,
                rewound: false,
            })
        }
        async fn missing_blobs(
            &self,
            _blobs: &[(BlobId, KeyEpoch)],
        ) -> Result<Vec<(BlobId, KeyEpoch)>, SyncError> {
            Ok(Vec::new())
        }
        async fn put_blob(
            &self,
            _blob: BlobId,
            _epoch: KeyEpoch,
            _bytes: &[u8],
        ) -> Result<(), SyncError> {
            Ok(())
        }
        async fn get_blob(&self, blob: BlobId, _epoch: KeyEpoch) -> Result<Vec<u8>, SyncError> {
            self.blobs
                .get(&blob)
                .cloned()
                .ok_or_else(|| SyncError::Transport("blob missing".into()))
        }
        async fn push(&self, push: &crate::Push) -> Result<PushResult, SyncError> {
            Ok(PushResult::Accepted {
                seqs: push.versions.iter().map(|_| 0).collect(),
            })
        }
        async fn file_versions(&self, file: crate::FileId) -> Result<Vec<Sequenced>, SyncError> {
            // The fixture's history is its heads list (independent notes).
            Ok(self
                .heads
                .iter()
                .filter(|head| head.version.file_id == file)
                .cloned()
                .collect())
        }
        async fn checkpoints(&self) -> Result<Vec<crate::Checkpoint>, SyncError> {
            Ok(Vec::new())
        }
        async fn publish_checkpoint(
            &self,
            _checkpoint: &crate::Checkpoint,
        ) -> Result<(), SyncError> {
            Ok(())
        }
    }

    /// A server history of independent new notes, enough to count pulls.
    fn network(count: usize) -> (FakeTransport, KeyRing, VaultId) {
        let key = KeyRing::single(VaultKey::generate().unwrap());
        let vault = VaultId::random().unwrap();
        let mut blobs = BTreeMap::new();
        let mut heads = Vec::new();
        for index in 0..count {
            let file = FileId::random().unwrap();
            let version_id = VersionId::random().unwrap();
            let bytes = format!("# Note {index}\n").into_bytes();
            let sealed =
                seal_content(&key, vault, file, version_id, KeyEpoch::INITIAL, &bytes).unwrap();
            let ids = sealed.iter().map(|(blob, _)| *blob).collect::<Vec<_>>();
            for (blob, sealed) in sealed {
                blobs.insert(blob, sealed);
            }
            let metadata = Metadata {
                path: format!("Notes/{index:02}.md"),
                revision: revision_of(&bytes),
                size: bytes.len() as u64,
                device: "server".into(),
                display_time_ms: 0,
            };
            let mut version = Version {
                version_id,
                file_id: file,
                key_epoch: KeyEpoch::INITIAL,
                parent: None,
                group: None,
                content: Content::Chunks { blobs: ids },
                metadata: String::new(),
            };
            version.metadata = seal_metadata(&key, vault, &version, &metadata).unwrap();
            heads.push(Sequenced {
                seq: index as u64 + 1,
                file_created: index as u64 + 1,
                version,
                source: None,
            });
        }
        (FakeTransport { heads, blobs }, key, vault)
    }

    // Step 2 (docs/sync-auto-merge.md): an overlapping edit pends a record
    // (persisted in SyncState), writes no extra file, dissolves when the
    // sides agree, and resolves all three ways as revision-checked writes.
    #[test]
    fn a_pended_conflict_survives_a_restart_and_resolves_each_way() {
        // Build a MemoryState with a pended record for Plan.md, then a
        // fresh Engine over the same store (the restart) must still list it.
        let store = MemoryState::default();
        let replica = CountingReplica::default();
        replica
            .files
            .borrow_mut()
            .insert("Plan.md".into(), b"budget: 15\n".to_vec());
        let key = KeyRing::single(VaultKey::generate().unwrap());
        let vault = VaultId::random().unwrap();
        let file = FileId::random().unwrap();
        let base = b"budget: 10\n".to_vec();
        let shown = b"budget: 15\n".to_vec();
        let other = b"budget: 12\n".to_vec();
        let mut state = SyncState::default();
        state.files.insert(
            file,
            FileState {
                path: "Plan.md".into(),
                version: VersionId::random().unwrap(),
                revision: revision_of(&shown),
                created: 1,
                deleted: false,
                pushed: false,
                materialized: true,
                size: shown.len() as u64,
                content: None,
                revive: false,
            },
        );
        state.pend(
            file,
            PendingRecord {
                path: "Plan.md".into(),
                base_revision: Some(revision_of(&base)),
                shown_revision: revision_of(&shown),
                other_revision: revision_of(&other),
                kind: "same_words".into(),
                ranges: vec![(0, 0, 0)],
                heads: Vec::new(),
                binary: false,
            },
        );
        futures_executor::block_on(store.save(&state)).unwrap();
        futures_executor::block_on(store.save_base(&revision_of(&other), &other)).unwrap();
        let transport = FakeTransport {
            heads: Vec::new(),
            blobs: BTreeMap::new(),
        };
        let engine = Engine {
            vault,
            keys: &key,
            device: "Phone".into(),
            device_id: None,
            now_ms: 0,
            transport: &transport,
            replica: &replica,
            store: &store,
            lazy: None,
        };
        let listed = futures_executor::block_on(engine.list_pending_conflicts()).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].path, "Plan.md");
        assert_eq!(listed[0].kind, "same_words");
        // Restart = a fresh store view over the same persisted state.
        let again = futures_executor::block_on(store.load()).unwrap().unwrap();
        assert!(again.conflicts.contains_key(&file));
        // The server has never received this device's conflicting edit.
        // Compare can still read its verified local bytes for this path.
        let other_revision = revision_of(&other);
        let read =
            |path| futures_executor::block_on(engine.read_note_version(path, &other_revision));
        assert_eq!(read("Plan.md").unwrap(), other);
        assert!(read("Unrelated.md").is_err());
        // keep_other writes the other side checked against the shown side.
        assert!(
            futures_executor::block_on(
                engine.resolve_pending_conflict("Plan.md", ConflictChoice::KeepOther)
            )
            .unwrap()
        );
        assert_eq!(replica.files.borrow()["Plan.md"], b"budget: 12\n".to_vec());
        let after = futures_executor::block_on(store.load()).unwrap().unwrap();
        assert!(after.conflicts.is_empty());
        assert!(
            read("Plan.md").is_err(),
            "a cleared conflict no longer selects a local base"
        );
        assert_eq!(replica.files.borrow().len(), 1, "no extra (copy) file");
    }

    #[test]
    fn keep_both_and_keep_shown_clear_the_record() {
        let store = MemoryState::default();
        let replica = CountingReplica::default();
        replica
            .files
            .borrow_mut()
            .insert("Plan.md".into(), b"budget: 15\n".to_vec());
        let key = KeyRing::single(VaultKey::generate().unwrap());
        let vault = VaultId::random().unwrap();
        let file = FileId::random().unwrap();
        let shown = b"budget: 15\n".to_vec();
        let other = b"budget: 12\n".to_vec();
        let mut state = SyncState::default();
        state.files.insert(
            file,
            FileState {
                path: "Plan.md".into(),
                version: VersionId::random().unwrap(),
                revision: revision_of(&shown),
                created: 1,
                deleted: false,
                pushed: false,
                materialized: true,
                size: shown.len() as u64,
                content: None,
                revive: false,
            },
        );
        state.pend(
            file,
            PendingRecord {
                path: "Plan.md".into(),
                base_revision: None,
                shown_revision: revision_of(&shown),
                other_revision: revision_of(&other),
                kind: "same_words".into(),
                ranges: Vec::new(),
                heads: Vec::new(),
                binary: false,
            },
        );
        futures_executor::block_on(store.save(&state)).unwrap();
        futures_executor::block_on(store.save_base(&revision_of(&other), &other)).unwrap();
        let transport = FakeTransport {
            heads: Vec::new(),
            blobs: BTreeMap::new(),
        };
        let engine = Engine {
            vault,
            keys: &key,
            device: "Phone".into(),
            device_id: None,
            now_ms: 0,
            transport: &transport,
            replica: &replica,
            store: &store,
            lazy: None,
        };
        // keep_shown clears without writing.
        assert!(
            futures_executor::block_on(
                engine.resolve_pending_conflict("Plan.md", ConflictChoice::KeepShown)
            )
            .unwrap()
        );
        assert_eq!(replica.files.borrow()["Plan.md"], b"budget: 15\n".to_vec());
        // Re-pend and keep both: other at the path, shown in history (the
        // base store), record cleared, still one file.
        let mut state2 = futures_executor::block_on(store.load()).unwrap().unwrap();
        state2.conflicts.insert(
            file,
            PendingRecord {
                path: "Plan.md".into(),
                base_revision: None,
                shown_revision: revision_of(&shown),
                other_revision: revision_of(&other),
                kind: "same_words".into(),
                ranges: Vec::new(),
                heads: Vec::new(),
                binary: false,
            },
        );
        futures_executor::block_on(store.save(&state2)).unwrap();
        assert!(
            futures_executor::block_on(
                engine.resolve_pending_conflict("Plan.md", ConflictChoice::KeepBoth)
            )
            .unwrap()
        );
        assert_eq!(replica.files.borrow()["Plan.md"], b"budget: 12\n".to_vec());
        assert_eq!(replica.files.borrow().len(), 1);
        assert!(
            futures_executor::block_on(store.load())
                .unwrap()
                .unwrap()
                .conflicts
                .is_empty()
        );
    }

    /// T17 over a pending conflict: both sides are retained server
    /// versions, so both appear in the listing, and the absent side's
    /// bytes read back through its blobs.
    #[test]
    fn pending_conflict_sides_appear_as_versions() {
        let key = KeyRing::single(VaultKey::generate().unwrap());
        let vault = VaultId::random().unwrap();
        let file = FileId::random().unwrap();
        let base = b"budget: 10\n".to_vec();
        let shown = b"budget: 15\n".to_vec();
        let other = b"budget: 12\n".to_vec();
        let mut blobs = BTreeMap::new();
        let mut versions = Vec::new();
        let mut parent = None;
        for (seq, bytes) in [(1u64, &base), (2, &shown), (3, &other)] {
            let version_id = VersionId::random().unwrap();
            let sealed =
                seal_content(&key, vault, file, version_id, KeyEpoch::INITIAL, bytes).unwrap();
            let ids = sealed.iter().map(|(blob, _)| *blob).collect::<Vec<_>>();
            for (blob, sealed) in sealed {
                blobs.insert(blob, sealed);
            }
            let metadata = Metadata {
                path: "Plan.md".into(),
                revision: revision_of(bytes),
                size: bytes.len() as u64,
                device: "Phone".into(),
                display_time_ms: 1_700_000_000_000 + seq * 1000,
            };
            let version = Version {
                version_id,
                file_id: file,
                key_epoch: KeyEpoch::INITIAL,
                parent,
                group: None,
                content: Content::Chunks { blobs: ids },
                metadata: String::new(),
            };
            let version = Version {
                metadata: seal_metadata(&key, vault, &version, &metadata).unwrap(),
                ..version
            };
            parent = Some(version_id);
            versions.push(Sequenced {
                seq,
                file_created: 1,
                version,
                source: None,
            });
        }
        let transport = FakeTransport {
            heads: versions,
            blobs,
        };
        let store = MemoryState::default();
        let mut state = SyncState::default();
        state.files.insert(
            file,
            FileState {
                path: "Plan.md".into(),
                version: VersionId::random().unwrap(),
                revision: revision_of(&shown),
                created: 1,
                deleted: false,
                pushed: false,
                materialized: true,
                size: shown.len() as u64,
                content: None,
                revive: false,
            },
        );
        state.pend(
            file,
            PendingRecord {
                path: "Plan.md".into(),
                base_revision: Some(revision_of(&base)),
                shown_revision: revision_of(&shown),
                other_revision: revision_of(&other),
                kind: "same_words".into(),
                ranges: vec![(0, 0, 0)],
                heads: Vec::new(),
                binary: false,
            },
        );
        futures_executor::block_on(store.save(&state)).unwrap();
        let replica = CountingReplica::default();
        let engine = Engine {
            vault,
            keys: &key,
            device: "Phone".into(),
            device_id: None,
            now_ms: 0,
            transport: &transport,
            replica: &replica,
            store: &store,
            lazy: None,
        };
        let listed = futures_executor::block_on(engine.list_note_versions("Plan.md")).unwrap();
        let revisions: Vec<&str> = listed
            .iter()
            .map(|version| version.revision.as_str())
            .collect();
        assert!(revisions.contains(&revision_of(&shown).as_str()));
        assert!(revisions.contains(&revision_of(&other).as_str()));
        assert!(revisions.contains(&revision_of(&base).as_str()));
        let bytes =
            futures_executor::block_on(engine.read_note_version("Plan.md", &revision_of(&other)))
                .unwrap();
        assert_eq!(bytes, other);
    }

    #[test]
    fn pulling_many_versions_lists_the_replica_a_constant_number_of_times() {
        let (transport, key, vault) = network(12);
        let replica = CountingReplica::default();
        let store = MemoryState::default();
        let engine = Engine {
            vault,
            keys: &key,
            device: "Phone".into(),
            device_id: None,
            now_ms: 0,
            transport: &transport,
            replica: &replica,
            store: &store,
            lazy: None,
        };
        let report = futures_executor::block_on(engine.sync()).unwrap();
        assert_eq!(report.pulled, 12);
        assert_eq!(replica.files.borrow().len(), 12);
        let lists = replica.lists.get();
        assert!(
            lists <= 4,
            "a first pull of 12 notes listed the replica {lists} times"
        );
    }

    /// An engine whose server has two versions of `Plan.md`, `gap_ms` apart.
    fn with_two_versions(
        gap_ms: u64,
        check: impl FnOnce(
            FileId,
            &Engine<'_, FakeTransport, CountingReplica, MemoryState>,
            &[u8],
            &[u8],
        ),
    ) {
        let key = KeyRing::single(VaultKey::generate().unwrap());
        let vault = VaultId::random().unwrap();
        let file = FileId::random().unwrap();
        let first = b"# Plan\nfirst\n".to_vec();
        let second = b"# Plan\nsecond\n".to_vec();
        let mut blobs = BTreeMap::new();
        let mut versions = Vec::new();
        let mut parent = None;
        for (seq, bytes, time) in [
            (1u64, &first, 1_700_000_000_000u64),
            (2, &second, 1_700_000_000_000 + gap_ms),
        ] {
            let version_id = VersionId::random().unwrap();
            let sealed =
                seal_content(&key, vault, file, version_id, KeyEpoch::INITIAL, bytes).unwrap();
            let ids = sealed.iter().map(|(blob, _)| *blob).collect::<Vec<_>>();
            for (blob, sealed) in sealed {
                blobs.insert(blob, sealed);
            }
            let metadata = Metadata {
                path: "Plan.md".into(),
                revision: revision_of(bytes),
                size: bytes.len() as u64,
                device: "Phone".into(),
                display_time_ms: time,
            };
            let version = Version {
                version_id,
                file_id: file,
                key_epoch: KeyEpoch::INITIAL,
                parent,
                group: None,
                content: Content::Chunks { blobs: ids },
                metadata: String::new(),
            };
            let version = Version {
                metadata: seal_metadata(&key, vault, &version, &metadata).unwrap(),
                ..version
            };
            parent = Some(version_id);
            versions.push(Sequenced {
                seq,
                file_created: 1,
                version,
                source: None,
            });
        }
        let transport = FakeTransport {
            heads: versions.clone(),
            blobs,
        };
        let replica = CountingReplica::default();
        let store = MemoryState::default();
        let mut state = SyncState::default();
        state.files.insert(
            file,
            FileState {
                path: "Plan.md".into(),
                version: versions[1].version.version_id,
                revision: revision_of(&second),
                created: 1,
                deleted: false,
                pushed: false,
                materialized: true,
                size: second.len() as u64,
                content: None,
                revive: false,
            },
        );
        futures_executor::block_on(store.save(&state)).unwrap();
        let engine = Engine {
            vault,
            keys: &key,
            device: "Phone".into(),
            device_id: None,
            now_ms: 0,
            transport: &transport,
            replica: &replica,
            store: &store,
            lazy: None,
        };
        check(file, &engine, &first, &second);
    }

    /// T17: one file's two synced versions list newest first (revision =
    /// plaintext SHA-256, device and display time from sealed metadata),
    /// and an older version's bytes read back through its blobs. A path
    /// this device never synced has no history.
    #[test]
    fn a_files_versions_list_newest_first_and_read_back() {
        with_two_versions(300_000, |_, engine, first, second| {
            let listed = futures_executor::block_on(engine.list_note_versions("Plan.md")).unwrap();
            assert_eq!(listed.len(), 2);
            assert_eq!(listed[0].revision, revision_of(second));
            assert_eq!(listed[0].device, "Phone");
            assert_eq!(listed[0].size, second.len() as u64);
            assert_eq!(listed[1].revision, revision_of(first));
            assert!(listed[0].time > listed[1].time);
            let bytes = futures_executor::block_on(
                engine.read_note_version("Plan.md", &revision_of(first)),
            )
            .unwrap();
            assert_eq!(bytes, first);
            // A path this device has never synced has no history to read.
            assert!(futures_executor::block_on(engine.list_note_versions("Other.md")).is_err());
        });
    }

    /// The side a conflict was not settled for is a version like the autosaves
    /// around it, and yet the only place its text still is.
    #[test]
    fn both_sides_of_a_settled_conflict_stay_listed() {
        with_two_versions(1000, |file, engine, first, second| {
            let revisions = || {
                futures_executor::block_on(engine.list_note_versions("Plan.md"))
                    .unwrap()
                    .into_iter()
                    .map(|version| version.revision)
                    .collect::<Vec<_>>()
            };
            assert_eq!(revisions(), [revision_of(second)], "one writing session");
            let other = b"# Plan\nthird\n";
            let mut state = futures_executor::block_on(engine.store.load())
                .unwrap()
                .unwrap();
            state.pend(
                file,
                PendingRecord {
                    path: "Plan.md".into(),
                    base_revision: None,
                    shown_revision: revision_of(first),
                    other_revision: revision_of(other),
                    kind: "same_words".into(),
                    ranges: Vec::new(),
                    heads: Vec::new(),
                    binary: false,
                },
            );
            futures_executor::block_on(engine.store.save(&state)).unwrap();
            futures_executor::block_on(engine.store.save_base(&revision_of(other), other)).unwrap();
            let files = &engine.replica.files;
            files.borrow_mut().insert("Plan.md".into(), first.to_vec());
            let done = engine.resolve_pending_conflict("Plan.md", ConflictChoice::KeepOther);
            assert!(futures_executor::block_on(done).unwrap());
            assert_eq!(revisions(), [revision_of(second), revision_of(first)]);
        });
    }

    #[test]
    fn an_hour_of_saves_lists_few_versions_and_the_ones_that_lost_text() {
        let mut thinned = super::Thinned::default();
        // Newest first: a save a second on each of two devices, one of them
        // with its clock wrong, and once a paragraph is taken out.
        let mut shown = Vec::new();
        for second in (0..3600u64).rev() {
            for (device, skew) in [("Phone", 600_000), ("Laptop", 0)] {
                let size = 50_000 + second + if second < 1800 { 500 } else { 0 };
                if thinned.lists(&Metadata {
                    path: "Plan.md".into(),
                    revision: String::new(),
                    size,
                    device: device.into(),
                    display_time_ms: 1_700_000_000_000 + second * 1000 + skew,
                }) {
                    shown.push((device, second));
                }
            }
        }
        assert!(shown.len() <= 2 * 31 + 1, "{} listed", shown.len());
        assert_eq!(shown[0], ("Phone", 3599), "the newest is always there");
        assert!(shown.contains(&("Laptop", 1799)), "the text before the cut");
    }

    // CMR-04 follow-up. A server restored from an older backup is a typed
    // state the host shows; without an explicit confirmation no round
    // writes a byte, and after confirmation local versions go back to it.
    struct RollbackGuard;

    impl HistoryGuard for RollbackGuard {
        fn check_served(
            &self,
            _vault: VaultId,
            pin: Option<&Checkpoint>,
            served: &[Checkpoint],
        ) -> Result<(), SyncError> {
            let newest = served
                .iter()
                .map(|checkpoint| checkpoint.sequence)
                .max()
                .unwrap_or(0);
            if pin.is_some_and(|pinned| pinned.sequence > newest) {
                return Err(SyncError::Untrusted("checkpoint_replay".into()));
            }
            Ok(())
        }

        fn check_listing(
            &self,
            vault: VaultId,
            listing: &HistoryListing,
            served: &[Checkpoint],
            pin: Option<&Checkpoint>,
        ) -> Result<(), SyncError> {
            self.check_served(vault, pin, served)?;
            if pin.is_some_and(|pinned| pinned.sequence > listing.sequence) {
                return Err(SyncError::Untrusted("history_rollback".into()));
            }
            Ok(())
        }

        fn sign(
            &self,
            _vault: VaultId,
            _sequence: u64,
            _head_digest: &str,
            _epoch: KeyEpoch,
        ) -> Option<Checkpoint> {
            None
        }
    }

    struct RollbackTransport {
        inner: FakeTransport,
        served: Vec<Checkpoint>,
        pushed: RefCell<Vec<crate::Push>>,
    }

    impl Transport for RollbackTransport {
        async fn heads(&self) -> Result<Heads, SyncError> {
            let mut heads = self.inner.heads().await?;
            heads.sequence = 1;
            Ok(heads)
        }
        async fn changes(
            &self,
            after: u64,
            checkpoint: Option<(u64, VersionId)>,
        ) -> Result<Changes, SyncError> {
            let mut page = self.inner.changes(after, checkpoint).await?;
            page.rewound = checkpoint.is_some_and(|(sequence, _)| sequence > 1);
            page.sequence = 1;
            Ok(page)
        }
        async fn missing_blobs(
            &self,
            blobs: &[(BlobId, KeyEpoch)],
        ) -> Result<Vec<(BlobId, KeyEpoch)>, SyncError> {
            self.inner.missing_blobs(blobs).await
        }
        async fn put_blob(
            &self,
            blob: BlobId,
            epoch: KeyEpoch,
            bytes: &[u8],
        ) -> Result<(), SyncError> {
            self.inner.put_blob(blob, epoch, bytes).await
        }
        async fn get_blob(&self, blob: BlobId, epoch: KeyEpoch) -> Result<Vec<u8>, SyncError> {
            self.inner.get_blob(blob, epoch).await
        }
        async fn push(&self, push: &crate::Push) -> Result<PushResult, SyncError> {
            self.pushed.borrow_mut().push(push.clone());
            Ok(PushResult::Accepted {
                seqs: push.versions.iter().map(|_| 1).collect(),
            })
        }
        async fn file_versions(&self, file: FileId) -> Result<Vec<Sequenced>, SyncError> {
            self.inner.file_versions(file).await
        }
        async fn checkpoints(&self) -> Result<Vec<Checkpoint>, SyncError> {
            Ok(self.served.clone())
        }
        async fn publish_checkpoint(&self, _checkpoint: &Checkpoint) -> Result<(), SyncError> {
            Ok(())
        }
    }

    fn rollback_fixture() -> (
        RollbackTransport,
        KeyRing,
        VaultId,
        MemoryState,
        CountingReplica,
        FileId,
    ) {
        let (inner, keys, vault) = network(1);
        let head = inner.heads[0].clone();
        let served = vec![Checkpoint {
            vault,
            sequence: 1,
            head_digest: "00".repeat(32),
            epoch: KeyEpoch::INITIAL,
            signer: "11".repeat(32),
            signature: String::new(),
        }];
        let transport = RollbackTransport {
            inner,
            served,
            pushed: RefCell::new(Vec::new()),
        };
        let store = MemoryState::default();
        let replica = CountingReplica::default();
        let old = b"old server bytes\n".to_vec();
        let newer = b"newer device bytes\n".to_vec();
        replica.files.borrow_mut().insert("Plan.md".into(), newer);
        let mut state = SyncState {
            applied: 2,
            checkpoint: Some((2, head.version.version_id)),
            history_checkpoint: Some(Checkpoint {
                sequence: 2,
                head_digest: "22".repeat(32),
                ..transport.served[0].clone()
            }),
            ..Default::default()
        };
        state.files.insert(
            head.version.file_id,
            FileState {
                path: "Plan.md".into(),
                version: head.version.version_id,
                revision: revision_of(&old),
                created: 1,
                deleted: false,
                pushed: false,
                materialized: true,
                size: old.len() as u64,
                content: None,
                revive: false,
            },
        );
        futures_executor::block_on(store.save(&state)).unwrap();
        (transport, keys, vault, store, replica, head.version.file_id)
    }

    #[test]
    fn a_restored_server_is_refused_without_confirmation_and_writes_nothing() {
        let (transport, keys, vault, store, replica, _) = rollback_fixture();
        let engine = Engine {
            vault,
            keys: &keys,
            device: "Phone".into(),
            device_id: None,
            now_ms: 0,
            transport: &transport,
            replica: &replica,
            store: &store,
            lazy: None,
        };
        let error = futures_executor::block_on(engine.sync_with(&RollbackGuard)).unwrap_err();
        let SyncError::RestoreRequired(notice) = error else {
            panic!("expected a typed restore decision, got {error:?}");
        };
        assert_eq!(notice.old_sequence, 2);
        assert_eq!(notice.new_sequence, 1);
        assert_eq!(
            replica.files.borrow()["Plan.md"],
            b"newer device bytes\n".to_vec()
        );
        assert!(transport.pushed.borrow().is_empty());
        let state = futures_executor::block_on(store.load()).unwrap().unwrap();
        assert!(state.restore_decisions.is_empty());
    }

    #[test]
    fn a_confirmed_restore_resumes_sync_and_sends_the_newer_note() {
        let (transport, keys, vault, store, replica, file) = rollback_fixture();
        let engine = Engine {
            vault,
            keys: &keys,
            device: "Phone".into(),
            device_id: None,
            now_ms: 0,
            transport: &transport,
            replica: &replica,
            store: &store,
            lazy: None,
        };
        let SyncError::RestoreRequired(notice) =
            futures_executor::block_on(engine.sync_with(&RollbackGuard)).unwrap_err()
        else {
            panic!("the restored server must first be refused");
        };
        let decision =
            futures_executor::block_on(engine.confirm_restore(&notice, &RollbackGuard)).unwrap();
        assert_eq!((decision.old_sequence, decision.new_sequence), (2, 1));
        futures_executor::block_on(engine.sync_with(&RollbackGuard)).unwrap();
        let pushed = transport.pushed.borrow();
        assert_eq!(pushed.len(), 1);
        assert!(
            pushed[0]
                .versions
                .iter()
                .any(|version| version.file_id == file)
        );
        let state = futures_executor::block_on(store.load()).unwrap().unwrap();
        assert_eq!(state.restore_decisions.len(), 1);
        assert_eq!(
            replica.files.borrow()["Plan.md"],
            b"newer device bytes\n".to_vec()
        );
    }
}
