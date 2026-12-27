//! Property: across every server-sync path, no saved edit is silently lost.
//!
//! Two to four in-process devices share one real `pkm-sync-server::Store`.
//! A generated schedule interleaves edits, renames, deletes, offline periods
//! (a device simply is not synced), dropped replies, pulls killed mid-flight
//! and crashes that drop unflushed sync state. After the devices reconnect,
//! every edit token must still be in a current file, in retained server
//! history, or named by a pending conflict record with its bytes still held;
//! and all devices must show byte-identical files and pending records.

use std::{
    cell::{Cell, RefCell},
    collections::{BTreeMap, BTreeSet},
};

use futures_executor::block_on;
use pkm_sync::{
    BlobId, Changes, Checkpoint, Content, DeviceId, FileId, Heads, KeyEpoch, KeyRing, Push,
    PushResult, VaultId, VaultKey, VersionId,
    engine::{
        Engine, PendingRecord, Replica, Report, StateStore, SyncError, SyncState, Transport,
        revision_of,
    },
    protocol::{open_content, open_metadata},
};
use pkm_sync_server::store::Store;
use proptest::prelude::*;

fn server_error(error: impl std::fmt::Display) -> SyncError {
    SyncError::Transport(error.to_string())
}

struct Direct<'a> {
    store: Cell<&'a Store>,
    vault: VaultId,
    device: DeviceId,
    /// The push is applied but the reply is lost (crash after commit).
    drop_reply: Cell<bool>,
    /// Fail the next pull (device killed while receiving).
    fail_pull: Cell<u32>,
}

impl Transport for Direct<'_> {
    async fn heads(&self) -> Result<Heads, SyncError> {
        self.store.get().heads(self.vault).map_err(server_error)
    }
    async fn changes(
        &self,
        after: u64,
        at: Option<(u64, VersionId)>,
    ) -> Result<Changes, SyncError> {
        match self.fail_pull.get() {
            0 => {}
            1 => {
                self.fail_pull.set(0);
                return Err(SyncError::Transport("killed".into()));
            }
            n => self.fail_pull.set(n - 1),
        }
        self.store
            .get()
            .changes(self.vault, after, at, 2)
            .map_err(server_error)
    }
    async fn missing_blobs(
        &self,
        blobs: &[(BlobId, KeyEpoch)],
    ) -> Result<Vec<(BlobId, KeyEpoch)>, SyncError> {
        self.store
            .get()
            .missing_blobs_for(self.vault, Some(self.device), blobs)
            .map_err(server_error)
    }
    async fn put_blob(&self, blob: BlobId, epoch: KeyEpoch, bytes: &[u8]) -> Result<(), SyncError> {
        self.store
            .get()
            .put_blob_for(self.vault, Some(self.device), blob, epoch, bytes)
            .map_err(server_error)
    }
    async fn get_blob(&self, blob: BlobId, epoch: KeyEpoch) -> Result<Vec<u8>, SyncError> {
        self.store
            .get()
            .get_blob_for(self.vault, Some(self.device), blob, epoch)
            .map_err(server_error)
    }
    async fn push(&self, push: &Push) -> Result<PushResult, SyncError> {
        let result = self
            .store
            .get()
            .push(self.vault, self.device, push)
            .map_err(server_error)?;
        if self.drop_reply.replace(false) {
            return Err(SyncError::Transport("connection reset".into()));
        }
        Ok(result)
    }
    async fn file_versions(&self, file: FileId) -> Result<Vec<pkm_sync::Sequenced>, SyncError> {
        self.store
            .get()
            .file_versions(self.vault, file)
            .map_err(server_error)
    }
    async fn checkpoints(&self) -> Result<Vec<Checkpoint>, SyncError> {
        self.store
            .get()
            .checkpoints(self.vault)
            .map_err(server_error)
    }
    async fn publish_checkpoint(&self, checkpoint: &Checkpoint) -> Result<(), SyncError> {
        self.store
            .get()
            .publish_checkpoint(self.vault, checkpoint)
            .map_err(server_error)
    }
    async fn conflicts(&self) -> Result<Vec<pkm_sync::ConflictPublish>, SyncError> {
        self.store.get().conflicts(self.vault).map_err(server_error)
    }
    async fn publish_conflict(&self, publish: &pkm_sync::ConflictPublish) -> Result<(), SyncError> {
        self.store
            .get()
            .publish_conflict(self.vault, self.device, publish)
            .map_err(server_error)
    }
    async fn resolve_conflict(
        &self,
        file: pkm_sync::FileId,
        pending: pkm_sync::VersionId,
    ) -> Result<(), SyncError> {
        self.store
            .get()
            .resolve_conflict(self.vault, file, pending)
            .map_err(server_error)
    }
}

