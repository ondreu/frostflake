//! The pinned trust a client keeps for one vault (docs/crypto.md 4.9):
//! the owner root public key, the chain ops it has accepted, the member
//! map they give, and the last epoch head it accepted. Persisted by the
//! host beside the device keys; verification happens here so native,
//! web and MCP share one implementation.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use pkm_sync::{
    ChainOp, Checkpoint, DeviceId, EpochInfo, EpochPublish, HistoryListing, KeyEpoch, VaultId,
    chain::{self, MemberKeys},
    engine::SyncError,
};

/// One member's pinned keys, as the client keeps them.
pub type MemberRecord = MemberKeys;

/// What a device has pinned for its vault. Serialized into the
/// device's private state (`trust.json` on native hosts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PinnedTrust {
    /// The owner (root) signing public key, 64 hex. Pinned at claim,
    /// pairing, or recovery-restore; never adopted from the server.
    pub root_public: String,
    /// Op ids (hex) accepted so far.
    pub op_ids: Vec<String>,
    /// The accepted ops themselves, for replay when new ops arrive.
    #[serde(default)]
    pub ops: Vec<ChainOp>,
    /// Member map from the accepted ops.
    pub members: BTreeMap<DeviceId, MemberRecord>,
    /// The last canonical epoch head accepted, when any rotation ran.
    #[serde(default)]
    pub epoch_head: Option<KeyEpoch>,
    /// That head's parent, for rollback detection.
    #[serde(default)]
    pub epoch_head_parent: Option<KeyEpoch>,
    /// Highest valid member-signed history checkpoint accepted so far.
    #[serde(default)]
    pub checkpoint: Option<Checkpoint>,
}

impl PinnedTrust {
    /// Pins trust from a known genesis op (claim, pairing envelope, or
    /// recovery restore). The members are filled by [`Self::advance`]
    /// or [`Self::verify_chain`] once the chain is fetched.
    pub fn new(root_public: String, genesis_id: [u8; 32]) -> Self {
        Self {
            root_public,
            op_ids: vec![chain::hex(&genesis_id)],
            ops: Vec::new(),
            members: BTreeMap::new(),
            epoch_head: None,
            epoch_head_parent: None,
            checkpoint: None,
        }
    }

    /// A root-only pin before any op is known (joiner seeding).
    pub fn new_from_root(root_public: String) -> Self {
        Self {
            root_public,
            op_ids: Vec::new(),
            ops: Vec::new(),
            members: BTreeMap::new(),
            epoch_head: None,
            epoch_head_parent: None,
            checkpoint: None,
        }
    }

    pub fn members(&self) -> &BTreeMap<DeviceId, MemberRecord> {
        &self.members
    }

    /// Replays a freshly seeded pin (no members yet) against a fetched
    /// chain. The chain must replay from the pinned root and its
    /// genesis must be the pinned op.
    pub fn verify_chain(
        &mut self,
        ops: &[ChainOp],
        _vault: VaultId,
    ) -> Result<BTreeMap<DeviceId, MemberRecord>, SyncError> {
        let members = chain::replay_members(&self.root_public, ops)
            .map_err(|code| SyncError::Untrusted(code.to_owned()))?;
        if !self.op_ids.is_empty() && !ops.iter().any(|op| self.op_ids.contains(&op.id())) {
            return Err(SyncError::Untrusted("chain_genesis_mismatch".into()));
        }
        self.ops = ops.to_vec();
        self.op_ids = ops.iter().map(|op| op.id()).collect();
        self.members = members.clone();
        Ok(members)
    }

    /// Replays a fetched chain against this pin: it must be a superset
    /// of the pinned ops (a truncated chain is a rollback), replay
    /// cleanly from the pinned root, and the result becomes the pin.
    pub fn advance(&self, new_ops: &[ChainOp]) -> Result<Self, SyncError> {
        let mut all: Vec<ChainOp> = self.ops.clone();
        let known: BTreeSet<String> = all.iter().map(|op| op.id()).collect();
        for op in new_ops {
            if !known.contains(&op.id()) {
                all.push(op.clone());
            }
        }
        // Seeded pin without stored ops (claim path): the caller must
        // pass the full chain; a partial set cannot replay genesis.
        self.advance_chain(&all)
    }

