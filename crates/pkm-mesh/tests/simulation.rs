//! Several in-process devices that edit, delete, and meet in random orders
//! (Iris's list of simulation tests, items 1 to 7 and 9; membership and
//! signatures come later).

use std::collections::BTreeMap;

use pkm_core::paths::path_key;
use pkm_mesh::{Replica, SyncError, meet};

/// A small deterministic generator, so a failing seed can be replayed.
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

fn text(view: &BTreeMap<String, Vec<u8>>, path: &str) -> Option<String> {
    view.get(path)
        .map(|bytes| String::from_utf8(bytes.clone()).unwrap())
}

fn write(replica: &mut Replica, path: &str, content: &str) {
    replica.write(path, Some(content.as_bytes().to_vec()));
}

/// Renames as a vault folder does: the new file goes on from the old one.
fn rename(replica: &mut Replica, from: &str, to: &str) {
    let bytes = replica.view()[from].clone();
    let shown = replica.shows(from);
    replica.write_based(to, Some(bytes), &shown);
    replica.write_based(from, None, &shown);
}

/// Every pair meets until nothing changes.
fn settle(devices: &mut [Replica]) {
    for _ in 0..devices.len() {
        for i in 0..devices.len() {
            for j in i + 1..devices.len() {
                let (left, right) = devices.split_at_mut(j);
                meet(&mut left[i], &mut right[0], None).unwrap();
            }
        }
    }
}

fn assert_converged(devices: &[Replica]) {
    let first = devices[0].view();
    assert_one_file_per_identity(&first);
    for device in &devices[1..] {
        assert_eq!(device.view(), first, "{:?} differs", device.author());
    }
}

/// Windows and Android cannot hold two files whose names differ only in
/// case or Unicode form, so no view may show two.
fn assert_one_file_per_identity(view: &BTreeMap<String, Vec<u8>>) {
    let mut keys = BTreeMap::new();
    for path in view.keys() {
        if let Some(other) = keys.insert(path_key(path), path) {
            panic!("{other:?} and {path:?} are one file on Windows");
        }
    }
}

// Spellings of one file: case, and composed versus decomposed accents.
const PATHS: [&str; 7] = [
    "Daily.md",
    "Plan.md",
    "plan.md",
    "Ideas/Seed.md",
    "photo.png",
    "Caf\u{e9}.md",
    "Cafe\u{301}.md",
];

fn random_edit(rng: &mut Rng, device: &mut Replica, step: usize) {
    let path = PATHS[rng.below(PATHS.len())];
    let view = device.view();
    match rng.below(10) {
        0 => device.write(path, None),
        _ => {
            let mut lines: Vec<String> = text(&view, path)
                .unwrap_or_default()
                .lines()
                .map(str::to_owned)
                .collect();
            let line = format!("{} wrote line {step}", device.author().device);
            match rng.below(3) {
                0 if !lines.is_empty() => {
                    let index = rng.below(lines.len());
                    lines[index] = line;
                }
                1 if !lines.is_empty() => {
                    lines.remove(rng.below(lines.len()));
                }
                _ => lines.push(line),
            }
            let mut content = lines.join("\n");
            content.push('\n');
            write(device, path, &content);
        }
    }
}

#[test]
fn random_schedules_converge_to_identical_files() {
    // PKM_MESH_SEEDS=2000 runs a longer search (Iris runs these on the X13).
    let seeds: u64 = std::env::var("PKM_MESH_SEEDS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(40);
    for seed in 1..=seeds {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let mut devices: Vec<Replica> = ["a", "b", "c", "d"]
            .iter()
            .map(|d| Replica::new(d))
            .collect();
        for step in 0..120 {
            if rng.below(3) == 0 {
                let i = rng.below(devices.len());
                let mut j = rng.below(devices.len());
                if i == j {
                    j = (j + 1) % devices.len();
                }
                let (low, high) = (i.min(j), i.max(j));
                let (left, right) = devices.split_at_mut(high);
                // Sometimes the connection drops partway.
                let limit = (rng.below(4) == 0).then(|| rng.below(5));
                meet(&mut left[low], &mut right[0], limit).unwrap();
            } else {
                let i = rng.below(devices.len());
                random_edit(&mut rng, &mut devices[i], step);
            }
        }
        settle(&mut devices);
        assert_converged(&devices);

        // The view depends only on the entries, not their arrival order: a
        // fresh device fed the logs in reverse author order agrees.
        let mut fresh = Replica::new("z");
        let mut entries = devices[0].missing_for(&Default::default());
        entries.reverse();
        let mut remaining = entries;
        while !remaining.is_empty() {
            let mut rest = Vec::new();
            for entry in remaining {
                if fresh.receive(std::slice::from_ref(&entry)).is_err() {
                    rest.push(entry);
                }
            }
            remaining = rest;
        }
        assert_eq!(fresh.view(), devices[0].view(), "seed {seed}");
    }
}

#[test]
fn a_change_travels_through_a_device_in_between() {
    let (mut phone, mut nas, mut laptop) = (
        Replica::new("phone"),
        Replica::new("nas"),
        Replica::new("laptop"),
    );
    write(&mut phone, "Daily.md", "- [ ] buy filters\n");
    meet(&mut phone, &mut nas, None).unwrap();
    // The phone and the laptop are never online together.
    meet(&mut nas, &mut laptop, None).unwrap();
    assert_eq!(
        text(&laptop.view(), "Daily.md").as_deref(),
        Some("- [ ] buy filters\n")
    );
}

#[test]
fn concurrent_edits_to_different_lines_merge_the_same_way_everywhere() {
    let (mut a, mut b, mut c) = (Replica::new("a"), Replica::new("b"), Replica::new("c"));
    write(&mut a, "Plan.md", "# Plan\n\nfirst\n\nsecond\n");
    meet(&mut a, &mut b, None).unwrap();
    meet(&mut a, &mut c, None).unwrap();
    write(
        &mut a,
        "Plan.md",
        "# Plan\n\nfirst, edited on a\n\nsecond\n",
    );
    write(
        &mut b,
        "Plan.md",
        "# Plan\n\nfirst\n\nsecond, edited on b\n",
    );
    // The two edits reach c in different orders than they reach a and b.
    meet(&mut b, &mut c, None).unwrap();
    meet(&mut a, &mut c, None).unwrap();
    meet(&mut a, &mut b, None).unwrap();
    let merged = "# Plan\n\nfirst, edited on a\n\nsecond, edited on b\n";
    for device in [&a, &b, &c] {
        let view = device.view();
        assert_eq!(text(&view, "Plan.md").as_deref(), Some(merged));
        assert_eq!(view.len(), 1, "no conflict copy: {:?}", view.keys());
    }
}

#[test]
fn overlapping_edits_pend_a_record_and_show_one_file_everywhere() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", "budget: 10\n");
    meet(&mut a, &mut b, None).unwrap();
    write(&mut a, "Plan.md", "budget: 12\n");
    write(&mut b, "Plan.md", "budget: 15\n");
    meet(&mut a, &mut b, None).unwrap();
    meet(&mut a, &mut b, None).unwrap();
    let view = a.view();
    assert_eq!(view, b.view());
    assert_eq!(view.len(), 1, "{:?}", view.keys());
    assert!(!view.keys().any(|path| path.contains("(conflict ")));
    let record_a = a.pending_conflict("Plan.md").expect("pending");
    let record_b = b.pending_conflict("Plan.md").expect("pending");
    assert_eq!(record_a, record_b);
    assert_eq!(record_a.path, "Plan.md");
    let mut sides = vec![record_a.shown.clone(), record_a.other.clone()];
    sides.sort();
    assert_eq!(sides, ["budget: 12\n", "budget: 15\n"]);
    assert_eq!(
        text(&view, "Plan.md").as_deref(),
        Some(record_a.shown.as_str())
    );

    // Resolving keep-other writes the other side on every device; the
    // shown side stays reachable as its parent version.
    assert!(a.resolve_pending("Plan.md", pkm_core::merge::ConflictChoice::KeepOther));
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        assert_eq!(device.view().len(), 1);
        assert_eq!(
            text(&device.view(), "Plan.md").as_deref(),
            Some(record_a.other.as_str())
        );
        assert!(device.pending_conflict("Plan.md").is_none());
    }
    // Keep-both from a fresh conflict: other at the path, shown in history.
    let (mut c, mut d) = (Replica::new("c"), Replica::new("d"));
    write(&mut c, "Plan.md", "budget: 10\n");
    meet(&mut c, &mut d, None).unwrap();
    write(&mut c, "Plan.md", "budget: 12\n");
    write(&mut d, "Plan.md", "budget: 15\n");
    meet(&mut c, &mut d, None).unwrap();
    let rec = c.pending_conflict("Plan.md").expect("pending");
    assert!(c.resolve_pending("Plan.md", pkm_core::merge::ConflictChoice::KeepBoth));
    meet(&mut c, &mut d, None).unwrap();
    for device in [&c, &d] {
        assert_eq!(device.view().len(), 1);
        assert_eq!(
            text(&device.view(), "Plan.md").as_deref(),
            Some(rec.other.as_str())
        );
        assert!(device.pending_conflict("Plan.md").is_none());
    }
    // Writing the note still settles any conflict the same way.
    write(&mut b, "Plan.md", "budget: 13\n");
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        assert_eq!(device.view().len(), 1);
        assert_eq!(
            text(&device.view(), "Plan.md").as_deref(),
            Some("budget: 13\n")
        );
    }
}

