//! Corpus for the Obsidian Tasks query subset: each filter, boolean
//! nesting, fixed-today date keywords, sorting stability, limit, groups,
//! hide/show flags, and typed errors over a synthetic vault index.

use pkm_core::tasks_query::{QueryTask, evaluate, parse};

const TODAY: &str = "2026-12-11";

fn task(path: &str, line: usize, text: &str) -> QueryTask {
    QueryTask {
        path: path.to_owned(),
        line,
        start_byte: 0,
        end_byte: 0,
        status: "open".into(),
        text: text.into(),
        due: None,
        scheduled: None,
        start: None,
        created: None,
        completion: None,
        priority: None,
        repeat: None,
        tags: Vec::new(),
        heading: None,
    }
}

/// One synthetic vault with mixed field forms. Line order doubles as the
/// stable input order for sort-stability checks.
fn vault() -> Vec<QueryTask> {
    let flags = |task: &mut QueryTask, tags: &[&str]| {
        task.tags = tags.iter().map(|tag| tag.to_string()).collect();
    };
    let mut repair = task("Work/Repairs.md", 3, "Repair pump");
    flags(&mut repair, &["ops", "urgent"]);
    repair.due = Some("2026-12-12".into());
    repair.scheduled = Some("2026-12-10".into());
    repair.priority = Some("high".into());

    let mut report = task("Work/Repairs.md", 7, "Write report");
    flags(&mut report, &["ops"]);
    report.start = Some("2026-12-08".into());
    report.priority = Some("medium".into());

    let mut call = task("Errands.md", 2, "Call Ada");
    flags(&mut call, &["phone"]);
    call.due = Some("2026-12-11".into());

    let mut done = task("Errands.md", 5, "Buy stamps");
    done.status = "done".into();
    done.completion = Some("2026-12-05".into());
    flags(&mut done, &["ops"]);

    let mut someday = task("Personal/Ideas.md", 1, "Someday maybe");
    flags(&mut someday, &["idea"]);
    someday.heading = Some("Later".into());

    let mut heda = task("Work/Repairs.md", 12, "Check valve");
    flags(&mut heda, &["ops", "project/alpha"]);
    heda.heading = Some("Maintenance/Q4".into());
    heda.due = Some("2026-12-18".into());
    heda.priority = Some("highest".into());

    vec![repair, report, call, done, someday, heda]
}

fn run(source: &str) -> Vec<String> {
    let query = parse(source).unwrap_or_else(|error| panic!("{error}"));
    let result = evaluate(&query, &vault(), TODAY);
    result.tasks.iter().map(|task| task.text.clone()).collect()
}

#[test]
fn each_filter_matches_its_vocabulary() {
    assert_eq!(
        run("not done"),
        [
            "Repair pump",
            "Write report",
            "Call Ada",
            "Someday maybe",
            "Check valve"
        ]
    );
    assert_eq!(run("done"), ["Buy stamps"]);
    assert_eq!(
        run("has due date"),
        ["Repair pump", "Call Ada", "Check valve"]
    );
    assert_eq!(
        run("no due date"),
        ["Write report", "Buy stamps", "Someday maybe"]
    );
    assert_eq!(run("has scheduled date"), ["Repair pump"]);
    assert_eq!(
        run("no start date"),
        [
            "Repair pump",
            "Call Ada",
            "Buy stamps",
            "Someday maybe",
            "Check valve"
        ]
    );
    assert_eq!(run("has start date"), ["Write report"]);
    assert_eq!(
        run("path includes Work"),
        ["Repair pump", "Write report", "Check valve"]
    );
    assert_eq!(
        run("path does not include Work"),
        ["Call Ada", "Buy stamps", "Someday maybe"]
    );
    assert_eq!(
        run("tags include ops"),
        ["Repair pump", "Write report", "Buy stamps", "Check valve"]
    );
    assert_eq!(
        run("tag includes ops"),
        ["Repair pump", "Write report", "Buy stamps", "Check valve"]
    );
    assert_eq!(run("description includes repair"), ["Repair pump"]);
    assert_eq!(
        run("description does not include report"),
        [
            "Repair pump",
            "Call Ada",
            "Buy stamps",
            "Someday maybe",
            "Check valve"
        ]
    );
    assert_eq!(run("priority is high"), ["Repair pump"]);
    assert_eq!(run("priority is highest"), ["Check valve"]);
    assert_eq!(run("heading includes Maintenance"), ["Check valve"]);
    assert_eq!(run("due before 2026-12-15"), ["Repair pump", "Call Ada"]);
    assert_eq!(run("due on today"), ["Call Ada"]);
    assert_eq!(run("due after today"), ["Repair pump", "Check valve"]);
    assert_eq!(
        run("due on or after today"),
        ["Repair pump", "Call Ada", "Check valve"]
    );
    assert_eq!(run("scheduled before today"), ["Repair pump"]);
    assert_eq!(run("starts on 2026-12-08"), ["Write report"]);
    assert_eq!(run("done on 2026-12-05"), ["Buy stamps"]);
}

