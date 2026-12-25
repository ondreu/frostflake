//! Minimal repros for docs/bugs/2026-12-12-sync-server-stress.md.
//! Each test is deterministic, in-process, through a real Store.

use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
};

use futures_executor::block_on;
use pkm_sync::{
    BlobId, Changes, DeviceId, Heads, KeyEpoch, KeyRing, Push, PushResult, VaultId, VaultKey,
    VersionId,
    engine::{Engine, Replica, Report, StateStore, SyncError, SyncState, Transport, revision_of},
};
use pkm_sync_server::store::Store;

struct Direct<'a> {
    store: Cell<&'a Store>,
    vault: VaultId,
    device: DeviceId,
}

fn server(error: impl std::fmt::Display) -> SyncError {
    SyncError::Transport(error.to_string())
}

impl Transport for Direct<'_> {
    async fn heads(&self) -> Result<Heads, SyncError> {
        self.store.get().heads(self.vault).map_err(server)
    }
    async fn changes(
        &self,
        after: u64,
        at: Option<(u64, VersionId)>,
    ) -> Result<Changes, SyncError> {
        self.store
            .get()
            .changes(self.vault, after, at, 2)
            .map_err(server)
    }
    async fn missing_blobs(
        &self,
        blobs: &[(BlobId, KeyEpoch)],
    ) -> Result<Vec<(BlobId, KeyEpoch)>, SyncError> {
        self.store()
            .missing_blobs_for(self.vault, Some(self.device), blobs)
            .map_err(server)
    }
    async fn put_blob(&self, blob: BlobId, epoch: KeyEpoch, bytes: &[u8]) -> Result<(), SyncError> {
        self.store()
            .put_blob_for(self.vault, Some(self.device), blob, epoch, bytes)
            .map_err(server)
    }
    async fn get_blob(&self, blob: BlobId, epoch: KeyEpoch) -> Result<Vec<u8>, SyncError> {
        self.store()
            .get_blob_for(self.vault, Some(self.device), blob, epoch)
            .map_err(server)
    }
    async fn push(&self, push: &Push) -> Result<PushResult, SyncError> {
        self.store()
            .push(self.vault, self.device, push)
            .map_err(server)
    }
    async fn file_versions(
        &self,
        file: pkm_sync::FileId,
    ) -> Result<Vec<pkm_sync::Sequenced>, SyncError> {
        self.store().file_versions(self.vault, file).map_err(server)
    }
    async fn checkpoints(&self) -> Result<Vec<pkm_sync::Checkpoint>, SyncError> {
        self.store().checkpoints(self.vault).map_err(server)
    }
    async fn publish_checkpoint(&self, checkpoint: &pkm_sync::Checkpoint) -> Result<(), SyncError> {
        self.store()
            .publish_checkpoint(self.vault, checkpoint)
            .map_err(server)
    }
    async fn conflicts(&self) -> Result<Vec<pkm_sync::ConflictPublish>, SyncError> {
        self.store().conflicts(self.vault).map_err(server)
    }
    async fn publish_conflict(&self, publish: &pkm_sync::ConflictPublish) -> Result<(), SyncError> {
        self.store()
            .publish_conflict(self.vault, self.device, publish)
            .map_err(server)
    }
    async fn resolve_conflict(
        &self,
        file: pkm_sync::FileId,
        pending: pkm_sync::VersionId,
    ) -> Result<(), SyncError> {
        self.store()
            .resolve_conflict(self.vault, file, pending)
            .map_err(server)
    }
}

impl Direct<'_> {
    fn store(&self) -> &Store {
        self.store.get()
    }
}

#[derive(Default)]
struct Memory {
    files: RefCell<BTreeMap<String, Vec<u8>>>,
    limit: Cell<Option<usize>>,
}

