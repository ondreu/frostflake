//! Serverless sync between the user's devices (see `docs/p2p.md`, the
//! mesh design and Iris's review). This crate is the state model only: no
//! transport, no disk, no keys yet.
//!
//! Every device appends the versions it writes to its own log. A log entry
//! names its author (device and incarnation), its sequence number, the hash
//! of the previous entry, and the version. Logs travel in order, so a device
//! always holds a prefix of every other device's log, and the summary "how
//! many entries of each log I have" says exactly what it lacks. A device
//! restored from a backup starts a new incarnation: reusing old sequence
//! numbers would fork its log, and a fork is refused, never merged.
//!
//! The visible files are a pure function of the set of versions: two
//! devices holding the same entries show the same bytes at the same paths,
//! whatever order the entries arrived in. For each path, the versions that
//! no later version replaces (its heads) are merged with the three-way
//! merge when they share one common ancestor and the merge is clean;
//! otherwise the head whose line begins with the lowest version ID keeps
//! the path however often it is written on, and the
//! conflict pends as a [`PendingConflict`] record (both versions in
//! history; no copy file is ever shown).
//!
//! Decisions recorded in `docs/p2p.md`:
//! - A path is a file's identity. A rename travels as a delete and a
//!   create that goes on from it (step 3), and the view lands a
//!   concurrent edit at the new name, and two concurrent renames collapse
//!   to the smaller author device's name (the other stays in history).
//! - An edit concurrent with a delete wins: the file stays, nothing is lost.
//! - A merge is a view, not a version: it becomes a version when a device
//!   writes the file. Devices must use the same merge algorithm
//!   ([`MERGE_ALGORITHM`]), which peers compare before syncing.
//! - Deletions are versions and are never collected on a timer. Log entries
//!   are kept whole, about 300 bytes each; the bytes of superseded versions
//!   are given up (the `keep` module says which).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

pub mod ask;
pub mod contacts;
pub mod disk;
pub mod guest;
pub mod handshake;
pub mod invite;
mod keep;
pub mod kit;
pub mod link;
pub mod mailbox;
pub mod map;
pub mod membership;
pub mod pace;
pub mod passphrase;
pub mod private;
pub mod relay;
pub mod session;
pub mod store;

pub use membership::{
    Argon2Params, Change, DeviceKey, InvalidKit, Member, MemberKey, Op, OpId, RecoveryKit, RootKey,
    Roster, RosterError, Signer,
};
pub use passphrase::{MIN_PASSPHRASE, PassphraseKey, TooShort, check_passphrase};

use pkm_core::paths::path_key;
use sha2::{Digest, Sha256};

/// Bumped whenever [`pkm_core::merge::merge3`] or the view rules change;
/// peers with different values must not sync.
pub const MERGE_ALGORITHM: u16 = 18;

/// A SHA-256 digest.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Hash([u8; 32]);

impl Hash {
    /// Builds a hash from raw bytes (tests, wire decoding).
    pub fn from_bytes(bytes: [u8; 32]) -> Self {
        Self(bytes)
    }

    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }

    pub fn hex(&self) -> String {
        self.0.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    /// Reads what [`Hash::hex`] wrote.
    pub fn from_hex(text: &str) -> Option<Self> {
        MemberKey::from_hex(text).map(|key| Self(key.0))
    }
}

impl std::fmt::Debug for Hash {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}", &self.hex()[..12])
    }
}

/// A version's ID: the hash of its path, sorted parents, and content (or
/// deletion). It names no device, so the same change made twice is one
/// version, and its order is the same on every device.
pub type VersionId = Hash;

/// One device in one incarnation. A device restored from a backup gets a
/// new incarnation.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Author {
    pub device: String,
    pub incarnation: u32,
}

/// A file at a path: its new content, or its deletion. Content is shared
/// (`Arc`) between the logs and the version index, and across snapshot
/// clones: at history scale the bytes dominate memory, and copying them
/// per clone OOM-killed devices (bug B1 follow-up; the remaining
/// whole-log residency is B2).
/// A version's bytes, shared and possibly not yet loaded. Compaction
/// (bug B2) drops the bytes of versions nobody shows any more; the cell
/// then resolves on demand from the durable framing a peer (or a
/// snapshot round) re-sends, and is absent — never wrong — until then.
/// Clones share one cell, so a snapshot clone stays index-sized.
#[derive(Clone, Debug)]
pub struct ContentCell {
    inner: std::sync::Arc<std::sync::Mutex<Option<std::sync::Arc<[u8]>>>>,
    /// `None` for a deletion; `Some` for content (loaded or dropped).
    present: bool,
    /// SHA-256 of the content, known even while dropped (ids stay stable).
    digest: Option<[u8; 32]>,
}

impl ContentCell {
    pub fn loaded(content: Option<Vec<u8>>) -> Self {
        let present = content.is_some();
        let digest = content.as_ref().map(|bytes| Sha256::digest(bytes).into());
        Self {
            inner: std::sync::Arc::new(std::sync::Mutex::new(content.map(std::sync::Arc::from))),
            present,
            digest,
        }
    }
    /// A cell whose bytes were dropped by compaction; `resolve` fills it.
    pub fn dropped(present: bool) -> Self {
        Self {
            inner: std::sync::Arc::new(std::sync::Mutex::new(None)),
            present,
            digest: None,
        }
    }
    /// A dropped cell that still knows its content digest, so version
    /// ids stay computable while the bytes are out of RAM.
    pub fn dropped_with_digest(present: bool, digest: Option<[u8; 32]>) -> Self {
        Self {
            inner: std::sync::Arc::new(std::sync::Mutex::new(None)),
            present,
            digest,
        }
    }
    pub fn digest(&self) -> Option<[u8; 32]> {
        self.digest
    }
    pub fn new(content: Option<std::sync::Arc<[u8]>>) -> Self {
        let present = content.is_some();
        let digest = content
            .as_ref()
            .map(|bytes| Sha256::digest(bytes.as_ref()).into());
        Self {
            inner: std::sync::Arc::new(std::sync::Mutex::new(content)),
            present,
            digest,
        }
    }
    /// Whether this version has content at all (vs a deletion).
    pub fn is_present(&self) -> bool {
        self.present
    }
    /// The bytes if loaded; `None` when deleted or dropped.
    pub fn get(&self) -> Option<std::sync::Arc<[u8]>> {
        self.inner.lock().expect("content cell").clone()
    }
    pub fn is_loaded(&self) -> bool {
        !self.present || self.inner.lock().expect("content cell").is_some()
    }
    /// Bytes held in RAM for this cell (0 when dropped).
    pub fn resident_len(&self) -> usize {
        self.inner
            .lock()
            .expect("content cell")
            .as_ref()
            .map_or(0, |bytes| bytes.len())
    }
    /// Fills a dropped cell (a peer re-sent the bytes).
    pub fn resolve(&self, content: std::sync::Arc<[u8]>) {
        let mut slot = self.inner.lock().expect("content cell");
        if slot.is_none() {
            *slot = Some(content);
        }
    }
    /// The content digest, computed from loaded bytes when not recorded.
    pub fn content_digest(&self) -> Option<[u8; 32]> {
        if let Some(digest) = self.digest {
            return Some(digest);
        }
        self.get()
            .map(|bytes| Sha256::digest(bytes.as_ref()).into())
    }
    /// Drops the bytes (compaction). Deletions are already empty.
    pub fn drop_bytes(&self) {
        *self.inner.lock().expect("content cell") = None;
    }
    pub fn same_cell(&self, other: &Self) -> bool {
        std::sync::Arc::ptr_eq(&self.inner, &other.inner)
    }
}

impl PartialEq for ContentCell {
    fn eq(&self, other: &Self) -> bool {
        self.present == other.present
            && self.get() == other.get()
            && self.is_loaded()
            && other.is_loaded()
    }
}
impl Eq for ContentCell {}

#[derive(Clone, Debug)]
pub struct Version {
    pub path: String,
    /// The heads it replaces, sorted.
    pub parents: Vec<VersionId>,
    /// The version's bytes (a deletion has none). May be dropped by
    /// compaction; see [`ContentCell`].
    pub content: ContentCell,
}

impl PartialEq for Version {
    fn eq(&self, other: &Self) -> bool {
        self.path == other.path && self.parents == other.parents && self.content == other.content
    }
}
impl Eq for Version {}

impl Version {
    /// A version from owned bytes (the usual construction).
    pub fn new(path: String, parents: Vec<VersionId>, content: Option<Vec<u8>>) -> Self {
        Self {
            path,
            parents,
            content: ContentCell::loaded(content),
        }
    }

    /// A version whose content was dropped by compaction (its id is
    /// computed from the known digest; see [`Replica::compact`]).
    pub fn dropped(path: String, parents: Vec<VersionId>, present: bool) -> Self {
        Self::dropped_with_digest(path, parents, present, None)
    }

    /// A dropped version that keeps its content digest for id hashing.
    pub fn dropped_with_digest(
        path: String,
        parents: Vec<VersionId>,
        present: bool,
        digest: Option<[u8; 32]>,
    ) -> Self {
        Self {
            path,
            parents,
            content: ContentCell::dropped_with_digest(present, digest),
        }
    }

    /// The bytes, if loaded. `None` for a deletion or dropped content.
    pub fn content_bytes(&self) -> Option<std::sync::Arc<[u8]>> {
        self.content.get()
    }
    /// Whether this version has content at all.
    pub fn has_content(&self) -> bool {
        self.content.is_present()
    }
    /// Whether the bytes are in RAM (always true for a deletion).
    pub fn content_loaded(&self) -> bool {
        self.content.is_loaded()
    }

    pub fn id(&self) -> VersionId {
        let mut hasher = Sha256::new();
        hasher.update(b"pkm-mesh version 1\0");
        hasher.update((self.path.len() as u64).to_be_bytes());
        hasher.update(self.path.as_bytes());
        hasher.update((self.parents.len() as u64).to_be_bytes());
        for parent in &self.parents {
            hasher.update(parent.0);
        }
        if self.content.is_present() {
            hasher.update([1]);
            match self.content.content_digest() {
                Some(digest) => hasher.update(digest),
                None => hasher.update([0u8; 32]),
            }
        } else {
            hasher.update([0]);
        }
        Hash(hasher.finalize().into())
    }
}

/// One entry of a device's log.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub author: Author,
    /// 0 for the first entry of the author's log.
    pub seq: u64,
    /// The previous entry's hash; all zero for the first.
    pub prev: Hash,
    pub version: Version,
    /// The author device's Ed25519 signature over the entry's hash.
    pub signature: [u8; 64],
}

impl Entry {
    pub fn hash(&self) -> Hash {
        let mut hasher = Sha256::new();
        hasher.update(b"pkm-mesh entry 1\0");
        hasher.update((self.author.device.len() as u64).to_be_bytes());
        hasher.update(self.author.device.as_bytes());
        hasher.update(self.author.incarnation.to_be_bytes());
        hasher.update(self.seq.to_be_bytes());
        hasher.update(self.prev.0);
        hasher.update(self.version.id().0);
        Hash(hasher.finalize().into())
    }

    /// Whether the author's device key signed this entry.
    pub fn verify(&self) -> bool {
        let Some(key) = MemberKey::from_hex(&self.author.device) else {
            return false;
        };
        let Ok(key) = ed25519_dalek::VerifyingKey::from_bytes(&key.0) else {
            return false;
        };
        key.verify_strict(
            &self.hash().0,
            &ed25519_dalek::Signature::from_bytes(&self.signature),
        )
        .is_ok()
    }
}

/// How much of each log a device holds: the entry count and the last
/// entry's hash, per author.
pub type Frontier = BTreeMap<Author, (u64, Hash)>;

/// Why entries from a peer were refused.
#[derive(Debug, PartialEq, Eq)]
pub enum SyncError {
    /// The peer's log of this author differs from ours at the same
    /// position: one of them was restored without a new incarnation, or
    /// tampered with. Nothing from that log is taken.
    Fork { author: Author, seq: u64 },
    /// An entry skips ahead of what we hold.
    Gap { author: Author, seq: u64 },
    /// A parent version is unknown, so the entry cannot be placed.
    UnknownParent { author: Author, seq: u64 },
    /// The entry is not signed by its author's device key.
    BadSignature { author: Author, seq: u64 },
}

/// The heads of a path merged one after the other, as far as they merge.
struct Fold {
    text: String,
    stopped: Option<Stopped>,
}

/// The head that did not merge, and the text it was merged over.
struct Stopped {
    index: usize,
    base: Option<String>,
}

/// A path's shown spelling, its bytes, and the heads shown as copies.
type Resolved = (String, Vec<u8>);

/// The names of one note while [`Replica::rename_links`] puts them together.
#[derive(Default)]
struct Note {
    names: BTreeSet<String>,
    sources: BTreeSet<String>,
    targets: BTreeSet<String>,
    bases: BTreeSet<VersionId>,
}

/// A rename lineage (step 3): a note deleted at `source` while a create
/// with its last bytes (or an edit descending from such a create) appeared
/// at `winner` and possibly at `losers`. Path keys; `base` is the last
/// content version the delete replaced.
struct RenameLink {
    source: String,
    winner: String,
    losers: Vec<String>,
    base: VersionId,
}

