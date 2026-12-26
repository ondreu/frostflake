//! Corpus for the Obsidian Tasks query subset: each filter, boolean
//! nesting, fixed-today date keywords, sorting stability, limit, groups,
//! hide/show flags, and typed errors over a synthetic vault index.

use pkm_core::tasks_query::{QueryScope, QueryTask, Vault, evaluate, evaluate_in, parse, parse_in};

const TODAY: &str = "2026-12-11";

fn task(path: &str, line: usize, text: &str) -> QueryTask {
    QueryTask {
        path: path.to_owned(),
        line,
        status: "open".into(),
        text: text.into(),
        ..QueryTask::default()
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
    assert_eq!(result.error, "", "{source}");
    let mut found: Vec<String> = result.tasks.iter().map(|task| task.text.clone()).collect();
    // Filter checks read in the vault's own order; sorting has its tests.
    if !source.contains("sort by") && !source.contains("limit") {
        let order = vault();
        found.sort_by_key(|text| order.iter().position(|task| task.text == *text));
    }
    found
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
        // Tasks of one note fall back to urgency, as in the plugin.
        ["Buy stamps", "Repair pump", "Check valve", "Write report"]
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
    assert_eq!(run("not done\nlimit 2"), ["Repair pump", "Check valve"]);
    assert_eq!(
        run("not done\nsort by due\nlimit 2"),
        ["Call Ada", "Repair pump"]
    );
}

#[test]
fn groups_and_display_flags_are_returned() {
    let query = parse("not done\ngroup by priority\nhide due date\nshow tags").unwrap();
    assert_eq!(query.group_names(), ["priority"]);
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
        ("group by function x =>", "x =>"),
        ("limit banana", "limit banana"),
        ("due before in umpteen weeks", "umpteen weeks"),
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
fn happens_looks_at_start_scheduled_and_due() {
    // Any of the three dates may match (today = 2026-12-11): Repair is
    // scheduled 12-10 and due 12-12, Write report start 12-08, Call Ada due 12-11, Buy stamps (done,
    // no dates), Someday (none), Check valve due 12-18.
    assert_eq!(run("happens on today"), ["Call Ada"]);
    assert_eq!(
        run("happens before tomorrow"),
        ["Repair pump", "Write report", "Call Ada"]
    );
    assert_eq!(
        run("happens on or before today"),
        ["Repair pump", "Write report", "Call Ada"]
    );
    assert_eq!(run("happens after today"), ["Repair pump", "Check valve"]);
    assert_eq!(
        run("not done\nhappens before tomorrow"),
        ["Repair pump", "Write report", "Call Ada"]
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

/// Every instruction of the plugin's Quick Reference parses.
#[test]
fn the_plugins_quick_reference_is_understood() {
    for line in [
        "status.name includes progress",
        "status.name regex matches /prog/i",
        "status.type is not IN_PROGRESS",
        "status.type is ON_HOLD",
        "due 2026-12-11",
        "due in or before next month",
        "due in 2026-W50",
        "due in 2026-Q4",
        "due in 2026-12",
        "due in 2026",
        "due before 3 days ago",
        "due after in two weeks",
        "happens this week",
        "has happens date",
        "no cancelled date",
        "cancelled after 2026-01-01",
        "due date is invalid",
        "recurrence includes week",
        "recurrence does not include when done",
        "priority is above none",
        "priority is not highest",
        "root includes Work",
        "folder regex does not match /^Archive\\//",
        "filename includes 2026",
        "tag regex matches /#(a|b)$/i",
        "id includes a",
        "has id",
        "no depends on",
        "is blocked",
        "is not blocking",
        "exclude sub-items",
        "sort by status.type reverse",
        "sort by tag 2",
        "sort by random",
        "sort by urgency",
        "sort by happens",
        "group by backlink",
        "group by status.name reverse",
        "group by urgency",
        "group by root",
        "limit to 5 tasks",
        "limit groups to 2 tasks",
        "short mode",
        "full mode",
        "hide postpone button",
        "show tree",
        "show urgency",
        "explain",
        "ignore global query",
        "preset hide_everything",
        "[done] XOR {has due date}",
        "\"not done\" AND NOT (path includes x)",
        "filter by function task.tags.length > 1",
        "sort by function reverse task.description.length",
        "group by function task.due.format('YYYY-MM', 'no date')",
    ] {
        let query = parse(line).unwrap_or_else(|error| panic!("{error}"));
        let result = evaluate(&query, &vault(), TODAY);
        assert_eq!(result.error, "", "{line}");
    }
}

#[test]
fn dates_name_periods_and_ranges() {
    assert_eq!(run("due in 2026-W50"), ["Repair pump", "Call Ada"]);
    assert_eq!(run("due in 2026-W51"), ["Check valve"]);
    assert_eq!(run("due after 2026-Q3"), run("has due date"));
    assert_eq!(
        run("due 2026-12-10 2026-12-12"),
        ["Repair pump", "Call Ada"]
    );
    assert_eq!(run("due in 1 week"), ["Check valve"]);
    assert_eq!(run("done before 5 days ago"), ["Buy stamps"]);
    assert!(parse("due in 2026-W54").is_err());
}

#[test]
fn operators_have_the_plugins_precedence_and_text_keeps_small_words() {
    // OR is loosest: (done) or (ops and high).
    assert_eq!(
        run("done OR tags include ops AND priority is high"),
        ["Repair pump", "Buy stamps"]
    );
    let mut task = task("A.md", 1, "bread and butter");
    task.indent = 2;
    let found = |source: &str| {
        evaluate(&parse(source).unwrap(), std::slice::from_ref(&task), TODAY)
            .tasks
            .len()
    };
    assert_eq!(found("description includes bread and butter"), 1);
    assert_eq!(found("exclude sub-items"), 0);
    assert_eq!(found("not done and no due date"), 1);
    assert_eq!(found("description regex matches /and|OR/ AND not done"), 1);
}

#[test]
fn dependencies_follow_the_ids() {
    let mut first = task("A.md", 1, "first");
    first.id = Some("a".into());
    let mut second = task("B.md", 1, "second");
    second.depends_on = vec!["a".into()];
    let names = |tasks: &[QueryTask], source: &str| -> Vec<String> {
        evaluate(&parse(source).unwrap(), tasks, TODAY)
            .tasks
            .iter()
            .map(|task| task.text.clone())
            .collect()
    };
    let mut tasks = vec![first, second];
    assert_eq!(names(&tasks, "is blocked"), ["second"]);
    assert_eq!(names(&tasks, "is blocking"), ["first"]);
    assert_eq!(
        names(&tasks, "filter by function task.isBlocked(query.allTasks)"),
        ["second"]
    );
    tasks[0].status = "done".into();
    assert_eq!(names(&tasks, "is blocked"), Vec::<String>::new());
}

#[test]
fn several_sorts_groups_and_group_limits_work_together() {
    let query =
        parse("not done\ngroup by folder\ngroup by tags\nsort by priority reverse\nlimit groups 1")
            .unwrap();
    let result = evaluate(&query, &vault(), TODAY);
    assert_eq!(result.group_by, ["folder", "tags"]);
    let ops = result
        .groups
        .iter()
        .find(|group| group.keys == ["Work/", "ops"])
        .unwrap();
    assert_eq!(ops.tasks.len(), 1);
    assert_eq!(ops.tasks[0].text, "Write report");
    assert_eq!(result.total, 5);
}

#[test]
fn the_vaults_settings_and_the_blocks_note_reach_the_query() {
    let settings = pkm_core::tasks::task_settings(Some(
        r##"{"filter":"#task","presets":{"mine":"tags include ops\nsort by due"},
            "globalQuery":"not done","statuses":[{"symbol":"w","name":"Waiting","type":"ON_HOLD"}]}"##,
    ))
    .unwrap();
    let scope = QueryScope {
        settings: Some(&settings),
        file: Some("Work/Repairs.md"),
        properties: None,
    };
    let texts = |source: &str| -> Vec<String> {
        let query = parse_in(source, scope).unwrap_or_else(|error| panic!("{error}"));
        let vault_info = Vault {
            settings: Some(&settings),
            ..Vault::default()
        };
        let mut tasks = vault();
        tasks[4].status = "w".into();
        let result = evaluate_in(&query, &tasks, TODAY, &vault_info);
        assert_eq!(result.error, "", "{source}");
        result.tasks.into_iter().map(|task| task.text).collect()
    };
    assert_eq!(
        texts("preset mine\npath includes {{query.file.path}}"),
        ["Repair pump", "Check valve", "Write report"]
    );
    assert_eq!(texts("status.type is ON_HOLD"), ["Someday maybe"]);
    assert_eq!(texts("status.name includes wait"), ["Someday maybe"]);
    assert_eq!(texts("ignore global query\ndone"), ["Buy stamps"]);
    assert!(parse("path includes {{query.file.path}}").is_err());
    assert!(parse_in("preset nothing", scope).is_err());
}

#[test]
fn the_hearth_tasks_card_queries_run() {
    let card = include_str!("../src/hearth_templates/tasks.html");
    let views = card.split_once("const views = [").unwrap().1;
    let queries: Vec<String> = views
        .lines()
        .take_while(|line| !line.starts_with("];"))
        .filter_map(|line| line.split('"').nth(3))
        .map(|query| query.replace("\\n", "\n"))
        .collect();
    assert_eq!(queries.len(), 4);
    assert_eq!(
        run(&queries[0])[..2],
        ["Call Ada", "Repair pump"],
        "open tasks, the earliest due first"
    );
    for query in &queries {
        run(query);
    }
}

#[test]
fn a_function_sees_the_whole_vaults_tasks() {
    // Every task whose note holds another task; the filtered list is not the whole one.
    assert_eq!(
        run(
            "done\nfilter by function query.allTasks.filter((other) => other.file.path === task.file.path).length > 1"
        ),
        ["Buy stamps"]
    );
}

#[test]
fn a_broken_function_is_an_error_not_a_wrong_answer() {
    for source in [
        "filter by function task.description",
        "filter by function fetch('x')",
        "group by function task.nope.length",
    ] {
        let result = evaluate(&parse(source).unwrap(), &vault(), TODAY);
        assert!(!result.error.is_empty(), "{source}");
        assert!(result.tasks.is_empty());
    }
    assert!(parse("filter by function task.").is_err());
}

#[test]
fn explain_says_what_the_dates_mean_today() {
    let result = evaluate(
        &parse("due this week\nnot done\nexplain").unwrap(),
        &vault(),
        TODAY,
    );
    assert_eq!(
        result.explain,
        [
            "due this week (this week = 2026-12-07 – 2026-12-13)",
            "not done"
        ]
    );
}

/// A few tasks at a time give what all of them at once do.
#[test]
fn choosing_in_parts_is_the_same_as_all_at_once() {
    let words = ["alpha", "beta", "gamma", "delta"];
    let tasks: Vec<QueryTask> = (0..97usize)
        .map(|at| QueryTask {
            path: format!("Folder {}/Note {}.md", at % 5, at / 4),
            line: at % 4 + 1,
            status: ["open", "done", "in_progress", "cancelled"][(at * 7) % 4].into(),
            text: format!("{} {}", words[at % 4], (at * 31) % 13),
            due: (at % 3 > 0).then(|| format!("2026-0{}-1{}", at % 9 + 1, at % 7)),
            priority: (at % 5 == 0).then(|| "high".into()),
            id: (at % 6 == 0).then(|| format!("id{at}")),
            depends_on: if at % 8 == 0 {
                vec![format!("id{}", (at + 30) % 96)]
            } else {
                Vec::new()
            },
            tags: vec![format!("t{}", at % 2)],
            ..QueryTask::default()
        })
        .collect();
    let vault = pkm_core::tasks_query::Vault::default();
    for source in [
        "",
        "not done",
        "not done\nsort by due\nlimit 7",
        "is blocked",
        "NOT (is blocking)\nlimit 20\ngroup by folder",
        "sort by description reverse\nlimit 11\ngroup by status.name\nlimit groups to 2",
        "filter by function !task.isBlocked(query.allTasks)",
        "tags include t1\nsort by priority\nlimit 5",
        "limit 0",
    ] {
        let Ok(query) = parse(source) else { continue };
        if query.all_tasks {
            continue;
        }
        let whole = evaluate(&query, &tasks, "2026-05-05");
        let mut links = pkm_core::tasks_query::Links::default();
        if query.needs_links {
            tasks.iter().for_each(|task| links.add(task, None));
        }
        for part in [1, 3, 10, 200] {
            let (mut best, mut total) = (Vec::new(), 0);
            for next in tasks.chunks(part) {
                total += pkm_core::tasks_query::choose(
                    &query,
                    next.to_vec(),
                    &mut best,
                    "2026-05-05",
                    &vault,
                    &links,
                )
                .unwrap();
                assert!(query.limit.is_none_or(|limit| best.len() <= limit));
            }
            let parts = pkm_core::tasks_query::evaluate_chosen(
                &query,
                &best,
                total,
                "2026-05-05",
                &vault,
                &links,
            );
            assert_eq!(
                serde_json::to_value(&parts).unwrap(),
                serde_json::to_value(&whole).unwrap(),
                "{source} by {part}"
            );
        }
    }
}
