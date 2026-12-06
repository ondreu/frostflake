//! Several in-process devices that edit, delete, and meet in random orders
//! (Iris's list of simulation tests, items 1 to 7 and 9; membership and
//! signatures come later).

use std::collections::BTreeMap;

use pkm_mesh::{Replica, SyncError, copy_name, meet};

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
    for device in &devices[1..] {
        assert_eq!(device.view(), first, "{:?} differs", device.author());
    }
}

const PATHS: [&str; 4] = ["Daily.md", "Plan.md", "Ideas/Seed.md", "photo.png"];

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
    for seed in 1..=40u64 {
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
fn overlapping_edits_keep_both_with_the_same_copy_name_everywhere() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", "budget: 10\n");
    meet(&mut a, &mut b, None).unwrap();
    write(&mut a, "Plan.md", "budget: 12\n");
    write(&mut b, "Plan.md", "budget: 15\n");
    meet(&mut a, &mut b, None).unwrap();
    meet(&mut a, &mut b, None).unwrap();
    let view = a.view();
    assert_eq!(view, b.view());
    assert_eq!(view.len(), 2, "{:?}", view.keys());
    let copy = view
        .keys()
        .find(|path| path.contains("(conflict "))
        .unwrap()
        .clone();
    assert!(
        copy.starts_with("Plan (conflict ") && copy.ends_with(").md"),
        "{copy}"
    );
    let mut kept: Vec<_> = view
        .values()
        .map(|bytes| String::from_utf8(bytes.clone()).unwrap())
        .collect();
    kept.sort();
    assert_eq!(kept, ["budget: 12\n", "budget: 15\n"]);

    // Writing the note settles the conflict on every device.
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
fn keeping_a_conflict_copy_makes_it_a_note_of_its_own() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", "v0\n");
    meet(&mut a, &mut b, None).unwrap();
    write(&mut a, "Plan.md", "from a\n");
    write(&mut b, "Plan.md", "from b\n");
    meet(&mut a, &mut b, None).unwrap();
    let view = a.view();
    let copy = view
        .keys()
        .find(|path| path.contains("(conflict "))
        .unwrap()
        .clone();
    let winner = text(&view, "Plan.md").unwrap();
    write(&mut a, &copy, "kept and edited\n");
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        let view = device.view();
        assert_eq!(view.len(), 2, "{:?}", view.keys());
        assert_eq!(text(&view, "Plan.md").as_deref(), Some(winner.as_str()));
        assert_eq!(text(&view, &copy).as_deref(), Some("kept and edited\n"));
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
fn binary_files_never_merge() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    a.write("photo.png", Some(vec![1, 2, 3]));
    meet(&mut a, &mut b, None).unwrap();
    a.write("photo.png", Some(vec![1, 2, 4]));
    b.write("photo.png", Some(vec![9, 2, 3]));
    meet(&mut a, &mut b, None).unwrap();
    let view = a.view();
    assert_eq!(view, b.view());
    assert_eq!(view.len(), 2, "{:?}", view.keys());
    assert!(
        view.keys()
            .any(|path| path.starts_with("photo (conflict ") && path.ends_with(").png"))
    );
}

#[test]
fn copy_names_keep_the_folder_and_extension() {
    assert_eq!(
        copy_name("Notes/Plan.md", "3f9edc47"),
        "Notes/Plan (conflict 3f9edc47).md"
    );
    assert_eq!(
        copy_name("README", "3f9edc47"),
        "README (conflict 3f9edc47)"
    );
    assert_eq!(copy_name(".hidden", "ab"), ".hidden (conflict ab)");
}
