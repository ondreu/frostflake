//! Malicious-server harness for the device-signed history checkpoint
//! (crypto issue 18 / CMR-03). A server that serves an older listing, a
//! trimmed listing, a superseded checkpoint, or a checkpoint signed by a
//! removed device must be refused with a typed error, while honest
//! push/pull/add/restore flows keep working. All keys and heads are
//! synthetic fixed test vectors; no real secret is used here.

use pkm_mesh::RecoveryKit;
use pkm_sync::{
    Content, DeviceId, FileId, Heads, KeyEpoch, Sequenced, VaultId, Version, VersionId,
    chain::{ChainOp, Checkpoint, HistoryListing, heads_digest_of},
    engine::SyncError,
};
use pkm_sync_keys::{chain_trust::PinnedTrust, signing::DeviceSigningKey};

const VAULT: [u8; 16] = [0xA0; 16];
const D1: [u8; 16] = [0xD1; 16];
const D2: [u8; 16] = [0xD2; 16];
const D3: [u8; 16] = [0xD3; 16];
const KIT: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";
const EPOCH: [u8; 16] = [0x07; 16];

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
fn epoch() -> KeyEpoch {
    KeyEpoch::from_bytes(EPOCH)
}
fn op_id(op: &ChainOp) -> [u8; 32] {
    pkm_sync::chain::decode_hex_32(&op.id()).unwrap()
}

fn create_op() -> ChainOp {
    DeviceSigningKey::create(&owner(), d1(), sign1().public_hex(), "11".repeat(32))
}
fn add2_op(parents: Vec<[u8; 32]>) -> ChainOp {
    DeviceSigningKey::add(
        &sign1(),
        parents,
        d2(),
        sign2().public_hex(),
        "12".repeat(32),
    )
}
fn add3_op(parents: Vec<[u8; 32]>) -> ChainOp {
    DeviceSigningKey::add(
        &sign1(),
        parents,
        d3(),
        sign3().public_hex(),
        "13".repeat(32),
    )
}
fn remove3_op(parents: Vec<[u8; 32]>) -> ChainOp {
    DeviceSigningKey::remove(&sign1(), parents, d3())
}

/// A persistent or freshly seeded device whose chain has been replayed
/// from the owner root. No checkpoint has been accepted yet.
fn pin() -> PinnedTrust {
    let create = create_op();
    let mut trust = PinnedTrust::new(owner().public_hex(), op_id(&create));
    trust
        .verify_chain(std::slice::from_ref(&create), vault_id())
        .unwrap();
    trust
}

fn heads(sequence: u64, ids: &[[u8; 16]]) -> Heads {
    Heads {
        sequence,
        more: false,
        heads: ids
            .iter()
            .enumerate()
            .map(|(index, id)| Sequenced {
                seq: sequence.saturating_sub(index as u64),
                file_created: sequence.saturating_sub(index as u64),
                version: Version {
                    version_id: VersionId::from_bytes(*id),
                    file_id: FileId::from_bytes(*id),
                    key_epoch: epoch(),
                    parent: None,
                    group: None,
                    content: Content::Chunks { blobs: Vec::new() },
                    metadata: "sealed".to_owned(),
                },
                source: None,
            })
            .collect(),
    }
}

fn listing(sequence: u64, ids: &[[u8; 16]]) -> HistoryListing {
    let served = heads(sequence, ids);
    HistoryListing {
        vault: vault_id(),
        sequence: served.sequence,
        head_digest: heads_digest_of(vault_id(), &served),
        epoch: epoch(),
    }
}

fn checkpoint(signer: &DeviceSigningKey, sequence: u64, ids: &[[u8; 16]]) -> Checkpoint {
    let claim = listing(sequence, ids);
    signer.sign_checkpoint(vault_id(), claim.sequence, &claim.head_digest, claim.epoch)
}

fn code<T>(result: &Result<T, SyncError>) -> String {
    match result {
        Err(SyncError::Untrusted(code)) => code.clone(),
        Err(other) => panic!("expected SyncError::Untrusted, got {other:?}"),
        Ok(_) => panic!("expected refusal, got success"),
    }
}

