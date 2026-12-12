//! Server-side key epochs: publish tie-break and wrapped-key access.

use pkm_sync::{
    BlobId, Content, DeviceId, EpochPublish, EpochPublishResult, FileId, KeyEpoch, KeyRing, Push,
    PushResult, VaultId, VaultKey, Version, VersionId, WrappedKey, protocol::seal_content,
};
use pkm_sync_keys::signing::DeviceSigningKey;
use pkm_sync_server::store::Store;

fn owner_key() -> DeviceSigningKey {
    DeviceSigningKey::from_bytes([0x21; 32])
}
fn member_signing(seed: u8) -> DeviceSigningKey {
    DeviceSigningKey::from_bytes([seed; 32])
}

struct World {
    _root: tempfile::TempDir,
    store: Store,
    vault: VaultId,
    /// Chain tips in order (op ids, hex) for signing the next Add.
    tips: std::cell::RefCell<Vec<String>>,
    /// First member signing key, for signing Adds.
    first_signing: DeviceSigningKey,
    /// Per-device signing keys by device id.
    signers: std::cell::RefCell<std::collections::HashMap<DeviceId, DeviceSigningKey>>,
    counter: std::cell::Cell<u8>,
}

impl World {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let vault = store.create_vault().unwrap();
        store
            .set_owner_signing_public(vault, &owner_key().public_hex())
            .unwrap();
        Self {
            _root: root,
            store,
            vault,
            tips: std::cell::RefCell::new(Vec::new()),
            first_signing: member_signing(0x31),
            signers: std::cell::RefCell::new(std::collections::HashMap::new()),
            counter: std::cell::Cell::new(0),
        }
    }

    /// Adds a chain member: device row plus a signed op (genesis for
    /// the first, member Add for later ones).
    fn device(&self, name: &str) -> (DeviceId, String) {
        let n = self.counter.get();
        self.counter.set(n + 1);
        let id = DeviceId::from_bytes([0xA1 + n; 16]);
        let signing = member_signing(0x31 + n);
        let wrapping = format!("{:064x}", 0x41u8.wrapping_add(n) as u32);
        let (actual_id, token) = self
            .store
            .add_device(self.vault, name, id, &signing.public_hex(), &wrapping)
            .unwrap();
        assert_eq!(actual_id, id);
        let op = {
            let mut tips = self.tips.borrow_mut();
            if tips.is_empty() {
                let op = owner_key().sign_create(
                    &owner_key().public_hex(),
                    id,
                    &signing.public_hex(),
                    &wrapping,
                );
                tips.push(op.id());
                op
            } else {
                let op = self.first_signing.sign_add(
                    tips.clone(),
                    id,
                    &signing.public_hex(),
                    &wrapping,
                );
                *tips = vec![op.id()];
                op
            }
        };
        self.store.append_chain_op(self.vault, &op).unwrap();
        self.signers.borrow_mut().insert(id, signing);
        (id, token)
    }

    fn signer(&self, device: DeviceId) -> DeviceSigningKey {
        self.signers
            .borrow()
            .get(&device)
            .cloned()
            .expect("member signer")
    }

    /// Builds a signed publish (docs 4.9) for `epoch`/`parent`.
    fn signed(
        &self,
        device: DeviceId,
        epoch: KeyEpoch,
        parent: Option<KeyEpoch>,
        wraps: Vec<WrappedKey>,
        recovery: Option<String>,
    ) -> EpochPublish {
        let signer = self.signer(device);
        let digest = pkm_sync::chain::wraps_digest_of(&wraps, recovery.as_deref());
        let publisher = signer.public_hex();
        EpochPublish {
            epoch,
            parent,
            wraps,
            recovery,
            vault: self.vault,
            wraps_digest: digest.clone(),
            signature: signer.sign_epoch_publication(
                self.vault,
                epoch,
                parent,
                &digest,
                &publisher,
            ),
            publisher,
        }
    }
}

fn wraps(devices: &[DeviceId]) -> Vec<WrappedKey> {
    devices
        .iter()
        .map(|device| WrappedKey {
            device: *device,
            sealed: "AQID".into(),
        })
        .collect()
}

fn publish(
    world: &World,
    device: DeviceId,
    epoch: KeyEpoch,
    wraps: Vec<WrappedKey>,
) -> EpochPublishResult {
    world
        .store
        .publish_epoch(
            world.vault,
            device,
            &world.signed(device, epoch, None, wraps, None),
        )
        .unwrap()
}

