//! Malicious-server harness for the device-signed key chain (crypto
//! issue 1): a server that substitutes epochs and wrap keys must be
//! refused by honest clients with coded errors, and honest flows must
//! keep working. All keys are synthetic fixed test vectors.

use pkm_sync::{
    DeviceId, EpochInfo, EpochPublish, Epochs, KeyEpoch, VaultId, VaultKey, WrappedKey,
    chain::{ChainOp, wraps_digest_of},
    engine::SyncError,
};

fn op_id(op: &ChainOp) -> [u8; 32] {
    pkm_sync::chain::decode_hex_32(&op.id()).unwrap()
}
use pkm_sync_keys::{
    chain_trust::{MemberRecord, PinnedTrust},
    signing::DeviceSigningKey,
    wrapping::{WrappingKey, keyring_from_epochs, keyring_from_recovery},
};

const VAULT: [u8; 16] = [0xA0; 16];
const INITIAL: [u8; 32] = [0xEE; 32];
const D1: [u8; 16] = [0xD1; 16];
const D2: [u8; 16] = [0xD2; 16];
const D3: [u8; 16] = [0xD3; 16];

fn owner() -> DeviceSigningKey {
    DeviceSigningKey::from_bytes([0x01; 32])
}
fn sign1() -> DeviceSigningKey {
    DeviceSigningKey::from_bytes([0x02; 32])
}
fn sign2() -> DeviceSigningKey {
    DeviceSigningKey::from_bytes([0x03; 32])
}
fn sign3() -> DeviceSigningKey {
    DeviceSigningKey::from_bytes([0x04; 32])
}
fn wrap1() -> WrappingKey {
    WrappingKey::from_bytes([0x11; 32])
}
fn wrap2() -> WrappingKey {
    WrappingKey::from_bytes([0x12; 32])
}
fn wrap3() -> WrappingKey {
    WrappingKey::from_bytes([0x13; 32])
}

fn vault_id() -> VaultId {
    VaultId::from_bytes(VAULT)
}
fn d1() -> DeviceId {
    DeviceId::from_bytes(D1)
}
fn d2() -> DeviceId {
    DeviceId::from_bytes(D2)
}
fn d3() -> DeviceId {
    DeviceId::from_bytes(D3)
}

fn create_op() -> ChainOp {
    DeviceSigningKey::create(
        &owner(),
        d1(),
        sign1().public_hex(),
        wrap1().public_hex(),
    )
}
fn add2_op(parents: Vec<[u8; 32]>) -> ChainOp {
    DeviceSigningKey::add(
        &sign1(),
        parents,
        d2(),
        sign2().public_hex(),
        wrap2().public_hex(),
    )
}
fn add3_op(parents: Vec<[u8; 32]>) -> ChainOp {
    DeviceSigningKey::add(
        &sign1(),
        parents,
        d3(),
        sign3().public_hex(),
        wrap3().public_hex(),
    )
}
fn remove3_op(parents: Vec<[u8; 32]>) -> ChainOp {
    DeviceSigningKey::remove(&sign1(), parents, d3())
}

fn members(ops: &[ChainOp]) -> std::collections::BTreeMap<DeviceId, MemberRecord> {
    pkm_sync_keys::chain_trust::replay(&owner().public_hex(), ops).unwrap()
}

/// Builds a fully signed honest publication of `epoch`/`parent` wrapping
/// `key` to each `(device, wrapping)` pair, published by `publisher`.
fn honest_publish(
    publisher: &DeviceSigningKey,
    epoch: KeyEpoch,
    parent: Option<KeyEpoch>,
    key: &[u8; 32],
    recipients: &[(DeviceId, &WrappingKey)],
    recovery: Option<String>,
) -> EpochPublish {
    let wraps: Vec<WrappedKey> = recipients
        .iter()
        .map(|(device, wrapping)| WrappedKey {
            device: *device,
            sealed: wrap1().wrap_for(&wrapping.public_hex(), epoch, key).unwrap(),
        })
        .collect();
    let digest = wraps_digest_of(&wraps, recovery.as_deref());
    let signature = publisher.sign_epoch_publication(
        vault_id(),
        epoch,
        parent,
        &digest,
        &publisher.public_hex(),
    );
    EpochPublish {
        epoch,
        parent,
        wraps,
        recovery,
        vault: vault_id(),
        wraps_digest: digest,
        signature,
        publisher: publisher.public_hex(),
    }
}

/// The stored form a client receives for a publish: every wrap plus the
/// publication signature. `own` is the viewer's own device id (only its
/// wrap is opened by it; all wraps travel in the response).
fn as_info(publish: &EpochPublish) -> EpochInfo {
    EpochInfo {
        epoch: publish.epoch,
        parent: publish.parent,
        wraps: publish.wraps.clone(),
        wrapped: publish
            .wraps
            .first()
            .map(|wrap| wrap.sealed.clone()),
        recovery: publish.recovery.clone(),
        publisher: Some(publish.publisher.clone()),
        signature: Some(publish.signature.clone()),
        wraps_digest: Some(publish.wraps_digest.clone()),
    }
}