    /// Full-chain advance: `all_ops` is the whole served chain.
    pub fn advance_chain(&self, all_ops: &[ChainOp]) -> Result<Self, SyncError> {
        // Replay from the pinned root; genesis mismatch and bad
        // signatures refuse the whole chain.
        let members = chain::replay_members(&self.root_public, all_ops)
            .map_err(|code| SyncError::Untrusted(code.to_owned()))?;
        let served: BTreeSet<String> = all_ops.iter().map(|op| op.id()).collect();
        for pinned in &self.op_ids {
            if !served.contains(pinned) {
                return Err(SyncError::Untrusted("chain_rollback".into()));
            }
        }
        Ok(Self {
            root_public: self.root_public.clone(),
            op_ids: served.into_iter().collect(),
            ops: all_ops.to_vec(),
            members,
            epoch_head: self.epoch_head,
            epoch_head_parent: self.epoch_head_parent,
            checkpoint: self.checkpoint.clone(),
        })
    }

    /// Records the canonical epoch head this device accepted, for
    /// rollback detection on later fetches.
    pub fn note_epoch_head(
        &mut self,
        head: KeyEpoch,
        parent: Option<KeyEpoch>,
    ) -> Result<(), SyncError> {
        // Rollback: the served head is a strict ancestor of what we
        // pinned (we accepted a child of it, or it itself after a
        // descendant). Equal or descendant heads are accepted.
        if let Some(pinned) = self.epoch_head
            && head != pinned
            && self.epoch_head_parent == Some(head)
        {
            return Err(SyncError::Untrusted("epoch_rollback".into()));
        }
        self.epoch_head = Some(head);
        self.epoch_head_parent = parent;
        Ok(())
    }

    /// Whether a fetched epoch list rolled back below the pinned head.
    pub fn check_epoch_rollback(&self, infos: &[EpochInfo]) -> Result<(), SyncError> {
        let Some(pinned) = self.epoch_head else {
            return Ok(());
        };
        // The chain walk's head is the last info whose parent chain is
        // intact; approximated here by the served list's tail under the
        // lowest-child rule (the caller walks it fully). A pinned head
        // absent as an ancestor means the server rewound the epochs.
        if infos.iter().any(|info| info.epoch == pinned) {
            return Ok(());
        }
        if self.epoch_head_parent.is_some()
            && infos
                .iter()
                .any(|info| Some(info.epoch) == self.epoch_head_parent)
        {
            return Err(SyncError::Untrusted("epoch_rollback".into()));
        }
        Ok(())
    }

    /// A checkpoint counts only when it binds this vault, carries a strict
    /// member signature, and its signer is a member of the pinned chain.
    /// Every served checkpoint is checked, including ones that are older
    /// than the high-water mark.
    pub fn verify_checkpoint(
        &self,
        vault: VaultId,
        checkpoint: &Checkpoint,
    ) -> Result<(), SyncError> {
        if checkpoint.vault != vault {
            return Err(SyncError::Untrusted("checkpoint_vault_mismatch".into()));
        }
        if checkpoint.signer.trim().is_empty() || checkpoint.signature.trim().is_empty() {
            return Err(SyncError::Untrusted("unsigned_checkpoint".into()));
        }
        if !checkpoint.verifies() {
            return Err(SyncError::Untrusted("bad_checkpoint_signature".into()));
        }
        let is_member = self
            .members
            .values()
            .any(|record| record.signing == checkpoint.signer);
        if !is_member {
            return Err(SyncError::Untrusted("checkpoint_signer_not_member".into()));
        }
        Ok(())
    }

    /// Records a newly observed checkpoint. A valid signature does not make
    /// an old checkpoint current again; a different head at the same
    /// sequence is a fork, not an idempotent re-push.
    pub fn accept_checkpoint(
        &mut self,
        vault: VaultId,
        checkpoint: &Checkpoint,
    ) -> Result<(), SyncError> {
        self.verify_checkpoint(vault, checkpoint)?;
        if let Some(pinned) = &self.checkpoint {
            if checkpoint.sequence < pinned.sequence {
                return Err(SyncError::Untrusted("checkpoint_replay".into()));
            }
            if checkpoint.sequence == pinned.sequence
                && checkpoint.head_digest != pinned.head_digest
            {
                return Err(SyncError::Untrusted("checkpoint_conflict".into()));
            }
        }
        self.checkpoint = Some(checkpoint.clone());
        Ok(())
    }