/// One device's copy of the vault history and the files it shows.
#[derive(Clone, Debug)]
pub struct Replica {
    me: Author,
    key: std::sync::Arc<DeviceKey>,
    logs: BTreeMap<Author, Vec<(Entry, Hash)>>,
    versions: HashMap<VersionId, Version>,
    /// Version IDs per path identity ([`path_key`]), in arrival order.
    by_path: BTreeMap<String, Vec<VersionId>>,
    /// The log entries that carry each version.
    carriers: HashMap<VersionId, Vec<(Author, u64)>>,
    /// Per removed author: entries from this position on are hidden (see
    /// [`Replica::set_cutoffs`]).
    cutoffs: BTreeMap<Author, u64>,
    /// Compaction floor per author (entries strictly before it are only
    /// metadata: their content may be dropped). `floor[a] <= log len`.
    floor: BTreeMap<Author, u64>,
    /// The highest checkpoint frontier this replica has adopted (proof
    /// that a peer's snapshot is at least this new).
    checkpoint: Frontier,
    /// Versions with no content by design (deletions), counted on
    /// insert so [`Replica::rename_links`] can skip its scan entirely
    /// on a replica that never deleted anything (the common case at
    /// vault scale). Dropped-for-compaction versions have content by
    /// design and never count here (step 3 + B2 merge).
    tombstones: usize,
    /// Per path identity, the other ones where a version goes on from one
    /// there: the only places a rename can have led to.
    moved_to: BTreeMap<String, BTreeSet<String>>,
    /// The same the other way round.
    came_to: BTreeMap<String, BTreeSet<String>>,
    /// The paths of versions whose parent has not come yet, by that parent.
    unplaced: HashMap<VersionId, BTreeSet<String>>,
    /// How many versions are on the longest way back from each version.
    generations: HashMap<VersionId, u32>,
    /// Per path identity, the versions there that no other one replaces.
    tips: BTreeMap<String, BTreeSet<VersionId>>,
    /// The other members, and which of them were asked in vain for bytes that
    /// are missing here. Not saved: after a restart they are asked again.
    peers: BTreeSet<MemberKey>,
    asked: HashMap<VersionId, BTreeSet<MemberKey>>,
    /// The path whose conflict the user is answering ([`Replica::answering`]).
    answering: Option<String>,
}

impl Replica {
    /// A replica with a fresh device key. `label` is only for test output;
    /// the author's device is the key.
    pub fn new(label: &str) -> Self {
        let _ = label;
        Self::with_key(std::sync::Arc::new(DeviceKey::generate()))
    }

    /// A replica that signs its entries with `key`.
    pub fn with_key(key: std::sync::Arc<DeviceKey>) -> Self {
        Self {
            me: Author {
                device: key.member_key().hex(),
                incarnation: 0,
            },
            key,
            logs: BTreeMap::new(),
            versions: HashMap::new(),
            by_path: BTreeMap::new(),
            carriers: HashMap::new(),
            cutoffs: BTreeMap::new(),
            floor: BTreeMap::new(),
            checkpoint: Frontier::new(),
            tombstones: 0,
            generations: HashMap::new(),
            tips: BTreeMap::new(),
            moved_to: BTreeMap::new(),
            came_to: BTreeMap::new(),
            unplaced: HashMap::new(),
            peers: BTreeSet::new(),
            asked: HashMap::new(),
            answering: None,
        }
    }

    pub fn author(&self) -> &Author {
        &self.me
    }

    /// This replica as restored from a backup: the same history, written
    /// from now on under a new incarnation, so its next entries cannot
    /// collide with entries it wrote after the backup.
    pub fn restored(&self) -> Self {
        let mut copy = self.clone();
        let highest = self
            .logs
            .keys()
            .filter(|author| author.device == self.me.device)
            .map(|author| author.incarnation)
            .max()
            .unwrap_or(0)
            .max(self.me.incarnation);
        copy.me.incarnation = highest + 1;
        copy
    }

    /// A restore that wrongly keeps the old incarnation (for tests of fork
    /// detection).
    pub fn restored_without_new_incarnation(&self) -> Self {
        self.clone()
    }

    pub fn frontier(&self) -> Frontier {
        self.logs
            .iter()
            .filter_map(|(author, log)| {
                log.last()
                    .map(|(_, hash)| (author.clone(), (log.len() as u64, *hash)))
            })
            .collect()
    }

    /// The compaction floor: per author, entries before this position
    /// exist only as metadata (hashes kept, content dropped).
    pub fn floor(&self) -> BTreeMap<Author, u64> {
        self.floor.clone()
    }

    /// Whether `peer`'s frontier is at or ahead of our compaction floor
    /// on every shared author (entry-by-entry hash agreement there).
    /// Behind the floor, only a full-state snapshot can converge.
    pub fn frontier_at_or_after_floor(&self, peer: &Frontier) -> bool {
        for (author, &floor) in &self.floor {
            if floor == 0 {
                continue;
            }
            let Some(log) = self.logs.get(author) else {
                continue;
            };
            let Some(&(len, hash)) = peer.get(author) else {
                return false;
            };
            if (len as usize) < floor as usize {
                return false;
            }
            let at = floor as usize - 1;
            if at >= log.len() || log[at].1 != hash {
                // Peer is past the floor but disagrees at it: not behind,
                // a fork — handled by check_frontier, not the snapshot.
                return true;
            }
        }
        true
    }

    /// The checkpoint frontier adopted from a snapshot (empty until then).
    pub fn checkpoint(&self) -> Frontier {
        self.checkpoint.clone()
    }

    /// Checks a peer's frontier against our logs: where both hold an
    /// entry at the same position of the same log, it must be the same
    /// entry. A difference is a fork (a restore that kept its incarnation,
    /// or tampering) and is reported, never skipped, so two devices cannot
    /// silently diverge.
    pub fn check_frontier(&self, peer: &Frontier) -> Result<(), SyncError> {
        for (author, &(len, hash)) in peer {
            let Some(log) = self.logs.get(author) else {
                continue;
            };
            let len = len as usize;
            if len == 0 {
                continue;
            }
            if len <= log.len() {
                // Compaction keeps the whole index (bug B2), so a peer
                // behind the floor still prefix-agrees entry by entry:
                // compare exactly as before compaction.
                if log[len - 1].1 != hash {
                    return Err(SyncError::Fork {
                        author: author.clone(),
                        seq: len as u64 - 1,
                    });
                }
            }
        }
        Ok(())
    }

    /// Entries a peer with `frontier` lacks, in an order it can apply.
    /// Entries of logs whose prefix differs from the peer's are left out
    /// (the peer would refuse them as a fork).
    pub fn missing_for(&self, frontier: &Frontier) -> Vec<Entry> {
        let mut out = Vec::new();
        for (author, log) in &self.logs {
            let start = match frontier.get(author) {
                None => 0,
                Some(&(len, hash)) => {
                    let len = len as usize;
                    if len > log.len() || log[len - 1].1 != hash {
                        continue;
                    }
                    len
                }
            };
            out.extend(log[start..].iter().map(|(entry, _)| entry.clone()));
        }
        // Parents may live in other authors' logs: order by dependency.
        self.dependency_order(out)
    }

    /// Full-state snapshot for a peer behind our compaction floor:
    /// every kept version (with content) as its carrying entry, in
    /// dependency order, plus frontier agreement at the floor. The
    /// receiver adopts only what it can place (see
    /// [`Replica::receive_snapshot`]).
    pub fn snapshot_for(&self, peer: &Frontier) -> Vec<Entry> {
        // Delta snapshot (bug B2): everything the peer lacks after its
        // frontier position, per author — the prefix rounds' job, but
        // without the floor skip, and with loaded bytes attached where
        // the sender still holds them (dropped entries travel as
        // digest-only metadata; the receiver resolves live heads from
        // later rounds/snapshots). Sending the whole history per
        // session made churn sessions crawl (B2 rerun), so the
        // snapshot stays delta-sized like the rounds it replaces.
        let mut out = Vec::new();
        for (author, log) in &self.logs {
            let start = peer.get(author).map_or(0, |(len, _)| *len as usize);
            if start > log.len() {
                continue;
            }
            for (entry, _) in &log[start..] {
                out.push(entry.clone());
            }
        }
        out.sort_by(|x, y| x.author.cmp(&y.author).then(x.seq.cmp(&y.seq)));
        out
    }

    /// Whether these bytes may be used to resolve a held entry: the entry
    /// must verify (the author's signature over its hash) before its
    /// content is trusted to fill a dropped cell. CMR-01: the held-position
    /// early path in [`Replica::receive`]/[`Replica::receive_snapshot`]
    /// previously resolved from replayed bytes with no signature check,
    /// relying solely on the position-hash equality. Verifying here makes
    /// the signature check apply on every path that consumes peer bytes,
    /// not only on first placement.
    fn verifies_before_resolve(entry: &Entry) -> bool {
        entry.verify()
    }

    /// Adopts snapshot entries: entries at or after our floor (or with
    /// unknown positions) merge normally; entries below the floor only
    /// fill dropped content cells and are otherwise ignored. Idempotent
    /// and safe against replays. Returns entries newly placed.
    pub fn receive_snapshot(&mut self, entries: &[Entry]) -> Result<usize, SyncError> {
        let mut placed = 0;
        for entry in entries {
            let id = entry.version.id();
            let floor = self.floor.get(&entry.author).copied().unwrap_or(0);
            let held_len = self.logs.get(&entry.author).map_or(0, |log| log.len()) as u64;
            if entry.seq < floor && entry.seq < held_len {
                // Already held below our floor: only resolve content, and
                // only from an entry that verifies (CMR-01). Resolve the
                // index cell AND every carrying log twin (mesh stress hunt,
                // seed 7): compaction replaces cells per holder, so
                // resolving only `versions[id]` leaves log twins dropped
                // (and vice versa below) — `view` reads the index,
                // `entries_for_versions` and the durable rewrite read the
                // log copies.
                if Self::verifies_before_resolve(entry)
                    && let Some(bytes) = entry.version.content.get()
                {
                    if let Some(version) = self.versions.get(&id) {
                        version.content.resolve(bytes.clone());
                    }
                    if let Some(log) = self.logs.get(&entry.author)
                        && let Some((held, _)) = log.get(entry.seq as usize)
                        && held.version.id() == id
                    {
                        held.version.content.resolve(bytes);
                    }
                }
                continue;
            }
            let before = self.logs.get(&entry.author).map_or(0, |log| log.len());
            let log = self.logs.entry(entry.author.clone()).or_default();
            let position = entry.seq as usize;
            if position < log.len() {
                if log[position].1 != entry.hash() || !Self::verifies_before_resolve(entry) {
                    return Err(SyncError::Fork {
                        author: entry.author.clone(),
                        seq: entry.seq,
                    });
                }
                // Resolve any dropped twin.
                let twin = log[position].0.version.content.clone();
                if let Some(bytes) = entry.version.content.get() {
                    twin.resolve(bytes.clone());
                    // Index twin too (mesh stress hunt, seed 7): cells
                    // replaced per holder by compaction are distinct;
                    // `view`/`merge` read `versions[id]`, so resolving
                    // only the log twin leaves the shown side dropped.
                    if let Some(version) = self.versions.get(&entry.version.id()) {
                        version.content.resolve(bytes);
                    }
                }
                continue;
            }
            if position > log.len() {
                return Err(SyncError::Gap {
                    author: entry.author.clone(),
                    seq: entry.seq,
                });
            }
            let expected_prev = log.last().map_or(Hash([0; 32]), |(_, hash)| *hash);
            if entry.prev != expected_prev {
                return Err(SyncError::Fork {
                    author: entry.author.clone(),
                    seq: entry.seq,
                });
            }
            if !entry.verify() {
                return Err(SyncError::BadSignature {
                    author: entry.author.clone(),
                    seq: entry.seq,
                });
            }
            // A parent below the floor counts as known (its metadata is
            // kept); a parent we have never seen still refuses.
            if entry
                .version
                .parents
                .iter()
                .any(|parent| !self.versions.contains_key(parent))
            {
                return Err(SyncError::UnknownParent {
                    author: entry.author.clone(),
                    seq: entry.seq,
                });
            }
            self.insert(entry.clone());
            let _ = before;
            placed += 1;
        }
        Ok(placed)
    }

    fn dependency_order(&self, entries: Vec<Entry>) -> Vec<Entry> {
        // An entry waits for the one before it in its log and for the parents
        // of its version; parents carried by several entries, for the first.
        // One of those entries may not be here, because the receiver has it: a
        // note from another device, deleted and put back as it was, is a
        // version its own deletion descends from. Such a parent is waited for
        // only as long as something else can go first.
        let mut by_log: BTreeMap<&Author, BTreeMap<u64, usize>> = BTreeMap::new();
        let mut carrying: HashMap<VersionId, Vec<usize>> = HashMap::new();
        let ids: Vec<VersionId> = entries.iter().map(|entry| entry.version.id()).collect();
        for (index, entry) in entries.iter().enumerate() {
            by_log
                .entry(&entry.author)
                .or_default()
                .insert(entry.seq, index);
            carrying.entry(ids[index]).or_default().push(index);
        }
        let elsewhere = |parent: &VersionId| {
            self.carriers.get(parent).is_some_and(|carriers| {
                carriers.iter().any(|(author, seq)| {
                    by_log
                        .get(author)
                        .is_none_or(|entries| !entries.contains_key(seq))
                })
            })
        };
        let mut waits = vec![0usize; entries.len()];
        let mut may_wait = vec![0usize; entries.len()];
        let mut after_entry: Vec<Vec<usize>> = vec![Vec::new(); entries.len()];
        let mut after_version: HashMap<VersionId, Vec<(usize, bool)>> = HashMap::new();
        for log in by_log.values() {
            for (before, next) in log.values().zip(log.values().skip(1)) {
                after_entry[*before].push(*next);
                waits[*next] += 1;
            }
        }
        for (index, entry) in entries.iter().enumerate() {
            for parent in &entry.version.parents {
                if carrying.contains_key(parent) {
                    let held = elsewhere(parent);
                    after_version
                        .entry(*parent)
                        .or_default()
                        .push((index, held));
                    let count = if held { &mut may_wait } else { &mut waits };
                    count[index] += 1;
                }
            }
        }
        // By what is still waited for: nothing, or only what the receiver has.
        let mut ready: BTreeSet<(bool, usize)> = (0..entries.len())
            .filter(|index| waits[*index] == 0)
            .map(|index| (may_wait[index] > 0, index))
            .collect();
        let mut order = Vec::with_capacity(entries.len());
        while let Some((_, index)) = ready.pop_first() {
            order.push(index);
            let freed = after_version.remove(&ids[index]).unwrap_or_default();
            let next = after_entry[index].iter().map(|next| (*next, false));
            for (next, held) in next.chain(freed) {
                // What went first already needs nothing more.
                let was = (may_wait[next] > 0, next);
                let count = if held { &mut may_wait } else { &mut waits };
                count[next] -= 1;
                let waited = ready.remove(&was);
                if waits[next] == 0 && (waited || !held) {
                    ready.insert((may_wait[next] > 0, next));
                }
            }
        }
        // Every entry of a valid replica was placed. Keep the others too, so
        // that the receiver reports the problem.
        let placed: BTreeSet<usize> = order.iter().copied().collect();
        order.extend((0..entries.len()).filter(|index| !placed.contains(index)));
        let mut entries: Vec<Option<Entry>> = entries.into_iter().map(Some).collect();
        order
            .into_iter()
            .filter_map(|index| entries[index].take())
            .collect()
    }