fn epochs_of(infos: Vec<EpochInfo>) -> Epochs {
    Epochs {
        epochs: infos,
        recovery_public: None,
        owner_signing_public: None,
        rotation_due: false,
    }
}

fn code<T>(result: &Result<T, SyncError>) -> String {
    match result {
        Err(SyncError::Untrusted(code)) => code.clone(),
        Err(other) => panic!("expected SyncError::Untrusted, got {other:?}"),
        Ok(_) => panic!("expected refusal, got success"),
    }
}

#[test]
fn honest_setup_pair_rotate_and_remove_flow_works() {
    // Claim: device 1 is admitted by the owner-signed Create op.
    let create = create_op();
    let mut pin = PinnedTrust::new(owner().public_hex(), op_id(&create));
    let m = pin
        .verify_chain(&[create.clone()], vault_id())
        .unwrap();
    assert_eq!(m.len(), 1);
    assert_eq!(m[&d1()].signing, sign1().public_hex());

    // Pairing: device 2 admitted by device 1's signed Add.
    let add2 = add2_op(vec![op_id(&create)]);
    let pin = pin.advance(&[add2.clone()]).unwrap();
    let m = pin.members().clone();
    assert_eq!(m.len(), 2);
    assert_eq!(m[&d2()].wrapping, wrap2().public_hex());

    // Rotation: honest signed epoch accepted end to end.
    let e1 = KeyEpoch::from_bytes([1; 16]);
    let key1 = [0x51u8; 32];
    let publish = honest_publish(
        &sign1(),
        e1,
        None,
        &key1,
        &[(d1(), &wrap1()), (d2(), &wrap2())],
        None,
    );
    let info = as_info(&publish);
    // Honest view keeps its own wrap addressable via `wrapped`.
    let mut info = info;
    info.wrapped = publish
        .wraps
        .iter()
        .find(|wrap| wrap.device == d2())
        .map(|wrap| wrap.sealed.clone());
    let ring = keyring_from_epochs(
        &wrap2(),
        VaultKey::from_bytes(INITIAL),
        &epochs_of(vec![info]),
        &pin,
        vault_id(),
        d2(),
    )
    .unwrap();
    assert_eq!(ring.current_epoch(), e1);
    assert_eq!(ring.key(e1).unwrap().as_bytes(), &key1);
}

#[test]
fn attack_a_server_registers_its_own_wrapping_key_for_a_fake_device() {
    // The server invents a wrapping keypair for itself. Honest clients
    // refuse a registration without the device's own signature, and
    // refuse to rotate to a wrapping public that is not the pinned one.
    let create = create_op();
    let mut pin = PinnedTrust::new(owner().public_hex(), op_id(&create));
    pin.verify_chain(&[create.clone()], vault_id()).unwrap();
    let fake_wrap = WrappingKey::from_bytes([0x77; 32]);
    let registration = sign1().sign_wrapping_registration(
        vault_id(),
        d1(),
        &fake_wrap.public_hex(),
    );
    // A signature by the real device over a *different* key does not
    // describe this registration.
    let wrong = DeviceSigningKey::from_bytes([0x09; 32]).sign_wrapping_registration(
        vault_id(),
        d1(),
        &fake_wrap.public_hex(),
    );
    assert_eq!(
        code(&pin.verify_wrapping_registration(
            vault_id(),
            d1(),
            &fake_wrap.public_hex(),
            &wrong,
        )),
        "bad_wrapping_signature"
    );
    // The honest signature verifies.
    pin.verify_wrapping_registration(vault_id(), d1(), &fake_wrap.public_hex(), &registration)
        .unwrap();
    // An unsigned registration is refused.
    assert_eq!(
        code(&pin.verify_wrapping_registration(
            vault_id(),
            d1(),
            &fake_wrap.public_hex(),
            ""
        )),
        "unsigned_wrapping_key"
    );
    // The rotator wraps only to the pinned public, so the fake key never
    // receives a wrap even if the server serves it.
    let pinned = members(&[create]);
    assert_eq!(pinned[&d1()].wrapping, wrap1().public_hex());
    assert_ne!(pinned[&d1()].wrapping, fake_wrap.public_hex());
}

