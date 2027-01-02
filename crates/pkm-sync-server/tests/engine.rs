//! Two or more devices syncing through one real store, in one process.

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
    /// Swapped for a copy restored from an older backup.
    store: Cell<&'a Store>,
    vault: VaultId,
    device: DeviceId,
    /// Apply the next push but report a network failure.
    drop_reply: Cell<bool>,
    /// Fail the n-th next pull (1 = the next one), as if the device were
    /// killed there.
    fail_pull: Cell<u32>,
    /// Blob bodies fetched from the server.
    blob_gets: Cell<usize>,
}

impl<'a> Direct<'a> {
    fn store(&self) -> &'a Store {
        self.store.get()
    }
}

fn server(error: impl std::fmt::Display) -> SyncError {
    SyncError::Transport(error.to_string())
}

impl Transport for Direct<'_> {
    async fn heads(&self) -> Result<Heads, SyncError> {
        self.store().heads(self.vault).map_err(server)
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
        // Small pages, to exercise paging.
        self.store()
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
        self.blob_gets.set(self.blob_gets.get() + 1);
        self.store()
            .get_blob_for(self.vault, Some(self.device), blob, epoch)
            .map_err(server)
    }
    async fn push(&self, push: &Push) -> Result<PushResult, SyncError> {
        let result = self
            .store()
            .push(self.vault, self.device, push)
            .map_err(server)?;
        if self.drop_reply.replace(false) {
            return Err(SyncError::Transport("connection reset".into()));
        }
        Ok(result)
    }
    async fn file_versions(
        &self,
        file: pkm_sync::FileId,
    ) -> Result<Vec<pkm_sync::Sequenced>, SyncError> {
        let versions = self
            .store()
            .file_versions(self.vault, file)
            .map_err(server)?;
        Ok(versions)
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

#[derive(Default)]
struct Memory {
    files: RefCell<BTreeMap<String, Vec<u8>>>,
    /// Files longer than this are left out of `list`, as `VaultReplica`
    /// does with its size limit.
    limit: Cell<Option<usize>>,
    /// How many times the engine listed the replica.
    lists: Cell<usize>,
    /// A file changed by someone else just before the engine's next write.
    external_edits: RefCell<Vec<(String, String)>>,
    /// Notes with `#private` in them are left out, as by a rule of the vault.
    private: Cell<bool>,
    left_out: RefCell<Vec<String>>,
    /// Something is kept off this device, as the sync between devices offers.
    hides: Cell<bool>,
    /// A file changed by someone else right after the engine listed them for
    /// the given time.
    after_listing: RefCell<Option<(usize, String, String)>>,
}

const PRIVATE: &[u8] = b"#private";
fn is_private(bytes: &[u8]) -> bool {
    bytes.windows(PRIVATE.len()).any(|part| part == PRIVATE)
}

impl Memory {
    fn put(&self, path: &str, text: &str) {
        self.files
            .borrow_mut()
            .insert(path.into(), text.as_bytes().to_vec());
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
    fn lists(&self) -> usize {
        self.lists.get()
    }
    fn edit_before_next_write(&self, path: &str, text: &str) {
        self.external_edits
            .borrow_mut()
            .push((path.into(), text.into()));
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
        self.lists.set(self.lists.get() + 1);
        let limit = self.limit.get().unwrap_or(usize::MAX);
        let listed = self
            .files
            .borrow()
            .iter()
            .filter(|(_, bytes)| bytes.len() <= limit)
            .filter(|(_, bytes)| !(self.private.get() && is_private(bytes)))
            .map(|(path, bytes)| (path.clone(), revision_of(bytes)))
            .collect();
        *self.left_out.borrow_mut() = self
            .files
            .borrow()
            .iter()
            .filter(|(_, bytes)| self.private.get() && is_private(bytes))
            .map(|(path, _)| path.clone())
            .collect();
        let now = self.lists.get();
        let edit = self
            .after_listing
            .borrow_mut()
            .take_if(|(at, ..)| *at == now);
        if let Some((_, path, text)) = edit {
            self.put(&path, &text);
        }
        Ok(listed)
    }
    async fn left_out(&self) -> Result<Vec<String>, SyncError> {
        Ok(self.left_out.borrow().clone())
    }
    async fn hides(&self) -> Result<bool, SyncError> {
        Ok(self.hides.get())
    }
    async fn stop_hiding(&self) -> Result<(), SyncError> {
        self.hides.set(false);
        Ok(())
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
        let injected = {
            let mut pending = self.external_edits.borrow_mut();
            pending
                .iter()
                .position(|(target, _)| target == path)
                .map(|index| pending.remove(index).1)
        };
        if let Some(text) = injected {
            self.files
                .borrow_mut()
                .insert(path.into(), text.into_bytes());
        }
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
    lazy: bool,
}

impl Device<'_> {
    fn sync(&self) -> Report {
        let engine = Engine {
            vault: self.transport.vault,
            keys: self.key,
            device: self.name.clone(),
            device_id: Some(self.transport.device),
            now_ms: 1_796_556_180_000,
            transport: &self.transport,
            replica: &self.replica,
            store: &self.state,
            lazy: self.lazy.then_some(is_lazy_test),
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
            now_ms: 1_796_556_180_000,
            transport: &self.transport,
            replica: &self.replica,
            store: &self.state,
            lazy: self.lazy.then_some(is_lazy_test),
        };
        block_on(engine.list_pending_conflicts()).unwrap()
    }

    fn resolve_pending(&self, path: &str, choice: pkm_sync::engine::ConflictChoice) -> bool {
        let engine = Engine {
            vault: self.transport.vault,
            keys: self.key,
            device: self.name.clone(),
            device_id: Some(self.transport.device),
            now_ms: 1_796_556_180_000,
            transport: &self.transport,
            replica: &self.replica,
            store: &self.state,
            lazy: self.lazy.then_some(is_lazy_test),
        };
        block_on(engine.resolve_pending_conflict(path, choice)).unwrap()
    }
}

/// The web-server-mode rule used by these tests: only note/base/canvas files
/// are eager; every other path is a lazy attachment.
fn is_lazy_test(metadata: &pkm_sync::Metadata) -> bool {
    let lower = metadata.path.to_ascii_lowercase();
    !(lower.ends_with(".md") || lower.ends_with(".base") || lower.ends_with(".canvas"))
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
                drop_reply: Cell::new(false),
                fail_pull: Cell::new(0),
                blob_gets: Cell::new(0),
            },
            replica: Memory::default(),
            state: MemoryState::default(),
            lazy: false,
        }
    }
}

const DAILY: &str = "Daily/2026-12-06.md";
const TEXT: &str = "\u{feff}# Daily\r\n\r\nPlan the pump check.\r\n\r\n- [ ] Order filters\r\n";

/// Syncs every device until nothing changes, then checks they agree.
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

const RULE: &str = ".frostflake/sync.json";

