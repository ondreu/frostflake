//! Mesh views written to vault folders, and edits made in those folders
//! taken into the mesh (`pkm_mesh::disk`), on synthetic in-memory folders
//! that behave like Linux (case-sensitive) or Windows (one file per name in
//! any case).

use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet},
};

use pkm_core::paths::path_key;
use pkm_mesh::{
    ContentCell, Device, RecoveryKit, connect,
    disk::{Applied, Disk, Report, Unsettled, reconcile},
};
use sha2::{Digest, Sha256};

#[derive(Debug, PartialEq, Eq)]
enum Refused {
    Changed,
    Exists,
    Missing,
}

/// A folder in memory. With `fold`, names are one file in any case or
/// Unicode form, and the spelling of the first write is kept.
struct Folder {
    fold: bool,
    files: RefCell<BTreeMap<String, (String, Vec<u8>)>>,
}

impl Folder {
    fn new(fold: bool) -> Self {
        Self {
            fold,
            files: RefCell::new(BTreeMap::new()),
        }
    }
    fn key(&self, path: &str) -> String {
        if self.fold {
            path_key(path)
        } else {
            path.to_owned()
        }
    }
    /// An edit made outside the app.
    fn put(&self, path: &str, text: &str) {
        let key = self.key(path);
        let mut files = self.files.borrow_mut();
        let spelled = files
            .get(&key)
            .map_or(path.to_owned(), |(spelled, _)| spelled.clone());
        files.insert(key, (spelled, text.as_bytes().to_vec()));
    }
    fn remove(&self, path: &str) {
        self.files.borrow_mut().remove(&self.key(path));
    }
    fn rename_outside(&self, from: &str, to: &str) {
        let (_, bytes) = self.files.borrow_mut().remove(&self.key(from)).unwrap();
        self.files
            .borrow_mut()
            .insert(self.key(to), (to.to_owned(), bytes));
    }
    fn contents(&self) -> BTreeMap<String, Vec<u8>> {
        self.files.borrow().values().cloned().collect()
    }
    fn text(&self, path: &str) -> Option<String> {
        self.files
            .borrow()
            .get(&self.key(path))
            .map(|(_, bytes)| String::from_utf8(bytes.clone()).unwrap())
    }
    fn current(&self, path: &str) -> Option<String> {
        self.files
            .borrow()
            .get(&self.key(path))
            .filter(|(spelled, _)| self.fold || spelled == path)
            .map(|(_, bytes)| self.revision(bytes))
    }
}

impl Disk for Folder {
    type Error = Refused;
    fn list(&self) -> Result<Vec<(String, String)>, Refused> {
        Ok(self
            .files
            .borrow()
            .values()
            .map(|(path, bytes)| (path.clone(), self.revision(bytes)))
            .collect())
    }
    fn read(&self, path: &str) -> Result<Vec<u8>, Refused> {
        self.files
            .borrow()
            .get(&self.key(path))
            .map(|(_, bytes)| bytes.clone())
            .ok_or(Refused::Missing)
    }
    fn write(&self, path: &str, bytes: &[u8], expected: Option<&str>) -> Result<(), Refused> {
        match (self.current(path), expected) {
            (None, None) => {}
            (Some(_), None) => return Err(Refused::Exists),
            (Some(actual), Some(expected)) if actual == expected => {}
            _ => return Err(Refused::Changed),
        }
        let key = self.key(path);
        let mut files = self.files.borrow_mut();
        let spelled = files
            .get(&key)
            .map_or(path.to_owned(), |(spelled, _)| spelled.clone());
        files.insert(key, (spelled, bytes.to_vec()));
        Ok(())
    }
    fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), Refused> {
        if self.current(from).as_deref() != Some(expected) {
            return Err(Refused::Changed);
        }
        if self.key(from) != self.key(to) && self.current(to).is_some() {
            return Err(Refused::Exists);
        }
        let (_, bytes) = self.files.borrow_mut().remove(&self.key(from)).unwrap();
        self.files
            .borrow_mut()
            .insert(self.key(to), (to.to_owned(), bytes));
        Ok(())
    }
    fn delete(&self, path: &str, expected: &str) -> Result<(), Refused> {
        if self.current(path).as_deref() != Some(expected) {
            return Err(Refused::Changed);
        }
        self.files.borrow_mut().remove(&self.key(path));
        Ok(())
    }
    fn revision(&self, bytes: &[u8]) -> String {
        Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }
}

/// A device with its vault folder and what it last agreed with.
struct Node {
    device: Device,
    folder: Folder,
    applied: Applied,
    saved: Vec<u8>,
}

impl Node {
    fn reconcile(&mut self) -> Report {
        let saved = &mut self.saved;
        reconcile(
            &mut self.device,
            &mut self.applied,
            &self.folder,
            &mut |bytes| {
                saved.extend(bytes);
                Ok(())
            },
        )
        .unwrap_or_else(|error| {
            panic!(
                "{error:?}\nfolder: {:?}\nview: {:?}",
                self.folder.contents().keys().collect::<Vec<_>>(),
                self.device.replica.view().keys().collect::<Vec<_>>()
            )
        })
    }
}

fn nodes(folds: &[bool]) -> Vec<Node> {
    let root = RecoveryKit::generate().root_key("pass");
    let mut first = Device::first(&root, "Device 0");
    let mut devices = Vec::new();
    for index in 1..folds.len() {
        let mut device = Device::joining(first.roster.create_op().clone()).unwrap();
        first
            .approve(device.member_key(), &format!("Device {index}"))
            .unwrap();
        connect(&mut first, &mut device, None).unwrap();
        devices.push(device);
    }
    devices.insert(0, first);
    let mut nodes: Vec<Node> = devices
        .into_iter()
        .zip(folds)
        .map(|(device, fold)| Node {
            device,
            folder: Folder::new(*fold),
            applied: Applied::default(),
            saved: Vec::new(),
        })
        .collect();
    for index in 1..nodes.len() {
        meet(&mut nodes, 0, index);
    }
    nodes
}