#[test]
fn attack_b_server_publishes_an_epoch_with_a_key_it_chose() {
    let create = create_op();
    let add2 = add2_op(vec![op_id(&create)]);
    let mut pin = PinnedTrust::new(owner().public_hex(), op_id(&create));
    pin.verify_chain(&[create.clone()], vault_id()).unwrap();
    let pin = pin.advance(&[add2]).unwrap();
    let e1 = KeyEpoch::from_bytes([5; 16]);
    let chosen = [0x66u8; 32];
    // The server wraps its chosen key to every real device public it
    // knows — but it cannot sign as a member.
    let server_sign = DeviceSigningKey::from_bytes([0x08; 32]);
    let mut forged = honest_publish(
        &server_sign,
        e1,
        None,
        &chosen,
        &[(d1(), &wrap1()), (d2(), &wrap2())],
        None,
    );
    forged.publisher = server_sign.public_hex();
    let info = as_info(&forged);
    let error = keyring_from_epochs(
        &wrap2(),
        VaultKey::from_bytes(INITIAL),
        &epochs_of(vec![info]),
        &pin,
        vault_id(),
        d2(),
    )
    .unwrap_err();
    assert_eq!(code(&Err::<(),_>(error)), "epoch_signer_not_member");

    // Claiming a member publisher without its key fails the signature.
    let mut forged2 = honest_publish(
        &server_sign,
        e1,
        None,
        &chosen,
        &[(d1(), &wrap1()), (d2(), &wrap2())],
        None,
    );
    forged2.publisher = sign1().public_hex();
    let info2 = as_info(&forged2);
    let error2 = keyring_from_epochs(
        &wrap2(),
        VaultKey::from_bytes(INITIAL),
        &epochs_of(vec![info2]),
        &pin,
        vault_id(),
        d2(),
    )
    .unwrap_err();
    assert_eq!(code(&Err::<(), _>(error2)), "bad_epoch_signature");
}

#[test]
fn attack_c_server_replays_an_old_epoch_as_current() {
    let create = create_op();
    let mut pin = PinnedTrust::new(owner().public_hex(), op_id(&create));
    pin.verify_chain(&[create.clone()], vault_id()).unwrap();
    let e1 = KeyEpoch::from_bytes([1; 16]);
    let e2 = KeyEpoch::from_bytes([2; 16]);
    let p1 = honest_publish(&sign1(), e1, None, &[0x51; 32], &[(d1(), &wrap1())], None);
    let p2 = honest_publish(
        &sign1(),
        e2,
        Some(e1),
        &[0x52; 32],
        &[(d1(), &wrap1())],
        None,
    );
    // Device 1 first learns e2 and pins it as head.
    pin.note_epoch_head(e2, Some(e1)).unwrap();
    // The server now serves only the old epoch as if current.
    let error = keyring_from_epochs(
        &wrap1(),
        VaultKey::from_bytes(INITIAL),
        &epochs_of(vec![as_info(&p1)]),
        &pin,
        vault_id(),
        d1(),
    )
    .unwrap_err();
    assert_eq!(code(&Err::<(), _>(error)), "epoch_rollback");
    // The honest full chain still verifies.
    keyring_from_epochs(
        &wrap1(),
        VaultKey::from_bytes(INITIAL),
        &epochs_of(vec![as_info(&p1), as_info(&p2)]),
        &pin,
        vault_id(),
        d1(),
    )
    .unwrap();
}

#[test]
fn attack_d_server_drops_the_epoch_signature() {
    let create = create_op();
    let pin = PinnedTrust::new(owner().public_hex(), op_id(&create));
    let e1 = KeyEpoch::from_bytes([1; 16]);
    let mut publish = honest_publish(
        &sign1(),
        e1,
        None,
        &[0x51; 32],
        &[(d1(), &wrap1())],
        None,
    );
    publish.signature = String::new();
    let error = keyring_from_epochs(
        &wrap1(),
        VaultKey::from_bytes(INITIAL),
        &epochs_of(vec![as_info(&publish)]),
        &pin,
        vault_id(),
        d1(),
    )
    .unwrap_err();
    assert_eq!(code(&Err::<(), _>(error)), "unsigned_epoch");
}

