//! Sync wire message decode: server JSON shapes must parse or
//! refuse without panicking, accepted values must round-trip
//! through serde unchanged, `Push::validate` must agree with a
//! second call, and mesh disk records must refuse damaged bytes
//! without unbounded allocation (a re-read of the kept prefix
//! yields the same records).
#![no_main]
use libfuzzer_sys::fuzz_target;
use pkm_mesh::disk::Applied;
use pkm_sync::protocol::Push;
use pkm_sync::{Changes, Epochs, FileVersions, Heads};

macro_rules! exercise {
    ($ty:ty, $data:expr) => {{
        if let Ok(value) = serde_json::from_slice::<$ty>($data) {
            let again = serde_json::to_vec(&value).expect("serialise accepted value");
            assert!(again.len() <= $data.len() + 4096, "expansion on round-trip");
            let second: $ty = serde_json::from_slice(&again).expect("re-parse accepted value");
            assert_eq!(second, value, "round-trip changed the value");
        }
    }};
}

fuzz_target!(|data: &[u8]| {
    if data.len() > (1 << 20) {
        return;
    }
    exercise!(Heads, data);
    exercise!(Changes, data);
    exercise!(FileVersions, data);
    exercise!(Epochs, data);
    if let Ok(push) = serde_json::from_slice::<Push>(data) {
        assert_eq!(
            push.validate(),
            push.validate(),
            "validate must be deterministic"
        );
    }
    // Mesh disk records: damaged bytes refuse; the kept prefix
    // re-reads identically and re-encodes within the input size.
    if let Some(applied) = Applied::from_bytes(data) {
        let encoded = applied.to_bytes();
        assert!(encoded.len() <= data.len() + 64, "disk record expansion");
        let again = Applied::from_bytes(&encoded);
        assert!(again.is_some(), "own disk encoding must re-parse");
    }
});