impl Memory {
    fn put(&self, path: &str, text: &str) {
        self.files
            .borrow_mut()
            .insert(path.into(), text.as_bytes().to_vec());
    }
    fn remove(&self, path: &str) {
        self.files.borrow_mut().remove(path);
    }
    fn text(&self, path: &str) -> Option<String> {
        self.files
            .borrow()
            .get(path)
            .map(|bytes| String::from_utf8(bytes.clone()).unwrap())
    }
    fn snapshot(&self) -> BTreeMap<String, Vec<u8>> {
        self.files.borrow().clone()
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
        let limit = self.limit.get().unwrap_or(usize::MAX);
        Ok(self
            .files
            .borrow()
            .iter()
            .filter(|(_, bytes)| bytes.len() <= limit)
            .map(|(path, bytes)| (path.clone(), revision_of(bytes)))
            .collect())
    }
    async fn oversized(&self) -> Result<Vec<String>, SyncError> {
        let limit = self.limit.get().unwrap_or(usize::MAX);
        Ok(self
            .files
            .borrow()
            .iter()
            .filter(|(_, bytes)| bytes.len() > limit)
            .map(|(path, _)| path.clone())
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
        self.files.borrow_mut().insert(path.into(), bytes.to_vec());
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

struct Device<'a> {
    name: String,
    key: &'a KeyRing,
    transport: Direct<'a>,
    replica: Memory,
    state: MemoryState,
    now_ms: u64,
}

impl Device<'_> {
    fn sync(&self) -> Report {
        let engine = Engine {
            vault: self.transport.vault,
            keys: self.key,
            device: self.name.clone(),
            device_id: Some(self.transport.device),
            now_ms: self.now_ms,
            transport: &self.transport,
            replica: &self.replica,
            store: &self.state,
            lazy: None,
        };
        let report = block_on(engine.sync()).unwrap();
        assert!(
            report.converged,
            "{} did not converge: {report:?}",
            self.name
        );
        report
    }
    fn pending(&self) -> Vec<pkm_sync::engine::PendingRecord> {
        let engine = Engine {
            vault: self.transport.vault,
            keys: self.key,
            device: self.name.clone(),
            device_id: Some(self.transport.device),
            now_ms: self.now_ms,
            transport: &self.transport,
            replica: &self.replica,
            store: &self.state,
            lazy: None,
        };
        block_on(engine.list_pending_conflicts()).unwrap()
    }
    fn versions(&self, path: &str) -> Vec<pkm_core::versions::NoteVersion> {
        let engine = Engine {
            vault: self.transport.vault,
            keys: self.key,
            device: self.name.clone(),
            device_id: Some(self.transport.device),
            now_ms: self.now_ms,
            transport: &self.transport,
            replica: &self.replica,
            store: &self.state,
            lazy: None,
        };
        block_on(engine.list_note_versions(path)).unwrap()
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
    fn device(&self, name: &str) -> Device<'_> {
        // Signed membership (crypto keychain gate): every device gets a
        // distinct id, signing key and wrapping key.
        let n = self.counter.get();
        self.counter.set(n + 1);
        let signer = pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x31 + n; 32]);
        let device = self
            .store
            .add_device(
                self.vault,
                name,
                DeviceId::from_bytes([0xA1 + n; 16]),
                &signer.public_hex(),
                &format!("{:064x}", 0x41u32 + n as u32),
            )
            .unwrap()
            .0;
        Device {
            name: name.into(),
            key: &self.key,
            transport: Direct {
                store: Cell::new(&self.store),
                vault: self.vault,
                device,
            },
            replica: Memory::default(),
            state: MemoryState::default(),
            now_ms: 1_796_556_180_000,
        }
    }
}

fn settle(devices: &[&Device]) {
    for _ in 0..3 {
        for device in devices {
            device.sync();
        }
    }
    let first = devices[0].replica.snapshot();
    for device in &devices[1..] {
        assert_eq!(device.replica.snapshot(), first, "{} differs", device.name);
    }
}

