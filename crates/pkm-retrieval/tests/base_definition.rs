//! Editing a `.base` view definition must patch only the edited keys: every
//! unknown key and every unrelated view stays byte-for-byte.

use pkm_retrieval::bases::{Base, ViewEdit, plan_view_edit};

const SOURCE: &str = "filters:\n  and:\n    - 'type == \"Project\"'\nviews:\n  - type: table\n    name: Projects\n    order:\n      - file.name\n      - status\n    groupOrder:\n      - status\n  - type: list\n    name: Tasks\n    limit: 10\n";

fn apply(source: &str, patches: &[pkm_retrieval::bases::BasePatch]) -> String {
    let mut out = source.to_owned();
    for patch in patches.iter().rev() {
        out.replace_range(patch.start..patch.end, &patch.replacement);
    }
    out
}

#[test]
fn changing_the_view_type_keeps_unknown_keys_and_the_other_view() {
    let patches = plan_view_edit(
        SOURCE,
        &ViewEdit {
            view: 0,
            kind: Some("cards".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let edited = apply(SOURCE, &patches);
    assert_eq!(edited, SOURCE.replace("  - type: table", "  - type: cards"));
    // The evaluator reads the new type and keeps the old filters and columns.
    let base = Base::parse(&edited).unwrap();
    let result = base.query(0, &[], 0);
    assert_eq!(result.views[0].kind, "cards");
}

#[test]
fn editing_columns_patches_only_the_order_block() {
    let patches = plan_view_edit(
        SOURCE,
        &ViewEdit {
            view: 0,
            order: Some(vec!["file.name".into(), "status".into(), "budget".into()]),
            ..Default::default()
        },
    )
    .unwrap();
    let edited = apply(SOURCE, &patches);
    assert!(
        edited.contains("      - budget\n    groupOrder:"),
        "{edited}"
    );
    assert!(
        edited.contains("  - type: list\n    name: Tasks\n    limit: 10\n"),
        "{edited}"
    );
    // Nothing but the three added bytes changed.
    assert_eq!(edited.len(), SOURCE.len() + "      - budget\n".len());
}

#[test]
fn adding_a_sort_key_does_not_touch_the_rest() {
    let patches = plan_view_edit(
        SOURCE,
        &ViewEdit {
            view: 0,
            sort: Some(vec![("status".into(), false)]),
            ..Default::default()
        },
    )
    .unwrap();
    let edited = apply(SOURCE, &patches);
    assert!(
        edited.contains("    sort:\n      - property: status\n        direction: desc\n"),
        "{edited}"
    );
    assert!(
        edited.contains("    groupOrder:\n      - status\n"),
        "{edited}"
    );
}

#[test]
fn an_unknown_view_is_refused_without_patches() {
    assert!(
        plan_view_edit(
            SOURCE,
            &ViewEdit {
                view: 7,
                ..Default::default()
            }
        )
        .is_err()
    );
}

// The JSON field name is the YAML key, the same spelling the UI and both
// hosts send. Before groupOrder editing exists serde drops the unknown field,
// the planner returns no patches and both assertions below fail.
#[test]
fn editing_group_order_patches_only_the_group_order_block() {
    let edit: ViewEdit = serde_json::from_value(serde_json::json!({
        "view": 0,
        "groupOrder": ["priority", "status"],
    }))
    .unwrap();
    let patches = plan_view_edit(SOURCE, &edit).unwrap();
    let edited = apply(SOURCE, &patches);
    assert_eq!(
        edited,
        SOURCE.replace(
            "    groupOrder:\n      - status\n",
            "    groupOrder:\n      - priority\n      - status\n"
        ),
        "expected only the groupOrder block to change, got:\n{edited}"
    );
    assert!(edited.contains("filters:\n  and:\n    - 'type == \"Project\"'\n"));
    assert!(edited.contains("  - type: list\n    name: Tasks\n    limit: 10\n"));
}

#[test]
fn adding_group_order_to_a_view_without_it_appends_one_key() {
    let edit: ViewEdit = serde_json::from_value(serde_json::json!({
        "view": 1,
        "groupOrder": ["status"],
    }))
    .unwrap();
    let patches = plan_view_edit(SOURCE, &edit).unwrap();
    let edited = apply(SOURCE, &patches);
    assert_eq!(
        edited,
        format!("{SOURCE}    groupOrder:\n      - status\n"),
        "expected one groupOrder key at the end of the second view, got:\n{edited}"
    );
    assert!(edited.contains(
        "      - status\n  - type: list\n    name: Tasks\n    limit: 10\n    groupOrder:\n      - status\n"
    ));
}

#[test]
fn editing_group_by_patches_only_the_group_by_key() {
    let edit: ViewEdit = serde_json::from_value(serde_json::json!({
        "view": 0,
        "groupBy": "note.status",
    }))
    .unwrap();
    let patches = plan_view_edit(SOURCE, &edit).unwrap();
    let edited = apply(SOURCE, &patches);
    assert!(
        edited.contains("    groupBy:\n      property: note.status\n"),
        "expected a groupBy block, got:\n{edited}"
    );
    assert!(edited.contains("    groupOrder:\n      - status\n"));
    assert!(edited.contains("  - type: list\n    name: Tasks\n    limit: 10\n"));
    // The evaluator reads the new grouping and reports it back.
    let base = Base::parse(&edited).unwrap();
    let result = base.query(0, &[], 0);
    assert_eq!(result.group_by.as_deref(), Some("note.status"));
}

#[test]
fn removing_group_by_deletes_only_that_key() {
    let source = SOURCE.replace(
        "    groupOrder:\n",
        "    groupBy:\n      property: status\n    groupOrder:\n",
    );
    let edit: ViewEdit = serde_json::from_value(serde_json::json!({
        "view": 0,
        "groupBy": null,
    }))
    .unwrap();
    let patches = plan_view_edit(&source, &edit).unwrap();
    let edited = apply(&source, &patches);
    assert_eq!(edited, SOURCE, "only the groupBy block is gone");
    assert!(!edited.contains("groupBy"));
}

#[test]
fn an_automatic_view_materialises_as_its_own_base_file() {
    let notes = vec![
        pkm_retrieval::bases::NoteInput {
            path: "Projects/One.md".into(),
            size: 40,
            mtime_ms: None,
            ctime_ms: None,
            text: "---\ntype: Project\nstatus: active\n---\n# One\n".into(),
        },
        pkm_retrieval::bases::NoteInput {
            path: "People/Ana.md".into(),
            size: 40,
            mtime_ms: None,
            ctime_ms: None,
            text: "---\ntype: Person\n---\n# Ana\n".into(),
        },
    ];
    // View 0 is All notes; view 1 is the first type view (Person before
    // Project in the automatic ordering).
    let source = pkm_retrieval::bases::automatic_view_source_for(&notes, 1).unwrap();
    assert!(source.contains("type == \"Person\"), "{source}");
    let base = Base::parse(&source).unwrap();
    let result = base.query(0, &notes, 0);
    assert_eq!(result.total, 1);
    assert_eq!(result.views[0].name, "Person");
    // The definition editor can patch the materialised file byte-exactly.
    let patches = plan_view_edit(
        &source,
        &ViewEdit {
            view: 0,
            kind: Some("cards".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let edited = apply(&source, &patches);
    assert!(edited.contains("  - type: cards"), "{edited}"");
}

