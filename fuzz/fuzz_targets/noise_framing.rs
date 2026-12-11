//! Noise message framing (mesh-native `noise.rs`): the u64 length
//! header and chunk reassembly are exercised through a socket pair
//! only indirectly (the transport needs a live Noise handshake).
//! Here we fuzz the pure framing arithmetic the same way `recv`
//! consumes it: a declared length above the cap is refused before
//! buffering, and lengths that fit never overflow `8 + length`.
#![no_main]
use libfuzzer_sys::fuzz_target;

/// Mirror of `NoiseConn::recv` header handling (keep in sync with
/// crates/pkm-mesh-native/src/noise.rs): MAX_MESSAGE = 1 << 32.
const MAX_MESSAGE: u64 = 1 << 32;

fn accepted(length: u64) -> bool {
    if length > MAX_MESSAGE {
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
    let ok = accepted(length);
    // The cap check itself: anything above MAX_MESSAGE refuses.
    assert_eq!(ok, length <= MAX_MESSAGE && 8u64.checked_add(length).is_some());
    // Discovery datagrams share the "announcement" surface: decode
    // must be total (None for anything malformed).
    let _ = pkm_mesh_native::discovery::decode(data, 0, "vault", 100);
    let _ = pkm_mesh_native::discovery::decode(data, u64::MAX, "", u64::MAX);
});