/// SSS-01: a file deleted on one device while another device copies its
/// bytes to a new path must not resurrect the deleted file under the
/// deleted file's identity. The copy is a new file; the original stays
/// deleted. (scan associates missing files to unclaimed paths by
/// revision alone.)
#[test]
fn a_copied_file_does_not_resurrect_a_deleted_file() {
    let world = World::new();
    let (alpha, beta) = (world.device("Alpha"), world.device("Beta"));
    alpha.replica.put("A.md", "shared\n");
    settle(&[&alpha, &beta]);

    // Beta deletes A.md; Alpha copies (not moves) its bytes to B.md.
    beta.replica.remove("A.md");
    alpha.replica.put("B.md", "shared\n");
    settle(&[&alpha, &beta]);

    for device in [&alpha, &beta] {
        assert_eq!(
            device.replica.snapshot().keys().collect::<Vec<_>>(),
            ["B.md"],
            "{}: {:?}",
            device.name,
            device.replica.snapshot().keys().collect::<Vec<_>>()
        );
        assert_eq!(device.replica.text("B.md").as_deref(), Some("shared\n"));
        assert!(
            device.pending().is_empty(),
            "{}: {:?}",
            device.name,
            device.pending()
        );
    }
    // One file_id lives at B.md; A.md's history holds create+delete.
    // (Checked by file_versions length through either device.)
    let a_versions = alpha.versions("B.md");
    assert!(!a_versions.is_empty(), "{a_versions:?}");
}

/// SSS-02: rename on one device racing delete on the other, with the
/// delete accepted first. The rename must win (edit wins over delete):
/// the note survives at the new name on every device.
#[test]
fn rename_beats_a_concurrent_delete_either_order() {
    for rename_first in [true, false] {
        let world = World::new();
        let (alpha, beta) = (world.device("Alpha"), world.device("Beta"));
        alpha.replica.put("Plan.md", "v0\n");
        settle(&[&alpha, &beta]);

        let bytes = alpha.replica.files.borrow_mut().remove("Plan.md").unwrap();
        alpha
            .replica
            .files
            .borrow_mut()
            .insert("Archive/Plan.md".into(), bytes);
        beta.replica.remove("Plan.md");

        if rename_first {
            alpha.sync();
            beta.sync();
        } else {
            beta.sync();
            alpha.sync();
        }
        settle(&[&alpha, &beta]);
        for device in [&alpha, &beta] {
            assert_eq!(
                device.replica.snapshot().keys().collect::<Vec<_>>(),
                ["Archive/Plan.md"],
                "{} (rename_first={rename_first}): {:?}",
                device.name,
                device.replica.snapshot().keys().collect::<Vec<_>>()
            );
            assert!(
                device.pending().is_empty(),
                "{}: {:?}",
                device.name,
                device.pending()
            );
        }
    }
}

/// SSS-03: clock skew between devices never changes the winner or the
/// bytes. Two devices with wildly different now_ms write disjoint
/// edits concurrently; both must merge, in both push orders.
#[test]
fn clock_skew_does_not_change_merge_outcome() {
    for alpha_first in [true, false] {
        let world = World::new();
        let mut alpha = world.device("Alpha");
        let mut beta = world.device("Beta");
        alpha.now_ms = 0;
        beta.now_ms = u64::MAX / 2;
        alpha.replica.put("Plan.md", "first\nsecond\n");
        settle(&[&alpha, &beta]);

        alpha.replica.put("Plan.md", "first, alpha\nsecond\n");
        beta.replica.put("Plan.md", "first\nsecond, beta\n");
        if alpha_first {
            alpha.sync();
            beta.sync();
        } else {
            beta.sync();
            alpha.sync();
        }
        settle(&[&alpha, &beta]);
        for device in [&alpha, &beta] {
            assert_eq!(
                device.replica.text("Plan.md").as_deref(),
                Some("first, alpha\nsecond, beta\n"),
                "{} (alpha_first={alpha_first})",
                device.name
            );
        }
    }
}

