//! Recurring completion and structured capture on a synthetic vault:
//! completing a recurring task spawns the next occurrence in the same
//! note (one revision-checked write, every other byte kept), and
//! `add_task_fields` composes natural dates the same way everywhere.

use std::fs;

use pkm_vault_fs::{AddTaskFields, TaskAction, Vault};

const NOW: &str = "2026-12-11T09:05:00+01:00"; // Friday

fn vault_with(note: &str) -> (tempfile::TempDir, Vault) {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("Notes.md"), note).unwrap();
    let vault = Vault::open(root.path()).unwrap();
    (root, vault)
}

#[test]
fn completing_a_recurring_task_spawns_the_next_occurrence() {
    let before =
        "- [ ] Sweep floors \u{1f501} every week \u{1f4c5} 2026-12-11 #task\n- [ ] Other\n";
    let (root, vault) = vault_with(before);
    let receipt = vault
        .complete_task("Notes.md", Some(1), None, TaskAction::Done, None)
        .unwrap();
    let expected_next = "- [ ] Sweep floors \u{1f501} every week \u{1f4c5} 2026-12-18 #task";
    assert_eq!(receipt.next_line.as_deref(), Some(expected_next));
    let after = fs::read_to_string(root.path().join("Notes.md")).unwrap();
    let expected = format!(
        "- [x] Sweep floors \u{1f501} every week \u{1f4c5} 2026-12-11 #task [completion:: {}]\n{expected_next}\n- [ ] Other\n",
        // today is resolved from the clock in `today_of`; the planner
        // stamps the same day `complete_task` resolved.
        receipt
            .replacement
            .rsplit("[completion:: ")
            .next()
            .unwrap()
            .trim_end_matches(']')
    );
    assert_eq!(after, expected);
}

#[test]
fn dry_run_previews_the_spawn_without_writing() {
    let before = "- [ ] Sweep [due:: 2026-12-11] [repeat:: every week] #task\n";
    let (root, vault) = vault_with(before);
    let receipt = vault
        .plan_complete_task("Notes.md", Some(1), None, TaskAction::Done)
        .unwrap();
    assert_eq!(
        receipt.next_line.as_deref(),
        Some("- [ ] Sweep [due:: 2026-12-18] [repeat:: every week] #task")
    );
    assert_eq!(
        fs::read_to_string(root.path().join("Notes.md")).unwrap(),
        before,
        "dry run writes nothing"
    );
}

#[test]
fn unparseable_repeat_completes_without_spawning() {
    let before = "- [ ] Odd \u{1f501} every someday \u{1f4c5} 2026-12-11 #task\n";
    let (root, vault) = vault_with(before);
    let receipt = vault
        .complete_task("Notes.md", Some(1), None, TaskAction::Done, None)
        .unwrap();
    assert_eq!(receipt.next_line, None);
    let after = fs::read_to_string(root.path().join("Notes.md")).unwrap();
    assert!(after.starts_with("- [x] Odd"), "{after}");
    assert_eq!(
        after.matches("- [ ]").count(),
        0,
        "nothing spawned: {after}"
    );
}

#[test]
fn add_task_fields_composes_natural_dates_and_priority() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("Daily")).unwrap();
    fs::write(root.path().join("Daily/2026-12-11.md"), "").unwrap();
    let vault = Vault::open(root.path()).unwrap();
    let fields = AddTaskFields {
        due: Some("tomorrow"),
        scheduled: Some("fri"),
        start: Some("2026-12-09"),
        priority: Some("high"),
        repeat: Some("every week"),
        tags: &["work"],
    };
    let receipt = vault
        .add_task_fields("Call Ada", None, Some(NOW), true, Some(&fields), None)
        .unwrap();
    let after = fs::read_to_string(root.path().join(&receipt.path)).unwrap();
    assert_eq!(
        after,
        "- [ ] Call Ada \u{1f4c5} 2026-12-12 \u{23f3} 2026-12-11 \u{1f6eb} 2026-12-09 \u{23eb} \u{1f501} every week #work #task\n"
    );

    // A date already in the text wins; nothing is duplicated, and a bad
    // date refuses in words without writing.
    let fields = AddTaskFields {
        due: Some("2027-01-01"),
        ..AddTaskFields::default()
    };
    vault
        .add_task_fields(
            "Buy stamps \u{1f4c5} 2026-12-01",
            None,
            Some(NOW),
            true,
            Some(&fields),
            None,
        )
        .unwrap();
    let after = fs::read_to_string(root.path().join("Daily/2026-12-11.md")).unwrap();
    assert!(
        after.contains("- [ ] Buy stamps \u{1f4c5} 2026-12-01 #task\n"),
        "{after}"
    );
    let error = vault
        .add_task_fields(
            "Nope",
            None,
            Some(NOW),
            true,
            Some(&AddTaskFields {
                due: Some("whenever"),
                ..AddTaskFields::default()
            }),
            None,
        )
        .unwrap_err();
    assert!(error.to_string().contains("whenever"), "{error}");
    let after = fs::read_to_string(root.path().join("Daily/2026-12-11.md")).unwrap();
    assert!(
        !after.contains("Nope"),
        "refused capture writes nothing: {after}"
    );
}