    /// Applies entries from a peer in order. Stops at the first refused
    /// entry; everything before it is kept, so an interrupted or refused
    /// transfer leaves a valid prefix.
    pub fn receive(&mut self, entries: &[Entry]) -> Result<usize, SyncError> {
        let mut applied = 0;
        for entry in entries {
            let log = self.logs.entry(entry.author.clone()).or_default();
            let position = entry.seq as usize;
            if position < log.len() {
                if log[position].1 != entry.hash() || !Self::verifies_before_resolve(entry) {
                    return Err(SyncError::Fork {
                        author: entry.author.clone(),
                        seq: entry.seq,
                    });
                }
                // A re-sent entry resolves a dropped content cell.
                let twin = log[position].0.version.content.clone();
                if let Some(bytes) = entry.version.content.get() {
                    twin.resolve(bytes.clone());
                    // Index twin too (mesh stress hunt, seed 7): cells
                    // replaced per holder by compaction are distinct;
                    // `view`/`merge` read `versions[id]`, so resolving
                    // only the log twin leaves the shown side dropped.
                    if let Some(version) = self.versions.get(&entry.version.id()) {
                        version.content.resolve(bytes);
                    }
                }
                continue;
            }
            if position > log.len() {
                return Err(SyncError::Gap {
                    author: entry.author.clone(),
                    seq: entry.seq,
                });
            }
            let expected_prev = log.last().map_or(Hash([0; 32]), |(_, hash)| *hash);
            if entry.prev != expected_prev {
                return Err(SyncError::Fork {
                    author: entry.author.clone(),
                    seq: entry.seq,
                });
            }
            if !entry.verify() {
                return Err(SyncError::BadSignature {
                    author: entry.author.clone(),
                    seq: entry.seq,
                });
            }
            if entry
                .version
                .parents
                .iter()
                .any(|parent| !self.versions.contains_key(parent))
            {
                // Parents dropped below the floor are metadata-known.
                let known_below_floor = entry.version.parents.iter().all(|parent| {
                    self.versions.contains_key(parent)
                        || self.carriers.get(parent).is_some_and(|cs| {
                            cs.iter()
                                .any(|(a, seq)| *seq < self.floor.get(a).copied().unwrap_or(0))
                        })
                });
                if known_below_floor {
                    self.insert(entry.clone());
                    applied += 1;
                    continue;
                }
                return Err(SyncError::UnknownParent {
                    author: entry.author.clone(),
                    seq: entry.seq,
                });
            }
            self.insert(entry.clone());
            applied += 1;
        }
        Ok(applied)
    }

    fn insert(&mut self, entry: Entry) {
        let mut entry = entry;
        let hash = entry.hash();
        let id = entry.version.id();
        if !self.versions.contains_key(&id) {
            if !entry.version.has_content() {
                self.tombstones += 1;
            }
            let generation = entry
                .version
                .parents
                .iter()
                .filter_map(|parent| self.generations.get(parent))
                .max()
                .map_or(0, |generation| generation + 1);
            self.generations.insert(id, generation);
            let key = path_key(&entry.version.path);
            let tips = self.tips.entry(key.clone()).or_default();
            for parent in &entry.version.parents {
                tips.remove(parent);
            }
            tips.insert(id);
            let mut moves: Vec<(String, String)> = Vec::new();
            for parent in &entry.version.parents {
                match self.versions.get(parent) {
                    Some(from) if from.path == entry.version.path => {}
                    Some(from) => moves.push((path_key(&from.path), key.clone())),
                    None => {
                        self.unplaced
                            .entry(*parent)
                            .or_default()
                            .insert(key.clone());
                    }
                }
            }
            let later = self.unplaced.remove(&id).unwrap_or_default();
            moves.extend(later.into_iter().map(|to| (key.clone(), to)));
            for (from, to) in moves.into_iter().filter(|(from, to)| from != to) {
                self.came_to
                    .entry(to.clone())
                    .or_default()
                    .insert(from.clone());
                self.moved_to.entry(from).or_default().insert(to);
            }
            self.by_path.entry(key).or_default().push(id);
            self.versions.insert(id, entry.version.clone());
        } else {
            // Share one content cell per version id (mesh stress hunt):
            // keep whichever twin still holds bytes. Assigning the
            // index cell into the log copy unconditionally overwrote a
            // loaded log twin with a dropped index cell after a
            // compaction reopen (entries replay in dependency order,
            // index first), so `entries_for_versions` and the durable
            // rewrite saw dropped content the index had already
            // resolved — and vice versa. Resolve the empty twin from
            // the loaded one, then share.
            let held = self.versions[&id].content.clone();
            if entry.version.content.same_cell(&held) {
                // already shared
            } else if entry.version.content.is_loaded() && !held.is_loaded() {
                let bytes = entry.version.content.get().expect("loaded twin bytes");
                held.resolve(bytes);
                entry.version.content = held;
            } else if held.is_loaded() && !entry.version.content.is_loaded() {
                entry.version.content = held;
            } else {
                // Both loaded (same bytes by id) or both dropped
                // (digest-only): share the index cell.
                entry.version.content = held;
            }
        }
        self.carriers
            .entry(id)
            .or_default()
            .push((entry.author.clone(), entry.seq));
        self.logs
            .entry(entry.author.clone())
            .or_default()
            .push((entry, hash));
    }

    fn append(&mut self, version: Version) {
        let log = self.logs.entry(self.me.clone()).or_default();
        let mut entry = Entry {
            author: self.me.clone(),
            seq: log.len() as u64,
            prev: log.last().map_or(Hash([0; 32]), |(_, hash)| *hash),
            version,
            signature: [0; 64],
        };
        entry.signature = self.key.sign(&entry.hash().0);
        self.insert(entry);
    }

    /// How many entries of each incarnation of `device` this replica
    /// holds, for a removal of that device.
    pub fn accepted_from(&self, device: &MemberKey) -> BTreeMap<u32, u64> {
        let hex = device.hex();
        self.logs
            .iter()
            .filter(|(author, _)| author.device == hex)
            .map(|(author, log)| (author.incarnation, log.len() as u64))
            .collect()
    }

    /// The versions at `path` (in any spelling of it) that no other
    /// version there replaces.
    pub fn heads(&self, path: &str) -> Vec<VersionId> {
        let Some(tips) = self.tips.get(&path_key(path)) else {
            return Vec::new();
        };
        if self.cutoffs.is_empty() {
            return tips.iter().copied().collect();
        }
        // A hidden head gives way to its nearest visible ancestors.
        let mut visible = BTreeSet::new();
        let mut stack: Vec<VersionId> = tips.iter().copied().collect();
        let mut seen = BTreeSet::new();
        while let Some(id) = stack.pop() {
            if !seen.insert(id) {
                continue;
            }
            if self.hidden(id) {
                // Not where it was renamed from: that is another path's.
                let here = path_key(path);
                let parents = self.versions[&id].parents.iter().copied();
                stack.extend(parents.filter(|parent| {
                    let parent = self.versions.get(parent);
                    parent.is_some_and(|parent| path_key(&parent.path) == here)
                }));
            } else {
                visible.insert(id);
            }
        }
        // Keep only versions no other visible one descends from.
        let candidates: Vec<VersionId> = visible.iter().copied().collect();
        candidates
            .iter()
            .copied()
            .filter(|id| {
                !candidates
                    .iter()
                    .any(|other| other != id && self.ancestors(*other).contains(id))
            })
            .collect()
    }

    /// Whether every entry carrying `id` lies beyond its author's cutoff.
    fn hidden(&self, id: VersionId) -> bool {
        self.carriers[&id].iter().all(|(author, seq)| {
            self.cutoffs
                .get(author)
                .is_some_and(|cutoff| *seq >= *cutoff)
        })
    }

    /// Hides what removed devices wrote after their removal: entries of
    /// `author` from position `cutoff` on stay in the history (so later
    /// entries built on them still fit) but never show in the view. A
    /// device that learns of a removal calls this, so every device that
    /// knows the same membership shows the same files.
    pub fn set_cutoffs(&mut self, cutoffs: BTreeMap<Author, u64>) {
        self.cutoffs = cutoffs;
    }

    /// The authors whose entries this replica holds.
    pub fn authors(&self) -> impl Iterator<Item = &Author> {
        self.logs.keys()
    }

    /// Every known path in the replica, sorted: view paths and
    /// tombstone/rename-source paths alike (the `by_path` index keys,
    /// spelled as the view spells them). Inspection tools use this to
    /// enumerate history without guessing paths from the vault files.
    pub fn paths(&self) -> Vec<String> {
        self.by_path
            .keys()
            .map(|key| self.spelling_of(key).unwrap_or_else(|| key.clone()))
            .collect()
    }

    /// The spelling of a path-key: the newest spelling any version at
    /// the key carries (case renames change it under the same key).
    fn spelling_of(&self, key: &str) -> Option<String> {
        self.by_path.get(key).and_then(|ids| {
            ids.iter()
                .rev()
                .find_map(|id| self.versions.get(id).map(|version| version.path.clone()))
        })
    }

    /// A note's retained versions (T17), newest first.
    ///
    /// This is the one place history retention is read: log compaction
    /// (bug B2, `docs/bugs/2026-12-11-sync.md`) decides which versions a
    /// device keeps, and version history then shows exactly what is
    /// retained — a compacted-away version disappears from this list
    /// rather than breaking anything. Both heads of a pending conflict
    /// are versions here, like every other retained version. Hidden
    /// versions (written by a removed device after its cutoff) are left
    /// out, as they are from the view. A deletion is a version with no
    /// bytes: it lists with the size of the bytes it deleted, and reads
    /// back as empty; restoring it is the caller's ordinary edit of the
    /// empty content. Mesh entries carry no clock, so `time` is empty;
    /// `device` is the writing author's incarnation label, which hosts
    /// may replace with the roster name.
    ///
    /// Order is topological: a version always follows the versions that
    /// descend from it, so the listing is the same on every device
    /// holding the same history. Ties follow version-ID order.
    ///
    /// A long history is thinned (see [`Replica::history`]): the saves of
    /// someone typing are a version a second.
    pub fn note_versions(&self, path: &str) -> Vec<pkm_core::versions::NoteVersion> {
        // History follows a rename lineage: versions recorded at the old
        // path and at losing rename targets list under the winning name
        // (step 3), so the other name stays visible here.
        self.history(&self.lineage_groups(&path_key(path)))
            .into_iter()
            .filter(|id| self.versions[id].content_loaded())
            .map(|id| pkm_core::versions::NoteVersion {
                revision: version_revision(self, id),
                time: String::new(),
                device: self
                    .carriers
                    .get(&id)
                    .and_then(|carriers| carriers.first())
                    .map(|(author, _)| author_label(author))
                    .unwrap_or_default(),
                size: version_size(self, id),
            })
            .collect()
    }

    /// One retained version's bytes by its listing revision (T17), or
    /// `None` when this replica holds no version of `path` with that
    /// revision, or no longer its bytes. A deletion version reads back as
    /// empty bytes.
    pub fn read_note_version(&self, path: &str, revision: &str) -> Option<Vec<u8>> {
        // Versions anywhere in the path's rename lineage (step 3).
        let key = path_key(path);
        let mut owned: Vec<VersionId> = Vec::new();
        for group in self.lineage_groups(&key) {
            if let Some(group_ids) = self.by_path.get(&group) {
                owned.extend(group_ids.iter().copied());
            }
        }
        owned.sort();
        owned.dedup();
        let ids = &owned;
        for id in ids {
            if self.hidden(*id) {
                continue;
            }
            if version_revision(self, *id) == revision
                && let Some(bytes) = self.versions[id].content_bytes()
            {
                return Some(bytes.to_vec());
            }
        }
        // Bytes that compaction dropped are not here: never an empty note.
        if ids
            .iter()
            .any(|id| self.versions[id].has_content() && version_revision(self, *id) == revision)
        {
            return None;
        }
        // A deletion version names its ancestor's revision but reads back
        // as empty; only when no content version carries the revision.
        for id in ids {
            if !self.hidden(*id)
                && !self.versions[id].has_content()
                && version_revision(self, *id) == revision
            {
                return Some(Vec::new());
            }
        }
        None
    }

    fn ancestors(&self, id: VersionId) -> BTreeSet<VersionId> {
        let mut seen = BTreeSet::new();
        let mut stack = vec![id];
        while let Some(next) = stack.pop() {
            if seen.insert(next) {
                stack.extend(self.versions[&next].parents.iter().copied());
            }
        }
        seen
    }

