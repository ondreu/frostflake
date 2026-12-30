//! Mesh churn at the disk level (bug B1, `docs/bugs/2026-12-11-sync.md`):
//! three devices whose vaults are edited directly on disk (create, append,
//! same-line edit, rename, delete, case rename, small attachments), meeting
//! in sessions that sometimes drop part way, reconciles that sometimes
//! abort mid-pass because the user edited a file between the scan and the
//! write, and devices that "crash" (reopen from their saved bytes, applied
//! record sometimes lost) in between. After the churn stops, a quiet settle
//! (reconcile + meet rounds until nothing changes) must leave every folder
//! byte-identical to one shared view.
//!
//! The in-memory `Folder` mirrors `tests/disk.rs` (Linux semantics: names
//! are exact), plus a one-shot sabotage: the next write to a chosen path
//! first applies an external edit, so the reconcile's revision-checked
//! write is refused exactly as `Vault` refuses a stale write.

use std::{cell::RefCell, collections::BTreeMap};

use pkm_core::paths::path_key;
use pkm_mesh::{
    Device, RecoveryKit, connect,
    disk::{Applied, Disk, Report, reconcile},
};
use sha2::{Digest, Sha256};

#[derive(Debug, PartialEq, Eq)]
enum Refused {
    Changed,
    Exists,
    Missing,
}

struct Folder {
    files: RefCell<BTreeMap<String, Vec<u8>>>,
    /// On the next write to this path, apply this external edit first.
    sabotage: RefCell<Option<(String, Vec<u8>)>>,
}

impl Folder {
    fn new() -> Self {
        Self {
            files: RefCell::new(BTreeMap::new()),
            sabotage: RefCell::new(None),
        }
    }
    fn put(&self, path: &str, bytes: &[u8]) {
        self.files
            .borrow_mut()
            .insert(path.to_owned(), bytes.to_vec());
    }
    fn put_text(&self, path: &str, text: &str) {
        self.put(path, text.as_bytes());
    }
    fn remove(&self, path: &str) {
        self.files.borrow_mut().remove(path);
    }
    fn rename_outside(&self, from: &str, to: &str) {
        let bytes = self.files.borrow_mut().remove(from).expect("renamed file");
        self.files.borrow_mut().insert(to.to_owned(), bytes);
    }
    fn contents(&self) -> BTreeMap<String, Vec<u8>> {
        self.files.borrow().clone()
    }
    fn text(&self, path: &str) -> Option<String> {
        self.files
            .borrow()
            .get(path)
            .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
    }
    /// The next write to `path` races with this external edit.
    fn sabotage_next_write(&self, path: &str, bytes: Vec<u8>) {
        *self.sabotage.borrow_mut() = Some((path.to_owned(), bytes));
    }
}

impl Disk for Folder {
    type Error = Refused;
    fn list(&self) -> Result<Vec<(String, String)>, Refused> {
        Ok(self
            .files
            .borrow()
            .iter()
            .map(|(path, bytes)| (path.clone(), self.revision(bytes)))
            .collect())
    }
    fn read(&self, path: &str) -> Result<Vec<u8>, Refused> {
        self.files
            .borrow()
            .get(path)
            .cloned()
            .ok_or(Refused::Missing)
    }
    fn write(&self, path: &str, bytes: &[u8], expected: Option<&str>) -> Result<(), Refused> {
        if let Some((at, edited)) = self.sabotage.borrow_mut().take()
            && at == path
        {
            self.put(path, &edited);
        }
        let current = self.files.borrow().get(path).cloned();
        match (&current, expected) {
            (None, None) => {}
            (Some(_), None) => return Err(Refused::Exists),
            (Some(actual), Some(expected)) if self.revision(actual) == expected => {}
            _ => return Err(Refused::Changed),
        }
        self.files
            .borrow_mut()
            .insert(path.to_owned(), bytes.to_vec());
        Ok(())
    }
    fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), Refused> {
        let current = self.files.borrow().get(from).cloned();
        match &current {
            Some(bytes) if self.revision(bytes) == expected => {}
            _ => return Err(Refused::Changed),
        }
        if to != from && self.files.borrow().contains_key(to) {
            return Err(Refused::Exists);
        }
        let bytes = self.files.borrow_mut().remove(from).unwrap();
        self.files.borrow_mut().insert(to.to_owned(), bytes);
        Ok(())
    }
    fn delete(&self, path: &str, expected: &str) -> Result<(), Refused> {
        let current = self.files.borrow().get(path).cloned();
        match &current {
            Some(bytes) if self.revision(bytes) == expected => {}
            _ => return Err(Refused::Changed),
        }
        self.files.borrow_mut().remove(path);
        Ok(())
    }
    fn revision(&self, bytes: &[u8]) -> String {
        Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }
}

