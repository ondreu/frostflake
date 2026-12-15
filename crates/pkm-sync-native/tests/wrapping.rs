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

#[test]
fn a_wrap_opens_only_for_its_device_and_epoch() {
    use pkm_sync::KeyEpoch;
    let alice = pkm_sync_native::WrappingKey::generate().unwrap();
    let bob = pkm_sync_native::WrappingKey::generate().unwrap();
    let epoch = KeyEpoch::random().unwrap();
    let key = [7u8; 32];
    let sealed = alice.wrap_for(&bob.public_hex(), epoch, &key).unwrap();
    let opened = bob.unwrap(&sealed, epoch).unwrap();
    assert_eq!(opened.as_bytes(), &key);
    assert!(alice.unwrap(&sealed, epoch).is_err());
    assert!(bob.unwrap(&sealed, KeyEpoch::random().unwrap()).is_err());
    assert!(bob.unwrap("not base64", epoch).is_err());
}

/// Regression (crypto review 2026-12-11, §7 item 12): the rotation
/// checkpoint holds the new epoch key as hex. It must be a private file
/// like `wrapping.key`, not world-readable through the state folder.
#[test]
fn rotation_checkpoint_is_kept_private() {
    let root = tempfile::tempdir().unwrap();
    let store = FileStateStore::open(root.path()).unwrap();
    store.save_rotation(b"{\"epoch\":\"test\"}").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(root.path().join("rotation.json"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o077, 0, "rotation.json mode is {mode:o}");
    }
    assert_eq!(
        store.load_rotation().unwrap(),
        Some(b"{\"epoch\":\"test\"}".to_vec())
    );
}