#[test]
fn a_note_at_a_former_copy_name_is_its_own_note() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", "v0\n");
    meet(&mut a, &mut b, None).unwrap();
    write(&mut a, "Plan.md", "from a\n");
    write(&mut b, "Plan.md", "from b\n");
    meet(&mut a, &mut b, None).unwrap();
    let view = a.view();
    assert_eq!(view.len(), 1, "no copy file: {:?}", view.keys());
    let shown = text(&view, "Plan.md").unwrap();
    // The old copy name is just a path now: writing it makes that note,
    // and the original conflict still pends.
    write(&mut a, "Plan (conflict 3f9edc47).md", "kept and edited\n");
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        let view = device.view();
        assert_eq!(view.len(), 2, "{:?}", view.keys());
        assert_eq!(text(&view, "Plan.md").as_deref(), Some(shown.as_str()));
        assert_eq!(
            text(&view, "Plan (conflict 3f9edc47).md").as_deref(),
            Some("kept and edited\n")
        );
        assert!(device.pending_conflict("Plan.md").is_some());
    }
}

#[test]
fn an_edit_concurrent_with_a_delete_survives() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", "v0\n");
    meet(&mut a, &mut b, None).unwrap();
    a.write("Plan.md", None);
    write(&mut b, "Plan.md", "v1 from b\n");
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        assert_eq!(
            text(&device.view(), "Plan.md").as_deref(),
            Some("v1 from b\n")
        );
    }
}

#[test]
fn a_long_offline_device_does_not_resurrect_a_deleted_note() {
    let (mut a, mut b, mut old) = (Replica::new("a"), Replica::new("b"), Replica::new("old"));
    write(&mut a, "Plan.md", "v0\n");
    meet(&mut a, &mut old, None).unwrap();
    // `old` goes offline for months; meanwhile the note is deleted.
    meet(&mut a, &mut b, None).unwrap();
    b.write("Plan.md", None);
    for _ in 0..50 {
        write(&mut a, "Daily.md", "busy\n");
        write(&mut a, "Daily.md", "busier\n");
        meet(&mut a, &mut b, None).unwrap();
    }
    meet(&mut old, &mut a, None).unwrap();
    for device in [&a, &b, &old] {
        assert!(!device.view().contains_key("Plan.md"));
    }
}

#[test]
fn a_restored_device_loses_nothing_with_a_new_incarnation() {
    let (mut laptop, mut nas) = (Replica::new("laptop"), Replica::new("nas"));
    write(&mut laptop, "Plan.md", "v1\n");
    let backup = laptop.clone();
    write(&mut laptop, "Plan.md", "v2\n");
    meet(&mut laptop, &mut nas, None).unwrap();
    // The laptop's disk dies; it comes back from the older backup.
    let mut restored = backup.restored();
    write(&mut restored, "Ideas.md", "new after restore\n");
    meet(&mut restored, &mut nas, None).unwrap();
    for device in [&restored, &nas] {
        let view = device.view();
        assert_eq!(text(&view, "Plan.md").as_deref(), Some("v2\n"));
        assert_eq!(
            text(&view, "Ideas.md").as_deref(),
            Some("new after restore\n")
        );
    }
}

#[test]
fn a_restore_that_reuses_the_old_log_is_refused_not_merged() {
    let (mut laptop, mut nas) = (Replica::new("laptop"), Replica::new("nas"));
    write(&mut laptop, "Plan.md", "v1\n");
    let backup = laptop.clone();
    write(&mut laptop, "Plan.md", "v2\n");
    meet(&mut laptop, &mut nas, None).unwrap();
    let mut wrong = backup.restored_without_new_incarnation();
    write(&mut wrong, "Plan.md", "v2 written differently\n");
    let error = meet(&mut wrong, &mut nas, None).unwrap_err();
    assert!(matches!(error, SyncError::Fork { seq: 1, .. }), "{error:?}");
    assert_eq!(
        text(&nas.view(), "Plan.md").as_deref(),
        Some("v2\n"),
        "nothing taken"
    );
}

#[test]
fn an_interrupted_transfer_resumes_without_holes() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    for step in 0..20 {
        write(&mut a, "Daily.md", &format!("line {step}\n"));
    }
    for _ in 0..30 {
        meet(&mut a, &mut b, Some(1)).unwrap();
    }
    assert_eq!(a.view(), b.view());
}

#[test]
fn identical_writes_on_two_devices_are_one_version() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", "v0\n");
    meet(&mut a, &mut b, None).unwrap();
    write(&mut a, "Plan.md", "same fix\n");
    write(&mut b, "Plan.md", "same fix\n");
    meet(&mut a, &mut b, None).unwrap();
    assert_eq!(a.heads("Plan.md").len(), 1);
    assert_eq!(a.view().len(), 1);
}

#[test]
fn binary_files_pend_the_same_way() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    a.write("photo.png", Some(vec![1, 2, 3]));
    meet(&mut a, &mut b, None).unwrap();
    a.write("photo.png", Some(vec![1, 2, 4]));
    b.write("photo.png", Some(vec![9, 2, 3]));
    meet(&mut a, &mut b, None).unwrap();
    let view = a.view();
    assert_eq!(view, b.view());
    assert_eq!(view.len(), 1, "{:?}", view.keys());
    assert!(view.contains_key("photo.png"));
    let record = a.pending_conflict("photo.png").expect("pending");
    assert!(record.binary);
    assert_eq!(record.kind, pkm_core::merge::ConflictKindHead::BinaryOrKind);
    assert_eq!(record, b.pending_conflict("photo.png").expect("pending"));
}

