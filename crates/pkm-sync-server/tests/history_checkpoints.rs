//! CMR-03 end to end: a real sync server over HTTP, honest devices and a
//! malicious relay in front of it that rolls history back, trims it for a
//! fresh device, or replays a superseded checkpoint. Every refusal must be
//! typed and must leave the local vault bytes untouched.

use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
    future::{Future, poll_fn},
    net::SocketAddr,
    pin::pin,
    rc::Rc,
    sync::Arc,
    task::{Context, Poll, Waker},
    time::Duration,
};

use futures_executor::block_on;
use pkm_sync::{
    BlobId, Checkpoint, DeviceId, Heads, KeyEpoch, KeyRing, VaultId, VaultKey,
    api::{ApiTransport, Http},
    engine::{Engine, Replica, Report, StateStore, SyncError, SyncState, Transport, revision_of},
};
use pkm_sync_keys::{
    chain_trust::PinnedTrust, history_guard::DeviceHistory, signing::DeviceSigningKey,
};
use pkm_sync_server::{
    api::{Server, router},
    store::Store,
};
use serde_json::{Value, json};
use tempfile::TempDir;
use ureq::Agent;

const NOTE: &str = "Daily/2026-12-12.md";
const FIRST: &str = "# First\n\npump\n";
const SECOND: &str = "# Second\n\nvalve\n";

fn listed(bytes: &[u8]) -> Vec<Checkpoint> {
    let value: Value = serde_json::from_slice(bytes).unwrap();
    serde_json::from_value(value["checkpoints"].clone()).unwrap()
}

fn owner() -> DeviceSigningKey {
    DeviceSigningKey::from_bytes([0x21; 32])
}
fn signer(index: u8) -> DeviceSigningKey {
    DeviceSigningKey::from_bytes([0x31 + index; 32])
}
fn device(index: u8) -> DeviceId {
    DeviceId::from_bytes([0xD1 + index; 16])
}
fn wrapping(index: u8) -> String {
    format!("{:064x}", 0xA1u32 + index as u32)
}

/// One HTTP client. The optional bodies are what a malicious relay serves
/// instead of the real server's answer; everything else is passed through.
#[derive(Clone)]
struct Proxy {
    agent: Agent,
    heads: Rc<RefCell<Option<Vec<u8>>>>,
    changes: Rc<RefCell<Option<Vec<u8>>>>,
    checkpoints: Rc<RefCell<Option<Vec<u8>>>>,
    /// The next answer to a path with this in it waits once before it goes on.
    pause: Rc<Cell<Option<&'static str>>>,
}

impl Proxy {
    fn honest(agent: Agent) -> Self {
        Self {
            agent,
            heads: Rc::new(RefCell::new(None)),
            changes: Rc::new(RefCell::new(None)),
            checkpoints: Rc::new(RefCell::new(None)),
            pause: Rc::default(),
        }
    }

    /// Turns an honest device's own relay malicious mid-conversation, so
    /// its pinned high-water mark and local bytes are those of a real
    /// device rather than a fresh one.
    fn attack(
        &self,
        heads: Option<Vec<u8>>,
        changes: Option<Vec<u8>>,
        checkpoints: Option<Vec<u8>>,
    ) {
        *self.heads.borrow_mut() = heads;
        *self.changes.borrow_mut() = changes;
        *self.checkpoints.borrow_mut() = checkpoints;
    }

    async fn raw(&self, method: &str, url: &str, token: &str, body: Option<&[u8]>) -> Vec<u8> {
        self.request(
            method,
            url,
            &[("Authorization", &format!("Bearer {token}"))],
            body,
        )
        .await
        .unwrap()
        .1
    }
}