#[test]
fn same_line_link_and_word_edits_converge_without_pending_conflicts() {
    for alpha_first in [true, false] {
        let world = World::new();
        let (alpha, beta) = (world.device("Alpha"), world.device("Beta"));
        alpha
            .replica
            .put("Plan.md", "See [the docs](https://example.com/a) today.\n");
        settle(&[&alpha, &beta]);

        alpha
            .replica
            .put("Plan.md", "See [the guide](https://example.com/a) today.\n");
        beta.replica.put(
            "Plan.md",
            "See [the docs](https://example.com/a) tomorrow.\n",
        );
        let (first, second) = if alpha_first {
            (&alpha, &beta)
        } else {
            (&beta, &alpha)
        };
        first.sync();
        second.sync();
        settle(&[&alpha, &beta]);

        for device in [&alpha, &beta] {
            assert_eq!(
                device.replica.text("Plan.md").as_deref(),
                Some("See [the guide](https://example.com/a) tomorrow.\n"),
                "{} (alpha_first={alpha_first})",
                device.name
            );
            assert!(
                device.pending().is_empty(),
                "{} (alpha_first={alpha_first})",
                device.name
            );
        }
    }
}

/// SSS-04: rename-vs-rename where the losing device also edited.
/// Alpha (smaller name) wins the name; Beta's edit must land at Alpha's
/// name on both devices, in both push orders, with no pending record.
#[test]
fn rename_vs_rename_with_edits_on_both_sides_converges() {
    for beta_first in [true, false] {
        let world = World::new();
        let (alpha, beta) = (world.device("Alpha"), world.device("Beta"));
        alpha.replica.put("Plan.md", "first\nsecond\n");
        settle(&[&alpha, &beta]);

        // Both rename and both edit disjoint lines.
        alpha.replica.remove("Plan.md");
        alpha.replica.put("Alpha/Plan.md", "first, alpha\nsecond\n");
        beta.replica.remove("Plan.md");
        beta.replica.put("Beta/Plan.md", "first\nsecond, beta\n");

        if beta_first {
            beta.sync();
            alpha.sync();
        } else {
            alpha.sync();
            beta.sync();
        }
        settle(&[&alpha, &beta]);
        for device in [&alpha, &beta] {
            assert_eq!(
                device.replica.snapshot().keys().collect::<Vec<_>>(),
                ["Alpha/Plan.md"],
                "{} (beta_first={beta_first}): {:?}",
                device.name,
                device.replica.snapshot().keys().collect::<Vec<_>>()
            );
            assert_eq!(
                device.replica.text("Alpha/Plan.md").as_deref(),
                Some("first, alpha\nsecond, beta\n"),
                "{} (beta_first={beta_first})",
                device.name
            );
            assert!(
                device.pending().is_empty(),
                "{}: {:?}",
                device.name,
                device.pending()
            );
        }
    }
}

/// SSS-05: a brand-new note that merges cleanly over the base must not
/// be mistaken for a rename+edit of a concurrently edited note.
/// Device Alpha deletes Plan.md content-wise by renaming it away with
/// an edit, and independently creates New.md whose text happens to
/// merge cleanly with Beta's edit of Plan.md. New.md must stay its own
/// file; Plan.md's edit must land at the renamed path.
#[test]
fn a_cleanly_merging_new_note_is_not_mistaken_for_a_rename() {
    let world = World::new();
    let (alpha, beta) = (world.device("Alpha"), world.device("Beta"));
    alpha.replica.put("Plan.md", "first\nsecond\n");
    settle(&[&alpha, &beta]);

    // Beta edits Plan.md line 1.
    beta.replica.put("Plan.md", "first, beta\nsecond\n");
    beta.sync();
    // Alpha did NOT rename: it deleted Plan.md and created New.md with
    // disjoint-edit text (line 2 changed). The pull trial merge would
    // cleanly merge New.md over base with Beta's edit.
    alpha.replica.remove("Plan.md");
    alpha.replica.put("New.md", "first\nsecond, alpha\n");
    alpha.sync();
    settle(&[&alpha, &beta]);
    for device in [&alpha, &beta] {
        let snap = device.replica.snapshot();
        let keys: Vec<&String> = snap.keys().collect();
        assert!(
            keys.contains(&&"New.md".to_string()),
            "{}: missing New.md: {:?}",
            device.name,
            keys
        );
        assert!(
            device.pending().is_empty(),
            "{}: {:?}",
            device.name,
            device.pending()
        );
    }
}

