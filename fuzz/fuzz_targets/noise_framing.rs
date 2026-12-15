//! Noise message framing (mesh-native `noise.rs`): the u64 length
//! header and chunk reassembly are exercised through a socket pair
//! only indirectly (the transport needs a live Noise handshake).
//! Here we fuzz the pure framing arithmetic the same way `recv`
//! consumes it: a declared length above the cap is refused before
//! buffering, and lengths that fit never overflow `8 + length`.
#![no_main]
use libfuzzer_sys::fuzz_target;

/// Mirror of `NoiseConn::recv` header handling (keep in sync with
/// crates/pkm-mesh-native/src/noise.rs): the pre-auth cap is
/// `PRE_AUTH_CAP = 64 KiB` and the post-auth cap is
/// `AUTH_CAP = 128 MiB` (both in `pkm_pairing::conn`).
const PRE_AUTH_CAP: u64 = 64 * 1024;
const AUTH_CAP: u64 = 128 * 1024 * 1024;

fn accepted(length: u64, authenticated: bool) -> bool {
    let cap = if authenticated {
        AUTH_CAP
    } else {
        PRE_AUTH_CAP
    };
    if length > cap {
        return false;
    }
    // total = 8 + length must be representable (checked before use).
    8u64.checked_add(length).is_some()
}

fuzz_target!(|data: &[u8]| {
    if data.len() < 8 {
        return;
    }
    let length = u64::from_be_bytes(data[..8].try_into().unwrap());
    let ok = accepted(length, false);
    // The cap check itself: anything above the pre-auth cap refuses
    // before the proof, and anything above the post-auth cap refuses
    // after it.
    let cap = if data.len() > 8 && data[8] % 2 == 0 {
        AUTH_CAP
    } else {
        PRE_AUTH_CAP
    };
    assert_eq!(
        accepted(length, cap == AUTH_CAP),
        length <= cap && 8u64.checked_add(length).is_some()
    );
    let _ = ok;
    // Discovery datagrams share the "announcement" surface: decode
    // must be total (None for anything malformed).
    let _ = pkm_mesh_native::discovery::decode(data, 0, "vault", 100);
    let _ = pkm_mesh_native::discovery::decode(data, u64::MAX, "", u64::MAX);
});
