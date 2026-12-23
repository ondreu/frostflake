//! The user's own rules: what they find, what new notes get, and that a
//! vault without rules behaves as it always did.

use pkm_daily::DailySettings;
use pkm_rules::*;
use serde_json::{Value, json};

fn inbox(value: Value) -> InboxRules {
    serde_json::from_value(value).unwrap()
}

fn listed(rules: &InboxRules, path: &str, source: &str) -> bool {
    rules
        .lists("Templates", &NoteFacts::new(path, source))
        .is_some()
}

fn new<'a>(tags: &'a [String]) -> NewCapture<'a> {
    NewCapture {
        title: "Buy bulbs",
        body: "Tulips",
        source: "mobile",
        created: "2026-12-23T10:00:00+01:00",
        tags,
    }
}

#[test]
fn without_rules_nothing_changes() {
    let none = InboxRules::default();
    assert!(listed(&none, "A.md", "---\ninbox: agent\n---\nx"));
    assert!(!listed(&none, "Inbox/A.md", "just a note"));
    assert!(!listed(&none, "A.md", "---\ninbox: processed\n---\n"));
    assert!(!listed(
        &none,
        "A.md",
        "---\ninbox: agent\nprocessed: true\n---\n"
    ));
    let item = "---\ntype: Inbox item\nprocessed: false\nsource: app\n---\n";
    assert!(listed(&none, "Inbox/A.md", item));
    assert!(!listed(&none, "Templates/Inbox item.md", item));

    let plan = capture(&none, false, None, &new(&[])).unwrap();
    assert_eq!(plan.folder, "Inbox");
    assert_eq!(
        plan.source,
        "---\ntitle: Buy bulbs\ninbox: mobile\ncreated: \"2026-12-23T10:00:00+01:00\"\n---\n\nTulips\n"
    );
    let plan = capture(&none, true, Some("Elsewhere"), &new(&[])).unwrap();
    assert_eq!(plan.folder, "Inbox");
    assert!(plan.source.contains("type: Inbox item"));

    let settings = DailySettings::default();
    assert_eq!(daily_settings(None, &settings), settings);
    assert_eq!(
        daily_day(None, &settings, "Daily/2026-12-23.md").as_deref(),
        Some("2026-12-23")
    );
    assert_eq!(daily_day(None, &settings, "Other/2026-12-23.md"), None);
}

#[test]
fn all_and_any_read_folders_properties_and_tags() {
    let conditions =
        json!([{"folder": "Notes/In"}, {"property": "status", "value": "New"}, {"tag": "#todo"}]);
    let all = inbox(json!({"rule": {"match": "all", "conditions": conditions}}));
    let any = inbox(json!({"rule": {"match": "any", "conditions": conditions}}));
    let full = "---\nstatus: new\ntags: [todo/home]\n---\n";
    assert!(listed(&all, "Notes/In/deep/A.md", full));
    assert!(!listed(&all, "Notes/Inside/A.md", full));
    assert!(!listed(&all, "Notes/In/A.md", "---\nstatus: new\n---\n"));
    for (path, source) in [
        ("Notes/In/A.md", "x"),
        ("A.md", "---\nstatus: NEW\n---\n"),
        ("A.md", "---\nstatus: [old, new]\n---\n"),
        ("A.md", "text #todo"),
    ] {
        assert!(listed(&any, path, source), "{path} {source}");
    }
    for (path, source) in [
        ("A.md", "---\nstatus: newer\n---\n"),
        ("A.md", "`#todo` #todos"),
        ("Templates/A.md", "#todo"),
    ] {
        assert!(!listed(&any, path, source), "{path} {source}");
    }
    let some = inbox(json!({"rule": {"conditions": [{"property": "in"}]}}));
    assert!(listed(&some, "A.md", "---\nin: x\n---\n"));
    assert!(!listed(&some, "A.md", "---\nin:\n---\n"));
}

#[test]
fn what_is_finished_never_counts() {
    let rules = inbox(json!({
        "rule": {"match": "any", "conditions": [{"folder": "Inbox"}]},
        "done": {"to": "folder", "folder": "Inbox/Processed", "set": {"property": "state", "value": "filed"}},
    }));
    assert!(listed(&rules, "Inbox/A.md", "x"));
    assert!(!listed(&rules, "Inbox/Processed/A.md", "x"));
    assert!(!listed(&rules, "Inbox/A.md", "---\nstate: filed\n---\n"));
    assert!(!listed(&rules, "Inbox/A.md", "---\nprocessed: true\n---\n"));
    assert!(!listed(
        &rules,
        "Inbox/A.md",
        "---\ninbox: processed\n---\n"
    ));
}