impl Http for Proxy {
    async fn request(
        &self,
        method: &str,
        url: &str,
        headers: &[(&str, &str)],
        body: Option<&[u8]>,
    ) -> Result<(u16, Vec<u8>), SyncError> {
        if method == "GET"
            && url.contains("/heads?")
            && let Some(bytes) = self.heads.borrow().clone()
        {
            return Ok((200, bytes));
        }
        if method == "GET"
            && url.contains("/changes?")
            && let Some(bytes) = self.changes.borrow().clone()
        {
            return Ok((200, bytes));
        }
        if method == "GET"
            && url.contains("/checkpoints")
            && let Some(bytes) = self.checkpoints.borrow().clone()
        {
            return Ok((200, bytes));
        }
        let mut request = ureq::http::Request::builder().method(method).uri(url);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let mut response = self
            .agent
            .run(request.body(body.unwrap_or_default().to_vec()).unwrap())
            .map_err(|error| SyncError::Transport(error.to_string()))?;
        let answer = (
            response.status().as_u16(),
            response
                .body_mut()
                .read_to_vec()
                .map_err(|error| SyncError::Transport(error.to_string()))?,
        );
        if self.pause.get().is_some_and(|part| url.contains(part)) {
            self.pause.set(None);
            let mut waited = false;
            poll_fn(|_| {
                if std::mem::replace(&mut waited, true) {
                    Poll::Ready(())
                } else {
                    Poll::Pending
                }
            })
            .await;
        }
        Ok(answer)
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

/// A device talking to the real server through its own proxy.
struct Device<'a> {
    name: String,
    transport: ApiTransport<Proxy>,
    replica: Memory,
    state: MemoryState,
    trust: PinnedTrust,
    signing: DeviceSigningKey,
    keys: &'a KeyRing,
    trust_vault: VaultId,
}

impl Device<'_> {
    /// Every device runs the same shared guard through the engine, on the
    /// wire exactly as native, web and server-mode hosts do.
    fn round(&self) -> Result<Report, SyncError> {
        block_on(self.start())
    }

    async fn start(&self) -> Result<Report, SyncError> {
        let engine = Engine {
            vault: self.trust_check_vault(),
            keys: self.keys,
            device: self.name.clone(),
            device_id: None,
            now_ms: 1_796_556_180_000,
            transport: &self.transport,
            replica: &self.replica,
            store: &self.state,
            lazy: None,
        };
        let guard = DeviceHistory::new(&self.trust, Some(&self.signing));
        engine.sync_with(&guard).await
    }

    fn trust_check_vault(&self) -> VaultId {
        // Every fixture vault is derived from the owner root; the harness
        // fills this in when it constructs the device.
        self.trust_vault
    }

    /// A round during which `meanwhile` happens right after the first answer
    /// to a path with `part` in it.
    fn round_with(
        &self,
        part: &'static str,
        meanwhile: impl FnOnce(),
    ) -> Result<Report, SyncError> {
        self.transport.http().pause.set(Some(part));
        let mut round = pin!(self.start());
        let waiting = round
            .as_mut()
            .poll(&mut Context::from_waker(Waker::noop()))
            .is_pending();
        assert!(waiting, "nothing asked for {part}");
        meanwhile();
        block_on(round)
    }

    fn sync(&self) -> Report {
        self.round().unwrap()
    }
}

struct Harness {
    _root: TempDir,
    server: Arc<Server>,
    base: String,
    task: tokio::task::JoinHandle<()>,
    vault: VaultId,
    keys: KeyRing,
    tokens: [String; 2],
    trust: PinnedTrust,
    agent: Agent,
}