/// Home and work with the same notes; at work `#private` does not sync.
fn home_and_work(world: &World) -> [Device<'_>; 2] {
    let (home, work) = (world.device("Home"), world.device("Work"));
    work.replica.private.set(true);
    home.replica.put("A.md", "one\ntwo\nthree\n");
    home.replica.put("B.md", "other\n");
    home.replica.put(RULE, r##"{"exclude":["#private"]}"##);
    settle(&[&home, &work]);
    assert_eq!(home.replica.snapshot(), work.replica.snapshot());
    [home, work]
}

/// As [`settle`], where the devices do not have to hold the same.
fn rounds(devices: &[&Device]) {
    for _ in 0..3 {
        for device in devices {
            device.sync();
        }
    }
}

#[test]
fn a_private_tag_keeps_a_note_here_and_deletes_it_nowhere() {
    let world = World::new();
    let [home, work] = home_and_work(&world);
    work.replica.put("A.md", "one\ntwo\nthree #private\n");
    work.replica.put("New.md", "#private too\n");
    rounds(&[&home, &work]);
    assert_eq!(
        home.replica.text("A.md").as_deref(),
        Some("one\ntwo\nthree\n")
    );
    assert_eq!(home.replica.text("New.md"), None);
    // What is written at home meanwhile waits, and comes together with what
    // was written here once the tag is gone.
    home.replica.put("A.md", "ONE\ntwo\nthree\n");
    rounds(&[&home, &work]);
    assert_eq!(
        work.replica.text("A.md").as_deref(),
        Some("one\ntwo\nthree #private\n")
    );
    assert!(work.pending().is_empty(), "there is nothing to review");
    work.replica.put("A.md", "one\ntwo\nthree, and more\n");
    rounds(&[&home, &work]);
    for device in [&home, &work] {
        let text = device.replica.text("A.md");
        assert_eq!(text.as_deref(), Some("ONE\ntwo\nthree, and more\n"));
    }
}

#[test]
fn a_private_note_that_is_renamed_stays_with_the_others() {
    let world = World::new();
    let [home, work] = home_and_work(&world);
    work.replica.put("A.md", "one #private\n");
    rounds(&[&home, &work]);
    // At home: work keeps its own, and home keeps the new name.
    let text = home.replica.files.borrow_mut().remove("A.md").unwrap();
    home.replica
        .files
        .borrow_mut()
        .insert("Plan.md".into(), text);
    rounds(&[&home, &work]);
    assert!(home.replica.text("Plan.md").is_some());
    assert_eq!(work.replica.text("A.md").as_deref(), Some("one #private\n"));
    assert_eq!(work.replica.text("Plan.md"), None, "it waits");
    // Once it syncs again it is one note under the new name.
    work.replica.put("A.md", "one\ntwo\nthree\nfour\n");
    settle(&[&home, &work]);
    assert_eq!(work.replica.text("A.md"), None);
    let text = work.replica.text("Plan.md");
    assert_eq!(text.as_deref(), Some("one\ntwo\nthree\nfour\n"));
    // Here: the others keep what they have, also over many rounds.
    work.replica.put("B.md", "other #private\n");
    rounds(&[&home, &work]);
    let text = work.replica.files.borrow_mut().remove("B.md").unwrap();
    work.replica.files.borrow_mut().insert("C.md".into(), text);
    rounds(&[&home, &work]);
    rounds(&[&home, &work]);
    assert_eq!(home.replica.text("B.md").as_deref(), Some("other\n"));
    assert_eq!(home.replica.text("C.md"), None);
}

#[test]
fn a_note_waits_for_a_name_that_a_private_one_has() {
    let world = World::new();
    let [home, work] = home_and_work(&world);
    work.replica.put("Own.md", "mine #private\n");
    rounds(&[&home, &work]);
    let text = home.replica.files.borrow_mut().remove("A.md").unwrap();
    home.replica
        .files
        .borrow_mut()
        .insert("Own.md".into(), text);
    rounds(&[&home, &work]);
    assert_eq!(
        work.replica.text("Own.md").as_deref(),
        Some("mine #private\n")
    );
    // Written here meanwhile: it waits, and every round still ends well.
    work.replica.put("A.md", "one\ntwo\nthree\nfour\n");
    rounds(&[&home, &work]);
    assert_eq!(
        home.replica.text("Own.md").as_deref(),
        Some("one\ntwo\nthree\n")
    );
    work.replica.put("Own.md", "mine\n");
    settle(&[&work, &home]);
    let files = home.replica.snapshot();
    let texts: Vec<&[u8]> = files.values().map(Vec::as_slice).collect();
    assert!(
        texts.contains(&&b"one\ntwo\nthree\nfour\n"[..]),
        "{files:?}"
    );
    assert!(texts.contains(&&b"mine\n"[..]), "{files:?}");
}

#[test]
fn without_the_rule_a_private_note_that_is_gone_here_comes_back() {
    let world = World::new();
    let [home, work] = home_and_work(&world);
    work.replica.put("B.md", "other #private\n");
    rounds(&[&home, &work]);
    work.replica.files.borrow_mut().remove("B.md");
    home.replica.put("B.md", "other, and more\n");
    rounds(&[&home, &work]);
    assert_eq!(work.replica.text("B.md"), None);
    assert!(home.replica.text("B.md").is_some());
    home.replica.put(RULE, "{}");
    work.replica.private.set(false);
    settle(&[&home, &work]);
    assert_eq!(
        work.replica.text("B.md").as_deref(),
        Some("other, and more\n")
    );
}

#[test]
fn a_server_restored_from_a_backup_takes_nothing_from_a_private_note() {
    for after in ["newer, two\n", "newer, two\nand here\n"] {
        let world = World::new();
        let [home, work] = home_and_work(&world);
        let saved = tempfile::tempdir().unwrap();
        backup(world._root.path(), saved.path());
        work.replica.put("A.md", "newer, two\n");
        settle(&[&work, &home]);
        work.replica.put("A.md", "newer, two #private\n");
        rounds(&[&work, &home]);
        let restored = Store::open(saved.path()).unwrap();
        work.transport.store.set(&restored);
        home.transport.store.set(&restored);
        work.sync();
        work.replica.put("A.md", after);
        settle(&[&work, &home]);
        assert_eq!(home.replica.text("A.md").as_deref(), Some(after));
    }
}

#[test]
fn a_note_made_private_after_it_was_listed_is_not_sent() {
    // After each listing of a round: the one a push goes by is among them.
    for listing in 1..=4 {
        for (path, before) in [("Diary.md", "mine\n"), ("B.md", "other, longer\n")] {
            let world = World::new();
            let [home, work] = home_and_work(&world);
            work.replica.put(path, before);
            let text = format!("{before}a secret #private\n");
            let at = work.replica.lists() + listing;
            *work.replica.after_listing.borrow_mut() = Some((at, path.into(), text.clone()));
            rounds(&[&work, &home]);
            assert!(work.replica.after_listing.borrow().is_none());
            assert_eq!(work.replica.text(path), Some(text));
            let told = home.replica.text(path).unwrap_or_default();
            assert!(!told.contains("secret"), "{path}, {listing}: {told}");
        }
    }
}

#[test]
fn what_was_kept_off_this_device_comes_back_before_it_reads_as_deleted() {
    let world = World::new();
    let [home, work] = home_and_work(&world);
    // The devices synced with each other for a while, and work hid a note.
    work.replica.files.borrow_mut().remove("A.md");
    work.replica.hides.set(true);
    work.replica.put("B.md", "other, from work\n");
    settle(&[&work, &home]);
    for device in [&home, &work] {
        let text = device.replica.text("A.md");
        assert_eq!(text.as_deref(), Some("one\ntwo\nthree\n"));
        let text = device.replica.text("B.md");
        assert_eq!(text.as_deref(), Some("other, from work\n"));
    }
    assert!(!work.replica.hides.get(), "nothing is hidden any more");
    // From then on a deletion is one again.
    work.replica.files.borrow_mut().remove("A.md");
    settle(&[&work, &home]);
    assert_eq!(home.replica.text("A.md"), None);
}

#[test]
fn a_new_device_receives_the_vault() {
    let world = World::new();
    let laptop = world.device("X13");
    laptop.replica.put(DAILY, TEXT);
    laptop.replica.put("Research/Résumé.md", "# Résumé\n");
    let report = laptop.sync();
    assert_eq!(report.pushed, 2);
    let phone = world.device("Phone");
    let report = phone.sync();
    assert_eq!(report.pulled, 2);
    assert_eq!(phone.replica.snapshot(), laptop.replica.snapshot());
    // Nothing more to do on either side.
    assert_eq!(laptop.sync().pushed + laptop.sync().pulled, 0);
}

#[test]
fn a_lazy_attachment_is_fetched_only_when_opened() {
    let world = World::new();
    let laptop = world.device("X13");
    let mut phone = world.device("Phone");
    phone.lazy = true;
    let attachment = "Research/pump.bin";
    let bytes = vec![0x42; 70 * 1024];
    laptop
        .replica
        .files
        .borrow_mut()
        .insert(attachment.into(), bytes.clone());
    laptop.replica.put(DAILY, TEXT);
    laptop.sync();
    phone.transport.blob_gets.set(0);
    let report = phone.sync();
    assert_eq!(report.pulled, 2, "{report:?}");
    assert_eq!(phone.replica.text(attachment), None);
    assert_eq!(phone.replica.text(DAILY).as_deref(), Some(TEXT));
    // The note's blob is fetched; the attachment's is not (it is absent from
    // the replica and only one blob was requested).
    assert_eq!(phone.transport.blob_gets.get(), 1);
    // An unopened attachment is not a local delete or a new local file.
    let report = phone.sync();
    assert_eq!(report.pushed, 0, "{report:?}");
    assert_eq!(phone.replica.text(attachment), None);
    assert_eq!(
        laptop
            .replica
            .files
            .borrow()
            .get(attachment)
            .map(Vec::as_slice),
        Some(bytes.as_slice())
    );
    {
        let state = phone.state.state.borrow();
        let lazy = state
            .as_ref()
            .unwrap()
            .files
            .values()
            .find(|file| file.path == attachment)
            .unwrap();
        assert_eq!(lazy.size, bytes.len() as u64);
    }

    let engine = Engine {
        vault: world.vault,
        keys: &world.key,
        device: "Phone".into(),
        device_id: None,
        now_ms: 0,
        transport: &phone.transport,
        replica: &phone.replica,
        store: &phone.state,
        lazy: Some(is_lazy_test),
    };
    assert!(block_on(engine.materialize(attachment)).unwrap());
    assert_eq!(
        phone.replica.files.borrow()[attachment].as_slice(),
        bytes.as_slice()
    );
    assert!(phone.transport.blob_gets.get() > 0);
}

#[test]
fn a_lazy_attachment_update_is_not_downloaded_until_opened() {
    let world = World::new();
    let laptop = world.device("X13");
    let mut phone = world.device("Phone");
    phone.lazy = true;
    let attachment = "Research/pump.bin";
    laptop
        .replica
        .files
        .borrow_mut()
        .insert(attachment.into(), vec![1; 4096]);
    laptop.sync();
    phone.sync();
    laptop
        .replica
        .files
        .borrow_mut()
        .insert(attachment.into(), vec![2; 8192]);
    laptop.sync();
    phone.transport.blob_gets.set(0);
    phone.sync();
    assert_eq!(phone.replica.text(attachment), None);
    assert_eq!(phone.transport.blob_gets.get(), 0);
}

#[test]
fn deleting_an_unopened_lazy_attachment_reaches_the_other_device() {
    let world = World::new();
    let laptop = world.device("X13");
    let mut phone = world.device("Phone");
    phone.lazy = true;
    let attachment = "Research/pump.bin";
    laptop
        .replica
        .files
        .borrow_mut()
        .insert(attachment.into(), vec![7; 4096]);
    laptop.sync();
    phone.sync();
    let engine = Engine {
        vault: world.vault,
        keys: &world.key,
        device: "Phone".into(),
        device_id: None,
        now_ms: 0,
        transport: &phone.transport,
        replica: &phone.replica,
        store: &phone.state,
        lazy: Some(is_lazy_test),
    };
    assert!(block_on(engine.delete_lazy(attachment)).unwrap());
    phone.sync();
    laptop.sync();
    assert_eq!(laptop.replica.text(attachment), None);
}

#[test]
fn renaming_an_unopened_lazy_attachment_reaches_the_other_device() {
    let world = World::new();
    let laptop = world.device("X13");
    let mut phone = world.device("Phone");
    phone.lazy = true;
    let attachment = "Research/pump.bin";
    let renamed = "Research/pump-renamed.bin";
    laptop
        .replica
        .files
        .borrow_mut()
        .insert(attachment.into(), vec![9; 4096]);
    laptop.sync();
    phone.sync();
    phone.transport.blob_gets.set(0);
    let engine = Engine {
        vault: world.vault,
        keys: &world.key,
        device: "Phone".into(),
        device_id: None,
        now_ms: 0,
        transport: &phone.transport,
        replica: &phone.replica,
        store: &phone.state,
        lazy: Some(is_lazy_test),
    };
    assert!(block_on(engine.rename_lazy(attachment, renamed)).unwrap());
    phone.sync();
    laptop.sync();
    assert_eq!(phone.replica.text(attachment), None);
    assert_eq!(phone.replica.text(renamed), None);
    assert_eq!(phone.transport.blob_gets.get(), 0);
    assert_eq!(
        laptop
            .replica
            .files
            .borrow()
            .get(renamed)
            .map(Vec::as_slice),
        Some(vec![9; 4096].as_slice()),
    );
}

#[test]
fn pulling_many_versions_lists_the_replica_a_constant_number_of_times() {
    let world = World::new();
    let laptop = world.device("X13");
    for index in 0..24 {
        laptop.replica.put(
            &format!("Notes/{index:02}.md"),
            &format!("# Note {index}\n"),
        );
    }
    laptop.sync();

    let phone = world.device("Phone");
    phone.sync();
    assert_eq!(phone.replica.snapshot().len(), 24);
    let lists = phone.replica.lists();
    assert!(
        lists <= 4,
        "a first pull of 24 notes listed the replica {lists} times"
    );
}

#[test]
fn an_external_edit_during_a_pull_is_merged_like_one_before_it() {
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    laptop.replica.put(DAILY, TEXT);
    settle(&[&laptop, &phone]);

    laptop.replica.put(DAILY, &TEXT.replace("pump", "valve"));
    // The editor writes the phone's note after the engine listed it but
    // before the engine's conditional write.
    let external = format!("{TEXT}- [ ] Call the supplier\r\n");
    phone.replica.edit_before_next_write(DAILY, &external);
    laptop.sync();
    let report = phone.sync();
    assert!(report.conflicts.is_empty(), "{report:?}");
    assert_eq!(
        phone.replica.text(DAILY).as_deref(),
        Some(
            format!(
                "{}- [ ] Call the supplier\r\n",
                TEXT.replace("pump", "valve")
            )
            .as_str()
        )
    );
}

#[test]
fn edits_to_different_parts_merge_on_both_devices() {
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    laptop.replica.put(DAILY, TEXT);
    settle(&[&laptop, &phone]);

    laptop.replica.put(DAILY, &TEXT.replace("pump", "valve"));
    phone
        .replica
        .put(DAILY, &format!("{TEXT}- [ ] Call the supplier\r\n"));
    laptop.sync();
    let report = phone.sync();
    assert_eq!(report.merged, [DAILY]);
    settle(&[&laptop, &phone]);
    let expected = format!(
        "{}- [ ] Call the supplier\r\n",
        TEXT.replace("pump", "valve")
    );
    assert_eq!(laptop.replica.text(DAILY).unwrap(), expected);
}

/// An object given another type moves and changes at once; an edit made on the
/// other device meanwhile lands in it at its new place. Both devices wrote
/// `updated`, and the later time stays.
#[test]
fn an_edit_follows_an_object_that_changed_type() {
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    let text = "First line of the paper.\n\nThe middle of it.\n\nThe last line of it.\n";
    let note = |head: &str, body: &str| format!("---\n{head}---\n{body}");
    let paper = note(
        "type: Paper\nwriter: Ada\nupdated: 2026-12-01T08:00:00+01:00\n",
        text,
    );
    laptop.replica.put("Papers/P.md", &paper);
    laptop.replica.put("Books/B.md", &paper);
    settle(&[&laptop, &phone]);

    let change = |time: &str, body: &str| {
        paper
            .replace("2026-12-01T08:00:00+01:00", time)
            .replace(text, body)
    };
    laptop.replica.files.borrow_mut().remove("Papers/P.md");
    laptop.replica.put(
        "Books/P.md",
        &paper
            .replace("type: Paper", "type: Book")
            .replace("writer", "author"),
    );
    let first = text.replace("First", "1st");
    let last = text.replace("last", "final");
    laptop
        .replica
        .put("Books/B.md", &change("2026-12-22T10:00:00+01:00", &first));
    // Later, though the clock on its wall says less.
    phone
        .replica
        .put("Books/B.md", &change("2026-12-22T09:30:00+00:00", &last));
    phone
        .replica
        .put("Papers/P.md", &change("2026-12-22T09:31:00+00:00", &last));
    settle(&[&laptop, &phone]);
    let files = laptop.replica.snapshot();
    assert_eq!(
        files.keys().collect::<Vec<_>>(),
        ["Books/B.md", "Books/P.md"]
    );
    assert_eq!(
        laptop.replica.text("Books/P.md").unwrap(),
        note(
            "type: Book\nauthor: Ada\nupdated: 2026-12-22T09:31:00+00:00\n",
            &last
        )
    );
    assert_eq!(
        laptop.replica.text("Books/B.md").unwrap(),
        change("2026-12-22T09:30:00+00:00", &first.replace("last", "final"))
    );
    assert!(laptop.pending().is_empty());
}

#[test]
fn overlapping_edits_pend_instead_of_a_conflict_copy() {
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    laptop.replica.put(DAILY, TEXT);
    settle(&[&laptop, &phone]);

    laptop.replica.put(DAILY, &TEXT.replace("pump", "valve"));
    phone.replica.put(DAILY, &TEXT.replace("pump", "filter"));
    laptop.sync();
    let report = phone.sync();
    // The incoming (laptop) version is shown; the phone's edit pends.
    assert_eq!(
        report.conflicts,
        [(DAILY.to_owned(), "same_words".to_owned())]
    );
    assert_eq!(
        phone.replica.text(DAILY).unwrap(),
        TEXT.replace("pump", "valve")
    );
    let pending = phone.pending();
    assert_eq!(pending.len(), 1, "{pending:?}");
    assert_eq!(pending[0].path, DAILY);
    assert_eq!(pending[0].kind, "same_words");
    assert!(!pending[0].binary);
    settle(&[&laptop, &phone]);
    // No copy file anywhere while the conflict pends.
    assert_eq!(phone.replica.snapshot().len(), 1);
    assert_eq!(laptop.replica.snapshot().len(), 1);
    // Resolving keep_other puts the phone's side at the path everywhere.
    assert!(phone.resolve_pending(DAILY, pkm_sync::engine::ConflictChoice::KeepOther));
    settle(&[&laptop, &phone]);
    assert_eq!(
        phone.replica.text(DAILY).unwrap(),
        TEXT.replace("pump", "filter")
    );
    assert!(phone.pending().is_empty());
}

/// Cross-device pending conflicts (sync gaps, December 13): the device that
/// lost the compare-and-swap publishes the record, every device resolves it,
/// and a resolution on one device clears it everywhere.
#[test]
fn a_pending_conflict_is_visible_and_resolvable_on_every_device() {
    let world = World::new();
    let (laptop, phone, tablet) = (
        world.device("X13"),
        world.device("Phone"),
        world.device("Tablet"),
    );
    laptop.replica.put(DAILY, TEXT);
    settle(&[&laptop, &phone, &tablet]);
    laptop.replica.put(DAILY, &TEXT.replace("pump", "valve"));
    phone.replica.put(DAILY, &TEXT.replace("pump", "filter"));
    laptop.sync();
    phone.sync();
    settle(&[&laptop, &phone, &tablet]);
    for (name, device) in [("laptop", &laptop), ("phone", &phone), ("tablet", &tablet)] {
        let pending = device.pending();
        assert_eq!(pending.len(), 1, "{name}: {pending:?}");
        assert_eq!(pending[0].path, DAILY, "{name}");
        assert_eq!(pending[0].kind, "same_words", "{name}");
        assert_eq!(
            pending[0].shown_revision,
            device
                .replica
                .text(DAILY)
                .map(|t| pkm_sync::engine::revision_of(t.as_bytes()))
                .unwrap_or_default(),
            "{name}: shown must be at the path"
        );
    }
    // Tablet (never lost a CAS) resolves keep_other: phone's side wins everywhere.
    assert!(tablet.resolve_pending(DAILY, pkm_sync::engine::ConflictChoice::KeepOther));
    settle(&[&laptop, &phone, &tablet]);
    assert_eq!(
        laptop.replica.text(DAILY).unwrap(),
        TEXT.replace("pump", "filter")
    );
    assert_eq!(
        phone.replica.text(DAILY).unwrap(),
        TEXT.replace("pump", "filter")
    );
    assert_eq!(
        tablet.replica.text(DAILY).unwrap(),
        TEXT.replace("pump", "filter")
    );
    for (name, device) in [("laptop", &laptop), ("phone", &phone), ("tablet", &tablet)] {
        assert!(
            device.pending().is_empty(),
            "{name}: record must clear everywhere: {:?}",
            device.pending()
        );
    }
}

#[test]
fn renames_and_deletes_follow_the_file() {
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    laptop.replica.put(DAILY, TEXT);
    laptop.replica.put("Inbox/Spills.md", "# Spills\n");
    settle(&[&laptop, &phone]);

    // A rename is one versioned move, not a delete and a new file.
    let bytes = laptop
        .replica
        .files
        .borrow_mut()
        .remove("Inbox/Spills.md")
        .unwrap();
    laptop
        .replica
        .files
        .borrow_mut()
        .insert("Archive/Spills.md".into(), bytes);
    assert_eq!(laptop.sync().pushed, 1);
    settle(&[&laptop, &phone]);
    assert_eq!(
        phone.replica.text("Archive/Spills.md").unwrap(),
        "# Spills\n"
    );
    assert!(phone.replica.text("Inbox/Spills.md").is_none());

    // A delete that races an edit: the edit wins cleanly (the file stays,
    // the delete stays in history) and nothing pends.
    laptop.replica.files.borrow_mut().remove(DAILY);
    phone.replica.put(DAILY, &format!("{TEXT}Late note.\r\n"));
    laptop.sync();
    let report = phone.sync();
    assert!(report.conflicts.is_empty(), "{report:?}");
    settle(&[&laptop, &phone]);
    assert_eq!(
        laptop.replica.text(DAILY).unwrap(),
        format!("{TEXT}Late note.\r\n")
    );

    // A new device starts from heads that include the rename, whose bytes
    // live in an earlier version's chunks.
    let tablet = world.device("Tablet");
    tablet.sync();
    assert_eq!(tablet.replica.snapshot(), laptop.replica.snapshot());
}

#[test]
fn path_collisions_resolve_the_same_way_everywhere() {
    let world = World::new();
    let (laptop, phone, desktop) = (
        world.device("X13"),
        world.device("Phone"),
        world.device("Desktop"),
    );
    laptop.replica.put(DAILY, "# Laptop\n");
    laptop.sync();
    phone.replica.put("daily/2026-12-06.md", "# Phone\n");
    phone.sync();
    settle(&[&laptop, &phone, &desktop]);
    let files = laptop.replica.snapshot();
    assert_eq!(files.len(), 2, "{files:?}");
    assert_eq!(laptop.replica.text(DAILY).unwrap(), "# Laptop\n");
    assert_eq!(
        laptop.replica.text("daily/2026-12-06 (2).md").unwrap(),
        "# Phone\n"
    );
}

#[test]
fn a_lost_reply_is_replayed_without_duplicates() {
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    laptop.replica.put(DAILY, TEXT);
    laptop.transport.drop_reply.set(true);
    let engine = Engine {
        vault: world.vault,
        keys: &world.key,
        device: "X13".into(),
        device_id: None,
        now_ms: 0,
        transport: &laptop.transport,
        replica: &laptop.replica,
        store: &laptop.state,
        lazy: None,
    };
    assert!(matches!(
        block_on(engine.sync()),
        Err(SyncError::Transport(_))
    ));
    assert_eq!(world.store.sequence(world.vault).unwrap(), 1);
    laptop.sync();
    settle(&[&laptop, &phone]);
    // The retry sent the same version again; the server kept one.
    assert_eq!(world.store.sequence(world.vault).unwrap(), 1);
    assert_eq!(phone.replica.text(DAILY).unwrap(), TEXT);
}

#[test]
fn another_key_cannot_read_the_vault() {
    let world = World::new();
    let laptop = world.device("X13");
    laptop.replica.put(DAILY, TEXT);
    laptop.sync();
    let stranger_key = KeyRing::single(VaultKey::generate().unwrap());
    let mut stranger = world.device("Stranger");
    stranger.key = &stranger_key;
    let engine = Engine {
        vault: world.vault,
        keys: stranger.key,
        device: "Stranger".into(),
        device_id: None,
        now_ms: 0,
        transport: &stranger.transport,
        replica: &stranger.replica,
        store: &stranger.state,
        lazy: None,
    };
    assert!(matches!(
        block_on(engine.sync()),
        Err(SyncError::Envelope(_))
    ));
    assert!(stranger.replica.snapshot().is_empty());
}

/// Copies a store's directory while nothing writes to it, as a backup.
fn backup(from: &std::path::Path, to: &std::path::Path) {
    for entry in walk(from) {
        let target = to.join(entry.strip_prefix(from).unwrap());
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&entry, target).unwrap();
    }
}

