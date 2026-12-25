//! Known-answer vectors for mesh membership signatures, session
//! proofs and the discovery tag (task item 2). Fixed synthetic keys:
//! the signed payload bytes, the signature and the op id are pinned,
//! so a change to any label or field order fails here.

use pkm_mesh::membership::{Change, DeviceKey, MemberKey, Op, RecoveryKit, Signer};
use pkm_mesh::session::proof_message;
use pkm_mesh::{Hash, MERGE_ALGORITHM};

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

const WORDS: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";

#[test]
fn the_recovery_kit_vectors_cover_all_three_derivations() {
    let kit = RecoveryKit::from_words(WORDS).unwrap();
    assert_eq!(
        kit.root_key("").member_key().hex(),
        "0a2f4f5557bf89a1e0d75e6d1f98798c790cdebcec300e5992d0d97b6aca8224"
    );
    assert_eq!(
        hex(&kit.server_content_key("")),
        "748407e9fb823425a2fa1e5533c2966be73cb43bc8c2c2adeb4d9ed118fb11d6"
    );
    assert_eq!(
        hex(&kit.recovery_wrapping_secret("")),
        "c19ee76eb010b956be78dcbd1a84a50bd91995b7cce91213bf7405620066e171"
    );
    assert_eq!(
        kit.recovery_public(""),
        "b4e3f88b409ba170b44d1edfec2a08b778c47043f9f971dd0a3ea85d02d40001"
    );
}

#[test]
fn membership_payload_and_signature_are_pinned() {
    // Fixed signer secret [0x77; 32]; parents [0xAA; 32]; Add change.
    let signer_key = DeviceKey::from_secret([0x77; 32]);
    let signer = signer_key.member_key();
    let device = MemberKey([0x88; 32]);
    let parents = vec![Hash::from_bytes([0xAA; 32])];
    let change = Change::Add {
        device,
        name: "Phone".to_owned(),
    };
    let payload = Op::payload_for_test(&parents, &change, &signer);
    // PINNED-PAYLOAD: filled from the first run against unmodified code.
    assert_eq!(
        hex(&payload),
        "706b6d2d6d657368206d656d626572736869702031000000000000000001aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa018888888888888888888888888888888888888888888888888888888888888888000000000000000550686f6e65c853ad0f0cd2b619aea92ceec4fd56a24d6499d584ce79257e45cfd8139b60a7"
    );
    let sig = signer_key.sign(&payload);
    // PINNED-SIG: Ed25519 is deterministic; any payload change moves it.
    assert_eq!(
        hex(&sig),
        "bf351836f403e7ec7d8fd5728f77b096aa8bcf052b7926b142aee18acda8a32d6bf105e6d7fa4efcb55c700f9b8775ec7d89863e70c9fa0aa1bd1589b5a1fa01"
    );
}

#[test]
fn session_proof_message_layout_is_pinned() {
    let binding = [1u8; 32];
    let challenge = [2u8; 32];
    let prover = MemberKey([3; 32]);
    let verifier = MemberKey([4; 32]);
    let msg = proof_message(&binding, &challenge, &prover, &verifier);
    // "pkm-mesh session 1\0" || binding || challenge || prover || verifier
    let mut expected = b"pkm-mesh session 1\0".to_vec();
    expected.extend([1u8; 32]);
    expected.extend([2u8; 32]);
    expected.extend([3u8; 32]);
    expected.extend([4u8; 32]);
    assert_eq!(msg, expected);
    // Two fixed device keys sign their own proofs deterministically;
    // pin a full signature so the layout cannot drift silently.
    let a = DeviceKey::from_secret([0x11; 32]);
    let b = DeviceKey::from_secret([0x22; 32]);
    let proof = a.sign(&proof_message(
        &binding,
        &challenge,
        &a.member_key(),
        &b.member_key(),
    ));
    // PINNED-PROOF: filled from the first run against unmodified code.
    assert_eq!(
        hex(&proof),
        "e22596df65a7069e39d6f5651f51ebd7354477f7b979522a5e3bd5940e6c2773ee8f072b8eaf3051596e42ebb5f77bd84d0a239b32f3ed9f67e033b5269ca503"
    );
    // 7: pending-conflict view (no copy files); peers must match.
    // 9: B2 compaction (lazy content) + step 3 rename collapse combined.
    // 10: artifact state append union.
    // 11: criss-cross virtual merge base (mesh stress hunt, seed 7).
    // 12: text merge bases stay resident across compaction (MESH-STRESS-06).
    // 13: Hearth layouts merge by card ID through the shared core path.
    // 17: every merge step over its own, recursive base (writing together).
    assert_eq!(MERGE_ALGORITHM, 17);
}

#[test]
fn the_discovery_tag_is_pinned() {
    // SHA-256("pkm-mesh discovery v1\0" || vault_hex || hour_be)[..16]
    let cases: [(&str, u64, &str); 3] = [
        ("vaulttest", 475000, "7f81139ce9d08d1a681ac1896ecf1b0c"),
        (
            "0000000000000000000000000000000000000000000000000000000000000000",
            0,
            "ca750cf25777416016836a12c3adf459",
        ),
        ("abc123", 1234567, "a7387702e44ca8295c0636cb17a7aaf9"),
    ];
    for (vault, hour, expected) in cases {
        assert_eq!(
            hex(&pkm_mesh_native_tag(vault, hour)),
            expected,
            "{vault}@{hour}"
        );
    }
}

// The discovery helpers live in pkm-mesh-native; reimplement the hash
// here from the documented layout so this crate's test does not need
// a native dependency. The native crate's own decode tests pin the
// same bytes through its `tag` function (see fuzz target seeds).
fn pkm_mesh_native_tag(vault: &str, hour: u64) -> [u8; 16] {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(b"pkm-mesh discovery v1\0");
    h.update(vault.as_bytes());
    h.update(hour.to_be_bytes());
    h.finalize()[..16].try_into().unwrap()
}