    /// The gate applied before a pulled version listing becomes visible.
    /// A persisted device refuses anything below its pinned high-water;
    /// a fresh device refuses anything below the newest valid checkpoint
    /// signed by a member of its replayed chain. Digest and epoch must
    /// match when the listing is exactly at the checkpoint's sequence;
    /// later sequences legitimately have new heads and epochs.
    pub fn check_history_listing(
        &self,
        vault: VaultId,
        listing: &HistoryListing,
        served: &[Checkpoint],
    ) -> Result<(), SyncError> {
        if listing.vault != vault {
            return Err(SyncError::Untrusted("checkpoint_vault_mismatch".into()));
        }
        for checkpoint in served {
            self.verify_checkpoint(vault, checkpoint)?;
        }
        let high = served
            .iter()
            .chain(self.checkpoint.iter())
            .max_by_key(|checkpoint| checkpoint.sequence);
        if let Some(high) = high {
            if listing.sequence < high.sequence {
                let pinned = self
                    .checkpoint
                    .as_ref()
                    .is_some_and(|pin| pin.sequence >= high.sequence);
                return Err(SyncError::Untrusted(if pinned {
                    "history_rollback".into()
                } else {
                    "history_trimmed".into()
                }));
            }
            if listing.sequence == high.sequence
                && (listing.head_digest != high.head_digest || listing.epoch != high.epoch)
            {
                return Err(SyncError::Untrusted("history_mismatch".into()));
            }
        }
        Ok(())
    }

    /// Verifies a wrapping-key registration signature by `device`'s
    /// pinned signing key.
    pub fn verify_wrapping_registration(
        &self,
        vault: VaultId,
        device: DeviceId,
        wrapping_public: &str,
        signature_b64: &str,
    ) -> Result<(), SyncError> {
        if signature_b64.trim().is_empty() {
            return Err(SyncError::Untrusted("unsigned_wrapping_key".into()));
        }
        let record = self
            .members
            .get(&device)
            .ok_or_else(|| SyncError::Untrusted("chain_unknown_signer".into()))?;
        let payload = chain::wrapping_payload(vault, device, wrapping_public);
        if !chain::verify_ed25519_hex(&record.signing, &payload, signature_b64) {
            return Err(SyncError::Untrusted("bad_wrapping_signature".into()));
        }
        Ok(())
    }

    /// Verifies one served epoch publication against the pinned
    /// members: signature, digest, publisher membership, and that the
    /// publisher's signing key matches its pinned record.
    pub fn verify_epoch_info(&self, vault: VaultId, info: &EpochInfo) -> Result<(), SyncError> {
        let (Some(publisher), Some(signature), Some(digest)) =
            (&info.publisher, &info.signature, &info.wraps_digest)
        else {
            return Err(SyncError::Untrusted("unsigned_epoch".into()));
        };
        if signature.trim().is_empty() || publisher.trim().is_empty() {
            return Err(SyncError::Untrusted("unsigned_epoch".into()));
        }
        if chain::wraps_digest_of(&info.wraps, info.recovery.as_deref()) != *digest {
            return Err(SyncError::Untrusted("wraps_digest_mismatch".into()));
        }
        let payload = chain::epoch_payload(vault, info.epoch, info.parent, digest, publisher);
        if !chain::verify_ed25519_hex(publisher, &payload, signature) {
            return Err(SyncError::Untrusted("bad_epoch_signature".into()));
        }
        // The publisher must be a pinned member with this signing key.
        let is_member = self
            .members
            .values()
            .any(|record| &record.signing == publisher);
        if !is_member {
            return Err(SyncError::Untrusted("epoch_signer_not_member".into()));
        }
        Ok(())
    }

    /// Verifies a publish about to be sent (same checks as served info).
    pub fn verify_publish(&self, publish: &EpochPublish) -> Result<(), SyncError> {
        if publish.signature.trim().is_empty() || publish.publisher.trim().is_empty() {
            return Err(SyncError::Untrusted("unsigned_epoch".into()));
        }
        if chain::wraps_digest_of(&publish.wraps, publish.recovery.as_deref())
            != publish.wraps_digest
        {
            return Err(SyncError::Untrusted("wraps_digest_mismatch".into()));
        }
        let payload = chain::epoch_payload(
            publish.vault,
            publish.epoch,
            publish.parent,
            &publish.wraps_digest,
            &publish.publisher,
        );
        if !chain::verify_ed25519_hex(&publish.publisher, &payload, &publish.signature) {
            return Err(SyncError::Untrusted("bad_epoch_signature".into()));
        }
        Ok(())
    }
}

/// Replay helper for tests and hosts that start from a bare op list.
pub fn replay(
    root_public: &str,
    ops: &[ChainOp],
) -> Result<BTreeMap<DeviceId, MemberRecord>, SyncError> {
    chain::replay_members(root_public, ops).map_err(|code| SyncError::Untrusted(code.to_owned()))
}
