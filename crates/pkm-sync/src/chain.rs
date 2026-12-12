//! The device-signed key chain (docs/crypto.md 4.9): signed membership
//! ops and signed epoch publications exchanged with the sync server.
//!
//! The server stores these opaquely; honest clients verify every
//! signature against keys pinned out-of-band (at claim, pairing, or
//! recovery-restore) and refuse unsigned, wrongly signed, or
//! non-member-signed material. This module owns the wire shapes, the
//! canonical payloads and digests, signature verification, and the
//! membership replay. Signing keys live in `pkm-sync-keys`.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{DeviceId, EpochPublish, Heads, KeyEpoch, VaultId, WrappedKey};

/// Label prefixing every signed chain payload.
pub const CHAIN_LABEL: &[u8] = b"pkm-sync key chain 1\0";
/// Label prefixing every signed epoch-publication payload.
pub const EPOCH_LABEL: &[u8] = b"pkm-sync epoch publication 1\0";
/// Label for wrapping-key registration signatures.
pub const WRAP_LABEL: &[u8] = b"pkm-sync wrapping registration 1\0";
/// Label prefixing a device-signed history checkpoint payload.
pub const CHECKPOINT_LABEL: &[u8] = b"pkm-sync history checkpoint 1\0";
/// Label prefixing the canonical digest of a served version listing.
pub const HISTORY_LABEL: &[u8] = b"pkm-sync history listing 1\0";

/// A membership change in the key chain.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChainChange {
    /// The vault's first operation, signed by the owner (root) key.
    Create {
        root: String,
        device: DeviceId,
        signing: String,
        wrapping: String,
    },
    /// Admits a device with both its public keys.
    Add {
        device: DeviceId,
        signing: String,
        wrapping: String,
    },
    /// Ends a device's membership.
    Remove { device: DeviceId },
}

/// One signed membership operation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChainOp {
    /// The operations this op follows (op ids, hex).
    pub parents: Vec<String>,
    pub change: ChainChange,
    /// The signer's public key, 64 lowercase hex.
    pub signer: String,
    /// Base64 of the 64-byte Ed25519 signature.
    pub signature: String,
}

impl ChainOp {
    /// The canonical signed payload. Parents are sorted and deduped.
    pub fn payload(parents: &[String], change: &ChainChange, signer: &str) -> Vec<u8> {
        let mut sorted: Vec<&String> = parents.iter().collect();
        sorted.sort();
        sorted.dedup();
        let mut out = CHAIN_LABEL.to_vec();
        out.extend((sorted.len() as u64).to_be_bytes());
        for parent in &sorted {
            out.extend(decode_hex_32(parent).unwrap_or([0; 32]));
        }
        match change {
            ChainChange::Create {
                root,
                device,
                signing,
                wrapping,
            } => {
                out.push(0);
                out.extend(decode_hex_32(root).unwrap_or([0; 32]));
                out.extend(device.as_bytes());
                out.extend(decode_hex_32(signing).unwrap_or([0; 32]));
                out.extend(decode_hex_32(wrapping).unwrap_or([0; 32]));
            }
            ChainChange::Add {
                device,
                signing,
                wrapping,
            } => {
                out.push(1);
                out.extend(device.as_bytes());
                out.extend(decode_hex_32(signing).unwrap_or([0; 32]));
                out.extend(decode_hex_32(wrapping).unwrap_or([0; 32]));
            }
            ChainChange::Remove { device } => {
                out.push(2);
                out.extend(device.as_bytes());
            }
        }
        out.extend(decode_hex_32(signer).unwrap_or([0; 32]));
        out
    }

    pub fn payload_bytes(&self) -> Vec<u8> {
        Self::payload(&self.parents, &self.change, &self.signer)
    }

    /// `SHA-256(payload || signature)`, hex.
    pub fn id(&self) -> String {
        let mut hasher = Sha256::new();
        hasher.update(self.payload_bytes());
        hasher.update(STANDARD.decode(&self.signature).unwrap_or_default());
        hex(&hasher.finalize())
    }

