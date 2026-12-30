//! The server-path rotation job against a real in-process server: three
//! devices, one removed; old and new blobs; a concurrent race; and a resumed
//! run with a checkpoint.

use std::{
    net::SocketAddr,
    sync::Arc,
    time::{Duration, Instant},
};

use pkm_mesh::RecoveryKit;
use pkm_sync::engine::Transport;
use pkm_sync::{
    Content, FileId, KeyEpoch, KeyRing, Push, VaultId, VaultKey, Version, VersionId,
    protocol::{open_content, seal_content, seal_metadata},
};
use pkm_sync_keys::rotation::{self as shared, CheckpointStore, MemoryCheckpoint};
use pkm_sync_native::{
    DeviceSigningKey, FileStateStore, PinnedTrust, WrappingKey,
    rotation::{RotationReport, rotate, rotate_fresh},
    wrapping::{keyring_from_epochs, keyring_from_recovery},
};
use pkm_sync_server::{
    api::{Server, router},
    store::{Approval, Store},
};
use tempfile::TempDir;

struct Device {
    id: pkm_sync::DeviceId,
    token: String,
    wrapping: WrappingKey,
    signing: DeviceSigningKey,
}

struct Fixture {
    _root: TempDir,
    server: Arc<Server>,
    task: tokio::task::JoinHandle<()>,
    base: String,
    vault: VaultId,
    key: VaultKey,
    a: Device,
    b: Device,
    c: Device,
    notes: Vec<Vec<u8>>,
}

impl Fixture {
    async fn new(notes: usize) -> Self {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let vault = store.create_vault().unwrap();
        let key = VaultKey::generate().unwrap();
        // Chained provisioning (docs 4.9): owner-signed genesis for A,
        // member-signed Adds for B and C, all stored before use.
        let owner = DeviceSigningKey::from_bytes([0x21; 32]);
        store
            .set_owner_signing_public(vault, &owner.public_hex())
            .unwrap();
        let mut devices: Vec<Device> = Vec::new();
        let mut parents: Vec<String> = Vec::new();
        for (index, name) in ["A", "B", "C"].iter().enumerate() {
            let id = pkm_sync::DeviceId::from_bytes([0xA1 + index as u8; 16]);
            let signing = DeviceSigningKey::from_bytes([0x31 + index as u8; 32]);
            let wrapping = WrappingKey::from_bytes([0x41 + index as u8; 32]);
            let (_, token) = store
                .add_device(
                    vault,
                    name,
                    id,
                    &signing.public_hex(),
                    &wrapping.public_hex(),
                )
                .unwrap();
            let op = if index == 0 {
                owner.sign_create(
                    &owner.public_hex(),
                    id,
                    &signing.public_hex(),
                    &wrapping.public_hex(),
                )
            } else {
                devices[0].signing.sign_add(
                    parents.clone(),
                    id,
                    &signing.public_hex(),
                    &wrapping.public_hex(),
                )
            };
            parents = vec![op.id()];
            store.append_chain_op(vault, &op).unwrap();
            devices.push(Device {
                id,
                token,
                wrapping,
                signing,
            });
        }
        let a = devices.remove(0);
        let b = devices.remove(0);
        let c = devices.remove(0);
        let ring = KeyRing::single(key.clone());
        let mut note_bytes = Vec::new();
        for index in 0..notes {
            let file = FileId::random().unwrap();
            let version_id = VersionId::random().unwrap();
            let body = format!("note {index}\n").into_bytes();
            note_bytes.push(body.clone());
            let blobs =
                seal_content(&ring, vault, file, version_id, KeyEpoch::INITIAL, &body).unwrap();
            for (id, blob) in &blobs {
                store.put_blob(vault, *id, blob).unwrap();
            }
            let mut version = Version {
                version_id,
                file_id: file,
                key_epoch: KeyEpoch::INITIAL,
                parent: None,
                group: None,
                content: Content::Chunks {
                    blobs: blobs.iter().map(|(id, _)| *id).collect(),
                },
                metadata: String::new(),
            };
            version.metadata = seal_metadata(
                &ring,
                vault,
                &version,
                &pkm_sync::Metadata {
                    path: format!("Inbox/note-{index}.md"),
                    revision: "0".repeat(64),
                    size: body.len() as u64,
                    device: "A".into(),
                    display_time_ms: 0,
                },
            )
            .unwrap();
            assert!(matches!(
                store.push(vault, a.id, &Push::new(vec![version])).unwrap(),
                pkm_sync::PushResult::Accepted { .. }
            ));
        }
        let server = Server::new(store, Vec::new());
        server.set_epoch_min_interval(Duration::ZERO);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = router(server.clone()).into_make_service_with_connect_info::<SocketAddr>();
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self {
            _root: root,
            server,
            task,
            base: format!("http://{addr}"),
            vault,
            key,
            a,
            b,
            c,
            notes: note_bytes,
        }
    }

    /// Removes a member the production way: A signs a Remove op, the
    /// server appends it, then the token is revoked.
    fn remove_member(&self, target: &Device) {
        let trust = self.trust(&self.a);
        let tips: Vec<String> = trust.op_ids.clone();
        let op = self.a.signing.sign_remove(tips, target.id);
        self.server
            .store()
            .append_chain_op(self.vault, &op)
            .unwrap();
        self.server
            .store()
            .revoke_device_in_vault(self.vault, target.id)
            .unwrap();
    }

    fn transport(&self, device: &Device) -> pkm_sync_native::HttpTransport {
        pkm_sync_native::http_transport(&self.base, self.vault, &device.token, None).unwrap()
    }

