use std::fs;

use super::*;
use crate::vaults::VaultKind;

const DAY: &str = "2026-12-31";

fn chosen(change: impl FnOnce(&mut Choices)) -> Choices {
    let mut choices = Choices {
        on: true,
        ..Choices::default()
    };
    change(&mut choices);
    choices
}

fn notebook(dir: &Path, notes: &[(&str, &str)]) {
    let vault = dir.join("vaults/Notes");
    fs::create_dir_all(&vault).unwrap();
    for (name, text) in notes {
        fs::write(vault.join(name), text).unwrap();
    }
    Registry::new(dir.to_path_buf())
        .remember(&vault, "Notes", VaultKind::App)
        .unwrap();
}

const NOTES: &[(&str, &str)] = &[(
    "Day.md",
    "- [ ] Old #task [due:: 2026-12-20]\n- [ ] **Pay** [[Home|rent]] #task [due:: 2026-12-31] [priority:: high]\n- [ ] Plan #task [scheduled:: 2026-12-31]\n- [ ] Begin #task [start:: 2026-12-30]\n- [x] Done #task [due:: 2026-12-31]\n- [ ] Later #task [due:: 2027-01-01]\n- [ ] Not a task [due:: 2026-12-31]\n",
)];

fn said(answer: &Answer) -> Vec<(&str, &str)> {
    answer
        .notices
        .iter()
        .map(|notice| (notice.title.as_str(), notice.body.as_str()))
        .collect()
}

#[test]
fn nothing_is_sent_or_asked_for_until_it_is_switched_on() {
    let dir = tempfile::tempdir().unwrap();
    notebook(dir.path(), NOTES);
    let at = dir.path();
    assert!(remind(at, at, "2026-12-31 23:00", None).notices.is_empty());
    assert_eq!(next(at, at, "2026-12-31 07:00").next, None);
    // On, but by no date.
    let none = chosen(|choices| choices.due = false);
    save(at, none, "2026-12-31 07:00").unwrap();
    assert_eq!(next(at, at, "2026-12-31 07:00").next, None);
    assert!(remind(at, at, "2026-12-31 23:00", None).notices.is_empty());
}

#[test]
fn the_summary_comes_once_a_day_at_its_time() {
    let dir = tempfile::tempdir().unwrap();
    notebook(dir.path(), NOTES);
    let at = dir.path();
    save(at, chosen(|_| ()), "2026-12-31 07:00").unwrap();
    let early = remind(at, at, "2026-12-31 07:59", None);
    assert!(early.notices.is_empty());
    assert_eq!(early.next.as_deref(), Some("2026-12-31 08:00"));
    // The computer was started later than that.
    let answer = remind(at, at, "2026-12-31 10:15", None);
    assert_eq!(
        said(&answer),
        [("1 task for today, 1 overdue", "Pay rent\nOld")]
    );
    assert_eq!(answer.next.as_deref(), Some("2027-01-01 08:00"));
    assert!(remind(at, at, "2026-12-31 10:16", None).notices.is_empty());
    let answer = remind(at, at, "2027-01-01 08:00", None);
    assert_eq!(
        said(&answer),
        [("1 task for today, 2 overdue", "Later\nPay rent\nOld")]
    );
    // It opens the list of that notebook.
    let opened = opening(at, answer.notices[0].id);
    assert_eq!((opened.kind.as_str(), opened.task), ("list", None));
    assert!(!opened.vault.is_empty());
}

#[test]
fn each_task_comes_by_the_chosen_dates_only() {
    let dir = tempfile::tempdir().unwrap();
    notebook(dir.path(), NOTES);
    let at = dir.path();
    let each = |due, scheduled, start| {
        chosen(|choices| {
            (choices.summary, choices.each) = (false, true);
            (choices.due, choices.scheduled, choices.start) = (due, scheduled, start);
        })
    };
    save(at, each(true, false, false), "2026-12-31 07:00").unwrap();
    let answer = remind(at, at, "2026-12-31 09:00", None);
    assert_eq!(said(&answer), [("Pay rent", "Due today")]);
    let opened = opening(at, answer.notices[0].id);
    assert_eq!(opened.kind, "task");
    assert!(opened.task.unwrap().task.text.contains("rent"));
    assert_eq!(opening(at, 999).kind, "list");

    save(at, each(false, true, true), "2026-12-31 09:00").unwrap();
    // Off for a day: what came meanwhile is told, what was told is not.
    let mut saved = load(at);
    "2026-12-29".clone_into(&mut saved.each_day);
    write(at, FILE, &saved).unwrap();
    let answer = remind(at, at, "2026-12-31 09:00", None);
    assert_eq!(
        said(&answer),
        [
            ("Plan", "Scheduled for today"),
            ("Begin", "Started yesterday")
        ]
    );
}

#[test]
fn many_at_once_are_not_a_flood() {
    let dir = tempfile::tempdir().unwrap();
    let many: String = (1..=30)
        .map(|n| format!("- [ ] Task {n} #task [due:: {DAY}]\n"))
        .collect();
    notebook(dir.path(), &[("Many.md", &many)]);
    let at = dir.path();
    save(
        at,
        chosen(|choices| choices.each = true),
        "2026-12-31 07:00",
    )
    .unwrap();
    let answer = remind(at, at, "2026-12-31 12:00", None);
    assert_eq!(answer.notices.len(), 1 + MOST);
    assert_eq!(
        answer.notices[0].body,
        "Task 1\nTask 2\nTask 3\nTask 4\nand 26 more"
    );
    assert_eq!(answer.notices[MOST].title, "25 more tasks");
    for day in 1..=20 {
        remind(at, at, &format!("2027-01-{day:02} 12:00"), None);
    }
    assert!(read::<Vec<Shown>>(at, SHOWN).len() <= KEPT);
}

