//! Known-answer vectors for the sync envelope (task item 2): the
//! padded plaintext layout, the bucket sizes, the exact AAD bytes,
//! and one full sealed blob under a fixed synthetic key and nonce.
//! Any change to layout, AAD order or bucketing fails here instead
//! of silently making old blobs unreadable.

use pkm_sync::envelope::{Binding, Part, open, seal_with_nonce_for_test, sealed_len};
use pkm_sync::{FileId, KeyEpoch, VaultId, VaultKey, VersionId};

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[test]
fn bucket_sizes_are_pinned() {
    for (data, expected) in [
        (0usize, 4096usize),
        (1, 4096),
        (4096 - 48, 4096),
        (4097 - 48, 8192),
        (65536 - 48, 65536),
        (65537 - 48, 131072),
    ] {
        assert_eq!(sealed_len(data), expected, "{data}");
    }
}

#[test]
fn the_associated_data_layout_is_pinned() {
    let binding = Binding {
        vault: VaultId::from_bytes([1; 16]),
        file: FileId::from_bytes([2; 16]),
        version: VersionId::from_bytes([3; 16]),
        epoch: KeyEpoch::INITIAL,
        part: Part::Metadata { mode: 1 },
    };
    // "pkm-sync/v2\0" || epoch || vault || file || version || [0, mode]
    let expected = concat!(
        "706b6d2d73796e632f763200",         // pkm-sync/v2\0
        "00000000000000000000000000000000", // epoch (initial)
        "01010101010101010101010101010101", // vault
        "02020202020202020202020202020202", // file
        "03030303030303030303030303030303", // version
        "0001",                             // metadata, mode 1 (Chunks)
    );
    assert_eq!(hex(&binding.associated_data_for_test()), expected);

    let chunk = Binding {
        part: Part::Chunk { index: 0x01020304 },
        ..binding
    };
    let aad = chunk.associated_data_for_test();
    assert!(aad.ends_with(&[1, 0x01, 0x02, 0x03, 0x04]), "{aad:x?}");
    assert_eq!(aad.len(), 12 + 16 * 4 + 5);
}

#[test]
fn a_fixed_key_and_nonce_seal_to_the_pinned_blob() {
    let key = VaultKey::from_bytes([0x42; 32]);
    let binding = Binding {
        vault: VaultId::from_bytes([1; 16]),
        file: FileId::from_bytes([2; 16]),
        version: VersionId::from_bytes([3; 16]),
        epoch: KeyEpoch::INITIAL,
        part: Part::Chunk { index: 0 },
    };
    let sealed = seal_with_nonce_for_test(&key, &binding, b"hello frostflake\n", [7; 24]).unwrap();
    assert_eq!(sealed.len(), 4096);
    // PINNED-BLOB: filled from the first run against unmodified code.
    assert_eq!(hex(&sealed), "PINNED-BLOB-PLACEHOLDER");
    assert_eq!(
        open(&key, &binding, &sealed).unwrap(),
        b"hello frostflake\n"
    );
    // A different part must not open it (AAD binding).
    let moved = Binding {
        part: Part::Chunk { index: 1 },
        ..binding
    };
    assert!(open(&key, &moved, &sealed).is_err());
}