    /// Every version in `ids` or before one of them.
    fn history_of(&self, ids: &[VersionId]) -> HashSet<VersionId> {
        let mut seen = HashSet::new();
        let mut stack = ids.to_vec();
        while let Some(next) = stack.pop() {
            if seen.insert(next) {
                stack.extend(self.versions[&next].parents.iter().copied());
            }
        }
        seen
    }

    /// The nearest common ancestors of all `heads`, in version-id order.
    /// Criss-cross histories have *two* (neither is an ancestor of the
    /// other — each branch merged the other). [`Replica::merge`] builds
    /// a virtual base from them (see there); the other callers
    /// (spelling, keep set, wants, pending record) use the candidates
    /// directly. Empty when the heads share no ancestor.
    fn merge_bases(&self, heads: &[VersionId]) -> Vec<VersionId> {
        let groups: Vec<&[VersionId]> = heads.iter().map(std::slice::from_ref).collect();
        self.nearest_common(&groups)
    }

    /// The single nearest common ancestor of all `heads`, if there is
    /// one. With several (criss-cross), the smallest-digest candidate —
    /// a pure function of the log, used only where a single id is
    /// needed (spelling, keep set, the pending record's base). The
    /// merge itself uses [`Replica::merge_bases`] and a virtual base.
    fn merge_base(&self, heads: &[VersionId]) -> Option<VersionId> {
        let nearest = self.merge_bases(heads);
        match nearest.as_slice() {
            [] => None,
            [one] => Some(*one),
            many => {
                let mut best: Option<(Vec<u8>, VersionId)> = None;
                for candidate in many {
                    let key = self.versions[candidate]
                        .content
                        .content_digest()
                        .map(|digest| digest.to_vec())
                        .unwrap_or_default();
                    let better = match &best {
                        None => true,
                        Some((best_key, best_id)) => {
                            key < *best_key || (key == *best_key && *candidate < *best_id)
                        }
                    };
                    if better {
                        best = Some((key, *candidate));
                    }
                }
                best.map(|(_, id)| id)
            }
        }
    }

    /// What `path` shows on its own: the spelling it is shown under (the
    /// winning head's) and merged content or the winning head's. `None`
    /// when deleted. A head that cannot merge is not shown as a copy: the
    /// conflict pends in [`Replica::pending_conflict`].
    fn resolve(&self, path: &str) -> Option<Resolved> {
        let heads = self.heads(path);
        let live = self.distinct_live(&heads);
        let first = *live.first()?;
        let shown = self.spelling(&live);
        let content = |id: &VersionId| -> Option<Vec<u8>> {
            self.versions[id]
                .content_bytes()
                .map(|bytes| bytes.to_vec())
        };
        if live.len() == 1 {
            // Dropped live content surfaces as absent until a snapshot
            // re-sends it; compaction never drops live heads, so a
            // loaded cell is guaranteed here in practice.
            return content(&first).map(|bytes| (shown, bytes));
        }
        match self.fold(&shown, &live) {
            Some(fold) => Some((shown, fold.text.into_bytes())),
            None => content(&first).map(|bytes| (shown, bytes)),
        }
    }

    /// The heads with content that what a path shows is made of. An edit
    /// concurrent with a deletion wins. Heads with the same bytes (the same
    /// change made on two devices, with different histories) are one file, not
    /// a conflict.
    ///
    /// Deterministic order (mesh stress hunt): `heads` is in by_path arrival
    /// order, which a compaction reopen reorders. The shown side, the spelling
    /// tie-break, the merge and the pending record's sides must not depend on
    /// it, or identical logs show different files after a restart.
    ///
    /// When no device has the bytes of any head, the newest version that can
    /// still be read comes first, so that the note can be shown and answered.
    pub(crate) fn distinct_live(&self, heads: &[VersionId]) -> Vec<VersionId> {
        let mut live = self.live(heads);
        let mut seen = BTreeSet::new();
        live.retain(|id| {
            let key = match self.versions[id].content.content_digest() {
                Some(digest) => digest.to_vec(),
                None => self.versions[id]
                    .content_bytes()
                    .map(|bytes| bytes.to_vec())
                    .unwrap_or_default(),
            };
            seen.insert(key)
        });
        if live
            .iter()
            .all(|id| !self.versions[id].content_loaded() && self.nobody_has(id))
        {
            live.splice(0..0, self.readable_before(&live));
        }
        live
    }

    /// The spelling a path is shown under when its live heads disagree: a
    /// spelling that differs from their common ancestor's is a deliberate
    /// rename (by case) and wins over the old one; among several, and
    /// without an ancestor, the lowest version ID decides.
    fn spelling(&self, live: &[VersionId]) -> String {
        let path = |id: &VersionId| &self.versions[id].path;
        let first = path(&live[0]);
        if live.iter().all(|id| path(id) == first) {
            return first.clone();
        }
        let Some(base) = self.merge_base(live) else {
            return first.clone();
        };
        let old = path(&base);
        live.iter()
            .map(path)
            .find(|spelling| *spelling != old)
            .unwrap_or(first)
            .clone()
    }

    fn merge(&self, path: &str, live: &[VersionId]) -> Option<Vec<u8>> {
        self.fold(path, live)
            .filter(|fold| fold.stopped.is_none())
            .map(|fold| fold.text.into_bytes())
    }

    /// Merges the heads one after the other, in version-id order: a pure
    /// function of the log, however the heads arrived. It stops at the first
    /// one that changed the same words as those before it. `None` for what is
    /// never merged as text, and when the first head's bytes are missing.
    fn fold(&self, path: &str, live: &[VersionId]) -> Option<Fold> {
        if !keep::merges(path) {
            return None;
        }
        // In the order they came in, that of `live`: [`Replica::sides`] counts
        // in it.
        let ordered = live;
        let text = |id: &VersionId| -> Option<String> {
            let bytes = self.versions[id].content_bytes()?;
            std::str::from_utf8(&bytes).ok().map(str::to_owned)
        };
        let mut merged = text(ordered.first()?)?;
        // Each head over what it shares with the ones merged before it: over
        // one base for all of them, what two of three devices already had
        // from each other would look like changes to the same words.
        for (index, bases) in self.fold_bases(ordered).into_iter().enumerate() {
            let head = ordered[index + 1];
            let base = self.base_text(path, &bases);
            let outcome = match (&base, text(&head)) {
                (Some(base), Some(theirs)) => keep::merge3(path, base, &merged, &theirs),
                _ => pkm_core::merge::Merge::Conflict,
            };
            match outcome {
                pkm_core::merge::Merge::Clean(text) => merged = text,
                pkm_core::merge::Merge::Conflict => {
                    return Some(Fold {
                        text: merged,
                        stopped: Some(Stopped {
                            index: index + 1,
                            base,
                        }),
                    });
                }
            }
        }
        Some(Fold {
            text: merged,
            stopped: None,
        })
    }

    /// The two sides of the pending conflict at `path`: the bytes shown, and
    /// the head that did not merge with them, by its place in `live`. Heads
    /// after it were not looked at yet; they stay heads until this is settled.
    fn sides(&self, path: &str, live: &[VersionId]) -> Option<(Vec<u8>, usize, Option<String>)> {
        match self.fold(path, live) {
            Some(Fold {
                text,
                stopped: Some(stopped),
            }) => Some((text.into_bytes(), stopped.index, stopped.base)),
            Some(_) => None,
            None => {
                let shown = self.versions[live.first()?].content_bytes()?;
                let base = self.merge_bases(&live[..live.len().min(2)]);
                Some((shown.to_vec(), 1, self.base_text(path, &base)))
            }
        }
    }

    /// The device id that wrote `id`, smallest carrier first; the empty
    /// string for a version no log carries here. Rename ties break toward
    /// the smaller device id, then the smaller version id.
    fn carrier_device(&self, id: VersionId) -> String {
        self.carriers
            .get(&id)
            .and_then(|carriers| {
                carriers
                    .iter()
                    .map(|(author, _)| author.device.clone())
                    .min()
            })
            .unwrap_or_default()
    }

    /// The nearest content versions a deletion replaced: BFS over parents,
    /// stopping at the first content versions met (a merge delete may name
    /// several). Empty when the chain holds none.
    fn deleted_base(&self, tombstone: VersionId) -> Vec<VersionId> {
        let mut seen = BTreeSet::new();
        let mut found = Vec::new();
        let mut stack: Vec<VersionId> = self.versions[&tombstone].parents.clone();
        while let Some(id) = stack.pop() {
            if !seen.insert(id) {
                continue;
            }
            let Some(version) = self.versions.get(&id) else {
                continue;
            };
            if version.has_content() {
                found.push(id);
            } else {
                stack.extend(version.parents.iter().copied());
            }
        }
        found.sort();
        found.dedup();
        found
    }

    /// The versions whose text went into `id`. Not what lies behind a deletion:
    /// a file that came back after one goes on from it too, but its text does
    /// not have what was deleted.
    fn texts_in(&self, id: VersionId) -> BTreeSet<VersionId> {
        let mut seen = BTreeSet::from([id]);
        let mut stack = vec![id];
        while let Some(next) = stack.pop() {
            for parent in &self.versions[&next].parents {
                let text = self.versions.get(parent).is_some_and(Version::has_content);
                if text && seen.insert(*parent) {
                    stack.push(*parent);
                }
            }
        }
        seen
    }

    /// Whether the text of `shown` goes on from `roots` and from nothing else,
    /// under whatever name. Not when it was deleted between: what comes back
    /// is another note, also once an edit by a device that had not heard of
    /// the deletion is merged into it. The Trash syncs as a folder, so a
    /// deletion may also be a move into it.
    pub(crate) fn goes_on_from(&self, shown: &VersionId, roots: &BTreeSet<VersionId>) -> bool {
        let text = |id: &VersionId| self.versions.get(id).is_some_and(Version::has_content);
        let (mut seen, mut stack) = (BTreeSet::new(), vec![*shown]);
        let mut found = false;
        while let Some(next) = stack.pop() {
            if !seen.insert(next) {
                continue;
            }
            let Some(version) = self.versions.get(&next) else {
                return false;
            };
            if in_trash(&version.path) {
                return false;
            }
            // What was before the sharing does not matter.
            if roots.contains(&next) {
                found = true;
                continue;
            }
            // A rename leaves a deletion at the old name, which a later file
            // there goes on from too, beside the text it had elsewhere.
            let before = stack.len();
            stack.extend(version.parents.iter().filter(|id| text(id)));
            if stack.len() == before {
                return false;
            }
        }
        found
    }

    /// The names (as [`path_key`]) under which the file that was `root` may
    /// be now: its own, and those it was moved to.
    pub(crate) fn names_since(&self, root: &VersionId) -> BTreeSet<String> {
        let Some(version) = self.versions.get(root) else {
            return BTreeSet::new();
        };
        let mut near = vec![path_key(&version.path)];
        let mut names = BTreeSet::from_iter(near.clone());
        while let Some(name) = near.pop() {
            for other in self.moved_to.get(&name).into_iter().flatten() {
                if names.insert(other.clone()) {
                    near.push(other.clone());
                }
            }
        }
        names
    }

    /// Whether what is at `target` came from `base`, a version at another path.
    fn came_from(&self, target: &str, base: &VersionId) -> bool {
        self.heads(target)
            .into_iter()
            .any(|head| self.texts_in(head).contains(base))
    }

    /// Rename lineages across all path groups (step 3). A rename is a delete
    /// at the old path plus a create at the new one that goes on from what was
    /// there ([`crate::disk::reconcile`] writes it so). Equal bytes alone say
    /// nothing: empty notes and copies of one template have them too.
    /// Deterministic: depends only on the version graph and author device ids,
    /// never on arrival order or clocks.
    fn rename_links(&self) -> Vec<RenameLink> {
        self.links_from(self.moved_to.keys())
    }

    /// [`Replica::rename_links`] of the note at `key` alone, whatever its names
    /// were: nothing else is looked at, so it costs the same in any vault.
    fn rename_links_of(&self, key: &str) -> Vec<RenameLink> {
        let mut names = BTreeSet::from([key.to_owned()]);
        let mut near = vec![key.to_owned()];
        while let Some(name) = near.pop() {
            let next = [&self.moved_to, &self.came_to].map(|moves| moves.get(&name));
            for other in next.into_iter().flatten().flatten() {
                if names.insert(other.clone()) {
                    near.push(other.clone());
                }
            }
        }
        names.retain(|name| self.moved_to.contains_key(name));
        self.links_from(names.iter())
    }

