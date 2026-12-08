//! The wrapping key belongs to the replica's private state and survives a
//! restart; the server registers its public half.

use pkm_sync_native::FileStateStore;

#[test]
fn wrapping_key_is_generated_once_and_kept_private() {
    let root = tempfile::tempdir().unwrap();
    let first = {
        let store = FileStateStore::open(root.path()).unwrap();
        store.wrapping_key().unwrap()
    };
    let second = {
        let store = FileStateStore::open(root.path()).unwrap();
        store.wrapping_key().unwrap()
    };
    assert_eq!(first.to_hex(), second.to_hex());
    assert_eq!(first.public_hex().len(), 64);
    assert!(
        first
            .public_hex()
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(root.path().join("wrapping.key"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o077, 0);
    }
}