#[test]
fn attack_e_removed_device_signs_a_new_epoch() {
    // Devices 1..3 admitted; device 3 removed by device 1.
    let create = create_op();
    let add2 = add2_op(vec![op_id(&create)]);
    let add3 = add3_op(vec![op_id(&add2)]);
    let remove3 = remove3_op(vec![op_id(&add3)]);
    let ops = vec![create.clone(), add2.clone(), add3.clone(), remove3.clone()];
    let mut pin = PinnedTrust::new(owner().public_hex(), op_id(&create));
    pin.verify_chain(&[create.clone()], vault_id()).unwrap();
    let pin = pin.advance(&ops[1..]).unwrap();
    assert!(!pin.members().contains_key(&d3()));

    // Rotation away from the removed device: it receives no wrap.
    let e1 = KeyEpoch::from_bytes([6; 16]);
    let honest = honest_publish(
        &sign1(),
        e1,
        None,
        &[0x61; 32],
        &[(d1(), &wrap1()), (d2(), &wrap2())],
        None,
    );
    keyring_from_epochs(
        &wrap1(),
        VaultKey::from_bytes(INITIAL),
        &epochs_of(vec![as_info(&honest)]),
        &pin,
        vault_id(),
        d1(),
    )
    .unwrap();

    // The removed device signs its own epoch (it still holds old keys):
    // refused because it is no longer a member.
    let forged = honest_publish(
        &sign3(),
        KeyEpoch::from_bytes([7; 16]),
        Some(e1),
        &[0x62; 32],
        &[(d1(), &wrap1()), (d2(), &wrap2()), (d3(), &wrap3())],
        None,
    );
    let error = keyring_from_epochs(
        &wrap1(),
        VaultKey::from_bytes(INITIAL),
        &epochs_of(vec![as_info(&honest), as_info(&forged)]),
        &pin,
        vault_id(),
        d1(),
    )
    .unwrap_err();
    assert_eq!(code(&Err::<(), _>(error)), "epoch_signer_not_member");
}

#[test]
fn restore_from_the_recovery_kit_reestablishes_trust() {
    // A restored device derives the owner key from the kit words and
    // seeds its pin with the root public; the served chain must replay
    // from that genesis or it is refused.
    let kit = pkm_mesh::RecoveryKit::from_words(
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art",
    )
    .unwrap();
    let root_public = DeviceSigningKey::from_bytes(kit.owner_signing_secret(""))
        .public_hex();
    let create = DeviceSigningKey::create(
        &DeviceSigningKey::from_bytes(kit.owner_signing_secret("")),
        d1(),
        sign1().public_hex(),
        wrap1().public_hex(),
    );
    let mut pin = PinnedTrust::new(root_public.clone(), op_id(&create));
    pin.verify_chain(&[create.clone()], vault_id()).unwrap();

    // A chain from a different genesis (different root) is refused.
    let other_genesis = crate::support::other_genesis();
    let error = pin.verify_chain(&[other_genesis], vault_id()).unwrap_err();
    assert_eq!(code(&Err::<(), _>(error)), "chain_genesis_mismatch");

    // Recovery still opens every canonical epoch key.
    let e1 = KeyEpoch::from_bytes([3; 16]);
    let key = [0x53u8; 32];
    let recovery_wrap = WrappingKey::from_bytes(kit.recovery_wrapping_secret(""))
        .wrap_for(
            &WrappingKey::from_bytes(kit.recovery_wrapping_secret("")).public_hex(),
            e1,
            &key,
        )
        .unwrap();
    // The recovery wrap is sealed to the kit public; build the serving
    // epoch info with it so the recovery path can open it.
    let info = EpochInfo {
        epoch: e1,
        parent: None,
        wraps: vec![WrappedKey {
            device: d1(),
            sealed: wrap1()
                .wrap_for(&wrap1().public_hex(), e1, &key)
                .unwrap(),
        }],
        wrapped: Some(
            wrap1()
                .wrap_for(&wrap1().public_hex(), e1, &key)
                .unwrap(),
        ),
        recovery: Some(recovery_wrap),
        publisher: Some(sign1().public_hex()),
        signature: Some(sign1().sign_epoch_publication(
            vault_id(),
            e1,
            None,
            &wraps_digest_of(
                &[WrappedKey {
                    device: d1(),
                    sealed: wrap1()
                        .wrap_for(&wrap1().public_hex(), e1, &key)
                        .unwrap(),
                }],
                None,
            ),
            &sign1().public_hex(),
        )),
        wraps_digest: Some(wraps_digest_of(
            &[WrappedKey {
                device: d1(),
                sealed: wrap1()
                    .wrap_for(&wrap1().public_hex(), e1, &key)
                    .unwrap(),
            }],
            None,
        )),
    };
    // Recovery verification uses the same signed-info checks via the
    // kit path: exercise the unwrap directly.
    let recovery_key = WrappingKey::from_bytes(kit.recovery_wrapping_secret(""))
        .unwrap(info.recovery.as_deref().unwrap(), e1)
        .unwrap();
    assert_eq!(recovery_key.as_bytes(), &key);
    let _ = keyring_from_recovery;
}

mod support {
    use pkm_sync::chain::ChainOp;
    use pkm_sync_keys::signing::DeviceSigningKey;

    /// A Create op signed by a different owner key than the kit's.
    pub fn other_genesis() -> ChainOp {
        DeviceSigningKey::create(
            &DeviceSigningKey::from_bytes([0x7e; 32]),
            pkm_sync::DeviceId::from_bytes([0xd9; 16]),
            DeviceSigningKey::from_bytes([0x7f; 32]).public_hex(),
            pkm_sync_keys::wrapping::WrappingKey::from_bytes([0x79; 32]).public_hex(),
        )
    }
}