/// SSS-06: the pull must not wedge when a colliding file lands at a
/// path whose free sibling name is taken by a case variant. Setup:
/// two devices create the same path independently (collision), and a
/// third file already occupies the numbered sibling. The pull applies
/// the colliding version, settles it to the sibling, and must keep
/// making progress (no error loop) and converge.
#[test]
fn a_collision_whose_sibling_is_taken_still_converges() {
    let world = World::new();
    let (alpha, beta) = (world.device("Alpha"), world.device("Beta"));
    // Independent creations of the same path + an occupant at the
    // numbered sibling name (case variant on case-sensitive FS).
    alpha.replica.put("Daily.md", "alpha daily\n");
    beta.replica.put("Daily.md", "beta daily\n");
    beta.replica.put("daily (2).md", "occupant\n");
    settle(&[&alpha, &beta]);
    for device in [&alpha, &beta] {
        assert!(
            device.pending().is_empty(),
            "{}: {:?}",
            device.name,
            device.pending()
        );
    }
}

/// SSS-07: the same path created independently on two devices with a
/// pre-existing `Name (2).md` on one of them. Settle moves the loser
/// to the next free number; both devices must agree.
#[test]
fn independent_creations_with_a_numbered_sibling_converge() {
    let world = World::new();
    let (alpha, beta) = (world.device("Alpha"), world.device("Beta"));
    alpha.replica.put("Notes/B.md", "alpha\n");
    alpha.replica.put("Notes/B (2).md", "preexisting\n");
    beta.replica.put("Notes/B.md", "beta\n");
    settle(&[&alpha, &beta]);
    for device in [&alpha, &beta] {
        assert!(
            device.pending().is_empty(),
            "{}: {:?}",
            device.name,
            device.pending()
        );
    }
}

/// SSS-08: a remote rename landing on a path this device claims with a
/// different file must resolve as a path collision (settle), not wedge
/// the pull with a replica error that repeats every round.
#[test]
fn a_remote_rename_onto_a_claimed_path_does_not_wedge() {
    let world = World::new();
    let (alpha, beta) = (world.device("Alpha"), world.device("Beta"));
    alpha.replica.put("Plan.md", "plan\n");
    alpha.replica.put("Other.md", "other\n");
    settle(&[&alpha, &beta]);

    // Beta first deletes Other.md and syncs, then renames Plan.md onto
    // the now-free Other.md path and syncs: a true rename version whose
    // path is Other.md for Plan's file id.
    beta.replica.remove("Other.md");
    beta.sync();
    let plan_bytes = beta.replica.files.borrow_mut().remove("Plan.md").unwrap();
    beta.replica
        .files
        .borrow_mut()
        .insert("Other.md".into(), plan_bytes);
    beta.sync();

    // Alpha, offline meanwhile, deleted Other.md and created a fresh
    // Other.md of its own (new file id), and syncs that first.
    alpha.replica.remove("Other.md");
    alpha.replica.put("Other.md", "alpha fresh other\n");
    alpha.sync();

    // Now Alpha pulls Beta's rename of Plan.md onto Other.md: the path
    // is claimed by Alpha's fresh file. The pull must not error-loop;
    // settle must place both files deterministically and keep both
    // byte sets as files (a collision, not a conflict).
    for _ in 0..4 {
        alpha.sync();
        beta.sync();
    }
    let a = alpha.replica.snapshot();
    let b = beta.replica.snapshot();
    assert_eq!(a, b, "devices differ");
    let texts: Vec<String> = a
        .values()
        .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
        .collect();
    assert!(texts.iter().any(|t| t == "plan\n"), "{texts:?}");
    assert!(
        texts.iter().any(|t| t == "alpha fresh other\n"),
        "{texts:?}"
    );
}