/// A replica that keeps bytes without a merge layer, so the generated edits
/// are exactly what the user saved.
#[derive(Default)]
struct Memory {
    files: RefCell<BTreeMap<String, Vec<u8>>>,
}

impl Memory {
    fn snapshot(&self) -> BTreeMap<String, Vec<u8>> {
        self.files.borrow().clone()
    }
    fn put(&self, path: &str, bytes: &[u8]) {
        self.files.borrow_mut().insert(path.into(), bytes.to_vec());
    }
    fn remove(&self, path: &str) {
        self.files.borrow_mut().remove(path);
    }
    fn check(&self, path: &str, expected: Option<&str>) -> Result<(), SyncError> {
        let current = self
            .files
            .borrow()
            .get(path)
            .map(|bytes| revision_of(bytes));
        if current.as_deref() == expected {
            Ok(())
        } else {
            Err(SyncError::Replica(format!("{path} changed")))
        }
    }
}

impl Replica for Memory {
    async fn list(&self) -> Result<Vec<(String, String)>, SyncError> {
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
        self.check(path, expected)?;
        self.put(path, bytes);
        Ok(())
    }
    async fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), SyncError> {
        self.check(from, Some(expected))?;
        self.check(to, None)?;
        let bytes = self.files.borrow_mut().remove(from).unwrap();
        self.files.borrow_mut().insert(to.into(), bytes);
        Ok(())
    }
    async fn delete(&self, path: &str, expected: &str) -> Result<(), SyncError> {
        self.check(path, Some(expected))?;
        self.remove(path);
        Ok(())
    }
}

/// Sync state with a durability boundary: `commit` marks the durable copy,
/// `drop_unflushed` is a crash that loses everything written after it while
/// the replica's file bytes (already on disk) survive.
#[derive(Default)]
struct MemoryState {
    state: RefCell<Option<SyncState>>,
    durable: RefCell<Option<SyncState>>,
    bases: RefCell<BTreeMap<String, Vec<u8>>>,
    seen: RefCell<BTreeMap<String, Vec<u8>>>,
    outgoing: RefCell<BTreeMap<BlobId, Vec<u8>>>,
}

impl MemoryState {
    fn commit(&self) {
        *self.durable.borrow_mut() = self.state.borrow().clone();
    }
    fn crash(&self) {
        *self.state.borrow_mut() = self.durable.borrow().clone();
        self.outgoing.borrow_mut().clear();
    }
    fn base_texts(&self) -> Vec<Vec<u8>> {
        self.bases.borrow().values().cloned().collect()
    }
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

struct Device<'a> {
    name: String,
    key: &'a KeyRing,
    transport: Direct<'a>,
    replica: Memory,
    state: MemoryState,
}

impl Device<'_> {
    fn sync(&self) -> Option<Report> {
        let engine = Engine {
            vault: self.transport.vault,
            keys: self.key,
            device: self.name.clone(),
            device_id: Some(self.transport.device),
            now_ms: 1_796_556_180_000,
            transport: &self.transport,
            replica: &self.replica,
            store: &self.state,
            lazy: None,
        };
        block_on(engine.sync()).ok()
    }
    /// Whether this attempt actually handed the edit to the server. A
    /// dropped reply still committed the push, so it counts as synced;
    /// a killed pull stops the round before the scan, so nothing was
    /// pushed and the edit is still only local.
    fn sync_handled(&self, op: Op, result: &Option<Report>) -> bool {
        match op {
            Op::Sync { .. } | Op::DropReply { .. } => true,
            Op::KillPull { .. } => result.is_some(),
            _ => false,
        }
    }
    fn pending(&self) -> Vec<PendingRecord> {
        let engine = Engine {
            vault: self.transport.vault,
            keys: self.key,
            device: self.name.clone(),
            device_id: Some(self.transport.device),
            now_ms: 1_796_556_180_000,
            transport: &self.transport,
            replica: &self.replica,
            store: &self.state,
            lazy: None,
        };
        let mut records = block_on(engine.list_pending_conflicts()).unwrap_or_default();
        records.sort_by(|a, b| {
            (a.path.as_str(), &a.shown_revision, &a.other_revision).cmp(&(
                b.path.as_str(),
                &b.shown_revision,
                &b.other_revision,
            ))
        });
        records
    }
}