fn meet(nodes: &mut [Node], i: usize, j: usize) {
    let (low, high) = (i.min(j), i.max(j));
    let (left, right) = nodes.split_at_mut(high);
    connect(&mut left[low].device, &mut right[0].device, None).unwrap();
}

/// Every node reconciles and meets every other until nothing changes.
fn settle(nodes: &mut [Node]) {
    for _ in 0..3 {
        for i in 0..nodes.len() {
            nodes[i].reconcile();
            for j in 0..nodes.len() {
                if i != j {
                    meet(nodes, i, j);
                }
            }
        }
    }
    for node in nodes.iter_mut() {
        node.reconcile();
    }
}

/// Each folder holds exactly its device's view (in any spelling where the
/// folder folds names), and every device shows the same view.
fn assert_in_step(nodes: &[Node]) {
    let view = nodes[0].device.replica.view();
    let by_key = |files: BTreeMap<String, Vec<u8>>| -> BTreeMap<String, Vec<u8>> {
        files
            .into_iter()
            .map(|(path, bytes)| (path_key(&path), bytes))
            .collect()
    };
    for node in nodes {
        assert_eq!(node.device.replica.view(), view);
        assert_eq!(by_key(node.folder.contents()), by_key(view.clone()));
    }
}

#[test]
fn an_edit_in_one_folder_reaches_the_others_byte_for_byte() {
    let mut nodes = nodes(&[false, true, false]);
    // Bytes that must survive exactly: no trailing newline, CRLF, BOM.
    let text = "\u{feff}# Plan\r\nline one\r\nlast line without newline";
    nodes[0].folder.put("Notes/Plan.md", text);
    nodes[1].folder.put("photo.png", "\u{0}binary\u{1}");
    settle(&mut nodes);
    assert_in_step(&nodes);
    assert_eq!(nodes[2].folder.text("Notes/Plan.md").as_deref(), Some(text));
    // An edit in the middle leaves every other byte alone.
    let edited = text.replace("line one", "line one, edited");
    nodes[2].folder.put("Notes/Plan.md", &edited);
    settle(&mut nodes);
    assert_in_step(&nodes);
    assert_eq!(nodes[1].folder.text("Notes/Plan.md"), Some(edited));
}

#[test]
fn deletions_and_concurrent_edits_reach_every_folder() {
    let mut nodes = nodes(&[false, true]);
    nodes[0].folder.put("Plan.md", "one\ntwo\nthree\n");
    nodes[0].folder.put("Old.md", "old\n");
    settle(&mut nodes);
    nodes[0].folder.remove("Old.md");
    nodes[0].folder.put("Plan.md", "ONE\ntwo\nthree\n");
    nodes[1].folder.put("Plan.md", "one\ntwo\nTHREE\n");
    nodes[0].reconcile();
    nodes[1].reconcile();
    settle(&mut nodes);
    assert_in_step(&nodes);
    assert_eq!(nodes[1].folder.text("Old.md"), None);
    assert_eq!(
        nodes[1].folder.text("Plan.md").as_deref(),
        Some("ONE\ntwo\nTHREE\n")
    );
}

#[test]
fn an_edit_made_while_writing_is_never_overwritten() {
    let mut nodes = nodes(&[false, false]);
    nodes[0].folder.put("Plan.md", "v1\n");
    settle(&mut nodes);
    nodes[0].folder.put("Plan.md", "v2 from the mesh\n");
    nodes[0].reconcile();
    meet(&mut nodes, 0, 1);
    // The user edits node 1's file after its scan; the write is refused.
    nodes[1].folder.put("Plan.md", "edited in an editor\n");
    let mut stale = nodes[1].applied.clone();
    let Node { device, folder, .. } = &mut nodes[1];
    let seen = folder.revision(b"v1\n");
    let error = reconcile(
        device,
        &mut stale,
        &FolderAfterScan {
            folder,
            list_as: vec![("Plan.md".to_owned(), seen)],
        },
        &mut |_| Ok(()),
    );
    assert!(error.is_err());
    assert_eq!(
        nodes[1].folder.text("Plan.md").as_deref(),
        Some("edited in an editor\n")
    );
    // The next pass takes the edit in: it pends against the mesh's v2 (no
    // copy file), and both texts survive — one shown, one in the record,
    // with the other side reachable through history after a resolve.
    settle(&mut nodes);
    assert_in_step(&nodes);
    let texts: Vec<String> = nodes[0]
        .folder
        .contents()
        .values()
        .map(|bytes| String::from_utf8(bytes.clone()).unwrap())
        .collect();
    assert_eq!(texts.len(), 1, "no copy file: {texts:?}");
    let record = nodes[0]
        .device
        .replica
        .pending_conflict("Plan.md")
        .expect("the raced edit pends");
    let mut sides = vec![record.shown.clone(), record.other.clone()];
    sides.sort();
    assert_eq!(sides, ["edited in an editor\n", "v2 from the mesh\n"]);
    assert_eq!(
        record,
        nodes[1]
            .device
            .replica
            .pending_conflict("Plan.md")
            .expect("pending on both")
    );
}

/// A folder whose listing is the one seen before the user's edit.
struct FolderAfterScan<'a> {
    folder: &'a Folder,
    list_as: Vec<(String, String)>,
}