#[test]
fn attack_a_server_rolls_back_to_an_older_consistent_snapshot() {
    let full = [[0x31u8; 16], [0x32u8; 16]];
    let trimmed = [[0x31u8; 16]];
    let mut trust = pin();
    // The persistent device accepted a push at sequence 10 and pinned the
    // member's signed checkpoint.
    trust
        .accept_checkpoint(vault_id(), &checkpoint(&sign1(), 10, &full))
        .unwrap();

    // The older snapshot is internally consistent: its digest is exactly
    // what the served heads hash to. Consistency alone must not be enough.
    let older = listing(8, &trimmed);
    assert_eq!(
        older.head_digest,
        heads_digest_of(vault_id(), &heads(8, &trimmed))
    );
    let error = trust
        .check_history_listing(vault_id(), &older, &[])
        .unwrap_err();
    assert_eq!(code(&Err::<(), _>(error)), "history_rollback");

    // The honest listing at the pinned sequence still verifies.
    trust
        .check_history_listing(vault_id(), &listing(10, &full), &[])
        .unwrap();
}

#[test]
fn attack_b_server_trims_history_for_a_fresh_device() {
    let full = [[0x41u8; 16], [0x42u8; 16], [0x43u8; 16]];
    let trimmed = [[0x41u8; 16]];
    let trust = pin(); // fresh: chain pinned, no checkpoint seen
    let served = vec![checkpoint(&sign1(), 12, &full)];

    // Same sequence, fewer heads: the digest cannot match the checkpoint.
    let trimmed_heads = listing(12, &trimmed);
    let error = trust
        .check_history_listing(vault_id(), &trimmed_heads, &served)
        .unwrap_err();
    assert_eq!(code(&Err::<(), _>(error)), "history_mismatch");

    // Fewer versions overall: the listing predates the newest member
    // checkpoint, so a new device must not accept it.
    let older = listing(9, &trimmed);
    let error = trust
        .check_history_listing(vault_id(), &older, &served)
        .unwrap_err();
    assert_eq!(code(&Err::<(), _>(error)), "history_trimmed");

    // The complete listing at or above the checkpoint is accepted.
    trust
        .check_history_listing(vault_id(), &listing(12, &full), &served)
        .unwrap();
    trust
        .check_history_listing(vault_id(), &listing(13, &full), &served)
        .unwrap();
}

#[test]
fn attack_c_server_replays_a_superseded_checkpoint() {
    let five = [[0x51u8; 16]];
    let nine = [[0x59u8; 16], [0x5A; 16]];
    let fork = [[0x5Bu8; 16], [0x5C; 16]];
    let old = checkpoint(&sign1(), 5, &five);
    let current = checkpoint(&sign1(), 9, &nine);
    let mut trust = pin();
    trust.accept_checkpoint(vault_id(), &current).unwrap();

    // A valid signature by a current member does not make an old
    // checkpoint current again.
    let error = trust.accept_checkpoint(vault_id(), &old).unwrap_err();
    assert_eq!(code(&Err::<(), _>(error)), "checkpoint_replay");

    // Same high-water, different history: a fork is a conflict, not an
    // idempotent re-push.
    let forked = checkpoint(&sign1(), 9, &fork);
    let error = trust.accept_checkpoint(vault_id(), &forked).unwrap_err();
    assert_eq!(code(&Err::<(), _>(error)), "checkpoint_conflict");

    // An exact re-push at the high-water is harmless, and a served old
    // checkpoint cannot lower what the device has already accepted.
    trust.accept_checkpoint(vault_id(), &current).unwrap();
    trust
        .check_history_listing(vault_id(), &listing(9, &nine), &[old])
        .unwrap();
    assert_eq!(trust.checkpoint.as_ref().unwrap().sequence, 9);
}

#[test]
fn attack_d_checkpoint_from_a_removed_device_is_refused() {
    let heads = [[0x61u8; 16], [0x62u8; 16]];
    let create = create_op();
    let add2 = add2_op(vec![op_id(&create)]);
    let add3 = add3_op(vec![op_id(&add2)]);
    let remove3 = remove3_op(vec![op_id(&add3)]);
    let ops = [create.clone(), add2, add3, remove3];
    let mut trust = PinnedTrust::new(owner().public_hex(), op_id(&create));
    trust.verify_chain(&ops, vault_id()).unwrap();
    assert!(!trust.members().contains_key(&d3()));

    // The removed device still holds its old signing key. Its checkpoint
    // is well-formed but no longer speaks for the vault.
    let stolen = checkpoint(&sign3(), 11, &heads);
    let error = trust.verify_checkpoint(vault_id(), &stolen).unwrap_err();
    assert_eq!(code(&Err::<(), _>(error)), "checkpoint_signer_not_member");
    let error = trust
        .check_history_listing(vault_id(), &listing(11, &heads), &[stolen])
        .unwrap_err();
    assert_eq!(code(&Err::<(), _>(error)), "checkpoint_signer_not_member");

    // A current member's checkpoint is still accepted after the removal.
    trust
        .accept_checkpoint(vault_id(), &checkpoint(&sign1(), 11, &heads))
        .unwrap();
}

