//! The user's own rules on a real folder: what is listed, what new notes get,
//! what finishing a capture does, and that saving a rule changes no note.

use std::{collections::BTreeMap, fs, path::Path};

use pkm_daily::DailySettings;
use pkm_rules::Change;
use pkm_vault_fs::{AddTaskFields, Vault};
use serde_json::json;

const NOW: &str = "2026-12-23T10:00:00+01:00";

fn fixture(files: &[(&str, &str)]) -> (tempfile::TempDir, tempfile::TempDir, Vault) {
    let root = tempfile::tempdir().unwrap();
    let state = tempfile::tempdir().unwrap();
    for (path, text) in files {
        let path = root.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
    let vault = Vault::open_with_batch_state(root.path(), state.path()).unwrap();
    (root, state, vault)
}

fn change(value: serde_json::Value) -> Change {
    serde_json::from_value(value).unwrap()
}

/// Every file outside `.frostflake`, with its bytes.
fn notes(root: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(root: &Path, at: &Path, found: &mut BTreeMap<String, Vec<u8>>) {
        for entry in fs::read_dir(at).unwrap() {
            let path = entry.unwrap().path();
            let name = path
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            if name.starts_with(".frostflake") {
                continue;
            }
            if path.is_dir() {
                walk(root, &path, found);
            } else {
                found.insert(name, fs::read(&path).unwrap());
            }
        }
    }
    let mut found = BTreeMap::new();
    walk(root, root, &mut found);
    found
}

fn listed(vault: &Vault) -> Vec<String> {
    let mut paths: Vec<String> = vault
        .list_inbox()
        .unwrap()
        .into_iter()
        .flat_map(|group| group.notes)
        .map(|note| note.path)
        .collect();
    paths.sort();
    paths
}

fn capture(vault: &Vault, title: &str) -> (String, String) {
    let made = vault
        .capture_note(None, title, "Body", "app", Some(NOW), &[])
        .unwrap();
    let source = vault.read_note(&made.path).unwrap().source().to_owned();
    (made.path, source)
}

#[test]
fn a_rule_is_previewed_saved_and_followed_and_changes_no_note() {
    let (root, _state, vault) = fixture(&[
        ("In/One.md", "\u{feff}one\r\n"),
        ("Two.md", "---\r\nstatus:   new # mine\r\n---\r\n"),
        ("Three.md", "---\ninbox: agent\n---\n"),
        ("Templates/Capture.md", "---\nstatus: new\n---\n"),
    ]);
    let before = notes(root.path());
    assert_eq!(listed(&vault), ["Three.md"]);
    let rule = json!({"inbox": {"rule": {"match": "any", "new": 1,
        "conditions": [{"folder": "In"}, {"property": "status", "value": "new"}]}}});
    let seen = vault
        .preview_rule(
            change(rule.clone()),
            &DailySettings::default(),
            "2026-12-24",
        )
        .unwrap();
    assert_eq!(seen["count"], 2);
    assert_eq!(listed(&vault), ["Three.md"], "a preview saves nothing");

    vault.save_rules(change(rule)).unwrap();
    assert_eq!(listed(&vault), ["In/One.md", "Two.md"]);
    assert_eq!(notes(root.path()), before);

    let (path, source) = capture(&vault, "New");
    assert_eq!(path, "Inbox/New.md");
    assert!(source.contains("status: new\n"), "{source}");
    assert_eq!(listed(&vault), ["In/One.md", "Inbox/New.md", "Two.md"]);
}

#[test]
fn unreadable_rules_stop_the_list_but_never_a_capture() {
    let (_root, _state, vault) = fixture(&[(".frostflake/rules.json", "{oops")]);
    assert_eq!(vault.list_inbox().unwrap_err().code(), "invalid_rules");
    let (path, source) = capture(&vault, "Kept");
    assert_eq!(path, "Inbox/Kept.md");
    assert!(source.contains("inbox: app\n"));
    // Saving a rule puts a readable file in its place.
    vault
        .save_rules(change(
            json!({"inbox": {"rule": {"conditions": [{"folder": "Inbox"}]}}}),
        ))
        .unwrap();
    assert_eq!(listed(&vault), ["Inbox/Kept.md"]);
}

#[test]
fn rules_that_are_no_text_cost_neither_a_capture_nor_a_day() {
    let long = vec![b' '; 2 << 20];
    for (bytes, replaced) in [(&b"\xff"[..], true), (b"{oops", true), (&long, false)] {
        let (root, _state, vault) = fixture(&[(".frostflake/rules.json", "")]);
        fs::write(root.path().join(".frostflake/rules.json"), bytes).unwrap();
        assert_eq!(vault.list_inbox().unwrap_err().code(), "invalid_rules");
        assert_eq!(capture(&vault, "Kept").0, "Inbox/Kept.md");
        let settings = DailySettings::default();
        let today = vault.daily_note("2026-12-23", &settings, Some(NOW), true);
        assert!(today.unwrap().created);
        assert_eq!(
            fs::read(root.path().join(".frostflake/rules.json")).unwrap(),
            bytes,
            "only the user replaces the rules"
        );
        let rule = change(json!({"inbox": {"rule": {"conditions": [{"folder": "Inbox"}]}}}));
        assert_eq!(vault.save_rules(rule).is_ok(), replaced);
    }
}

#[test]
fn a_rule_does_not_put_notes_among_the_vaults_templates() {
    let (_root, _state, vault) = fixture(&[("Templates/Letter.md", "Dear\n")]);
    let rule = change(json!({"inbox": {"rule": {"conditions": [{"folder": "Templates"}]}}}));
    assert_eq!(
        vault.save_rules(rule).unwrap_err().code(),
        "templates_folder"
    );
    assert_eq!(capture(&vault, "Buy bulbs").0, "Inbox/Buy bulbs.md");
}

#[test]
fn finishing_does_what_the_vault_says() {
    let done = |done: serde_json::Value| {
        let (root, state, vault) = fixture(&[("Link.md", "[[Idea]]\n")]);
        vault
            .save_rules(change(json!({"inbox": {"done": done}})))
            .unwrap();
        let (path, _) = capture(&vault, "Idea");
        let revision = vault.read_note(&path).unwrap().revision().to_string();
        let stale = vault.process_inbox_note(&path, &"0".repeat(64), "done", "", true);
        assert_eq!(stale.unwrap_err().code(), "conflict");
        let receipt = vault
            .process_inbox_note(&path, &revision, "done", "", true)
            .unwrap();
        assert!(receipt.processed);
        assert!(listed(&vault).is_empty());
        (root, state, vault, receipt)
    };
    let (root, _state, _vault, receipt) = done(json!({"to": "trash"}));
    let trash = receipt.trash_path.unwrap();
    assert!(!root.path().join("Inbox/Idea.md").exists());
    assert!(root.path().join(trash).exists());

    let (_root, _state, vault, receipt) = done(
        json!({"to": "folder", "folder": "Filed", "set": {"property": "state", "value": "done"}}),
    );
    assert_eq!(receipt.path, "Filed/Idea.md");
    let note = vault.read_note("Filed/Idea.md").unwrap();
    assert!(note.source().contains("state: done\n"));

    let (_root, _state, vault, receipt) =
        done(json!({"set": {"property": "inbox", "value": "processed"}}));
    let note = vault.read_note(&receipt.path).unwrap();
    assert!(note.source().contains("inbox: processed\n"));
}

#[test]
fn without_a_setting_finishing_flags_the_capture_as_it_did() {
    let (_root, _state, vault) = fixture(&[]);
    let (path, source) = capture(&vault, "Idea");
    let revision = vault.read_note(&path).unwrap().revision().to_string();
    let receipt = vault
        .process_inbox_note(&path, &revision, "done", "", true)
        .unwrap();
    assert_eq!(receipt.path, path);
    let after = vault.read_note(&path).unwrap();
    assert_eq!(
        after.source(),
        source.replacen("---\n\nBody", "processed: true\n---\n\nBody", 1)
    );
}

#[test]
fn a_capture_that_cannot_be_marked_is_not_moved() {
    let (root, _state, vault) = fixture(&[("Inbox/Bad.md", "---\na: [\n---\nx\n")]);
    let before = notes(root.path());
    let revision = vault
        .read_note("Inbox/Bad.md")
        .unwrap()
        .revision()
        .to_string();
    vault
        .process_inbox_note("Inbox/Bad.md", &revision, "archive", "Filed", true)
        .unwrap_err();
    assert_eq!(notes(root.path()), before);
}

#[test]
fn daily_notes_follow_the_rule_everywhere() {
    let (root, _state, vault) = fixture(&[
        (
            "Log/2026-12-22.md",
            "---\ntags: day\n---\n- [ ] Left over #task\n",
        ),
        ("Daily/2026-12-21.md", "not one\n"),
        ("Trip.md", "#day\n"),
        ("Template.md", "# {{title}}\n"),
    ]);
    let settings = DailySettings {
        folder: "Mine".into(),
        template: Some("Template.md".into()),
        carry_over: true,
        ..DailySettings::default()
    };
    let rule = json!({"daily": {"format": "YYYY-MM-DD", "rule": {"conditions": [{"tag": "day"}]}}});
    let before = notes(root.path());
    let seen = vault
        .preview_rule(change(rule.clone()), &settings, "2026-12-24")
        .unwrap();
    assert_eq!(
        (&seen["count"], &seen["undated"], &seen["next"]),
        (&json!(1), &json!(1), &json!("Mine/2026-12-24.md"))
    );
    vault.save_rules(change(rule)).unwrap();
    assert_eq!(notes(root.path()), before);
    let list = |vault: &Vault| vault.list_daily_notes(&settings, None, 10).unwrap().paths();
    assert_eq!(list(&vault), ["Log/2026-12-22.md"]);

    // The day's note is found where it is; a missing one follows the rule.
    let found = vault
        .daily_note("2026-12-22", &settings, Some(NOW), true)
        .unwrap();
    assert_eq!(
        (found.path.as_str(), found.created),
        ("Log/2026-12-22.md", false)
    );
    let made = vault
        .daily_note("2026-12-23", &settings, Some(NOW), true)
        .unwrap();
    assert_eq!(
        (made.path.as_str(), made.created),
        ("Mine/2026-12-23.md", true)
    );
    let source = vault.read_note(&made.path).unwrap().source().to_owned();
    assert!(source.contains("tags: [day]"), "{source}");
    assert!(source.contains("- [ ] Left over #task"), "{source}");
    assert_eq!(list(&vault), ["Mine/2026-12-23.md", "Log/2026-12-22.md"]);
    let page = vault.list_daily_notes(&settings, None, 1).unwrap();
    let rest = vault
        .list_daily_notes(&settings, page.next.as_deref(), 1)
        .unwrap();
    assert_eq!(rest.paths(), ["Log/2026-12-22.md"]);

    // A task without a target goes to the day's note, wherever that is.
    let task = vault
        .add_task_fields(
            "Call",
            None,
            Some("2026-12-22T09:00:00+01:00"),
            true,
            None,
            Some(&settings),
        )
        .unwrap();
    assert_eq!(task.path, "Log/2026-12-22.md");
    // Settings an agent names leave the rule out.
    let exact = vault
        .list_daily_notes_under(&DailySettings::default(), None, 10)
        .unwrap();
    assert_eq!(exact.paths(), ["Daily/2026-12-21.md"]);
}

#[test]
fn a_file_in_the_new_notes_place_opens_and_is_not_changed() {
    let (root, _state, vault) = fixture(&[("Daily/2026-12-23.md", "no tag\r\n")]);
    vault
        .save_rules(change(
            json!({"daily": {"format": "YYYY-MM-DD", "rule": {"conditions": [{"tag": "day"}]}}}),
        ))
        .unwrap();
    let found = vault
        .daily_note("2026-12-23", &DailySettings::default(), Some(NOW), true)
        .unwrap();
    assert_eq!(
        (found.path.as_str(), found.created),
        ("Daily/2026-12-23.md", false)
    );
    assert_eq!(
        fs::read(root.path().join(found.path)).unwrap(),
        b"no tag\r\n"
    );
}

#[test]
fn a_task_keeps_the_rest_of_its_capture() {
    let (_root, _state, vault) = fixture(&[("List.md", "# List\r\n")]);
    let fields = AddTaskFields {
        fields: [("due".to_owned(), Some("2026-12-30".to_owned()))].into(),
        under: Some("First\n\n- point\n".into()),
        ..AddTaskFields::default()
    };
    let line = vault
        .add_task_fields(
            "Call Ada",
            Some("List.md"),
            Some(NOW),
            true,
            Some(&fields),
            None,
        )
        .unwrap();
    let note = vault.read_note("List.md").unwrap();
    assert_eq!(
        note.source(),
        "# List\r\n- [ ] Call Ada #task [due:: 2026-12-30]\r\n  First\r\n\r\n  - point\r\n"
    );
    assert_eq!(line.end_byte, note.source().len());

    let first = vault.add_task_note("Call Ada", &fields, Some(NOW)).unwrap();
    let second = vault.add_task_note("Call Ada", &fields, Some(NOW)).unwrap();
    assert_eq!(first.path, "Tasks/Call Ada.md");
    assert_eq!(second.path, "Tasks/Call Ada 2.md");
    let source = vault.read_note(&first.path).unwrap().source().to_owned();
    assert!(source.contains("type: Task\n"), "{source}");
    assert!(source.contains("due: 2026-12-30\n"), "{source}");
    assert!(source.ends_with("First\n\n- point\n"), "{source}");
}

#[test]
fn the_task_tag_is_saved_without_the_rest_of_its_file() {
    let (root, _state, vault) =
        fixture(&[(".frostflake/tasks.json", r#"{"globalQuery":"not done"}"#)]);
    vault.save_task_filter("todo").unwrap();
    assert_eq!(vault.task_filter().unwrap(), "#todo");
    let text = fs::read_to_string(root.path().join(".frostflake/tasks.json")).unwrap();
    assert!(text.contains("not done"));
    vault.save_task_filter("").unwrap();
    assert_eq!(vault.task_filter().unwrap(), "");
}

#[test]
fn finishing_can_be_taken_back_and_done_again() {
    let (_root, _state, vault) = fixture(&[]);
    let (path, _) = capture(&vault, "Idea");
    let revision = vault.read_note(&path).unwrap().revision().to_string();
    // The folder is made; it was refused with `folder_not_found` before.
    for _ in 0..2 {
        let moved = vault
            .process_inbox_note(&path, &revision, "move", "New/Deep", true)
            .unwrap();
        assert_eq!(moved.path, "New/Deep/Idea.md");
        let back = vault
            .process_inbox_note(&moved.path, &moved.revision, "move", "Inbox", true)
            .unwrap();
        assert_eq!((back.path, back.revision), (path.clone(), revision.clone()));
    }
}
