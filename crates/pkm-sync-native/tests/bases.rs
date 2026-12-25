//! The merge bases in a device's private state folder: listed, removed, and
//! remembered without their text.

use futures_executor::block_on;
use pkm_sync::engine::StateStore;
use pkm_sync_native::FileStateStore;

#[test]
fn bases_are_listed_and_removed_one_by_one() {
    let root = tempfile::tempdir().unwrap();
    let store = FileStateStore::open(root.path()).unwrap();
    assert!(block_on(store.list_bases()).unwrap().is_empty());
    let (one, two) = ("a1".repeat(32), "b2".repeat(32));
    block_on(store.save_base(&one, b"One.\n")).unwrap();
    block_on(store.save_base(&two, b"Two.\n")).unwrap();
    // A write cut short leaves its temporary file; it is no base.
    std::fs::write(root.path().join("bases/.tmp-0011"), b"On").unwrap();
    let mut listed = block_on(store.list_bases()).unwrap();
    listed.sort();
    assert_eq!(listed, [one.clone(), two.clone()]);

    block_on(store.remove_base(&one)).unwrap();
    block_on(store.remove_base(&one)).unwrap();
    assert_eq!(block_on(store.load_base(&one)).unwrap(), None);
    assert_eq!(
        block_on(store.load_base(&two)).unwrap().as_deref(),
        Some(&b"Two.\n"[..])
    );
    assert!(block_on(store.remove_base("../state.json")).is_err());

    assert!(block_on(store.load_seen("a1")).unwrap().is_empty());
    block_on(store.save_seen("a1", &[7; 32])).unwrap();
    let again = FileStateStore::open(root.path()).unwrap();
    assert_eq!(block_on(again.load_seen("a1")).unwrap(), [7; 32]);
    assert!(block_on(store.save_seen("..", b"")).is_err());
}
