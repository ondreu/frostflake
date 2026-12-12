//! Several in-process devices that edit, delete, and meet in random orders
//! (Iris's list of simulation tests, items 1 to 7 and 9; membership and
//! signatures come later).

use std::collections::BTreeMap;

use pkm_core::paths::path_key;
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
    assert_eq!(pkm_mesh::copy_origin(&copy).as_deref(), Some("Plan.md"));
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
fn a_rename_concurrent_with_an_edit_keeps_both() {
    // A rename is a delete and a create, so the edit stays at the old path.
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", "v0\n");
    meet(&mut a, &mut b, None).unwrap();
    a.write("Plan.md", None);
    write(&mut a, "Archive/Plan.md", "v0\n");
    write(&mut b, "Plan.md", "v0\nedited on b\n");
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        let view = device.view();
        assert_eq!(text(&view, "Archive/Plan.md").as_deref(), Some("v0\n"));
        assert_eq!(text(&view, "Plan.md").as_deref(), Some("v0\nedited on b\n"));
    }
}

#[test]
fn two_renames_of_one_note_keep_both_targets() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", "v0\n");
    meet(&mut a, &mut b, None).unwrap();
    a.write("Plan.md", None);
    write(&mut a, "Work/Plan.md", "v0\n");
    b.write("Plan.md", None);
    write(&mut b, "Home/Plan.md", "v0\n");
    meet(&mut a, &mut b, None).unwrap();
    let view = a.view();
    assert_eq!(view, b.view());
    assert_eq!(
        view.keys().collect::<Vec<_>>(),
        ["Home/Plan.md", "Work/Plan.md"]
    );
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
fn a_copy_name_taken_by_a_real_note_is_lengthened_the_same_way_everywhere() {
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    write(&mut a, "Plan.md", "v0\n");
    meet(&mut a, &mut b, None).unwrap();
    write(&mut a, "Plan.md", "from a\n");
    write(&mut b, "Plan.md", "from b\n");
    // Find the copy name this conflict will get, and take it with a note.
    let mut probe_a = a.clone();
    let mut probe_b = b.clone();
    meet(&mut probe_a, &mut probe_b, None).unwrap();
    let short = probe_a
        .view()
        .into_keys()
        .find(|path| path.contains("(conflict "))
        .unwrap();
    write(&mut a, &short, "a real note with that name\n");
    meet(&mut a, &mut b, None).unwrap();
    let view = a.view();
    assert_eq!(view, b.view());
    assert_eq!(
        text(&view, &short).as_deref(),
        Some("a real note with that name\n")
    );
    let long = view
        .keys()
        .find(|path| path.contains("(conflict ") && **path != short)
        .unwrap()
        .clone();
    assert_eq!(long.len(), short.len() + 4, "{long}");
    // Keeping the lengthened copy works like any other copy.
    write(&mut b, &long, "kept\n");
    meet(&mut a, &mut b, None).unwrap();
    for device in [&a, &b] {
        let view = device.view();
        assert_eq!(view.len(), 3, "{:?}", view.keys());
        assert_eq!(text(&view, &long).as_deref(), Some("kept\n"));
    }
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
    // The two creations conflict as one file: one keeps the path (in its
    // own spelling), the other becomes a copy named after that spelling.
    let plans: Vec<&String> = view
        .keys()
        .filter(|path| path_key(path).starts_with("plan"))
        .collect();
    assert_eq!(plans.len(), 2, "{plans:?}");
    let owner = plans
        .iter()
        .find(|path| !path.contains("conflict"))
        .unwrap();
    let copy = plans.iter().find(|path| path.contains("conflict")).unwrap();
    assert!(
        copy.starts_with(&owner[..owner.len() - 3]),
        "{owner} {copy}"
    );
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
    use pkm_mesh::{copy_name, copy_origin};
    for (note, tag) in [
        ("Plan.md", "3f9edc47"),
        ("Notes/Plan.md", "3f9edc473f9e"),
        ("Notes/archive.tar.gz", "0123abcd"),
        ("Notes/README", "deadbeef"),
    ] {
        assert_eq!(copy_origin(&copy_name(note, tag)).as_deref(), Some(note));
        assert_eq!(
            pkm_core::paths::conflict_note(&copy_name(note, tag)).as_deref(),
            Some(note)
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