#[test]
fn a_time_that_is_over_counts_from_tomorrow() {
    let mut saved = Saved::default();
    saved.choose(chosen(|choices| choices.each = true), DAY, "08:30");
    assert_eq!((&*saved.summary_day, &*saved.each_day), (DAY, ""));
    assert_eq!(saved.next(DAY, &[]).as_deref(), Some("2026-12-31 09:00"));
    // Another change does not bring the morning's back.
    DAY.clone_into(&mut saved.each_day);
    saved.choose(
        chosen(|choices| (choices.each, choices.start) = (true, true)),
        DAY,
        "10:00",
    );
    assert_eq!(saved.next(DAY, &[]).as_deref(), Some("2027-01-01 08:00"));
    // A later time today does.
    saved.choose(
        chosen(|choices| choices.summary_at = "18:00".into()),
        DAY,
        "10:00",
    );
    assert_eq!(saved.next(DAY, &[]).as_deref(), Some("2026-12-31 18:00"));
}

#[test]
fn a_notebook_that_cannot_be_read_is_tried_again() {
    let dir = tempfile::tempdir().unwrap();
    notebook(dir.path(), NOTES);
    let at = dir.path();
    save(at, chosen(|_| ()), "2026-12-31 07:00").unwrap();
    let rule = at.join("vaults/Notes/.frostflake/tasks.json");
    fs::create_dir_all(rule.parent().unwrap()).unwrap();
    fs::write(&rule, "{ broken").unwrap();
    let answer = remind(at, at, "2026-12-31 08:00", None);
    assert!(answer.retry && answer.notices.is_empty());
    fs::remove_file(rule).unwrap();
    assert_eq!(remind(at, at, "2026-12-31 08:15", None).notices.len(), 1);
}

#[test]
fn only_real_times_are_taken() {
    let dir = tempfile::tempdir().unwrap();
    for time in ["", "8:00", "24:00", "08:60", "08:00:00", "ab:cd"] {
        let choices = chosen(|choices| choices.each_at = time.into());
        assert!(
            save(dir.path(), choices, "2026-12-31 08:00").is_err(),
            "{time}"
        );
    }
    for now in ["2026-02-30 08:00", "2026-12-31", "tomorrow 08:00", ""] {
        assert!(save(dir.path(), chosen(|_| ()), now).is_err(), "{now}");
        assert_eq!(remind(dir.path(), dir.path(), now, None).next, None);
    }
}

#[test]
fn a_task_with_a_time_comes_at_it() {
    let dir = tempfile::tempdir().unwrap();
    notebook(
        dir.path(),
        &[(
            "Day.md",
            "- [ ] Call #task [time:: 15:00] [due:: 2026-12-31]\n- [ ] Pay #task [due:: 2026-12-31]\n- [ ] Early #task [time:: 08:30] [due:: 2026-12-31]\n- [ ] Train #task [time:: 06:10] [start:: 2027-01-02]\n- [x] Done #task [time:: 15:00] [due:: 2026-12-31]\n",
        )],
    );
    let at = dir.path();
    let choices = chosen(|choices| (choices.each, choices.start) = (true, true));
    save(at, choices, "2026-12-31 07:00").unwrap();
    assert_eq!(
        next(at, at, "2026-12-31 07:00").next.as_deref(),
        Some("2026-12-31 08:00")
    );
    let answer = remind(at, at, "2026-12-31 08:00", None);
    assert_eq!(
        said(&answer),
        [("3 tasks for today", "08:30 Early\n15:00 Call\nPay")]
    );
    assert_eq!(answer.next.as_deref(), Some("2026-12-31 08:30"));
    let answer = remind(at, at, "2026-12-31 08:31", None);
    assert_eq!(said(&answer), [("Early", "Due today, 08:30")]);
    // Those without a time come together, as before.
    let answer = remind(at, at, "2026-12-31 09:00", None);
    assert_eq!(said(&answer), [("Pay", "Due today")]);
    assert_eq!(answer.next.as_deref(), Some("2026-12-31 15:00"));
    assert!(remind(at, at, "2026-12-31 14:59", None).notices.is_empty());
    let answer = remind(at, at, "2026-12-31 15:00", None);
    assert_eq!(said(&answer), [("Call", "Due today, 15:00")]);
    assert_eq!(opening(at, answer.notices[0].id).kind, "task");
    assert!(remind(at, at, "2026-12-31 15:01", None).notices.is_empty());
    // Off over a day: it is told late rather than never.
    let answer = remind(at, at, "2027-01-03 07:00", None);
    assert_eq!(said(&answer), [("Train", "Started yesterday, 06:10")]);

    // Without this kind they are tasks as any other.
    let without = |choices: &mut Choices| {
        (choices.summary, choices.each, choices.timed) = (false, true, false);
    };
    save(at, chosen(without), "2026-12-31 08:45").unwrap();
    let mut saved = load(at);
    saved.each_day.clear();
    write(at, FILE, &saved).unwrap();
    let titles: Vec<String> = remind(at, at, "2026-12-31 09:00", None)
        .notices
        .into_iter()
        .map(|notice| notice.title)
        .collect();
    assert_eq!(titles, ["Call", "Pay", "Early"]);
    assert_eq!(
        next(at, at, "2026-12-31 09:00").next.as_deref(),
        Some("2027-01-01 09:00")
    );
}