fn walk(directory: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(directory).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            found.extend(walk(&path));
        } else {
            found.push(path);
        }
    }
    found
}

#[test]
fn a_server_restored_from_an_older_backup_gets_back_what_it_lost() {
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    laptop.replica.put(DAILY, TEXT);
    laptop.replica.put("Research/Pumps.md", "# Pumps\n");
    laptop.replica.put("Old.md", "# Old\n");
    settle(&[&laptop, &phone]);
    let saved = tempfile::tempdir().unwrap();
    backup(world._root.path(), saved.path());

    // After the backup: an edit, a new note, a rename, and a delete, all
    // acknowledged and pulled by the phone.
    laptop.replica.put(DAILY, &TEXT.replace("pump", "valve"));
    laptop.replica.put("Research/Valves.md", "# Valves\n");
    let pumps = laptop
        .replica
        .files
        .borrow_mut()
        .remove("Research/Pumps.md")
        .unwrap();
    laptop
        .replica
        .files
        .borrow_mut()
        .insert("Archive/Pumps.md".into(), pumps);
    laptop.replica.files.borrow_mut().remove("Old.md");
    settle(&[&laptop, &phone]);
    let expected = laptop.replica.snapshot();

    // The server is restored from the backup; then the phone edits.
    let restored = Store::open(saved.path()).unwrap();
    laptop.transport.store.set(&restored);
    phone.transport.store.set(&restored);
    phone
        .replica
        .put("Research/Valves.md", "# Valves\n\nCheck the seals.\n");
    let report = phone.sync();
    assert!(report.rewound, "{report:?}");
    assert!(report.conflicts.is_empty(), "{report:?}");
    let report = laptop.sync();
    assert!(report.rewound, "{report:?}");
    assert!(report.conflicts.is_empty(), "{report:?}");
    settle(&[&laptop, &phone]);

    let mut expected = expected;
    expected.insert(
        "Research/Valves.md".into(),
        b"# Valves\n\nCheck the seals.\n".to_vec(),
    );
    assert_eq!(laptop.replica.snapshot(), expected);
    // The server holds it all again: a new device receives the same vault.
    let tablet = world.device("Tablet");
    tablet.transport.store.set(&restored);
    tablet.sync();
    assert_eq!(tablet.replica.snapshot(), expected);
}