    fn links_from<'a>(&self, sources: impl Iterator<Item = &'a String>) -> Vec<RenameLink> {
        if self.tombstones == 0 || self.moved_to.is_empty() {
            return Vec::new();
        }
        let live = |key: &str| {
            let heads = self.heads(key).into_iter();
            heads.filter(|id| self.versions[id].has_content())
        };
        // Per source its bases and its targets.
        let mut candidates: Vec<(String, BTreeSet<VersionId>, Vec<String>)> = Vec::new();
        for source in sources {
            // What each deletion there was made on, when that is one version.
            let bases: BTreeSet<VersionId> = self
                .heads(source)
                .into_iter()
                .filter(|id| !self.versions[id].has_content())
                .filter_map(|tombstone| match self.deleted_base(tombstone)[..] {
                    [base] => Some(base),
                    _ => None,
                })
                .collect();
            if bases.is_empty() {
                continue;
            }
            // What is at the old path now may itself have come from a target:
            // renamed there and back. Then that one is no target.
            let back: BTreeSet<String> = live(source)
                .flat_map(|id| self.ancestors(id))
                .map(|id| path_key(&self.versions[&id].path))
                .collect();
            let mut near = vec![source.clone()];
            let mut targets = BTreeSet::new();
            while let Some(from) = near.pop() {
                for target in self.moved_to.get(&from).into_iter().flatten() {
                    if target != source
                        && !back.contains(target)
                        && !targets.contains(target)
                        && bases.iter().any(|base| self.came_from(target, base))
                    {
                        targets.insert(target.clone());
                        near.push(target.clone());
                    }
                }
            }
            // One that is gone again (renamed twice, or deleted) counts only
            // when nothing is left: it must not take a living one with it.
            let mut targets: Vec<String> = targets.into_iter().collect();
            if targets.iter().any(|target| live(target).next().is_some()) {
                targets.retain(|target| live(target).next().is_some());
            }
            if !targets.is_empty() {
                candidates.push((source.clone(), bases, targets));
            }
        }
        // All names one note ever had belong together (renamed twice, renamed on
        // two devices, written on under each of them): one decision for all, or
        // the winner of one would be hidden by another.
        let mut notes: Vec<Note> = Vec::new();
        let mut note_of: BTreeMap<String, usize> = BTreeMap::new();
        for (source, bases, targets) in candidates {
            let mut note = Note {
                names: targets.iter().cloned().chain([source.clone()]).collect(),
                targets: targets.into_iter().collect(),
                sources: BTreeSet::from([source]),
                bases,
            };
            let others: BTreeSet<usize> = note
                .names
                .iter()
                .filter_map(|name| note_of.get(name).copied())
                .collect();
            for other in others {
                let other = std::mem::take(&mut notes[other]);
                note.names.extend(other.names);
                note.targets.extend(other.targets);
                note.sources.extend(other.sources);
                note.bases.extend(other.bases);
            }
            for name in &note.names {
                note_of.insert(name.clone(), notes.len());
            }
            notes.push(note);
        }
        let mut links: Vec<RenameLink> = Vec::new();
        for note in notes {
            // The nearest one that all the texts go on from: over any other, what
            // one of them never had would look deleted. The other side of a
            // conflict has none with the side that was moved. Without one, every
            // name stays, as a note of its own.
            let histories: Vec<BTreeSet<VersionId>> = note
                .names
                .iter()
                .flat_map(|name| live(name))
                .map(|id| self.texts_in(id))
                .collect();
            let shared = |id: &&VersionId| histories.iter().all(|seen| seen.contains(id));
            let Some(base) = note
                .bases
                .iter()
                .filter(shared)
                .max_by_key(|id| (self.generation(id), **id))
                .copied()
            else {
                continue;
            };
            // The name of the smallest (carrier device, version id) of the
            // versions that began one. Not of its heads: the winner must not
            // move just because somebody writes in it. And not a name that was
            // itself given up.
            let begun = |target: &&String| {
                let first = self.by_path[*target]
                    .iter()
                    .filter(|id| !self.hidden(**id))
                    .filter(|id| {
                        !self.versions[*id].parents.iter().any(|parent| {
                            self.versions
                                .get(parent)
                                .is_some_and(|parent| path_key(&parent.path) == **target)
                        })
                    })
                    .map(|id| {
                        let stray = !self.texts_in(*id).contains(&base);
                        (stray, self.carrier_device(*id), *id)
                    })
                    .min();
                (first, (*target).clone())
            };
            let last = note.targets.difference(&note.sources);
            let Some(winner) = last.min_by_key(begun).cloned() else {
                continue;
            };
            let mut losers: Vec<String> = note.names.into_iter().collect();
            losers.retain(|name| *name != winner);
            let source = losers.remove(0);
            links.push(RenameLink {
                source,
                winner,
                losers,
                base,
            });
        }
        links.sort_by(|a, b| a.source.cmp(&b.source));
        links
    }

    /// The bytes a collapse shows at the winner, when the lineage collapses
    /// cleanly: the source's resolved edit over the base bytes, the winner
    /// group's own bytes when they already descend from the source edits,
    /// or a clean three-way merge of the source, winner and loser edits
    /// over the base. `None` (no collapse; both paths stay visible, nothing
    /// lost) when any group pends a conflict, or the merge refuses. A
    /// winner group with no live heads was deleted after the rename:
    /// `Some(None)` — the whole lineage stays hidden, the delete stands.
    fn renamed_content(&self, link: &RenameLink) -> Option<Option<Vec<u8>>> {
        let winner_live: Vec<VersionId> = self
            .heads(&link.winner)
            .into_iter()
            .filter(|id| self.versions[id].has_content())
            .collect();
        if winner_live.is_empty() && !self.heads(&link.winner).is_empty() {
            // The delete stands for what it was made on. An edit it did not
            // know wins over it, as it does over any deletion.
            let known: BTreeSet<VersionId> = self
                .heads(&link.winner)
                .into_iter()
                .flat_map(|head| self.texts_in(head))
                .collect();
            let unknown = std::iter::once(&link.source)
                .chain(&link.losers)
                .flat_map(|key| self.heads(key))
                .any(|id| {
                    let version = &self.versions[&id];
                    version.has_content()
                        && version.content.content_digest()
                            != self.versions[&link.base].content.content_digest()
                        && !known.contains(&id)
                });
            return if unknown { None } else { Some(None) };
        }
        if self.conflict_live(&link.source).is_some()
            || self.conflict_live(&link.winner).is_some()
            || link
                .losers
                .iter()
                .any(|loser| self.conflict_live(loser).is_some())
        {
            return None;
        }
        if [&link.source, &link.winner]
            .into_iter()
            .chain(&link.losers)
            .any(|key| self.is_waiting(key))
        {
            return None;
        }
        // A dropped base (compaction, B2) cannot merge here: no
        // collapse, both paths stay visible, nothing is lost. A later
        // session re-fetches the base (fetch-on-demand) and the next
        // reconcile collapses then.
        let base_arc = self.versions[&link.base].content_bytes()?;
        let base_bytes: &[u8] = &base_arc;
        let winner_content = self.resolve(&link.winner)?.1;
        // What the winner already goes on from is in its text. Every other
        // edit still has to come in, also one that arrived later.
        let known: BTreeSet<VersionId> = self
            .heads(&link.winner)
            .into_iter()
            .flat_map(|head| self.texts_in(head))
            .collect();
        let new_there = |key: &str| {
            let live = self.live(&self.heads(key));
            !live.iter().all(|id| known.contains(id))
        };
        // Loser groups that merely renamed carry the base bytes; only a
        // loser whose resolved bytes moved past them takes part.
        let mut divergent: Vec<Vec<u8>> = Vec::new();
        for loser in link.losers.iter().filter(|loser| new_there(loser)) {
            if let Some((_, content)) = self.resolve(loser)
                && content != base_bytes
            {
                divergent.push(content);
            }
        }
        let source_content = if new_there(&link.source) {
            self.resolve(&link.source)?.1
        } else {
            base_bytes.to_vec()
        };
        if source_content == base_bytes && divergent.is_empty() {
            return Some(Some(winner_content));
        }
        if winner_content == base_bytes && divergent.is_empty() {
            return Some(Some(source_content));
        }
        // Several sides edited past the base: merge them all over it, in a
        // fixed order (source, winner, losers by path), or stay split.
        let mut sides: Vec<Vec<u8>> = vec![source_content, winner_content];
        sides.extend(divergent);
        let mut merged: Option<String> = None;
        for side in &sides {
            if pkm_core::is_binary_content(&link.winner, side)
                || pkm_core::is_binary_content(&link.winner, base_bytes)
            {
                return None;
            }
            let base = std::str::from_utf8(base_bytes).ok()?;
            let theirs = std::str::from_utf8(side).ok()?;
            merged = Some(match merged {
                None => theirs.to_owned(),
                Some(ours) => match keep::merge3(&link.winner, base, &ours, theirs) {
                    pkm_core::merge::Merge::Clean(text) => text,
                    pkm_core::merge::Merge::Conflict => return None,
                },
            });
        }
        Some(Some(merged?.into_bytes()))
    }

    /// Every path group in the rename lineage of `key` (itself, its rename
    /// source, and the competing targets), for history lookups.
    fn lineage_groups(&self, key: &str) -> Vec<String> {
        let mut groups = vec![key.to_owned()];
        for link in self.rename_links_of(key) {
            if link.source == key || link.winner == key || link.losers.iter().any(|l| l == key) {
                groups.push(link.source);
                groups.push(link.winner);
                groups.extend(link.losers.iter().cloned());
            }
        }
        groups.sort();
        groups.dedup();
        groups
    }

    /// The files this replica shows: path to bytes. The same entries give
    /// the same view on every device. A conflicted path shows its
    /// deterministic side (the lowest head's bytes); the other side pends
    /// as a record ([`Replica::pending_conflict`]) and no copy file exists.
    /// A rename and a concurrent edit (or a second rename) collapse to one
    /// file at the winning name: see [`Replica::rename_links`].
    pub fn view(&self) -> BTreeMap<String, Vec<u8>> {
        let links = self.rename_links();
        let mut hidden: BTreeSet<String> = BTreeSet::new();
        let mut winners: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        for link in &links {
            if let Some(outcome) = self.renamed_content(link) {
                hidden.insert(link.source.clone());
                hidden.extend(link.losers.iter().cloned());
                if let Some(content) = outcome
                    && let Some((path, _)) = self.resolve(&link.winner)
                {
                    winners.insert(path_key(&path), content);
                }
            }
        }
        let mut files = BTreeMap::new();
        for key in self.by_path.keys() {
            if hidden.contains(key) {
                continue;
            }
            if let Some((path, content)) = self.resolve(key) {
                files.insert(path, winners.get(key).cloned().unwrap_or(content));
            }
        }
        files
    }

    /// The pending-conflict record at `path`, if its live heads cannot
    /// merge: both versions, the overlapping ranges, the kind, and the
    /// heads. The shown side is the lowest version id's bytes, with every
    /// following head merged in up to the one that does not merge, on every
    /// device; that one is the other side. `None` when clean or deleted.
    pub fn pending_conflict(&self, path: &str) -> Option<pkm_core::merge::PendingConflict> {
        let (shown_path, live) = self.conflict_live(path)?;
        if live.len() < 2 {
            return None;
        }
        // The base and the sides of the merge itself, so the ranges are what it
        // refused.
        let (shown, index, base_text) = self.sides(&shown_path, &live)?;
        let other = self.versions[&live[index]]
            .content_bytes()
            .map(|bytes| bytes.to_vec())
            .unwrap_or_default();
        let heads: Vec<String> = live.iter().map(|id| id.hex()).collect();
        // Binary follows the vault's file classification, not UTF-8
        // validity alone: a `.png` (even with valid-UTF-8 toy bytes) or a
        // NUL-bearing `.md` never text-merges, so its record is binary.
        let binary = pkm_core::is_binary_content(&shown_path, &shown)
            || pkm_core::is_binary_content(&shown_path, &other);
        let info = match (
            &base_text,
            std::str::from_utf8(&shown),
            std::str::from_utf8(&other),
        ) {
            (Some(base), Ok(s), Ok(o)) if !binary => {
                pkm_core::hearth::conflict_info_for_path(&shown_path, base, s, o)
            }
            _ => None,
        };
        let no_base = base_text.is_none();
        let mut record = match info {
            Some(info) => pkm_core::merge::PendingConflict::new(&shown_path, heads.clone(), info),
            None => pkm_core::merge::PendingConflict {
                path: shown_path.clone(),
                base: base_text,
                shown: String::from_utf8_lossy(&shown).into_owned(),
                other: String::from_utf8_lossy(&other).into_owned(),
                ranges: Vec::new(),
                kind: if no_base && !binary {
                    pkm_core::merge::ConflictKindHead::NoBase
                } else {
                    pkm_core::merge::ConflictKindHead::BinaryOrKind
                },
                heads: heads.clone(),
                binary,
            },
        };
        if binary {
            record.binary = true;
            record.kind = pkm_core::merge::ConflictKindHead::BinaryOrKind;
            record.ranges = Vec::new();
        }
        Some(record)
    }

    /// Every pending conflict in this replica, sorted by path.
    pub fn pending_conflicts(&self) -> Vec<pkm_core::merge::PendingConflict> {
        let mut out = Vec::new();
        for key in self.by_path.keys() {
            if let Some(record) = self.pending_conflict(key) {
                out.push(record);
            }
        }
        out.sort_by(|a, b| a.path.cmp(&b.path));
        out
    }

    /// The live, distinct-bytes heads at `path` when they cannot merge
    /// cleanly: `(shown spelling, heads sorted)`.
    fn conflict_live(&self, path: &str) -> Option<(String, Vec<VersionId>)> {
        let live = self.distinct_live(&self.heads(path));
        if live.len() < 2 {
            return None;
        }
        // Not known yet rather than in conflict.
        if self.is_waiting(path) {
            return None;
        }
        let shown = self.spelling(&live);
        if self.merge(&shown, &live).is_some() {
            return None;
        }
        Some((shown, live))
    }

    /// Answers the pending conflict at `path` with a new version whose
    /// parents are the heads it was about: the shown side again for `KeepShown`, the
    /// other side for `KeepOther`/`KeepBoth`. The answer reaches every device
    /// and the side not kept stays reachable in history. Without a version of
    /// its own the shown side would pend again at the next look.
    pub fn resolve_pending(&mut self, path: &str, choice: pkm_core::merge::ConflictChoice) -> bool {
        use pkm_core::merge::ConflictChoice;
        let Some((shown, live)) = self.conflict_live(path) else {
            return false;
        };
        let Some((shown_bytes, index, _)) = self.sides(&shown, &live) else {
            return false;
        };
        // A head after these two was not asked about: it stays one. What
        // stands in for a head nobody can read is none itself.
        let heads = self.heads(path);
        let mut parents = live[..=index].to_vec();
        parents.retain(|id| heads.contains(id));
        parents.sort();
        if choice == ConflictChoice::KeepShown {
            self.append(Version::new(shown, parents, Some(shown_bytes)));
            return true;
        }
        // The other side's bytes may be on no device any more
        // ([`Replica::is_waiting`]). Then it cannot be kept, and never is an
        // empty version appended in its place: refuse and append nothing.
        let Some(other) = self.versions[&live[index]].content_bytes() else {
            return false;
        };
        if choice == ConflictChoice::KeepBoth
            && self
                .pending_conflict(path)
                .is_some_and(|record| record.binary)
        {
            // Binary keep-both (step 3): the shown side stays at the path
            // and the other side becomes a sibling file, its name chosen
            // at resolve time from what the view holds now — never before,
            // and never a `(conflict, …)` copy name.
            let taken: BTreeSet<String> = self.view().keys().map(|p| path_key(p)).collect();
            let sibling = free_sibling(&shown, &taken);
            // Settle the path itself first: the shown side as a new version
            // descending from both heads, so the record clears everywhere
            // instead of pending against the appended sibling alone.
            self.append(Version::new(
                shown.clone(),
                parents.clone(),
                Some(shown_bytes),
            ));
            self.append(Version::new(sibling, parents, Some(other.to_vec())));
            return true;
        }
        // The shown side can hold the changes of heads that merge with the
        // other side just as well. The choice was not about those: they are
        // merged into the answer. One that merges with the other side alone,
        // but not together with those before it, stays a head, and the next
        // look asks about it.
        let chosen = live[index];
        let mut answer = other.to_vec();
        let mut with = vec![chosen];
        for id in &live[..index] {
            with.push(*id);
            if let Some(merged) = self.merge(&shown, &with) {
                answer = merged;
                continue;
            }
            with.pop();
            if self.merge(&shown, &[*id, chosen]).is_some() {
                parents.retain(|parent| parent != id);
            }
        }
        self.append(Version::new(shown, parents, Some(answer)));
        true
    }

    /// Records the user's write of `path` (`None` deletes it). A write
    /// that leaves the view unchanged records nothing. Writing a
    /// conflicted path goes on from the shown side; the conflict stays open.
    pub fn write(&mut self, path: &str, content: Option<Vec<u8>>) {
        // Only this path is looked at, so a write costs the same in a vault
        // of ten notes or ten thousand.
        if let Some((shown, current)) = self.resolve(path) {
            // Writing another spelling of the path (`plan.md` for `Plan.md`)
            // renames it: on Windows and Android they are one file.
            if content.as_ref() != Some(&current) || (content.is_some() && shown != path) {
                self.settle(path, content);
            }
            return;
        }
        if content.is_some() {
            self.settle(path, content);
        }
    }

    /// While `path` is given, what is written there from the vault folder
    /// answers its conflict: the user was shown both sides and chose that
    /// text. Any other save leaves the conflict open.
    pub fn answering(&mut self, path: Option<&str>) {
        self.answering = path.map(path_key);
    }

    /// The versions the view of `path` shows: its heads (after hiding),
    /// or for a conflict copy the version it shows. The base of an edit
    /// later made to that file on disk.
    pub fn shows(&self, path: &str) -> Vec<VersionId> {
        let key = path_key(path);
        let mut shown = self.heads(path);
        // Of several heads in conflict, those the user was not shown: what is
        // written here goes on from the shown side and leaves the question
        // open. A side nobody can read any more is no question.
        if let Some((spelling, live)) = self.conflict_live(path)
            && let Some((_, index, _)) = self.sides(&spelling, &live)
        {
            let from = index + usize::from(!self.versions[&live[index]].content_loaded());
            shown.retain(|id| !live[from..].contains(id));
        }
        // A collapsed rename winner is edited on disk from both groups'
        // heads: the next write then descends from the source edit too,
        // so the collapse keeps holding instead of resurrecting the old
        // path with the pre-rename edit. Not from a deletion: it has no text,
        // and as a parent it would be the base of later merges, which then
        // conflict over nothing or miss lines.
        for link in self.rename_links_of(&key) {
            // Where both paths stay, each is a note of its own.
            if link.winner == key && self.renamed_content(&link).is_some() {
                let groups = std::iter::once(&link.source).chain(&link.losers);
                let edits = groups.flat_map(|group| self.heads(group));
                shown.extend(edits.filter(|id| self.versions[id].has_content()));
            }
        }
        shown.sort();
        shown.dedup();
        shown
    }

    /// Records an edit made outside the mesh (in the vault folder) on top
    /// of `base`, the heads the file on disk showed, rather than on top of
    /// whatever arrived since: an editor that saved over an older version
    /// must not silently replace a newer one. It merges with, or conflicts
    /// against, anything newer. Bytes equal to what the view shows record
    /// nothing, whatever the base.
    /// Returns the version recorded, if any.
    pub fn write_based(
        &mut self,
        path: &str,
        content: Option<Vec<u8>>,
        base: &[VersionId],
    ) -> Option<VersionId> {
        match self.resolve(path) {
            Some((shown, current)) => {
                if content.as_ref() == Some(&current) && shown == path && !self.is_waiting(path) {
                    return None;
                }
            }
            None => {
                content.as_ref()?;
            }
        }
        let mut parents: Vec<VersionId> = base
            .iter()
            .copied()
            .filter(|id| self.versions.contains_key(id))
            .collect();
        if self.answering.as_deref() == Some(&*path_key(path))
            && let Some((spelling, live)) = self.conflict_live(path)
            && let Some((_, index, _)) = self.sides(&spelling, &live)
        {
            let heads = self.heads(path);
            parents.extend(live[..=index].iter().filter(|id| heads.contains(id)));
        }
        parents.sort();
        parents.dedup();
        if content.is_none() && parents.is_empty() {
            return None;
        }
        let version = Version::new(path.to_owned(), parents, content);
        let id = version.id();
        self.append(version);
        Some(id)
    }

    /// Bytes of versions currently held in RAM (dropped cells count 0).
    pub fn resident_content_bytes(&self) -> usize {
        self.versions
            .values()
            .map(|version| version.content.resident_len())
            .sum()
    }

    /// Drops the bytes of every version outside the keep set and sets
    /// the floor to the current frontier. Metadata (hashes, parents,
    /// paths, carriers) is kept whole, so heads/view/cutoffs/intact
    /// parent walks are unchanged. Returns the new floor.
    pub fn compact(&mut self) -> Frontier {
        let keep = self.keep_set();
        let frontier = self.frontier();
        // Replace (never mutate) dropped cells: content cells are
        // shared with in-flight session snapshot clones and with
        // peers' replicas that adopted our entries, so dropping bytes
        // in place would silently empty versions those holders still
        // need to show or forward (churn divergence, bug B2 rerun).
        // Replacement leaves every other holder's cell untouched; the
        // durable rewrite below travels digest-only for these ids.
        // One dropped cell per version, shared by the index and every
        // carrying log entry (mesh stress hunt, seed 7): replacing the
        // index cell and the log cells with *separate* dropped cells
        // broke fetch-on-demand — a re-sent entry resolved the log
        // twin while `versions[id]` (what `view`/`merge` read) stayed
        // dropped, so the device kept showing the fallback side while
        // a peer that never dropped the bytes merged. Build each
        // dropped cell once, then install that same cell everywhere
        // this replica holds the version.
        let mut dropped_cells: std::collections::HashMap<VersionId, ContentCell> =
            std::collections::HashMap::new();
        for (id, version) in self.versions.iter_mut() {
            if !keep.contains(id) && version.content.is_loaded() {
                version.content = dropped_cells
                    .entry(*id)
                    .or_insert_with(|| {
                        ContentCell::dropped_with_digest(
                            version.has_content(),
                            version.content.content_digest(),
                        )
                    })
                    .clone();
            }
        }
        for log in self.logs.values_mut() {
            for (entry, _) in log.iter_mut() {
                let id = entry.version.id();
                if !keep.contains(&id) && entry.version.content.is_loaded() {
                    entry.version.content = dropped_cells
                        .entry(id)
                        .or_insert_with(|| {
                            ContentCell::dropped_with_digest(
                                entry.version.has_content(),
                                entry.version.content.content_digest(),
                            )
                        })
                        .clone();
                }
            }
        }
        self.floor = frontier
            .iter()
            .map(|(author, (len, _))| (author.clone(), *len))
            .collect();
        self.checkpoint = frontier.clone();
        frontier
    }

    /// Every entry this replica holds, parents before children across
    /// authors (checkpoint rewrite): `Device::open` replays entries one
    /// by one and refuses unknown parents, so a per-author grouping
    /// whose later authors' parents sit in earlier groups reopens only
    /// by luck of device-key ordering (churn restart failure, B2).
    pub fn all_entries_in_order(&self) -> Vec<Entry> {
        let mut out = Vec::new();
        for log in self.logs.values() {
            for (entry, _) in log {
                out.push(entry.clone());
            }
        }
        self.dependency_order(out)
    }

    /// Adopts a checkpoint frontier as the floor: authors below it keep
    /// only metadata until their content is re-sent (see
    /// [`Replica::receive_snapshot`]).
    pub fn adopt_checkpoint(&mut self, frontier: &Frontier) {
        for (author, (len, _)) in frontier {
            let slot = self.floor.entry(author.clone()).or_insert(0);
            *slot = (*slot).max(*len);
        }
        self.checkpoint = frontier.clone();
    }

    /// Carrying entries for `ids` whose content is loaded here, in
    /// per-author seq order (fetch-on-demand replies, bug B2).
    pub fn entries_for_versions(&self, ids: &[VersionId]) -> Vec<Entry> {
        let wanted: BTreeSet<VersionId> = ids.iter().copied().collect();
        let mut out = Vec::new();
        for log in self.logs.values() {
            for (entry, _) in log {
                if wanted.contains(&entry.version.id()) && entry.version.content_bytes().is_some() {
                    out.push(entry.clone());
                }
            }
        }
        out.sort_by(|x, y| x.author.cmp(&y.author).then(x.seq.cmp(&y.seq)));
        out
    }

    /// The entries at the positions `wanted` names, in an order a peer can
    /// apply; `None` when one is not held here, or its bytes were given up.
    pub(crate) fn whole_entries<'a>(
        &self,
        wanted: impl Iterator<Item = (&'a Author, u64, u64)>,
    ) -> Option<Vec<Entry>> {
        let mut entries: Vec<Entry> = Vec::new();
        for (author, from, to) in wanted {
            let range = usize::try_from(from).ok()?..usize::try_from(to).ok()?;
            let part = self.logs.get(author)?.get(range)?;
            entries.extend(part.iter().map(|(entry, _)| entry.clone()));
        }
        let whole = |entry: &Entry| entry.version.content_loaded();
        entries
            .iter()
            .all(whole)
            .then(|| self.dependency_order(entries))
    }

    /// Whether every entry that is at a position held here is the one held
    /// here. A later one says nothing against it.
    pub(crate) fn agrees_with(&self, entries: &[Entry]) -> bool {
        entries.iter().all(|entry| {
            let held = self.logs.get(&entry.author);
            held.and_then(|log| log.get(usize::try_from(entry.seq).ok()?))
                .is_none_or(|(_, hash)| *hash == entry.hash() && entry.verify())
        })
    }

    /// Content lookup for the store/snapshot layers: bytes if loaded.
    pub fn version_content(&self, id: &VersionId) -> Option<std::sync::Arc<[u8]>> {
        self.versions.get(id).and_then(|v| v.content_bytes())
    }

    fn settle(&mut self, path: &str, content: Option<Vec<u8>>) {
        // `shows`, not bare heads: editing a collapsed rename winner must
        // descend from the source group's heads too, or the old path
        // resurrects with its pre-rename edit.
        let parents = self.shows(path);
        if content.is_none() && parents.is_empty() {
            return;
        }
        self.append(Version::new(path.to_owned(), parents, content));
    }
}

