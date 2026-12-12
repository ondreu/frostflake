//! Compaction (mesh bug B2, `docs/bugs/2026-12-11-sync.md`): the durable
//! log and resident content must stay bounded by the live vault, not by
//! total history. A device offline across a compaction still converges
//! (full-state fallback when its frontier predates the floor), and a
//! pending conflict — both sides and their merge base — survives
//! compaction on disk and in RAM.

use pkm_mesh::{Device, RecoveryKit, connect};

fn vault_pair() -> (Device, Device) {
    let kit = RecoveryKit::generate();
    let root = kit.root_key("pass");
    let mut a = Device::first(&root, "alpha");
    let mut b = Device::joining(a.roster.create_op().clone()).unwrap();
    a.approve(b.member_key(), "beta").unwrap();
    connect(&mut a, &mut b, None).unwrap();
    (a, b)
}

fn write(device: &mut Device, path: &str, text: &str) {
    device.replica.write(path, Some(text.as_bytes().to_vec()));
}

/// Many edits of the same files: after compaction the log and the
/// resident content are bounded by the live files, not by every edit
/// ever made (B2: `mesh.log` reached ~2 GB and RSS 6-8 GB for ~450 files).
#[test]
fn log_and_resident_content_stay_bounded_after_many_edits_of_the_same_files() {
    let (mut a, _b) = vault_pair();
    let blob = vec![b'x'; 64 * 1024];
    // Distinct content every step, so every write is a new version.
    for step in 0..200u32 {
        let mut big = blob.clone();
        big[..4].copy_from_slice(&step.to_be_bytes());
        a.replica.write("Big.bin", Some(big));
        a.replica
            .write("note.md", Some(format!("step {step}\n").into_bytes()));
    }
    // Frame everything durable-in-memory (sync() appends the framed log).
    a.sync();
    let before = a.bytes().len();
    // Compact repeatedly until stable: the log must shrink to roughly
    // the live content (two live files), not keep every version.
    for _ in 0..4 {
        a.compact(u64::MAX).expect("compact");
    }
    let after = a.bytes().len();
    let live = 64 * 1024 + "step 199\n".len();
    assert!(
        after < before / 4,
        "log did not shrink under compaction: before={before} after={after}"
    );
    assert!(
        after < live * 4 + 64 * 1024,
        "compacted log {after} is not bounded near live content {live}"
    );
    // Resident content: no non-live version keeps its bytes in RAM.
    let resident = a.replica.resident_content_bytes();
    assert!(
        resident < live * 2 + 1024,
        "resident content {resident} tracks history, not the live vault ({live})"
    );
    assert_eq!(
        a.replica.view().get("note.md").map(|b| b.as_slice()),
        Some(b"step 199\n".as_slice())
    );
    assert_eq!(
        a.replica.view().get("Big.bin").map(|b| b.len()),
        Some(blob.len())
    );
}

/// A device that was offline while the others compacted still converges:
/// its frontier predates the compaction floor, so the pair falls back to
/// a full-state transfer instead of re-sending dropped history (or
/// failing).
#[test]
fn a_device_offline_across_a_compaction_still_converges() {
    let (mut a, mut b) = vault_pair();
    // b goes offline after this point.
    for step in 0..30 {
        write(&mut a, "note.md", &format!("a step {step}\n"));
        a.compact(0).expect("compact a");
    }
    // b writes while a is compacting away the history b never saw.
    write(&mut b, "from-b.md", "hello from b\n");
    assert!(
        !b.replica.view().contains_key("note.md"),
        "b must start behind"
    );
    connect(&mut a, &mut b, None).expect("offline device must converge");
    eprintln!(
        "DBG offline: b heads note={:?} b view keys={:?} b frontier={:?} a floor={:?} b floor={:?}",
        b.replica.heads("note.md"),
        b.replica.view().keys().collect::<Vec<_>>(),
        b.replica.frontier(),
        a.replica.floor(),
        b.replica.floor()
    );
    assert_eq!(a.replica.view(), b.replica.view());
    assert!(b.replica.view().contains_key("note.md"));
    assert!(a.replica.view().contains_key("from-b.md"));
    // And it keeps converging afterwards.
    write(&mut a, "note.md", "a final\n");
    a.compact(0).expect("compact a again");
    {
        let snap = a.replica.snapshot_for(&b.replica.frontier());
        eprintln!("DBG pre-second: snap len={} seqs={:?} behind={} a-frontier={:?} b-frontier={:?}",
            snap.len(), snap.iter().map(|e| e.seq).collect::<Vec<_>>(),
            !a.replica.frontier_at_or_after_floor(&b.replica.frontier()),
            a.replica.frontier(), b.replica.frontier());
    }
    connect(&mut a, &mut b, None).expect("second converge");
    eprintln!("DBG second: b heads note={:?} b view keys={:?} a heads={:?}",
        b.replica.heads("note.md"), b.replica.view().keys().collect::<Vec<_>>(), a.replica.heads("note.md"));
    assert_eq!(a.replica.view(), b.replica.view());
    assert_eq!(
        b.replica
            .view()
            .get("note.md")
            .map(|v| String::from_utf8_lossy(v).into_owned()),
        Some("a final\n".to_owned())
    );
}