#[test]
fn publish_settles_on_the_lowest_epoch_and_resumes_after_reopen() {
    let world = World::new();
    let (a, _) = world.device("Laptop");
    let (b, _) = world.device("Phone");
    let low = KeyEpoch::from_bytes([1; 16]);
    let high = KeyEpoch::from_bytes([2; 16]);
    let both = wraps(&[a, b]);

    assert_eq!(
        publish(&world, a, high, both.clone()),
        EpochPublishResult::Accepted { epoch: high }
    );
    assert_eq!(
        publish(&world, b, low, both.clone()),
        EpochPublishResult::Accepted { epoch: low }
    );
    let epochs = world.store.epochs_for(world.vault, a).unwrap();
    assert_eq!(epochs.epochs.len(), 1);
    assert_eq!(epochs.epochs[0].epoch, low);
    assert!(epochs.epochs[0].wrapped.is_some());

    // Reopen the same root and retry the winning publish: same row, same
    // wraps, no duplicate.
    let retry_publish = world.signed(a, low, None, both.clone(), None);
    let World {
        _root: root,
        store,
        vault,
        ..
    } = world;
    drop(store);
    let reopened = Store::open(root.path()).unwrap();
    let retry = reopened.publish_epoch(vault, a, &retry_publish).unwrap();
    assert_eq!(retry, EpochPublishResult::Accepted { epoch: low });
    assert_eq!(reopened.epochs_for(vault, a).unwrap().epochs.len(), 1);
}

#[test]
fn an_unwrapped_active_device_cannot_read_the_new_epoch() {
    let world = World::new();
    let (a, _) = world.device("Laptop");
    let (b, _) = world.device("Phone");
    let epoch = KeyEpoch::from_bytes([4; 16]);
    assert_eq!(
        publish(&world, a, epoch, wraps(&[a, b])),
        EpochPublishResult::Accepted { epoch }
    );

    // A browser added after the publish has a valid token but no wrap.
    let (late, late_token) = world.device("Late browser");
    let key = VaultKey::generate().unwrap();
    let ring = KeyRing::with_current(epoch, key);
    let file = FileId::random().unwrap();
    let version_id = VersionId::random().unwrap();
    let bytes = b"only the wrapped devices may read this\n";
    let sealed = seal_content(&ring, world.vault, file, version_id, epoch, bytes).unwrap();
    for (id, blob) in &sealed {
        world
            .store
            .put_blob_for(world.vault, Some(a), *id, epoch, blob)
            .unwrap();
    }

    assert!(world.store.device_has_epoch(world.vault, a, epoch).unwrap());
    assert!(
        !world
            .store
            .device_has_epoch(world.vault, late, epoch)
            .unwrap()
    );
    let visible = world.store.epochs_for(world.vault, late).unwrap();
    assert_eq!(visible.epochs.len(), 1);
    assert!(visible.epochs[0].wrapped.is_none());

    let blob = sealed[0].0;
    assert!(
        world
            .store
            .get_blob_for(world.vault, Some(late), blob, epoch)
            .is_err()
    );
    assert!(
        world
            .store
            .put_blob_for(world.vault, Some(late), blob, epoch, &sealed[0].1)
            .is_err()
    );

    // A new-epoch version from the unwrapped device is refused by name.
    let version = Version {
        version_id,
        file_id: file,
        key_epoch: epoch,
        parent: None,
        group: None,
        content: Content::Tombstone,
        metadata: String::new(),
    };
    let refused = world
        .store
        .push(
            world.vault,
            late,
            &Push {
                versions: vec![version],
            },
        )
        .unwrap();
    assert!(matches!(
        refused,
        PushResult::Invalid { ref reason } if reason == "epoch_not_available"
    ));

    // Revocation closes even the old epoch at authentication.
    world
        .store
        .revoke_device_in_vault(world.vault, late)
        .unwrap();
    assert!(world.store.authenticate(world.vault, &late_token).is_err());
}

#[test]
fn a_higher_candidate_after_the_winner_is_lost() {
    let world = World::new();
    let (a, _) = world.device("Laptop");
    let (b, _) = world.device("Phone");
    let low = KeyEpoch::from_bytes([3; 16]);
    let high = KeyEpoch::from_bytes([5; 16]);
    let both = wraps(&[a, b]);
    assert_eq!(
        publish(&world, a, low, both.clone()),
        EpochPublishResult::Accepted { epoch: low }
    );
    assert_eq!(
        publish(&world, b, high, both),
        EpochPublishResult::Lost { canonical: low }
    );
    let epochs = world.store.epochs_for(world.vault, a).unwrap();
    assert_eq!(epochs.epochs.len(), 1);
    assert_eq!(epochs.epochs[0].epoch, low);
}

fn tombstone(epoch: KeyEpoch) -> Push {
    Push::new(vec![Version {
        version_id: VersionId::random().unwrap(),
        file_id: FileId::random().unwrap(),
        key_epoch: epoch,
        parent: None,
        group: None,
        content: Content::Tombstone,
        metadata: String::new(),
    }])
}

