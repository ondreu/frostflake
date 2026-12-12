//! Domain-separated keys derived from a recovery kit's seed.

use hmac::{Hmac, Mac};
use sha2::Sha256;

/// The server content key derived from the same 64-byte BIP39 seed as the
/// mesh root key. The root key keeps its existing derivation; this key uses
/// a distinct HMAC-based KDF label and can be rotated without changing
/// mesh membership.
pub fn derive_server_content_key(seed: &[u8]) -> [u8; 32] {
    // HKDF-like extract/expand with fixed labels, using HMAC-SHA-256 so
    // every platform has the same implementation.
    let mut extract = Hmac::<Sha256>::new_from_slice(b"pkm-sync server content key 1")
        .expect("HMAC takes any key length");
    extract.update(seed);
    let prk = extract.finalize().into_bytes();
    let mut expand = Hmac::<Sha256>::new_from_slice(&prk).expect("HMAC takes any key length");
    expand.update(b"pkm-sync server content key 1\0\x01");
    expand.finalize().into_bytes().into()
}

/// The deterministic X25519 secret used to wrap epoch keys to the recovery
/// kit. It is domain-separated from both the mesh root and the server content
/// key; the public half is stored with the vault, the secret never leaves a
/// device or the user's kit.
pub fn derive_recovery_wrapping_secret(seed: &[u8]) -> [u8; 32] {
    let mut extract = Hmac::<Sha256>::new_from_slice(b"pkm-sync recovery wrap key 1")
        .expect("HMAC takes any key length");
    extract.update(seed);
    let prk = extract.finalize().into_bytes();
    let mut expand = Hmac::<Sha256>::new_from_slice(&prk).expect("HMAC takes any key length");
    expand.update(b"pkm-sync recovery wrap key 1\0\x01");
    expand.finalize().into_bytes().into()
}

/// The vault owner (root) Ed25519 signing secret derived from the
/// recovery kit seed. Only its public half is stored with the vault;
/// the secret is derived on demand for a restore or a root-signed
/// chain change and never stored on a device.
pub fn derive_owner_signing_secret(seed: &[u8]) -> [u8; 32] {
    let mut extract = Hmac::<Sha256>::new_from_slice(b"pkm-sync owner signing key 1")
        .expect("HMAC takes any key length");
    extract.update(seed);
    let prk = extract.finalize().into_bytes();
    let mut expand = Hmac::<Sha256>::new_from_slice(&prk).expect("HMAC takes any key length");
    expand.update(b"pkm-sync owner signing key 1\0\x01");
    expand.finalize().into_bytes().into()
}
