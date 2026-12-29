//! Task filter setting and `add_task` regressions on a synthetic vault.

use std::fs;

use pkm_vault_fs::{TaskQuery, TaskStateFilter, Vault};

const NOW: &str = "2026-12-10T09:05:00+01:00";

#[test]
fn global_filter_setting_drives_the_task_list() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join(".frostflake")).unwrap();
    fs::write(
        root.path().join(".frostflake/tasks.json"),
        r##"{"filter":"#todo"}"##,
    )
    .unwrap();
    fs::write(
        root.path().join("Call Ada.md"),
        "- [ ] Call Ada #todo\n- [ ] Ordinary checkbox\n",
    )
    .unwrap();
    let vault = Vault::open(root.path()).unwrap();

    let filter = vault.task_filter().unwrap();
    assert_eq!(filter, "#todo", "the vault setting, not a UI constant");
    let query = TaskQuery {
        state: TaskStateFilter::Any,
        global_filter: Some(&filter),
        ..TaskQuery::default()
    };
    let hits = vault.list_tasks(&query, None, 10).unwrap();
    assert_eq!(hits.tasks.len(), 1);
    assert_eq!(hits.tasks[0].task.text, "Call Ada");
    assert_eq!(hits.tasks[0].path, "Call Ada.md");
}

#[test]
fn add_task_appends_one_line_and_preserves_every_other_byte() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("Daily")).unwrap();
    let before =
        "\u{feff}---\r\ntags: [daily]\r\n---\r\n- [ ] Existing #task\r\nLast line without EOL";
    fs::write(root.path().join("Daily/2026-12-10.md"), before).unwrap();
    let vault = Vault::open(root.path()).unwrap();

    let receipt = vault
        .add_task("Call Ada", None, Some(NOW), true, None)
        .unwrap();
    assert_eq!(receipt.path, "Daily/2026-12-10.md");
    let after = fs::read_to_string(root.path().join(&receipt.path)).unwrap();
    // A daily note says its day from its first edit on.
    let expected = format!("{before}\r\n- [ ] Call Ada #task\r\n").replacen(
        "tags: [daily]\r\n",
        "tags: [daily]\r\ndate: 2026-12-10\r\n",
        1,
    );
    assert_eq!(after, expected);
}

#[test]
fn add_task_creates_a_missing_daily_note() {
    let root = tempfile::tempdir().unwrap();
    let batch = tempfile::tempdir().unwrap();
    let vault = Vault::open_with_batch_state(root.path(), batch.path()).unwrap();

    let receipt = vault
        .add_task("Call Ada", None, Some(NOW), true, None)
        .unwrap();
    assert_eq!(receipt.path, "Daily/2026-12-10.md");
    let after = fs::read_to_string(root.path().join(&receipt.path)).unwrap();
    assert!(after.contains("- [ ] Call Ada #task\n"), "{after:?}");
}

#[test]
fn add_task_in_a_read_only_vault_writes_nothing() {
    let root = tempfile::tempdir().unwrap();
    let vault = Vault::open(root.path()).unwrap();
    let error = vault
        .add_task("Call Ada", None, Some(NOW), false, None)
        .unwrap_err();
    assert_eq!(error.code(), "read_only");
    assert!(!root.path().join("Daily/2026-12-10.md").exists());
}

#[test]
fn add_task_uses_the_default_daily_settings_not_the_detected_convention() {
    let root = tempfile::tempdir().unwrap();
    let batch = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join(".obsidian")).unwrap();
    fs::write(
        root.path().join(".obsidian/daily-notes.json"),
        "{\"folder\":\"Diary\",\"format\":\"DD.MM.YYYY\",\"template\":\"\"}\n",
    )
    .unwrap();
    let vault = Vault::open_with_batch_state(root.path(), batch.path()).unwrap();

    let receipt = vault
        .add_task("Call Ada", None, Some(NOW), true, None)
        .unwrap();
    assert_eq!(receipt.path, "Daily/2026-12-10.md");
    assert!(root.path().join("Daily/2026-12-10.md").exists());
    assert!(!root.path().join("Diary").exists());
}