#[test]
fn date_keywords_resolve_against_the_injected_today() {
    // 2026-12-11 is a Friday; its week starts Monday 2026-12-07.
    assert_eq!(run("due in this week"), ["Repair pump", "Call Ada"]);
    assert_eq!(run("due before this week"), Vec::<String>::new());
    assert_eq!(run("due after this week"), ["Check valve"]);
    assert_eq!(run("due in 2026-12-12 2026-12-12"), ["Repair pump"]);
    assert_eq!(
        run("due in this month"),
        ["Repair pump", "Call Ada", "Check valve"]
    );
    assert_eq!(
        run("due in this quarter"),
        ["Repair pump", "Call Ada", "Check valve"]
    );
    assert_eq!(
        run("due in this year"),
        ["Repair pump", "Call Ada", "Check valve"]
    );
    assert_eq!(run("due before tomorrow"), ["Call Ada"]);
    assert_eq!(run("due on tomorrow"), ["Repair pump"]);
    assert_eq!(run("due on yesterday"), Vec::<String>::new());
}

#[test]
fn boolean_nesting_and_multi_line_and() {
    assert_eq!(
        run("not done\ntags include ops"),
        ["Repair pump", "Write report", "Check valve"]
    );
    assert_eq!(
        run("(tags include ops) AND (priority is high)"),
        ["Repair pump"]
    );
    assert_eq!(
        run("(priority is highest) OR (due on today)"),
        ["Call Ada", "Check valve"]
    );
    assert_eq!(run("NOT (tags include ops)"), ["Call Ada", "Someday maybe"]);
    assert_eq!(
        run("not done AND (due before in this week OR no due date)"),
        ["Write report", "Someday maybe"]
    );
    assert_eq!(
        run("(done) XOR (no due date)"),
        ["Write report", "Someday maybe"]
    );
}

#[test]
fn sorting_is_stable_and_limit_applies_after_sorting() {
    assert_eq!(
        run("not done\nsort by due"),
        [
            "Call Ada",
            "Repair pump",
            "Check valve",
            "Write report",
            "Someday maybe"
        ]
    );
    assert_eq!(
        run("not done\nsort by priority"),
        [
            "Check valve",
            "Repair pump",
            "Write report",
            "Call Ada",
            "Someday maybe"
        ]
    );
    assert_eq!(
        run("tags include ops\nsort by path"),
        ["Buy stamps", "Repair pump", "Write report", "Check valve"]
    );
    assert_eq!(
        run("sort by description"),
        [
            "Buy stamps",
            "Call Ada",
            "Check valve",
            "Repair pump",
            "Someday maybe",
            "Write report"
        ]
    );
    assert_eq!(run("not done\nlimit 2"), ["Repair pump", "Write report"]);
    assert_eq!(
        run("not done\nsort by due\nlimit 2"),
        ["Call Ada", "Repair pump"]
    );
}