#[test]
fn a_capture_gets_what_the_rule_asks_for() {
    let all = inbox(json!({"rule": {"conditions": [
        {"folder": "In"}, {"property": "status", "value": "new"}, {"property": "open", "value": "true"}, {"tag": "todo"}]}}));
    let tags = ["garden".to_owned()];
    let plan = capture(&all, false, None, &new(&tags)).unwrap();
    assert_eq!(plan.folder, "In");
    assert_eq!(
        plan.source,
        "---\ntitle: Buy bulbs\nsource: mobile\ncreated: \"2026-12-23T10:00:00+01:00\"\ntags: [garden, todo]\nopen: true\nstatus: new\n---\n\nTulips\n"
    );
    assert!(listed(&all, "In/Buy bulbs.md", &plan.source));

    // Any: only the chosen one.
    let any = inbox(
        json!({"rule": {"match": "any", "new": 1, "conditions": [{"folder": "In"}, {"tag": "todo"}]}}),
    );
    let plan = capture(&any, false, None, &new(&[])).unwrap();
    assert_eq!(plan.folder, "Inbox");
    assert!(plan.source.contains("tags: [todo]"));
    // An `inbox` property keeps saying where the capture came from.
    let any = inbox(json!({"rule": {"conditions": [{"property": "inbox"}]}}));
    let plan = capture(&any, false, None, &new(&[])).unwrap();
    assert!(plan.source.contains("inbox: mobile"));
    // An object notebook's capture is still an object.
    let plan = capture(&all, true, None, &new(&[])).unwrap();
    assert_eq!(plan.folder, "In");
    assert!(plan.source.contains("type: Inbox item"));
    assert!(listed(&all, "In/Buy bulbs.md", &plan.source));
}

fn save(change: Value) -> Result<Value, RuleError> {
    call(
        None,
        json!({"op": "save", "objects": false, "templates": "Templates", "change": change}),
    )
}

#[test]
fn a_rule_that_cannot_be_followed_is_refused() {
    for (rule, code) in [
        (json!({"rule": {"conditions": []}}), "empty_rule"),
        (
            json!({"rule": {"conditions": [{"folder": " / "}]}}),
            "invalid_folder",
        ),
        (
            json!({"rule": {"conditions": [{"folder": ".trash"}]}}),
            "invalid_folder",
        ),
        (
            json!({"rule": {"conditions": [{"tag": "two words"}]}}),
            "invalid_tag",
        ),
        (
            json!({"rule": {"conditions": [{"property": "tags", "value": "x"}]}}),
            "invalid_property",
        ),
        (
            json!({"rule": {"conditions": [{"folder": "A"}, {"folder": "B"}]}}),
            "not_followed",
        ),
        (
            json!({"rule": {"conditions": [{"property": "a", "value": "1"}, {"property": "a", "value": "2"}]}}),
            "not_followed",
        ),
        (
            json!({"rule": {"conditions": [{"folder": "In"}]}, "done": {"to": "folder", "folder": "In"}}),
            "starts_finished",
        ),
        (
            json!({"done": {"to": "folder", "folder": "Inbox"}}),
            "starts_finished",
        ),
        (
            json!({"rule": {"conditions": [{"property": "processed", "value": "true"}]}}),
            "starts_finished",
        ),
        (json!({"done": {"to": "stay"}}), "empty_done"),
    ] {
        let error = save(json!({ "inbox": rule })).unwrap_err();
        assert_eq!(error.code, code, "{rule}: {error}");
    }
    let odd = save(json!({"daily": {"format": "MM-DD", "rule": {"conditions": [{"tag": "day"}]}}}));
    assert_eq!(odd.unwrap_err().code, "invalid_settings");
}

#[test]
fn nothing_is_put_among_the_templates() {
    for folder in ["Templates", "templates/Captures"] {
        for change in [
            json!({"inbox": {"rule": {"conditions": [{"folder": folder}]}}}),
            json!({"inbox": {"done": {"to": "folder", "folder": folder}}}),
            json!({"daily": {"format": "YYYY-MM-DD", "rule": {"conditions": [{"folder": folder}]}}}),
        ] {
            assert_eq!(save(change).unwrap_err().code, "templates_folder");
        }
    }
    let near = json!({"inbox": {"rule": {"conditions": [{"folder": "Templates old"}]}}});
    assert!(save(near).is_ok());
}