#[test]
fn binary_keep_both_writes_a_sibling_at_resolve_time() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    a.write("photo.png", Some(vec![1, 2, 3]));
    meet(&mut a, &mut b, None).unwrap();
    a.write("photo.png", Some(vec![1, 2, 4]));
    b.write("photo.png", Some(vec![9, 2, 3]));
    meet(&mut a, &mut b, None).unwrap();
    let record = a.pending_conflict("photo.png").expect("pending");
    assert!(record.binary);
    // No sibling exists before the user answers.
    assert_eq!(
        a.view().len(),
        1,
        "{:?}",
        a.view().keys().collect::<Vec<_>>()
    );

    assert!(a.resolve_pending("photo.png", pkm_core::merge::ConflictChoice::KeepBoth));
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        let view = device.view();
        assert_eq!(
            view.keys().collect::<Vec<_>>(),
            ["photo (2).png", "photo.png"],
            "{:?}",
            view.keys().collect::<Vec<_>>()
        );
        // Shown side stays at the path; the other side is the sibling
        // chosen at resolve time.
        assert_eq!(view["photo.png"], record.shown.as_bytes());
        assert_eq!(view["photo (2).png"], record.other.as_bytes());
        assert!(device.pending_conflict("photo.png").is_none());
    }
}

#[test]
fn a_new_note_at_a_deleted_path_replaces_the_deletion() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", "old\n");
    meet(&mut a, &mut b, None).unwrap();
    a.write("Plan.md", None);
    meet(&mut a, &mut b, None).unwrap();
    write(&mut b, "Plan.md", "a new plan\n");
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        assert_eq!(
            text(&device.view(), "Plan.md").as_deref(),
            Some("a new plan\n")
        );
    }
}

#[test]
fn a_rename_concurrent_with_an_edit_ends_at_the_new_name() {
    // Step 3 (docs/sync-auto-merge.md): the rename lands and the edit with
    // it — one file, at the new name, edited; no copy, no pending record.
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", "v0\n");
    meet(&mut a, &mut b, None).unwrap();
    rename(&mut a, "Plan.md", "Archive/Plan.md");
    write(&mut b, "Plan.md", "v0\nedited on b\n");
    meet(&mut a, &mut b, None).unwrap();
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        let view = device.view();
        assert_eq!(
            view.keys().collect::<Vec<_>>(),
            ["Archive/Plan.md"],
            "{:?}",
            view.keys().collect::<Vec<_>>()
        );
        assert_eq!(
            text(&view, "Archive/Plan.md").as_deref(),
            Some("v0\nedited on b\n")
        );
        assert!(device.pending_conflict("Archive/Plan.md").is_none());
        assert!(device.pending_conflicts().is_empty());
        // History follows the rename: both the base and the edit versions
        // read back through the new name (T17).
        let base_rev = {
            use sha2::{Digest, Sha256};
            let mut h = Sha256::new();
            h.update(b"v0\n");
            h.finalize()
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
        };
        assert_eq!(
            device.read_note_version("Archive/Plan.md", &base_rev),
            Some(b"v0\n".to_vec())
        );
    }
}

#[test]
fn deleting_a_collapsed_winner_deletes_the_note_everywhere() {
    // After a rename+edit collapse, deleting the winner must not resurrect
    // the old path with its pre-rename edit.
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", "v0\n");
    meet(&mut a, &mut b, None).unwrap();
    rename(&mut a, "Plan.md", "Archive/Plan.md");
    write(&mut b, "Plan.md", "v0\nedited on b\n");
    meet(&mut a, &mut b, None).unwrap();
    assert_eq!(a.view().keys().collect::<Vec<_>>(), ["Archive/Plan.md"]);
    a.write("Archive/Plan.md", None);
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        assert!(
            device.view().is_empty(),
            "{:?}",
            device.view().keys().collect::<Vec<_>>()
        );
    }
}

#[test]
fn a_loser_rename_with_an_edit_merges_into_the_winner() {
    // Both devices rename; the loser also edits its copy. The edit must
    // land at the winner name, not vanish with the hidden loser path.
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    let winner = if a.author().device < b.author().device {
        "Work/Plan.md"
    } else {
        "Home/Plan.md"
    };
    let loser = if winner == "Work/Plan.md" {
        "Home/Plan.md"
    } else {
        "Work/Plan.md"
    };
    write(&mut a, "Plan.md", "first\nsecond\n");
    meet(&mut a, &mut b, None).unwrap();
    rename(&mut a, "Plan.md", "Work/Plan.md");
    rename(&mut b, "Plan.md", "Home/Plan.md");
    write(
        &mut b,
        "Home/Plan.md",
        "first, edited on the loser\nsecond\n",
    );
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        let view = device.view();
        assert_eq!(view.keys().collect::<Vec<_>>(), [winner], "{view:?}");
        assert_eq!(
            text(&view, winner).as_deref(),
            Some("first, edited on the loser\nsecond\n"),
            "loser edit at {winner} (loser was {loser})"
        );
        assert!(device.pending_conflicts().is_empty());
    }
}

#[test]
fn editing_the_winner_does_not_flip_the_rename_winner() {
    // The winner is scored by the rename's own author, so a later edit by
    // a third device must not move the file to the losing name.
    let (mut a, mut b, mut c) = (Replica::new("a"), Replica::new("b"), Replica::new("c"));
    let winner = if a.author().device < b.author().device {
        "Work/Plan.md"
    } else {
        "Home/Plan.md"
    };
    write(&mut a, "Plan.md", "v0\n");
    meet(&mut a, &mut b, None).unwrap();
    meet(&mut a, &mut c, None).unwrap();
    rename(&mut a, "Plan.md", "Work/Plan.md");
    rename(&mut b, "Plan.md", "Home/Plan.md");
    meet(&mut a, &mut b, None).unwrap();
    meet(&mut a, &mut c, None).unwrap();
    meet(&mut b, &mut c, None).unwrap();
    write(&mut c, winner, "v0\nedited after the rename\n");
    meet(&mut a, &mut c, None).unwrap();
    meet(&mut b, &mut c, None).unwrap();
    for device in [&a, &b, &c] {
        let view = device.view();
        assert_eq!(view.keys().collect::<Vec<_>>(), [winner], "{view:?}");
        assert_eq!(
            text(&view, winner).as_deref(),
            Some("v0\nedited after the rename\n")
        );
    }
}

#[test]
fn two_renames_of_one_note_pick_by_device_id() {
    // Step 3: one deterministic winner (the smaller author device id),
    // the other name only in history; no copy file, no pending record.
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    let winner = if a.author().device < b.author().device {
        "Work/Plan.md"
    } else {
        "Home/Plan.md"
    };
    write(&mut a, "Plan.md", "v0\n");
    meet(&mut a, &mut b, None).unwrap();
    rename(&mut a, "Plan.md", "Work/Plan.md");
    rename(&mut b, "Plan.md", "Home/Plan.md");
    meet(&mut a, &mut b, None).unwrap();
    let view = a.view();
    assert_eq!(view, b.view());
    assert_eq!(view.keys().collect::<Vec<_>>(), [winner], "{view:?}");
    assert_eq!(text(&view, winner).as_deref(), Some("v0\n"));
    for device in [&a, &b] {
        assert!(device.pending_conflicts().is_empty());
        // History at the winner name carries the base, both rename
        // versions and the delete: the losing name stays listed (T17).
        let history = device.note_versions(winner);
        assert!(history.len() >= 3, "winner history {history:?}");
    }
}

