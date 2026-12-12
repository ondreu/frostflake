//! Step-2 spec tests for the pending-conflict record and its one resolve
//! call (docs/sync-auto-merge.md).
use pkm_core::merge::{ConflictChoice, PendingConflict, conflict_info, merge3};

#[test]
fn record_keeps_both_versions_ranges_kind_and_heads() {
    let info =
        conflict_info("budget: 10\n", "budget: 12\n", "budget: 15\n").expect("same words overlap");
    let record = PendingConflict::new(
        "Plan.md",
        vec!["h-base".into(), "h-a".into(), "h-b".into()],
        info,
    );
    assert_eq!(record.path, "Plan.md");
    assert!(record.shown.ends_with("12\n") || record.shown.ends_with("15\n"));
    assert!(!record.ranges.is_empty());
    assert_eq!(record.heads.len(), 3);
    assert_ne!(record.shown, record.other);
}

#[test]
fn keep_both_resolves_to_shown_plus_history() {
    let base = "budget: 10\n";
    let info = conflict_info(base, "budget: 12\n", "budget: 15\n").expect("overlap");
    let record = PendingConflict::new("Plan.md", vec!["h".into()], info);
    // KeepShown writes nothing: the shown side is already at the path.
    assert_eq!(record.resolved_bytes(ConflictChoice::KeepShown), None);
    let shown = record.shown.clone();
    let other = record
        .resolved_bytes(ConflictChoice::KeepOther)
        .expect("other");
    let both = record
        .resolved_bytes(ConflictChoice::KeepBoth)
        .expect("both");
    assert_eq!(both, other);
    assert_ne!(shown, other);
    assert!(shown.contains("12") || shown.contains("15"));
    assert!(other.contains("12") || other.contains("15"));
}

#[test]
fn unrelated_histories_are_no_base_pending_conflicts() {
    let base = "one\n";
    let ours = "other\n";
    let theirs = "third\n";
    assert_eq!(merge3(base, ours, theirs), pkm_core::merge::Merge::Conflict);
    let info = conflict_info(base, ours, theirs).expect("conflict");
    let record = PendingConflict::new("N.md", vec![], info);
    assert_eq!(record.kind, pkm_core::merge::ConflictKindHead::SameWords);
}