impl Disk for FolderAfterScan<'_> {
    type Error = Refused;
    fn list(&self) -> Result<Vec<(String, String)>, Refused> {
        Ok(self.list_as.clone())
    }
    fn read(&self, path: &str) -> Result<Vec<u8>, Refused> {
        self.folder.read(path)
    }
    fn write(&self, path: &str, bytes: &[u8], expected: Option<&str>) -> Result<(), Refused> {
        self.folder.write(path, bytes, expected)
    }
    fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), Refused> {
        Disk::rename(self.folder, from, to, expected)
    }
    fn delete(&self, path: &str, expected: &str) -> Result<(), Refused> {
        self.folder.delete(path, expected)
    }
    fn revision(&self, bytes: &[u8]) -> String {
        self.folder.revision(bytes)
    }
}

#[test]
fn a_crash_before_saving_what_was_applied_records_nothing_new() {
    let mut nodes = nodes(&[false, false]);
    nodes[0].folder.put("Plan.md", "v1\n");
    nodes[0].folder.put("Gone.md", "x\n");
    settle(&mut nodes);
    let before = nodes[1].applied.clone();
    nodes[0].folder.put("Plan.md", "v2\n");
    nodes[0].folder.remove("Gone.md");
    nodes[0].folder.put("New.md", "new\n");
    nodes[0].reconcile();
    meet(&mut nodes, 0, 1);
    nodes[1].reconcile();
    let frontier = nodes[1].device.replica.frontier();
    let files = nodes[1].folder.contents();
    // The crash lost node 1's record of what it wrote.
    nodes[1].applied = before;
    let report = nodes[1].reconcile();
    assert_eq!(nodes[1].device.replica.frontier(), frontier, "{report:?}");
    assert_eq!(nodes[1].folder.contents(), files);
    // A damaged record of what was applied counts as empty: same result.
    nodes[1].applied = Applied::from_bytes(b"\x00\x00\x00\x09ab").unwrap_or_default();
    nodes[1].reconcile();
    assert_eq!(nodes[1].device.replica.frontier(), frontier);
    assert_eq!(nodes[1].folder.contents(), files);
}

#[test]
fn applied_survives_a_round_trip() {
    let mut nodes = nodes(&[false]);
    nodes[0].folder.put("A.md", "a\n");
    nodes[0].folder.put("Folder/B.md", "b\n");
    nodes[0].reconcile();
    let bytes = nodes[0].applied.to_bytes();
    assert_eq!(Applied::from_bytes(&bytes), Some(nodes[0].applied.clone()));
}

#[test]
fn folder_and_case_spellings_follow_what_each_disk_holds() {
    // Node 0 is Linux, node 1 is Windows.
    let mut nodes = nodes(&[false, true]);
    nodes[1].folder.put("Notes/a.md", "a\n");
    settle(&mut nodes);
    nodes[0].folder.put("notes/b.md", "b\n");
    // On Linux this is a second folder; node 0 syncs it as written.
    settle(&mut nodes);
    assert_in_step(&nodes);
    // On Windows it lands in the folder that exists.
    let spelled: Vec<String> = nodes[1].folder.contents().into_keys().collect();
    assert_eq!(spelled, vec!["Notes/a.md", "Notes/b.md"]);
    // A rename by case in Explorer reaches Linux as a rename.
    nodes[1].folder.rename_outside("Notes/a.md", "Notes/A.md");
    settle(&mut nodes);
    assert_in_step(&nodes);
    assert!(nodes[0].folder.contents().contains_key("Notes/A.md"));
    assert!(!nodes[0].folder.contents().contains_key("Notes/a.md"));
}