    fn trust(&self, device: &Device) -> PinnedTrust {
        let transport = self.transport(device);
        let chain = futures_executor::block_on(transport.chain()).unwrap();
        let mut trust =
            PinnedTrust::new_from_root(chain.owner_signing_public.clone().unwrap_or_default());
        trust.verify_chain(&chain.ops, self.vault).unwrap();
        trust
    }

    fn keyring(&self, device: &Device) -> KeyRing {
        let transport = self.transport(device);
        let epochs = futures_executor::block_on(transport.epochs()).unwrap();
        let trust = self.trust(device);
        keyring_from_epochs(
            &device.wrapping,
            self.key.clone(),
            &epochs,
            &trust,
            self.vault,
            device.id,
        )
        .unwrap()
    }

    fn rotate(
        &self,
        device: &Device,
        state: &FileStateStore,
        max_heads: Option<usize>,
    ) -> RotationReport {
        let transport = self.transport(device);
        let trust = self.trust(device);
        futures_executor::block_on(rotate(
            &transport,
            self.vault,
            device.id,
            &device.wrapping,
            &device.signing,
            &trust,
            self.key.clone(),
            state,
            max_heads,
        ))
        .unwrap()
    }

    fn rotate_fresh(&self, device: &Device, state: &FileStateStore) -> RotationReport {
        let transport = self.transport(device);
        let trust = self.trust(device);
        futures_executor::block_on(rotate_fresh(
            &transport,
            self.vault,
            device.id,
            &device.wrapping,
            &device.signing,
            &trust,
            self.key.clone(),
            state,
            None,
        ))
        .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.server.stop_waiting();
        self.task.abort();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_removed_device_cannot_read_new_blobs_but_both_remaining_devices_can() {
    let fixture = Fixture::new(2).await;
    let state_root = tempfile::tempdir().unwrap();
    let state = FileStateStore::open(state_root.path()).unwrap();
    fixture.remove_member(&fixture.c);
    let report = fixture.rotate(&fixture.a, &state, None);
    assert!(report.done);
    let epoch = report.epoch;

    let heads = fixture.server.store().heads(fixture.vault).unwrap();
    assert_eq!(heads.heads.len(), 2);
    for head in &heads.heads {
        assert_eq!(head.version.key_epoch, epoch);
    }
    let ring_b = fixture.keyring(&fixture.b);
    let transport_b = fixture.transport(&fixture.b);
    for head in &heads.heads {
        let Content::Chunks { blobs } = &head.version.content else {
            panic!("not chunks")
        };
        let sealed: Vec<_> = blobs
            .iter()
            .map(|id| futures_executor::block_on(transport_b.get_blob(*id, epoch)).unwrap())
            .collect();
        let bytes = open_content(&ring_b, fixture.vault, &head.version, &sealed).unwrap();
        assert!(bytes.starts_with(b"note "), "{bytes:?}");
    }

    let c_transport = fixture.transport(&fixture.c);
    assert!(futures_executor::block_on(c_transport.epochs()).is_err());
    let new_blob = match &heads.heads[0].version.content {
        Content::Chunks { blobs } => blobs[0],
        _ => unreachable!(),
    };
    assert!(futures_executor::block_on(c_transport.get_blob(new_blob, epoch)).is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_resumed_rotation_keeps_one_epoch_and_all_notes() {
    let fixture = Fixture::new(2).await;
    let state_root = tempfile::tempdir().unwrap();
    let first = FileStateStore::open(state_root.path()).unwrap();
    let part = fixture.rotate(&fixture.a, &first, Some(1));
    assert!(!part.done);
    let epoch = part.epoch;
    let done = fixture.rotate(&fixture.a, &first, None);
    assert!(done.done);
    assert_eq!(done.epoch, epoch);
    let heads = fixture.server.store().heads(fixture.vault).unwrap();
    assert!(
        heads
            .heads
            .iter()
            .all(|head| head.version.key_epoch == epoch)
    );
    let mut ids: Vec<_> = heads
        .heads
        .iter()
        .map(|head| head.version.version_id)
        .collect();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_devices_rotating_at_once_settle_on_one_epoch() {
    let fixture = Fixture::new(1).await;
    let root_a = tempfile::tempdir().unwrap();
    let root_b = tempfile::tempdir().unwrap();
    let state_a = FileStateStore::open(root_a.path()).unwrap();
    let state_b = FileStateStore::open(root_b.path()).unwrap();
    let server = fixture.server.clone();
    let vault = fixture.vault;
    let key_a = fixture.key.clone();
    let key_b = fixture.key.clone();
    let a = fixture.transport(&fixture.a);
    let b = fixture.transport(&fixture.b);
    let wrapping_a = fixture.a.wrapping.clone();
    let wrapping_b = fixture.b.wrapping.clone();
    let signing_a = fixture.a.signing.clone();
    let signing_b = fixture.b.signing.clone();
    let trust = fixture.trust(&fixture.a);
    let trust_a = trust.clone();
    let trust_b = trust;
    let id_a = fixture.a.id;
    let id_b = fixture.b.id;
    let ta = std::thread::spawn(move || {
        futures_executor::block_on(rotate(
            &a,
            vault,
            id_a,
            &wrapping_a,
            &signing_a,
            &trust_a,
            key_a,
            &state_a,
            None,
        ))
    });
    let tb = std::thread::spawn(move || {
        futures_executor::block_on(rotate(
            &b,
            vault,
            id_b,
            &wrapping_b,
            &signing_b,
            &trust_b,
            key_b,
            &state_b,
            None,
        ))
    });
    let ra = ta.join().unwrap();
    let rb = tb.join().unwrap();
    assert!(ra.is_ok(), "{ra:?}");
    assert!(rb.is_ok(), "{rb:?}");
    let heads = server.store().heads(vault).unwrap();
    let epoch = heads.heads[0].version.key_epoch;
    assert!(
        heads
            .heads
            .iter()
            .all(|head| head.version.key_epoch == epoch)
    );
    assert_eq!(heads.heads.len(), 1);
}

/// Runs `before` once, just before the first push goes out.
struct WriteBeforePush {
    inner: pkm_sync_native::UreqHttp,
    before: std::sync::Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl pkm_sync::api::Http for WriteBeforePush {
    async fn request(
        &self,
        method: &str,
        url: &str,
        headers: &[(&str, &str)],
        body: Option<&[u8]>,
    ) -> Result<(u16, Vec<u8>), pkm_sync::engine::SyncError> {
        if method == "POST" && url.ends_with("/versions") {
            let before = self.before.lock().unwrap().take();
            if let Some(before) = before {
                before();
            }
        }
        self.inner.request(method, url, headers, body).await
    }
}

/// A device that has not seen the new epoch yet writes the same note between
/// the job's heads read and its push. The job rotates the new head instead of
/// waiting for a winner that never comes (CI failure on December 8).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_write_during_rotation_is_rotated_too() {
    let fixture = Fixture::new(1).await;
    let state_root = tempfile::tempdir().unwrap();
    let state = FileStateStore::open(state_root.path()).unwrap();
    let server = fixture.server.clone();
    let vault = fixture.vault;
    let writer = fixture.b.id;
    let key = fixture.key.clone();
    let edited = b"note 0, edited on B\n".to_vec();
    let body = edited.clone();
    let write = move || {
        let head = server.store().heads(vault).unwrap().heads.remove(0);
        let ring = KeyRing::single(key);
        let version_id = VersionId::random().unwrap();
        let file = head.version.file_id;
        let blobs = seal_content(&ring, vault, file, version_id, KeyEpoch::INITIAL, &body).unwrap();
        for (id, blob) in &blobs {
            server.store().put_blob(vault, *id, blob).unwrap();
        }
        let mut version = Version {
            version_id,
            file_id: file,
            key_epoch: KeyEpoch::INITIAL,
            parent: Some(head.version.version_id),
            group: None,
            content: Content::Chunks {
                blobs: blobs.iter().map(|(id, _)| *id).collect(),
            },
            metadata: String::new(),
        };
        version.metadata = seal_metadata(
            &ring,
            vault,
            &version,
            &pkm_sync::Metadata {
                path: "Inbox/note-0.md".into(),
                revision: "1".repeat(64),
                size: body.len() as u64,
                device: "B".into(),
                display_time_ms: 1,
            },
        )
        .unwrap();
        let result = server
            .store()
            .push(vault, writer, &Push::new(vec![version]))
            .unwrap();
        assert!(
            matches!(result, pkm_sync::PushResult::Accepted { .. }),
            "{result:?}"
        );
    };
    let transport = pkm_sync::api::ApiTransport::new(
        WriteBeforePush {
            inner: pkm_sync_native::UreqHttp::new(None),
            before: std::sync::Mutex::new(Some(Box::new(write))),
        },
        &fixture.base,
        vault,
        &fixture.a.token,
    );
    let trust = fixture.trust(&fixture.a);
    let report = futures_executor::block_on(rotate(
        &transport,
        vault,
        fixture.a.id,
        &fixture.a.wrapping,
        &fixture.a.signing,
        &trust,
        fixture.key.clone(),
        &state,
        None,
    ))
    .unwrap();
    assert!(report.done);
    let heads = fixture.server.store().heads(vault).unwrap();
    assert_eq!(heads.heads.len(), 1);
    let head = &heads.heads[0].version;
    assert_eq!(head.key_epoch, report.epoch);
    let ring = fixture.keyring(&fixture.a);
    let reader = fixture.transport(&fixture.a);
    let Content::Chunks { blobs } = &head.content else {
        panic!("not chunks")
    };
    let sealed: Vec<_> = blobs
        .iter()
        .map(|id| futures_executor::block_on(reader.get_blob(*id, report.epoch)).unwrap())
        .collect();
    assert_eq!(open_content(&ring, vault, head, &sealed).unwrap(), edited);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_recovery_kit_reads_every_note_after_two_rotations() {
    let fixture = Fixture::new(2).await;
    let kit = RecoveryKit::generate();
    fixture
        .server
        .store()
        .set_recovery_public(fixture.vault, &kit.recovery_public(""))
        .unwrap();
    let state_root = tempfile::tempdir().unwrap();
    let state = FileStateStore::open(state_root.path()).unwrap();
    save_device_keys(&state, &fixture.a);
    let first = fixture.rotate(&fixture.a, &state, None);
    assert!(first.done);
    let second = fixture.rotate_fresh(&fixture.a, &state);
    assert!(second.done);
    assert_ne!(first.epoch, second.epoch);

    // A fresh device has a token but no device wrap at all. The kit alone
    // must recover every canonical epoch and every note.
    let recovered_signer = DeviceSigningKey::from_bytes([0x39; 32]);
    let (_, token) = fixture
        .server
        .store()
        .add_device(
            fixture.vault,
            "Recovered",
            pkm_sync::DeviceId::from_bytes([0xB1; 16]),
            &recovered_signer.public_hex(),
            &"cc".repeat(32),
        )
        .unwrap();
    let transport =
        pkm_sync_native::http_transport(&fixture.base, fixture.vault, &token, None).unwrap();
    let epochs = futures_executor::block_on(transport.epochs()).unwrap();
    assert_eq!(epochs.epochs.len(), 2);
    assert_eq!(
        epochs.recovery_public.as_deref(),
        Some(kit.recovery_public("").as_str())
    );
    let mut recovery_trust =
        PinnedTrust::new_from_root(epochs.owner_signing_public.clone().unwrap_or_default());
    let chain = futures_executor::block_on(transport.chain()).unwrap();
    recovery_trust
        .verify_chain(&chain.ops, fixture.vault)
        .unwrap();
    let ring = keyring_from_recovery(
        &kit,
        fixture.key.clone(),
        &epochs,
        &recovery_trust,
        fixture.vault,
    )
    .unwrap();
    let heads = fixture.server.store().heads(fixture.vault).unwrap();
    let mut recovered = Vec::new();
    for head in &heads.heads {
        let pkm_sync::Content::Chunks { blobs } = &head.version.content else {
            panic!("not chunks")
        };
        // The fresh token can list the recovery wraps, but normal blob
        // access is per-device. Fetch the opaque ciphertext without a device
        // wrap: the kit is the only thing that opens it.
        let sealed: Vec<_> = blobs
            .iter()
            .map(|id| {
                fixture
                    .server
                    .store()
                    .get_blob_for(fixture.vault, None, *id, head.version.key_epoch)
                    .unwrap()
            })
            .collect();
        recovered.push(
            pkm_sync::protocol::open_content(&ring, fixture.vault, &head.version, &sealed).unwrap(),
        );
    }
    recovered.sort();
    let mut expected = fixture.notes.clone();
    expected.sort();
    assert_eq!(recovered, expected);
}

#[test]
fn reports_and_status_contain_no_key_material() {
    let report = RotationReport {
        epoch: KeyEpoch::from_bytes([9; 16]),
        rotated: 1,
        skipped: 0,
        done: true,
    };
    let report_text = format!("{report:?}") + &serde_json::to_string(&report).unwrap();
    assert!(!report_text.to_lowercase().contains("key_hex"));
    let status = pkm_sync_native::SyncStatus {
        state: pkm_sync_native::service::Phase::Idle,
        device: "A".into(),
        server_sequence: 1,
        pending: false,
        last_success_seconds_ago: Some(0),
        last_error: None,
        removed: false,
        retry_in_seconds: None,
        rewound: false,
        restore_notice: None,
        rounds: 1,
        pulled: 0,
        pushed: 0,
        recent_conflicts: Vec::new(),
        too_large: Vec::new(),
        key_rotation_pending: true,
        key_rotation: None,
    };
    let status_text = serde_json::to_string(&status).unwrap();
    assert!(!status_text.to_lowercase().contains("key_hex"));
    assert!(!status_text.contains(&"9".repeat(64)));
}

/// A rotation whose epoch is displaced by another device's lower epoch
/// before any version uses it adopts the winner instead of writing heads
/// under an epoch no other device can open (CI, December 8).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_rotation_that_loses_the_epoch_race_adopts_the_winner() {
    let fixture = Fixture::new(2).await;
    let root_a = tempfile::tempdir().unwrap();
    let state_a = FileStateStore::open(root_a.path()).unwrap();
    // A publishes its random epoch and stops before the first head.
    let first = fixture.rotate(&fixture.a, &state_a, Some(0));
    assert!(!first.done);
    // B publishes the lowest possible epoch with real wraps for every device.
    let mut low = [0u8; 16];
    low[15] = 1;
    let low = KeyEpoch::from_bytes(low);
    assert!(low < first.epoch);
    let key = VaultKey::generate().unwrap();
    let wraps: Vec<pkm_sync::WrappedKey> = [&fixture.a, &fixture.b, &fixture.c]
        .iter()
        .map(|device| pkm_sync::WrappedKey {
            device: device.id,
            sealed: fixture
                .b
                .wrapping
                .wrap_for(&device.wrapping.public_hex(), low, key.as_bytes())
                .unwrap(),
        })
        .collect();
    let digest = pkm_sync::chain::wraps_digest_of(&wraps, None);
    let published = fixture
        .server
        .store()
        .publish_epoch(
            fixture.vault,
            fixture.b.id,
            &pkm_sync::EpochPublish {
                epoch: low,
                parent: None,
                wraps,
                recovery: None,
                vault: fixture.vault,
                wraps_digest: digest.clone(),
                signature: fixture.b.signing.sign_epoch_publication(
                    fixture.vault,
                    low,
                    None,
                    &digest,
                    &fixture.b.signing.public_hex(),
                ),
                publisher: fixture.b.signing.public_hex(),
            },
        )
        .unwrap();
    assert_eq!(
        published,
        pkm_sync::EpochPublishResult::Accepted { epoch: low }
    );
    // A resumes: its push under the displaced epoch is refused, it adopts
    // B's epoch, and every head ends under it, readable by B.
    let report = fixture.rotate(&fixture.a, &state_a, None);
    assert!(report.done);
    assert_eq!(report.epoch, low);
    let heads = fixture.server.store().heads(fixture.vault).unwrap();
    assert_eq!(heads.heads.len(), 2);
    let ring_b = fixture.keyring(&fixture.b);
    let transport_b = fixture.transport(&fixture.b);
    for head in &heads.heads {
        assert_eq!(head.version.key_epoch, low);
        let Content::Chunks { blobs } = &head.version.content else {
            panic!("not chunks")
        };
        let sealed: Vec<_> = blobs
            .iter()
            .map(|id| futures_executor::block_on(transport_b.get_blob(*id, low)).unwrap())
            .collect();
        let bytes = open_content(&ring_b, fixture.vault, &head.version, &sealed).unwrap();
        assert!(bytes.starts_with(b"note "), "{bytes:?}");
    }
}

fn fast_sync_timing() -> pkm_sync_native::service::Timing {
    pkm_sync_native::service::Timing {
        debounce: Duration::from_millis(10),
        interval: Duration::from_millis(50),
        min_backoff: Duration::from_millis(10),
        max_backoff: Duration::from_millis(100),
        poll_seconds: 1,
        ..Default::default()
    }
}

fn test_sync_config(fixture: &Fixture, state: &std::path::Path) -> pkm_sync_native::SyncConfig {
    pkm_sync_native::SyncConfig {
        server: fixture.base.clone(),
        vault_id: fixture.vault,
        device: "A".into(),
        token: fixture.a.token.clone(),
        key: fixture.key.clone(),
        state: state.to_path_buf(),
        ca_pem: None,
        max_file_bytes: None,
        device_id: fixture.a.id,
    }
}

fn save_device_keys(store: &FileStateStore, device: &Device) {
    store.save_wrapping_key(&device.wrapping).unwrap();
    store.save_signing_key(&device.signing).unwrap();
}

fn save_keys_and_trust(fixture: &Fixture, store: &FileStateStore) {
    save_device_keys(store, &fixture.a);
    store.save_trust(&fixture.trust(&fixture.a)).unwrap();
}

fn wait_for_rotation(service: &pkm_sync_native::SyncService) -> pkm_sync_native::SyncStatus {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let status = service.status();
        if status
            .key_rotation
            .as_ref()
            .is_some_and(|progress| progress.done)
        {
            return status;
        }
        assert!(
            Instant::now() < deadline,
            "rotation did not finish: {status:?}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn removing_a_device_starts_the_rotation() {
    let fixture = Fixture::new(2).await;
    let state_root = tempfile::tempdir().unwrap();
    let vault_root = tempfile::tempdir().unwrap();
    let vault = pkm_vault_fs::Vault::open(vault_root.path()).unwrap();
    let config = test_sync_config(&fixture, state_root.path());
    let store = FileStateStore::open_owned(state_root.path()).unwrap();
    save_keys_and_trust(&fixture, &store);
    let service =
        pkm_sync_native::SyncService::start_with(vault, config, store, fast_sync_timing());

    fixture.remove_member(&fixture.c);
    service.request_rotation();

    let status = wait_for_rotation(&service);
    service.stop();
    assert!(!status.key_rotation_pending);
    let progress = status.key_rotation.expect("rotation progress");
    assert_eq!(progress.rotated, 2);
    let heads = fixture.server.store().heads(fixture.vault).unwrap();
    assert!(
        heads
            .heads
            .iter()
            .all(|head| head.version.key_epoch == progress.epoch.unwrap())
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restart_resumes_a_pending_rotation() {
    let fixture = Fixture::new(2).await;
    let state_root = tempfile::tempdir().unwrap();
    let partial_store = FileStateStore::open(state_root.path()).unwrap();
    save_keys_and_trust(&fixture, &partial_store);
    let partial = fixture.rotate(&fixture.a, &partial_store, Some(1));
    assert!(!partial.done);
    drop(partial_store);

    let vault_root = tempfile::tempdir().unwrap();
    let vault = pkm_vault_fs::Vault::open(vault_root.path()).unwrap();
    let config = test_sync_config(&fixture, state_root.path());
    let store = FileStateStore::open_owned(state_root.path()).unwrap();
    let service =
        pkm_sync_native::SyncService::start_with(vault, config, store, fast_sync_timing());

    let status = wait_for_rotation(&service);
    service.stop();
    assert!(!status.key_rotation_pending);
    let progress = status.key_rotation.expect("rotation progress");
    assert!(progress.done);
    assert_eq!(progress.epoch, Some(partial.epoch));
    let heads = fixture.server.store().heads(fixture.vault).unwrap();
    assert_eq!(heads.heads.len(), 2);
    assert!(
        heads
            .heads
            .iter()
            .all(|head| head.version.key_epoch == partial.epoch)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_device_offline_across_the_rotation_pulls_the_new_epoch_afterwards() {
    let fixture = Fixture::new(2).await;
    let state_root = tempfile::tempdir().unwrap();
    let state = FileStateStore::open(state_root.path()).unwrap();
    // C never syncs before the rotation; its wrap is still stored on the
    // server, so the fresh keyring below is exactly what an offline device
    // gets when it comes back.
    let report = fixture.rotate(&fixture.a, &state, None);
    assert!(report.done);
    let epoch = report.epoch;

    let ring_c = fixture.keyring(&fixture.c);
    assert_eq!(ring_c.current_epoch(), epoch);
    let transport_c = fixture.transport(&fixture.c);
    let heads = futures_executor::block_on(transport_c.heads()).unwrap();
    assert_eq!(heads.heads.len(), fixture.notes.len());
    let mut seen = Vec::new();
    for head in &heads.heads {
        assert_eq!(head.version.key_epoch, epoch);
        let Content::Chunks { blobs } = &head.version.content else {
            panic!("not chunks")
        };
        let sealed: Vec<_> = blobs
            .iter()
            .map(|id| futures_executor::block_on(transport_c.get_blob(*id, epoch)).unwrap())
            .collect();
        seen.push(open_content(&ring_c, fixture.vault, &head.version, &sealed).unwrap());
    }
    seen.sort();
    let mut expected = fixture.notes.clone();
    expected.sort();
    assert_eq!(seen, expected);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_ended_device_reported_as_rotation_due_starts_one_spaced_rotation() {
    let fixture = Fixture::new(2).await;
    let state_root = tempfile::tempdir().unwrap();
    let vault_root = tempfile::tempdir().unwrap();
    let vault = pkm_vault_fs::Vault::open(vault_root.path()).unwrap();
    let config = test_sync_config(&fixture, state_root.path());
    let store = FileStateStore::open_owned(state_root.path()).unwrap();
    save_keys_and_trust(&fixture, &store);
    // C ends without anyone calling request_rotation, as a web session that
    // logs out or expires does.
    fixture.remove_member(&fixture.c);
    let timing = pkm_sync_native::service::Timing {
        rotation_spacing: Duration::from_secs(3600),
        ..fast_sync_timing()
    };
    let service = pkm_sync_native::SyncService::start_with(vault, config, store, timing);
    let status = wait_for_rotation(&service);
    let first = status.key_rotation.unwrap().epoch.unwrap();
    let due = |fixture: &Fixture| {
        fixture
            .server
            .store()
            .epochs_for(fixture.vault, fixture.a.id)
            .unwrap()
            .rotation_due
    };
    assert!(!due(&fixture));

    // B ends right after: due again, but the spacing makes it wait, so a
    // burst of session ends does not rotate once per session.
    fixture
        .server
        .store()
        .revoke_device_in_vault(fixture.vault, fixture.b.id)
        .unwrap();
    assert!(due(&fixture));
    std::thread::sleep(Duration::from_millis(600));
    let status = service.status();
    service.stop();
    assert_eq!(status.key_rotation.unwrap().epoch.unwrap(), first);
    assert!(due(&fixture));
}

/// Pushes an edit of the head at `index` (in sequence order) as device B.
fn edit_head(
    server: &Server,
    vault: VaultId,
    writer: pkm_sync::DeviceId,
    key: &VaultKey,
    index: usize,
) -> FileId {
    let head = server.store().heads(vault).unwrap().heads.remove(index);
    let ring = KeyRing::single(key.clone());
    let version_id = VersionId::random().unwrap();
    let file = head.version.file_id;
    let body = b"edited between pages\n";
    let blobs = seal_content(&ring, vault, file, version_id, KeyEpoch::INITIAL, body).unwrap();
    for (id, blob) in &blobs {
        server.store().put_blob(vault, *id, blob).unwrap();
    }
    let mut version = Version {
        version_id,
        file_id: file,
        key_epoch: KeyEpoch::INITIAL,
        parent: Some(head.version.version_id),
        group: None,
        content: Content::Chunks {
            blobs: blobs.iter().map(|(id, _)| *id).collect(),
        },
        metadata: String::new(),
    };
    version.metadata = seal_metadata(
        &ring,
        vault,
        &version,
        &pkm_sync::Metadata {
            path: format!("Inbox/edited-{index}.md"),
            revision: "1".repeat(64),
            size: body.len() as u64,
            device: "B".into(),
            display_time_ms: 1,
        },
    )
    .unwrap();
    let result = server
        .store()
        .push(vault, writer, &Push::new(vec![version]))
        .unwrap();
    assert!(
        matches!(result, pkm_sync::PushResult::Accepted { .. }),
        "{result:?}"
    );
    file
}

/// A new device reads heads page by page: 2,000 heads are more than one
/// response may carry (8 MiB), which stopped every new device, and web
/// server mode, at about 1,500 files.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_device_reads_more_heads_than_one_response_holds() {
    let fixture = Fixture::new(2000).await;
    let heads = futures_executor::block_on(fixture.transport(&fixture.a).heads()).unwrap();
    assert_eq!(heads.heads.len(), 2000);
    assert_eq!(heads.sequence, 2000);
    let files: std::collections::BTreeSet<_> = heads
        .heads
        .iter()
        .map(|head| head.version.file_id)
        .collect();
    assert_eq!(files.len(), 2000);
}

struct EditAfterFirstPage {
    inner: pkm_sync_native::UreqHttp,
    after: std::sync::Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl pkm_sync::api::Http for EditAfterFirstPage {
    async fn request(
        &self,
        method: &str,
        url: &str,
        headers: &[(&str, &str)],
        body: Option<&[u8]>,
    ) -> Result<(u16, Vec<u8>), pkm_sync::engine::SyncError> {
        let response = self.inner.request(method, url, headers, body).await;
        if url.contains("/heads?after=0") {
            let after = self.after.lock().unwrap().take();
            if let Some(after) = after {
                after();
            }
        }
        response
    }
}

/// A file edited while the pages are read is in the heads once, with its new
/// version: the result is the vault exactly at the last page's sequence. It
/// used to be missing, and then the list did not match what a device had
/// signed for its sequence.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_head_written_between_pages_is_listed_once_in_its_new_version() {
    let fixture = Fixture::new(450).await;
    let server = fixture.server.clone();
    let vault = fixture.vault;
    let writer = fixture.b.id;
    let key = fixture.key.clone();
    let edited = std::sync::Arc::new(std::sync::Mutex::new(None));
    let slot = edited.clone();
    let transport = pkm_sync::api::ApiTransport::new(
        EditAfterFirstPage {
            inner: pkm_sync_native::UreqHttp::new(None),
            after: std::sync::Mutex::new(Some(Box::new(move || {
                *slot.lock().unwrap() = Some(edit_head(&server, vault, writer, &key, 419));
            }))),
        },
        &fixture.base,
        vault,
        &fixture.a.token,
    );
    let heads = futures_executor::block_on(transport.heads()).unwrap();
    let file = edited
        .lock()
        .unwrap()
        .expect("the edit ran after the first page");
    assert_eq!(heads.sequence, 451);
    assert_eq!(heads.heads.len(), 450);
    let mine: Vec<u64> = heads
        .heads
        .iter()
        .filter(|head| head.version.file_id == file)
        .map(|head| head.seq)
        .collect();
    assert_eq!(mine, [451]);
    assert_eq!(heads, fixture.server.store().heads(vault).unwrap());
    let changes = futures_executor::block_on(transport.changes(heads.sequence, None)).unwrap();
    assert!(changes.versions.is_empty());
}

/// The epoch key `device` holds for `epoch`, opened with its wrapping key.
fn epoch_key(fixture: &Fixture, device: &Device, epoch: KeyEpoch) -> VaultKey {
    let epochs = fixture
        .server
        .store()
        .epochs_for(fixture.vault, device.id)
        .unwrap();
    let info = epochs
        .epochs
        .iter()
        .find(|info| info.epoch == epoch)
        .expect("the epoch is canonical");
    let sealed = info.wrapped.as_deref().expect("the device holds a wrap");
    device.wrapping.unwrap(sealed, epoch).unwrap()
}

/// Approves a web session through the store's pairing flow, as the
/// browser's join does, with one wrap for `epoch` made by `approver`.
fn approve_session(
    fixture: &Fixture,
    approver: &Device,
    epoch: KeyEpoch,
    key: &VaultKey,
    lease_seconds: u64,
) -> Device {
    let store = fixture.server.store();
    let slot = store
        .create_pairing(fixture.vault, approver.id, 300)
        .unwrap()
        .slot;
    let (_, secret) = store
        .append_pairing_message(&slot, "new", b"\x01", 1024, 8, None)
        .unwrap();
    let secret = secret.expect("the first joiner frame returns the joiner secret");
    store
        .append_pairing_message(&slot, "new", b"\x02", 1024, 8, Some(&secret))
        .unwrap();
    let wrapping = WrappingKey::generate().unwrap();
    let sealed = approver
        .wrapping
        .wrap_for(&wrapping.public_hex(), epoch, key.as_bytes())
        .unwrap();
    let (id, token, _) = store
        .approve_pairing(
            &slot,
            fixture.vault,
            "Browser",
            &wrapping.public_hex(),
            &Approval {
                lease_seconds: Some(lease_seconds),
                read_only: false,
                wraps: vec![(epoch, sealed)],
                chain_add: None,
                signing_public: None,
                approver: None,
            },
        )
        .unwrap();
    Device {
        id,
        token,
        wrapping,
        signing: DeviceSigningKey::generate().unwrap(),
    }
}

/// Every note as device `device` reads it at the current heads, sorted.
fn read_all_notes(fixture: &Fixture, device: &Device) -> Vec<Vec<u8>> {
    let ring = fixture.keyring(device);
    let transport = fixture.transport(device);
    let heads = futures_executor::block_on(transport.heads()).unwrap();
    let mut notes = Vec::new();
    for head in &heads.heads {
        let Content::Chunks { blobs } = &head.version.content else {
            panic!("not chunks")
        };
        let sealed: Vec<_> = blobs
            .iter()
            .map(|id| {
                futures_executor::block_on(transport.get_blob(*id, head.version.key_epoch)).unwrap()
            })
            .collect();
        notes.push(open_content(&ring, fixture.vault, &head.version, &sealed).unwrap());
    }
    notes.sort();
    notes
}

/// An ended web session makes a remaining device's rotation due. The shared
/// job, run with an in-memory checkpoint as the browser runs it, rotates every
/// head out of the session's reach, and the session's key opens nothing new.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_ended_web_session_is_rotated_out_by_the_shared_job() {
    let fixture = Fixture::new(2).await;
    let transport_a = fixture.transport(&fixture.a);
    let trust = fixture.trust(&fixture.a);
    let first = futures_executor::block_on(shared::rotate(
        &transport_a,
        fixture.vault,
        fixture.a.id,
        &fixture.a.wrapping,
        &fixture.a.signing,
        &trust,
        fixture.key.clone(),
        &MemoryCheckpoint::default(),
        None,
    ))
    .unwrap();
    assert!(first.done);
    // A session approved after a rotation holds a wrap of the current epoch.
    let key_one = epoch_key(&fixture, &fixture.a, first.epoch);
    let session = approve_session(&fixture, &fixture.a, first.epoch, &key_one, 3600);
    let transport_s = fixture.transport(&session);
    let epochs = futures_executor::block_on(transport_s.epochs()).unwrap();
    let session_trust = fixture.trust(&session);
    let ring = keyring_from_epochs(
        &session.wrapping,
        fixture.key.clone(),
        &epochs,
        &session_trust,
        fixture.vault,
        session.id,
    )
    .unwrap();
    assert_eq!(ring.current_epoch(), first.epoch);

    fixture
        .server
        .store()
        .revoke_device_in_vault(fixture.vault, session.id)
        .unwrap();
    assert!(
        futures_executor::block_on(transport_a.epochs())
            .unwrap()
            .rotation_due
    );
    assert!(futures_executor::block_on(transport_s.epochs()).is_err());

    let second = futures_executor::block_on(shared::rotate(
        &transport_a,
        fixture.vault,
        fixture.a.id,
        &fixture.a.wrapping,
        &fixture.a.signing,
        &trust,
        fixture.key.clone(),
        &MemoryCheckpoint::default(),
        None,
    ))
    .unwrap();
    assert!(second.done);
    assert_ne!(second.epoch, first.epoch);
    assert!(
        !futures_executor::block_on(transport_a.epochs())
            .unwrap()
            .rotation_due
    );

    let heads = fixture.server.store().heads(fixture.vault).unwrap();
    assert_eq!(heads.heads.len(), 2);
    assert!(
        heads
            .heads
            .iter()
            .all(|head| head.version.key_epoch == second.epoch)
    );
    let mut expected = fixture.notes.clone();
    expected.sort();
    assert_eq!(read_all_notes(&fixture, &fixture.a), expected);
    assert_eq!(read_all_notes(&fixture, &fixture.b), expected);
    assert_eq!(read_all_notes(&fixture, &fixture.c), expected);

    // The ended session has no wrap for the new epoch, and another device's
    // wrap does not open with the session's key.
    let session_epochs = fixture
        .server
        .store()
        .epochs_for(fixture.vault, session.id)
        .unwrap();
    let new_for_session = session_epochs
        .epochs
        .iter()
        .find(|info| info.epoch == second.epoch)
        .unwrap();
    assert!(new_for_session.wrapped.is_none());
    let b_epochs = fixture
        .server
        .store()
        .epochs_for(fixture.vault, fixture.b.id)
        .unwrap();
    let b_wrap = b_epochs
        .epochs
        .iter()
        .find(|info| info.epoch == second.epoch)
        .unwrap()
        .wrapped
        .as_deref()
        .unwrap();
    assert!(session.wrapping.unwrap(b_wrap, second.epoch).is_err());
}

/// A web session may read and sync, but the rotation's device-list and epoch
/// publish routes refuse it: it fails before any epoch is published.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_web_session_cannot_start_a_rotation() {
    let fixture = Fixture::new(1).await;
    let transport_a = fixture.transport(&fixture.a);
    let trust = fixture.trust(&fixture.a);
    let first = futures_executor::block_on(shared::rotate(
        &transport_a,
        fixture.vault,
        fixture.a.id,
        &fixture.a.wrapping,
        &fixture.a.signing,
        &trust,
        fixture.key.clone(),
        &MemoryCheckpoint::default(),
        None,
    ))
    .unwrap();
    let key_one = epoch_key(&fixture, &fixture.a, first.epoch);
    let session = approve_session(&fixture, &fixture.a, first.epoch, &key_one, 3600);
    let transport_s = fixture.transport(&session);
    let session_trust = fixture.trust(&session);
    let error = futures_executor::block_on(shared::rotate_fresh(
        &transport_s,
        fixture.vault,
        session.id,
        &session.wrapping,
        &session.signing,
        &session_trust,
        fixture.key.clone(),
        &MemoryCheckpoint::default(),
        None,
    ))
    .unwrap_err();
    assert!(
        error.to_string().contains("HTTP 403 forbidden_for_session"),
        "{error}"
    );
    let epochs = fixture
        .server
        .store()
        .epochs_for(fixture.vault, fixture.a.id)
        .unwrap();
    assert_eq!(epochs.epochs.len(), 1);
}

/// A fresh rotation right after a completed one is refused by the publish
/// interval. Its checkpoint stays behind, and a later call resumes that same
/// epoch rather than starting another.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_rate_limited_fresh_rotation_leaves_a_checkpoint_that_resumes() {
    let fixture = Fixture::new(2).await;
    let transport_a = fixture.transport(&fixture.a);
    let checkpoint = MemoryCheckpoint::default();
    let trust = fixture.trust(&fixture.a);
    let first = futures_executor::block_on(shared::rotate_fresh(
        &transport_a,
        fixture.vault,
        fixture.a.id,
        &fixture.a.wrapping,
        &fixture.a.signing,
        &trust,
        fixture.key.clone(),
        &checkpoint,
        None,
    ))
    .unwrap();
    assert!(first.done);

    fixture
        .server
        .set_epoch_min_interval(Duration::from_secs(300));
    let error = futures_executor::block_on(shared::rotate_fresh(
        &transport_a,
        fixture.vault,
        fixture.a.id,
        &fixture.a.wrapping,
        &fixture.a.signing,
        &trust,
        fixture.key.clone(),
        &checkpoint,
        None,
    ))
    .unwrap_err();
    assert!(
        error.to_string().contains("HTTP 429 epoch_rate_limited"),
        "{error}"
    );
    let saved = futures_executor::block_on(checkpoint.load_checkpoint())
        .unwrap()
        .expect("the refused rotation saved its checkpoint");
    assert!(shared::checkpoint_pending(&saved));
    let pending_epoch = serde_json::from_slice::<shared::RotationCheckpoint>(&saved)
        .unwrap()
        .epoch;
    assert_ne!(pending_epoch, first.epoch);

    fixture.server.set_epoch_min_interval(Duration::ZERO);
    let resumed = futures_executor::block_on(shared::rotate(
        &transport_a,
        fixture.vault,
        fixture.a.id,
        &fixture.a.wrapping,
        &fixture.a.signing,
        &trust,
        fixture.key.clone(),
        &checkpoint,
        None,
    ))
    .unwrap();
    assert!(resumed.done);
    assert_eq!(resumed.epoch, pending_epoch);
    let heads = fixture.server.store().heads(fixture.vault).unwrap();
    assert!(
        heads
            .heads
            .iter()
            .all(|head| head.version.key_epoch == pending_epoch)
    );
    let mut expected = fixture.notes.clone();
    expected.sort();
    assert_eq!(read_all_notes(&fixture, &fixture.b), expected);
}