#[test]
fn a_lost_acknowledged_push_is_sent_again() {
    // A power cut on the server loses the last pushes it acknowledged; the
    // device that pushed them pulled nothing since, so only its own pushes
    // can tell it.
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    laptop.replica.put(DAILY, TEXT);
    settle(&[&laptop, &phone]);
    let saved = tempfile::tempdir().unwrap();
    backup(world._root.path(), saved.path());

    let edited = TEXT.replace("pump", "valve");
    laptop.replica.put(DAILY, &edited);
    // The push is accepted, then the device stops before pulling it back.
    laptop.transport.fail_pull.set(2);
    let engine = Engine {
        vault: world.vault,
        keys: &world.key,
        device: "X13".into(),
        device_id: None,
        now_ms: 0,
        transport: &laptop.transport,
        replica: &laptop.replica,
        store: &laptop.state,
        lazy: None,
    };
    assert!(block_on(engine.sync()).is_err());
    assert_eq!(world.store.sequence(world.vault).unwrap(), 2);

    let restored = Store::open(saved.path()).unwrap();
    laptop.transport.store.set(&restored);
    phone.transport.store.set(&restored);
    let report = laptop.sync();
    assert!(report.rewound, "{report:?}");
    assert_eq!(report.pushed, 1, "{report:?}");
    settle(&[&laptop, &phone]);
    assert_eq!(phone.replica.text(DAILY).unwrap(), edited);
}

#[test]
fn after_a_rewind_appended_lines_are_neither_lost_nor_doubled() {
    rewind_with_appended_lines(true);
    rewind_with_appended_lines(false);
}

/// The server loses the last versions of a note one device appends to; the
/// other device had pulled some of them.
fn rewind_with_appended_lines(first_back_is_laptop: bool) {
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    laptop.replica.put(DAILY, TEXT);
    settle(&[&laptop, &phone]);
    let saved = tempfile::tempdir().unwrap();
    backup(world._root.path(), saved.path());

    let mut text = TEXT.to_owned();
    for task in 1..=3 {
        text.push_str(&format!("- [ ] Task {task}\r\n"));
        laptop.replica.put(DAILY, &text);
        laptop.sync();
    }
    phone.sync();
    for task in 4..=5 {
        text.push_str(&format!("- [ ] Task {task}\r\n"));
        laptop.replica.put(DAILY, &text);
        laptop.sync();
    }

    let restored = Store::open(saved.path()).unwrap();
    laptop.transport.store.set(&restored);
    phone.transport.store.set(&restored);
    // Either device may come back first.
    let (first, second) = if first_back_is_laptop {
        (&laptop, &phone)
    } else {
        (&phone, &laptop)
    };
    for device in [first, second] {
        let report = device.sync();
        assert!(report.rewound && report.conflicts.is_empty(), "{report:?}");
    }
    settle(&[&laptop, &phone]);
    assert_eq!(laptop.replica.text(DAILY).unwrap(), text);
    assert_eq!(laptop.replica.snapshot().len(), 1);
}