#[test]
fn two_files_with_one_identity_on_linux_sync_one_and_report_the_other() {
    let mut nodes = nodes(&[false, true]);
    nodes[0].folder.put("Plan.md", "upper\n");
    nodes[0].reconcile();
    nodes[0].folder.put("plan.md", "lower\n");
    let report = nodes[0].reconcile();
    assert_eq!(report.shadowed, vec!["plan.md"]);
    settle(&mut nodes);
    assert_eq!(nodes[1].folder.text("Plan.md").as_deref(), Some("upper\n"));
    // The shadowed file is left alone.
    assert_eq!(nodes[0].folder.text("plan.md").as_deref(), Some("lower\n"));
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

/// Random edits in the folders, reconciles, meetings, and lost records of
/// what was applied; the folders end equal to one shared view.
#[test]
fn random_folder_edits_end_with_every_folder_in_step() {
    let seeds: u64 = std::env::var("PKM_MESH_SEEDS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(40);
    const PATHS: [&str; 6] = [
        "Plan.md",
        "plan.md",
        "Daily/2026-12-06.md",
        "daily/Notes.md",
        "photo.png",
        "Caf\u{e9}.md",
    ];
    for seed in 1..=seeds {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut nodes = nodes(&[false, true, false]);
        for step in 0..60 {
            let index = rng.below(nodes.len());
            let path = PATHS[rng.below(PATHS.len())];
            match rng.below(8) {
                0 => nodes[index].folder.remove(path),
                1 | 2 => {
                    let old = nodes[index].folder.text(path).unwrap_or_default();
                    nodes[index]
                        .folder
                        .put(path, &format!("{old}{seed} {step}\n"));
                }
                3 | 4 => {
                    nodes[index].reconcile();
                }
                5 => {
                    // Lost record of what was applied.
                    nodes[index].applied = Applied::default();
                }
                _ => {
                    let other = rng.below(nodes.len());
                    if other != index {
                        meet(&mut nodes, index, other);
                    }
                }
            }
        }
        settle(&mut nodes);
        // Files shadowed on Linux (two spellings of one name) stay out of
        // sync by design; drop them before comparing.
        for node in &mut nodes {
            let report = node.reconcile();
            for path in report.shadowed {
                node.folder.files.borrow_mut().remove(&path);
            }
        }
        settle(&mut nodes);
        assert_in_step(&nodes);
    }
}

/// The device crashes right after a reconcile and reopens from what it
/// saved: the folder already shows edits it took in, so they must have
/// been saved before the folder was touched, or they come back as
/// conflicting creations.
#[test]
fn a_device_that_crashes_after_reconciling_finds_its_folder_in_step() {
    let mut nodes = nodes(&[false, false]);
    nodes[0].folder.put("Plan.md", "v1\n");
    settle(&mut nodes);
    nodes[0].folder.put("Plan.md", "v2\n");
    nodes[0].folder.put("New.md", "new\n");
    nodes[0].reconcile();
    let saved = nodes[0].device.bytes().to_vec();
    let key = std::sync::Arc::clone(&nodes[0].device.key);
    nodes[0].device = Device::open(key, &saved).unwrap().0;
    nodes[0].reconcile();
    settle(&mut nodes);
    assert_in_step(&nodes);
    let paths: Vec<String> = nodes[1].folder.contents().into_keys().collect();
    assert_eq!(paths, vec!["New.md", "Plan.md"]);
    assert_eq!(nodes[1].folder.text("Plan.md").as_deref(), Some("v2\n"));
}

/// T17: two synced edits list as two mesh versions (newest first) on a
/// peer that received them, and the first version's bytes read back.
#[test]
fn two_synced_edits_list_as_two_mesh_versions() {
    let mut nodes = nodes(&[false, false]);
    nodes[0].folder.put("Plan.md", "first\n");
    settle(&mut nodes);
    nodes[0].folder.put("Plan.md", "second\n");
    settle(&mut nodes);
    let replica = &nodes[1].device.replica;
    let listed = replica.note_versions("Plan.md");
    assert_eq!(listed.len(), 2);
    assert_eq!(listed[0].size, 7);
    assert_eq!(listed[1].size, 6);
    let first = replica.read_note_version("Plan.md", &listed[1].revision);
    assert_eq!(first.as_deref(), Some(b"first\n".as_slice()));
}

fn lines(count: usize) -> Vec<String> {
    (0..count)
        .map(|n| format!("Line {n} as it was.\n"))
        .collect()
}

/// Both devices drop the bytes of everything old while they are together,
/// then write without each other, clean up again, and meet: what the merge
/// reads is still there on one of them.
#[test]
fn offline_edits_merge_after_both_devices_dropped_old_versions() {
    let mut nodes = nodes(&[false, false]);
    let mut text = lines(9);
    nodes[0].folder.put("Plan.md", &text.concat());
    settle(&mut nodes);
    for n in 0..60 {
        text[4] = format!("Written together {n}.\n");
        nodes[n % 2].folder.put("Plan.md", &text.concat());
        nodes[n % 2].reconcile();
        meet(&mut nodes, 0, 1);
        nodes[1 - n % 2].reconcile();
    }
    for node in &mut nodes {
        node.device.compact(0).unwrap();
    }
    for (index, line) in [(0, 1), (1, 7)] {
        let mut mine = text.clone();
        for n in 0..60 {
            mine[line] = format!("Offline on {index}, {n}.\n");
            nodes[index].folder.put("Plan.md", &mine.concat());
            nodes[index].reconcile();
        }
        nodes[index].device.compact(0).unwrap();
    }
    settle(&mut nodes);
    assert_in_step(&nodes);
    text[1] = "Offline on 0, 59.\n".into();
    text[7] = "Offline on 1, 59.\n".into();
    assert_eq!(nodes[0].folder.text("Plan.md"), Some(text.concat()));
    assert!(nodes[0].device.replica.pending_conflicts().is_empty());
}

/// A session that ends between the versions and the bytes a merge needs: the
/// note on disk stays as it is, also what is written there meanwhile, and the
/// next session merges all of it.
#[test]
fn a_note_whose_merge_lacks_bytes_stays_as_it_is_until_they_come() {
    let mut nodes = nodes(&[false, false, false]);
    let mut text = lines(9);
    nodes[0].folder.put("Plan.md", &text.concat());
    settle(&mut nodes);
    text[4] = "The version the third device leaves with.\n".into();
    nodes[0].folder.put("Plan.md", &text.concat());
    settle(&mut nodes);
    let mut offline = text.clone();
    offline[7] = "Written offline.\n".into();
    nodes[2].folder.put("Plan.md", &offline.concat());
    nodes[2].reconcile();
    for n in 0..100 {
        text[1] = format!("Meanwhile {n}.\n");
        nodes[0].folder.put("Plan.md", &text.concat());
        nodes[0].reconcile();
    }
    meet(&mut nodes, 0, 1);
    nodes[1].reconcile();
    for node in &mut nodes[..2] {
        node.device.compact(0).unwrap();
    }

    let (left, right) = nodes.split_at_mut(2);
    pkm_mesh::meet(
        &mut left[1].device.replica,
        &mut right[0].device.replica,
        None,
    )
    .unwrap();
    assert!(nodes[1].device.replica.is_waiting("Plan.md"));
    nodes[1].reconcile();
    assert_eq!(nodes[1].folder.text("Plan.md"), Some(text.concat()));
    text[8] = "Written while waiting.\n".into();
    nodes[1].folder.put("Plan.md", &text.concat());
    nodes[1].reconcile();
    assert_eq!(nodes[1].folder.text("Plan.md"), Some(text.concat()));

    settle(&mut nodes);
    assert_in_step(&nodes);
    text[7] = "Written offline.\n".into();
    assert_eq!(nodes[1].folder.text("Plan.md"), Some(text.concat()));
    assert!(nodes[1].device.replica.pending_conflicts().is_empty());
}

/// Versions given up are not listed, and are gone when asked for, not empty.
#[test]
fn listed_versions_can_be_read_and_dropped_ones_are_not_empty() {
    let mut nodes = nodes(&[false, false]);
    let mut revisions = Vec::new();
    for n in 0..200 {
        nodes[0].folder.put("Plan.md", &format!("Version {n}.\n"));
        nodes[0].reconcile();
        let newest = nodes[0].device.replica.note_versions("Plan.md").remove(0);
        revisions.push((newest.revision, format!("Version {n}.\n")));
    }
    nodes[0].device.compact(0).unwrap();
    let replica = &nodes[0].device.replica;
    let listed = replica.note_versions("Plan.md");
    assert!((16..=40).contains(&listed.len()), "{} listed", listed.len());
    for (revision, text) in &revisions {
        let is_listed = listed.iter().any(|version| version.revision == *revision);
        match replica.read_note_version("Plan.md", revision) {
            Some(bytes) => assert_eq!(bytes, text.as_bytes()),
            None => assert!(!is_listed, "{text} is listed and gone"),
        }
    }
    assert!(
        revisions
            .iter()
            .any(|(revision, _)| replica.read_note_version("Plan.md", revision).is_none()),
        "nothing was given up"
    );
}

/// `to` hears of everything `from` wrote, but not of the bytes of `lost`.
fn hears_without(from: &Device, to: &mut Device, lost: &str) {
    let mut entries = from.replica.missing_for(&to.replica.frontier());
    for entry in &mut entries {
        let bytes = entry.version.content_bytes();
        if bytes.is_some_and(|bytes| &*bytes == lost.as_bytes()) {
            let digest = entry.version.content.content_digest();
            entry.version.content = ContentCell::dropped_with_digest(true, digest);
        }
    }
    to.replica.receive_snapshot(&entries).unwrap();
}

/// The only device with a version is gone for good. While it may still come
/// back the note stays as it is; then the others are asked instead of waiting
/// for ever, and no file is deleted or written over with an older text.
#[test]
fn a_version_no_device_has_any_more_is_a_conflict_and_no_endless_wait() {
    use pkm_core::merge::ConflictChoice;
    for others_wrote in [true, false] {
        let mut nodes = nodes(&[false, false, false]);
        nodes[0].folder.put("Plan.md", "The text all have.\n");
        settle(&mut nodes);
        nodes[1].folder.put("Plan.md", "Lost with its device.\n");
        nodes[1].reconcile();
        let here = if others_wrote {
            nodes[0].folder.put("Plan.md", "Written here.\n");
            nodes[0].reconcile();
            "Written here.\n"
        } else {
            "The text all have.\n"
        };
        let (left, right) = nodes.split_at_mut(1);
        hears_without(
            &right[0].device,
            &mut left[0].device,
            "Lost with its device.\n",
        );
        meet(&mut nodes, 0, 2);
        for n in [0, 2] {
            nodes[n].reconcile();
            assert!(nodes[n].device.replica.is_waiting("Plan.md"));
            assert!(nodes[n].device.replica.pending_conflicts().is_empty());
        }
        assert_eq!(nodes[0].folder.text("Plan.md").as_deref(), Some(here));

        let gone = nodes[1].device.member_key();
        nodes[0].device.remove(gone).unwrap();
        for _ in 0..2 {
            meet(&mut nodes, 0, 2);
            nodes[0].reconcile();
            nodes[2].reconcile();
        }
        for n in [0, 2] {
            let replica = &nodes[n].device.replica;
            assert!(!replica.is_waiting("Plan.md"), "device {n} waits for ever");
            assert_eq!(replica.pending_conflicts().len(), 1, "device {n}");
            assert_eq!(nodes[n].folder.text("Plan.md").as_deref(), Some(here));
        }
        let replica = &mut nodes[0].device.replica;
        // There is nothing to keep of the other one.
        assert!(!replica.resolve_pending("Plan.md", ConflictChoice::KeepOther));
        assert!(replica.resolve_pending("Plan.md", ConflictChoice::KeepShown));
        nodes[0].reconcile();
        meet(&mut nodes, 0, 2);
        nodes[2].reconcile();
        for n in [0, 2] {
            let replica = &nodes[n].device.replica;
            assert!(replica.pending_conflicts().is_empty());
            assert_eq!(nodes[n].folder.text("Plan.md").as_deref(), Some(here));
        }
    }
}

/// Of a note that came without its bytes nothing can be shown. That is not a
/// deletion: a file of that name stays.
#[test]
fn a_note_nobody_can_read_deletes_no_file() {
    let mut nodes = nodes(&[false, false]);
    nodes[1].folder.put("Plan.md", "Lost.\n");
    nodes[1].reconcile();
    let (left, right) = nodes.split_at_mut(1);
    hears_without(&right[0].device, &mut left[0].device, "Lost.\n");
    let gone = nodes[1].device.member_key();
    nodes[0].device.remove(gone).unwrap();
    nodes[0].device.refresh_cutoffs();
    nodes[0].reconcile();
    assert_eq!(nodes[0].folder.text("Plan.md"), None);
    nodes[0].folder.put("Plan.md", "Written here.\n");
    for _ in 0..3 {
        nodes[0].reconcile();
        let text = nodes[0].folder.text("Plan.md");
        assert_eq!(text.as_deref(), Some("Written here.\n"));
    }
}

/// A folder that loses its last writes in a power cut, as a browser's can,
/// with [`Applied`] kept: after the restart, what the cut undid is written
/// again and never reaches the others as an edit or a deletion.
#[test]
fn a_power_cut_that_undoes_writes_is_no_edit() {
    for heals in [true, false] {
        let mut nodes = nodes(&[false, false]);
        for path in ["Old.md", "Back.md", "Own.md", "Edited.md", "Undone.md"] {
            nodes[0].folder.put(path, "one");
        }
        nodes[0].folder.put("Quick.md", "one\n");
        nodes[0].reconcile();
        meet(&mut nodes, 0, 1);
        nodes[1].reconcile();
        for (path, text) in [("Old.md", "two"), ("Back.md", "two"), ("New.md", "new")] {
            nodes[0].folder.put(path, text);
        }
        nodes[0].reconcile();
        meet(&mut nodes, 0, 1);

        let mut unsettled = Unsettled::default();
        nodes[1].folder.put("Mine.md", "mine");
        // The user's own edits, taken in the same pass.
        nodes[1].folder.put("Edited.md", "two");
        nodes[1].folder.put("Undone.md", "two");
        nodes[1].folder.put("Quick.md", "one\ntwo\nthree\n");
        let before = nodes[1].applied.clone();
        nodes[1].reconcile();
        unsettled.note(&before, &nodes[1].applied, 90_000, 100);
        assert_eq!(Unsettled::from_text(&unsettled.to_text()), unsettled);
        assert!(!unsettled.clone().settle(159), "not on the disk for sure");
        assert!(unsettled.clone().settle(160));

        // The cut: missing, as before, and begun but empty.
        nodes[1].folder.remove("Mine.md");
        nodes[1].folder.put("Back.md", "one");
        nodes[1].folder.put("Old.md", "");
        nodes[1].folder.remove("New.md");
        nodes[1].folder.put("Edited.md", "one");
        // A save between two passes, so nobody saw this text before.
        nodes[1].folder.put("Quick.md", "one\ntwo\n");
        // Edited by the user after the cut: an edit like any other.
        nodes[1].folder.put("Own.md", "own");
        nodes[1].folder.put("Undone.md", "one");
        let written = |path: &str| {
            Some(if path == "Own.md" || path == "Undone.md" {
                95_000
            } else {
                80_000
            })
        };
        if heals {
            let Node {
                device,
                folder,
                applied,
                ..
            } = &mut nodes[1];
            unsettled.heal(
                device,
                applied,
                &folder.list().unwrap(),
                &written,
                &folder.revision(b""),
            );
        }
        nodes[1].reconcile();
        meet(&mut nodes, 0, 1);
        nodes[0].reconcile();
        let expected = [
            ("Old.md", "two"),
            ("Back.md", "two"),
            ("New.md", "new"),
            ("Mine.md", "mine"),
            ("Edited.md", "two"),
        ];
        for (path, text) in expected {
            for node in &nodes {
                // The other half shows what the healing is for.
                assert_eq!(
                    node.folder.text(path).as_deref() == Some(text),
                    heals,
                    "{path}"
                );
            }
        }
        for node in &nodes {
            assert_eq!(node.folder.text("Own.md").as_deref(), Some("own"));
            assert_eq!(node.folder.text("Undone.md").as_deref(), Some("one"));
            // Merged or asked about, but the last line is not gone.
            let both = node.device.replica.pending_conflict("Quick.md");
            let asked = both.is_some_and(|both| (both.shown + &both.other).contains("three"));
            let shown = node.folder.text("Quick.md").unwrap();
            assert_eq!(asked || shown.contains("three"), heals, "{shown}");
        }
    }
}

/// A storage that loses no write says no time: a file that is back at its
/// earlier text is the user's undo.
#[test]
fn without_a_time_an_undo_stays() {
    let mut nodes = nodes(&[false]);
    nodes[0].folder.put("Undone.md", "one");
    nodes[0].reconcile();
    nodes[0].folder.put("Undone.md", "two");
    let before = nodes[0].applied.clone();
    nodes[0].reconcile();
    let mut unsettled = Unsettled::default();
    unsettled.note(&before, &nodes[0].applied, 90_000, 100);
    nodes[0].folder.put("Undone.md", "one");
    let Node {
        device,
        folder,
        applied,
        ..
    } = &mut nodes[0];
    let listed = folder.list().unwrap();
    unsettled.heal(device, applied, &listed, &|_| None, &folder.revision(b""));
    nodes[0].reconcile();
    assert_eq!(nodes[0].folder.text("Undone.md").as_deref(), Some("one"));
}

/// The tab closed while the mesh was filling a new file.
#[test]
fn a_file_that_was_only_begun_is_finished() {
    let mut nodes = nodes(&[false, false]);
    nodes[0].folder.put("New.md", "new");
    nodes[0].folder.put("Empty.md", "");
    nodes[0].reconcile();
    meet(&mut nodes, 0, 1);
    nodes[1].folder.put("New.md", "");
    let Node {
        device,
        folder,
        applied,
        ..
    } = &mut nodes[1];
    let listed = folder.list().unwrap();
    Unsettled::default().heal(device, applied, &listed, &|_| None, &folder.revision(b""));
    nodes[1].reconcile();
    meet(&mut nodes, 0, 1);
    nodes[0].reconcile();
    for node in &nodes {
        assert_eq!(node.folder.text("New.md").as_deref(), Some("new"));
        assert_eq!(node.folder.text("Empty.md").as_deref(), Some(""));
    }
}

/// A browser out of space: a new file is made, but its text does not fit, and
/// the empty file cannot be taken away again.
struct Full<'a>(&'a Folder);

impl Disk for Full<'_> {
    type Error = Refused;
    fn list(&self) -> Result<Vec<(String, String)>, Refused> {
        self.0.list()
    }
    fn read(&self, path: &str) -> Result<Vec<u8>, Refused> {
        self.0.read(path)
    }
    fn write(&self, path: &str, _: &[u8], expected: Option<&str>) -> Result<(), Refused> {
        if expected.is_none() {
            self.0.put(path, "");
        }
        Err(Refused::Changed)
    }
    fn rename(&self, _: &str, _: &str, _: &str) -> Result<(), Refused> {
        Err(Refused::Changed)
    }
    fn delete(&self, path: &str, expected: &str) -> Result<(), Refused> {
        self.0.delete(path, expected)
    }
    fn revision(&self, bytes: &[u8]) -> String {
        self.0.revision(bytes)
    }
}

