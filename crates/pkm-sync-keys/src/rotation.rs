//! The rotation job: publish one new key epoch and re-encrypt every head
//! under it, one file at a time, with a durable checkpoint.
//!
//! The job is deliberately in the device, never the server: the server stores
//! opaque wraps and ciphertext. A checkpoint holds the epoch key in the
//! caller's private storage only; it is never returned by status or Debug.
//! The caller supplies that storage through [`CheckpointStore`].

use std::cell::RefCell;

use serde::{Deserialize, Serialize};

use pkm_sync::{
    Content, DeviceId, EpochPublish, EpochPublishResult, KeyEpoch, KeyRing, Metadata, Push,
    PushResult, VaultId, VaultKey, Version, VersionId, WrappedKey,
    api::{ApiTransport, Http},
    chain,
    engine::{SyncError, Transport},
    protocol::{open_content, open_metadata, seal_content, seal_metadata},
};

use crate::chain_trust::PinnedTrust;
use crate::signing::DeviceSigningKey;
use crate::wrapping::{WrappingKey, keyring_from_epochs};

/// Head passes one rotation run makes before it gives up; each extra pass
/// follows a push that lost to another device's new version.
const MAX_PASSES: usize = 100;

/// Where the checkpoint bytes live between calls. The bytes hold the epoch
/// key: store them only in private state, never in a log or in status.
#[allow(async_fn_in_trait)]
pub trait CheckpointStore {
    async fn load_checkpoint(&self) -> Result<Option<Vec<u8>>, SyncError>;
    async fn save_checkpoint(&self, bytes: &[u8]) -> Result<(), SyncError>;
}

/// A checkpoint kept in memory: for tests, and for the browser, whose page
/// keeps the saved bytes.
#[derive(Default)]
pub struct MemoryCheckpoint(RefCell<Option<Vec<u8>>>);

impl CheckpointStore for MemoryCheckpoint {
    async fn load_checkpoint(&self) -> Result<Option<Vec<u8>>, SyncError> {
        Ok(self.0.borrow().clone())
    }

    async fn save_checkpoint(&self, bytes: &[u8]) -> Result<(), SyncError> {
        *self.0.borrow_mut() = Some(bytes.to_vec());
        Ok(())
    }
}

/// A durable rotation checkpoint. `key_hex` is private state, not status.
#[derive(Serialize, Deserialize)]
pub struct RotationCheckpoint {
    pub epoch: KeyEpoch,
    pub parent: Option<KeyEpoch>,
    pub key_hex: String,
    #[serde(default)]
    pub completed: Vec<VersionId>,
    pub done: bool,
    /// The cleanup request succeeded for this epoch.
    #[serde(default)]
    pub collected: bool,
}

/// What one run did. It deliberately has no key material.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RotationReport {
    pub epoch: KeyEpoch,
    pub rotated: usize,
    pub skipped: usize,
    pub done: bool,
}

/// Whether saved checkpoint bytes describe a rotation that is not done.
/// Bytes that do not parse count as not pending.
pub fn checkpoint_pending(bytes: &[u8]) -> bool {
    serde_json::from_slice::<RotationCheckpoint>(bytes)
        .map(|checkpoint| !checkpoint.done)
        .unwrap_or(false)
}

fn state(error: impl std::fmt::Display) -> SyncError {
    SyncError::State(error.to_string())
}

async fn load<S: CheckpointStore>(store: &S) -> Result<Option<RotationCheckpoint>, SyncError> {
    match store.load_checkpoint().await? {
        Some(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(state),
        None => Ok(None),
    }
}

async fn save<S: CheckpointStore>(
    store: &S,
    checkpoint: &RotationCheckpoint,
) -> Result<(), SyncError> {
    let bytes = serde_json::to_vec(checkpoint).map_err(state)?;
    store.save_checkpoint(&bytes).await
}

fn key_from_hex(text: &str) -> Result<VaultKey, SyncError> {
    if text.len() != 64 || !text.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(state("the rotation checkpoint has an invalid key"));
    }
    let mut bytes = [0u8; 32];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16)
            .map_err(|_| state("the rotation checkpoint has an invalid key"))?;
    }
    Ok(VaultKey::from_bytes(bytes))
}

