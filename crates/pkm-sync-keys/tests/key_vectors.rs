//! Known-answer vectors for every key derivation and sealed format in
//! `pkm-sync-keys` (task item 2). Fixed synthetic inputs, expected
//! outputs pinned byte for byte: any accidental change to a label, a
//! hash input order, an AAD layout or a framing byte fails a test
//! here instead of silently changing what devices can read.
//!
//! The wrap vector pins what the code does today (plain SHA-256 of
//! `label || shared || eph_pub || recipient || epoch`, docs/crypto.md
//! section 4.3), not what `docs/sync.md` says (HKDF-SHA-256). Section
//! 7 item 6 records that mismatch; the vector must change only when
//! the format deliberately changes.

use pkm_sync::{DeviceId, EpochInfo, Epochs, KeyEpoch, VaultId, VaultKey, WrappedKey};
use pkm_sync_keys::chain_trust::PinnedTrust;
use pkm_sync_keys::signing::DeviceSigningKey;
use pkm_sync_keys::wrapping::{WrappingKey, keyring_from_epochs, wraps_for_new_device};

const VAULT: [u8; 16] = [0xA0; 16];
const DEVICE: [u8; 16] = [0xD1; 16];

fn signer() -> DeviceSigningKey {
    DeviceSigningKey::from_bytes([0x02; 32])
}
fn owner() -> DeviceSigningKey {
    DeviceSigningKey::from_bytes([0x01; 32])
}