#[test]
fn attachments_sync_as_bytes_and_conflict_without_merging() {
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    // Larger than one blob, so it travels as several chunks.
    let size = pkm_sync::envelope::CHUNK_SIZE * 2 + 1000;
    let photo: Vec<u8> = (0..size).map(|i| (i * 7 % 251) as u8).collect();
    laptop
        .replica
        .files
        .borrow_mut()
        .insert("Research/pump.jpg".into(), photo.clone());
    laptop
        .replica
        .files
        .borrow_mut()
        .insert("Research/latin1.md".into(), b"caf\xe9\n".to_vec());
    settle(&[&laptop, &phone]);
    assert_eq!(phone.replica.files.borrow()["Research/pump.jpg"], photo);

    // An edit on one side follows.
    let mut edited = photo.clone();
    edited[10] ^= 0xff;
    laptop
        .replica
        .files
        .borrow_mut()
        .insert("Research/pump.jpg".into(), edited.clone());
    settle(&[&laptop, &phone]);
    assert_eq!(phone.replica.files.borrow()["Research/pump.jpg"], edited);

    // Edits on both sides are never merged: one keeps the path, the other
    // pends as a binary record, on both devices, with no copy file.
    let mut ours = edited.clone();
    ours[0] = 1;
    let mut theirs = edited.clone();
    theirs[0] = 2;
    laptop
        .replica
        .files
        .borrow_mut()
        .insert("Research/pump.jpg".into(), ours.clone());
    phone
        .replica
        .files
        .borrow_mut()
        .insert("Research/pump.jpg".into(), theirs.clone());
    laptop.sync();
    let report = phone.sync();
    assert_eq!(report.conflicts.len(), 1, "{report:?}");
    assert!(report.merged.is_empty(), "{report:?}");
    let pending = phone.pending();
    assert_eq!(pending.len(), 1, "{pending:?}");
    assert_eq!(pending[0].path, "Research/pump.jpg");
    assert!(pending[0].binary, "{pending:?}");
    assert_eq!(pending[0].kind, "binary_or_kind");
    settle(&[&laptop, &phone]);
    let files = laptop.replica.snapshot();
    assert_eq!(files["Research/pump.jpg"], ours);
    assert!(
        !files.keys().any(|name| name.contains("(conflict")),
        "{files:?}"
    );
    // Resolving keep_other puts the phone's bytes at the path everywhere.
    assert!(phone.resolve_pending(
        "Research/pump.jpg",
        pkm_sync::engine::ConflictChoice::KeepOther
    ));
    settle(&[&laptop, &phone]);
    assert_eq!(laptop.replica.files.borrow()["Research/pump.jpg"], theirs);
    assert!(phone.pending().is_empty());
}

#[test]
fn files_over_the_size_limit_stay_on_their_device() {
    let world = World::new();
    let laptop = world.device("Laptop");
    let phone = world.device("Phone");
    laptop.replica.limit.set(Some(64));
    let big = "x".repeat(100);

    // A new file over the limit is not sent, and the report names it.
    laptop.replica.put("Video.md", &big);
    laptop.replica.put("Note.md", "small\n");
    let report = laptop.sync();
    assert_eq!(report.pushed, 1, "{report:?}");
    assert_eq!(report.skipped, vec!["Video.md".to_owned()]);
    phone.sync();
    assert_eq!(phone.replica.text("Video.md"), None);
    assert_eq!(phone.replica.text("Note.md").as_deref(), Some("small\n"));

    // A synced file that grows past the limit is not deleted elsewhere: the
    // other devices keep its last synced version.
    laptop.replica.put("Note.md", &big);
    let report = laptop.sync();
    assert_eq!(report.pushed, 0, "{report:?}");
    phone.sync();
    assert_eq!(phone.replica.text("Note.md").as_deref(), Some("small\n"));

    // Another device's version of that path pends as a record instead of
    // a conflict copy: the large local file stays exactly as it was, the
    // remote version stays on the server (shown side), and no file is
    // written next to the large one.
    phone.replica.put("Note.md", "small, edited on the phone\n");
    phone.sync();
    let report = laptop.sync();
    assert_eq!(
        report.conflicts,
        [("Note.md".to_owned(), "no_base".to_owned())],
        "{report:?}"
    );
    assert_eq!(
        laptop.replica.text("Note.md").as_deref(),
        Some(big.as_str())
    );
    assert!(
        !laptop
            .replica
            .snapshot()
            .keys()
            .any(|name| name.contains("(conflict")),
        "{:?}",
        laptop.replica.snapshot().keys().collect::<Vec<_>>()
    );
    let pending = laptop.pending();
    assert_eq!(pending.len(), 1, "{pending:?}");
    assert_eq!(pending[0].path, "Note.md");
    assert_eq!(pending[0].kind, "no_base");
    assert!(!pending[0].binary, "{pending:?}");
    // The phone's version is untouched on the phone.
    assert_eq!(
        phone.replica.text("Note.md").as_deref(),
        Some("small, edited on the phone\n")
    );
    // Answering keep_shown replaces the large file with the shown bytes.
    assert!(laptop.resolve_pending("Note.md", pkm_sync::engine::ConflictChoice::KeepShown));
    assert_eq!(
        laptop.replica.text("Note.md").as_deref(),
        Some("small, edited on the phone\n")
    );
    assert!(laptop.pending().is_empty());

    // A new remote file whose path is held by a large untracked local file
    // pends the same way, and nothing is stuck.
    phone
        .replica
        .put("Video.md", "the phone's small video note\n");
    phone.sync();
    let report = laptop.sync();
    assert!(
        report.conflicts.iter().any(|(path, _)| path == "Video.md"),
        "{report:?}"
    );
    assert_eq!(
        laptop.replica.text("Video.md").as_deref(),
        Some(big.as_str())
    );
    assert!(
        !laptop
            .replica
            .snapshot()
            .keys()
            .any(|name| name.contains("(conflict")),
        "{:?}",
        laptop.replica.snapshot().keys().collect::<Vec<_>>()
    );
    assert!(
        laptop.pending().iter().any(|r| r.path == "Video.md"),
        "{:?}",
        laptop.pending()
    );
    // Back under the limit, the local file syncs again as an edit and the
    // record clears with it.
    laptop.replica.put("Video.md", "laptop shrunk\n");
    laptop.sync();
    phone.sync();
    assert_eq!(
        phone.replica.text("Video.md").as_deref(),
        Some("laptop shrunk\n")
    );
    assert!(laptop.pending().is_empty(), "{:?}", laptop.pending());

    // Back under the limit, the file syncs again as an edit.
    laptop.replica.put("Note.md", "small again\n");
    let report = laptop.sync();
    assert!(report.skipped.iter().all(|path| path != "Note.md"));
    phone.sync();
    assert_eq!(
        phone.replica.text("Note.md").as_deref(),
        Some("small again\n")
    );
}

/// Runs one rename-versus-edit race; `rename_first` picks which push the
/// server accepts first. Either way the note must end at the new name with
/// the edit, on both devices: no copy, no pending record, no duplicate.
fn rename_vs_edit_race(rename_first: bool) {
    let world = World::new();
    let (alpha, beta) = (world.device("Alpha"), world.device("Beta"));
    alpha.replica.put("Plan.md", "v0\n");
    settle(&[&alpha, &beta]);

    // Beta edits the note; Alpha renames the file on disk.
    beta.replica.put("Plan.md", "v0\nedited on Beta\n");
    let bytes = alpha.replica.files.borrow_mut().remove("Plan.md").unwrap();
    alpha
        .replica
        .files
        .borrow_mut()
        .insert("Archive/Plan.md".into(), bytes);

    if rename_first {
        alpha.sync();
        beta.sync();
    } else {
        beta.sync();
        alpha.sync();
    }
    settle(&[&alpha, &beta]);
    for device in [&alpha, &beta] {
        let files = device.replica.snapshot();
        assert_eq!(
            files.keys().collect::<Vec<_>>(),
            ["Archive/Plan.md"],
            "{}: {:?}",
            device.name,
            files.keys().collect::<Vec<_>>()
        );
        assert_eq!(
            device.replica.text("Archive/Plan.md").as_deref(),
            Some("v0\nedited on Beta\n")
        );
        assert!(
            device.pending().is_empty(),
            "{}: {:?}",
            device.name,
            device.pending()
        );
    }
    // One file_id with a pure rename in its history: create, (edit,) rename,
    // (edit push). Both devices list the same retained versions.
    let engine = Engine {
        vault: world.vault,
        keys: &world.key,
        device: "Alpha".into(),
        device_id: None,
        now_ms: 0,
        transport: &alpha.transport,
        replica: &alpha.replica,
        store: &alpha.state,
        lazy: None,
    };
    let versions = block_on(engine.list_note_versions("Archive/Plan.md")).unwrap();
    assert!(versions.len() >= 2, "rename history visible: {versions:?}");
}

