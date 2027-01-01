//! A task that is a note of its own: converting a line, reading it next to
//! ordinary tasks, and editing it, with every other byte kept.

use std::fs;

use pkm_retrieval::metadata::{TaskChanges, TaskField};
use pkm_vault_fs::{EditTaskRequest, TaskAction, Vault};

const NOTE: &str = "\u{feff}# Plan\r\n\r\ncaf\u{e9} \u{1f600}\r\n  - [/] Sand the hull #boat #task [due:: 2026-12-30] [repeat:: every week] ^sand\r\n    - [ ] buy paper\r\ntail without newline";

fn vault() -> (tempfile::TempDir, tempfile::TempDir, Vault) {
    let root = tempfile::tempdir().unwrap();
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    fs::write(root.path().join("Plan.md"), NOTE).unwrap();
    let vault = Vault::open_with_batch_state(root.path(), state.path().join("batch")).unwrap();
    (root, state, vault)
}

#[test]
fn converting_moves_the_fields_and_leaves_only_a_link() {
    let (root, _state, vault) = vault();
    let read = |path: &str| fs::read_to_string(root.path().join(path)).unwrap();
    let stale = vault
        .convert_task("c0", "Plan.md", Some(&"0".repeat(64)), Some(4), None, None)
        .unwrap_err();
    assert_eq!(stale.code(), "conflict");
    assert_eq!(read("Plan.md"), NOTE);

    let receipt = vault
        .convert_task("c1", "Plan.md", None, None, Some("^sand"), None)
        .unwrap();
    assert_eq!(receipt.path, "Tasks/Sand the hull.md");
    // The task and what stood under it changed; every other byte stays.
    assert_eq!(
        read("Plan.md"),
        NOTE.replace(
            "- [/] Sand the hull #boat #task [due:: 2026-12-30] [repeat:: every week] ^sand\r\n    - [ ] buy paper",
            "- [[Sand the hull]] ^sand"
        )
    );
    let object = read("Tasks/Sand the hull.md");
    assert!(object.ends_with("\n- [ ] buy paper\n"), "{object}");
    for line in [
        "type: Task",
        "status: In progress",
        "due: 2026-12-30",
        "repeat: every week",
    ] {
        assert!(object.contains(&format!("\n{line}\n")), "{line}: {object}");
    }
    assert!(!object.contains("#task"), "{object}");

    // Still one task to every reader, now with the note as its place.
    let found = vault
        .query_tasks("tags include boat", Some("2026-12-22"))
        .unwrap();
    assert_eq!(found.tasks.len(), 1);
    let task = &found.tasks[0].task;
    assert_eq!(
        (task.path.as_str(), task.text.as_str(), task.object),
        ("Tasks/Sand the hull.md", "Sand the hull", true)
    );
    assert_eq!(task.status, "in_progress");

    // A second task of the same name gets a name of its own.
    let source = read("Plan.md");
    fs::write(
        root.path().join("Plan.md"),
        format!("{source}\r\n- [ ] Sand the hull #task"),
    )
    .unwrap();
    let again = vault
        .convert_task("c2", "Plan.md", None, Some(6), None, None)
        .unwrap();
    assert_eq!(again.path, "Tasks/Sand the hull 2.md");
    assert_eq!(read("Tasks/Sand the hull.md"), object);
}