#[test]
fn attack_e_unsigned_and_forged_checkpoints_are_refused() {
    let heads = [[0x71u8; 16]];
    let trust = pin();
    let mut unsigned = checkpoint(&sign1(), 4, &heads);
    unsigned.signature.clear();
    let error = trust.verify_checkpoint(vault_id(), &unsigned).unwrap_err();
    assert_eq!(code(&Err::<(), _>(error)), "unsigned_checkpoint");

    let mut forged = checkpoint(&sign1(), 4, &heads);
    forged.signer = sign2().public_hex(); // signature is by device 1
    let error = trust.verify_checkpoint(vault_id(), &forged).unwrap_err();
    assert_eq!(code(&Err::<(), _>(error)), "bad_checkpoint_signature");

    let mut other_vault = checkpoint(&sign1(), 4, &heads);
    other_vault.vault = VaultId::from_bytes([0x99; 16]);
    let error = trust
        .verify_checkpoint(vault_id(), &other_vault)
        .unwrap_err();
    assert_eq!(code(&Err::<(), _>(error)), "checkpoint_vault_mismatch");
}

#[test]
fn honest_push_then_pull_accepts_the_matching_listing() {
    let heads = [[0x81u8; 16], [0x82u8; 16]];
    let mut trust = pin();
    // Push: the device signs a checkpoint over the head set it published.
    let published = checkpoint(&sign1(), 20, &heads);
    trust.verify_checkpoint(vault_id(), &published).unwrap();
    trust.accept_checkpoint(vault_id(), &published).unwrap();
    // Pull: the server serves the same checkpoints and the same heads.
    trust
        .check_history_listing(vault_id(), &listing(20, &heads), &[published])
        .unwrap();
}

#[test]
fn honest_added_member_can_sign_a_checkpoint() {
    let heads = [[0x91u8; 16]];
    let create = create_op();
    let add2 = add2_op(vec![op_id(&create)]);
    let mut trust = PinnedTrust::new(owner().public_hex(), op_id(&create));
    trust
        .verify_chain(std::slice::from_ref(&create), vault_id())
        .unwrap();
    let trust = trust.advance(std::slice::from_ref(&add2)).unwrap();
    assert!(trust.members().contains_key(&d2()));
    // A newly admitted device is a valid checkpoint signer immediately.
    trust
        .verify_checkpoint(vault_id(), &checkpoint(&sign2(), 21, &heads))
        .unwrap();
    trust
        .check_history_listing(
            vault_id(),
            &listing(21, &heads),
            &[checkpoint(&sign2(), 21, &heads)],
        )
        .unwrap();
}

#[test]
fn restore_from_the_recovery_kit_accepts_honest_member_checkpoints() {
    let heads = [[0xA1u8; 16], [0xA2u8; 16]];
    let kit = RecoveryKit::from_words(KIT).unwrap();
    let root = DeviceSigningKey::from_bytes(kit.owner_signing_secret(""));
    let create = DeviceSigningKey::create(&root, d1(), sign1().public_hex(), "11".repeat(32));
    let mut trust = PinnedTrust::new(root.public_hex(), op_id(&create));
    trust
        .verify_chain(std::slice::from_ref(&create), vault_id())
        .unwrap();
    // The served checkpoint is signed by a member of the replayed chain,
    // not by the kit-derived root, so a legitimate restore succeeds.
    let served = checkpoint(&sign1(), 22, &heads);
    trust.verify_checkpoint(vault_id(), &served).unwrap();
    trust.accept_checkpoint(vault_id(), &served).unwrap();
    trust
        .check_history_listing(vault_id(), &listing(22, &heads), &[served])
        .unwrap();
}