#[test]
fn rename_plus_edit_on_the_renaming_device_still_lands_at_the_new_name() {
    // The renaming device also edits the moved file before syncing; the
    // other device's edit lands first. The pull must attribute the moved,
    // edited file (clean trial merge) instead of resurrecting the old path.
    let world = World::new();
    let (alpha, beta) = (world.device("Alpha"), world.device("Beta"));
    alpha.replica.put("Plan.md", "first\nsecond\n");
    settle(&[&alpha, &beta]);

    beta.replica
        .put("Plan.md", "first, edited on Beta\nsecond\n");
    let bytes = alpha.replica.files.borrow_mut().remove("Plan.md").unwrap();
    alpha.replica.files.borrow_mut().insert(
        "Archive/Plan.md".into(),
        "first\nsecond, edited on Alpha\n".as_bytes().to_vec(),
    );
    let _ = bytes;
    beta.sync();
    alpha.sync();
    settle(&[&alpha, &beta]);
    for device in [&alpha, &beta] {
        assert_eq!(
            device.replica.snapshot().keys().collect::<Vec<_>>(),
            ["Archive/Plan.md"],
            "{}: {:?}",
            device.name,
            device.replica.snapshot().keys().collect::<Vec<_>>()
        );
        assert_eq!(
            device.replica.text("Archive/Plan.md").as_deref(),
            Some("first, edited on Beta\nsecond, edited on Alpha\n"),
            "{}",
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

#[test]
fn rename_vs_rename_with_equal_device_names_still_converges() {
    // Two devices sharing the display name "Phone": the smaller target
    // path wins deterministically instead of ping-ponging.
    let world = World::new();
    let (one, two) = (world.device("Phone"), world.device("Phone"));
    one.replica.put("Plan.md", "v0\n");
    settle(&[&one, &two]);
    for (device, to) in [(&one, "Bname/Plan.md"), (&two, "Aname/Plan.md")] {
        let bytes = device.replica.files.borrow_mut().remove("Plan.md").unwrap();
        device.replica.files.borrow_mut().insert(to.into(), bytes);
    }
    two.sync();
    one.sync();
    settle(&[&one, &two]);
    for device in [&one, &two] {
        assert_eq!(
            device.replica.snapshot().keys().collect::<Vec<_>>(),
            ["Aname/Plan.md"],
            "{}: {:?}",
            device.name,
            device.replica.snapshot().keys().collect::<Vec<_>>()
        );
        assert!(device.pending().is_empty());
    }
}

#[test]
fn an_oversized_binary_path_pends_as_binary_or_kind() {
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    laptop.replica.limit.set(Some(64));
    let big: Vec<u8> = (0..100u8).collect();
    laptop
        .replica
        .files
        .borrow_mut()
        .insert("Research/pump.png".into(), big.clone());
    laptop.sync();
    assert_eq!(laptop.sync().pushed, 0);
    phone
        .replica
        .files
        .borrow_mut()
        .insert("Research/pump.png".into(), vec![3, 1, 4]);
    phone.sync();
    let report = laptop.sync();
    assert!(
        report
            .conflicts
            .iter()
            .any(|(path, kind)| path == "Research/pump.png" && kind == "binary_or_kind"),
        "{report:?}"
    );
    assert_eq!(
        laptop.replica.files.borrow()["Research/pump.png"],
        big,
        "large local bytes untouched"
    );
    let pending = laptop.pending();
    assert_eq!(pending.len(), 1, "{pending:?}");
    assert!(pending[0].binary, "{pending:?}");
    assert_eq!(pending[0].kind, "binary_or_kind", "{pending:?}");
}

#[test]
fn rename_vs_edit_lands_at_the_new_name_with_the_edit() {
    rename_vs_edit_race(true);
    rename_vs_edit_race(false);
}

/// Runs one rename-versus-rename race. `beta_first` picks which rename the
/// server accepts first; the deterministic winner by device id ("Alpha" <
/// "Beta") must win either way.
fn rename_vs_rename_race(beta_first: bool) {
    let world = World::new();
    let (alpha, beta) = (world.device("Alpha"), world.device("Beta"));
    alpha.replica.put("Plan.md", "v0\n");
    settle(&[&alpha, &beta]);

    for (device, to) in [(&alpha, "Alpha/Plan.md"), (&beta, "Beta/Plan.md")] {
        let bytes = device.replica.files.borrow_mut().remove("Plan.md").unwrap();
        device.replica.files.borrow_mut().insert(to.into(), bytes);
    }

    if beta_first {
        beta.sync();
        alpha.sync();
    } else {
        alpha.sync();
        beta.sync();
    }
    settle(&[&alpha, &beta]);
    for device in [&alpha, &beta] {
        let files = device.replica.snapshot();
        assert_eq!(
            files.keys().collect::<Vec<_>>(),
            ["Alpha/Plan.md"],
            "{} (beta_first={beta_first}): {:?}",
            device.name,
            files.keys().collect::<Vec<_>>()
        );
        assert_eq!(
            device.replica.text("Alpha/Plan.md").as_deref(),
            Some("v0\n")
        );
        assert!(
            device.pending().is_empty(),
            "{}: {:?}",
            device.name,
            device.pending()
        );
    }
    // The other name stays in history: the create plus every accepted
    // rename version is listed for the file (3 when Beta's rename landed
    // first and Alpha's re-assert followed, 2 when Alpha's landed first).
    let engine = Engine {
        vault: world.vault,
        keys: &world.key,
        device: "Alpha".into(),
        device_id: None,
        now_ms: 0,
        transport: &alpha.transport,
        replica: &alpha.replica,
        store: &alpha.state,
        lazy: None,
    };
    let versions = block_on(engine.list_note_versions("Alpha/Plan.md")).unwrap();
    assert_eq!(
        versions.len(),
        if beta_first { 3 } else { 2 },
        "history: {versions:?}"
    );
    assert!(
        versions.iter().all(|v| v.revision == revision_of(b"v0\n")),
        "{versions:?}"
    );
    let bytes = block_on(engine.read_note_version("Alpha/Plan.md", &revision_of(b"v0\n"))).unwrap();
    assert_eq!(bytes, b"v0\n");
}

#[test]
fn rename_vs_rename_picks_the_smaller_device_id_either_way() {
    rename_vs_rename_race(true);
    rename_vs_rename_race(false);
}

#[test]
fn binary_keep_both_writes_the_other_side_as_a_sibling_at_resolve_time() {
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    laptop
        .replica
        .files
        .borrow_mut()
        .insert("Research/pump.png".into(), vec![1, 2, 3]);
    settle(&[&laptop, &phone]);

    laptop
        .replica
        .files
        .borrow_mut()
        .insert("Research/pump.png".into(), vec![1, 2, 4]);
    phone
        .replica
        .files
        .borrow_mut()
        .insert("Research/pump.png".into(), vec![9, 2, 3]);
    laptop.sync();
    let report = phone.sync();
    assert_eq!(report.conflicts.len(), 1, "{report:?}");
    let pending = phone.pending();
    assert_eq!(pending.len(), 1, "{pending:?}");
    assert!(pending[0].binary, "{pending:?}");
    assert_eq!(pending[0].kind, "binary_or_kind");
    // Shown side (the accepted laptop bytes) at the path; no sibling yet.
    assert_eq!(
        phone.replica.snapshot().len(),
        1,
        "{:?}",
        phone.replica.snapshot().keys().collect::<Vec<_>>()
    );
    assert_eq!(
        phone.replica.files.borrow()["Research/pump.png"],
        vec![1, 2, 4]
    );

    // keep_both: the other side goes under a sibling name chosen now, at
    // resolve time; the path keeps the shown side.
    assert!(phone.resolve_pending(
        "Research/pump.png",
        pkm_sync::engine::ConflictChoice::KeepBoth
    ));
    assert_eq!(
        phone.replica.files.borrow()["Research/pump.png"],
        vec![1, 2, 4]
    );
    assert_eq!(
        phone.replica.files.borrow()["Research/pump (2).png"],
        vec![9, 2, 3]
    );
    assert!(phone.pending().is_empty());

    settle(&[&laptop, &phone]);
    for device in [&laptop, &phone] {
        let files = device.replica.snapshot();
        assert_eq!(
            files.len(),
            2,
            "{}: {:?}",
            device.name,
            files.keys().collect::<Vec<_>>()
        );
        assert_eq!(files["Research/pump.png"], vec![1, 2, 4]);
        assert_eq!(files["Research/pump (2).png"], vec![9, 2, 3]);
        assert!(
            device.pending().is_empty(),
            "{}: {:?}",
            device.name,
            device.pending()
        );
    }
}

#[test]
fn hidden_folders_sync_and_device_files_stay_local() {
    // A browser lists every stored file; the engine's shared exclude rule,
    // not each replica, decides what syncs (user decision, December 10):
    // `.trash/`, `.obsidian/` settings and other hidden files sync, while
    // Obsidian's workspace layout and OS junk stay on each device.
    let world = World::new();
    let (laptop, phone) = (world.device("Browser"), world.device("Phone"));
    laptop.replica.put(DAILY, TEXT);
    laptop
        .replica
        .put(".trash/Old (conflict, Phone 2026-12-06 14.03).md", "old\n");
    laptop.replica.put(".obsidian/app.json", "{}");
    laptop.replica.put(".obsidian/workspace.json", "{}");
    laptop.replica.put("Notes/.hidden.md", "x\n");
    laptop.replica.put("Notes/.DS_Store", "junk");
    let report = laptop.sync();
    assert_eq!(report.pushed, 4);
    phone.sync();
    assert_eq!(
        phone.replica.snapshot().keys().collect::<Vec<_>>(),
        [
            ".obsidian/app.json",
            ".trash/Old (conflict, Phone 2026-12-06 14.03).md",
            DAILY,
            "Notes/.hidden.md",
        ]
    );
    // Moving a synced file into the trash moves it on the other device too.
    phone.replica.put("Spare.md", "spare\n");
    phone.sync();
    laptop.sync();
    let bytes = laptop.replica.snapshot()["Spare.md"].clone();
    laptop.replica.files.borrow_mut().remove("Spare.md");
    laptop
        .replica
        .files
        .borrow_mut()
        .insert(".trash/Spare.md".into(), bytes);
    laptop.sync();
    phone.sync();
    assert!(phone.replica.text("Spare.md").is_none());
    assert_eq!(
        phone.replica.text(".trash/Spare.md").as_deref(),
        Some("spare\n")
    );
}

// ----- B4: batched initial push (docs/bugs/2026-12-11-sync.md) -----

/// Counts full-state saves and records the largest push seen, so the B4
/// guard can fail if the engine goes back to saving per file or pushing
/// one version at a time.
#[derive(Default)]
struct CountingState {
    inner: MemoryState,
    saves: Cell<usize>,
    billed: Cell<usize>,
    max_push: Cell<usize>,
}

impl CountingState {
    fn reset(&self) {
        self.saves.set(0);
        self.billed.set(0);
        self.max_push.set(0);
    }
}

impl StateStore for CountingState {
    async fn load(&self) -> Result<Option<SyncState>, SyncError> {
        self.inner.load().await
    }
    async fn save(&self, state: &SyncState) -> Result<(), SyncError> {
        self.saves.set(self.saves.get() + 1);
        self.billed.set(self.billed.get() + state.files.len());
        self.inner.save(state).await
    }
    async fn save_base(&self, revision: &str, bytes: &[u8]) -> Result<(), SyncError> {
        self.inner.save_base(revision, bytes).await
    }
    async fn load_base(&self, revision: &str) -> Result<Option<Vec<u8>>, SyncError> {
        self.inner.load_base(revision).await
    }
    async fn list_bases(&self) -> Result<Vec<String>, SyncError> {
        self.inner.list_bases().await
    }
    async fn remove_base(&self, revision: &str) -> Result<(), SyncError> {
        self.inner.remove_base(revision).await
    }
    async fn load_seen(&self, shard: &str) -> Result<Vec<u8>, SyncError> {
        self.inner.load_seen(shard).await
    }
    async fn save_seen(&self, shard: &str, bytes: &[u8]) -> Result<(), SyncError> {
        self.inner.save_seen(shard, bytes).await
    }
    async fn save_outgoing(&self, blob: BlobId, bytes: &[u8]) -> Result<(), SyncError> {
        self.inner.save_outgoing(blob, bytes).await
    }
    async fn load_outgoing(&self, blob: BlobId) -> Result<Vec<u8>, SyncError> {
        self.inner.load_outgoing(blob).await
    }
    async fn clear_outgoing(&self) -> Result<(), SyncError> {
        self.inner.clear_outgoing().await
    }
}

/// One device whose transport records push sizes, so the B4 guard sees
/// how many versions each push carried.
struct Counting<'a> {
    inner: Direct<'a>,
    /// Kill the process (`Err`) after the n-th accepted push, counting
    /// from 1; 0 disables. The push is applied server-side first, like a
    /// crash that loses the reply's recording in the client state.
    die_after_push: Cell<usize>,
    pushes: Cell<usize>,
    max_versions: Cell<usize>,
    last_seq: Cell<u64>,
}

impl Transport for Counting<'_> {
    async fn heads(&self) -> Result<Heads, SyncError> {
        self.inner.heads().await
    }
    async fn changes(
        &self,
        after: u64,
        at: Option<(u64, VersionId)>,
    ) -> Result<Changes, SyncError> {
        self.inner.changes(after, at).await
    }
    async fn missing_blobs(
        &self,
        blobs: &[(BlobId, KeyEpoch)],
    ) -> Result<Vec<(BlobId, KeyEpoch)>, SyncError> {
        self.inner.missing_blobs(blobs).await
    }
    async fn put_blob(&self, blob: BlobId, epoch: KeyEpoch, bytes: &[u8]) -> Result<(), SyncError> {
        self.inner.put_blob(blob, epoch, bytes).await
    }
    async fn get_blob(&self, blob: BlobId, epoch: KeyEpoch) -> Result<Vec<u8>, SyncError> {
        self.inner.get_blob(blob, epoch).await
    }
    async fn push(&self, push: &Push) -> Result<PushResult, SyncError> {
        let result = self.inner.push(push).await?;
        if let PushResult::Accepted { seqs } = &result {
            self.pushes.set(self.pushes.get() + 1);
            self.max_versions
                .set(self.max_versions.get().max(push.versions.len()));
            if let Some(seq) = seqs.last() {
                self.last_seq.set(*seq);
            }
            let die = self.die_after_push.get();
            if die > 0 && self.pushes.get() >= die {
                self.die_after_push.set(0);
                return Err(SyncError::Transport("process killed".into()));
            }
        }
        Ok(result)
    }
    async fn file_versions(
        &self,
        file: pkm_sync::FileId,
    ) -> Result<Vec<pkm_sync::Sequenced>, SyncError> {
        self.inner.file_versions(file).await
    }
    async fn checkpoints(&self) -> Result<Vec<pkm_sync::Checkpoint>, SyncError> {
        self.inner.checkpoints().await
    }
    async fn publish_checkpoint(&self, checkpoint: &pkm_sync::Checkpoint) -> Result<(), SyncError> {
        self.inner.publish_checkpoint(checkpoint).await
    }
    async fn conflicts(&self) -> Result<Vec<pkm_sync::ConflictPublish>, SyncError> {
        self.inner.conflicts().await
    }
    async fn publish_conflict(&self, publish: &pkm_sync::ConflictPublish) -> Result<(), SyncError> {
        self.inner.publish_conflict(publish).await
    }
    async fn resolve_conflict(
        &self,
        file: pkm_sync::FileId,
        pending: pkm_sync::VersionId,
    ) -> Result<(), SyncError> {
        self.inner.resolve_conflict(file, pending).await
    }
}

struct BenchDevice<'a> {
    name: String,
    key: &'a KeyRing,
    transport: Counting<'a>,
    replica: Memory,
    state: CountingState,
}

