//! Compaction (mesh bug B2, `docs/bugs/2026-12-11-sync.md`): the durable
//! log and resident content must stay bounded by the live vault, not by
//! total history. A device offline across a compaction still converges
//! (full-state fallback when its frontier predates the floor), and a
//! pending conflict — both sides and their merge base — survives
//! compaction on disk and in RAM.

use pkm_mesh::{Device, RecoveryKit, Replica, connect};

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
    assert_eq!(a.replica.view(), b.replica.view());
    assert!(b.replica.view().contains_key("note.md"));
    assert!(a.replica.view().contains_key("from-b.md"));
    // And it keeps converging afterwards.
    write(&mut a, "note.md", "a final\n");
    a.compact(0).expect("compact a again");
    connect(&mut a, &mut b, None).expect("second converge");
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

/// Three devices: gamma goes offline while alpha compacts repeatedly
/// (floor advances past gamma's frontier) and beta keeps editing.
/// One budgeted session gamma--alpha must converge gamma fully: the
/// log index is never dropped by compaction, only non-live content,
/// so prefix rounds carry gamma across the floor. (Regression: the
/// per-session snapshot fallback duplicated the whole delta on the
/// wire and churn sessions never finished — replicas diverged.)
#[test]
fn three_devices_converge_when_one_was_offline_across_compactions() {
    use pkm_mesh::session::{Conn, NoSave, run};
    use std::sync::mpsc::{Receiver, Sender, channel};

    struct Pipe {
        tx: Sender<Vec<u8>>,
        rx: Receiver<Vec<u8>>,
        budget: usize,
    }
    impl Conn for Pipe {
        fn send(&mut self, message: &[u8]) -> std::io::Result<()> {
            if self.budget == 0 {
                return Err(std::io::ErrorKind::ConnectionReset.into());
            }
            self.budget -= 1;
            self.tx
                .send(message.to_vec())
                .map_err(|_| std::io::ErrorKind::BrokenPipe.into())
        }
        fn recv(&mut self) -> std::io::Result<Vec<u8>> {
            self.rx
                .recv()
                .map_err(|_| std::io::ErrorKind::ConnectionReset.into())
        }
        fn binding(&self) -> [u8; 32] {
            [9; 32]
        }
    }
    fn budgeted_session(a: &mut Device, b: &mut Device, budget: usize) -> Result<(), String> {
        let (a_tx, b_rx) = channel();
        let (b_tx, a_rx) = channel();
        let mut left = Pipe {
            tx: a_tx,
            rx: a_rx,
            budget,
        };
        let mut right = Pipe {
            tx: b_tx,
            rx: b_rx,
            budget,
        };
        std::thread::scope(|scope| {
            let first = scope.spawn(move || run(a, &mut NoSave, &mut left, true));
            let second = scope.spawn(move || run(b, &mut NoSave, &mut right, false));
            let first = first.join().unwrap();
            let second = second.join().unwrap();
            first.map(|_| ()).map_err(|e| format!("{e:?}"))?;
            second.map(|_| ()).map_err(|e| format!("{e:?}"))
        })
    }

    let kit = RecoveryKit::generate();
    let root = kit.root_key("pass");
    let mut a = Device::first(&root, "alpha");
    let mut b = Device::joining(a.roster.create_op().clone()).unwrap();
    let mut c = Device::joining(a.roster.create_op().clone()).unwrap();
    a.approve(b.member_key(), "beta").unwrap();
    a.approve(c.member_key(), "gamma").unwrap();
    connect(&mut a, &mut b, None).unwrap();
    connect(&mut a, &mut c, None).unwrap();
    // Shared base, then gamma goes offline.
    write(&mut a, "note.md", "base\n");
    connect(&mut a, &mut b, None).unwrap();
    connect(&mut a, &mut c, None).unwrap();
    // Alpha edits + compacts 40 times (floor passes gamma's frontier);
    // beta edits note.md too (kept via heads).
    for step in 0..40 {
        write(&mut a, "note.md", &format!("alpha step {step}\n"));
        a.compact(0).expect("compact alpha");
        if step % 2 == 0 {
            write(&mut b, "from-beta.md", &format!("beta step {step}\n"));
        }
    }
    connect(&mut a, &mut b, None).unwrap();
    assert!(
        !c.replica.view().contains_key("from-beta.md"),
        "gamma must start behind"
    );
    // One budgeted session must fully converge alpha--gamma: gamma's
    // frontier predates alpha's floor, yet prefix rounds (index kept,
    // live content kept) carry it across within a modest budget.
    // Budget is generous but finite: ordinary rounds plus the
    // fetch-on-demand exchange (bug B2) must converge in one session.
    budgeted_session(&mut a, &mut c, 400).expect("budgeted session must converge");
    assert_eq!(a.replica.view(), c.replica.view(), "alpha/gamma diverged");
    // And gamma--beta converges too (three-way agreement).
    connect(&mut b, &mut c, None).expect("beta/gamma converge");
    assert_eq!(b.replica.view(), c.replica.view(), "beta/gamma diverged");
    assert_eq!(a.replica.view(), b.replica.view(), "alpha/beta diverged");
}

