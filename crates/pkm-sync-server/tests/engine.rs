//! Two or more devices syncing through one real store, in one process.

use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
};

use futures_executor::block_on;
use pkm_sync::{
    BlobId, Changes, DeviceId, Heads, Push, PushResult, VaultId, VaultKey,
    engine::{Engine, Replica, Report, StateStore, SyncError, SyncState, Transport, revision_of},
};
use pkm_sync_server::store::Store;

struct Direct<'a> {
    store: &'a Store,
    vault: VaultId,
    device: DeviceId,
    /// Apply the next push but report a network failure.
    drop_reply: Cell<bool>,
}

fn server(error: impl std::fmt::Display) -> SyncError {
    SyncError::Transport(error.to_string())
}

impl Transport for Direct<'_> {
    async fn heads(&self) -> Result<Heads, SyncError> {
        self.store.heads(self.vault).map_err(server)
    }
    async fn changes(&self, after: u64) -> Result<Changes, SyncError> {
        // Small pages, to exercise paging.
        self.store.changes(self.vault, after, 2).map_err(server)
    }
    async fn missing_blobs(&self, blobs: &[BlobId]) -> Result<Vec<BlobId>, SyncError> {
        self.store.missing_blobs(self.vault, blobs).map_err(server)
    }
    async fn put_blob(&self, blob: BlobId, bytes: &[u8]) -> Result<(), SyncError> {
        self.store.put_blob(self.vault, blob, bytes).map_err(server)
    }
    async fn get_blob(&self, blob: BlobId) -> Result<Vec<u8>, SyncError> {
        self.store.get_blob(self.vault, blob).map_err(server)
    }
    async fn push(&self, push: &Push) -> Result<PushResult, SyncError> {
        let result = self
            .store
            .push(self.vault, self.device, push)
            .map_err(server)?;
        if self.drop_reply.replace(false) {
            return Err(SyncError::Transport("connection reset".into()));
        }
        Ok(result)
    }
}

#[derive(Default)]
struct Memory {
    files: RefCell<BTreeMap<String, Vec<u8>>>,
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
    fn list(&self) -> Result<Vec<(String, String)>, SyncError> {
        Ok(self
            .files
            .borrow()
            .iter()
            .map(|(path, bytes)| (path.clone(), revision_of(bytes)))
            .collect())
    }
    fn read(&self, path: &str) -> Result<Vec<u8>, SyncError> {
        self.files
            .borrow()
            .get(path)
            .cloned()
            .ok_or_else(|| SyncError::Replica(format!("{path} missing")))
    }
    fn write(&self, path: &str, bytes: &[u8], expected: Option<&str>) -> Result<(), SyncError> {
        self.check(path, expected)?;
        self.files.borrow_mut().insert(path.into(), bytes.to_vec());
        Ok(())
    }
    fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), SyncError> {
        self.check(from, Some(expected))?;
        self.check(to, None)?;
        let bytes = self.files.borrow_mut().remove(from).unwrap();
        self.files.borrow_mut().insert(to.into(), bytes);
        Ok(())
    }
    fn delete(&self, path: &str, expected: &str) -> Result<(), SyncError> {
        self.check(path, Some(expected))?;
        self.files.borrow_mut().remove(path);
        Ok(())
    }
}

#[derive(Default)]
struct MemoryState {
    state: RefCell<Option<SyncState>>,
    bases: RefCell<BTreeMap<String, Vec<u8>>>,
    outgoing: RefCell<BTreeMap<BlobId, Vec<u8>>>,
}

