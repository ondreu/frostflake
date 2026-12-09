//! Server-side key epochs: publish tie-break and wrapped-key access.

use pkm_sync::{
    BlobId, Content, DeviceId, EpochPublish, EpochPublishResult, FileId, KeyEpoch, KeyRing, Push,
    PushResult, VaultId, VaultKey, Version, VersionId, WrappedKey, protocol::seal_content,
};
use pkm_sync_server::store::Store;

struct World {
    _root: tempfile::TempDir,
    store: Store,
    vault: VaultId,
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
        }
    }

    fn device(&self, name: &str) -> (DeviceId, String) {
        self.store.add_device(self.vault, name).unwrap()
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
            &EpochPublish {
                epoch,
                parent: None,
                wraps,
                recovery: None,
            },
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
    let World {
        _root: root,
        store,
        vault,
    } = world;
    drop(store);
    let reopened = Store::open(root.path()).unwrap();
    let retry = reopened
        .publish_epoch(
            vault,
            a,
            &EpochPublish {
                epoch: low,
                parent: None,
                wraps: both,
                recovery: None,
            },
        )
        .unwrap();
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