/// Regression (churn run 2+): interleaved edits from two authors, then
/// compaction and reopen. The checkpoint rewrite must emit entries
/// parents-before-children across authors; grouped by author it
/// reopens only when device-key order luckily places parents first,
/// and a restarted device then fails with UnknownParent forever.
#[test]
fn interleaved_two_author_history_reopens_after_compaction() {
    let (mut a, mut b) = vault_pair();
    for step in 0..25 {
        write(&mut a, "shared.md", &format!("alpha {step}\n"));
        write(&mut b, "shared.md", &format!("beta {step}\n"));
        write(&mut a, "alpha-only.md", &format!("a {step}\n"));
        write(&mut b, "beta-only.md", &format!("b {step}\n"));
        if step % 3 == 0 {
            connect(&mut a, &mut b, None).unwrap();
        }
    }
    connect(&mut a, &mut b, None).unwrap();
    let view_before = a.replica.view();
    assert_eq!(a.replica.view(), b.replica.view());
    a.compact(0).expect("compact alpha");
    b.compact(0).expect("compact beta");
    for device in [&a, &b] {
        let key = std::sync::Arc::clone(&device.key);
        let bytes = device.bytes().to_vec();
        let (reopened, kept) =
            Device::open(key, &bytes).expect("compacted interleaved log must reopen");
        assert_eq!(kept, bytes.len());
        assert_eq!(reopened.replica.view(), view_before);
    }
}

/// Regression (churn run 7, Notes/N19.md): a merge base dropped by
/// compaction BEFORE the concurrent head arrives must not change the
/// view. Alpha drops the base while its only head descends from it;
/// beta's concurrent edit then makes it the merge base. Views must
/// still agree after sync (fetch-on-demand re-sends the base).
#[test]
fn dropped_merge_base_is_refetched_so_views_agree() {
    let (mut a, mut b) = vault_pair();
    write(&mut a, "note.md", "line one\nline two\n");
    write(&mut b, "note.md", "line one\nline two\n");
    connect(&mut a, &mut b, None).unwrap();
    // Alpha appends a line and compacts: the shared base becomes a
    // non-head ancestor and its content is dropped on alpha.
    write(&mut a, "note.md", "line one\nline two\nalpha append\n");
    a.compact(0).expect("compact alpha (drops base)");
    // Beta instead rewrites the first line (concurrent head).
    write(&mut b, "note.md", "beta first\nline two\n");
    connect(&mut a, &mut b, None).expect("converge after base drop");
    assert_eq!(
        a.replica.view(),
        b.replica.view(),
        "views must agree whether or not the merge base was retained"
    );
}