#[test]
fn a_file_that_did_not_fit_never_empties_the_note_elsewhere() {
    // Which side of a conflict is shown depends on the hashes.
    for round in 0..16 {
        let text = format!("new {round}\n");
        let mut nodes = nodes(&[false, false]);
        nodes[0].folder.put("New.md", &text);
        nodes[0].reconcile();
        meet(&mut nodes, 0, 1);
        for _ in 0..3 {
            let Node {
                device,
                folder,
                applied,
                ..
            } = &mut nodes[1];
            applied.finish_begun(device, &folder.list().unwrap(), &folder.revision(b""));
            assert!(reconcile(device, applied, &Full(folder), &mut |_| Ok(())).is_err());
            assert_eq!(folder.text("New.md").as_deref(), Some(""));
            meet(&mut nodes, 0, 1);
            nodes[0].reconcile();
        }
        // Space again. An empty note of the user's own stays one.
        nodes[1].folder.put("Own.md", "");
        let Node {
            device,
            folder,
            applied,
            ..
        } = &mut nodes[1];
        applied.finish_begun(device, &folder.list().unwrap(), &folder.revision(b""));
        nodes[1].reconcile();
        meet(&mut nodes, 0, 1);
        nodes[0].reconcile();
        for node in &nodes {
            assert_eq!(node.folder.text("New.md"), Some(text.clone()));
            assert_eq!(node.folder.text("Own.md").as_deref(), Some(""));
            assert!(node.device.replica.pending_conflicts().is_empty());
        }
    }
}

