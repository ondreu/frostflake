//! `Vault::query_tasks` over a synthetic vault: the tasks query block
//! runs over every note's tasks (any state, the vault's global filter),
//! with the nearest preceding heading attached.

use std::fs;

use pkm_vault_fs::Vault;

#[test]
fn query_tasks_runs_the_block_over_the_vault() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("Work")).unwrap();
    fs::write(
        root.path().join("Work/Repairs.md"),
        "## Maintenance/Q4\n- [ ] Repair pump ⏫ [due:: 2026-12-12] #ops #task\n- [ ] Soon 📅 2026-12-11 #task\n- [x] Done ✅ 2026-12-05 #task\n",
    )
    .unwrap();
    fs::write(
        root.path().join("Errands.md"),
        "- [ ] Call Ada 🛫 2026-12-08 #task\n",
    )
    .unwrap();
    let vault = Vault::open(root.path()).unwrap();

    let result = vault
        .query_tasks("not done\nsort by due", Some("2026-12-11"))
        .unwrap();
    let texts: Vec<&str> = result
        .tasks
        .iter()
        .map(|hit| hit.task.text.as_str())
        .collect();
    // `sort by due`: Soon (due 12-11) first, Repair (due 12-12) second,
    // Call Ada (start only, no due date) last.
    assert_eq!(texts, ["Soon", "Repair pump #ops", "Call Ada"]);
    assert_eq!(result.tasks[1].task.priority.as_deref(), Some("high"));
    assert_eq!(
        result.tasks[1].task.heading.as_deref(),
        Some("Maintenance/Q4")
    );
    assert_eq!(result.tasks[2].task.start.as_deref(), Some("2026-12-08"));
    assert!(result.tasks.iter().all(|hit| !hit.revision.is_empty()));

    let grouped = vault
        .query_tasks("not done\ngroup by priority", Some("2026-12-11"))
        .unwrap();
    assert_eq!(grouped.groups.len(), 2);
    assert_eq!(grouped.groups[0].key, "high");
    assert_eq!(grouped.groups[1].key, "");

    // An unsupported instruction names the line and changes nothing.
    let error = vault
        .query_tasks("frobnicate everything", Some("2026-12-11"))
        .unwrap_err();
    assert_eq!(error.code(), "invalid_task_query");
    assert!(
        error.to_string().contains("frobnicate everything"),
        "{error}"
    );
}