impl Harness {
    async fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let code = store.ensure_setup_code().unwrap().unwrap();
        let server = Server::new(store, Vec::new());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = router(server.clone()).into_make_service_with_connect_info::<SocketAddr>();
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let base = format!("http://{addr}");
        let genesis = owner().sign_create(
            &owner().public_hex(),
            device(0),
            &signer(0).public_hex(),
            &wrapping(0),
        );
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(10)))
            .build()
            .new_agent();
        let request = ureq::http::Request::builder()
            .method("POST")
            .uri(format!("{base}/v1/setup"))
            .header("Content-Type", "application/json");
        let setup = serde_json::to_vec(&json!({
            "setup_code": code,
            "device_name": "Laptop",
            "chain": genesis,
        }))
        .unwrap();
        let mut response = agent.run(request.body(setup).unwrap()).unwrap();
        let body: Value =
            serde_json::from_slice(&response.body_mut().read_to_vec().unwrap()).unwrap();
        let vault: VaultId = body["vault_id"].as_str().unwrap().parse().unwrap();
        let first_token = body["token"].as_str().unwrap().to_owned();
        assert_eq!(body["device_id"].as_str().unwrap(), device(0).to_string());

        let (second_id, second_token) = server
            .store()
            .add_device(
                vault,
                "Phone",
                device(1),
                &signer(1).public_hex(),
                &wrapping(1),
            )
            .unwrap();
        assert_eq!(second_id, device(1));
        let add = signer(0).sign_add(
            vec![genesis.id()],
            device(1),
            &signer(1).public_hex(),
            &wrapping(1),
        );
        server.store().append_chain_op(vault, &add).unwrap();
        let (ops, _) = server.store().chain_ops(vault).unwrap();
        let mut trust = PinnedTrust::new_from_root(owner().public_hex());
        trust.verify_chain(&ops, vault).unwrap();
        Self {
            _root: root,
            server,
            base,
            task,
            vault,
            keys: KeyRing::single(VaultKey::generate().unwrap()),
            tokens: [first_token, second_token],
            trust,
            agent,
        }
    }

    fn device(&self, index: usize, proxy: Proxy) -> Device<'_> {
        Device {
            name: if index == 0 { "Laptop" } else { "Phone" }.into(),
            transport: ApiTransport::new(proxy, &self.base, self.vault, &self.tokens[index]),
            replica: Memory::default(),
            state: MemoryState::default(),
            trust: self.trust.clone(),
            signing: signer(index as u8),
            keys: &self.keys,
            trust_vault: self.vault,
        }
    }

    fn honest(&self, index: usize) -> Device<'_> {
        self.device(index, Proxy::honest(self.agent.clone()))
    }

    fn checkpoints_bytes(&self) -> Vec<u8> {
        block_on(Proxy::honest(self.agent.clone()).raw(
            "GET",
            &format!("{}/v1/vaults/{}/checkpoints", self.base, self.vault),
            &self.tokens[0],
            None,
        ))
    }

    fn snapshot_bytes(&self, path: &str) -> Vec<u8> {
        block_on(Proxy::honest(self.agent.clone()).raw(
            "GET",
            &format!("{}/v1/vaults/{}{}", self.base, self.vault, path),
            &self.tokens[0],
            None,
        ))
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        self.server.stop_waiting();
        self.task.abort();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn honest_two_devices_publish_and_honor_checkpoints() {
    let h = Harness::new().await;
    let laptop = h.honest(0);
    laptop.replica.put(NOTE, FIRST);
    laptop.sync();
    let phone = h.honest(1);
    phone.sync();
    assert_eq!(phone.replica.snapshot(), laptop.replica.snapshot());

    let checkpoints = listed(&h.checkpoints_bytes());
    assert_eq!(checkpoints.len(), 1);
    assert!(checkpoints[0].verifies());
    assert_eq!(checkpoints[0].sequence, 1);
    assert_eq!(checkpoints[0].signer, signer(0).public_hex());

    phone.replica.put("Daily/other.md", SECOND);
    phone.sync();
    laptop.sync();
    assert_eq!(laptop.replica.snapshot(), phone.replica.snapshot());
    let checkpoints = listed(&h.checkpoints_bytes());
    assert_eq!(checkpoints.len(), 2);
    assert!(
        checkpoints
            .iter()
            .any(|checkpoint| checkpoint.sequence == 2)
    );
    // A converged round adds no history and does not re-sign a checkpoint.
    assert_eq!(laptop.sync().pushed, 0);
    assert_eq!(phone.sync().pushed, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_rollback_to_an_older_snapshot_is_refused_and_applies_nothing() {
    let h = Harness::new().await;
    let laptop = h.honest(0);
    laptop.replica.put(NOTE, FIRST);
    laptop.sync();
    let old_heads = h.snapshot_bytes("/heads?after=0&limit=200");
    let old_changes = h.snapshot_bytes("/changes?after=0&limit=200");
    laptop.replica.put(NOTE, SECOND);
    laptop.sync();
    let before = laptop.replica.snapshot();

    laptop
        .transport
        .http()
        .attack(Some(old_heads), Some(old_changes), None);
    let error = laptop.round().unwrap_err();
    assert!(matches!(
        error,
        SyncError::RestoreRequired(notice)
            if notice.code == "history_rollback" && notice.old_sequence > notice.new_sequence
    ));
    assert_eq!(laptop.replica.snapshot(), before);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_trimmed_changes_page_is_refused_even_when_heads_are_honest() {
    let h = Harness::new().await;
    let laptop = h.honest(0);
    laptop.replica.put(NOTE, FIRST);
    laptop.sync();
    let old_changes = h.snapshot_bytes("/changes?after=0&limit=200");
    laptop.replica.put(NOTE, SECOND);
    laptop.sync();
    let before = laptop.replica.snapshot();

    // Only the change feed is malicious: the gate sees honest heads and
    // checkpoints, so binding the gate to the applied bytes is essential.
    laptop
        .transport
        .http()
        .attack(None, Some(old_changes), None);
    let error = laptop.round().unwrap_err();
    assert!(matches!(
        error,
        SyncError::RestoreRequired(notice)
            if notice.code == "history_rollback" && notice.old_sequence > notice.new_sequence
    ));
    assert_eq!(laptop.replica.snapshot(), before);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_trimmed_history_for_a_fresh_device_is_refused_and_applies_nothing() {
    let h = Harness::new().await;
    let laptop = h.honest(0);
    laptop.replica.put(NOTE, FIRST);
    laptop.sync();
    let old_heads = h.snapshot_bytes("/heads?after=0&limit=200");
    let old_changes = h.snapshot_bytes("/changes?after=0&limit=200");
    laptop.replica.put(NOTE, SECOND);
    laptop.sync();

    let fresh = h.honest(1);
    fresh
        .transport
        .http()
        .attack(Some(old_heads), Some(old_changes), None);
    let error = fresh.round().unwrap_err();
    assert_eq!(error, SyncError::Untrusted("history_trimmed".into()));
    assert!(fresh.replica.snapshot().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_superseded_checkpoint_replay_is_refused_and_applies_nothing() {
    let h = Harness::new().await;
    let laptop = h.honest(0);
    laptop.replica.put(NOTE, FIRST);
    laptop.sync();
    let old_checkpoints = h.checkpoints_bytes();
    laptop.replica.put(NOTE, SECOND);
    laptop.sync();
    let before = laptop.replica.snapshot();

    laptop
        .transport
        .http()
        .attack(None, None, Some(old_checkpoints));
    let error = laptop.round().unwrap_err();
    assert!(matches!(
        error,
        SyncError::RestoreRequired(notice)
            if notice.code == "checkpoint_replay" && notice.old_sequence > notice.new_sequence
    ));
    assert_eq!(laptop.replica.snapshot(), before);
}

/// Another device saves between two requests of one round. That is not a
/// server that holds versions back: it used to stop sync until the app was
/// started again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_save_between_two_requests_is_not_taken_for_an_attack() {
    for part in ["/heads?", "/checkpoints"] {
        let h = Harness::new().await;
        let laptop = h.honest(0);
        laptop.replica.put(NOTE, FIRST);
        laptop.sync();
        let phone = h.honest(1);
        phone
            .round_with(part, || {
                laptop.replica.put(NOTE, SECOND);
                laptop.sync();
            })
            .unwrap_or_else(|error| panic!("a save after {part}: {error}"));
        phone.sync();
        assert_eq!(phone.replica.snapshot(), laptop.replica.snapshot());
    }
}

/// The same with a list that takes more than one answer: the changed file is
/// on neither page as it was, and the list still has to match what is signed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_save_between_two_pages_is_not_taken_for_an_attack() {
    let h = Harness::new().await;
    let laptop = h.honest(0);
    for index in 0..250 {
        laptop.replica.put(&format!("Notes/{index}.md"), FIRST);
    }
    laptop.sync();
    let last = {
        let heads = h.server.store().heads(h.vault).unwrap();
        let file = heads.heads.last().unwrap().version.file_id;
        laptop.state.state.borrow().as_ref().unwrap().files[&file]
            .path
            .clone()
    };
    let phone = h.honest(1);
    phone
        .round_with("/heads?after=0", || {
            laptop.replica.put(&last, SECOND);
            laptop.sync();
        })
        .unwrap();
    phone.sync();
    assert_eq!(phone.replica.snapshot(), laptop.replica.snapshot());
}

/// The vault's key was changed, and nothing was saved under the new one yet.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_key_change_stops_neither_the_device_ahead_nor_the_one_behind() {
    let h = Harness::new().await;
    let epoch = KeyEpoch::from_bytes([9; 16]);
    let mut newer = h.keys.clone();
    newer.insert(epoch, VaultKey::generate().unwrap());
    newer.set_current(epoch).unwrap();

    // Signed under the old key: a device with the new one goes on.
    let laptop = h.honest(0);
    laptop.replica.put(NOTE, FIRST);
    laptop.sync();
    let mut phone = h.honest(1);
    phone.keys = &newer;
    phone.sync();
    assert_eq!(phone.replica.snapshot(), laptop.replica.snapshot());

    // Signed under the new key: a device without it applies and sends
    // nothing, and goes on once it has the key.
    let heads = h.server.store().heads(h.vault).unwrap();
    let digest = pkm_sync::chain::heads_digest_of(h.vault, &heads);
    let ahead = signer(0).sign_checkpoint(h.vault, heads.sequence, &digest, epoch);
    let behind = h.honest(1);
    let signed = serde_json::to_vec(&json!({ "checkpoints": [ahead] })).unwrap();
    behind.transport.http().attack(None, None, Some(signed));
    behind.replica.put("Mine.md", FIRST);
    let before = behind.replica.snapshot();
    assert!(matches!(behind.round(), Err(SyncError::Transport(_))));
    assert_eq!(behind.replica.snapshot(), before);
    assert_eq!(h.server.store().heads(h.vault).unwrap(), heads);
    behind.replica.files.borrow_mut().remove("Mine.md");
    let behind = Device {
        keys: &newer,
        ..behind
    };
    behind.sync();
    assert_eq!(behind.replica.snapshot(), phone.replica.snapshot());
}

/// Answers `/heads` like a server set back to a backup after the first page.
struct SetBack {
    page: Heads,
    backup: Heads,
    again: bool,
    asked: Cell<usize>,
}

impl Http for SetBack {
    async fn request(
        &self,
        _method: &str,
        _url: &str,
        _headers: &[(&str, &str)],
        _body: Option<&[u8]>,
    ) -> Result<(u16, Vec<u8>), SyncError> {
        let asked = self.asked.replace(self.asked.get() + 1);
        let first = asked == 0 || (self.again && asked.is_multiple_of(2));
        let answer = if first { &self.page } else { &self.backup };
        Ok((200, serde_json::to_vec(answer).unwrap()))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_server_set_back_between_two_pages_is_read_from_the_start() {
    let h = Harness::new().await;
    let laptop = h.honest(0);
    for index in 0..30 {
        laptop.replica.put(&format!("Notes/{index}.md"), FIRST);
    }
    laptop.sync();
    let all = h.server.store().heads(h.vault).unwrap();
    let part = |sequence: usize, count: usize, more| Heads {
        sequence: sequence as u64,
        heads: all.heads[..count].to_vec(),
        more,
    };
    let server = |again| SetBack {
        page: part(30, 20, true),
        backup: part(10, 10, false),
        again,
        asked: Cell::new(0),
    };
    let read = |http| block_on(ApiTransport::new(http, &h.base, h.vault, &h.tokens[0]).heads());
    assert_eq!(read(server(false)).unwrap(), part(10, 10, false));
    // One that goes back every time does not keep a device reading for ever.
    assert!(matches!(read(server(true)), Err(SyncError::Transport(_))));
}