/// Whether the file at `path` lies in the vault's Trash.
pub(crate) fn in_trash(path: &str) -> bool {
    path_key(path).starts_with(".trash/")
}

/// The version a listing describes `id` by: itself, or for a deletion the
/// nearest one with content before it. It is found without the bytes, so the
/// cost does not grow with the versions that gave theirs up.
fn described(replica: &Replica, id: VersionId) -> Option<&Version> {
    let mut stack = vec![id];
    let mut seen = BTreeSet::new();
    while let Some(next) = stack.pop() {
        if !seen.insert(next) {
            continue;
        }
        let Some(version) = replica.versions.get(&next) else {
            continue;
        };
        if version.has_content() {
            return Some(version);
        }
        stack.extend(version.parents.iter().copied());
    }
    None
}

/// The revision a version listing names: the SHA-256 of its bytes. A
/// deletion version deleted its parents' bytes, so it names the bytes
/// of its nearest content ancestor, like sync's tombstones do — the
/// revision stays one a path's earlier `read_note` could have returned.
fn version_revision(replica: &Replica, id: VersionId) -> String {
    described(replica, id)
        .and_then(|version| version.content.content_digest())
        .map_or_else(String::new, |digest| hex(&digest))
}

/// The byte length a listing reports. A deletion reports the size of the
/// bytes it deleted (its nearest content ancestor's), so the size never
/// disagrees with the revision beside it.
fn version_size(replica: &Replica, id: VersionId) -> u64 {
    described(replica, id)
        .and_then(Version::content_bytes)
        .map_or(0, |bytes| bytes.len() as u64)
}

