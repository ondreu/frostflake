//! What clients and the sync server exchange. Everything the server sees is
//! here: ids, parents, groups, content modes, blob ids, sequences, and
//! sealed metadata. Paths, names, and text exist only inside sealed objects.

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    envelope::{self, Binding, CHUNK_SIZE, EnvelopeError, KeyRing, Part},
    ids::{BlobId, DeviceId, FileId, GroupId, KeyEpoch, VaultId, VersionId},
};

/// The most versions in one push (one group).
pub const MAX_GROUP: usize = 64;

/// A version's content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum Content {
    /// Sealed chunks of the file, in order; an empty file has none.
    Chunks { blobs: Vec<BlobId> },
    /// The parent's content: a rename or move with unchanged bytes.
    Inherit,
    /// The file was deleted.
    Tombstone,
}

impl Content {
    /// Bound into the metadata record, so the server cannot change the mode.
    pub fn code(&self) -> u8 {
        match self {
            Self::Chunks { .. } => 1,
            Self::Inherit => 2,
            Self::Tombstone => 3,
        }
    }
}

/// An immutable version, as pushed and stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Version {
    pub version_id: VersionId,
    pub file_id: FileId,
    /// The encryption key generation of this version and its blobs.
    #[serde(default)]
    pub key_epoch: KeyEpoch,
    /// The head this version replaces; none for a new file.
    pub parent: Option<VersionId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<GroupId>,
    pub content: Content,
    /// The sealed [`Metadata`], base64.
    pub metadata: String,
}

/// The private part of a version, sealed into [`Version::metadata`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Metadata {
    /// The vault-relative path, with `/` separators.
    pub path: String,
    /// SHA-256 of the plaintext bytes (for a tombstone, of the last bytes).
    pub revision: String,
    pub size: u64,
    /// The device's display name.
    pub device: String,
    /// The device's clock, for display only; never used for ordering.
    pub display_time_ms: u64,
}

/// A version with its place in the vault's history.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sequenced {
    pub seq: u64,
    /// The sequence of the file's first version; the lower one keeps a
    /// path when two files claim it.
    pub file_created: u64,
    pub version: Version,
    /// For inherited content (a rename): the earlier version whose chunks
    /// hold the bytes, sealed under that version's id. A device that never
    /// saw that version, such as a new one starting from the heads, reads
    /// them from there; the revision in the metadata still checks them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Source {
    pub version_id: VersionId,
    /// The epoch under which the source version's chunks are sealed.
    #[serde(default)]
    pub key_epoch: KeyEpoch,
    pub blobs: Vec<BlobId>,
}

/// `GET /heads`: the current version of every file, from one transaction.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Heads {
    pub sequence: u64,
    pub heads: Vec<Sequenced>,
    /// `GET /heads` is paged by sequence: more heads follow the last one.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub more: bool,
}

/// `GET /changes`: versions after a sequence; never ends inside a group.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Changes {
    pub versions: Vec<Sequenced>,
    /// The vault's sequence when the page was read.
    pub sequence: u64,
    pub more: bool,
    /// The server's history no longer holds the version the client named
    /// at `after` (or is shorter than `after`): it was restored from an
    /// older backup or lost acknowledged writes. `versions` is empty; the
    /// client starts again from the heads.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub rewound: bool,
}

/// `GET /files/{file_id}/versions`: one file's whole retained history,
/// oldest first by sequence (T17). Sealed like every other version; the
/// server sees neither paths nor metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileVersions {
    pub versions: Vec<Sequenced>,
}

/// `POST /versions`: one group, or one version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Push {
    pub versions: Vec<Version>,
}

impl Push {
    pub fn new(versions: Vec<Version>) -> Self {
        Self { versions }
    }
}

/// One device's wrapped copy of an epoch key. The bytes are opaque to the
/// server; the recipient is the device whose wrapping key opens them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WrappedKey {
    pub device: DeviceId,
    /// Base64 XChaCha20-Poly1305 sealed epoch key.
    pub sealed: String,
}