/// Files with the same bytes are not each other's renames.
#[test]
fn deleting_one_of_four_equal_files_leaves_the_others() {
    for bytes in ["", "the same template\n"] {
        for makers in [[0, 0, 0, 0], [0, 0, 1, 1], [1, 0, 1, 0]] {
            let mut devices = [Replica::new("a"), Replica::new("b")];
            let names = ["One.md", "Two.md", "Three.md", "Four.md"];
            for (name, maker) in names.iter().zip(makers) {
                write(&mut devices[maker], name, bytes);
            }
            let [a, b] = &mut devices;
            meet(a, b, None).unwrap();
            a.write("One.md", None);
            write(b, "Three.md", "edited meanwhile\n");
            meet(a, b, None).unwrap();
            for device in [&*a, &*b] {
                let view = device.view();
                assert_eq!(
                    view.keys().collect::<Vec<_>>(),
                    ["Four.md", "Three.md", "Two.md"],
                    "{bytes:?} {makers:?}"
                );
                assert_eq!(text(&view, "Two.md").as_deref(), Some(bytes));
                assert_eq!(text(&view, "Four.md").as_deref(), Some(bytes));
                assert_eq!(
                    text(&view, "Three.md").as_deref(),
                    Some("edited meanwhile\n")
                );
            }
        }
    }
}

/// Moving a folder with equal files in it moves every one of them.
#[test]
fn moving_a_folder_of_equal_files_keeps_them_all() {
    for deleted_first in [true, false] {
        let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
        let names = ["One.md", "Two.md", "Three.md"];
        for name in names {
            write(&mut a, &format!("Old/{name}"), "");
        }
        meet(&mut a, &mut b, None).unwrap();
        for step in [deleted_first, !deleted_first] {
            for name in names {
                if step {
                    b.write(&format!("Old/{name}"), None);
                } else {
                    write(&mut b, &format!("New/{name}"), "");
                }
            }
        }
        write(&mut a, "Old/Two.md", "edited meanwhile\n");
        meet(&mut a, &mut b, None).unwrap();
        let view = a.view();
        assert_eq!(view, b.view());
        for name in names {
            assert!(view.contains_key(&format!("New/{name}")), "{view:?}");
        }
        assert!(view.values().any(|text| text == b"edited meanwhile\n"));
    }
}

#[test]
fn a_file_renamed_twice_stays() {
    for _ in 0..16 {
        let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
        write(&mut a, "One.md", "v0\n");
        meet(&mut a, &mut b, None).unwrap();
        rename(&mut a, "One.md", "Two.md");
        rename(&mut a, "Two.md", "Three.md");
        write(&mut b, "One.md", "v0\nedited on b\n");
        meet(&mut a, &mut b, None).unwrap();
        for device in [&a, &b] {
            let view = device.view();
            assert_eq!(view.keys().collect::<Vec<_>>(), ["Three.md"]);
            assert_eq!(
                text(&view, "Three.md").as_deref(),
                Some("v0\nedited on b\n")
            );
        }
    }
}

/// Two equal notes are deleted while another device writes in one of them.
#[test]
fn an_edit_outlives_the_deletion_of_equal_files() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "One.md", "");
    write(&mut a, "Two.md", "");
    meet(&mut a, &mut b, None).unwrap();
    a.write("One.md", None);
    a.write("Two.md", None);
    write(&mut b, "One.md", "words\n");
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        let texts: Vec<_> = device.view().into_values().collect();
        assert_eq!(texts, [b"words\n".to_vec()]);
    }
}

/// Somebody types on, with a save and a meeting every time: the question stays
/// open, and the text on the screen stays the one that is being written.
#[test]
fn typing_on_leaves_the_conflict_open() {
    use pkm_core::merge::ConflictChoice;
    for round in 0..32 {
        let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
        write(&mut a, "Plan.md", "budget: 10\n\nEnd.\n");
        meet(&mut a, &mut b, None).unwrap();
        write(&mut a, "Plan.md", "budget: 12\n\nEnd.\n");
        write(&mut b, "Plan.md", "budget: 15\n\nEnd.\n");
        meet(&mut a, &mut b, None).unwrap();
        let first = a.pending_conflict("Plan.md").expect("pending");
        let mut shown = first.shown.clone();
        for step in 0..5 {
            let writer = if step % 2 == 0 { &mut a } else { &mut b };
            shown.push_str("more\n");
            write(writer, "Plan.md", &shown);
            meet(&mut a, &mut b, None).unwrap();
            for device in [&a, &b] {
                let record = device.pending_conflict("Plan.md").expect("still asked");
                assert_eq!((&record.shown, &record.other), (&shown, &first.other));
            }
        }
        // Both write on at once.
        write(&mut a, "Plan.md", &format!("Top.\n\n{shown}"));
        write(&mut b, "Plan.md", &format!("{shown}last\n"));
        meet(&mut a, &mut b, None).unwrap();
        let record = b.pending_conflict("Plan.md").expect("still asked");
        assert_eq!(record.shown, format!("Top.\n\n{shown}last\n"));
        let (choice, kept) = if round % 2 == 0 {
            (ConflictChoice::KeepShown, record.shown)
        } else {
            (ConflictChoice::KeepOther, record.other)
        };
        assert!(b.resolve_pending("Plan.md", choice));
        meet(&mut a, &mut b, None).unwrap();
        for device in [&a, &b] {
            assert!(device.pending_conflicts().is_empty());
            assert_eq!(text(&device.view(), "Plan.md"), Some(kept.clone()));
        }
    }
}

/// Neither side of a conflict goes away with a move or a deletion.
#[test]
fn moving_or_deleting_a_conflicted_note_keeps_the_other_side() {
    for moved in [true, false] {
        let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
        write(&mut a, "Plan.md", "budget: 10\n");
        meet(&mut a, &mut b, None).unwrap();
        write(&mut a, "Plan.md", "budget: 12\n");
        write(&mut b, "Plan.md", "budget: 15\n");
        meet(&mut a, &mut b, None).unwrap();
        let record = a.pending_conflict("Plan.md").expect("pending");
        if moved {
            rename(&mut a, "Plan.md", "Work/Plan.md");
        } else {
            a.write("Plan.md", None);
        }
        meet(&mut a, &mut b, None).unwrap();
        for device in [&a, &b] {
            let view = device.view();
            assert_eq!(text(&view, "Plan.md").as_ref(), Some(&record.other));
            let there = text(&view, "Work/Plan.md");
            assert_eq!(there, moved.then(|| record.shown.clone()));
        }
    }
}

/// Moved out of a conflict, and deleted: the other side was never deleted.
#[test]
fn deleting_the_moved_side_leaves_the_other_one() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Note.md", "base\n");
    meet(&mut a, &mut b, None).unwrap();
    write(&mut a, "Note.md", "A\n");
    write(&mut b, "Note.md", "B\n");
    meet(&mut a, &mut b, None).unwrap();
    let other = a.pending_conflict("Note.md").expect("pending").other;
    rename(&mut a, "Note.md", "Moved.md");
    meet(&mut a, &mut b, None).unwrap();
    a.write("Moved.md", None);
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        let view = device.view();
        assert_eq!(text(&view, "Note.md").as_ref(), Some(&other));
        assert_eq!(view.len(), 1);
    }
}