    /// Strict Ed25519 verification against the claimed signer.
    pub fn verifies(&self) -> bool {
        verify_ed25519_hex(&self.signer, &self.payload_bytes(), &self.signature)
    }
}

/// One member's pinned public keys (64-hex Ed25519 signing, X25519 wrapping).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemberKeys {
    pub signing: String,
    pub wrapping: String,
}

/// The members a chain gives, replaying the mesh roster rules of
/// docs/crypto.md 4.6: an op counts when its signer is the root or a
/// member in its causal past; a counted removal wins over a concurrent
/// addition it did not causally follow; additions signed by a
/// concurrently removed device do not count (fixed point). A chain
/// with a bad signature, an unknown parent, a second `Create`, or a
/// genesis that does not name `root_public` is refused whole.
pub fn replay_members(
    root_public: &str,
    ops: &[ChainOp],
) -> Result<BTreeMap<DeviceId, MemberKeys>, &'static str> {
    let mut by_id: HashMap<String, &ChainOp> = HashMap::new();
    for op in ops {
        if !op.verifies() {
            return Err("bad_chain_signature");
        }
        if by_id.insert(op.id(), op).is_some() {
            return Err("bad_chain_signature");
        }
    }
    let mut creates = ops
        .iter()
        .filter(|op| matches!(op.change, ChainChange::Create { .. }));
    let Some(create) = creates.next() else {
        return Err("chain_genesis_mismatch");
    };
    if creates.next().is_some() {
        return Err("chain_genesis_mismatch");
    }
    let ChainChange::Create { root, .. } = &create.change else {
        unreachable!()
    };
    if *root != root_public || create.signer != *root || !create.parents.is_empty() {
        return Err("chain_genesis_mismatch");
    }
    for op in ops {
        for parent in &op.parents {
            if !by_id.contains_key(parent) {
                return Err("chain_unknown_parent");
            }
        }
    }
    // Causal past (transitive parents) per op.
    let mut past: HashMap<String, BTreeSet<String>> = HashMap::new();
    for id in by_id.keys().cloned().collect::<Vec<_>>() {
        let mut set = BTreeSet::new();
        let mut stack = vec![id.clone()];
        while let Some(current) = stack.pop() {
            if let Some(op) = by_id.get(&current) {
                for parent in &op.parents {
                    if set.insert(parent.clone()) {
                        stack.push(parent.clone());
                    }
                }
            }
        }
        past.insert(id, set);
    }
    let signer_was_member = |op: &ChainOp, members: &BTreeSet<DeviceId>| -> bool {
        let id = op.id();
        past.get(&id).is_some_and(|set| {
            set.iter().any(|parent_id| {
                by_id.get(parent_id).is_some_and(|parent| {
                    matches!(&parent.change, ChainChange::Create { device, .. } | ChainChange::Add { device, .. } if members.contains(device))
                })
            })
        })
    };
    let counts = |op: &ChainOp, members: &BTreeSet<DeviceId>| -> bool {
        op.signer == root_public || signer_was_member(op, members)
    };
    let mut members: BTreeSet<DeviceId> = BTreeSet::new();
    loop {
        let mut removed: BTreeSet<DeviceId> = BTreeSet::new();
        for op in ops {
            if counts(op, &members)
                && let ChainChange::Remove { device } = &op.change
            {
                removed.insert(*device);
            }
        }
        let mut next: BTreeSet<DeviceId> = BTreeSet::new();
        for op in ops {
            if !counts(op, &members) {
                continue;
            }
            match &op.change {
                ChainChange::Create { device, .. } => {
                    next.insert(*device);
                }
                ChainChange::Add { device, .. } => {
                    let id = op.id();
                    let follows_removal = ops.iter().any(|other| {
                        matches!(&other.change, ChainChange::Remove { device: d } if d == device)
                            && past.get(&id).is_some_and(|set| set.contains(&other.id()))
                    });
                    if !removed.contains(device) || follows_removal {
                        next.insert(*device);
                    }
                }
                ChainChange::Remove { .. } => {}
            }
        }
        for device in &removed {
            next.remove(device);
        }
        if next == members {
            break;
        }
        members = next;
    }
    let mut result: BTreeMap<DeviceId, MemberKeys> = BTreeMap::new();
    for op in ops {
        let (device, signing, wrapping) = match &op.change {
            ChainChange::Create {
                device,
                signing,
                wrapping,
                ..
            }
            | ChainChange::Add {
                device,
                signing,
                wrapping,
            } => (*device, signing.clone(), wrapping.clone()),
            ChainChange::Remove { .. } => continue,
        };
        if members.contains(&device) && counts(op, &members) {
            result.insert(device, MemberKeys { signing, wrapping });
        }
    }
    if result.keys().cloned().collect::<BTreeSet<_>>() != members {
        return Err("chain_unknown_signer");
    }
    Ok(result)
}