#[test]
fn an_object_is_edited_in_its_frontmatter_only() {
    let root = tempfile::tempdir().unwrap();
    // Far ahead: a repeat that is overdue moves on to a day after today.
    let body = "\n# Notes\n- [ ] a step\n\ntail";
    let source = format!(
        "---\ntype: Task\nstatus: Todo\ndue: 2099-12-25 # Christmas\nrepeat: every week\nown: {{a: 1}}\n---\n{body}"
    );
    fs::write(root.path().join("Sand.md"), &source).unwrap();
    let vault = Vault::open(root.path()).unwrap();
    let read = || fs::read_to_string(root.path().join("Sand.md")).unwrap();

    let planned = vault
        .plan_complete_task("Sand.md", None, None, TaskAction::Done)
        .unwrap();
    assert_eq!(planned.due.as_deref(), Some("2100-01-01"));
    assert_eq!(read(), source);

    vault
        .complete_task("Sand.md", None, None, TaskAction::Done, None)
        .unwrap();
    let after = read();
    assert!(after.ends_with(body), "{after}");
    assert!(after.contains("\nown: {a: 1}\n"), "{after}");
    assert!(after.contains("due: 2100-01-01"), "{after}");
    assert!(after.contains("\nstatus: Todo\n"), "{after}");
    assert!(after.contains("\ncompletion: "), "{after}");

    let changes = TaskChanges {
        fields: vec![
            (TaskField::Priority, Some("high".into())),
            (TaskField::Repeat, None),
        ],
        ..TaskChanges::default()
    };
    let request = EditTaskRequest {
        path: "Sand.md",
        line: None,
        task_id: None,
        changes: &changes,
        reason: None,
        dry_run: false,
    };
    vault.edit_task(request).unwrap();
    let after = read();
    assert!(after.contains("\npriority: high\n"), "{after}");
    assert!(!after.contains("repeat:"), "{after}");
    assert!(after.ends_with(body), "{after}");

    let words = TaskChanges {
        text: Some("Other".into()),
        ..TaskChanges::default()
    };
    let error = vault
        .edit_task(EditTaskRequest {
            changes: &words,
            ..request
        })
        .unwrap_err();
    assert!(error.to_string().contains("move the note"), "{error}");
    assert_eq!(read(), after);
}

#[test]
fn the_detail_of_a_task_is_listed_and_edited() {
    let (root, _state, vault) = vault();
    let edit = |detail: &str| {
        vault.edit_task(EditTaskRequest {
            path: "Plan.md",
            line: None,
            task_id: Some("^sand"),
            changes: &TaskChanges {
                detail: Some(detail.into()),
                ..TaskChanges::default()
            },
            reason: None,
            dry_run: false,
        })
    };
    let listed = || {
        let found = vault
            .query_tasks("tags include boat", Some("2026-12-22"))
            .unwrap();
        found.tasks[0].task.detail.clone()
    };
    assert_eq!(listed(), "- [ ] buy paper");
    edit("Grain 120.\n\n- [x] buy paper").unwrap();
    assert_eq!(listed(), "Grain 120.\n\n- [x] buy paper");
    assert_eq!(
        fs::read_to_string(root.path().join("Plan.md")).unwrap(),
        NOTE.replace(
            "    - [ ] buy paper",
            "    Grain 120.\r\n\r\n    - [x] buy paper"
        )
    );
    vault
        .convert_task("c1", "Plan.md", None, None, Some("^sand"), None)
        .unwrap();
    assert_eq!(listed(), "Grain 120.\n\n- [x] buy paper");
    let refused = vault.edit_task(EditTaskRequest {
        path: "Tasks/Sand the hull.md",
        line: None,
        task_id: None,
        changes: &TaskChanges {
            detail: Some("x".into()),
            ..TaskChanges::default()
        },
        reason: None,
        dry_run: false,
    });
    assert!(refused.unwrap_err().to_string().contains("edit the note"));
}

#[test]
fn converting_leaves_links_to_a_note_of_the_same_name_alone() {
    let (root, _state, vault) = vault();
    let read = |path: &str| fs::read_to_string(root.path().join(path)).unwrap();
    fs::create_dir(root.path().join("Boats")).unwrap();
    fs::write(root.path().join("Boats/Sand the hull.md"), "How to.\n").unwrap();
    fs::write(root.path().join("Old.md"), "See [[Sand the hull]].\n").unwrap();
    let receipt = vault
        .convert_task("c1", "Plan.md", None, None, Some("^sand"), None)
        .unwrap();
    // `[[Sand the hull]]` still has one note it can mean.
    assert_eq!(receipt.path, "Tasks/Sand the hull 2.md");
    assert!(read("Plan.md").contains("- [[Sand the hull 2]] ^sand"));
    assert_eq!(read("Old.md"), "See [[Sand the hull]].\n");
}
