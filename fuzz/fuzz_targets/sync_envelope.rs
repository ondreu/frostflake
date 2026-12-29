//! Untrusted sealed blobs (server sync responses): `open` must never
//! panic, and a blob that opens must re-seal to the same bucket size.
#![no_main]
use libfuzzer_sys::fuzz_target;
use pkm_sync::envelope::{Binding, Part, VaultKey, open, sealed_len};
use pkm_sync::{FileId, KeyEpoch, VaultId, VersionId};

fuzz_target!(|data: &[u8]| {
    if data.len() < 33 {
        return;
    }
    let key = VaultKey::from_bytes([data[0]; 32]);
    let binding = Binding {
        vault: VaultId::from_bytes([data[1]; 16]),
        file: FileId::from_bytes([data[2]; 16]),
        version: VersionId::from_bytes([data[3]; 16]),
        epoch: KeyEpoch::INITIAL,
        part: Part::Chunk {
            index: u32::from_le_bytes([data[4], data[5], data[6], data[7]]),
        },
    };
    let blob = &data[8..];
    if let Ok(plain) = open(&key, &binding, blob) {
        // Canonical padding: the opened length must fit the bucket.
        assert_eq!(
            blob.len(),
            sealed_len(plain.len()),
            "non-canonical bucket accepted"
        );
    }
    // Metadata and chunk bindings both take the same path.
    let meta = Binding {
        part: Part::Metadata { mode: data[1] },
        ..binding
    };
    let _ = open(&key, &meta, blob);
});