/// The race two concurrent rotations ran into in CI on December 8: a lower
/// epoch displaces an accepted one before any version uses it. The displaced
/// rotation's pushes must be refused, and its retry must learn the winner.
#[test]
fn a_displaced_epoch_takes_no_versions_and_reports_the_winner() {
    let world = World::new();
    let (a, _) = world.device("Laptop");
    let (b, _) = world.device("Phone");
    let low = KeyEpoch::from_bytes([2; 16]);
    let high = KeyEpoch::from_bytes([3; 16]);
    let both = wraps(&[a, b]);
    assert_eq!(
        publish(&world, a, high, both.clone()),
        EpochPublishResult::Accepted { epoch: high }
    );
    assert_eq!(
        publish(&world, b, low, both.clone()),
        EpochPublishResult::Accepted { epoch: low }
    );
    // A still holds the displaced epoch: its push is refused.
    assert!(matches!(
        world.store.push(world.vault, a, &tombstone(high)).unwrap(),
        PushResult::Invalid { ref reason } if reason == "epoch_not_current"
    ));
    // A's retried publish reports the winner instead of accepting again.
    assert_eq!(
        publish(&world, a, high, both.clone()),
        EpochPublishResult::Lost { canonical: low }
    );
    assert!(matches!(
        world.store.push(world.vault, a, &tombstone(low)).unwrap(),
        PushResult::Accepted { .. }
    ));
    // Once the winner holds a version, an even lower late candidate loses
    // instead of failing.
    let lower = KeyEpoch::from_bytes([1; 16]);
    assert_eq!(
        publish(&world, b, lower, both),
        EpochPublishResult::Lost { canonical: low }
    );
}

#[test]
fn missing_blobs_for_a_new_epoch_does_not_deadlock() {
    let world = std::sync::Arc::new(World::new());
    let (a, _) = world.device("Laptop");
    let (b, _) = world.device("Phone");
    let epoch = KeyEpoch::from_bytes([9; 16]);
    assert_eq!(
        publish(&world, a, epoch, wraps(&[a, b])),
        EpochPublishResult::Accepted { epoch }
    );
    let blob = BlobId::of(b"not stored yet");
    let vault = world.vault;
    let store = std::sync::Arc::clone(&world);
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        tx.send(
            store
                .store
                .missing_blobs_for(vault, Some(a), &[(blob, epoch)]),
        )
        .unwrap();
    });
    let result = rx
        .recv_timeout(std::time::Duration::from_secs(2))
        .expect("missing_blobs_for held the database lock while checking the epoch");
    assert_eq!(result.unwrap(), vec![(blob, epoch)]);
}

#[test]
fn garbage_collection_keeps_referenced_old_blobs_and_removes_orphans() {
    let world = World::new();
    let (a, _) = world.device("Laptop");
    let (b, _) = world.device("Phone");
    let epoch = KeyEpoch::from_bytes([12; 16]);
    assert_eq!(
        publish(&world, a, epoch, wraps(&[a, b])),
        EpochPublishResult::Accepted { epoch }
    );

    let old_ring = KeyRing::single(VaultKey::generate().unwrap());
    let new_key = VaultKey::generate().unwrap();
    let new_ring = KeyRing::with_current(epoch, new_key.clone());
    let file = FileId::random().unwrap();
    let old_version = VersionId::random().unwrap();
    let old_bytes = b"the retained old version\n";
    let old_sealed = seal_content(
        &old_ring,
        world.vault,
        file,
        old_version,
        KeyEpoch::INITIAL,
        old_bytes,
    )
    .unwrap();
    let old_blob = old_sealed[0].0;
    world
        .store
        .put_blob(world.vault, old_blob, &old_sealed[0].1)
        .unwrap();
    let old = Version {
        version_id: old_version,
        file_id: file,
        key_epoch: KeyEpoch::INITIAL,
        parent: None,
        group: None,
        content: Content::Chunks {
            blobs: vec![old_blob],
        },
        metadata: String::new(),
    };
    assert!(matches!(
        world
            .store
            .push(world.vault, a, &Push::new(vec![old]))
            .unwrap(),
        PushResult::Accepted { .. }
    ));

    let new_version = VersionId::random().unwrap();
    let new_bytes = b"the current head\n";
    let new_sealed =
        seal_content(&new_ring, world.vault, file, new_version, epoch, new_bytes).unwrap();
    let new_blob = new_sealed[0].0;
    world
        .store
        .put_blob_for(world.vault, Some(a), new_blob, epoch, &new_sealed[0].1)
        .unwrap();
    let new = Version {
        version_id: new_version,
        file_id: file,
        key_epoch: epoch,
        parent: Some(old_version),
        group: None,
        content: Content::Chunks {
            blobs: vec![new_blob],
        },
        metadata: String::new(),
    };
    assert!(matches!(
        world
            .store
            .push(world.vault, a, &Push::new(vec![new]))
            .unwrap(),
        PushResult::Accepted { .. }
    ));

    let orphan = BlobId::of(b"orphan ciphertext");
    world
        .store
        .put_blob(world.vault, orphan, b"orphan ciphertext")
        .unwrap();
    let report = world
        .store
        .collect_blobs(world.vault, epoch, std::time::Duration::ZERO)
        .unwrap();
    assert_eq!(report.deleted, 1);
    assert_eq!(
        world.store.get_blob(world.vault, old_blob).unwrap(),
        old_sealed[0].1
    );
    assert!(world.store.get_blob(world.vault, orphan).is_err());
}