impl<'a> BenchDevice<'a> {
    fn engine(&self) -> Engine<'_, Counting<'a>, Memory, CountingState> {
        Engine {
            vault: self.transport.inner.vault,
            keys: self.key,
            device: self.name.clone(),
            device_id: Some(self.transport.inner.device),
            now_ms: 1_796_556_180_000,
            transport: &self.transport,
            replica: &self.replica,
            store: &self.state,
            lazy: None,
        }
    }
    fn sync(&self) -> Report {
        let report = block_on(self.engine().sync()).unwrap();
        assert!(
            report.converged,
            "{} did not converge: {report:?}",
            self.name
        );
        report
    }
    fn sync_result(&self) -> Result<Report, SyncError> {
        block_on(self.engine().sync())
    }
}

fn bench_world() -> World {
    World::new()
}

fn bench_device<'a>(world: &'a World, name: &str) -> BenchDevice<'a> {
    let n = world.counter.get();
    world.counter.set(n + 1);
    let signer = pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x31 + n; 32]);
    let device = world
        .store
        .add_device(
            world.vault,
            name,
            DeviceId::from_bytes([0xA1 + n; 16]),
            &signer.public_hex(),
            &format!("{:064x}", 0x41u32 + n as u32),
        )
        .unwrap()
        .0;
    BenchDevice {
        name: name.into(),
        key: &world.key,
        transport: Counting {
            inner: Direct {
                store: Cell::new(&world.store),
                vault: world.vault,
                device,
                drop_reply: Cell::new(false),
                fail_pull: Cell::new(0),
                blob_gets: Cell::new(0),
            },
            die_after_push: Cell::new(0),
            pushes: Cell::new(0),
            max_versions: Cell::new(0),
            last_seq: Cell::new(0),
        },
        replica: Memory::default(),
        state: CountingState::default(),
    }
}

fn seed_notes(replica: &Memory, count: usize) {
    for i in 0..count {
        replica.put(&format!("Notes/note-{i:04}.md"), &format!("# Note {i}\n"));
    }
}