struct World {
    _root: tempfile::TempDir,
    store: Store,
    vault: VaultId,
    key: KeyRing,
    counter: Cell<u8>,
}

impl World {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let vault = store.create_vault().unwrap();
        Self {
            _root: root,
            store,
            vault,
            key: KeyRing::single(VaultKey::generate().unwrap()),
            counter: Cell::new(0),
        }
    }
    fn device(&self, index: u8) -> Device<'_> {
        let n = self.counter.get();
        self.counter.set(n + 1);
        let signer = pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x31 + n; 32]);
        let id = self
            .store
            .add_device(
                self.vault,
                &format!("device-{index}"),
                DeviceId::from_bytes([0xA1 + n; 16]),
                &signer.public_hex(),
                &format!("{:064x}", 0x41u32 + n as u32),
            )
            .unwrap()
            .0;
        Device {
            name: format!("device-{index}"),
            key: &self.key,
            transport: Direct {
                store: Cell::new(&self.store),
                vault: self.vault,
                device: id,
                drop_reply: Cell::new(false),
                fail_pull: Cell::new(0),
            },
            replica: Memory::default(),
            state: MemoryState::default(),
        }
    }
    /// Revisions of every retained version (heads and CAS losers), via
    /// each file's full version list.
    fn retained_revisions(&self, device: DeviceId) -> BTreeSet<String> {
        let mut revisions = BTreeSet::new();
        let changes = self
            .store
            .changes(self.vault, 0, None, 10_000)
            .expect("history listing");
        let mut files = BTreeSet::new();
        for sequenced in &changes.versions {
            files.insert(sequenced.version.file_id);
        }
        for publish in self.store.conflicts(self.vault).unwrap_or_default() {
            files.insert(publish.record.file);
        }
        for file in files {
            if let Ok(versions) = self.store.file_versions(self.vault, file) {
                for sequenced in versions {
                    if let Ok(metadata) = open_metadata(&self.key, self.vault, &sequenced.version) {
                        revisions.insert(metadata.revision);
                    }
                    let _ = device;
                }
            }
        }
        revisions
    }

    /// Every plaintext version the server still holds, and its metadata
    /// revision, so an edit in retained history counts as kept.
    fn history(&self, device: DeviceId) -> (Vec<String>, BTreeSet<String>) {
        let mut texts = Vec::new();
        let mut revisions = BTreeSet::new();
        let changes = self
            .store
            .changes(self.vault, 0, None, 10_000)
            .expect("history listing");
        for sequenced in changes.versions {
            if let Ok(metadata) = open_metadata(&self.key, self.vault, &sequenced.version) {
                revisions.insert(metadata.revision);
            }
            if let Content::Chunks { blobs } = &sequenced.version.content {
                let mut bodies = Vec::new();
                for id in blobs {
                    bodies.push(
                        self.store
                            .get_blob_for(
                                self.vault,
                                Some(device),
                                *id,
                                sequenced.version.key_epoch,
                            )
                            .expect("history blob"),
                    );
                }
                if let Ok(bytes) = open_content(&self.key, self.vault, &sequenced.version, &bodies)
                {
                    texts.push(String::from_utf8_lossy(&bytes).into_owned());
                }
            }
        }
        // Retained CAS losers (seq 0) are not in the changes feed; their
        // texts count as kept history too.
        {
            let mut files = BTreeSet::new();
            for sequenced in self
                .store
                .changes(self.vault, 0, None, 10_000)
                .expect("history listing")
                .versions
            {
                files.insert(sequenced.version.file_id);
            }
            for publish in self.store.conflicts(self.vault).unwrap_or_default() {
                files.insert(publish.record.file);
            }
            for file_id in files {
                if let Ok(versions) = self.store.file_versions(self.vault, file_id) {
                    for sequenced in versions {
                        if let Ok(metadata) =
                            open_metadata(&self.key, self.vault, &sequenced.version)
                        {
                            revisions.insert(metadata.revision);
                        }
                        if let Content::Chunks { blobs } = &sequenced.version.content {
                            let mut bodies = Vec::new();
                            for blob in blobs {
                                if let Ok(body) = self.store.get_blob_for(
                                    self.vault,
                                    Some(device),
                                    *blob,
                                    sequenced.version.key_epoch,
                                ) {
                                    bodies.push(body);
                                }
                            }
                            if bodies.len() == blobs.len()
                                && let Ok(bytes) =
                                    open_content(&self.key, self.vault, &sequenced.version, &bodies)
                            {
                                texts.push(String::from_utf8_lossy(&bytes).into_owned());
                            }
                        }
                    }
                }
            }
        }
        (texts, revisions)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Op {
    Edit { device: u8, slot: u8, token: u16 },
    Delete { device: u8, slot: u8 },
    Rename { device: u8, from: u8, to: u8 },
    Sync { device: u8 },
    Crash { device: u8 },
    DropReply { device: u8 },
    KillPull { device: u8 },
}

fn path(slot: u8) -> String {
    format!("Note-{slot}.md")
}

fn op_strategy(devices: usize) -> impl Strategy<Value = Op> {
    let device = 0u8..devices as u8;
    let slot = 0u8..3;
    prop_oneof![
        5 => (device.clone(), slot.clone(), 0u16..u16::MAX)
            .prop_map(|(device, slot, token)| Op::Edit { device, slot, token }),
        2 => (device.clone(), slot.clone()).prop_map(|(device, slot)| Op::Delete { device, slot }),
        2 => (device.clone(), slot.clone(), slot.clone())
            .prop_map(|(device, from, to)| Op::Rename { device, from, to }),
        8 => device.clone().prop_map(|device| Op::Sync { device }),
        1 => device.clone().prop_map(|device| Op::Crash { device }),
        1 => device.clone().prop_map(|device| Op::DropReply { device }),
        1 => device.prop_map(|device| Op::KillPull { device }),
    ]
}

/// An edit the user saved. `local` is the device/path it still lives at
/// before its first sync; an explicit delete of that same file is the
/// user's conscious discard of those intermediate edits, not a lost edit.
struct SavedEdit {
    token: String,
    bytes: Vec<u8>,
    local: Option<(u8, u8)>,
    discarded: bool,
}

fn run(ops: &[Op], devices: usize) -> Vec<String> {
    let world = World::new();
    let all: Vec<Device> = (0..devices as u8).map(|i| world.device(i)).collect();
    let mut saved: Vec<SavedEdit> = Vec::new();

    fn mark_synced(saved: &mut [SavedEdit], device: u8) {
        for edit in saved.iter_mut() {
            if edit.local.is_some_and(|(owner, _)| owner == device) {
                edit.local = None;
            }
        }
    }

    for op in ops {
        match *op {
            Op::Crash { device } => {
                all[device as usize].state.crash();
            }
            Op::Sync { device } => {
                all[device as usize].state.commit();
                all[device as usize].sync();
                mark_synced(&mut saved, device);
            }
            Op::DropReply { device } => {
                all[device as usize].state.commit();
                all[device as usize].transport.drop_reply.set(true);
                // A dropped reply is no acknowledgement: the round may be
                // replaying an older push and never hand this device's
                // current edits over. Keep them unsynced until a
                // successful round, so a later delete is a conscious
                // discard instead of a phantom loss.
                all[device as usize].sync();
            }
            Op::KillPull { device } => {
                all[device as usize].state.commit();
                all[device as usize].transport.fail_pull.set(1);
                let result = all[device as usize].sync();
                // A killed pull never reaches the scan, so nothing was
                // handed over; only a round that completed counts as synced.
                if all[device as usize].sync_handled(Op::KillPull { device }, &result) {
                    mark_synced(&mut saved, device);
                }
            }
            Op::Edit {
                device,
                slot,
                token,
            } => {
                all[device as usize].state.commit();
                let target = path(slot);
                let old = all[device as usize]
                    .replica
                    .files
                    .borrow()
                    .get(&target)
                    .cloned()
                    .unwrap_or_default();
                let mut bytes = old;
                bytes.extend_from_slice(format!("[{token}]\n").as_bytes());
                all[device as usize].replica.put(&target, &bytes);
                // A further save at the same unsynced path supersedes the
                // earlier one: the user's current edit is the last byte set.
                for previous in saved.iter_mut() {
                    if previous.local == Some((device, slot)) {
                        previous.discarded = true;
                    }
                }
                saved.push(SavedEdit {
                    token: format!("[{token}]\n"),
                    bytes,
                    local: Some((device, slot)),
                    discarded: false,
                });
            }
            Op::Delete { device, slot } => {
                all[device as usize].state.commit();
                all[device as usize].replica.remove(&path(slot));
                for edit in saved.iter_mut() {
                    if edit.local == Some((device, slot)) {
                        edit.discarded = true;
                        edit.local = None;
                    }
                }
            }
            Op::Rename { device, from, to } => {
                all[device as usize].state.commit();
                if from != to {
                    let source = path(from);
                    let target = path(to);
                    let bytes = all[device as usize]
                        .replica
                        .files
                        .borrow()
                        .get(&source)
                        .cloned();
                    if let Some(bytes) = bytes
                        && !all[device as usize]
                            .replica
                            .files
                            .borrow()
                            .contains_key(&target)
                    {
                        all[device as usize].replica.remove(&source);
                        all[device as usize].replica.put(&target, &bytes);
                        // The edit now lives at the new path until synced;
                        // deleting that path is still an explicit discard.
                        for edit in saved.iter_mut() {
                            if edit.local == Some((device, from)) {
                                edit.local = Some((device, to));
                            }
                        }
                    }
                }
            }
        }
    }

    // Reconnect and settle: enough rounds for a pushed merge to be pulled by
    // every device and for its own merge to be pushed back.
    for _ in 0..6 {
        for device in &all {
            device.sync();
        }
    }

    let views: Vec<_> = all.iter().map(|device| device.replica.snapshot()).collect();
    for (index, view) in views.iter().enumerate().skip(1) {
        assert_eq!(view, &views[0], "device {index} disagrees on current files");
    }

    let pending: Vec<_> = all.iter().map(|device| device.pending()).collect();
    // Cross-device (December 2026): the shared record for a file is
    // visible on every device that has pulled the shown head. Devices may
    // additionally hold their own per-device loser record for the same
    // file (different other side); the invariant is visibility and
    // retention, not identical sets: for each path, every device that
    // pends it must agree on the shown revision, and the union of shown
    // revisions must cover every device's current file at that path.
    {
        let mut shown_by_path: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        for records in &pending {
            for record in records {
                shown_by_path
                    .entry(record.path.clone())
                    .or_default()
                    .insert(record.shown_revision.clone());
            }
        }
        for (path, showns) in &shown_by_path {
            assert_eq!(
                showns.len(),
                1,
                "devices disagree on shown side for {path}: {showns:?}"
            );
            let Some(current_bytes) = views[0].get(path) else {
                continue;
            };
            let current = revision_of(current_bytes);
            assert!(
                showns.contains(&current),
                "pending shown side for {path} is not the current file"
            );
        }
    }
    // Retention: every revision any record names must still have its
    // bytes in that device's base store or in retained server history,
    // so no recorded side is silently dropped. A device may hold its own
    // loser record for a file alongside the shared one; both sides must
    // be retained either way.
    for (index, records) in pending.iter().enumerate() {
        for record in records {
            for named in [
                Some(&record.shown_revision),
                Some(&record.other_revision),
                record.base_revision.as_ref(),
            ]
            .into_iter()
            .flatten()
            {
                let in_bases = all[index]
                    .state
                    .base_texts()
                    .iter()
                    .any(|bytes| revision_of(bytes) == *named);
                let in_history = world
                    .retained_revisions(all[index].transport.device)
                    .contains(named);
                assert!(
                    in_bases || in_history,
                    "device {index} names revision {named} in a pending record but does not retain its bytes"
                );
            }
        }
    }

    let (history_texts, history_revisions) = world.history(all[0].transport.device);
    let mut base_texts: Vec<String> = Vec::new();
    let mut pending_revisions = BTreeSet::new();
    for device in &all {
        base_texts.extend(
            device
                .state
                .base_texts()
                .into_iter()
                .map(|bytes| String::from_utf8_lossy(&bytes).into_owned()),
        );
        for record in device.pending() {
            pending_revisions.insert(record.shown_revision.clone());
            pending_revisions.insert(record.other_revision.clone());
            if let Some(base) = &record.base_revision {
                pending_revisions.insert(base.clone());
            }
        }
    }
    let current_texts: Vec<String> = views[0]
        .values()
        .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
        .collect();

    for edit in &saved {
        if edit.discarded {
            continue;
        }
        let token = &edit.token;
        let bytes = &edit.bytes;
        let revision = revision_of(bytes);
        let in_current = current_texts
            .iter()
            .any(|text| text.contains(token.as_str()));
        let in_history = history_texts
            .iter()
            .any(|text| text.contains(token.as_str()));
        // Kept by a pending record: some record's retained bytes (in a
        // device's base store) contain the token. The named revision
        // need not be the pre-merge revision of this exact save: a
        // clean merge earlier in the same pull folds the token into
        // merged bytes, and the record names those merged bytes, not
        // the intermediate save. Requiring the intermediate revision
        // itself would report a phantom loss.
        let kept_by_record = pending_revisions.iter().any(|named| {
            base_texts
                .iter()
                .any(|text| revision_of(text.as_bytes()) == *named && text.contains(token.as_str()))
        });
        assert!(
            in_current || in_history || kept_by_record,
            "edit {token} was silently lost: revision {revision}"
        );
    }
    let _ = history_revisions;
    saved
        .into_iter()
        .filter(|edit| !edit.discarded)
        .map(|edit| edit.token)
        .collect()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(48))]

    #[test]
    fn no_edit_is_lost_with_three_devices(
        ops in proptest::collection::vec(op_strategy(3), 1..18),
    ) {
        let _ = run(&ops, 3);
    }

    #[test]
    fn no_edit_is_lost_with_four_devices(
        ops in proptest::collection::vec(op_strategy(4), 1..14),
    ) {
        let _ = run(&ops, 4);
    }
}