#[test]
fn garbage_collection_racing_a_push_never_accepts_a_missing_blob() {
    use std::sync::{Arc, Barrier, mpsc};

    let world = Arc::new(World::new());
    let (a, _) = world.device("Laptop");
    let (b, _) = world.device("Phone");
    let epoch = KeyEpoch::from_bytes([15; 16]);
    assert_eq!(
        publish(&world, a, epoch, wraps(&[a, b])),
        EpochPublishResult::Accepted { epoch }
    );

    let blobs = seal_content(
        &KeyRing::single(VaultKey::generate().unwrap()),
        world.vault,
        FileId::random().unwrap(),
        VersionId::random().unwrap(),
        KeyEpoch::INITIAL,
        b"raced blob\\n",
    )
    .unwrap();
    let blob = blobs[0].0;
    world
        .store
        .put_blob(world.vault, blob, &blobs[0].1)
        .unwrap();
    let version = Version {
        version_id: VersionId::random().unwrap(),
        file_id: FileId::random().unwrap(),
        key_epoch: KeyEpoch::INITIAL,
        parent: None,
        group: None,
        content: Content::Chunks { blobs: vec![blob] },
        metadata: String::new(),
    };

    let barrier = Arc::new(Barrier::new(2));
    let (push_tx, push_rx) = mpsc::channel();
    let (gc_tx, gc_rx) = mpsc::channel();
    let push_world = Arc::clone(&world);
    let push_barrier = Arc::clone(&barrier);
    let pushed_version = version.clone();
    std::thread::spawn(move || {
        push_barrier.wait();
        push_tx
            .send(
                push_world
                    .store
                    .push(push_world.vault, a, &Push::new(vec![pushed_version])),
            )
            .unwrap();
    });
    let gc_world = Arc::clone(&world);
    let gc_barrier = Arc::clone(&barrier);
    std::thread::spawn(move || {
        gc_barrier.wait();
        gc_tx
            .send(
                gc_world
                    .store
                    .collect_blobs(gc_world.vault, epoch, std::time::Duration::ZERO),
            )
            .unwrap();
    });
    let pushed = push_rx.recv().unwrap().unwrap();
    let collected = gc_rx.recv().unwrap();
    match pushed {
        PushResult::Accepted { .. } => {
            assert!(
                world.store.get_blob(world.vault, blob).is_ok(),
                "a visible version must keep its blob"
            );
            assert!(collected.is_err() || collected.unwrap().deleted == 0);
        }
        PushResult::MissingBlobs { blobs: missing } => {
            assert_eq!(missing, vec![blob]);
            world
                .store
                .put_blob(world.vault, blob, &blobs[0].1)
                .unwrap();
            assert!(matches!(
                world
                    .store
                    .push(world.vault, a, &Push::new(vec![version]))
                    .unwrap(),
                PushResult::Accepted { .. }
            ));
            assert!(world.store.get_blob(world.vault, blob).is_ok());
        }
        other => panic!("unexpected push result: {other:?}"),
    }
}

#[test]
fn the_publish_interval_reads_the_store_clock() {
    use std::sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    };
    let world = World::new();
    // A clock far in the past: a check against the system clock would see
    // the interval long over and report the in-flight delay instead.
    let clock = Arc::new(AtomicU64::new(1_000_000_000));
    let read = clock.clone();
    world
        .store
        .set_clock(Arc::new(move || read.load(Ordering::SeqCst)));
    let (a, _) = world.device("Laptop");
    let first = KeyEpoch::from_bytes([1; 16]);
    publish(&world, a, first, wraps(&[a]));
    clock.fetch_add(100, Ordering::SeqCst);
    let second = world.signed(
        a,
        KeyEpoch::from_bytes([2; 16]),
        Some(first),
        wraps(&[a]),
        None,
    );
    let refused = world.store.publish_epoch_limited(
        world.vault,
        a,
        &second,
        std::time::Duration::from_secs(300),
    );
    assert!(
        matches!(
            refused,
            Err(pkm_sync_server::store::StoreError::RateLimited(200))
        ),
        "{refused:?}"
    );
}