#[test]
fn saving_one_part_keeps_the_other() {
    let first =
        save(json!({"inbox": {"rule": {"conditions": [{"tag": "in"}]}}})).unwrap()["text"].clone();
    let request = json!({"op": "save", "objects": false, "templates": "Templates", "change":
        {"daily": {"format": "YYYY-MM-DD", "rule": {"conditions": [{"folder": ""}]}}}});
    let both = call(first.as_str(), request.clone()).unwrap();
    let rules = VaultRules::parse(both["text"].as_str()).unwrap();
    assert!(rules.inbox.rule.is_some() && rules.daily.is_some());
    let request = json!({"op": "save", "objects": false, "templates": "Templates", "change": {"daily": null}});
    let back = call(both["text"].as_str(), request.clone()).unwrap();
    assert_eq!(back["text"], first);
    assert_eq!(
        VaultRules::parse(Some("{oops")).unwrap_err().code,
        "invalid_rules"
    );
}

#[test]
fn daily_notes_are_found_by_rule_and_dated_by_name() {
    let rule: DailyRule = serde_json::from_value(json!({
        "format": "YYYY/MM-DD",
        "rule": {"conditions": [{"tag": "day"}, {"property": "date"}]},
    }))
    .unwrap();
    let settings = daily_settings(Some(&rule), &DailySettings::default());
    assert_eq!(
        (settings.folder.as_str(), settings.format.as_str()),
        ("Daily", "YYYY/MM-DD")
    );
    let day = |path: &str| daily_day(Some(&rule), &settings, path);
    assert_eq!(
        day("Any/where/2026/12-23.md").as_deref(),
        Some("2026-12-23")
    );
    assert_eq!(day("2026/12-23.md").as_deref(), Some("2026-12-23"));
    assert_eq!(day("12-23.md"), None);
    let made = stamp_daily(Some(&rule), "# Plan\n".into(), "2026-12-23").unwrap();
    assert!(made.ends_with("---\n# Plan\n"), "{made}");
    assert!(is_daily(Some(&rule), "x.md", &made), "{made}");
    // A template that has it all already is not touched.
    let own = "---\r\ntags: day\r\ndate: today\r\n---\r\n# Plan\r\n";
    assert_eq!(
        stamp_daily(Some(&rule), own.into(), "2026-12-23").unwrap(),
        own
    );
    // Tags it has stay.
    let made = stamp_daily(Some(&rule), "---\ntags: a, b\n---\n".into(), "2026-12-23").unwrap();
    assert!(made.contains("tags: [a, b, day]"), "{made}");
}

#[test]
fn a_preview_counts_without_changing_anything() {
    let ask = |change: Value, notes: Value| {
        call(
            None,
            json!({"op": "preview", "objects": false, "change": change, "templates": "Templates",
                "settings": {"folder": "Days"}, "day": "2026-12-24", "notes": notes}),
        )
        .unwrap()
    };
    let found = ask(
        json!({"inbox": {"rule": {"conditions": [{"folder": "In"}]}}}),
        json!([
            ["In/A.md", "x"],
            ["In/B.md", "---\nprocessed: true\n---\n"],
            ["C.md", ""]
        ]),
    );
    assert_eq!(
        (&found["count"], &found["finished"], &found["paths"]),
        (&json!(1), &json!(1), &json!(["In/A.md"]))
    );
    let found = ask(
        json!({"daily": {"format": "YYYY-MM-DD", "rule": {"conditions": [{"tag": "day"}]}}}),
        json!([
            ["A/2026-12-01.md", "#day"],
            ["Trip.md", "#day"],
            ["2026-12-02.md", ""]
        ]),
    );
    assert_eq!(
        (&found["count"], &found["undated"], &found["next"]),
        (&json!(1), &json!(1), &json!("Days/2026-12-24.md"))
    );
}

#[test]
fn the_task_tag_changes_and_the_rest_of_its_file_stays() {
    let before = r##"{"filter":"#task","globalQuery":"not done","presets":{"a":"b"}}"##;
    let after: Value =
        serde_json::from_str(&tasks_with_filter(Some(before), "todo").unwrap()).unwrap();
    assert_eq!(
        after,
        json!({"filter": "#todo", "globalQuery": "not done", "presets": {"a": "b"}})
    );
    assert!(
        tasks_with_filter(None, "")
            .unwrap()
            .contains("\"filter\": \"\"")
    );
    assert_eq!(
        tasks_with_filter(None, "a b").unwrap_err().code,
        "invalid_tag"
    );
    assert!(tasks_with_filter(Some("{oops"), "x").is_err());
}

#[test]
fn unreadable_rules_do_not_cost_a_capture() {
    let request = json!({"op": "capture", "objects": false, "folder": null, "title": "A", "body": "b",
        "source": "app", "created": "2026-12-23", "tags": []});
    let made = call(Some("{oops"), request.clone()).unwrap();
    assert_eq!(made["folder"], "Inbox");
    assert!(made["source"].as_str().unwrap().contains("inbox: app"));
}