/// Canonical digest of a publish's full wrap list and recovery wrap:
/// wraps sorted by device id (`device || u64be len || sealed`), then
/// `0x00`, or `0x01 || u64be len || sealed` for the recovery wrap.
pub fn wraps_digest_of(wraps: &[WrappedKey], recovery: Option<&str>) -> String {
    let mut sorted: Vec<&WrappedKey> = wraps.iter().collect();
    sorted.sort_by_key(|wrap| wrap.device);
    let mut hasher = Sha256::new();
    for wrap in &sorted {
        hasher.update(wrap.device.as_bytes());
        let sealed = STANDARD.decode(&wrap.sealed).unwrap_or_default();
        hasher.update((sealed.len() as u64).to_be_bytes());
        hasher.update(&sealed);
    }
    match recovery {
        None => {
            hasher.update([0u8]);
        }
        Some(text) => {
            hasher.update([1u8]);
            let sealed = STANDARD.decode(text).unwrap_or_default();
            hasher.update((sealed.len() as u64).to_be_bytes());
            hasher.update(&sealed);
        }
    }
    hex(&hasher.finalize())
}

/// The payload an epoch publication is signed over.
pub fn epoch_payload(
    vault: VaultId,
    epoch: KeyEpoch,
    parent: Option<KeyEpoch>,
    wraps_digest_hex: &str,
    publisher_public: &str,
) -> Vec<u8> {
    let mut out = EPOCH_LABEL.to_vec();
    out.extend(vault.as_bytes());
    out.extend(epoch.as_bytes());
    match parent {
        None => out.push(0),
        Some(parent) => {
            out.push(1);
            out.extend(parent.as_bytes());
        }
    }
    out.extend(decode_hex_32(wraps_digest_hex).unwrap_or([0; 32]));
    out.extend(decode_hex_32(publisher_public).unwrap_or([0; 32]));
    out
}

/// The payload a wrapping-key registration is signed over.
pub fn wrapping_payload(vault: VaultId, device: DeviceId, wrapping_public: &str) -> Vec<u8> {
    let mut out = WRAP_LABEL.to_vec();
    out.extend(vault.as_bytes());
    out.extend(device.as_bytes());
    out.extend(decode_hex_32(wrapping_public).unwrap_or([0; 32]));
    out
}

/// Strict Ed25519 verification of a base64 signature over `payload`.
pub fn verify_ed25519_hex(public_hex: &str, payload: &[u8], signature_b64: &str) -> bool {
    let Some(public) = decode_hex_32(public_hex) else {
        return false;
    };
    let Ok(bytes) = STANDARD.decode(signature_b64) else {
        return false;
    };
    let Ok(signature) = <[u8; 64]>::try_from(bytes.as_slice()) else {
        return false;
    };
    match VerifyingKey::from_bytes(&public) {
        Ok(key) => key
            .verify_strict(payload, &Signature::from_bytes(&signature))
            .is_ok(),
        Err(_) => false,
    }
}

