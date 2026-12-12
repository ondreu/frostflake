//! Key rings open versions from every epoch they hold, and fail closed when
//! they do not hold the named epoch.

use pkm_sync::{
    Content, FileId, KeyEpoch, KeyRing, Metadata, VaultId, VaultKey, Version, VersionId,
    protocol::{open_content, open_metadata, seal_content, seal_metadata},
};

#[test]
fn a_member_with_two_epochs_opens_old_and_new_versions() {
    let vault = VaultId::random().unwrap();
    let file = FileId::random().unwrap();
    let old_key = VaultKey::generate().unwrap();
    let new_key = VaultKey::generate().unwrap();
    let new_epoch = KeyEpoch::from_bytes([9; 16]);
    let mut keys = KeyRing::single(old_key);
    keys.insert(new_epoch, new_key);

    for (epoch, prefix) in [(KeyEpoch::INITIAL, b"old".as_slice()), (new_epoch, b"new")] {
        let version_id = VersionId::random().unwrap();
        let bytes = [prefix, b" bytes\r\n"].concat();
        let blobs = seal_content(&keys, vault, file, version_id, epoch, &bytes).unwrap();
        let mut version = Version {
            version_id,
            file_id: file,
            key_epoch: epoch,
            parent: None,
            group: None,
            content: Content::Chunks {
                blobs: blobs.iter().map(|(id, _)| *id).collect(),
            },
            metadata: String::new(),
        };
        let metadata = Metadata {
            path: "Daily/rotation.md".into(),
            revision: "0".repeat(64),
            size: bytes.len() as u64,
            device: "test".into(),
            display_time_ms: 0,
        };
        version.metadata = seal_metadata(&keys, vault, &version, &metadata).unwrap();
        let sealed: Vec<_> = blobs.into_iter().map(|(_, bytes)| bytes).collect();
        assert_eq!(open_metadata(&keys, vault, &version).unwrap(), metadata);
        assert_eq!(
            open_content(&keys, vault, &version, &sealed).unwrap(),
            bytes
        );
    }

    // A device that only has the legacy key cannot open the new epoch.
    let old_only = KeyRing::single(VaultKey::generate().unwrap());
    let version_id = VersionId::random().unwrap();
    assert!(seal_content(&old_only, vault, file, version_id, new_epoch, b"no key").is_err());
}