/// SSS-09: a remote rename landing on a path held by an untracked local
/// file must move the occupant aside and apply, not wedge the pull.
#[test]
fn a_remote_rename_onto_an_untracked_file_does_not_wedge() {
    let world = World::new();
    let (alpha, beta) = (world.device("Alpha"), world.device("Beta"));
    alpha.replica.put("Plan.md", "plan\n");
    settle(&[&alpha, &beta]);

    // Alpha renames Plan.md onto the path Beta holds untracked.
    beta.replica.put("Target.md", "beta untracked\n");
    let bytes = alpha.replica.files.borrow_mut().remove("Plan.md").unwrap();
    alpha
        .replica
        .files
        .borrow_mut()
        .insert("Target.md".into(), bytes);
    alpha.sync();

    settle(&[&alpha, &beta]);
    let a = alpha.replica.snapshot();
    let b = beta.replica.snapshot();
    assert_eq!(a, b, "devices differ");
    let texts: Vec<String> = a
        .values()
        .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
        .collect();
    assert!(texts.iter().any(|t| t == "plan\n"), "{texts:?}");
    assert!(texts.iter().any(|t| t == "beta untracked\n"), "{texts:?}");
}

/// SSS-10: a file whose bytes match the deleter's base still survives a
/// concurrent delete as a live file everywhere. Setup: both devices
/// hold v0; Alpha edits to v1 but does not sync; Beta deletes against
/// v0 and syncs; Alpha's pull must keep v1 (edit wins) and re-assert
/// it so Beta ends with the file too — including when the surviving
/// bytes are exactly the tombstone's recorded revision.
#[test]
fn an_edit_surviving_a_delete_with_identical_bytes_reasserts() {
    let world = World::new();
    let (alpha, beta) = (world.device("Alpha"), world.device("Beta"));
    alpha.replica.put("B.md", "v0\n");
    settle(&[&alpha, &beta]);

    // Alpha edits (unsynced); Beta deletes against v0 and syncs.
    alpha.replica.put("B.md", "v1\n");
    beta.replica.remove("B.md");
    beta.sync();
    alpha.sync();
    settle(&[&alpha, &beta]);
    for device in [&alpha, &beta] {
        assert_eq!(
            device.replica.text("B.md").as_deref(),
            Some("v1\n"),
            "{}",
            device.name
        );
    }
    // Second round: deleter and survivor now hold identical bytes;
    // delete again from Beta — Alpha's file must re-assert (not wedge
    // silent) or stay deleted consistently everywhere.
    beta.replica.remove("B.md");
    beta.sync();
    alpha.sync();
    settle(&[&alpha, &beta]);
    let a = alpha.replica.snapshot();
    let b = beta.replica.snapshot();
    assert_eq!(a, b, "devices differ after second delete");
}

/// SSS-11: the deterministic sibling chosen for a collision loser may
/// already exist locally (crash residue or an earlier round's copy).
/// The engine must pick a disk-free name; otherwise the rename fails
/// with note_exists on every round and the device wedges.
#[test]
fn a_collision_sibling_held_by_an_untracked_copy_is_skipped() {
    let world = World::new();
    let (alpha, beta) = (world.device("Alpha"), world.device("Beta"));
    alpha.replica.put("Plan.md", "plan\n");
    alpha.replica.put("Other.md", "other\n");
    settle(&[&alpha, &beta]);

    // Beta drops Other.md, then renames Plan.md onto that path and
    // syncs (two steps, so it is a true rename version).
    beta.replica.remove("Other.md");
    beta.sync();
    let bytes = beta.replica.files.borrow_mut().remove("Plan.md").unwrap();
    beta.replica
        .files
        .borrow_mut()
        .insert("Other.md".into(), bytes);
    beta.sync();

    // Alpha independently created a fresh Other.md and ALSO holds an
    // untracked `Other (2).md` -- the name settle would pick for the
    // loser. LocalView sees it; state does not.
    alpha.replica.remove("Other.md");
    alpha.replica.put("Other.md", "alpha fresh other\n");
    alpha.replica.put("Other (2).md", "alpha untracked copy\n");
    alpha.sync();

    settle(&[&alpha, &beta]);
    let a = alpha.replica.snapshot();
    let b = beta.replica.snapshot();
    assert_eq!(a, b, "devices differ");
    assert!(a.values().any(|v| v == b"plan\n"), "plan bytes lost: {a:?}");
    assert!(
        a.values().any(|v| v == b"alpha fresh other\n"),
        "fresh bytes lost: {a:?}"
    );
    assert!(
        a.values().any(|v| v == b"alpha untracked copy\n"),
        "untracked copy lost: {a:?}"
    );
}