/// A version's revision for [`Replica::note_versions`]: its bytes' hash,
/// or for a deletion the nearest content ancestor's (see module docs on
/// the function). Computed through the replica because deletions chain.
fn author_label(author: &Author) -> String {
    if author.incarnation == 0 {
        author.device.clone()
    } else {
        format!("{} (incarnation {})", author.device, author.incarnation)
    }
}

fn hex(digest: &[u8]) -> String {
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// `Folder/Name (n).ext` for `Folder/Name.ext`: the first numbered
/// sibling whose path identity the view does not hold. Used when a binary
/// conflict is answered keep-both: the name is chosen at resolve time.
fn free_sibling(path: &str, taken: &BTreeSet<String>) -> String {
    let (folder, name) = match path.rfind('/') {
        Some(index) => (&path[..=index], &path[index + 1..]),
        None => ("", path),
    };
    let (stem, ext) = match name.rfind('.') {
        Some(dot) if dot > 0 => (&name[..dot], &name[dot..]),
        _ => (name, ""),
    };
    (2..)
        .map(|n| format!("{folder}{stem} ({n}){ext}"))
        .find(|candidate| !taken.contains(&path_key(candidate)))
        .expect("some number is free")
}

/// The note a legacy conflict copy belongs to, read from its name
/// (`Notes/Plan (conflict 3f9edc47).md` belongs to `Notes/Plan.md`), or
/// `None` for any other name. Only the name is read: the note may since
/// have been renamed or deleted. Copies are no longer written (pending
/// records replaced them); this reader keeps names older versions wrote
/// recognisable.
pub fn copy_origin(path: &str) -> Option<String> {
    let (folder, name) = match path.rfind('/') {
        Some(index) => (&path[..=index], &path[index + 1..]),
        None => ("", path),
    };
    let start = name.rfind(" (conflict ")?;
    let rest = &name[start + " (conflict ".len()..];
    let end = rest.find(')')?;
    let tag = &rest[..end];
    let after = &rest[end + 1..];
    let hex = |c: char| c.is_ascii_digit() || ('a'..='f').contains(&c);
    if start == 0 || tag.len() < 8 || !tag.chars().all(hex) {
        return None;
    }
    if !(after.is_empty() || after.starts_with('.')) {
        return None;
    }
    Some(format!("{folder}{}{after}", &name[..start]))
}

/// Two replicas exchange what the other lacks, both ways. `limit` caps how
/// many entries each direction delivers (an interrupted connection).
pub fn meet(a: &mut Replica, b: &mut Replica, limit: Option<usize>) -> Result<(), SyncError> {
    // Each side checks the other's summary against what it holds; between
    // them every shared position of every log is compared.
    a.check_frontier(&b.frontier())?;
    b.check_frontier(&a.frontier())?;
    let for_b = a.missing_for(&b.frontier());
    let for_a = b.missing_for(&a.frontier());
    let cap = |entries: Vec<Entry>| match limit {
        Some(limit) => entries.into_iter().take(limit).collect::<Vec<_>>(),
        None => entries,
    };
    b.receive(&cap(for_b))?;
    a.receive(&cap(for_a))?;
    Ok(())
}

/// A device in a vault's mesh: its key, its copy of the membership, and its
/// copy of the vault.
pub struct Device {
    pub key: std::sync::Arc<DeviceKey>,
    pub roster: Roster,
    pub replica: Replica,
    /// The durable records (see [`store`]): what the caller has written to
    /// disk, plus what [`Device::sync`] appended since.
    bytes: Vec<u8>,
    saved: store::Saved,
}

impl Clone for Device {
    /// A snapshot under the caller's lock (see `running::session` in
    /// pkm-mesh-native): the clone runs a session without holding the
    /// device, and what it received merges back through the same
    /// prefix-deduped `receive` paths as a network transfer.
    fn clone(&self) -> Self {
        Self {
            key: std::sync::Arc::clone(&self.key),
            roster: self.roster.clone(),
            replica: self.replica.clone(),
            bytes: self.bytes.clone(),
            saved: self.saved.clone(),
        }
    }
}

impl Device {
    /// A snapshot for running a session off-lock ([`Clone`] without the
    /// durable-bytes copy): the snapshot's saved records are the parent's
    /// business — a session on the snapshot saves in memory only, and
    /// what it received merges back and becomes durable there. Entry
    /// contents are `Arc`-shared with the parent, so the snapshot is
    /// index-sized, not history-sized.
    pub fn session_snapshot(&self) -> Self {
        Self {
            bytes: Vec::new(),
            ..self.clone()
        }
    }

    /// Merges back what `snapshot`, a copy of this device, gained: entries,
    /// membership and answers. The caller saves it before anything leaves.
    pub fn take_over(&mut self, snapshot: &Self) -> Result<(), String> {
        let entries = snapshot.replica.missing_for(&self.replica.frontier());
        self.replica
            .receive(&entries)
            .map_err(|error| format!("merge back: {error:?}"))?;
        let ops = snapshot.roster.missing_for(&self.roster.ids());
        self.roster
            .receive(&ops)
            .map_err(|error| format!("merge back roster: {error:?}"))?;
        self.refresh_cutoffs();
        self.replica.take_answers(&snapshot.replica);
        Ok(())
    }
}

/// Why a device's saved bytes could not be opened.
#[derive(Debug, PartialEq, Eq)]
pub enum OpenError {
    /// The first record is not the vault's create operation.
    NoVault,
    Roster(RosterError),
    Sync(SyncError),
}

impl Device {
    /// The first device of a new vault, admitted by the recovery kit's
    /// root key.
    pub fn first(root: &RootKey, name: &str) -> Self {
        let key = DeviceKey::generate();
        let roster = Roster::create(root, key.member_key(), name);
        Self::with(key, roster)
    }

    /// A device joining from a pairing code that carries the vault's
    /// create operation; a member must still approve it with `add`.
    pub fn joining(create: Op) -> Result<Self, RosterError> {
        Self::joining_with(create, DeviceKey::generate())
    }

    /// A joining device with a key made beforehand, as pairing does: the
    /// key is shown to the approving device before the vault is known.
    pub fn joining_with(create: Op, key: DeviceKey) -> Result<Self, RosterError> {
        Ok(Self::with(key, Roster::join(create)?))
    }

    fn with(key: DeviceKey, roster: Roster) -> Self {
        let key = std::sync::Arc::new(key);
        let replica = Replica::with_key(key.clone());
        Self {
            key,
            roster,
            replica,
            bytes: Vec::new(),
            saved: store::Saved::default(),
        }
    }

    /// Appends what changed since the last sync to [`Device::bytes`] and
    /// returns the new bytes; the caller writes them and makes them
    /// durable before anything leaves the device. [`connect`] calls it.
    pub fn sync(&mut self) -> Vec<u8> {
        let mut out = Vec::new();
        let ops = self.roster.missing_for(&self.saved.ops);
        for op in ops {
            self.saved.ops.insert(op.id());
            out.extend(store::frame(&store::Record::Op(op)));
        }
        for entry in self.replica.missing_for(&self.saved.frontier) {
            out.extend(store::frame(&store::Record::Entry(entry)));
        }
        self.saved.frontier = self.replica.frontier();
        self.bytes.extend(&out);
        out
    }

    /// Everything saved so far.
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Compacts the durable log (bug B2): drops non-live version bytes
    /// in RAM and rewrites `bytes` as checkpoint + tail, so the file
    /// shrinks to roughly the live vault. `floor` is the frontier to
    /// compact at (pass `0` for "everything durable so far"); entries
    /// after it stay as ordinary tail records. Anything the view needs
    /// (heads, pending-conflict sides, merge bases, cutoff metadata,
    /// the own-log tail) is kept by construction in
    /// [`Replica::keep_set`]; compaction never drops the only copy of
    /// a version a live head or pending conflict needs.
    pub fn compact(&mut self, _floor: u64) -> Result<usize, OpenError> {
        // Make everything durable-in-memory first, so the checkpoint
        // covers the whole current frontier and no unsaved tail is lost.
        self.sync();
        let frontier = self.replica.compact();
        let mut out = Vec::new();
        // First record must remain the vault create op (Device::open).
        // Roster ops travel inside the checkpoint; the create op also
        // leads the checkpoint ops, so write it first standalone is
        // unnecessary — the checkpoint's first op is the create.
        let ops = self.roster_ordered_ops();
        out.extend(store::frame(&store::Record::Checkpoint(
            store::Checkpoint {
                frontier: frontier.clone(),
                ops: ops.clone(),
            },
        )));
        // Kept versions as their carrying entries (metadata + content
        // for kept ids; dropped ids travel as digest-only placeholders
        // via their entries so the index survives a reopen).
        for entry in self.replica.all_entries_in_order() {
            out.extend(store::frame(&store::Record::Entry(entry)));
        }
        self.bytes = out;
        self.saved = store::Saved {
            ops: self.roster.ids(),
            frontier: self.replica.frontier(),
        };
        Ok(self.bytes.len())
    }

    /// Roster ops in parents-first order (checkpoint payload).
    pub fn roster_ordered_ops(&self) -> Vec<Op> {
        self.roster.missing_for(&BTreeSet::new())
    }

    /// A device read back from its saved bytes (after a restart or a
    /// crash). A record torn by the crash, and anything after it, is
    /// dropped; the returned length is what was kept, so the caller can
    /// truncate the file there.
    pub fn open(key: std::sync::Arc<DeviceKey>, bytes: &[u8]) -> Result<(Self, usize), OpenError> {
        let (records, kept) = store::read(bytes);
        let mut records = records.into_iter();
        let first = records.next().ok_or(OpenError::NoVault)?;
        let (mut roster, pending_checkpoint): (Roster, Option<store::Checkpoint>) = match first {
            store::Record::Op(create) => (Roster::join(create).map_err(OpenError::Roster)?, None),
            store::Record::Checkpoint(cp) => {
                let create = cp
                    .ops
                    .iter()
                    .find(|op| matches!(op.change, crate::membership::Change::Create { .. }))
                    .ok_or(OpenError::NoVault)?;
                (
                    Roster::join(create.clone()).map_err(OpenError::Roster)?,
                    Some(cp),
                )
            }
            store::Record::Entry(_) => return Err(OpenError::NoVault),
        };
        if let Some(cp) = &pending_checkpoint {
            for op in &cp.ops {
                if !matches!(op.change, crate::membership::Change::Create { .. }) {
                    roster
                        .receive(std::slice::from_ref(op))
                        .map_err(OpenError::Roster)?;
                }
            }
        }
        let mut device = Self {
            replica: Replica::with_key(key.clone()),
            key,
            roster,
            bytes: bytes[..kept].to_vec(),
            saved: store::Saved::default(),
        };
        if let Some(cp) = pending_checkpoint {
            device.replica.adopt_checkpoint(&cp.frontier);
        }
        // Until December 30 a log could be written with an entry before the one
        // it builds on (see `dependency_order`): such entries wait here.
        let mut late: Vec<Entry> = Vec::new();
        for record in records {
            match record {
                store::Record::Op(op) => {
                    device.roster.receive(&[op]).map_err(OpenError::Roster)?;
                }
                store::Record::Checkpoint(cp) => {
                    // A later checkpoint supersedes: adopt its floor and
                    // resolve dropped cells from following entries.
                    device.replica.adopt_checkpoint(&cp.frontier);
                }
                store::Record::Entry(entry) => {
                    match device.replica.receive(std::slice::from_ref(&entry)) {
                        Ok(_) => {}
                        Err(SyncError::UnknownParent { .. } | SyncError::Gap { .. }) => {
                            late.push(entry);
                        }
                        Err(error) => return Err(OpenError::Sync(error)),
                    }
                }
            }
        }
        while !late.is_empty() {
            let before = late.len();
            let mut waiting = None;
            for entry in std::mem::take(&mut late) {
                match device.replica.receive(std::slice::from_ref(&entry)) {
                    Ok(_) => {}
                    Err(error @ (SyncError::UnknownParent { .. } | SyncError::Gap { .. })) => {
                        waiting = Some(error);
                        late.push(entry);
                    }
                    Err(error) => return Err(OpenError::Sync(error)),
                }
            }
            if let Some(error) = waiting.filter(|_| late.len() == before) {
                return Err(OpenError::Sync(error));
            }
        }
        // Continue the newest incarnation this device has written in. When
        // bytes were dropped, peers may hold entries this device lost, and
        // reusing their positions would fork its log: start a new one.
        let me = device.member_key().hex();
        let newest = device
            .replica
            .authors()
            .filter(|author| author.device == me)
            .map(|author| author.incarnation)
            .max();
        device.replica.me.incarnation = match (newest, kept < bytes.len()) {
            (Some(newest), false) => newest,
            (Some(newest), true) => newest + 1,
            (None, _) => 0,
        };
        device.saved = store::Saved {
            ops: device.roster.ids(),
            frontier: device.replica.frontier(),
        };
        device.refresh_cutoffs();
        Ok((device, kept))
    }

    pub fn member_key(&self) -> MemberKey {
        self.key.member_key()
    }

    /// Hides what removed devices wrote after their removal, and what a device
    /// that never belonged wrote. A new device is not told that it was let in
    /// before its first session; until then nobody else has what it wrote, so
    /// it does not hide that from itself: its folder would be made to match,
    /// and [`Self::compact`] would give up the only copy.
    pub fn refresh_cutoffs(&mut self) {
        let me = self.member_key();
        let unheard = !self.roster.named().contains_key(&me);
        let cutoffs = self
            .replica
            .authors()
            .filter_map(|author| {
                let key = MemberKey::from_hex(&author.device)?;
                if unheard && key == me {
                    return None;
                }
                let limit = self.roster.accepts_until(&key, author.incarnation)?;
                Some((author.clone(), limit))
            })
            .collect();
        self.replica.set_cutoffs(cutoffs);
        self.replica.set_peers(
            self.roster
                .members()
                .into_keys()
                .filter(|key| *key != me)
                .collect(),
        );
    }

    /// Approves another device (for example after scanning its QR code).
    /// Refused when this device is no longer a member: its approval would
    /// not count.
    pub fn approve(&mut self, device: MemberKey, name: &str) -> Result<(), MembershipError> {
        self.check_membership_action()?;
        self.roster.add(self.key.as_ref(), device, name);
        Ok(())
    }

    /// Removes a device from the mesh, for example a stolen one. The
    /// removal records how much of that device's history this device has
    /// accepted; whatever it wrote later is hidden everywhere. Refused
    /// when this device is no longer a member (its removal would silently
    /// not count), and when the target is this device itself: a device
    /// can never remove itself through a cascade (B3, `docs/bugs/
    /// 2026-12-11-sync.md`). The recovery kit can remove instead
    /// ([`Device::remove_with`]).
    pub fn remove(&mut self, device: MemberKey) -> Result<(), MembershipError> {
        self.check_membership_action()?;
        if device == self.member_key() {
            return Err(MembershipError::WouldRemoveSelf(self.member_key()));
        }
        let key = self.key.clone();
        self.remove_with(key.as_ref(), device);
        Ok(())
    }

    /// Removes a device with another signer, such as the recovery kit's
    /// root key, which always counts.
    pub fn remove_with(&mut self, signer: &dyn Signer, device: MemberKey) {
        let accepted = self.replica.accepted_from(&device);
        self.roster.remove(signer, device, accepted);
        self.refresh_cutoffs();
    }

    /// Removes a stolen device and every device it admitted, directly or
    /// through one it admitted (a thief may have approved its own devices
    /// before the theft was noticed). Returns the removed devices.
    ///
    /// Refused atomically, before anything is signed, when this device
    /// is not a member in its current merged view, or when the cascade
    /// would include this device itself (B3: a removed device whose
    /// stale view still lists the target chain must not be able to wipe
    /// the mesh through the caller). In the second case remove from
    /// another device, or use the recovery kit.
    pub fn remove_stolen(&mut self, device: MemberKey) -> Result<Vec<MemberKey>, MembershipError> {
        self.check_membership_action()?;
        let me = self.member_key();
        let admitted = self.admitted_by(device);
        if device == me || admitted.contains(&me) {
            return Err(MembershipError::WouldRemoveSelf(me));
        }
        let key = self.key.clone();
        self.remove_with(key.as_ref(), device);
        for other in &admitted {
            self.remove_with(key.as_ref(), *other);
        }
        Ok(std::iter::once(device).chain(admitted).collect())
    }

    /// Removes exactly `devices`: the ones the user picked on the removal
    /// screen. Unlike [`Device::remove_stolen`] nothing is added to the
    /// list, so a device can also remove the one that once admitted it and
    /// stay a member itself. Checked as a whole before anything is signed:
    /// refused when this device is not a member, or when it is on the list.
    pub fn remove_each(&mut self, devices: &[MemberKey]) -> Result<(), MembershipError> {
        self.check_membership_action()?;
        let me = self.member_key();
        if devices.contains(&me) {
            return Err(MembershipError::WouldRemoveSelf(me));
        }
        let key = self.key.clone();
        for device in devices {
            self.remove_with(key.as_ref(), *device);
        }
        Ok(())
    }

    fn check_membership_action(&self) -> Result<(), MembershipError> {
        let me = self.member_key();
        if self.roster.is_member(&me) {
            Ok(())
        } else {
            Err(MembershipError::NotAMember(me))
        }
    }
}

impl Device {
    /// The current members that `device` admitted, directly or through a
    /// device it admitted. A thief can approve its own devices before the
    /// theft is noticed; the removal screen offers to remove these too.
    pub fn admitted_by(&self, device: MemberKey) -> Vec<MemberKey> {
        let members = self.roster.members();
        let mut found: Vec<MemberKey> = Vec::new();
        let mut frontier = vec![device];
        while let Some(admitter) = frontier.pop() {
            for (key, member) in &members {
                if member.added_by == Some(admitter) && *key != device && !found.contains(key) {
                    found.push(*key);
                    frontier.push(*key);
                }
            }
        }
        found.sort();
        found
    }
}

/// Why a membership change was refused locally. `NotAMember` replaces
/// the former `NotAMember` struct (kept as a type alias below for
/// existing callers); `WouldRemoveSelf` is new with B3.
#[derive(Debug, PartialEq, Eq)]
pub enum MembershipError {
    /// This device is not a member, so a change it signs would not count.
    NotAMember(MemberKey),
    /// The removal (or its cascade) would include this device itself.
    /// Remove from another device, or use the recovery kit.
    WouldRemoveSelf(MemberKey),
}

impl std::fmt::Display for MembershipError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            MembershipError::NotAMember(key) => {
                write!(formatter, "this device ({}) is not a member", key.hex())
            }
            MembershipError::WouldRemoveSelf(key) => write!(
                formatter,
                "refusing a removal whose cascade includes this device ({}); \
                 remove from another device, or use the recovery kit",
                key.hex()
            ),
        }
    }
}