/// A pinned trust admitting the one test device, from a genesis op.
fn trust(wrapping_public: &str) -> PinnedTrust {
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

/// Wraps `key` for the test device and signs the publication, as the
/// server would serve it.
fn signed_info(
    epoch: KeyEpoch,
    parent: Option<KeyEpoch>,
    sealed: String,
    device_id: DeviceId,
) -> EpochInfo {
    let wraps = vec![WrappedKey {
        device: device_id,
        sealed: sealed.clone(),
    }];
    let digest = pkm_sync::chain::wraps_digest_of(&wraps, None);
    EpochInfo {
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
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

const RECIPIENT_SECRET: [u8; 32] = [0x11; 32];
const EPHEMERAL_SECRET: [u8; 32] = [0x22; 32];
const NONCE: [u8; 24] = [0x33; 24];
const EPOCH_KEY: [u8; 32] = [0x44; 32];

#[test]
fn the_epoch_wrap_key_is_plain_sha256_not_hkdf() {
    // derive_key is private; its output is observable through the
    // deterministic wrap below (the ciphertext only decrypts under
    // exactly that key). The pinned sealed string therefore pins the
    // SHA-256 construction, the AAD shape and the framing together.
    let recipient = WrappingKey::from_bytes(RECIPIENT_SECRET);
    let epoch = KeyEpoch::from_bytes([7; 16]);
    let sealed = recipient
        .wrap_with_ephemeral_for_test(
            &recipient.public_hex(),
            epoch,
            &EPOCH_KEY,
            EPHEMERAL_SECRET,
            NONCE,
        )
        .unwrap();
    // PINNED-WRAP: filled from the first run against unmodified code.
    assert_eq!(
        sealed,
        "D6poTtKIZ7l/Smot7l34zpdOdrcBjj8iocTPJnhXDyAzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMsyrTfD99f9H35OwdSrugnM0Nnu6Rt62Lt70sqlm2yepkOMdSWcoXNFO70LH2JqwE="
    );
    // And it opens only for the recipient under that epoch.
    assert_eq!(
        recipient.unwrap(&sealed, epoch).unwrap().as_bytes(),
        &EPOCH_KEY
    );
    assert!(recipient.unwrap(&sealed, KeyEpoch::INITIAL).is_err());
}

#[test]
fn a_wrap_for_another_device_does_not_open() {
    let recipient = WrappingKey::from_bytes(RECIPIENT_SECRET);
    let other = WrappingKey::from_bytes([0x99; 32]);
    let epoch = KeyEpoch::from_bytes([7; 16]);
    let sealed = recipient
        .wrap_with_ephemeral_for_test(
            &recipient.public_hex(),
            epoch,
            &EPOCH_KEY,
            EPHEMERAL_SECRET,
            NONCE,
        )
        .unwrap();
    assert!(other.unwrap(&sealed, epoch).is_err());
}

#[test]
fn the_recovery_wrap_opens_with_the_kit_derived_secret() {
    // Fixed kit (the public test words) -> fixed recovery wrapping
    // secret -> fixed public half. The wrap below is made to that
    // public half with a fixed ephemeral, and must open with the
    // secret derived through pkm-mesh's RecoveryKit.
    let kit = pkm_mesh::RecoveryKit::from_words(
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art",
    )
    .unwrap();
    assert_eq!(
        hex(&kit.recovery_wrapping_secret("")),
        "c19ee76eb010b956be78dcbd1a84a50bd91995b7cce91213bf7405620066e171"
    );
    assert_eq!(
        kit.recovery_public(""),
        "b4e3f88b409ba170b44d1edfec2a08b778c47043f9f971dd0a3ea85d02d40001"
    );
    let recovery = WrappingKey::from_bytes(kit.recovery_wrapping_secret(""));
    let epoch = KeyEpoch::from_bytes([9; 16]);
    let sealed = recovery
        .wrap_with_ephemeral_for_test(
            &recovery.public_hex(),
            epoch,
            &EPOCH_KEY,
            EPHEMERAL_SECRET,
            NONCE,
        )
        .unwrap();
    // PINNED-RECOVERY-WRAP: same pinning discipline as above.
    assert_eq!(
        sealed,
        "D6poTtKIZ7l/Smot7l34zpdOdrcBjj8iocTPJnhXDyAzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzPUXcTByb0emDC0K3xc8VOALFhrcv546bfRpzMwBcvY9fHcvpRjdp0NQ+HliMx5HLE="
    );
    assert_eq!(
        recovery.unwrap(&sealed, epoch).unwrap().as_bytes(),
        &EPOCH_KEY
    );
}

#[test]
fn epoch_numbers_increase_along_a_canonical_chain() {
    // Task item 4 (epochs): following `parent` links from the initial
    // epoch, every step names a parent listed earlier, no epoch
    // repeats, and `keyring_from_epochs` makes the LAST wrapped entry
    // current. An old wrap presented as a later epoch (same sealed
    // bytes, wrong epoch id) must fail the AEAD, because the epoch is
    // bound into both the wrap key and the AAD.
    let device = WrappingKey::from_bytes(RECIPIENT_SECRET);
    let initial = VaultKey::from_bytes([0xEE; 32]);
    let e1 = KeyEpoch::from_bytes([1; 16]);
    let e2 = KeyEpoch::from_bytes([2; 16]);
    let k1 = [0x51u8; 32];
    let k2 = [0x52u8; 32];
    let w1 = device
        .wrap_with_ephemeral_for_test(&device.public_hex(), e1, &k1, EPHEMERAL_SECRET, NONCE)
        .unwrap();
    let w2 = device
        .wrap_with_ephemeral_for_test(&device.public_hex(), e2, &k2, [0x23; 32], [0x34; 24])
        .unwrap();
    // Old wrap under the new epoch id: refused.
    assert!(device.unwrap(&w1, e2).is_err());
    assert!(device.unwrap(&w2, e1).is_err());

    let did = DeviceId::from_bytes(DEVICE);
    let epochs = Epochs {
        epochs: vec![
            signed_info(e1, None, w1.clone(), did),
            signed_info(e2, Some(e1), w2.clone(), did),
        ],
        owner_signing_public: None,
        recovery_public: None,
        owner_signing_public: None,
        rotation_due: false,
    };
    let pin = trust(&device.public_hex());
    let ring = keyring_from_epochs(
        &device,
        initial,
        &epochs,
        &pin,
        VaultId::from_bytes(VAULT),
        did,
    )
    .unwrap();
    assert_eq!(ring.current_epoch(), e2);
    assert_eq!(ring.get(e1).unwrap().as_bytes(), &k1);
    assert_eq!(ring.get(e2).unwrap().as_bytes(), &k2);

    // The same chain presented in reverse server order: current is
    // still the last wrapped entry in list order (documented trust in
    // the server order, crypto.md section 4.3) -- pinned so a change
    // to chain-walking is a deliberate, reviewed change.
    let reversed = Epochs {
        epochs: vec![
            signed_info(e2, Some(e1), w2, did),
            signed_info(e1, None, w1, did),
        ],
        owner_signing_public: None,
        recovery_public: None,
        owner_signing_public: None,
        rotation_due: false,
    };
    let ring = keyring_from_epochs(
        &device,
        VaultKey::from_bytes([0xEE; 32]),
        &reversed,
        &pin,
        VaultId::from_bytes(VAULT),
        did,
    )
    .unwrap();
    // The chain walk follows parent links (lowest child wins), so
    // presentation order no longer decides the current epoch: the
    // signed chain head is e2 either way (docs 4.9).
    assert_eq!(ring.current_epoch(), e2);
}

#[test]
fn wraps_for_a_new_device_cover_every_canonical_epoch() {
    let device = WrappingKey::from_bytes(RECIPIENT_SECRET);
    let newcomer = WrappingKey::from_bytes([0x55; 32]);
    let e1 = KeyEpoch::from_bytes([1; 16]);
    let w1 = device
        .wrap_with_ephemeral_for_test(
            &device.public_hex(),
            e1,
            &[0x51; 32],
            EPHEMERAL_SECRET,
            NONCE,
        )
        .unwrap();
    let epochs = Epochs {
        epochs: vec![EpochInfo {
            epoch: e1,
            parent: None,
            wraps: Vec::new(),
            wrapped: Some(w1),
            recovery: None,
            publisher: None,
            signature: None,
            wraps_digest: None,
        }],
        recovery_public: None,
        owner_signing_public: None,
        rotation_due: false,
    };
    let wraps = wraps_for_new_device(&device, &epochs, &newcomer.public_hex()).unwrap();
    assert_eq!(wraps.len(), 1);
    assert_eq!(wraps[0].0, e1.to_string());
    assert_eq!(
        newcomer.unwrap(&wraps[0].1, e1).unwrap().as_bytes(),
        &[0x51; 32]
    );
    // An epoch this device has no wrap for is an error, never a skip.
    let incomplete = Epochs {
        epochs: vec![
            epochs.epochs[0].clone(),
            EpochInfo {
                epoch: KeyEpoch::from_bytes([2; 16]),
                parent: Some(e1),
                wraps: Vec::new(),
                wrapped: None,
                recovery: None,
                publisher: None,
                signature: None,
                wraps_digest: None,
            },
        ],
        owner_signing_public: None,
        recovery_public: None,
        rotation_due: false,
    };
    assert!(wraps_for_new_device(&device, &incomplete, &newcomer.public_hex()).is_err());
}