/// Step 3 rename lineage across compaction (B2 + step 3 merge): a file
/// renamed on beta (delete at old path + create of the same bytes at
/// the new one) must collapse to the winner name on alpha even after
/// alpha compacted away the base bytes — lineage matching is by
/// content digest, and the dropped base is re-fetched on demand for
/// the collapse merge. Views must agree on both devices.
#[test]
fn rename_lineage_collapses_identically_across_a_compaction() {
    let (mut a, mut b) = vault_pair();
    write(&mut a, "Notes/Old.md", "rename me\nsecond line\n");
    connect(&mut a, &mut b, None).unwrap();
    // Beta renames (delete + create with same bytes) and edits the
    // renamed file; alpha meanwhile edits the old path's successor
    // versions and compacts the base away locally.
    let shown = b.replica.shows("Notes/Old.md");
    let bytes = b"rename me\nsecond line\n".to_vec();
    b.replica.write_based("Notes/New.md", Some(bytes), &shown);
    b.replica.write_based("Notes/Old.md", None, &shown);
    write(
        &mut a,
        "Notes/Old.md",
        "rename me\nsecond line\nalpha tail\n",
    );
    a.compact(0).expect("alpha compacts (drops base bytes)");
    connect(&mut a, &mut b, None).expect("converge across compaction");
    assert_eq!(
        a.replica.view(),
        b.replica.view(),
        "rename lineage must collapse to the same view on both devices"
    );
    let view = a.replica.view();
    assert!(
        view.contains_key("Notes/New.md"),
        "winner name must be shown, got: {:?}",
        view.keys().collect::<Vec<_>>()
    );
    assert!(
        !view.contains_key("Notes/Old.md"),
        "loser name must be collapsed away"
    );
}

/// Regression (mesh stress hunt, seed 7 Notes/N3.md): a merge must not
/// take a side that LOOKS like the winner merely because the winner's
/// bytes were dropped by compaction. Alpha drops the base's bytes, beta
/// edits only the first line, alpha appends: three-way merge at the
/// base gives alpha+beta combined on a device holding all bytes, but a
/// device that dropped the base might shortcut to the first head and
/// drop beta's edit from the view. Views must agree after sync.
#[test]
fn dropped_merge_base_yields_the_same_merged_view_as_a_loaded_one() {
    let (mut a, mut b) = vault_pair();
    write(&mut a, "note.md", "line one\nline two\n");
    write(&mut b, "note.md", "line one\nline two\n");
    connect(&mut a, &mut b, None).unwrap();
    // Beta edits only line 1; alpha appends a line. Both descend from
    // the shared base.
    write(&mut b, "note.md", "beta first\nline two\n");
    write(&mut a, "note.md", "line one\nline two\nalpha append\n");
    // Alpha compacts: the shared base is now a non-head ancestor.
    a.compact(0).expect("compact alpha (drops base bytes)");
    connect(&mut a, &mut b, None).expect("converge across compaction");
    assert_eq!(
        a.replica.view(),
        b.replica.view(),
        "views must agree whether or not the merge base was retained"
    );
    let shown = a
        .replica
        .view()
        .get("note.md")
        .map(|v| String::from_utf8_lossy(v).into_owned());
    assert_eq!(
        shown.as_deref(),
        Some("beta first\nline two\nalpha append\n"),
        "both disjoint edits must survive the merge, got {shown:?}"
    );
}

/// Regression (mesh stress hunt, seed 7): a live head whose content was
/// dropped must not vanish from the view or change the shown side. If
/// compaction dropped the lowest head's bytes, `resolve` must still
/// show the same bytes a peer holding them shows (after fetch-on-demand
/// refills them in the session, or immediately when the cell is
/// resolved by a re-sent entry). The view must never depend on local
/// retention.
#[test]
fn dropped_live_head_content_does_not_change_the_shown_side() {
    let (mut a, mut b) = vault_pair();
    // Two concurrent heads with different bytes; the lower id wins the
    // shown side.
    write(&mut a, "note.md", "from alpha\n");
    write(&mut b, "note.md", "from beta\n");
    connect(&mut a, &mut b, None).unwrap();
    let view_before = a.replica.view();
    assert_eq!(view_before, b.replica.view());
    // Compact both hard: only live heads / pending sides are kept, so
    // after this both heads must still show the same winner.
    a.compact(0).expect("compact alpha");
    b.compact(0).expect("compact beta");
    assert_eq!(
        a.replica.view(),
        view_before,
        "view changed under compaction of live heads"
    );
    assert_eq!(a.replica.view(), b.replica.view());
    connect(&mut a, &mut b, None).expect("converge after compaction");
    assert_eq!(a.replica.view(), b.replica.view());
}

