use pkm_sync::{
    BlobId, Content, DeviceId, FileId, GroupId, KeyEpoch, KeyRing, Metadata, Push, PushResult,
    VaultId, VaultKey, Version, VersionId,
    protocol::{open_content, open_metadata, seal_content, seal_metadata},
};
use pkm_sync_server::store::{Store, StoreError};

struct Fixture {
    _root: tempfile::TempDir,
    store: Store,
    key: KeyRing,
    vault: VaultId,
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(root.path()).unwrap();
    let vault = store.create_vault().unwrap();
    Fixture {
        _root: root,
        store,
        key: KeyRing::single(VaultKey::generate().unwrap()),
        vault,
    }
}

impl Fixture {
    /// Seals a version of `file` with `bytes` (None for a tombstone),
    /// uploads its blobs when `upload`, and returns it.
    fn version(
        &self,
        file: FileId,
        parent: Option<VersionId>,
        path: &str,
        bytes: Option<&[u8]>,
        upload: bool,
    ) -> Version {
        let version_id = VersionId::random().unwrap();
        let (content, size) = match bytes {
            Some(bytes) => {
                let blobs = seal_content(
                    &self.key,
                    self.vault,
                    file,
                    version_id,
                    KeyEpoch::INITIAL,
                    bytes,
                )
                .unwrap();
                if upload {
                    for (id, blob) in &blobs {
                        self.store.put_blob(self.vault, *id, blob).unwrap();
                    }
                }
                let ids = blobs.iter().map(|(id, _)| *id).collect();
                (Content::Chunks { blobs: ids }, bytes.len())
            }
            None => (Content::Tombstone, 0),
        };
        let mut version = Version {
            version_id,
            file_id: file,
            key_epoch: KeyEpoch::INITIAL,
            parent,
            group: None,
            content,
            metadata: String::new(),
        };
        let metadata = Metadata {
            path: path.into(),
            revision: "0".repeat(64),
            size: size as u64,
            device: "test".into(),
            display_time_ms: 0,
        };
        version.metadata = seal_metadata(&self.key, self.vault, &version, &metadata).unwrap();
        version
    }

    fn push(&self, versions: Vec<Version>) -> PushResult {
        let signer = pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x31; 32]);
        let device = self
            .store
            .add_device(
                self.vault,
                "test",
                DeviceId::from_bytes([0xA1; 16]),
                &signer.public_hex(),
                &"aa".repeat(32),
            )
            .unwrap()
            .0;
        self.store
            .push(self.vault, device, &Push::new(versions))
            .unwrap()
    }
}

fn accepted(result: PushResult) -> Vec<u64> {
    match result {
        PushResult::Accepted { seqs } => seqs,
        other => panic!("expected accepted, got {other:?}"),
    }
}