/// `POST /v1/vaults/{vault}/epochs`: publish one candidate epoch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EpochPublish {
    pub epoch: KeyEpoch,
    /// The canonical epoch this candidate replaces; absent for the root.
    pub parent: Option<KeyEpoch>,
    pub wraps: Vec<WrappedKey>,
    /// The epoch key sealed to the vault's recovery-kit public key. The
    /// server stores it opaquely; a kit holder can open every canonical epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery: Option<String>,
    /// The vault this publication belongs to (signed payload binding).
    pub vault: VaultId,
    /// Canonical digest of the full wrap list (see `chain::wraps_digest_of`).
    pub wraps_digest: String,
    /// Base64 Ed25519 signature over the publication payload.
    pub signature: String,
    /// The publisher's signing public key, 64 hex digits.
    pub publisher: String,
}

/// The outcome of a candidate publish.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum EpochPublishResult {
    Accepted {
        epoch: KeyEpoch,
    },
    /// Another candidate for the same parent won the deterministic tie.
    Lost {
        canonical: KeyEpoch,
    },
}

/// One canonical epoch as returned to a device, with its own wrap if any.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EpochInfo {
    pub epoch: KeyEpoch,
    pub parent: Option<KeyEpoch>,
    /// Every device wrap for this epoch. Wraps are sealed to their
    /// recipients, so a client only opens its own; serving the full
    /// list lets clients check the publication digest (docs 4.9).
    #[serde(default)]
    pub wraps: Vec<WrappedKey>,
    /// This device's own wrap, when it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrapped: Option<String>,
    /// The epoch key sealed to the recovery kit, when the vault has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery: Option<String>,
    /// The publisher's signing public key, when the epoch was signed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub publisher: Option<String>,
    /// Base64 signature over the publication payload, when present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
    /// Canonical wraps digest, when present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wraps_digest: Option<String>,
}

/// One active device's X25519 wrapping public key, as the rotation job sees
/// it. `public` is absent until the device registers one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceWrapping {
    pub device: DeviceId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub public: Option<String>,
    /// The device's Ed25519 signing public key, when registered.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signing: Option<String>,
}

/// `GET /v1/vaults/{vault}/devices/wrapping-keys`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WrappingKeys {
    pub devices: Vec<DeviceWrapping>,
}

/// `GET /v1/vaults/{vault}/epochs`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Epochs {
    pub epochs: Vec<EpochInfo>,
    /// The vault's recovery-kit public key, if it was created with one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery_public: Option<String>,
    /// The vault owner (root) signing public key, when the vault has a
    /// key chain. Clients cross-check it against their pinned root.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_signing_public: Option<String>,
    /// A device that has ended (removed, or a web session past its lease)
    /// still holds the current epoch key, so a remaining device should
    /// rotate the vault key.
    #[serde(default)]
    pub rotation_due: bool,
}

/// The result of collecting blobs that no retained version references.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GcReport {
    pub epoch: KeyEpoch,
    pub deleted: usize,
    pub bytes: u64,
}

/// One pending-conflict record as stored by the server and exchanged
/// between devices. Sealed like version metadata: the server sees only
/// ids, revisions, and ranges. `pending_revision` binds the record to the
/// shown version (the head when it was published); publishing the same
/// sides again is idempotent, and a resolution names the record it answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConflictRecord {
    pub file: FileId,
    /// The path at publish time; informational, the file id is identity.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub path: String,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ranges: Vec<(u64, u64, u64)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_revision: Option<String>,
    pub shown_revision: String,
    pub other_revision: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub binary: bool,
    /// The head version this record was made against.
    pub pending_revision: VersionId,
    /// The device that published it.
    pub publisher: DeviceId,
    /// The epoch whose key seals this record.
    #[serde(default)]
    pub key_epoch: KeyEpoch,
}

impl ConflictRecord {
    /// Canonical digest binding vault, file and both sides (like heads).
    pub fn digest(&self, vault: VaultId) -> String {
        let mut hasher = Sha256::new();
        hasher.update(b"pkm-sync pending conflict 1\0");
        hasher.update(vault.as_bytes());
        hasher.update(self.file.as_bytes());
        hasher.update(self.kind.as_bytes());
        hasher.update(self.base_revision.as_deref().unwrap_or_default().as_bytes());
        hasher.update(self.shown_revision.as_bytes());
        hasher.update(self.other_revision.as_bytes());
        hasher.update(self.pending_revision.as_bytes());
        hasher.update(self.publisher.as_bytes());
        hasher.update(self.key_epoch.as_bytes());
        if self.binary {
            hasher.update([1]);
        } else {
            hasher.update([0]);
        }
        hasher
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }
}