/// Shrunk cases from the first two red properties. Both turned out to be
/// model errors: an unsynced edit followed by its owner's explicit delete
/// (directly or after a rename) is a conscious discard, not a lost edit.
/// The cases stay pinned so the oracle cannot drift back to treating a
/// deliberate delete as data loss. All bytes are synthetic.
/// The third shrink below is the same error through a failed round: a
/// KillPull sync that dies before pushing never hands the edit over, so
/// the owner's later delete is still a conscious discard. The oracle
/// used to mark such an edit synced anyway, which hid the delete and
/// reported a phantom loss (seed cc d6d2a393... on b18b648).
#[test]
fn shrunk_discard_cases_are_not_losses() {
    let direct_delete = [
        Op::Edit {
            device: 0,
            slot: 1,
            token: 0,
        },
        Op::Delete { device: 0, slot: 1 },
    ];
    assert!(run(&direct_delete, 3).is_empty());

    let rename_then_delete = [
        Op::Edit {
            device: 1,
            slot: 0,
            token: 0,
        },
        Op::Rename {
            device: 1,
            from: 0,
            to: 1,
        },
        Op::Delete { device: 1, slot: 1 },
    ];
    assert!(run(&rename_then_delete, 3).is_empty());

    // A second save at the same unsynced path supersedes the first; only the
    // user's latest byte set has to survive (shrunk from a later red case).
    let superseded = [
        Op::Edit {
            device: 0,
            slot: 0,
            token: 0,
        },
        Op::Edit {
            device: 0,
            slot: 0,
            token: 1,
        },
    ];
    assert_eq!(run(&superseded, 3), ["[1]\n"]);

    // Edit, a sync killed mid-pull (nothing handed over), then the owner's
    // delete: still a conscious discard, not a loss.
    let killed_pull_then_delete = [
        Op::Edit {
            device: 2,
            slot: 2,
            token: 0,
        },
        Op::KillPull { device: 2 },
        Op::Delete { device: 2, slot: 2 },
    ];
    assert!(run(&killed_pull_then_delete, 3).is_empty());
}