#[test]
fn compare_and_swap_conflicts_and_replays() {
    let f = fixture();
    let file = FileId::random().unwrap();
    let first = f.version(file, None, "Daily.md", Some(b"# Daily\n"), true);
    assert_eq!(accepted(f.push(vec![first.clone()])), [1]);
    // Replaying the same push returns the same result and changes nothing.
    assert_eq!(accepted(f.push(vec![first.clone()])), [1]);
    assert_eq!(f.store.sequence(f.vault).unwrap(), 1);

    let ours = f.version(
        file,
        Some(first.version_id),
        "Daily.md",
        Some(b"ours\n"),
        true,
    );
    let theirs = f.version(
        file,
        Some(first.version_id),
        "Daily.md",
        Some(b"theirs\n"),
        true,
    );
    assert_eq!(accepted(f.push(vec![theirs.clone()])), [2]);
    match f.push(vec![ours.clone()]) {
        PushResult::Conflict { heads } => {
            assert_eq!(heads.len(), 1);
            assert_eq!(heads[0].version, theirs);
            assert_eq!((heads[0].seq, heads[0].file_created), (2, 1));
        }
        other => panic!("expected conflict, got {other:?}"),
    }
    // A merge pushed against the new head is accepted.
    let merged = f.version(
        file,
        Some(theirs.version_id),
        "Daily.md",
        Some(b"both\n"),
        true,
    );
    assert_eq!(accepted(f.push(vec![merged.clone()])), [3]);

    // A version id reused with other contents is refused.
    let mut reused = f.version(
        file,
        Some(merged.version_id),
        "Daily.md",
        Some(b"x\n"),
        true,
    );
    reused.version_id = merged.version_id;
    assert!(matches!(f.push(vec![reused]), PushResult::Invalid { .. }));
    // A parent the file never had is refused.
    let stranger = f.version(
        FileId::random().unwrap(),
        Some(VersionId::random().unwrap()),
        "Other.md",
        None,
        false,
    );
    assert!(matches!(f.push(vec![stranger]), PushResult::Invalid { .. }));

    // The content round-trips through the server.
    let Content::Chunks { blobs } = &merged.content else {
        unreachable!()
    };
    let stored: Vec<_> = blobs
        .iter()
        .map(|blob| f.store.get_blob(f.vault, *blob).unwrap())
        .collect();
    let heads = f.store.heads(f.vault).unwrap();
    assert_eq!(heads.sequence, 3);
    assert_eq!(heads.heads.len(), 1);
    let head = &heads.heads[0].version;
    assert_eq!(
        open_content(&f.key, f.vault, head, &stored).unwrap(),
        b"both\n"
    );
    assert_eq!(
        open_metadata(&f.key, f.vault, head).unwrap().path,
        "Daily.md"
    );
}

#[test]
fn versions_wait_for_their_blobs() {
    let f = fixture();
    let file = FileId::random().unwrap();
    let version = f.version(file, None, "Big.md", Some(&vec![7; 5 << 20]), false);
    let Content::Chunks { blobs } = &version.content else {
        unreachable!()
    };
    assert_eq!(blobs.len(), 2);
    match f.push(vec![version.clone()]) {
        PushResult::MissingBlobs { blobs: missing } => assert_eq!(&missing, blobs),
        other => panic!("expected missing blobs, got {other:?}"),
    }
    assert_eq!(f.store.sequence(f.vault).unwrap(), 0);
    assert_eq!(f.store.missing_blobs(f.vault, blobs).unwrap(), *blobs);
    // A wrong body for an id is refused.
    assert!(matches!(
        f.store.put_blob(f.vault, blobs[0], b"not it"),
        Err(StoreError::BadBlob)
    ));
}

#[test]
fn groups_apply_whole_and_pages_never_split_them() {
    let f = fixture();
    let files: Vec<FileId> = (0..4).map(|_| FileId::random().unwrap()).collect();
    let created: Vec<Version> = files
        .iter()
        .enumerate()
        .map(|(index, file)| {
            f.version(
                *file,
                None,
                &format!("Note {index}.md"),
                Some(b"[[Old]]\n"),
                true,
            )
        })
        .collect();
    for version in &created {
        accepted(f.push(vec![version.clone()]));
    }
    // A move: one note renamed (inherit) and three links rewritten.
    let group = Some(GroupId::random().unwrap());
    let mut moved: Vec<Version> = created
        .iter()
        .map(|version| {
            let mut next = f.version(
                version.file_id,
                Some(version.version_id),
                "x.md",
                Some(b"[[New]]\n"),
                true,
            );
            next.group = group;
            next
        })
        .collect();
    moved[0].content = Content::Inherit;
    moved[0].metadata = {
        let metadata = Metadata {
            path: "Archive/Note 0.md".into(),
            revision: "0".repeat(64),
            size: 8,
            device: "test".into(),
            display_time_ms: 0,
        };
        seal_metadata(&f.key, f.vault, &moved[0], &metadata).unwrap()
    };
    // One stale member rejects the whole group.
    let mut stale = moved.clone();
    stale[3].parent = Some(VersionId::random().unwrap());
    let other = f.version(
        files[3],
        Some(created[3].version_id),
        "Note 3.md",
        Some(b"x\n"),
        true,
    );
    accepted(f.push(vec![other.clone()]));
    match f.push(stale) {
        PushResult::Conflict { heads } => assert_eq!(heads[0].version, other),
        result => panic!("expected conflict, got {result:?}"),
    }
    assert_eq!(f.store.sequence(f.vault).unwrap(), 5);
    moved[3].parent = Some(other.version_id);
    assert_eq!(accepted(f.push(moved.clone())), [6, 7, 8, 9]);

    // A page of two after sequence 5 holds the whole group of four.
    let page = f.store.changes(f.vault, 5, None, 2).unwrap();
    assert_eq!(page.versions.len(), 4);
    assert!(!page.more && page.sequence == 9);
    assert!(page.versions.iter().all(|v| v.version.group == group));
    let page = f.store.changes(f.vault, 0, None, 2).unwrap();
    assert_eq!(
        page.versions.iter().map(|v| v.seq).collect::<Vec<_>>(),
        [1, 2]
    );
    assert!(page.more);
    assert_eq!(page.versions[0].file_created, 1);
    assert_eq!(
        open_metadata(&f.key, f.vault, &page.versions[0].version)
            .unwrap()
            .path,
        "Note 0.md"
    );
}