/// Let in, but cut off before the first session brought word of it: nobody
/// takes its writes yet, not even its own view.
#[test]
fn a_device_cut_off_before_its_approval_keeps_its_files() {
    let root = RecoveryKit::generate().root_key("pass");
    let mut first = Device::first(&root, "Desk");
    let new = Device::joining(first.roster.create_op().clone()).unwrap();
    first.approve(new.member_key(), "New").unwrap();
    first
        .replica
        .write_based("Theirs.md", Some(b"theirs\n".to_vec()), &[]);
    let mut node = Node {
        device: new,
        folder: Folder::new(false),
        applied: Applied::default(),
        saved: Vec::new(),
    };
    first
        .replica
        .write_based("Both.md", Some(b"the desk's\n".to_vec()), &[]);
    for path in ["Mine.md", "Never touched.md", "Both.md", "Gone.md"] {
        node.folder.put(path, &format!("mine: {path}\n"));
    }
    node.reconcile();
    for round in 0..3 {
        node.reconcile();
        // As after a start, and after a session that failed.
        node.device.refresh_cutoffs();
        // As a large folder's log is, which gives up bytes nobody can see.
        node.device.compact(0).unwrap();
        node.folder.remove("Gone.md");
        let text = format!("mine {round}\n");
        node.folder.put("Mine.md", &text);
        node.reconcile();
        assert_eq!(node.folder.text("Mine.md"), Some(text));
    }
    connect(&mut first, &mut node.device, None).unwrap();
    node.device.refresh_cutoffs();
    node.reconcile();
    connect(&mut first, &mut node.device, None).unwrap();
    assert_eq!(node.folder.text("Theirs.md").as_deref(), Some("theirs\n"));
    assert_eq!(node.folder.text("Mine.md").as_deref(), Some("mine 2\n"));
    assert_eq!(first.replica.view()["Mine.md"], b"mine 2\n");
    assert_eq!(
        first.replica.view()["Never touched.md"],
        b"mine: Never touched.md\n"
    );
    for replica in [&first.replica, &node.device.replica] {
        assert!(!replica.view().contains_key("Gone.md"), "deleted here");
        assert!(!replica.is_waiting("Mine.md") && !replica.is_waiting("Never touched.md"));
        let [conflict] = &replica.pending_conflicts()[..] else {
            panic!("one conflict");
        };
        let mut texts = [conflict.shown.clone(), conflict.other.clone()];
        texts.sort();
        assert_eq!(texts, ["mine: Both.md\n", "the desk's\n"], "both are there");
    }
}