/// Both devices delete the same one of three equal files.
#[test]
fn the_same_deletion_on_two_devices_takes_one_file() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "One.md", "same\n");
    write(&mut a, "Two.md", "same\n");
    write(&mut b, "Three.md", "same\n");
    meet(&mut a, &mut b, None).unwrap();
    a.write("One.md", None);
    b.write("One.md", None);
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        let view = device.view();
        assert_eq!(view.keys().collect::<Vec<_>>(), ["Three.md", "Two.md"]);
    }
}

#[test]
fn a_file_renamed_there_and_back_stays() {
    for edited in [false, true] {
        let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
        write(&mut a, "One.md", "v0\n");
        meet(&mut a, &mut b, None).unwrap();
        rename(&mut a, "One.md", "Two.md");
        rename(&mut a, "Two.md", "One.md");
        if edited {
            write(&mut b, "One.md", "v0\nedited on b\n");
        }
        meet(&mut a, &mut b, None).unwrap();
        for device in [&a, &b] {
            let view = device.view();
            assert_eq!(view.keys().collect::<Vec<_>>(), ["One.md"]);
            let wanted = ["v0\n", "v0\nedited on b\n"][usize::from(edited)];
            assert_eq!(text(&view, "One.md").as_deref(), Some(wanted));
        }
    }
}

/// Three devices, two of which part later than the third: the side somebody
/// writes on stays the one shown, whichever it is.
#[test]
fn the_shown_side_stays_among_three_devices() {
    for _ in 0..32 {
        let mut devices = ["a", "b", "c"].map(Replica::new);
        write(&mut devices[0], "Plan.md", "one\ntwo\n");
        settle(&mut devices);
        write(&mut devices[0], "Plan.md", "m2\ntwo\n");
        let [a, b, c] = &mut devices;
        meet(a, b, None).unwrap();
        write(a, "Plan.md", "m2\nA2\n");
        write(b, "Plan.md", "m2\nB2\n");
        write(c, "Plan.md", "one\nc2\n");
        settle(&mut devices);
        let mut shown = devices[0].pending_conflict("Plan.md").unwrap().shown;
        for step in 0..6 {
            shown = shown.replace('2', &format!("2{step}"));
            write(&mut devices[step % 3], "Plan.md", &shown);
            settle(&mut devices);
            for device in &devices {
                let record = device.pending_conflict("Plan.md").expect("still asked");
                assert_eq!(record.shown, shown);
            }
        }
    }
}

#[test]
fn a_second_edit_at_the_old_name_survives_a_later_edit_at_the_new_one() {
    let mut d = ["a", "b", "c"].map(Replica::new);
    write(&mut d[0], "A.md", "line1\nline2\n");
    settle(&mut d);
    rename(&mut d[0], "A.md", "B.md");
    write(&mut d[1], "A.md", "B1\nline2\n");
    write(&mut d[2], "A.md", "line1\nC2\n");
    let [a, b, _] = &mut d;
    meet(a, b, None).unwrap();
    let now = text(&a.view(), "B.md").expect("B.md");
    write(a, "B.md", &format!("{now}typed at the new name\n"));
    settle(&mut d);
    for device in &d {
        let shown = text(&device.view(), "B.md").expect("B.md");
        assert_eq!(shown, "B1\nC2\ntyped at the new name\n");
    }
}

#[test]
fn an_edit_after_a_removed_devices_late_rename_is_not_overwritten() {
    let mut d = ["a", "b", "r"].map(Replica::new);
    write(&mut d[0], "A.md", "v0\n");
    settle(&mut d);
    rename(&mut d[2], "A.md", "Z.md");
    let [a, b, r] = &mut d;
    meet(b, r, None).unwrap();
    let cutoff = BTreeMap::from([(r.author().clone(), 0)]);
    a.set_cutoffs(cutoff.clone());
    b.set_cutoffs(cutoff);
    write(b, "A.md", "v1\n");
    meet(a, b, None).unwrap();
    for device in [&*a, &*b] {
        let view = device.view();
        assert_eq!(text(&view, "A.md").as_deref(), Some("v1\n"));
        assert_eq!(view.len(), 1, "{view:?}");
    }
}

#[test]
fn many_files_and_devices_stay_fast() {
    // Group 10 of Iris's list: 10,000 files, five devices.
    let started = std::time::Instant::now();
    let mut devices: Vec<Replica> = ["a", "b", "c", "d", "e"]
        .iter()
        .map(|d| Replica::new(d))
        .collect();
    for index in 0..10_000 {
        let device = index % devices.len();
        write(
            &mut devices[device],
            &format!("Notes/{index:05}.md"),
            &format!("note {index}\n"),
        );
    }
    settle(&mut devices);
    for round in 0..200 {
        let device = round % devices.len();
        let path = format!("Notes/{:05}.md", round * 37 % 10_000);
        write(
            &mut devices[device],
            &path,
            &format!("edited in round {round}\n"),
        );
    }
    settle(&mut devices);
    assert_converged(&devices);
    assert_eq!(devices[0].view().len(), 10_000);
    let elapsed = started.elapsed();
    // Under 2 s in a debug build; the old whole-vault rescan per write took 47 s.
    assert!(elapsed.as_secs() < 15, "took {elapsed:?}");
    eprintln!("10,000 files on five devices converged in {elapsed:?}");
}

#[test]
fn a_real_note_at_a_former_copy_name_is_untouched() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", "v0\n");
    meet(&mut a, &mut b, None).unwrap();
    write(&mut a, "Plan.md", "from a\n");
    write(&mut b, "Plan.md", "from b\n");
    write(&mut a, "Plan (conflict 3f9edc47).md", "a real note\n");
    meet(&mut a, &mut b, None).unwrap();
    let view = a.view();
    assert_eq!(view, b.view());
    assert_eq!(view.len(), 2, "{:?}", view.keys());
    assert_eq!(
        text(&view, "Plan (conflict 3f9edc47).md").as_deref(),
        Some("a real note\n")
    );
    assert!(a.pending_conflict("Plan.md").is_some());
}

#[test]
fn names_differing_only_in_case_or_unicode_form_are_one_file() {
    let mut devices = vec![Replica::new("a"), Replica::new("b"), Replica::new("c")];
    write(&mut devices[0], "Plan.md", "from a\n");
    write(&mut devices[1], "plan.md", "from b\n");
    write(&mut devices[2], "Cafe\u{301}.md", "decomposed\n");
    settle(&mut devices);
    assert_converged(&devices);
    let view = devices[0].view();
    // The two creations conflict as one file: one spelling is shown, the
    // other side pends as a record (no copy file).
    let plans: Vec<&String> = view
        .keys()
        .filter(|path| path_key(path).starts_with("plan"))
        .collect();
    assert_eq!(plans.len(), 1, "{plans:?}");
    assert!(devices[0].pending_conflict("Plan.md").is_some());
    // Writing the composed spelling edits the decomposed note.
    write(&mut devices[1], "Caf\u{e9}.md", "composed now\n");
    settle(&mut devices);
    assert_converged(&devices);
    let view = devices[0].view();
    assert_eq!(
        text(&view, "Caf\u{e9}.md").as_deref(),
        Some("composed now\n")
    );
    assert!(!view.contains_key("Cafe\u{301}.md"));
}

#[test]
fn a_rename_by_case_only_is_one_file_with_the_new_spelling() {
    let mut devices = vec![Replica::new("a"), Replica::new("b")];
    write(&mut devices[0], "Plan.md", "text\n");
    settle(&mut devices);
    // Renaming in Explorer changes only the spelling.
    write(&mut devices[1], "PLAN.md", "text\n");
    settle(&mut devices);
    assert_converged(&devices);
    let view = devices[0].view();
    assert_eq!(view.keys().collect::<Vec<_>>(), vec!["PLAN.md"]);
    // Deleting it under any spelling deletes it.
    devices[0].write("plan.md", None);
    settle(&mut devices);
    assert!(devices[1].view().is_empty());
}