/// `GET /conflicts`: every pending record, sorted by path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Conflicts {
    pub conflicts: Vec<ConflictRecord>,
}

/// `POST /conflicts`: publish one record. Idempotent for the same sides.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConflictPublish {
    pub record: ConflictRecord,
    /// Base64 sealed record (see `seal_conflict_record`).
    pub sealed: String,
    pub digest: String,
}

/// `DELETE /conflicts/{file}`: answer a record. Only the shown head may be
/// answered, so a stale resolution cannot clear a newer conflict.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConflictResolve {
    pub pending_revision: VersionId,
}

fn conflict_binding(vault: VaultId, record: &ConflictRecord) -> crate::envelope::Binding {
    crate::envelope::Binding {
        vault,
        file: record.file,
        version: record.pending_revision,
        epoch: record.key_epoch,
        part: crate::envelope::Part::Metadata { mode: 7 },
    }
}

/// The outcome of a push, for all its versions together.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum PushResult {
    Accepted {
        /// The sequence of each version, in push order.
        seqs: Vec<u64>,
    },
    /// A parent is no longer the head; nothing was applied.
    Conflict { heads: Vec<Sequenced> },
    /// Upload these blobs, then push again; nothing was applied.
    MissingBlobs { blobs: Vec<BlobId> },
    /// Malformed: an empty or oversized push, mixed groups, a repeated file,
    /// or a version id reused with different contents.
    Invalid { reason: String },
}

impl Push {
    /// Checks what the server checks without its state.
    pub fn validate(&self) -> Result<(), String> {
        let versions = &self.versions;
        if versions.is_empty() || versions.len() > MAX_GROUP {
            return Err(format!("a push holds 1 to {MAX_GROUP} versions"));
        }
        if versions.len() > 1 {
            let group = versions[0].group;
            if group.is_none() || versions.iter().any(|version| version.group != group) {
                return Err("versions pushed together must share one group".into());
            }
        }
        let mut files: Vec<_> = versions.iter().map(|version| version.file_id).collect();
        files.sort();
        files.dedup();
        if files.len() != versions.len() {
            return Err("a push changes each file once".into());
        }
        for version in versions {
            if version.parent.is_none() && version.content == Content::Inherit {
                return Err("a new file cannot inherit content".into());
            }
            if STANDARD.decode(&version.metadata).is_err() {
                return Err("metadata is not base64".into());
            }
        }
        Ok(())
    }
}

/// Seals a version's metadata.
pub fn seal_metadata(
    keys: &KeyRing,
    vault: VaultId,
    version: &Version,
    metadata: &Metadata,
) -> Result<String, EnvelopeError> {
    let json = serde_json::to_vec(metadata).map_err(|_| EnvelopeError::Invalid)?;
    let key = keys.key(version.key_epoch)?;
    let sealed = envelope::seal(key, &metadata_binding(vault, version), &json)?;
    Ok(STANDARD.encode(sealed))
}

/// Opens a version's metadata; fails unless it was sealed for this version
/// and content mode.
pub fn open_metadata(
    keys: &KeyRing,
    vault: VaultId,
    version: &Version,
) -> Result<Metadata, EnvelopeError> {
    let sealed = STANDARD
        .decode(&version.metadata)
        .map_err(|_| EnvelopeError::Invalid)?;
    let key = keys.key(version.key_epoch)?;
    let json = envelope::open(key, &metadata_binding(vault, version), &sealed)?;
    serde_json::from_slice(&json).map_err(|_| EnvelopeError::Invalid)
}