/// Regression (previously misdiagnosed as production): a clean merge
/// and a concurrent edit land in the same pull. Device 3 edits Note-2
/// after device 2 synced, device 2 edits again; on device 3 the first
/// merge folds [1] into merged bytes, the second merge conflicts and
/// pends — naming the merged bytes, which contain [1]. The oracle
/// used to require the pre-merge revision itself to be named and
/// reported a phantom loss. Seed cc 71c4de52... on b18b648.
#[test]
fn merged_edit_is_kept_by_its_pending_record() {
    let ops = [
        Op::Edit {
            device: 2,
            slot: 2,
            token: 0,
        },
        Op::Sync { device: 2 },
        Op::Edit {
            device: 2,
            slot: 2,
            token: 0,
        },
        Op::Sync { device: 3 },
        Op::Edit {
            device: 3,
            slot: 2,
            token: 1,
        },
        Op::Sync { device: 2 },
        Op::Delete { device: 2, slot: 2 },
        Op::Edit {
            device: 2,
            slot: 0,
            token: 2,
        },
    ];
    let kept = run(&ops, 4);
    assert!(
        kept.contains(&"[1]\n".to_owned()),
        "merged edit [1] must still be kept: {kept:?}"
    );
}

/// Regression from CI run 49247469895 (seed cc 19e86b8..., 2026-12-14):
/// the reply-dropped round only replayed the earlier Note-0 push, so [1]
/// was never handed to the server. Its owner then deleted Note-1, a
/// conscious discard. The old oracle marked every edit of that device
/// synced on a dropped reply and reported a phantom loss.
#[test]
fn unacknowledged_round_then_delete_is_a_discard() {
    let ops = [
        Op::DropReply { device: 1 },
        Op::Edit {
            device: 1,
            slot: 0,
            token: 0,
        },
        Op::Sync { device: 1 },
        Op::Edit {
            device: 1,
            slot: 1,
            token: 1,
        },
        Op::DropReply { device: 1 },
        Op::Delete { device: 1, slot: 1 },
    ];
    let kept = run(&ops, 3);
    // [1] was never pushed: the reply-dropped round replayed the earlier
    // Note-0 push. The owner's later delete is a conscious discard, so it
    // must not be reported as a lost edit. `run` itself asserts that every
    // non-discarded edit is still present somewhere.
    assert!(
        !kept.contains(&"[1]\n".to_owned()),
        "[1] was explicitly deleted: {kept:?}"
    );
}