/// A device with its vault folder, its applied record, and the bytes it
/// would have saved (its `mesh.log` as the native layer keeps them).
struct Node {
    device: Device,
    folder: Folder,
    applied: Applied,
    saved: Vec<u8>,
}

impl Node {
    fn reconcile(&mut self) -> Result<Report, pkm_mesh::disk::ReconcileError<Refused>> {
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
    }
    /// Kill -9 and restart: reopen from the saved bytes; the applied
    /// record on disk may be the old one (the save after the crashed pass
    /// never happened).
    fn crash_restart(&mut self, applied_before: Option<Applied>) {
        let key = std::sync::Arc::clone(&self.device.key);
        let saved = self.saved.clone();
        let (device, kept) = Device::open(key, &saved).expect("reopen saved device");
        assert_eq!(kept, saved.len(), "saved bytes must replay whole");
        self.device = device;
        if let Some(applied) = applied_before {
            self.applied = applied;
        }
    }
}

fn nodes(count: usize) -> Vec<Node> {
    let root = RecoveryKit::generate().root_key("pass");
    let mut first = Device::first(&root, "Device 0");
    let mut devices = Vec::new();
    for index in 1..count {
        let mut device = Device::joining(first.roster.create_op().clone()).unwrap();
        first
            .approve(device.member_key(), &format!("Device {index}"))
            .unwrap();
        connect(&mut first, &mut device, None).unwrap();
        devices.push(device);
    }
    devices.insert(0, first);
    devices
        .into_iter()
        .map(|mut device| {
            // What `MeshState::create` flushes before the device is used:
            // the create op (and anything pairing exchanged) is durable, so
            // a crash reopens from it.
            device.sync();
            let saved = device.bytes().to_vec();
            Node {
                device,
                folder: Folder::new(),
                applied: Applied::default(),
                saved,
            }
        })
        .collect()
}

fn meet(nodes: &mut [Node], i: usize, j: usize, limit: Option<usize>) {
    let (low, high) = (i.min(j), i.max(j));
    let (left, right) = nodes.split_at_mut(high);
    let _ = connect(&mut left[low].device, &mut right[0].device, limit);
    // What a session saved is durable on both sides now.
    for node in [&mut left[low], &mut right[0]] {
        node.saved = node.device.bytes().to_vec();
    }
}

/// Reconcile + full meetings until a whole round changes nothing. A quiet
/// settle has no external edits left, so any armed race is spent.
fn settle(nodes: &mut [Node]) {
    for node in nodes.iter_mut() {
        *node.folder.sabotage.borrow_mut() = None;
    }
    for _ in 0..12 {
        let mut changed = false;
        for node in nodes.iter_mut() {
            let before = node.device.replica.frontier();
            let report = node.reconcile().expect("settle reconcile");
            if !report.taken.is_empty()
                || !report.written.is_empty()
                || node.device.replica.frontier() != before
            {
                changed = true;
            }
        }
        for i in 0..nodes.len() {
            for j in i + 1..nodes.len() {
                meet(nodes, i, j, None);
            }
        }
        if !changed {
            // One last reconcile pass delivers what the meetings brought in;
            // if it still writes or takes, the next round absorbs it.
            let mut quiet = true;
            for node in nodes.iter_mut() {
                let report = node.reconcile().expect("settle reconcile");
                if !report.taken.is_empty() || !report.written.is_empty() {
                    quiet = false;
                }
            }
            if quiet {
                return;
            }
        }
    }
    panic!("did not settle");
}