/// Regression (mesh stress hunt, seed 7 Notes/N3.md, minimal shrink):
/// a criss-cross merge base whose bytes were dropped by compaction on
/// one device only. The two heads descend from a diamond whose nearest
/// common ancestor is the diamond's join version; one device dropped
/// that join's bytes, the other kept them. The dropped-base device
/// must not show a single head while the other merges cleanly: after
/// sync (fetch-on-demand refills the base) both views are the merged
/// text. Before the fix the dropped-base device pended the conflict
/// (no merge attempted) and showed the lowest head forever, because
/// `merge` returned `None` on the dropped base and `resolve` fell back
/// to the first head — while the peer merged. Same graph, different
/// trees.
#[test]
fn criss_cross_merge_base_dropped_on_one_device_still_merges_identically() {
    let (mut a, mut b) = vault_pair();
    // Diamond with a real join (seed 7 shape): shared root, two branch
    // versions, then a join version whose parents are both branches
    // (as `resolve_pending`/a disk reconcile settle creates), then the
    // two concurrent heads below.
    write(&mut a, "note.md", "line one\nline two\nline three\n");
    connect(&mut a, &mut b, None).unwrap();
    write(&mut a, "note.md", "line one A\nline two\nline three\n");
    write(&mut b, "note.md", "line one\nline two\nline three B\n");
    connect(&mut a, &mut b, None).unwrap();
    // Join: a version descending from both branch heads with the merged
    // bytes (what a reconcile settle writes). Use write_based with both
    // heads as base so the graph really contains the join.
    let merged = a.replica.view()["note.md"].clone();
    let heads = a.replica.heads("note.md");
    assert_eq!(heads.len(), 2, "diamond heads: {:?}", heads);
    a.replica
        .write_based("note.md", Some(merged.clone()), &heads);
    b.replica
        .write_based("note.md", Some(merged.clone()), &heads);
    connect(&mut a, &mut b, None).unwrap();
    // Now the two real heads: beta rewrites line 1 only, alpha appends.
    write(&mut b, "note.md", "beta first\nline two\nline three B\n");
    write(
        &mut a,
        "note.md",
        "line one A\nline two\nline three B\nalpha tail\n",
    );
    // Alpha compacts: the diamond join (now a non-head ancestor) drops
    // its bytes on alpha only. Beta still holds them.
    a.compact(0).expect("compact alpha (drops join bytes)");
    connect(&mut a, &mut b, None).expect("converge across compaction");
    assert_eq!(
        a.replica.view(),
        b.replica.view(),
        "a dropped merge base must not change the merged view"
    );
    let shown = a
        .replica
        .view()
        .get("note.md")
        .map(|v| String::from_utf8_lossy(v).into_owned());
    assert_eq!(
        shown.as_deref(),
        Some("beta first\nline two\nline three B\nalpha tail\n"),
        "both disjoint edits must survive, got {shown:?}"
    );
}

/// MESH-STRESS-06: compaction drops a version that is not a head yet —
/// a later concurrent edit turns it into the merge base. The view must
/// stay a pure function of the log, not of which device compacted when.
/// Two replicas share a three-step text history; the second one compacts
/// while it has a single head (dropping the grandparent), then both
/// record the same concurrent edit on top of the grandparent.
#[test]
fn a_future_merge_base_dropped_by_compaction_does_not_split_the_view() {
    let path = "Notes/Plan.md";
    let base = b"alpha\nbeta\ngamma\n".to_vec();
    let mut plain = Replica::new("plain");
    plain.write(path, Some(base.clone()));
    let base_id = plain.heads(path)[0];
    plain.write(path, Some(b"ALPHA\nbeta\ngamma\n".to_vec()));
    plain.write(path, Some(b"ALPHA\nBETA\ngamma\n".to_vec()));

    let mut compacted = plain.clone();
    // Before the fix this dropped the grandparent's bytes; after it the
    // bytes stay resident, which is the point of the regression test.
    compacted.compact();

    // A concurrent edit based on the grandparent arrives at both replicas.
    let concurrent = b"alpha\nbeta\nGAMMA\n".to_vec();
    plain.write_based(path, Some(concurrent.clone()), &[base_id]);
    compacted.write_based(path, Some(concurrent), &[base_id]);

    assert_eq!(
        compacted.view(),
        plain.view(),
        "identical logs must show byte-identical files after a kill/compact"
    );
}
