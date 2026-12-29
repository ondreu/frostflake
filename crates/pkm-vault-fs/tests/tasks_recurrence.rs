//! Recurring completion and structured capture on a synthetic vault:
//! completing a recurring task spawns the next occurrence in the same
//! note (one revision-checked write, every other byte kept), and
//! `add_task_fields` composes natural dates the same way everywhere.

use std::fs;

use pkm_core::task_dates::{TaskDates, next_dates_owned, parse_repeat};
use pkm_vault_fs::{AddTaskFields, TaskAction, Vault};

const NOW: &str = "2026-12-11T09:05:00+01:00"; // Friday

// The vault resolves `today` from the wall clock. Fixtures must do the
// same: an expected date hardcoded from one calendar day breaks on the
// next one.
fn local_today() -> String {
    jiff::ZonedDateTime::now().to_string()[..10].to_owned()
}

// The planner's weekly rule advances a due date to the first occurrence
// strictly after `today`. Compute the expectation with that same rule so
// the fixture holds whether today falls before or after the due date.
fn weekly_due_after(due: &str, today: &str) -> String {
    let rule = parse_repeat("every week").expect("weekly rule parses");
    next_dates_owned(
        &rule,
        TaskDates {
            due: Some(due),
            ..TaskDates::default()
        },
        today,
    )
    .expect("weekly task advances")
    .due
    .expect("due advances")
}

// The completion stamp carries the `today` the planner resolved. Deriving
// the expected next due from it keeps the fixture independent of the test
// host's time zone and of a midnight rollover during the test.
fn stamped_today(replacement: &str) -> &str {
    replacement
        .rsplit_once("[completion:: ")
        .expect("completion stamp in the planned line")
        .1
        .trim_end_matches(']')
}

fn vault_with(note: &str) -> (tempfile::TempDir, Vault) {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("Notes.md"), note).unwrap();
    let vault = Vault::open(root.path()).unwrap();
    (root, vault)
}

#[test]
fn completing_a_recurring_task_spawns_the_next_occurrence() {
    // Today is on or after the due date: the spawn moves forward.
    let due = "2026-12-11";
    let before =
        format!("- [ ] Sweep floors \u{1f501} every week \u{1f4c5} {due} #task\n- [ ] Other\n");
    let (root, vault) = vault_with(&before);
    let receipt = vault
        .complete_task("Notes.md", Some(1), None, TaskAction::Done, None)
        .unwrap();
    let today = stamped_today(&receipt.replacement);
    let next_due = weekly_due_after(due, today);
    let expected_next =
        format!("- [ ] Sweep floors [repeat:: every week] [due:: {next_due}] #task");
    assert_eq!(receipt.next_line.as_deref(), Some(expected_next.as_str()));
    let after = fs::read_to_string(root.path().join("Notes.md")).unwrap();
    let expected = format!(
        "- [x] Sweep floors [repeat:: every week] [due:: {due}] #task [completion:: {today}]\n{expected_next}\n- [ ] Other\n"
    );
    assert_eq!(after, expected);
}

#[test]
fn completing_a_recurring_task_due_after_today_spawns_the_next_occurrence() {
    // A due date strictly after today: the spawn is one more week out.
    let due = weekly_due_after("2026-12-11", &local_today());
    let before =
        format!("- [ ] Sweep floors \u{1f501} every week \u{1f4c5} {due} #task\n- [ ] Other\n");
    let (root, vault) = vault_with(&before);
    let receipt = vault
        .complete_task("Notes.md", Some(1), None, TaskAction::Done, None)
        .unwrap();
    let today = stamped_today(&receipt.replacement);
    let next_due = weekly_due_after(&due, today);
    let expected_next =
        format!("- [ ] Sweep floors [repeat:: every week] [due:: {next_due}] #task");
    assert_eq!(receipt.next_line.as_deref(), Some(expected_next.as_str()));
    let after = fs::read_to_string(root.path().join("Notes.md")).unwrap();
    let expected = format!(
        "- [x] Sweep floors [repeat:: every week] [due:: {due}] #task [completion:: {today}]\n{expected_next}\n- [ ] Other\n"
    );
    assert_eq!(after, expected);
}

#[test]
fn dry_run_previews_the_spawn_without_writing() {
    let due = "2026-12-11";
    let before = format!("- [ ] Sweep [due:: {due}] [repeat:: every week] #task\n");
    let (root, vault) = vault_with(&before);
    let receipt = vault
        .plan_complete_task("Notes.md", Some(1), None, TaskAction::Done)
        .unwrap();
    let today = stamped_today(&receipt.replacement);
    let next_due = weekly_due_after(due, today);
    let expected_next = format!("- [ ] Sweep [due:: {next_due}] [repeat:: every week] #task");
    assert_eq!(receipt.next_line.as_deref(), Some(expected_next.as_str()));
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
    let with = |pairs: &[(&str, &str)]| AddTaskFields {
        fields: pairs
            .iter()
            .map(|(name, value)| ((*name).to_owned(), Some((*value).to_owned())))
            .collect(),
        ..AddTaskFields::default()
    };
    let mut fields = with(&[
        ("due", "tomorrow"),
        ("scheduled", "fri"),
        ("start", "2026-12-09"),
        ("priority", "high"),
        ("repeat", "every week"),
    ]);
    fields.tags = vec!["work".into()];
    let receipt = vault
        .add_task_fields("Call Ada", None, Some(NOW), true, Some(&fields), None)
        .unwrap();
    let after = fs::read_to_string(root.path().join(&receipt.path)).unwrap();
    assert_eq!(
        after,
        "---\ndate: 2026-12-11\n---\n- [ ] Call Ada #work #task [due:: 2026-12-12] [scheduled:: 2026-12-11] [start:: 2026-12-09] [priority:: high] [repeat:: every week]\n"
    );

    // A date already in the text wins; nothing is duplicated, and a bad
    // date refuses in words without writing.
    let fields = with(&[("due", "2027-01-01")]);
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
        after.contains("- [ ] Buy stamps [due:: 2026-12-01] #task\n"),
        "{after}"
    );
    let error = vault
        .add_task_fields(
            "Nope",
            None,
            Some(NOW),
            true,
            Some(&with(&[("due", "whenever")])),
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