/// A pending conflict needs both sides and their merge base; compaction
/// must keep all three, on disk (reopen) and in RAM, or sync step 2
/// loses the record it derived.
#[test]
fn pending_conflicts_survive_compaction() {
    let (mut a, mut b) = vault_pair();
    write(&mut a, "note.md", "base line\nsecond\n");
    write(&mut b, "note.md", "base line\nsecond\n");
    connect(&mut a, &mut b, None).unwrap();
    write(&mut a, "note.md", "alpha edits the same line\nsecond\n");
    write(&mut b, "note.md", "beta edits the same line\nsecond\n");
    connect(&mut a, &mut b, None).unwrap();
    // Fill history with superseded versions of other files, then compact hard.
    for step in 0..20 {
        write(
            &mut a,
            "filler.md",
            &format!("filler step {step} padding padding\n"),
        );
    }
    connect(&mut a, &mut b, None).unwrap();
    let pending_before = a.replica.pending_conflicts();
    assert_eq!(
        pending_before.len(),
        1,
        "expected one pending conflict, got {pending_before:?}"
    );
    let view_before = a.replica.view();

    a.compact(0).expect("compact with a pending conflict");
    assert_eq!(
        a.replica.view(),
        view_before,
        "view changed under compaction"
    );
    assert_eq!(a.replica.pending_conflicts(), pending_before);

    // Reopen from the compacted bytes: the conflict must still be there.
    let key = std::sync::Arc::clone(&a.key);
    let bytes = a.bytes().to_vec();
    let (reopened, kept) = Device::open(key, &bytes).expect("reopen compacted device");
    eprintln!(
        "DBG pending reopen: heads note={:?} view keys={:?} pending={:?} frontier={:?} floor={:?}",
        reopened.replica.heads("note.md"),
        reopened.replica.view().keys().collect::<Vec<_>>(),
        reopened.replica.pending_conflicts().len(),
        reopened.replica.frontier(),
        reopened.replica.floor()
    );
    assert_eq!(kept, bytes.len());
    assert_eq!(reopened.replica.view(), view_before);
    assert_eq!(reopened.replica.pending_conflicts(), pending_before);

    // Resolving after compaction still works and converges.
    assert!(
        a.replica
            .resolve_pending("note.md", pkm_core::merge::ConflictChoice::KeepBoth)
    );
    a.compact(0).expect("compact after resolve");
    connect(&mut a, &mut b, None).expect("converge after resolve+compact");
    assert_eq!(a.replica.view(), b.replica.view());
    assert!(a.replica.pending_conflicts().is_empty());
}

/// Compaction is lossless for the view and the frontier: reopening the
/// compacted log yields the same device, and further writes continue
/// the authors' logs without forking (seq/prev continuity).
#[test]
fn compaction_preserves_view_frontier_and_continues_without_forking() {
    let (mut a, mut b) = vault_pair();
    for step in 0..10 {
        write(&mut a, "note.md", &format!("step {step}\n"));
        write(&mut b, "other.md", &format!("other {step}\n"));
    }
    connect(&mut a, &mut b, None).unwrap();
    let frontier_before = a.replica.frontier();
    let view_before = a.replica.view();

    a.compact(0).expect("compact");
    b.compact(0).expect("compact b");
    assert_eq!(a.replica.frontier(), frontier_before);
    assert_eq!(a.replica.view(), view_before);

    write(&mut a, "note.md", "after compaction\n");
    write(&mut b, "other.md", "b after compaction\n");
    connect(&mut a, &mut b, None).expect("post-compaction sync must not fork");
    assert_eq!(a.replica.view(), b.replica.view());
    assert!(a.replica.view().contains_key("note.md"));
}

/// A checkpointed log reopens to the same view, roster and membership,
/// including removal cutoffs (what a removed device wrote later stays
/// hidden after compaction + reopen).
#[test]
fn a_compacted_log_reopens_with_membership_and_cutoffs() {
    let kit = RecoveryKit::generate();
    let root = kit.root_key("pass");
    let mut a = Device::first(&root, "alpha");
    let mut b = Device::joining(a.roster.create_op().clone()).unwrap();
    let mut c = Device::joining(a.roster.create_op().clone()).unwrap();
    a.approve(b.member_key(), "beta").unwrap();
    a.approve(c.member_key(), "gamma").unwrap();
    connect(&mut a, &mut b, None).unwrap();
    connect(&mut a, &mut c, None).unwrap();
    write(&mut c, "secret.md", "from gamma\n");
    connect(&mut a, &mut c, None).unwrap();
    let gamma = c.member_key();
    a.remove(gamma).unwrap();
    // Gamma writes after its removal; a member that knows must hide it.
    write(&mut c, "late.md", "written after removal\n");
    let _ = connect(&mut a, &mut c, None);
    a.refresh_cutoffs();
    assert!(
        !a.replica.view().contains_key("late.md"),
        "cutoff must hide late writes"
    );
    for step in 0..10 {
        write(&mut a, "note.md", &format!("step {step}\n"));
    }
    a.compact(0).expect("compact");
    let key = std::sync::Arc::clone(&a.key);
    let bytes = a.bytes().to_vec();
    let (reopened, _) = Device::open(key, &bytes).expect("reopen");
    assert!(!reopened.replica.view().contains_key("late.md"));
    assert_eq!(reopened.replica.view(), a.replica.view());
    assert!(!reopened.roster.is_member(&gamma));
}