impl std::error::Error for MembershipError {}

/// Backward-compatible alias: the former single-variant struct.
pub type NotAMember = MembershipError;

/// Why two devices did not sync.
#[derive(Debug, PartialEq, Eq)]
pub enum ConnectError {
    Roster(RosterError),
    /// The named device is not a member in the other's membership.
    NotMember(MemberKey),
    Sync(SyncError),
}

/// Two devices meet: they first share membership changes both ways, then
/// each refuses the other unless it is a member, then they exchange vault
/// history. `limit` caps how many items (membership operations, then vault
/// entries) each direction delivers: a dropped connection. Membership always
/// travels first, so a device can only hold an entry written after a
/// removal once it has heard of that removal, and from then on it refuses
/// the removed device. This is why the mesh needs no vault key to rotate
/// (`docs/p2p.md`, **Removal without key rotation**).
pub fn connect(a: &mut Device, b: &mut Device, limit: Option<usize>) -> Result<(), ConnectError> {
    if a.roster.create_op() != b.roster.create_op() {
        return Err(ConnectError::Roster(RosterError::OtherVault));
    }
    // Nothing leaves a device before it is durable there.
    a.sync();
    b.sync();
    let for_b = a.roster.missing_for(&b.roster.ids());
    let for_a = b.roster.missing_for(&a.roster.ids());
    let cut = |count: usize| limit.is_some_and(|limit| count > limit);
    let take = |ops: Vec<Op>| match limit {
        Some(limit) => ops.into_iter().take(limit).collect::<Vec<_>>(),
        None => ops,
    };
    let dropped = cut(for_b.len()) || cut(for_a.len());
    b.roster
        .receive(&take(for_b.clone()))
        .map_err(ConnectError::Roster)?;
    a.roster
        .receive(&take(for_a.clone()))
        .map_err(ConnectError::Roster)?;
    if dropped {
        // The connection dropped while membership was still travelling.
        a.refresh_cutoffs();
        b.refresh_cutoffs();
        return Ok(());
    }
    for (judge, other) in [(&a.roster, b.member_key()), (&b.roster, a.member_key())] {
        if !judge.is_member(&other) {
            return Err(ConnectError::NotMember(other));
        }
    }
    // What is left of each direction's budget after membership.
    let rest = limit.map(|limit| limit - for_b.len().max(for_a.len()));
    // No snapshot fallback (bug B2): compaction keeps the whole log
    // index, so `meet`'s prefix rounds carry a peer whose frontier
    // predates the floor exactly as before compaction — only non-live
    // content bytes are gone, and live heads/bases travel loaded.
    meet(&mut a.replica, &mut b.replica, rest).map_err(ConnectError::Sync)?;
    // Fetch-on-demand (bug B2): dropped merge bases / live heads one
    // side needs are re-sent by whoever still holds them, so views
    // converge instead of depending on local retention. Two passes
    // suffice pairwise (holder -> wanter, then the reverse).
    for _ in 0..2 {
        let mut progressed = false;
        let wants_a = a.replica.missing_content_wants();
        if !wants_a.is_empty() {
            let entries = b.replica.entries_for_versions(&wants_a);
            if !entries.is_empty() {
                let placed = a
                    .replica
                    .receive_snapshot(&entries)
                    .map_err(ConnectError::Sync)?;
                progressed |= placed > 0
                    || entries.iter().any(|e| {
                        e.version.content_bytes().is_some_and(|bytes| {
                            a.replica.version_content(&e.version.id()) == Some(bytes)
                        })
                    });
            }
        }
        let wants_b = b.replica.missing_content_wants();
        if !wants_b.is_empty() {
            let entries = a.replica.entries_for_versions(&wants_b);
            if !entries.is_empty() {
                let placed = b
                    .replica
                    .receive_snapshot(&entries)
                    .map_err(ConnectError::Sync)?;
                progressed |= placed > 0;
            }
        }
        if !progressed {
            break;
        }
    }
    // Entries removed devices wrote after their removal stay in the history
    // but are hidden on both sides.
    a.refresh_cutoffs();
    b.refresh_cutoffs();
    a.replica.was_answered_by(b.member_key());
    b.replica.was_answered_by(a.member_key());
    Ok(())
}

#[cfg(test)]
mod cmr_tests {
    //! CMR-01 (2026-12-12 crypto/mesh review): content for an already-held
    //! log position must be verified before it resolves a dropped content
    //! cell. A replayed entry at a held position takes the early-continue
    //! path in `receive`/`receive_snapshot`, which resolves the held cell
    //! from the replayed bytes with no signature check. For the common
    //! digest-carrying cell the forged bytes are caught by the position
    //! hash check; for a digest-less dropped cell (the legacy
    //! `Version::dropped` constructor, no digest recorded) nothing binds
    //! the replayed bytes to the entry the author signed, so an attacker
    //! who can re-send an entry (a malicious relay or a removed device
    //! re-joining a session) can substitute the shown content of a version
    //! it never signed. `receive`/`receive_snapshot` must verify the entry
    //! before resolving from it.
    use super::*;

    fn cell_with() -> (Replica, Entry) {
        // A replica whose first version (by its author) is held as a
        // digest-less dropped cell, plus the author's entry for it. The
        // dropped cell is built the way `store.rs` reads a legacy
        // digest-less record (`Version::dropped(...)`): same path/parents,
        // no content digest recorded, so the entry hash a forged replay
        // presents still matches the held position while nothing binds
        // the replayed bytes to what the author signed.
        let root = RecoveryKit::generate().root_key("pass");
        let mut device = Device::first(&root, "A");
        device
            .replica
            .write("note.md", Some(b"honest bytes".to_vec()));
        let author = device.replica.me.clone();
        let honest = device
            .replica
            .logs
            .get(&author)
            .expect("one entry")
            .first()
            .expect("first entry")
            .0
            .clone();
        let id = honest.version.id();
        let dropped = Version::dropped(
            honest.version.path.clone(),
            honest.version.parents.clone(),
            honest.version.has_content(),
        );
        assert_ne!(
            dropped.id(),
            id,
            "a digest-less dropped cell has a different version id than the \
             loaded one (its id hashes a zero digest)"
        );
        let mut replica = device.replica.clone_shallow();
        // Hold the digest-less dropped version under the author's version
        // id, as a restored legacy log would present it after open: both
        // the index copy and the log copy carry the digest-less cell, so
        // the held entry's hash is the zero-digest entry hash a forged
        // replay must match to reach the resolve path.
        replica.versions.insert(id, dropped.clone());
        let log = replica.logs.get_mut(&author).expect("author log");
        log[0].0.version = dropped;
        log[0].1 = {
            let mut entry = log[0].0.clone();
            entry.version = replica.versions[&id].clone();
            entry.hash()
        };
        (replica, honest)
    }

    impl Replica {
        fn clone_shallow(&self) -> Self {
            self.clone()
        }
    }

    #[test]
    fn a_forged_replay_does_not_resolve_a_digestless_dropped_cell() {
        let (mut replica, honest) = cell_with();
        let id = honest.version.id();
        // Attacker replays the same log position (same author/seq/prev)
        // with forged content and a garbage signature. The held entry's
        // hash covers the version id, which for the digest-less cell is
        // the zero-digest id — so the forged entry must present that
        // version to pass the position check, and only verifying its
        // signature (over the forged entry hash) can refuse it.
        //
        // Wire model: a peer's entry arrives through `store::Reader::entry`,
        // which builds `Version::new(path, parents, Some(bytes))` — the
        // loaded cell computes its digest from the bytes, so `Version::id`
        // hashes SHA-256(forged bytes) and the position-hash check refuses
        // forged content before the resolve path is reached. The held cell
        // here is digest-less (`digest: None`): `Version::id` then hashes
        // the loaded bytes when present, else a zero digest. The cell
        // below models the in-memory state the early-continue path
        // consumes (`entry.version.content.get()` bytes): recorded digest
        // `None` with forged bytes present. `verifies_before_resolve` in
        // `receive` now refuses the entry on its signature before any
        // resolve, so forged bytes can never fill the held cell even if a
        // future constructor produces such a cell from the wire.
        let held = replica.versions[&id].clone();
        let mut forged = honest.clone();
        forged.version = held.clone();
        forged.version.content = ContentCell {
            inner: std::sync::Arc::new(std::sync::Mutex::new(Some(std::sync::Arc::from(
                b"forged bytes".to_vec().into_boxed_slice(),
            )))),
            present: held.content.present,
            digest: held.content.digest,
        };
        forged.signature = [9u8; 64];
        let _ = replica.receive(&[forged]);
        assert_ne!(
            replica.version_content(&id).map(|b| b.to_vec()),
            Some(b"forged bytes".to_vec()),
            "the shown content must never become the attacker's bytes"
        );
    }
}