#[test]
fn a_case_rename_concurrent_with_an_edit_keeps_both() {
    // Several texts, so the renamed head's ID is sometimes the lower one
    // and sometimes the higher one.
    for round in 0..8 {
        let base = format!("round {round}\ntwo\nthree\n");
        let edited = format!("{base}four\n");
        let mut devices = vec![Replica::new("a"), Replica::new("b")];
        write(&mut devices[0], "Plan.md", &base);
        settle(&mut devices);
        write(&mut devices[0], "plan.md", &base);
        write(&mut devices[1], "Plan.md", &edited);
        settle(&mut devices);
        assert_converged(&devices);
        let view = devices[0].view();
        // The edit merges in, and the rename by case is kept.
        assert_eq!(
            view.keys().collect::<Vec<_>>(),
            vec!["plan.md"],
            "round {round}"
        );
        assert_eq!(view["plan.md"], edited.as_bytes(), "round {round}");
    }
}

/// Folders are not tracked: deleting one deletes the notes it held, and a
/// note another device added there concurrently keeps the folder alive.
#[test]
fn a_note_added_to_a_folder_deleted_concurrently_survives() {
    let mut devices = vec![Replica::new("a"), Replica::new("b")];
    write(&mut devices[0], "Trip/Packing.md", "socks\n");
    write(&mut devices[0], "Trip/Route.md", "north\n");
    settle(&mut devices);
    for path in ["Trip/Packing.md", "Trip/Route.md"] {
        devices[0].write(path, None);
    }
    write(&mut devices[1], "Trip/Photos.md", "new\n");
    settle(&mut devices);
    assert_converged(&devices);
    let view = devices[0].view();
    assert_eq!(view.keys().collect::<Vec<_>>(), vec!["Trip/Photos.md"]);
}

/// The same bytes reached by different histories (a device that took its
/// own synced file back in as an edit after a crash) show once, also for
/// files that never merge.
#[test]
fn heads_with_the_same_bytes_are_one_file_not_a_conflict() {
    let mut devices = vec![Replica::new("a"), Replica::new("b")];
    devices[0].write("photo.png", Some(vec![1, 2, 3]));
    settle(&mut devices);
    devices[0].write("photo.png", Some(vec![9, 9]));
    // Device b reaches the same bytes on its own, through another version.
    devices[1].write("photo.png", Some(vec![5]));
    devices[1].write("photo.png", Some(vec![9, 9]));
    settle(&mut devices);
    assert_converged(&devices);
    let view = devices[0].view();
    assert_eq!(view.len(), 1, "{:?}", view.keys().collect::<Vec<_>>());
    assert_eq!(view["photo.png"], vec![9, 9]);
}

#[test]
fn a_conflict_copy_name_gives_its_note() {
    // Legacy on-disk copies (written before pending records) still name
    // their note; the sync paths write no new ones.
    use pkm_mesh::copy_origin;
    for (copy, note) in [
        ("Plan (conflict 3f9edc47).md", "Plan.md"),
        ("Notes/Plan (conflict 3f9edc473f9e).md", "Notes/Plan.md"),
        (
            "Notes/archive.tar (conflict 0123abcd).gz",
            "Notes/archive.tar.gz",
        ),
        ("Notes/README (conflict deadbeef)", "Notes/README"),
    ] {
        assert_eq!(copy_origin(copy).as_deref(), Some(note), "{copy}");
        assert_eq!(
            pkm_core::paths::conflict_note(copy).as_deref(),
            Some(note),
            "{copy}"
        );
    }
    for name in [
        "Plan.md",
        "Plan (conflict).md",
        "Plan (conflict 3f9e).md",
        "Plan (conflict, Laptop 2026-12-06 10.00).md",
        "Plan (conflict NOTHEXXX).md",
        " (conflict 3f9edc47).md",
        "Plan (conflict 3f9edc47) draft.md",
    ] {
        assert_eq!(copy_origin(name), None, "{name}");
    }
}

#[test]
fn an_edit_that_takes_the_other_side_dissolves_the_pending_conflict() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", "budget: 10\n");
    meet(&mut a, &mut b, None).unwrap();
    write(&mut a, "Plan.md", "budget: 12\n");
    write(&mut b, "Plan.md", "budget: 15\n");
    meet(&mut a, &mut b, None).unwrap();
    let record = a.pending_conflict("Plan.md").expect("pending");
    // The user edits the shown side to the other side's bytes: agreement.
    write(&mut a, "Plan.md", &record.other);
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        assert!(device.pending_conflict("Plan.md").is_none());
        assert_eq!(
            text(&device.view(), "Plan.md").as_deref(),
            Some(record.other.as_str())
        );
        assert_eq!(device.view().len(), 1);
    }
}

#[test]
fn a_pending_conflict_survives_a_restart_in_the_mesh() {
    // The record is a pure function of the log: a replica rebuilt from the
    // same entries pends the same conflict (durable bytes round-trip).
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", "budget: 10\n");
    meet(&mut a, &mut b, None).unwrap();
    write(&mut a, "Plan.md", "budget: 12\n");
    write(&mut b, "Plan.md", "budget: 15\n");
    meet(&mut a, &mut b, None).unwrap();
    let before = a.pending_conflicts();
    assert_eq!(before.len(), 1);
    // Same entries, fresh replica: meet with a clone rebuilt via bytes.
    let mut c = a.clone();
    assert_eq!(c.pending_conflicts(), before);
    meet(&mut c, &mut b, None).unwrap();
    assert_eq!(c.pending_conflicts(), before);
}

#[test]
fn keeping_the_shown_side_settles_the_conflict_everywhere() {
    use pkm_core::merge::ConflictChoice::KeepShown;
    for binary in [false, true] {
        let path = if binary { "photo.png" } else { "Plan.md" };
        let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
        write(&mut a, path, "budget: 10\n");
        meet(&mut a, &mut b, None).unwrap();
        write(&mut a, path, "budget: 12\n");
        write(&mut b, path, "budget: 15\n");
        meet(&mut a, &mut b, None).unwrap();
        let shown = a.pending_conflict(path).expect("pending").shown;
        assert!(a.resolve_pending(path, KeepShown));
        assert!(a.pending_conflict(path).is_none(), "it came back at once");
        // Both devices may answer the same before they meet.
        assert!(b.resolve_pending(path, KeepShown));
        meet(&mut a, &mut b, None).unwrap();
        meet(&mut a, &mut b, None).unwrap();
        for device in [&a, &b] {
            assert!(device.pending_conflicts().is_empty());
            assert_eq!(text(&device.view(), path).as_deref(), Some(&*shown));
            assert_eq!(device.view().len(), 1);
        }
        // The next edit is an ordinary one.
        write(&mut b, path, "budget: 13\n");
        meet(&mut a, &mut b, None).unwrap();
        assert!(a.pending_conflicts().is_empty());
        assert_eq!(text(&a.view(), path).as_deref(), Some("budget: 13\n"));
        assert!(!a.resolve_pending(path, KeepShown), "nothing pends");
    }
}

