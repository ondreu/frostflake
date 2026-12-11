//! Server JSON responses (heads / changes / epochs / push results):
//! serde must reject or accept without panicking; accepted values
//! must survive a round-trip through serde without changing their
//! re-serialised shape class (no panic, bounded size).
#![no_main]
use libfuzzer_sys::fuzz_target;
use pkm_sync::{Changes, Epochs, Heads, PushResult};
use serde::{DeserializeOwned, Serialize};

fn exercise<T: DeserializeOwned + Serialize + PartialEq>(data: &[u8]) {
    if let Ok(value) = serde_json::from_slice::<T>(data) {
        let again = serde_json::to_vec(&value).expect("serialise accepted value");
        assert!(again.len() <= data.len() + 4096, "expansion on round-trip");
        let second: T = serde_json::from_slice(&again).expect("re-parse accepted value");
        assert_eq!(second, value, "round-trip changed the value");
    }
}

fuzz_target!(|data: &[u8]| {
    if data.len() > (1 << 20) {
        return;
    }
    exercise::<Heads>(data);
    exercise::<Changes>(data);
    exercise::<Epochs>(data);
    exercise::<PushResult>(data);
});