/// Where the user's AI requests go is nobody else's business in a shared
/// notebook: the file stays, also where an earlier version of the app had
/// already sent one.
#[test]
fn ai_connection_files_stay_on_their_device() {
    let mut nodes = nodes(&[false, false]);
    let main = ".frostflake/connections/main.json";
    nodes[0].folder.put(main, "the desk's");
    nodes[0]
        .folder
        .put(".frostflake/assistants/anna.md", "Anna");
    // One that is in the log already, as earlier versions put it there.
    let agent = ".frostflake/connections/agent-anna.json";
    nodes[0]
        .device
        .replica
        .write(agent, Some(b"from before".to_vec()));
    settle(&mut nodes);
    assert_eq!(
        nodes[1].folder.text(".frostflake/assistants/anna.md"),
        Some("Anna".into())
    );
    assert_eq!(nodes[1].folder.text(main), None);
    assert_eq!(nodes[1].folder.text(agent), None);
    assert!(!nodes[1].device.replica.view().contains_key(main));
    // One of its own is neither replaced nor taken for a deletion.
    nodes[1].folder.put(main, "the phone's");
    settle(&mut nodes);
    nodes[1].folder.remove(main);
    settle(&mut nodes);
    assert_eq!(nodes[0].folder.text(main), Some("the desk's".into()));
}