/// B4 guard: an initial push of many notes must batch its versions and
/// persist the full state a constant number of times, not once per file.
/// Saves are the durable full-state writes (`write_durably` + fsync on
/// disk) whose count made the server path ~40x slower than mesh.
#[test]
fn initial_push_batches_versions_and_state_saves() {
    let world = bench_world();
    let phone = bench_device(&world, "Phone");
    let laptop = bench_device(&world, "X13");
    const NOTES: usize = 200;
    seed_notes(&phone.replica, NOTES);
    phone.state.reset();
    let started = std::time::Instant::now();
    let report = phone.sync();
    let elapsed = started.elapsed();
    assert_eq!(report.pushed, NOTES);
    let saves = phone.state.saves.get();
    let billed = phone.state.billed.get();
    let pushes = phone.transport.pushes.get();
    let max_versions = phone.transport.max_versions.get();
    eprintln!(
        "B4 bench: {NOTES} notes pushed in {elapsed:?} ({:.0} files/s): \
         {pushes} pushes (max {max_versions} versions), {saves} state saves, \
         {billed} file-records billed",
        NOTES as f64 / elapsed.as_secs_f64()
    );
    assert!(
        saves <= NOTES / 10,
        "state saved {saves} times for {NOTES} files (per-file saves are the B4 bug)"
    );
    assert!(
        billed <= NOTES * 12,
        "state saves billed {billed} file-records for {NOTES} files (O(n^2) state writes)"
    );
    assert!(
        max_versions >= 16,
        "largest push carried {max_versions} versions (one-by-one pushes are the B4 bug)"
    );
    assert!(
        pushes <= NOTES / 16 + 2,
        "{pushes} pushes for {NOTES} files (batching missing)"
    );
    laptop.sync();
    assert_eq!(laptop.replica.snapshot(), phone.replica.snapshot());
}

/// B4 crash safety: a process killed mid-initial-push (after the server
/// accepted a batch, before the client recorded it) must resume by
/// replaying the same version ids — no lost file, no duplicate version,
/// and the peer converges byte-identical.
#[test]
fn crash_mid_initial_push_resumes_without_loss_or_duplicates() {
    let world = bench_world();
    let phone = bench_device(&world, "Phone");
    let laptop = bench_device(&world, "X13");
    const NOTES: usize = 120;
    seed_notes(&phone.replica, NOTES);
    // Die right after the server accepts the first batch: the client's
    // durable state still points at the pending push, exactly like a
    // kill between the server commit and the client's state save.
    phone.transport.die_after_push.set(1);
    assert!(
        phone.sync_result().is_err(),
        "the kill must surface as an error"
    );
    let accepted_before_crash = phone.transport.last_seq.get();
    assert!(
        accepted_before_crash > 0,
        "the first batch reached the server"
    );
    // Restart: replay the pending push (idempotent server-side), then
    // continue with the remaining batches.
    let report = phone.sync();
    assert_eq!(report.pushed, NOTES);
    laptop.sync();
    assert_eq!(laptop.replica.snapshot(), phone.replica.snapshot());
    assert_eq!(laptop.replica.snapshot().len(), NOTES);
    // No version was applied twice: the server sequence is exactly one
    // per note, whoever sent them.
    let heads = world.store.heads(world.vault).unwrap();
    assert_eq!(heads.sequence, NOTES as u64);
    assert_eq!(heads.heads.len(), NOTES);
}

// ----- The merge bases a device keeps -----

fn colour(word: &str) -> String {
    format!("# Plan\n\nThe colour is {word}.\n\nEnd.\n")
}

/// Someone types for a while, a save and a sync a second. Neither device keeps
/// more than what its files are at, and merging works on.
#[test]
fn typing_leaves_no_trail_of_merge_bases() {
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    let mut text = colour("grey");
    laptop.replica.put("Plan.md", &text);
    laptop.replica.put("Other.md", "Left alone.\n");
    settle(&[&laptop, &phone]);
    for n in 0..120 {
        text.push_str(&format!("Line {n}.\n"));
        laptop.replica.put("Plan.md", &text);
        laptop.sync();
        phone.sync();
        for device in [&laptop, &phone] {
            let kept = device.state.bases.borrow().len();
            assert!(kept <= 4, "{} keeps {kept} after {n} saves", device.name);
        }
    }
    laptop
        .replica
        .put("Plan.md", &text.replace("Line 3.", "Line three."));
    phone
        .replica
        .put("Plan.md", &text.replace("Line 90.", "Line ninety."));
    settle(&[&laptop, &phone]);
    let merged = laptop.replica.text("Plan.md").unwrap();
    assert!(merged.contains("Line three.") && merged.contains("Line ninety."));
    assert!(laptop.pending().is_empty() && phone.pending().is_empty());
}

/// An open conflict keeps its texts for as long as it is open, whatever else
/// is written meanwhile, and so does a side that was settled.
#[test]
fn the_sides_of_a_conflict_stay_while_other_notes_are_written() {
    use pkm_sync::engine::ConflictChoice;
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    laptop.replica.put("Plan.md", &colour("grey"));
    settle(&[&laptop, &phone]);
    laptop.replica.put("Plan.md", &colour("red"));
    phone.replica.put("Plan.md", &colour("blue"));
    laptop.sync();
    phone.sync();
    for n in 0..20 {
        phone.replica.put("Other.md", &format!("Line {n}.\n"));
        phone.sync();
    }
    let texts = |device: &Device| -> Vec<String> {
        let bases = device.state.bases.borrow();
        bases
            .values()
            .map(|bytes| String::from_utf8(bytes.clone()).unwrap())
            .collect()
    };
    assert_eq!(phone.pending().len(), 1);
    for word in ["grey", "red", "blue"] {
        assert!(texts(&phone).contains(&colour(word)), "{word} is gone");
    }
    assert!(phone.resolve_pending("Plan.md", ConflictChoice::KeepShown));
    for n in 0..5 {
        phone.replica.put("Other.md", &format!("More {n}.\n"));
        phone.sync();
    }
    assert!(texts(&phone).contains(&colour("blue")));
    assert!(!texts(&phone).contains(&colour("grey")));
    assert!(texts(&phone).len() <= 5, "{:?}", texts(&phone));
}

/// A second conflict on a note whose first one was never answered: the first
/// other side has no record of its own any more, and its text stays.
#[test]
fn a_conflict_that_takes_the_place_of_another_keeps_its_text() {
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    laptop.replica.put("Plan.md", &colour("grey"));
    settle(&[&laptop, &phone]);
    laptop.replica.put("Plan.md", &colour("red"));
    phone.replica.put("Plan.md", &colour("blue"));
    laptop.sync();
    phone.sync();
    laptop.replica.put("Plan.md", &colour("green"));
    phone.replica.put("Plan.md", &colour("yellow"));
    laptop.sync();
    phone.sync();
    for n in 0..5 {
        phone.replica.put("Other.md", &format!("Line {n}.\n"));
        phone.sync();
    }
    let bases = phone.state.bases.borrow();
    for word in ["blue", "yellow", "green"] {
        let text = colour(word).into_bytes();
        assert!(bases.values().any(|kept| *kept == text), "{word} is gone");
    }
}

/// The server goes back to a backup made many saves ago. What it offers then
/// is known as an older state although its text was given up: the newer text
/// goes back to it, nobody is asked, and it is a merge base again.
#[test]
fn an_old_backup_is_told_from_news_without_its_text() {
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    let lines = |to: usize| -> String { (0..to).map(|n| format!("Line {n}.\n")).collect() };
    laptop.replica.put("Plan.md", &lines(10));
    settle(&[&laptop, &phone]);
    let saved = tempfile::tempdir().unwrap();
    backup(world._root.path(), saved.path());
    for n in 11..=40 {
        laptop.replica.put("Plan.md", &lines(n));
        laptop.sync();
        phone.sync();
    }
    let old = lines(10).into_bytes();
    for device in [&laptop, &phone] {
        let bases = device.state.bases.borrow();
        assert!(!bases.values().any(|kept| *kept == old));
    }

    let restored = Store::open(saved.path()).unwrap();
    laptop.transport.store.set(&restored);
    phone.transport.store.set(&restored);
    for device in [&phone, &laptop] {
        let report = device.sync();
        assert!(report.rewound, "{report:?}");
        assert!(report.conflicts.is_empty(), "{report:?}");
    }
    settle(&[&laptop, &phone]);
    for device in [&laptop, &phone] {
        assert_eq!(device.replica.text("Plan.md").unwrap(), lines(40));
    }
}

/// The server went back to a backup whose text this device gave up. Another
/// device changes that old text before this one could send its newer one: the
/// text is a merge base again, and the two merge.
#[test]
fn the_text_of_an_old_backup_is_a_merge_base_again() {
    let world = World::new();
    let laptop = world.device("X13");
    let lines = |to: usize| -> String { (0..to).map(|n| format!("Line {n}.\n\n")).collect() };
    laptop.replica.put("Plan.md", &lines(10));
    laptop.sync();
    let saved = tempfile::tempdir().unwrap();
    backup(world._root.path(), saved.path());
    for n in 11..=20 {
        laptop.replica.put("Plan.md", &lines(n));
        laptop.sync();
    }
    let restored = Store::open(saved.path()).unwrap();
    let tablet = world.device("Tablet");
    for device in [&laptop, &tablet] {
        device.transport.store.set(&restored);
    }
    tablet.sync();
    // The laptop learns that the server went back, and stops there.
    laptop.transport.fail_pull.set(2);
    let engine = Engine {
        vault: world.vault,
        keys: &world.key,
        device: "X13".into(),
        device_id: None,
        now_ms: 0,
        transport: &laptop.transport,
        replica: &laptop.replica,
        store: &laptop.state,
        lazy: None,
    };
    assert!(block_on(engine.sync()).is_err());
    tablet
        .replica
        .put("Plan.md", &lines(10).replace("Line 2.", "Line two."));
    tablet.sync();
    settle(&[&laptop, &tablet]);
    for device in [&laptop, &tablet] {
        assert!(device.pending().is_empty(), "{:?}", device.pending());
        assert_eq!(
            device.replica.text("Plan.md").unwrap(),
            lines(20).replace("Line 2.", "Line two.")
        );
    }
}