/// Seals a shared conflict record for the server. The binding names the
/// file and the head it was made against, so records cannot be moved.
pub fn seal_conflict_record(
    keys: &KeyRing,
    vault: VaultId,
    record: &ConflictRecord,
) -> Result<String, EnvelopeError> {
    let json = serde_json::to_vec(record).map_err(|_| EnvelopeError::Invalid)?;
    let key = keys.key(record.key_epoch)?;
    let sealed = envelope::seal(key, &conflict_binding(vault, record), &json)?;
    Ok(STANDARD.encode(sealed))
}
/// Opens a shared conflict record; fails unless sealed for this record.
pub fn open_conflict_record(
    keys: &KeyRing,
    vault: VaultId,
    sealed_b64: &str,
    expected: &ConflictRecord,
) -> Result<ConflictRecord, EnvelopeError> {
    let sealed = STANDARD
        .decode(sealed_b64)
        .map_err(|_| EnvelopeError::Invalid)?;
    let key = keys.key(expected.key_epoch)?;
    let json = envelope::open(key, &conflict_binding(vault, expected), &sealed)?;
    let opened: ConflictRecord =
        serde_json::from_slice(&json).map_err(|_| EnvelopeError::Invalid)?;
    if opened != *expected {
        return Err(EnvelopeError::Invalid);
    }
    Ok(opened)
}

fn metadata_binding(vault: VaultId, version: &Version) -> Binding {
    Binding {
        vault,
        file: version.file_id,
        version: version.version_id,
        epoch: version.key_epoch,
        part: Part::Metadata {
            mode: version.content.code(),
        },
    }
}

/// Seals file bytes into chunks, returning each blob with its id.
pub fn seal_content(
    keys: &KeyRing,
    vault: VaultId,
    file: FileId,
    version: VersionId,
    key_epoch: KeyEpoch,
    bytes: &[u8],
) -> Result<Vec<(BlobId, Vec<u8>)>, EnvelopeError> {
    let key = keys.key(key_epoch)?;
    bytes
        .chunks(CHUNK_SIZE)
        .enumerate()
        .map(|(index, chunk)| {
            let index = u32::try_from(index).map_err(|_| EnvelopeError::TooLarge)?;
            let blob = envelope::seal(
                key,
                &chunk_binding(vault, file, version, key_epoch, index),
                chunk,
            )?;
            Ok((BlobId::of(&blob), blob))
        })
        .collect()
}