fn hex(key: &VaultKey) -> String {
    key.as_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

async fn wraps<H: Http>(
    transport: &ApiTransport<H>,
    wrapping: &WrappingKey,
    epoch: KeyEpoch,
    key: &VaultKey,
    trust: Option<&PinnedTrust>,
) -> Result<Vec<WrappedKey>, SyncError> {
    let devices = transport.wrapping_keys().await?;
    let mut wraps = Vec::new();
    for device in devices.devices {
        // With a pinned chain, wrap to members at their pinned
        // wrapping public — never to a server-served key (docs 4.9).
        // Active web sessions are not members, but they registered
        // their wrapping key under their own signature (verified by
        // the server against the signing key pinned at approval), so
        // a rotation wrap for them keeps web server mode readable
        // across rotations; the signature covers the whole list.
        let public = match trust {
            Some(pin) => match pin.members().get(&device.device) {
                Some(record) => record.wrapping.clone(),
                None => {
                    let Some(public) = device.public.clone() else {
                        continue;
                    };
                    if device.signing.is_none() {
                        continue;
                    }
                    public
                }
            },
            None => device.public.ok_or_else(|| {
                SyncError::Invalid("a remaining device has no wrapping key".into())
            })?,
        };
        wraps.push(WrappedKey {
            device: device.device,
            sealed: wrapping
                .wrap_for(&public, epoch, key.as_bytes())
                .map_err(|error| SyncError::Envelope(error.to_string()))?,
        });
    }
    Ok(wraps)
}

fn signed_publish(
    vault: VaultId,
    epoch: KeyEpoch,
    parent: Option<KeyEpoch>,
    wraps: Vec<WrappedKey>,
    recovery: Option<String>,
    signing: &DeviceSigningKey,
) -> EpochPublish {
    let digest = chain::wraps_digest_of(&wraps, recovery.as_deref());
    let publisher = signing.public_hex();
    let signature = signing.sign_epoch_publication(vault, epoch, parent, &digest, &publisher);
    EpochPublish {
        epoch,
        parent,
        wraps,
        recovery,
        vault,
        wraps_digest: digest,
        signature,
        publisher,
    }
}

#[allow(clippy::too_many_arguments)]
async fn publish<H: Http, S: CheckpointStore>(
    transport: &ApiTransport<H>,
    wrapping: &WrappingKey,
    initial: &VaultKey,
    store: &S,
    checkpoint: &mut RotationCheckpoint,
    vault: VaultId,
    device: DeviceId,
    signing: &DeviceSigningKey,
    trust: &PinnedTrust,
) -> Result<KeyRing, SyncError> {
    let key = key_from_hex(&checkpoint.key_hex)?;
    let published = transport.epochs().await?;
    if published
        .epochs
        .iter()
        .any(|info| info.epoch == checkpoint.epoch)
    {
        let mut ring =
            keyring_from_epochs(wrapping, initial.clone(), &published, trust, vault, device)?;
        ring.insert(checkpoint.epoch, key);
        ring.set_current(checkpoint.epoch)
            .map_err(|_| SyncError::Envelope("the rotation epoch is not open".into()))?;
        return Ok(ring);
    }
    let device_wraps = wraps(transport, wrapping, checkpoint.epoch, &key, Some(trust)).await?;
    let recovery = match published.recovery_public.as_deref() {
        Some(public) => Some(
            wrapping
                .wrap_for(public, checkpoint.epoch, key.as_bytes())
                .map_err(SyncError::Envelope)?,
        ),
        None => None,
    };
    let publish = signed_publish(
        vault,
        checkpoint.epoch,
        checkpoint.parent,
        device_wraps,
        recovery,
        signing,
    );
    let result = transport.publish_epoch(&publish).await?;
    let canonical = match result {
        EpochPublishResult::Accepted { epoch } => epoch,
        EpochPublishResult::Lost { canonical } => canonical,
    };
    if canonical != checkpoint.epoch {
        checkpoint.epoch = canonical;
        let epochs = transport.epochs().await?;
        let info = epochs
            .epochs
            .iter()
            .find(|info| info.epoch == canonical)
            .ok_or_else(|| SyncError::Invalid("the winning epoch is missing".into()))?;
        let sealed = info.wrapped.as_deref().ok_or_else(|| {
            SyncError::Envelope("the winning epoch has no wrap for this device".into())
        })?;
        let opened = wrapping
            .unwrap(sealed, canonical)
            .map_err(|error| SyncError::Envelope(error.to_string()))?;
        checkpoint.key_hex = hex(&opened);
        save(store, checkpoint).await?;
    }
    let key = key_from_hex(&checkpoint.key_hex)?;
    let epochs = transport.epochs().await?;
    let mut ring = keyring_from_epochs(wrapping, initial.clone(), &epochs, trust, vault, device)?;
    ring.insert(checkpoint.epoch, key);
    ring.set_current(checkpoint.epoch)
        .map_err(|_| SyncError::Envelope("the rotation epoch is not open".into()))?;
    Ok(ring)
}

fn source_version(head: &pkm_sync::Sequenced) -> Option<Version> {
    head.source.as_ref().map(|source| Version {
        version_id: source.version_id,
        file_id: head.version.file_id,
        key_epoch: source.key_epoch,
        parent: None,
        group: None,
        content: Content::Chunks {
            blobs: source.blobs.clone(),
        },
        metadata: String::new(),
    })
}

async fn plaintext<H: Http>(
    transport: &ApiTransport<H>,
    vault: VaultId,
    ring: &KeyRing,
    head: &pkm_sync::Sequenced,
) -> Result<Option<Vec<u8>>, SyncError> {
    let version = match &head.version.content {
        Content::Tombstone => return Ok(None),
        Content::Chunks { .. } => head.version.clone(),
        Content::Inherit => source_version(head)
            .ok_or_else(|| SyncError::Envelope("an inherited head has no source".into()))?,
    };
    let Content::Chunks { blobs } = &version.content else {
        return Err(SyncError::Envelope(
            "an inherited head has no chunks".into(),
        ));
    };
    let mut sealed = Vec::with_capacity(blobs.len());
    for blob in blobs {
        sealed.push(transport.get_blob(*blob, version.key_epoch).await?);
    }
    open_content(ring, vault, &version, &sealed)
        .map(Some)
        .map_err(Into::into)
}

/// How one head's push ended.
enum Pushed {
    Done,
    /// Another device published a newer version of the file.
    HeadMoved,
    /// Another device's rotation won the epoch; adopt it and go on.
    EpochLost,
}

async fn rotate_head<H: Http>(
    transport: &ApiTransport<H>,
    vault: VaultId,
    ring: &KeyRing,
    head: &pkm_sync::Sequenced,
    epoch: KeyEpoch,
) -> Result<Pushed, SyncError> {
    let metadata = open_metadata(ring, vault, &head.version)?;
    let bytes = plaintext(transport, vault, ring, head).await?;
    let new_id = VersionId::random().map_err(state)?;
    let mut blobs = Vec::new();
    let content = match bytes {
        None => Content::Tombstone,
        Some(bytes) => {
            let sealed = seal_content(ring, vault, head.version.file_id, new_id, epoch, &bytes)?;
            for (id, blob) in &sealed {
                transport.put_blob(*id, epoch, blob).await?;
            }
            blobs = sealed;
            Content::Chunks {
                blobs: blobs.iter().map(|(id, _)| *id).collect(),
            }
        }
    };
    let mut version = Version {
        version_id: new_id,
        file_id: head.version.file_id,
        key_epoch: epoch,
        parent: Some(head.version.version_id),
        group: None,
        content,
        metadata: String::new(),
    };
    version.metadata = seal_metadata(
        ring,
        vault,
        &version,
        &Metadata {
            path: metadata.path,
            revision: metadata.revision,
            size: metadata.size,
            device: metadata.device,
            display_time_ms: metadata.display_time_ms,
        },
    )?;
    let mut push = Push::new(vec![version]);
    loop {
        match transport.push(&push).await? {
            PushResult::Accepted { .. } => return Ok(Pushed::Done),
            PushResult::MissingBlobs { blobs: missing } => {
                for id in missing {
                    let (_, blob) = blobs
                        .iter()
                        .find(|(candidate, _)| *candidate == id)
                        .ok_or_else(|| SyncError::Invalid("a rotated blob is missing".into()))?;
                    transport.put_blob(id, epoch, blob).await?;
                }
                push = Push::new(push.versions.clone());
            }
            // The head moved: a concurrent rotation or writer published a
            // new version of this file. The caller reads the heads again and
            // rotates whatever is current, so no wait is needed here.
            PushResult::Conflict { .. } => return Ok(Pushed::HeadMoved),
            // A lower epoch from another device's concurrent rotation
            // displaced ours before any version used it.
            PushResult::Invalid { reason } if reason == "epoch_not_current" => {
                return Ok(Pushed::EpochLost);
            }
            PushResult::Invalid { reason } => return Err(SyncError::Invalid(reason)),
        }
    }
}

/// Publishes the checkpoint's epoch (or adopts the winner) and returns a
/// ring whose current epoch is the checkpoint's.
#[allow(clippy::too_many_arguments)]
async fn open_ring<H: Http, S: CheckpointStore>(
    transport: &ApiTransport<H>,
    wrapping: &WrappingKey,
    initial: &VaultKey,
    store: &S,
    checkpoint: &mut RotationCheckpoint,
    vault: VaultId,
    device: DeviceId,
    signing: &DeviceSigningKey,
    trust: &PinnedTrust,
) -> Result<KeyRing, SyncError> {
    let mut ring = publish(
        transport, wrapping, initial, store, checkpoint, vault, device, signing, trust,
    )
    .await?;
    save(store, checkpoint).await?;
    // The key belongs in the ring even if `publish` had to recover it.
    let key = key_from_hex(&checkpoint.key_hex)?;
    ring.insert(checkpoint.epoch, key);
    ring.set_current(checkpoint.epoch)
        .map_err(|_| SyncError::Envelope("the rotation epoch is not open".into()))?;
    Ok(ring)
}

/// Publishes one new epoch and re-encrypts up to `max_heads` heads. Passing
/// `None` finishes all heads. A second call resumes the same checkpoint and
/// skips heads already under the new epoch.
#[allow(clippy::too_many_arguments)]
pub async fn rotate<H: Http, S: CheckpointStore>(
    transport: &ApiTransport<H>,
    vault: VaultId,
    device: DeviceId,
    wrapping: &WrappingKey,
    signing: &DeviceSigningKey,
    trust: &PinnedTrust,
    initial: VaultKey,
    store: &S,
    max_heads: Option<usize>,
) -> Result<RotationReport, SyncError> {
    rotate_with(
        transport, vault, device, wrapping, signing, trust, initial, store, max_heads, false,
    )
    .await
}

/// Starts a new epoch even when the saved checkpoint is complete, as after a
/// second device removal. An incomplete checkpoint still resumes.
#[allow(clippy::too_many_arguments)]
pub async fn rotate_fresh<H: Http, S: CheckpointStore>(
    transport: &ApiTransport<H>,
    vault: VaultId,
    device: DeviceId,
    wrapping: &WrappingKey,
    signing: &DeviceSigningKey,
    trust: &PinnedTrust,
    initial: VaultKey,
    store: &S,
    max_heads: Option<usize>,
) -> Result<RotationReport, SyncError> {
    rotate_with(
        transport, vault, device, wrapping, signing, trust, initial, store, max_heads, true,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn rotate_with<H: Http, S: CheckpointStore>(
    transport: &ApiTransport<H>,
    vault: VaultId,
    device: DeviceId,
    wrapping: &WrappingKey,
    signing: &DeviceSigningKey,
    trust: &PinnedTrust,
    initial: VaultKey,
    store: &S,
    max_heads: Option<usize>,
    force_new: bool,
) -> Result<RotationReport, SyncError> {
    let mut checkpoint = match load(store).await? {
        Some(checkpoint) if !(force_new && checkpoint.done) => checkpoint,
        _ => {
            let epochs = transport.epochs().await?;
            let ring =
                keyring_from_epochs(wrapping, initial.clone(), &epochs, trust, vault, device)?;
            let epoch = KeyEpoch::random().map_err(state)?;
            let key = VaultKey::generate().map_err(state)?;
            let parent = if ring.current_epoch().is_initial() {
                None
            } else {
                Some(ring.current_epoch())
            };
            let checkpoint = RotationCheckpoint {
                epoch,
                parent,
                key_hex: hex(&key),
                completed: Vec::new(),
                done: false,
                collected: false,
            };
            save(store, &checkpoint).await?;
            checkpoint
        }
    };
    if checkpoint.done {
        if !checkpoint.collected {
            transport.collect_blobs(checkpoint.epoch).await?;
            checkpoint.collected = true;
            save(store, &checkpoint).await?;
        }
        return Ok(RotationReport {
            epoch: checkpoint.epoch,
            rotated: 0,
            skipped: 0,
            done: true,
        });
    }
    let mut ring = open_ring(
        transport,
        wrapping,
        &initial,
        store,
        &mut checkpoint,
        vault,
        device,
        signing,
        trust,
    )
    .await?;

    let mut rotated = 0;
    let mut skipped = 0;
    // A pass ends early when a push conflicts; the next pass rotates the
    // heads as they are then. Each conflict means another device published
    // a version, so passes are bounded only to stop a runaway server.
    let mut passes = 0;
    'pass: loop {
        passes += 1;
        if passes > MAX_PASSES {
            return Err(SyncError::Replica(
                "the heads kept changing during rotation; retry".into(),
            ));
        }
        let heads = transport.heads().await?;
        for head in heads.heads {
            if checkpoint.completed.contains(&head.version.version_id) {
                skipped += 1;
                continue;
            }
            if head.version.key_epoch == checkpoint.epoch {
                checkpoint.completed.push(head.version.version_id);
                save(store, &checkpoint).await?;
                skipped += 1;
                continue;
            }
            if max_heads.is_some_and(|limit| rotated >= limit) {
                return Ok(RotationReport {
                    epoch: checkpoint.epoch,
                    rotated,
                    skipped,
                    done: false,
                });
            }
            match rotate_head(transport, vault, &ring, &head, checkpoint.epoch).await? {
                Pushed::Done => {}
                Pushed::HeadMoved => continue 'pass,
                Pushed::EpochLost => {
                    // Publishing again reports the winner, whose key this
                    // device holds a wrap for; later passes use it.
                    ring = open_ring(
                        transport,
                        wrapping,
                        &initial,
                        store,
                        &mut checkpoint,
                        vault,
                        device,
                        signing,
                        trust,
                    )
                    .await?;
                    continue 'pass;
                }
            }
            checkpoint.completed.push(head.version.version_id);
            save(store, &checkpoint).await?;
            rotated += 1;
        }
        break;
    }
    // A concurrent writer can add a new head while the loop is running; one
    // more heads read decides completion.
    let after = transport.heads().await?;
    if after
        .heads
        .iter()
        .any(|head| head.version.key_epoch != checkpoint.epoch)
    {
        return Ok(RotationReport {
            epoch: checkpoint.epoch,
            rotated,
            skipped,
            done: false,
        });
    }
    checkpoint.done = true;
    save(store, &checkpoint).await?;
    transport.collect_blobs(checkpoint.epoch).await?;
    checkpoint.collected = true;
    save(store, &checkpoint).await?;
    Ok(RotationReport {
        epoch: checkpoint.epoch,
        rotated,
        skipped,
        done: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_checkpoint_that_is_not_done_is_pending() {
        let checkpoint = RotationCheckpoint {
            epoch: KeyEpoch::from_bytes([3; 16]),
            parent: None,
            key_hex: "ab".repeat(32),
            completed: Vec::new(),
            done: false,
            collected: false,
        };
        let bytes = serde_json::to_vec(&checkpoint).unwrap();
        assert!(checkpoint_pending(&bytes));
        let done = RotationCheckpoint {
            done: true,
            ..checkpoint
        };
        assert!(!checkpoint_pending(&serde_json::to_vec(&done).unwrap()));
    }

    #[test]
    fn bytes_that_do_not_parse_are_not_pending() {
        assert!(!checkpoint_pending(b"not json"));
        assert!(!checkpoint_pending(b""));
    }

    #[test]
    fn a_memory_checkpoint_returns_what_was_saved() {
        let store = MemoryCheckpoint::default();
        assert_eq!(
            futures_executor::block_on(store.load_checkpoint()).unwrap(),
            None
        );
        futures_executor::block_on(store.save_checkpoint(b"one")).unwrap();
        futures_executor::block_on(store.save_checkpoint(b"two")).unwrap();
        assert_eq!(
            futures_executor::block_on(store.load_checkpoint()).unwrap(),
            Some(b"two".to_vec())
        );
    }
}