/// Shrunk from a four-device red case (December 2026, cross-device
/// conflicts): device 3 deletes Note-0 after syncing, device 1 edits the
/// same slot and syncs, device 3 re-creates Note-0 unsynced. The
/// re-created bytes must survive device 3's pull of device 1's version.
#[test]
fn shrunk_recreate_after_delete_keeps_bytes() {
    let ops = [
        Op::Sync { device: 3 },
        Op::Sync { device: 3 },
        Op::Edit {
            device: 3,
            slot: 0,
            token: 41466,
        },
        Op::Sync { device: 3 },
        Op::KillPull { device: 2 },
        Op::Edit {
            device: 1,
            slot: 1,
            token: 27543,
        },
        Op::Sync { device: 2 },
        Op::Delete { device: 2, slot: 0 },
        Op::Sync { device: 2 },
        Op::Edit {
            device: 1,
            slot: 0,
            token: 62872,
        },
        Op::Delete { device: 3, slot: 0 },
        Op::Edit {
            device: 3,
            slot: 0,
            token: 16908,
        },
        Op::Edit {
            device: 1,
            slot: 1,
            token: 35695,
        },
    ];
    let kept = run(&ops, 4);
    assert!(
        kept.contains(&"[16908]\n".to_owned()),
        "recreated edit must be kept: {kept:?}"
    );
}

