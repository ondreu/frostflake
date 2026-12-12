//! The host-side half of CMR-03: a pinned trust plus the device's signing
//! key, adaptating the primitives in `chain_trust` to the engine's
//! `HistoryGuard`. Native, web and server-mode hosts all use this one type.

use pkm_sync::{
    Checkpoint, HistoryListing, KeyEpoch, VaultId,
    engine::{HistoryGuard, SyncError},
};

use crate::{chain_trust::PinnedTrust, signing::DeviceSigningKey};

/// The device's history authority: what it pins, and the key it signs new
/// checkpoints with. Kept by value-free borrows so the host can persist the
/// pin in its own state store after a round.
pub struct DeviceHistory<'a> {
    trust: &'a PinnedTrust,
    signing: Option<&'a DeviceSigningKey>,
}

impl<'a> DeviceHistory<'a> {
    pub fn new(trust: &'a PinnedTrust, signing: Option<&'a DeviceSigningKey>) -> Self {
        Self { trust, signing }
    }

    pub fn trust(&self) -> &'a PinnedTrust {
        self.trust
    }
}

impl HistoryGuard for DeviceHistory<'_> {
    fn check_served(
        &self,
        vault: VaultId,
        pin: Option<&Checkpoint>,
        served: &[Checkpoint],
    ) -> Result<(), SyncError> {
        for checkpoint in served {
            self.trust.verify_checkpoint(vault, checkpoint)?;
            // Only a checkpoint from this device's signer can be a replay
            // of its own high-water mark: other members legitimately keep
            // publishing their own (older) last-known checkpoints.
            if let Some(pinned) = pin {
                if checkpoint.signer == pinned.signer && checkpoint.sequence < pinned.sequence {
                    return Err(SyncError::Untrusted("checkpoint_replay".into()));
                }
                // Sequence is global: a different head at the same
                // sequence is a fork whoever signed it.
                if checkpoint.sequence == pinned.sequence
                    && (checkpoint.head_digest != pinned.head_digest
                        || checkpoint.epoch != pinned.epoch)
                {
                    return Err(SyncError::Untrusted("checkpoint_conflict".into()));
                }
            }
        }
        Ok(())
    }

    fn check_listing(
        &self,
        vault: VaultId,
        listing: &HistoryListing,
        served: &[Checkpoint],
        pin: Option<&Checkpoint>,
    ) -> Result<(), SyncError> {
        let mut trust = self.trust.clone();
        trust.checkpoint = pin.cloned();
        trust.check_history_listing(vault, listing, served)
    }

    fn sign(
        &self,
        vault: VaultId,
        sequence: u64,
        head_digest: &str,
        epoch: KeyEpoch,
    ) -> Option<Checkpoint> {
        // Web sessions and unchained devices have a signing key but no
        // pinned member record: they must not attest history they cannot
        // verify, and the server would refuse their checkpoint anyway.
        let is_member = self.signing.is_some_and(|key| {
            self.trust
                .members()
                .values()
                .any(|record| record.signing == key.public_hex())
        });
        if !is_member {
            return None;
        }
        self.signing
            .map(|key| key.sign_checkpoint(vault, sequence, head_digest, epoch))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pkm_sync::{DeviceId, VaultId, engine::NoGuard};

    fn vault() -> VaultId {
        VaultId::from_bytes([7; 16])
    }
    fn owner() -> DeviceSigningKey {
        DeviceSigningKey::from_bytes([0x21; 32])
    }
    fn member() -> DeviceSigningKey {
        DeviceSigningKey::from_bytes([0x31; 32])
    }
    fn member_id() -> DeviceId {
        DeviceId::from_bytes([0xD1; 16])
    }
    fn trust() -> PinnedTrust {
        let genesis = owner().sign_create(
            &owner().public_hex(),
            member_id(),
            &member().public_hex(),
            &format!("{:064x}", 0xA1u32),
        );
        let mut trust = PinnedTrust::new_from_root(owner().public_hex());
        trust
            .verify_chain(std::slice::from_ref(&genesis), vault())
            .unwrap();
        trust
    }
    fn checkpoint(key: &DeviceSigningKey, sequence: u64) -> Checkpoint {
        key.sign_checkpoint(
            vault(),
            sequence,
            &format!("{sequence:064x}"),
            KeyEpoch::from_bytes([3; 16]),
        )
    }
    fn listing(sequence: u64, digest: &str) -> HistoryListing {
        HistoryListing {
            vault: vault(),
            sequence,
            head_digest: digest.into(),
            epoch: KeyEpoch::from_bytes([3; 16]),
        }
    }

    #[test]
    fn a_same_signer_replay_is_refused_but_another_members_older_checkpoint_is_not() {
        let pin = checkpoint(&member(), 10);
        let trust = trust();
        let signer = member();
        let guard = DeviceHistory::new(&trust, Some(&signer));
        let replay = checkpoint(&member(), 9);
        assert_eq!(
            guard.check_served(vault(), Some(&pin), std::slice::from_ref(&replay)),
            Err(SyncError::Untrusted("checkpoint_replay".into()))
        );
        // A second member's last checkpoint can be older without being a
        // replay: the server keeps one per signer.
        let other = DeviceSigningKey::from_bytes([0x32; 32]).sign_checkpoint(
            vault(),
            8,
            &format!("{:064x}", 8),
            KeyEpoch::from_bytes([3; 16]),
        );
        // The second member is not pinned, so membership refuses it here;
        // the point is that the refusal is membership, not replay.
        assert_eq!(
            guard.check_served(vault(), Some(&pin), std::slice::from_ref(&other)),
            Err(SyncError::Untrusted("checkpoint_signer_not_member".into()))
        );
        assert!(
            NoGuard
                .check_served(vault(), Some(&pin), std::slice::from_ref(&replay))
                .is_ok()
        );
    }

    #[test]
    fn an_unchained_device_does_not_attest_history() {
        let trust = PinnedTrust::new_from_root(owner().public_hex());
        let signer = member();
        let guard = DeviceHistory::new(&trust, Some(&signer));
        assert!(
            guard
                .sign(
                    vault(),
                    3,
                    &format!("{:064x}", 3),
                    KeyEpoch::from_bytes([3; 16])
                )
                .is_none()
        );
    }

    #[test]
    fn a_listing_below_the_signed_high_water_is_refused() {
        let trust = trust();
        let signer = member();
        let guard = DeviceHistory::new(&trust, Some(&signer));
        let high = checkpoint(&signer, 10);
        let older = listing(9, &format!("{:064x}", 9));
        assert_eq!(
            guard.check_listing(vault(), &older, std::slice::from_ref(&high), None),
            Err(SyncError::Untrusted("history_trimmed".into()))
        );
        assert!(
            guard
                .check_listing(
                    vault(),
                    &listing(10, &high.head_digest),
                    std::slice::from_ref(&high),
                    None,
                )
                .is_ok()
        );
    }
}