impl StateStore for MemoryState {
    fn load(&self) -> Result<Option<SyncState>, SyncError> {
        Ok(self.state.borrow().clone())
    }
    fn save(&self, state: &SyncState) -> Result<(), SyncError> {
        *self.state.borrow_mut() = Some(state.clone());
        Ok(())
    }
    fn save_base(&self, revision: &str, bytes: &[u8]) -> Result<(), SyncError> {
        self.bases
            .borrow_mut()
            .insert(revision.into(), bytes.to_vec());
        Ok(())
    }
    fn load_base(&self, revision: &str) -> Result<Option<Vec<u8>>, SyncError> {
        Ok(self.bases.borrow().get(revision).cloned())
    }
    fn save_outgoing(&self, blob: BlobId, bytes: &[u8]) -> Result<(), SyncError> {
        self.outgoing.borrow_mut().insert(blob, bytes.to_vec());
        Ok(())
    }
    fn load_outgoing(&self, blob: BlobId) -> Result<Vec<u8>, SyncError> {
        self.outgoing
            .borrow()
            .get(&blob)
            .cloned()
            .ok_or_else(|| SyncError::State("outgoing blob missing".into()))
    }
    fn clear_outgoing(&self) -> Result<(), SyncError> {
        self.outgoing.borrow_mut().clear();
        Ok(())
    }
}

struct Device<'a> {
    name: String,
    key: &'a VaultKey,
    transport: Direct<'a>,
    replica: Memory,
    state: MemoryState,
}

impl Device<'_> {
    fn sync(&self) -> Report {
        let engine = Engine {
            vault: self.transport.vault,
            key: self.key,
            device: self.name.clone(),
            now_ms: 1_796_556_180_000,
            transport: &self.transport,
            replica: &self.replica,
            store: &self.state,
        };
        let report = block_on(engine.sync()).unwrap();
        assert!(
            report.converged,
            "{} did not converge: {report:?}",
            self.name
        );
        report
    }
}

struct World {
    _root: tempfile::TempDir,
    store: Store,
    vault: VaultId,
    key: VaultKey,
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
            key: VaultKey::generate().unwrap(),
        }
    }

    fn device(&self, name: &str) -> Device<'_> {
        let device = self.store.add_device(self.vault, name).unwrap().0;
        Device {
            name: name.into(),
            key: &self.key,
            transport: Direct {
                store: &self.store,
                vault: self.vault,
                device,
                drop_reply: Cell::new(false),
            },
            replica: Memory::default(),
            state: MemoryState::default(),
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

#[test]
fn overlapping_edits_keep_a_conflict_copy() {
    let world = World::new();
    let (laptop, phone) = (world.device("X13"), world.device("Phone"));
    laptop.replica.put(DAILY, TEXT);
    settle(&[&laptop, &phone]);

    laptop.replica.put(DAILY, &TEXT.replace("pump", "valve"));
    phone.replica.put(DAILY, &TEXT.replace("pump", "filter"));
    laptop.sync();
    let report = phone.sync();
    let copy = "Daily/2026-12-06 (conflict, Phone, 2026-12-06 11.23).md";
    assert_eq!(report.conflicts, [(copy.to_owned(), DAILY.to_owned())]);
    settle(&[&laptop, &phone]);
    assert_eq!(
        phone.replica.text(DAILY).unwrap(),
        TEXT.replace("pump", "valve")
    );
    assert_eq!(
        phone.replica.text(copy).unwrap(),
        TEXT.replace("pump", "filter")
    );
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

    // A delete that races an edit: the edit survives as a conflict copy.
    laptop.replica.files.borrow_mut().remove(DAILY);
    phone.replica.put(DAILY, &format!("{TEXT}Late note.\r\n"));
    laptop.sync();
    let report = phone.sync();
    assert_eq!(report.conflicts.len(), 1, "{report:?}");
    settle(&[&laptop, &phone]);
    assert!(laptop.replica.text(DAILY).is_none());
    assert_eq!(
        laptop.replica.text(&report.conflicts[0].0).unwrap(),
        format!("{TEXT}Late note.\r\n")
    );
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
        key: &world.key,
        device: "X13".into(),
        now_ms: 0,
        transport: &laptop.transport,
        replica: &laptop.replica,
        store: &laptop.state,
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
    let stranger_key = VaultKey::generate().unwrap();
    let mut stranger = world.device("Stranger");
    stranger.key = &stranger_key;
    let engine = Engine {
        vault: world.vault,
        key: stranger.key,
        device: "Stranger".into(),
        now_ms: 0,
        transport: &stranger.transport,
        replica: &stranger.replica,
        store: &stranger.state,
    };
    assert!(matches!(
        block_on(engine.sync()),
        Err(SyncError::Envelope(_))
    ));
    assert!(stranger.replica.snapshot().is_empty());
}