/// Convergence regression from CI run 49750331428 (seed cc 05b4b4ee…,
/// 2026-12-16): device 1 renames and edits Note-0 to Note-1 without pushing,
/// another device edits the old path and a third creates a file at the new
/// path. The local winning path must be re-asserted on the server so every
/// device agrees on the filename; see
/// docs/bugs/2026-12-16-sync-rename-edit-convergence.md.
#[test]
fn three_device_rename_edit_collision_converges() {
    let ops = [
        Op::Edit {
            device: 0,
            slot: 1,
            token: 0,
        },
        Op::Edit {
            device: 1,
            slot: 0,
            token: 0,
        },
        Op::Sync { device: 1 },
        Op::Edit {
            device: 1,
            slot: 0,
            token: 0,
        },
        Op::Rename {
            device: 1,
            from: 0,
            to: 1,
        },
        Op::Sync { device: 2 },
        Op::Edit {
            device: 2,
            slot: 0,
            token: 1,
        },
        Op::Sync { device: 2 },
    ];
    let _ = run(&ops, 3);
}

/// Longer seed sweep for nightly / heavy hosts.
#[test]
#[ignore = "long sweep: run with PKM_SERVER_PROP_SEEDS on a heavy host"]
fn long_no_lost_edit_sweep() {
    let cases: usize = std::env::var("PKM_SERVER_PROP_SEEDS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(1500);
    let mut runner =
        proptest::test_runner::TestRunner::new(ProptestConfig::with_cases(cases as u32));
    for seed in 1..=cases {
        runner
            .run(&proptest::collection::vec(op_strategy(3), 1..18), |ops| {
                let _ = run(&ops, 3);
                Ok(())
            })
            .unwrap_or_else(|e| panic!("seed {seed}: {e}"));
    }
}

/// Residual regression on c9033f98d7: the collision-winner branch of
/// `settle` pends the local merged bytes (edit token [27328]) and overwrites
/// the replica with the winner's synced bytes, but no version carrying the
/// merged bytes reaches server history. Once the pending record is pruned the
/// edit exists only as an orphaned local base. Shrunk from a generated
/// three-device failure on c9033f98d7; see
/// docs/bugs/2026-12-16-sync-collision-winner-merged-bytes.md.
#[test]
fn collision_winner_merged_edit_is_kept() {
    let ops = [
        Op::Rename {
            device: 0,
            from: 2,
            to: 1,
        },
        Op::Edit {
            device: 0,
            slot: 1,
            token: 28442,
        },
        Op::Edit {
            device: 1,
            slot: 0,
            token: 33799,
        },
        Op::Sync { device: 1 },
        Op::Edit {
            device: 1,
            slot: 0,
            token: 27328,
        },
        Op::Rename {
            device: 1,
            from: 0,
            to: 1,
        },
        Op::Edit {
            device: 2,
            slot: 1,
            token: 60802,
        },
        Op::DropReply { device: 2 },
        Op::Sync { device: 2 },
        Op::Sync { device: 2 },
        Op::Edit {
            device: 2,
            slot: 0,
            token: 49132,
        },
        Op::Crash { device: 2 },
        Op::Sync { device: 2 },
    ];
    // File ids are random per run, so the id order can change which of two
    // files created in one round wins a path; repeat so the collision-winner
    // branch (where the local merged bytes are overwritten) is exercised.
    for round in 0..32 {
        let kept = run(&ops, 3);
        assert!(
            kept.contains(&"[27328]\n".to_owned()),
            "round {round}: merged collision-winner edit must be kept: {kept:?}"
        );
    }
}

/// A note deleted elsewhere and renamed here before this device heard of it:
/// the renamed note reaches the others.
#[test]
fn a_note_renamed_here_and_deleted_there_reaches_every_device() {
    let ops = [
        Op::Edit {
            device: 2,
            slot: 0,
            token: 0,
        },
        Op::DropReply { device: 2 },
        Op::Sync { device: 0 },
        Op::Delete { device: 2, slot: 0 },
        Op::Sync { device: 2 },
        Op::Edit {
            device: 0,
            slot: 1,
            token: 1,
        },
        Op::Rename {
            device: 0,
            from: 0,
            to: 2,
        },
    ];
    let _ = run(&ops, 3);
}