#[test]
fn groups_and_display_flags_are_returned() {
    let query = parse("not done\ngroup by priority\nhide due date\nshow tags").unwrap();
    assert_eq!(query.group_by.as_deref(), Some("priority"));
    assert_eq!(query.hide, ["due date"]);
    assert_eq!(query.show, ["tags"]);
    let result = evaluate(&query, &vault(), TODAY);
    let groups: Vec<(&str, Vec<&str>)> = result
        .groups
        .iter()
        .map(|group| {
            (
                group.key.as_str(),
                group.tasks.iter().map(|task| task.text.as_str()).collect(),
            )
        })
        .collect();
    assert_eq!(
        groups,
        [
            ("highest", vec!["Check valve"]),
            ("high", vec!["Repair pump"]),
            ("medium", vec!["Write report"]),
            ("", vec!["Call Ada", "Someday maybe"]),
        ]
    );
    // Without a group instruction the result stays one flat list.
    let flat = evaluate(&parse("not done").unwrap(), &vault(), TODAY);
    assert!(flat.groups.is_empty());
    assert_eq!(flat.tasks.len(), 5);
}

#[test]
fn unknown_or_malformed_instructions_are_typed_errors_naming_the_line() {
    let cases = [
        ("frobnicate everything", "frobnicate everything"),
        ("due between 2026-01-01 and 2026-02-01", "between"),
        ("(not done", "(not done"),
        ("not done)", "not done)"),
        ("sort by nonsense", "sort by nonsense"),
        ("group by function x => x", "group by function"),
        ("limit banana", "limit banana"),
        ("due before in three weeks", "in three weeks"),
    ];
    for (source, named) in cases {
        let error = parse(source).unwrap_err();
        assert_eq!(error.line, source, "{source}");
        assert!(
            error.message.contains(named),
            "{source}: {} should name {named:?}",
            error.message
        );
        assert_eq!(error.source, source);
    }
    // Comments and blank lines are allowed inside a block.
    assert_eq!(
        run("# a comment\n\nnot done\n  # another\n"),
        run("not done")
    );
}

#[test]
fn invalid_today_is_a_typed_error_not_a_panic() {
    let query = parse("due on today").unwrap();
    let err = evaluate(&query, &vault(), "not-a-date");
    assert_eq!(err.error, "invalid_today");
    assert_eq!(err.tasks.len(), 0);
}

#[test]
fn happens_uses_due_else_scheduled_else_start() {
    // Effective dates (today = 2026-12-11): Repair due 12-12,
    // Write report start 12-08, Call Ada due 12-11, Buy stamps (done,
    // no dates), Someday (none), Check valve due 12-18.
    assert_eq!(run("happens on today"), ["Call Ada"]);
    assert_eq!(run("happens before tomorrow"), ["Write report", "Call Ada"]);
    assert_eq!(
        run("happens on or before today"),
        ["Write report", "Call Ada"]
    );
    assert_eq!(run("happens after today"), ["Repair pump", "Check valve"]);
    assert_eq!(
        run("not done\nhappens before tomorrow"),
        ["Write report", "Call Ada"]
    );
    // A task with no effective date never happens.
    assert!(!run("happens on or after 2026-01-01").contains(&"Someday maybe".to_string()));
}

#[test]
fn has_and_no_tags_and_is_not_recurring() {
    // Every fixture task carries at least one tag.
    assert!(run("has tags").len() == 6);
    assert_eq!(run("no tags"), Vec::<String>::new());
    // None of the fixture tasks recurs (`is recurring` stays empty).
    assert_eq!(run("is recurring"), Vec::<String>::new());
    assert_eq!(run("is not recurring").len(), 6);
    // `not (is recurring)` agrees with `is not recurring`.
    assert_eq!(run("NOT (is recurring)"), run("is not recurring"));
}
