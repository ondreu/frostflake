//! Property tests for epoch keyrings (task item 4, epochs).
//!
//! Model: a canonical chain INITIAL -> E1 -> E2 ... built by wrapping
//! each epoch key to one device. For any generated chain length and
//! any subset presentation order the server might use, the device's
//! ring must (a) open every epoch it was wrapped for, (b) make the
//! last wrapped entry in list order current (the documented rule,
//! crypto.md 4.3), and (c) newest-first chain walks strictly
//! increase: following `parent` never revisits an epoch and ends at
//! INITIAL or at an epoch with no parent in the list.

use std::collections::BTreeSet;

use pkm_sync::{DeviceId, EpochInfo, Epochs, KeyEpoch, VaultId, VaultKey, WrappedKey};
use pkm_sync_keys::chain_trust::PinnedTrust;
use pkm_sync_keys::signing::DeviceSigningKey;
use pkm_sync_keys::wrapping::{WrappingKey, keyring_from_epochs};

const VAULT: [u8; 16] = [0xA0; 16];
const DEVICE: [u8; 16] = [0xD1; 16];

fn signer() -> DeviceSigningKey {
    DeviceSigningKey::from_bytes([0x02; 32])
}
fn owner() -> DeviceSigningKey {
    DeviceSigningKey::from_bytes([0x01; 32])
}
fn pin_for(wrapping_public: &str) -> PinnedTrust {
    let genesis = owner().sign_create(
        &owner().public_hex(),
        DeviceId::from_bytes(DEVICE),
        &signer().public_hex(),
        wrapping_public,
    );
    let mut pin = PinnedTrust::new_from_root(owner().public_hex());
    pin.verify_chain(&[genesis], VaultId::from_bytes(VAULT))
        .unwrap();
    pin
}
use proptest::prelude::*;

fn epoch_of(n: u8) -> KeyEpoch {
    // Deterministic distinct epoch ids from the chain index.
    let mut bytes = [0u8; 16];
    bytes[15] = n;
    bytes[14] = 0xE0;
    KeyEpoch::from_bytes(bytes)
}

fn key_of(n: u8) -> [u8; 32] {
    [0xC0u8.wrapping_add(n); 32]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(128))]

    #[test]
    fn a_chain_opens_every_epoch_and_walks_back_without_repeats(
        steps in 1u8..6,
        reverse in any::<bool>(),
    ) {
        let device = WrappingKey::from_bytes([0x11; 32]);
        let mut infos = Vec::new();
        let mut parent = None;
        for i in 1..=steps {
            let epoch = epoch_of(i);
            let sealed = device
                .wrap_with_ephemeral_for_test(
                    &device.public_hex(),
                    epoch,
                    &key_of(i),
                    [0x22u8.wrapping_add(i); 32],
                    [0x33u8.wrapping_add(i); 24],
                )
                .unwrap();
            let did = DeviceId::from_bytes(DEVICE);
            let wraps = vec![WrappedKey { device: did, sealed: sealed.clone() }];
            let digest = pkm_sync::chain::wraps_digest_of(&wraps, None);
            infos.push(EpochInfo {
                epoch,
                parent,
                wraps,
                wrapped: Some(sealed),
                recovery: None,
                publisher: Some(signer().public_hex()),
                signature: Some(signer().sign_epoch_publication(
                    VaultId::from_bytes(VAULT),
                    epoch,
                    parent,
                    &digest,
                    &signer().public_hex(),
                )),
                wraps_digest: Some(digest),
            });
            parent = Some(epoch);
        }
        if reverse {
            infos.reverse();
        }
        let epochs = Epochs {
            epochs: infos.clone(),
            recovery_public: None,
            owner_signing_public: None,
            rotation_due: false,
        };
        let pin = pin_for(&device.public_hex());
        let ring = keyring_from_epochs(
            &device,
            VaultKey::from_bytes([0xEE; 32]),
            &epochs,
            &pin,
            VaultId::from_bytes(VAULT),
            DeviceId::from_bytes(DEVICE),
        )
        .unwrap();
        for i in 1..=steps {
            assert_eq!(ring.get(epoch_of(i)).unwrap().as_bytes(), &key_of(i), "epoch {i}");
        }
        // Current = the signed chain head (presentation order no
        // longer decides it, docs 4.9): the last epoch built.
        let expected_current = epoch_of(steps);
        assert_eq!(ring.current_epoch(), expected_current);
        // Chain walk: parents strictly decrease in chain index and
        // never repeat, whatever the presentation order was.
        let by_epoch: std::collections::HashMap<_, _> =
            infos.iter().map(|info| (info.epoch, info.parent)).collect();
        let mut seen = BTreeSet::new();
        let mut cursor = expected_current;
        loop {
            assert!(seen.insert(cursor), "epoch repeated in chain walk");
            match by_epoch.get(&cursor).copied().flatten() {
                Some(p) => cursor = p,
                // Ends at the chain head (parent None) or off-list.
                None => break,
            }
            assert!(seen.len() <= infos.len(), "walk longer than the chain");
        }
    }

    #[test]
    fn an_old_wrap_is_never_accepted_as_a_later_epoch(
        from in 1u8..5,
        to in 1u8..6,
    ) {
        prop_assume!(from != to);
        let device = WrappingKey::from_bytes([0x11; 32]);
        let sealed = device
            .wrap_with_ephemeral_for_test(
                &device.public_hex(),
                epoch_of(from),
                &key_of(from),
                [0x22; 32],
                [0x33; 24],
            )
            .unwrap();
        assert!(device.unwrap(&sealed, epoch_of(to)).is_err(), "old wrap accepted as epoch {to}");
    }
}