/// A folder of equal files moves in one folder while another device writes in
/// one of them: the text goes along with that file, and all of them stay.
#[test]
fn a_moved_folder_of_equal_files_takes_an_edit_along() {
    let mut nodes = nodes(&[false, true]);
    let names = ["One.md", "Two.md", "Three.md"];
    for name in names {
        nodes[0].folder.put(&format!("Old/{name}"), "");
    }
    settle(&mut nodes);
    for name in names {
        let folder = &nodes[0].folder;
        folder.rename_outside(&format!("Old/{name}"), &format!("New/{name}"));
    }
    nodes[1].folder.put("Old/Two.md", "words\n");
    settle(&mut nodes);
    assert_in_step(&nodes);
    let wanted = [
        ("New/One.md", ""),
        ("New/Three.md", ""),
        ("New/Two.md", "words\n"),
    ];
    let wanted = wanted.map(|(path, text)| (path.to_owned(), text.as_bytes().to_vec()));
    assert_eq!(nodes[1].folder.contents(), BTreeMap::from(wanted));
}

/// Many equal files, renamed, deleted and written on by three devices in random
/// order: what nobody renamed or deleted is still there.
#[test]
fn files_nobody_touched_stay_whatever_happens_to_equal_ones() {
    for seed in 1..=60 {
        let mut rng = Rng(seed * 7919);
        let mut nodes = nodes(&[false, true, false]);
        for index in 0..8 {
            let maker = rng.below(3);
            nodes[maker]
                .folder
                .put(&format!("N{index}.md"), ["", "same\n"][index % 2]);
        }
        settle(&mut nodes);
        let mut gone = BTreeSet::new();
        for step in 0..14 {
            let at = rng.below(3);
            let files: Vec<String> = nodes[at].folder.contents().into_keys().collect();
            let file = &files[rng.below(files.len())];
            match rng.below(5) {
                0 => {
                    nodes[at].folder.remove(file);
                    gone.insert(file.clone());
                }
                1 | 2 => {
                    nodes[at]
                        .folder
                        .rename_outside(file, &format!("R{step}.md"));
                    gone.insert(file.clone());
                }
                3 => nodes[at].folder.put(file, &format!("by {at} in {step}\n")),
                _ => meet(&mut nodes, at, (at + 1) % 3),
            }
            if nodes[at].folder.contents().is_empty() {
                break;
            }
            if rng.below(2) == 0 {
                nodes[at].reconcile();
            }
        }
        settle(&mut nodes);
        assert_in_step(&nodes);
        let left = nodes[0].folder.contents();
        for path in (0..8).map(|index| format!("N{index}.md")) {
            assert!(
                gone.contains(&path) || left.contains_key(&path),
                "seed {seed}: {path}"
            );
        }
    }
}

/// Three devices write, rename and meet in random order, and nobody deletes
/// anything: every line written is in a file at the end, or in a side of a
/// conflict the user is asked about.
#[test]
fn every_line_written_stays_while_files_are_renamed() {
    for seed in 1..=150 {
        let mut rng = Rng(seed * 104_729);
        let mut nodes = nodes(&[false, true, false]);
        let start: String = (0..12).map(|line| format!("line {line}\n\n")).collect();
        nodes[0].folder.put("N0.md", &start);
        nodes[0].folder.put("N1.md", &start);
        settle(&mut nodes);
        let mut written = Vec::new();
        for step in 0..16 {
            let at = rng.below(3);
            let files: Vec<String> = nodes[at].folder.contents().into_keys().collect();
            let file = &files[rng.below(files.len())];
            match rng.below(4) {
                0 | 1 => {
                    let mark = format!("[{at} in {step}]");
                    let text = nodes[at].folder.text(file).unwrap();
                    let mut lines: Vec<&str> = text.split_inclusive('\n').collect();
                    let place = rng.below(12) * 2;
                    let line = format!("{mark}\n\n");
                    lines.insert(place.min(lines.len()), &line);
                    nodes[at].folder.put(file, &lines.concat());
                    written.push(mark);
                }
                2 => {
                    let to = format!("R{step}.md");
                    nodes[at].folder.rename_outside(file, &to);
                }
                _ => {
                    let other = (at + 1 + rng.below(2)) % 3;
                    meet(&mut nodes, at, other);
                }
            }
            nodes[at].reconcile();
        }
        settle(&mut nodes);
        assert_in_step(&nodes);
        let replica = &nodes[0].device.replica;
        let mut texts: Vec<String> = nodes[0]
            .folder
            .contents()
            .into_values()
            .map(|bytes| String::from_utf8(bytes).unwrap())
            .collect();
        // Of more than two sides the later ones are asked about in turn.
        for record in replica.pending_conflicts() {
            let sides = replica.heads(&record.path).into_iter();
            let sides = sides.filter_map(|id| replica.version_content(&id));
            texts.extend(sides.map(|bytes| String::from_utf8_lossy(&bytes).into_owned()));
        }
        for mark in written {
            let kept = texts.iter().any(|text| text.contains(&mark));
            assert!(kept, "seed {seed}: {mark} is gone");
        }
    }
}