/// The user goes on writing at the end of one note on one device, while the
/// other has it open: never a conflict, however the saves and meetings fall.
#[test]
fn writing_on_one_device_only_never_conflicts() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    let mut text = "# Plan\n\n".to_owned();
    write(&mut a, "Plan.md", &text);
    for step in 0..60 {
        text += if step % 7 == 0 { "\nword " } else { "word " };
        write(&mut a, "Plan.md", &text);
        if step % 3 != 0 {
            meet(&mut a, &mut b, None).unwrap();
        }
        assert!(b.pending_conflicts().is_empty());
    }
}

/// Two devices whose changes crossed before, and a third one: the record names
/// the word the merge refused and nothing the crossing left behind, and the
/// third device's line is in the note whichever side is chosen.
#[test]
fn a_conflict_between_three_heads_names_only_what_did_not_merge() {
    let note = |first: &str, second: &str, third: &str, fourth: &str| {
        format!("{first}\n\nBetween.\n\n{second}\n\nBetween.\n\n{third}\n\nBetween.\n\n{fourth}\n")
    };
    // The heads' order is by id, and an id depends on random device names, so
    // every order comes up over the rounds.
    for round in 0..40 {
        let name = |device: &str| Replica::new(&format!("{device}{round}"));
        let (mut a, mut b, mut c) = (name("a"), name("b"), name("c"));
        write(&mut a, "Plan.md", &note("One", "Two", "Three", "Four"));
        meet(&mut a, &mut b, None).unwrap();
        write(&mut a, "Plan.md", &note("One of a", "Two", "Three", "Four"));
        write(&mut b, "Plan.md", &note("One", "Two of b", "Three", "Four"));
        meet(&mut a, &mut b, None).unwrap();
        meet(&mut a, &mut c, None).unwrap();
        // Each goes on from the merge of both, at once.
        write(
            &mut a,
            "Plan.md",
            &note("One of a", "Two of b", "Red", "Four"),
        );
        write(
            &mut b,
            "Plan.md",
            &note("One of a", "Two of b", "Blue", "Four"),
        );
        write(
            &mut c,
            "Plan.md",
            &note("One of a", "Two of b", "Three", "Four of c"),
        );
        for _ in 0..2 {
            meet(&mut a, &mut b, None).unwrap();
            meet(&mut b, &mut c, None).unwrap();
        }
        meet(&mut a, &mut b, None).unwrap();
        let record = a.pending_conflict("Plan.md").expect("Red or Blue");
        for device in [&b, &c] {
            assert_eq!(device.pending_conflict("Plan.md").as_ref(), Some(&record));
        }
        assert_eq!(
            record.base,
            Some(note("One of a", "Two of b", "Three", "Four"))
        );
        assert_eq!(record.ranges.len(), 1, "{record:?}");
        let (ours, theirs) = (record.ranges[0].ours, record.ranges[0].theirs);
        let mut words = [
            record.shown[ours.0..ours.1].trim(),
            record.other[theirs.0..theirs.1].trim(),
        ];
        words.sort_unstable();
        assert_eq!(words, ["Blue", "Red"]);
        assert_eq!(a.view()["Plan.md"], record.shown.as_bytes());
        let choice = [
            pkm_core::merge::ConflictChoice::KeepShown,
            pkm_core::merge::ConflictChoice::KeepOther,
        ][round % 2];
        assert!(a.resolve_pending("Plan.md", choice));
        assert!(a.pending_conflicts().is_empty());
        let settled = String::from_utf8(a.view()["Plan.md"].clone()).unwrap();
        assert!(settled.contains("Four of c"), "{settled}");
    }
}

/// Two devices settle one conflict at the same time, each its own way. Both
/// answers are still there afterwards: the next look asks again, instead of
/// taking one of the two sides for what everyone started from.
#[test]
fn one_conflict_settled_in_two_ways_keeps_both_answers() {
    use pkm_core::merge::ConflictChoice;
    for round in 0..40 {
        let name = |device: &str| Replica::new(&format!("{device}{round}"));
        let (mut a, mut b) = (name("a"), name("b"));
        write(&mut a, "Plan.md", "# Plan\n\nThe colour is grey.\n\nEnd.\n");
        meet(&mut a, &mut b, None).unwrap();
        write(&mut a, "Plan.md", "# Plan\n\nThe colour is red.\n\nEnd.\n");
        write(&mut b, "Plan.md", "# Plan\n\nThe colour is blue.\n\nEnd.\n");
        meet(&mut a, &mut b, None).unwrap();
        assert!(a.pending_conflict("Plan.md").is_some());
        assert!(a.resolve_pending("Plan.md", ConflictChoice::KeepShown));
        assert!(b.resolve_pending("Plan.md", ConflictChoice::KeepOther));
        meet(&mut a, &mut b, None).unwrap();

        let record = a.pending_conflict("Plan.md").expect("two answers");
        assert_eq!(b.pending_conflict("Plan.md").as_ref(), Some(&record));
        let sides = format!("{}{}", record.shown, record.other);
        assert!(sides.contains("red") && sides.contains("blue"), "{sides}");
        assert!(a.resolve_pending("Plan.md", ConflictChoice::KeepShown));
        meet(&mut a, &mut b, None).unwrap();
        assert_converged(&[a, b]);
    }
}

/// The same, over and over: however long the two go on disagreeing, neither
/// answer ever wins without a word.
#[test]
fn a_disagreement_that_goes_on_is_asked_about_every_time() {
    use pkm_core::merge::ConflictChoice;
    let note = |word: &str| format!("# Plan\n\nThe colour is {word}.\n\nEnd.\n");
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", &note("grey"));
    meet(&mut a, &mut b, None).unwrap();
    write(&mut a, "Plan.md", &note("red"));
    write(&mut b, "Plan.md", &note("blue"));
    for round in 0..30 {
        meet(&mut a, &mut b, None).unwrap();
        for (device, wanted) in [(&mut a, "red"), (&mut b, "blue")] {
            let record = device
                .pending_conflict("Plan.md")
                .unwrap_or_else(|| panic!("round {round}: {:?}", text(&device.view(), "Plan.md")));
            let sides = format!("{}{}", record.shown, record.other);
            assert!(sides.contains("red") && sides.contains("blue"), "{sides}");
            let choice = if record.shown.contains(wanted) {
                ConflictChoice::KeepShown
            } else {
                ConflictChoice::KeepOther
            };
            assert!(device.resolve_pending("Plan.md", choice));
        }
    }
}

/// The same while both go on writing elsewhere after each answer, for a save or
/// for twenty, and begin their sentences anew: at whatever depth of the history
/// the disputed answers lie, no merge settles them.
#[test]
fn a_disagreement_is_not_settled_by_writing_on() {
    use pkm_core::merge::ConflictChoice;
    for seed in 0..60 {
        let mut rng = Rng(seed + 1);
        let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
        let note = "# Plan\n\n[a]\n\nThe colour is grey.\n\n[b]\n\nEnd.\n";
        write(&mut a, "Plan.md", note);
        meet(&mut a, &mut b, None).unwrap();
        // They write together for a while first, their changes crossing.
        for (rounds, answers) in [(rng.below(20), false), (15, true)] {
            for round in 0..rounds {
                for (device, wanted, mark) in [(&mut a, "red", "[a]"), (&mut b, "blue", "[b]")] {
                    if answers && round > 0 {
                        let record = device.pending_conflict("Plan.md").unwrap_or_else(|| {
                            let now = text(&device.view(), "Plan.md");
                            panic!("seed {seed}, round {round}: {now:?}")
                        });
                        let (shown, other) = (&record.shown, &record.other);
                        let both = [shown, other].map(|side| side.contains(wanted));
                        assert_ne!(both[0], both[1], "seed {seed}: {record:?}");
                        let choice = if both[0] {
                            ConflictChoice::KeepShown
                        } else {
                            ConflictChoice::KeepOther
                        };
                        assert!(device.resolve_pending("Plan.md", choice));
                    }
                    for save in 0..if answers { rng.below(20) } else { 1 } {
                        let now = text(&device.view(), "Plan.md").unwrap();
                        let start = now.find(mark).unwrap();
                        let end = start + now[start..].find('\n').unwrap();
                        let anew = rng.below(5) == 0;
                        let from = if anew { start + mark.len() } else { end };
                        let next = format!("{} {round}.{save}{}", &now[..from], &now[end..]);
                        write(device, "Plan.md", &next);
                    }
                    if answers && round == 0 {
                        let now = text(&device.view(), "Plan.md").unwrap();
                        write(device, "Plan.md", &now.replace("grey", wanted));
                    }
                }
                meet(&mut a, &mut b, None).unwrap();
            }
        }
    }
}