/// Full publication check (digest + signature). Membership is the
/// caller's check. Returns the refusal code or `None`.
pub fn check_publication(publish: &EpochPublish) -> Option<&'static str> {
    if publish.signature.trim().is_empty() || publish.publisher.trim().is_empty() {
        return Some("unsigned_epoch");
    }
    if wraps_digest_of(&publish.wraps, publish.recovery.as_deref()) != publish.wraps_digest {
        return Some("wraps_digest_mismatch");
    }
    let payload = epoch_payload(
        publish.vault,
        publish.epoch,
        publish.parent,
        &publish.wraps_digest,
        &publish.publisher,
    );
    if !verify_ed25519_hex(&publish.publisher, &payload, &publish.signature) {
        return Some("bad_epoch_signature");
    }
    None
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn decode_hex_32(text: &str) -> Option<[u8; 32]> {
    if text.len() != 64 || !text.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let mut bytes = [0u8; 32];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).ok()?;
    }
    Some(bytes)
}

/// A member device's signed monotonic checkpoint over the vault's version
/// listing (docs/crypto.md 4.10). The server stores the latest one per
/// signer and serves them; a client verifies the signature and the signer's
/// current membership before treating it as a high-water mark.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Checkpoint {
    pub vault: VaultId,
    pub sequence: u64,
    /// Hex SHA-256 over the canonical head set at `sequence`.
    pub head_digest: String,
    pub epoch: KeyEpoch,
    /// The signing member's Ed25519 public key, 64 lowercase hex.
    pub signer: String,
    /// Base64 of the 64-byte Ed25519 signature.
    pub signature: String,
}

impl Checkpoint {
    /// `label || vault(16) || u64be(sequence) || digest(32) || epoch(16) || signer(32)`.
    pub fn payload(&self) -> Vec<u8> {
        let mut out = CHECKPOINT_LABEL.to_vec();
        out.extend(self.vault.as_bytes());
        out.extend(self.sequence.to_be_bytes());
        out.extend(decode_hex_32(&self.head_digest).unwrap_or([0; 32]));
        out.extend(self.epoch.as_bytes());
        out.extend(decode_hex_32(&self.signer).unwrap_or([0; 32]));
        out
    }

    /// Strict Ed25519 verification against the claimed signer.
    pub fn verifies(&self) -> bool {
        verify_ed25519_hex(&self.signer, &self.payload(), &self.signature)
    }
}

/// The listing a client is about to apply. `head_digest` is recomputed by
/// the client from the served heads; it is never trusted as a bare claim.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryListing {
    pub vault: VaultId,
    pub sequence: u64,
    pub head_digest: String,
    pub epoch: KeyEpoch,
}

/// Canonical digest of a served head set: label, vault, listing sequence,
/// page flag, then sorted entries binding each head's sequence, creation
/// sequence, version id, file id, epoch, parent, content mode and source.
pub fn heads_digest_of(vault: VaultId, heads: &Heads) -> String {
    let mut entries: Vec<Vec<u8>> = heads
        .heads
        .iter()
        .map(|entry| {
            let mut bytes = Vec::with_capacity(91);
            bytes.extend(entry.seq.to_be_bytes());
            bytes.extend(entry.file_created.to_be_bytes());
            bytes.extend(entry.version.version_id.as_bytes());
            bytes.extend(entry.version.file_id.as_bytes());
            bytes.extend(entry.version.key_epoch.as_bytes());
            bytes.extend(
                entry
                    .version
                    .parent
                    .map(|id| *id.as_bytes())
                    .unwrap_or([0; 16]),
            );
            bytes.push(entry.version.content.code());
            bytes.push(u8::from(entry.source.is_some()));
            bytes
        })
        .collect();
    entries.sort();
    let mut hasher = Sha256::new();
    hasher.update(HISTORY_LABEL);
    hasher.update(vault.as_bytes());
    hasher.update(heads.sequence.to_be_bytes());
    hasher.update([u8::from(heads.more)]);
    hasher.update((entries.len() as u64).to_be_bytes());
    for entry in entries {
        hasher.update(entry);
    }
    hex(&hasher.finalize())
}