#[test]
fn tokens_vaults_and_restart() {
    let root = tempfile::tempdir().unwrap();
    let (vault, token, device) = {
        let store = Store::open(root.path()).unwrap();
        let vault = store.create_vault().unwrap();
        let signer = pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x31; 32]);
        let (device, token) = store
            .add_device(
                vault,
                "X13",
                DeviceId::from_bytes([0xA1; 16]),
                &signer.public_hex(),
                &"aa".repeat(32),
            )
            .unwrap();
        assert_eq!(store.authenticate(vault, &token).unwrap(), device);
        let other = store.create_vault().unwrap();
        // A token for one vault does not open another, and unknown vaults
        // look the same as forbidden ones.
        assert!(matches!(
            store.authenticate(other, &token),
            Err(StoreError::NotFound)
        ));
        assert!(matches!(
            store.authenticate(VaultId::random().unwrap(), &token),
            Err(StoreError::NotFound)
        ));
        assert!(matches!(
            store.authenticate(vault, "wrong"),
            Err(StoreError::NotFound)
        ));
        let blob = BlobId::of(b"sealed");
        store.put_blob(vault, blob, b"sealed").unwrap();
        (vault, token, device)
    };
    let store = Store::open(root.path()).unwrap();
    assert_eq!(store.authenticate(vault, &token).unwrap(), device);
    assert_eq!(
        store.get_blob(vault, BlobId::of(b"sealed")).unwrap(),
        b"sealed"
    );
    store.revoke_device(device).unwrap();
    assert!(store.authenticate(vault, &token).is_err());
}

#[test]
fn wrapping_public_registers_once_and_is_cleared_on_revoke() {
    let fixture = fixture();
    let signer = pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x31; 32]);
    let device_id = pkm_sync::DeviceId::from_bytes([0xD1; 16]);
    let (device, _) = fixture
        .store
        .add_device(
            fixture.vault,
            "A",
            device_id,
            &signer.public_hex(),
            &"aa".repeat(32),
        )
        .unwrap();
    let register = |public: &str| {
        let signature = signer.sign_wrapping_registration(fixture.vault, device, public);
        fixture
            .store
            .set_wrapping_public(fixture.vault, device, public, &signature)
    };
    // Provisioning stores the announced wrapping key; registration
    // replaces it once, under the device's signature.
    assert_eq!(
        fixture
            .store
            .wrapping_public(fixture.vault, device)
            .unwrap(),
        Some("aa".repeat(32))
    );
    let public = "ab".repeat(32);
    register(&public).unwrap();
    assert_eq!(
        fixture
            .store
            .wrapping_public(fixture.vault, device)
            .unwrap(),
        Some(public)
    );
    assert!(matches!(register("not-hex"), Err(StoreError::InvalidEpoch)));
    fixture.store.revoke_device(device).unwrap();
    assert_eq!(
        fixture
            .store
            .wrapping_public(fixture.vault, device)
            .unwrap(),
        None
    );
}