/// The side chosen conflicts with two earlier heads together, while each of
/// them alone merges with it. What such a head wrote is in the answer, or is
/// asked about next; it never goes without a word.
#[test]
fn keeping_the_other_side_keeps_what_the_choice_was_not_about() {
    use pkm_core::merge::{ConflictChoice, merge3};
    let base = "one two three four five six\n";
    let mut met = 0;
    for round in 0..4000 {
        let mut rng = Rng(round + 1);
        // Each device writes one word of its own, and may take out others.
        let mut edits = Vec::new();
        for own in ["Anna", "Ben", "Cyril"] {
            let mut words: Vec<&str> = base.split_whitespace().collect();
            let at = rng.below(words.len());
            words.splice(at..(at + rng.below(3)).min(words.len()), [own]);
            edits.push(format!("{}\n", words.join(" ")));
        }
        let mut devices: Vec<Replica> = (0..3)
            .map(|n| Replica::new(&format!("{n}-{round}")))
            .collect();
        write(&mut devices[0], "Plan.md", base);
        settle(&mut devices);
        for (device, edit) in devices.iter_mut().zip(&edits) {
            write(device, "Plan.md", edit);
        }
        settle(&mut devices);
        let Some(record) = devices[0].pending_conflict("Plan.md") else {
            continue;
        };
        let fits = |edit: &&String| {
            **edit != record.other
                && matches!(
                    merge3(base, edit, &record.other),
                    pkm_core::merge::Merge::Clean(_)
                )
        };
        let fitting: Vec<&String> = edits.iter().filter(fits).collect();
        met += usize::from(fitting.len() == 2);
        assert!(devices[0].resolve_pending("Plan.md", ConflictChoice::KeepOther));
        settle(&mut devices);
        let mut now = text(&devices[1].view(), "Plan.md").unwrap();
        if let Some(next) = devices[1].pending_conflict("Plan.md") {
            now = format!("{}{}", next.shown, next.other);
        }
        for own in ["Anna", "Ben", "Cyril"] {
            if fitting.iter().any(|edit| edit.contains(own)) {
                assert!(
                    now.contains(own),
                    "round {round}: {own} is gone\n{edits:?}\n{record:?}\n{now}"
                );
            }
        }
    }
    assert!(met > 0, "the case never came up");
}

/// An editor on one device: letters go in behind the last ones written there,
/// saves come in the middle of words, and what arrived meanwhile is merged.
struct Writer {
    words: Vec<char>,
    typed: usize,
    first: char,
    base: String,
    held: String,
}

impl Writer {
    fn new(note: &str, words: &str) -> Self {
        Self {
            words: words.chars().collect(),
            typed: 0,
            first: words.trim().chars().next().unwrap(),
            base: note.to_owned(),
            held: note.to_owned(),
        }
    }

    /// Writes the next `letters`. Its words are in capitals or not, so the
    /// place behind the last of them is known in any text.
    fn write(&mut self, letters: usize) {
        // A space alone has no place of its own to be known by.
        let letters = if self.typed == 0 {
            letters + 1
        } else {
            letters
        };
        for _ in 0..letters {
            let Some(letter) = self.words.get(self.typed) else {
                return;
            };
            let mine = |c: char| c.is_alphabetic() && c.is_uppercase() == self.first.is_uppercase();
            let line = self.held.rfind('|').unwrap() + 1;
            let mut at = self.held[line..].rfind(mine).map_or_else(
                || line + self.held[line..].trim_end().len(),
                |at| line + at + 1,
            );
            if self.typed > 0
                && self.words[self.typed - 1] == ' '
                && self.held[at..].starts_with(' ')
            {
                at += 1;
            }
            self.held.insert(at, *letter);
            self.typed += 1;
        }
    }

    fn save(&mut self, device: &mut Replica, trace: &str) {
        let latest = text(&device.view(), "Plan.md").unwrap();
        if latest != self.base && self.held != self.base {
            match pkm_core::merge::merge3(&self.base, &self.held, &latest) {
                pkm_core::merge::Merge::Clean(both) => self.held = both,
                pkm_core::merge::Merge::Conflict => {
                    panic!("{trace}: {:?} {:?} {latest:?}", self.base, self.held)
                }
            }
        } else if self.held == self.base {
            self.held = latest.clone();
        }
        if self.held != latest {
            write(device, "Plan.md", &self.held);
        }
        self.base = self.held.clone();
    }
}

/// Two people write on at the very same place, letter by letter, while their
/// saves cross: every word of both is there in one piece, and nobody is asked.
#[test]
fn words_written_at_one_place_at_once_are_all_kept() {
    for round in 0..400 {
        let mut rng = Rng(round + 1);
        let note = if round % 2 == 0 {
            "# Plan\n\n|\n"
        } else {
            "# Plan\n\n| \n"
        };
        let (mut a, mut b) = (
            Replica::new(&format!("a{round}")),
            Replica::new(&format!("b{round}")),
        );
        write(&mut a, "Plan.md", note);
        meet(&mut a, &mut b, None).unwrap();
        let (mine, theirs) = (
            " alpha bravo charlie delta echo",
            " ONE TWO THREE FOUR FIVE SIX",
        );
        let mut writers = [Writer::new(note, mine), Writer::new(note, theirs)];
        for step in 0..400 {
            let trace = format!("round {round} step {step}");
            let who = rng.below(2);
            match rng.below(5) {
                0 | 1 => writers[who].write(1 + rng.below(4)),
                2 | 3 => writers[who].save([&mut a, &mut b][who], &trace),
                _ => meet(&mut a, &mut b, None).unwrap(),
            }
            if let Some(record) = a.pending_conflict("Plan.md") {
                panic!("{trace}: {record:?}");
            }
        }
        for _ in 0..3 {
            writers[0].save(&mut a, "end");
            writers[1].save(&mut b, "end");
            meet(&mut a, &mut b, None).unwrap();
        }
        let now = text(&a.view(), "Plan.md").unwrap();
        for word in format!("{mine}{theirs}").split_whitespace() {
            // Someone who writes right in front of the other's word writes up
            // to it, as they would alone, so only letters of one case count.
            let upper = word.starts_with(char::is_uppercase);
            let found = now
                .split(|c: char| !c.is_alphabetic() || c.is_uppercase() != upper)
                .filter(|one| *one == word);
            assert_eq!(found.count(), 1, "round {round}: {word} in {now:?}");
        }
    }
}