/// Opens a version's chunks, given in order, and checks that each blob is
/// the one the version names.
pub fn open_content(
    keys: &KeyRing,
    vault: VaultId,
    version: &Version,
    blobs: &[Vec<u8>],
) -> Result<Vec<u8>, EnvelopeError> {
    let Content::Chunks { blobs: ids } = &version.content else {
        return Err(EnvelopeError::Invalid);
    };
    if ids.len() != blobs.len() {
        return Err(EnvelopeError::Invalid);
    }
    let key = keys.key(version.key_epoch)?;
    let mut bytes = Vec::new();
    for (index, (id, blob)) in ids.iter().zip(blobs).enumerate() {
        if BlobId::of(blob) != *id {
            return Err(EnvelopeError::Invalid);
        }
        let index = u32::try_from(index).map_err(|_| EnvelopeError::Invalid)?;
        let binding = chunk_binding(
            vault,
            version.file_id,
            version.version_id,
            version.key_epoch,
            index,
        );
        let chunk = envelope::open(key, &binding, blob)?;
        // Every chunk but the last is full, so a file has one chunking.
        if index as usize + 1 < ids.len() && chunk.len() != CHUNK_SIZE {
            return Err(EnvelopeError::Invalid);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn chunk_binding(
    vault: VaultId,
    file: FileId,
    version: VersionId,
    epoch: KeyEpoch,
    index: u32,
) -> Binding {
    Binding {
        vault,
        file,
        version,
        epoch,
        part: Part::Chunk { index },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::VaultKey;

    fn ids() -> (KeyRing, VaultId, FileId, VersionId) {
        (
            KeyRing::single(VaultKey::generate().unwrap()),
            VaultId::random().unwrap(),
            FileId::random().unwrap(),
            VersionId::random().unwrap(),
        )
    }

    fn metadata(bytes: &[u8]) -> Metadata {
        Metadata {
            path: "Daily/2026-12-06.md".into(),
            revision: pkm_core::Note::from_source(String::from_utf8_lossy(bytes).into_owned())
                .revision()
                .to_string(),
            size: bytes.len() as u64,
            device: "X13".into(),
            display_time_ms: 1_796_556_000_000,
        }
    }

    #[test]
    fn seals_and_opens_a_version() {
        let (keys, vault, file, version_id) = ids();
        let bytes = "\u{feff}# Daily\r\n\r\nPlan the pump check.\r\n".as_bytes();
        let blobs = seal_content(&keys, vault, file, version_id, KeyEpoch::INITIAL, bytes).unwrap();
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
        let private = metadata(bytes);
        version.metadata = seal_metadata(&keys, vault, &version, &private).unwrap();
        Push {
            versions: vec![version.clone()],
        }
        .validate()
        .unwrap();

        // What the server sees: no path, no text. The words looked for hold a
        // sign Base64 has not: a short plain word turns up in it by chance.
        let wire = serde_json::to_string(&version).unwrap();
        assert!(
            private.path.contains(".md") && !wire.contains(".md") && !wire.contains("Plan the"),
            "{wire}"
        );
        let version: Version = serde_json::from_str(&wire).unwrap();
        assert_eq!(open_metadata(&keys, vault, &version).unwrap(), private);
        let sealed: Vec<_> = blobs.into_iter().map(|(_, blob)| blob).collect();
        assert_eq!(
            open_content(&keys, vault, &version, &sealed).unwrap(),
            bytes
        );

        // The server cannot turn the version into a tombstone or a rename.
        let mut changed = version.clone();
        changed.content = Content::Tombstone;
        assert!(open_metadata(&keys, vault, &changed).is_err());
        changed.content = Content::Inherit;
        assert!(open_metadata(&keys, vault, &changed).is_err());
        // Nor swap in another blob.
        let other =
            seal_content(&keys, vault, file, version_id, KeyEpoch::INITIAL, b"other").unwrap();
        assert!(open_content(&keys, vault, &version, &[other[0].1.clone()]).is_err());
    }

    #[test]
    fn splits_large_files_into_ordered_full_chunks() {
        let (keys, vault, file, version_id) = ids();
        let bytes: Vec<u8> = (0..CHUNK_SIZE * 2 + 10).map(|i| (i % 253) as u8).collect();
        let blobs =
            seal_content(&keys, vault, file, version_id, KeyEpoch::INITIAL, &bytes).unwrap();
        assert_eq!(blobs.len(), 3);
        let version = Version {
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
        let mut sealed: Vec<_> = blobs.into_iter().map(|(_, blob)| blob).collect();
        assert_eq!(
            open_content(&keys, vault, &version, &sealed).unwrap(),
            bytes
        );
        sealed.swap(0, 1);
        assert!(open_content(&keys, vault, &version, &sealed).is_err());
        // An empty file has no chunks.
        assert!(
            seal_content(&keys, vault, file, version_id, KeyEpoch::INITIAL, b"")
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn validates_pushes() {
        let version = |group: Option<GroupId>, parent: bool| Version {
            version_id: VersionId::random().unwrap(),
            file_id: FileId::random().unwrap(),
            key_epoch: KeyEpoch::INITIAL,
            parent: parent.then(|| VersionId::random().unwrap()),
            group,
            content: Content::Inherit,
            metadata: String::new(),
        };
        let group = Some(GroupId::random().unwrap());
        let ok = Push::new(vec![version(group, true), version(group, true)]);
        assert!(ok.validate().is_ok());
        let push = |versions| Push::new(versions).validate().is_err();
        assert!(push(vec![]));
        assert!(push(vec![version(None, true), version(None, true)]));
        assert!(push(vec![
            version(group, true),
            version(Some(GroupId::random().unwrap()), true)
        ]));
        assert!(push(vec![version(None, false)]));
        let first = version(group, true);
        let mut same_file = version(group, true);
        same_file.file_id = first.file_id;
        assert!(push(vec![first, same_file]));
        assert!(push(
            (0..=MAX_GROUP).map(|_| version(group, true)).collect()
        ));
    }
}