/// Every folder holds exactly its device's view, and all views agree.
/// Keys are compared per `path_key` so a case-spelling difference that the
/// folder layer legitimately keeps cannot hide a byte difference.
fn assert_converged(nodes: &[Node], context: &str) {
    let by_key = |files: &BTreeMap<String, Vec<u8>>| -> BTreeMap<String, Vec<u8>> {
        files
            .iter()
            .map(|(path, bytes)| (path_key(path), bytes.clone()))
            .collect()
    };
    let view = by_key(&nodes[0].device.replica.view());
    for (index, node) in nodes.iter().enumerate() {
        assert_eq!(
            by_key(&node.device.replica.view()),
            view,
            "{context}: device {index} shows a different view"
        );
        assert_eq!(
            by_key(&node.folder.contents()),
            view,
            "{context}: device {index} folder differs from the shared view"
        );
    }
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

const PATHS: [&str; 8] = [
    "Notes/Plan.md",
    "Daily.md",
    "plan.md",
    "Notes/Ideas.md",
    "photo.png",
    "Big.bin",
    "Old.md",
    "Renamed.md",
];

fn append_line(node: &Node, path: &str, step: usize, who: &str) {
    let old = node.folder.text(path).unwrap_or_default();
    node.folder
        .put_text(path, &format!("{old}{who} step {step}\n"));
}

/// One churn run: random folder edits (including renames), reconciles that
/// race with an external edit, sessions that drop after a few items, and
/// kill-restarts. Ends with a quiet settle and a byte-exact comparison.
fn churn(seed: u64, steps: usize) {
    let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let mut nodes = nodes(3);
    for step in 0..steps {
        let index = rng.below(nodes.len());
        let path = PATHS[rng.below(PATHS.len())];
        match rng.below(14) {
            0 => nodes[index].folder.remove(path),
            1..=3 => append_line(&nodes[index], path, step, &format!("d{index}")),
            4 => {
                // Same-line edit: replace the whole content.
                nodes[index]
                    .folder
                    .put_text(path, &format!("d{index} same-line {step}\n"));
            }
            5 => {
                // Attachment-ish binary, small here (the 20 MiB case is the
                // process harness; the mechanism must not depend on size).
                let bytes: Vec<u8> = (0..64u8)
                    .map(|byte| byte.wrapping_add(step as u8))
                    .collect();
                nodes[index].folder.put(path, &bytes);
            }
            6 => {
                // Rename in the folder (same bytes at the new path).
                let to = PATHS[rng.below(PATHS.len())];
                if nodes[index].folder.files.borrow().contains_key(path)
                    && !nodes[index].folder.files.borrow().contains_key(to)
                {
                    nodes[index].folder.rename_outside(path, to);
                }
            }
            7 => {
                // Reconcile races an external edit of a file in the view.
                let view: Vec<String> = nodes[index].device.replica.view().into_keys().collect();
                if !view.is_empty() {
                    let victim = view[rng.below(view.len())].clone();
                    let edited = format!("d{index} raced-edit {step}\n");
                    nodes[index]
                        .folder
                        .sabotage_next_write(&victim, edited.into_bytes());
                }
                let _ = nodes[index].reconcile();
            }
            8 | 9 => {
                let _ = nodes[index].reconcile();
            }
            10 => {
                // Lost applied record (damaged or never saved).
                nodes[index].applied = Applied::default();
            }
            11 => {
                // Kill -9 + restart from saved bytes; applied may roll back
                // to what it was before the last pass.
                let before = nodes[index].applied.clone();
                let lost = rng.below(2) == 0;
                nodes[index].crash_restart(lost.then_some(before));
            }
            _ => {
                let other = rng.below(nodes.len());
                if other != index {
                    // Sessions drop after a few membership/history items.
                    let limit = (rng.below(3) == 0).then(|| rng.below(4));
                    meet(&mut nodes, index, other, limit);
                }
            }
        }
    }
    settle(&mut nodes);
    assert_converged(&nodes, &format!("seed {seed}"));
}

#[test]
fn churn_seed_42_converges_after_quiet_settle() {
    churn(42, 250);
}

#[test]
fn churn_random_schedules_converge() {
    let seeds: u64 = std::env::var("PKM_MESH_SEEDS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(12);
    for seed in 1..=seeds {
        churn(seed, 180);
    }
}

/// One generated churn operation (see [`churn`] for the fixed-seed driver).
#[derive(Debug, Clone, Copy)]
enum Op {
    Delete(u8, u8),
    Append(u8, u8),
    SameLine(u8, u8),
    Binary(u8, u8),
    Rename(u8, u8, u8),
    RacedReconcile(u8, u8),
    Reconcile(u8),
    LoseApplied(u8),
    CrashRestart(u8, bool),
    Meet(u8, u8, Option<u8>),
}

fn op_strategy() -> impl proptest::strategy::Strategy<Value = Op> {
    use proptest::prelude::*;
    let who = 0u8..3;
    let file = 0u8..PATHS.len() as u8;
    prop_oneof![
        (who.clone(), file.clone()).prop_map(|(w, f)| Op::Delete(w, f)),
        (who.clone(), file.clone()).prop_map(|(w, f)| Op::Append(w, f)),
        (who.clone(), file.clone()).prop_map(|(w, f)| Op::SameLine(w, f)),
        (who.clone(), file.clone()).prop_map(|(w, f)| Op::Binary(w, f)),
        (who.clone(), file.clone(), file.clone()).prop_map(|(w, from, to)| Op::Rename(w, from, to)),
        (who.clone(), file.clone()).prop_map(|(w, f)| Op::RacedReconcile(w, f)),
        who.clone().prop_map(Op::Reconcile),
        who.clone().prop_map(Op::LoseApplied),
        (who.clone(), proptest::bool::ANY).prop_map(|(w, keep)| Op::CrashRestart(w, keep)),
        (who.clone(), who.clone(), proptest::option::of(0u8..4))
            .prop_map(|(a, b, limit)| Op::Meet(a, b, limit)),
    ]
}

/// Runs a generated op sequence (with its aborts and crashes) and settles.
fn run_ops(ops: &[Op]) {
    let mut nodes = nodes(3);
    for (step, op) in ops.iter().enumerate() {
        // `at` cannot borrow `nodes`: the node count is fixed at 3.
        let at = |idx: u8| (idx as usize) % 3;
        let path = |idx: u8| PATHS[(idx as usize) % PATHS.len()];
        match *op {
            Op::Delete(w, f) => nodes[at(w)].folder.remove(path(f)),
            Op::Append(w, f) => append_line(&nodes[at(w)], path(f), step, &format!("d{}", at(w))),
            Op::SameLine(w, f) => nodes[at(w)]
                .folder
                .put_text(path(f), &format!("d{} same-line {step}\n", at(w))),
            Op::Binary(w, f) => {
                let bytes: Vec<u8> = (0..48u8)
                    .map(|byte| byte.wrapping_add(step as u8))
                    .collect();
                nodes[at(w)].folder.put(path(f), &bytes);
            }
            Op::Rename(w, from, to) => {
                let node = &nodes[at(w)];
                let (src, dst) = (path(from), path(to));
                if src != dst && node.folder.files.borrow().contains_key(src) {
                    node.folder.rename_outside(src, dst);
                }
            }
            Op::RacedReconcile(w, f) => {
                let node = &mut nodes[at(w)];
                let view: Vec<String> = node.device.replica.view().into_keys().collect();
                if !view.is_empty() {
                    let victim = view[(f as usize) % view.len()].clone();
                    node.folder.sabotage_next_write(
                        &victim,
                        format!("d{} raced-edit {step}\n", at(w)).into_bytes(),
                    );
                }
                let _ = node.reconcile();
            }
            Op::Reconcile(w) => {
                let _ = nodes[at(w)].reconcile();
            }
            Op::LoseApplied(w) => nodes[at(w)].applied = Applied::default(),
            Op::CrashRestart(w, keep) => {
                let node = &mut nodes[at(w)];
                let before = (!keep).then(|| node.applied.clone());
                node.crash_restart(before);
            }
            Op::Meet(a, b, limit) => {
                let (i, j) = (at(a), at(b));
                if i != j {
                    meet(&mut nodes, i, j, limit.map(|value| value as usize));
                }
            }
        }
    }
    settle(&mut nodes);
    assert_converged(&nodes, "proptest");
}

proptest::proptest! {
    #![proptest_config(proptest::prelude::ProptestConfig::with_cases(48))]

    #[test]
    fn random_ops_with_aborts_and_crashes_converge_after_settle(
        ops in proptest::collection::vec(op_strategy(), 0..90),
    ) {
        run_ops(&ops);
    }
}

/// Found by the test above on December 30: every second run left two devices
/// that never synced again (the devices' keys decide whose changes go first).
#[test]
fn a_file_renamed_there_and_back_does_not_stop_the_sync() {
    let ops = [
        Op::Append(2, 0),
        Op::RacedReconcile(2, 4),
        Op::Meet(2, 0, None),
        Op::Reconcile(0),
        Op::Rename(0, 0, 4),
        Op::Reconcile(0),
        Op::Rename(0, 4, 0),
        Op::Binary(2, 6),
        Op::Binary(0, 1),
        Op::Append(2, 5),
        Op::RacedReconcile(0, 1),
        Op::Meet(0, 1, None),
        Op::Binary(1, 1),
        Op::RacedReconcile(1, 4),
        Op::SameLine(1, 1),
    ];
    for _ in 0..16 {
        run_ops(&ops);
    }
}

/// A note from another device, deleted here and put back as it was, is the
/// version its own deletion descends from. A third device that has the note
/// must get both, and what others built on them.
#[test]
fn a_deleted_note_put_back_as_it_was_reaches_every_device() {
    let put = |node: &mut Node, path: &str, text: Option<&str>| {
        // A new file is based on nothing, a deletion on what was there.
        let base = match text {
            Some(_) => Vec::new(),
            None => node.device.replica.shows(path),
        };
        let bytes = text.map(|text| text.as_bytes().to_vec());
        node.device.replica.write_based(path, bytes, &base);
    };
    for _ in 0..8 {
        let mut nodes = nodes(3);
        put(&mut nodes[2], "Plan.md", Some("plan\n"));
        meet(&mut nodes, 1, 2, None);
        put(&mut nodes[1], "Plan.md", None);
        put(&mut nodes[1], "Plan.md", Some("plan\n"));
        put(&mut nodes[1], "Daily.md", Some("day\n"));
        meet(&mut nodes, 0, 1, None);
        let later = Some(b"day two\n".to_vec());
        nodes[0].device.replica.write("Daily.md", later);
        for (left, right) in [(0, 2), (1, 2), (0, 1)] {
            let (low, high) = nodes.split_at_mut(right);
            connect(&mut low[left].device, &mut high[0].device, None).expect("they sync");
        }
        let views: Vec<_> = nodes
            .iter()
            .map(|node| node.device.replica.view())
            .collect();
        assert_eq!(views[0].get("Daily.md").unwrap(), b"day two\n");
        assert!(views.iter().all(|view| *view == views[0]));
        // What each of them saved opens again.
        for node in &mut nodes {
            node.device.sync();
            node.saved = node.device.bytes().to_vec();
            node.crash_restart(None);
            assert_eq!(node.device.replica.view(), views[0]);
        }
    }
}

/// A log written before that was mended may have an entry before the one it
/// builds on. It opens, with everything in it.
#[test]
fn a_log_in_the_wrong_order_still_opens() {
    use pkm_mesh::store::{Record, frame};
    let mut nodes = nodes(2);
    let write = |node: &mut Node, text: &str| {
        let bytes = Some(text.as_bytes().to_vec());
        node.device.replica.write("Plan.md", bytes);
    };
    write(&mut nodes[0], "one\n");
    meet(&mut nodes, 0, 1, None);
    write(&mut nodes[1], "two\n");
    write(&mut nodes[1], "three\n");
    let device = &nodes[1].device;
    let mut bytes = Vec::new();
    for op in device.roster_ordered_ops() {
        bytes.extend(frame(&Record::Op(op)));
    }
    let mut entries = device.replica.all_entries_in_order();
    entries.reverse();
    for entry in entries {
        bytes.extend(frame(&Record::Entry(entry)));
    }
    let key = std::sync::Arc::clone(&device.key);
    let (opened, kept) = Device::open(key, &bytes).expect("it opens");
    assert_eq!(kept, bytes.len());
    assert_eq!(opened.replica.view(), device.replica.view());
}

/// Reading late entries again must not let a damaged one pass: a second entry
/// at a place of the log, a signature that is not the author's, or an entry
/// whose parent is nowhere.
#[test]
fn a_damaged_log_in_the_wrong_order_does_not_open() {
    use pkm_mesh::store::{Record, frame};
    let mut nodes = nodes(1);
    let key = std::sync::Arc::clone(&nodes[0].device.key);
    let device = &mut nodes[0].device;
    device.replica.write("Plan.md", Some(b"one\n".to_vec()));
    let mut fork = device.clone();
    fork.replica.write("Plan.md", Some(b"other\n".to_vec()));
    device.replica.write("Plan.md", Some(b"two\n".to_vec()));
    let good = device.replica.all_entries_in_order();
    let forked = fork.replica.all_entries_in_order().pop().unwrap();
    let mut unsigned = good[1].clone();
    unsigned.signature[7] ^= 1;
    let open = |entries: &[&pkm_mesh::Entry]| {
        let mut bytes = Vec::new();
        for op in device.roster_ordered_ops() {
            bytes.extend(frame(&Record::Op(op)));
        }
        for entry in entries {
            bytes.extend(frame(&Record::Entry((*entry).clone())));
        }
        Device::open(std::sync::Arc::clone(&key), &bytes).is_ok()
    };
    assert!(open(&[&good[1], &good[0]]));
    assert!(open(&[&good[1], &good[0], &good[1]]), "the same one twice");
    for damaged in [&forked, &unsigned] {
        assert!(!open(&[damaged, &good[0], &good[1]]));
        assert!(!open(&[&good[1], damaged, &good[0]]));
        assert!(!open(&[&good[0], &good[1], damaged]));
    }
    assert!(!open(&[&good[1]]), "the one before it is missing");
}
