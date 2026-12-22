//! Editing a `.base` view definition must patch only the edited keys: every
//! unknown key and every unrelated view stays byte-for-byte.

use pkm_retrieval::bases::{Base, ViewEdit, plan_view_edit};
use serde_json::json;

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
        edited.contains("    sort:\n      - property: status\n        direction: DESC\n"),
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
        edited.contains("    groupBy:\n      property: note.status\n      direction: ASC\n"),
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
    assert!(source.contains("type == \"Person\""), "{source}");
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
    assert!(edited.contains("  - type: cards"), "{edited}");
}

fn edit(json: serde_json::Value) -> ViewEdit {
    serde_json::from_value(json).unwrap()
}

fn after(source: &str, json: serde_json::Value) -> String {
    apply(source, &plan_view_edit(source, &edit(json)).unwrap())
}

/// A file as another app may have written it: comments, unknown keys, a
/// view type and hints Frostflake does not know, Windows line endings.
const FOREIGN: &str = "# My projects\r\nfilters:\r\n  or:\r\n    - file.hasTag(\"a\") # keep\r\n    - not:\r\n        - file.inFolder(\"Old\")\r\nfutureTop: {x: 1}\r\nviews:\r\n- type: table\r\n  name: \"One\"\r\n  # about this view\r\n  frostflake:\r\n    render: calendar\r\n    dateField: note.due\r\n    futureKey: [1, 2]\r\n  groupBy:\r\n    property: note.status\r\n    direction: DESC\r\n    futureGroup: true\r\n\r\n- type: map\r\n  name: Places\r\n  coordinates: note.place\r\n# the end\r\n";

#[test]
fn a_board_is_stored_as_obsidians_kanban_view() {
    let edited = after(
        SOURCE,
        json!({"view": 0, "kind": "board", "groupBy": {"property": "note.status", "ascending": true}}),
    );
    assert_eq!(
        edited,
        SOURCE.replace("  - type: table\n", "  - type: kanban\n").replace(
            "    groupOrder:\n      - status\n",
            "    groupOrder:\n      - status\n    groupBy:\n      property: note.status\n      direction: ASC\n"
        )
    );
    let result = Base::parse(&edited).unwrap().query(0, &[], 0);
    assert_eq!(result.layout(), "board");
    assert!(result.unsupported.is_empty(), "{:?}", result.unsupported);
}

#[test]
fn layouts_obsidian_does_not_have_keep_a_type_it_can_open() {
    let edited = after(
        SOURCE,
        json!({"view": 1, "kind": "calendar", "dateField": "note.due"}),
    );
    assert_eq!(
        edited,
        SOURCE.replace("  - type: list\n", "  - type: table\n")
            + "    frostflake:\n      render: calendar\n      dateField: note.due\n"
    );
    let result = Base::parse(&edited).unwrap().query(1, &[], 0);
    assert_eq!(result.layout(), "calendar");
    assert_eq!(result.definition.date_field.as_deref(), Some("note.due"));

    // A gallery is a cards view, and its cover is Obsidian's own key.
    let edited = after(
        SOURCE,
        json!({"view": 0, "kind": "gallery", "coverImage": "note.cover"}),
    );
    assert!(edited.contains("  - type: cards\n"), "{edited}");
    assert!(edited.contains("    image: note.cover\n"), "{edited}");
    let result = Base::parse(&edited).unwrap().query(0, &[], 0);
    assert_eq!(result.layout(), "gallery");
    assert_eq!(result.definition.cover_image.as_deref(), Some("note.cover"));
}

/// Before the editor was rewritten, a new layout replaced the whole
/// `frostflake:` block and lost the date property and unknown keys.
#[test]
fn a_new_layout_keeps_the_other_hints_and_unknown_keys() {
    let edited = after(FOREIGN, json!({"view": 0, "kind": "timeline"}));
    assert_eq!(
        edited,
        FOREIGN.replace("render: calendar", "render: timeline")
    );
    let edited = after(FOREIGN, json!({"view": 0, "kind": "table"}));
    assert_eq!(edited, FOREIGN.replace("    render: calendar\r\n", ""));
}

/// It also ignored a date property sent without a layout: the choice was
/// silently not saved.
#[test]
fn a_date_property_alone_is_saved() {
    let edited = after(FOREIGN, json!({"view": 0, "dateField": "note.start"}));
    assert_eq!(edited, FOREIGN.replace("note.due", "note.start"));
}

#[test]
fn a_group_change_keeps_the_direction_and_unknown_group_keys() {
    let edited = after(FOREIGN, json!({"view": 0, "groupBy": "note.owner"}));
    assert_eq!(edited, FOREIGN.replace("note.status", "note.owner"));
    let edited = after(
        FOREIGN,
        json!({"view": 0, "groupBy": {"property": "note.status", "ascending": true}}),
    );
    assert_eq!(edited, FOREIGN.replace("direction: DESC", "direction: ASC"));
}

/// Obsidian reads a filter as text or one and/or/not group; a bare list,
/// which the old editor wrote, is neither.
#[test]
fn filters_are_written_as_a_group_and_nested_groups_survive() {
    let filters = json!({"or": [
        "status == \"done\"",
        {"and": ["priority > 2", "file.hasTag(\"work\")"]},
        {"not": ["file.inFolder(\"Old\")"]},
    ]});
    let edited = after(SOURCE, json!({"view": 1, "filters": filters}));
    let expected = "    filters:\n      or:\n        - 'status == \"done\"'\n        - and:\n            - priority > 2\n            - 'file.hasTag(\"work\")'\n        - not:\n            - 'file.inFolder(\"Old\")'\n";
    assert_eq!(edited, format!("{SOURCE}{expected}"));
    let result = Base::parse(&edited).unwrap().query(1, &[], 0);
    assert_eq!(result.definition.filters, filters);
    // One expression is a group of one; none at all removes the key.
    let one = after(SOURCE, json!({"view": 1, "filters": "a == 1"}));
    assert_eq!(
        one,
        format!("{SOURCE}    filters:\n      and:\n        - a == 1\n")
    );
    assert_eq!(
        after(&one, json!({"view": 1, "filters": {"and": []}})),
        SOURCE
    );
    assert_eq!(after(&one, json!({"view": 1, "filters": null})), SOURCE);
    // The shared filters are edited apart from the view's.
    let shared = after(
        SOURCE,
        json!({"baseFilters": {"and": ["type == \"Book\""]}}),
    );
    assert_eq!(shared, SOURCE.replace("Project\"", "Book\""));
}

#[test]
fn views_are_added_copied_moved_and_deleted_with_their_unknown_keys() {
    let added = after(
        FOREIGN,
        json!({"op": "add", "kind": "board", "name": "Status: all"}),
    );
    assert_eq!(
        added,
        FOREIGN.replace(
            "# the end",
            "- type: kanban\r\n  name: 'Status: all'\r\n# the end"
        )
    );
    let copy = after(
        FOREIGN,
        json!({"op": "duplicate", "view": 1, "name": "Places 2"}),
    );
    assert_eq!(
        copy,
        FOREIGN.replace(
            "# the end",
            "- type: map\r\n  name: Places 2\r\n  coordinates: note.place\r\n# the end"
        )
    );
    let moved = after(FOREIGN, json!({"op": "move", "view": 1, "to": 0}));
    assert!(
        moved.contains("views:\r\n- type: map\r\n  name: Places\r\n  coordinates: note.place\r\n\r\n- type: table\r\n  name: \"One\"\r\n  # about this view\r\n"),
        "{moved}"
    );
    assert!(moved.contains("futureKey: [1, 2]"), "{moved}");
    assert_eq!(
        after(&moved, json!({"op": "delete", "view": 0}))
            .matches("- type")
            .count(),
        1
    );
    let one = after(FOREIGN, json!({"op": "delete", "view": 1}));
    assert!(
        one.contains("futureKey") && !one.contains("Places"),
        "{one}"
    );
    // The last view stays.
    assert!(plan_view_edit(&one, &edit(json!({"op": "delete"}))).is_err());
}

#[test]
fn formulas_names_summaries_and_widths() {
    let edited = after(
        SOURCE,
        json!({
            "view": 1,
            "formulas": {"late": "due < today()"},
            "displayNames": {"formula.late": "Late?", "note.status": "State"},
            "summaries": {"note.budget": "Sum"},
            "columnSize": {"note.budget": 120},
            "order": ["file.name", "formula.late"],
        }),
    );
    let result = Base::parse(&edited).unwrap().query(1, &[], 0);
    assert_eq!(result.definition.formulas["late"], "due < today()");
    assert_eq!(result.columns[1].name, "Late?");
    assert_eq!(result.definition.column_size["note.budget"], 120);
    assert_eq!(result.summaries[0].name, "Sum");
    // Taking each away again gives the original file, without empty blocks.
    let back = after(
        &edited,
        json!({
            "view": 1,
            "formulas": {"late": null},
            "displayNames": {"formula.late": null, "note.status": null},
            "summaries": {"note.budget": null},
            "columnSize": {"note.budget": null},
            "order": [],
        }),
    );
    assert_eq!(back, SOURCE);
}

#[test]
fn a_new_base_is_written_from_nothing() {
    let edited = after(
        "",
        json!({
            "baseFilters": {"and": ["file.inFolder(\"Projects\")"]},
            "name": "Table",
            "order": ["file.name", "note.status"],
        }),
    );
    assert_eq!(
        edited,
        "filters:\n  and:\n    - 'file.inFolder(\"Projects\")'\nviews:\n  - type: table\n    name: Table\n    order:\n      - file.name\n      - note.status\n"
    );
}

/// Values that would change meaning unquoted, or break the file.
#[test]
fn text_is_always_written_as_text() {
    for name in [
        "",
        " x ",
        "yes",
        "null",
        "~",
        "12",
        "1.5",
        "-1",
        "- a",
        "a: b",
        "a #b",
        "'q'",
        "\"q\"",
        "[x]",
        "{x}",
        "é ř",
        "line\nbreak",
        "tab\tx",
        "*a",
        "&a",
        "!a",
        "%a",
        "@a",
        "`a",
        "2026-01-01",
        "=",
        "<<",
        "=x",
        "0x1F",
        ".5",
        "true",
        "a:",
        "\u{feff}x",
        "\u{85}",
    ] {
        let edited = after(SOURCE, json!({"view": 0, "name": name}));
        let base = Base::parse(&edited).unwrap();
        assert_eq!(base.query(0, &[], 0).views[0].name, name, "{edited}");
        // As a mapping key too.
        if !name.trim().is_empty() {
            let edited = after(SOURCE, json!({"formulas": {name: "1"}}));
            let result = Base::parse(&edited).unwrap().query(0, &[], 0);
            assert_eq!(result.definition.formulas[name], "1", "{edited}");
        }
    }
}

#[test]
fn a_flow_style_or_quoted_file_is_edited_and_an_unsafe_one_refused() {
    let flow = "views: [{type: table, name: A, extra: 1}, {type: list, name: B}]\n";
    let edited = after(flow, json!({"view": 0, "name": "C"}));
    let result = Base::parse(&edited).unwrap().query(0, &[], 0);
    assert_eq!(result.views[0].name, "C");
    assert_eq!(result.views[1].name, "B");
    assert!(edited.contains("extra: 1"), "{edited}");
    let quoted = "\"views\":\n  - \"name\": A\n    'type': table\n    \"limit\": 5\n";
    assert_eq!(
        after(quoted, json!({"view": 0, "limit": null, "kind": "list"})),
        "\"views\":\n  - \"name\": A\n    type: list\n"
    );
    // An anchor used by another view: a change here would change it there.
    let shared = "views:\n  - type: table\n    name: A\n    order: &cols\n      - a\n  - type: table\n    name: B\n    order: *cols\n";
    assert!(plan_view_edit(shared, &edit(json!({"view": 0, "order": ["b"]}))).is_err());
    assert!(plan_view_edit("views: [\n", &edit(json!({"view": 0, "name": "x"}))).is_err());
}

#[test]
fn an_edit_that_changes_nothing_has_no_patch() {
    for json in [
        json!({"view": 0}),
        json!({"view": 0, "groupOrder": []}),
        json!({"view": 0, "name": "One", "dateField": "note.due", "kind": "calendar"}),
        json!({"view": 1, "limit": null, "filters": null, "sort": [], "image": null}),
    ] {
        assert_eq!(plan_view_edit(FOREIGN, &edit(json)).unwrap(), []);
    }
}

/// Every edit in turn leaves the bytes outside the changed keys alone: the
/// comments and unknown keys are all still there, in order.
#[test]
fn edits_keep_comments_unknown_keys_and_line_endings() {
    let kept = [
        "# My projects\r\n",
        "    - file.hasTag(\"a\") # keep\r\n",
        "futureTop: {x: 1}\r\n",
        "  # about this view\r\n",
        "    futureKey: [1, 2]\r\n",
        "    futureGroup: true\r\n",
        "- type: map\r\n  name: Places\r\n  coordinates: note.place\r\n",
        "# the end\r\n",
    ];
    for json in [
        json!({"kind": "cards"}),
        json!({"kind": "board"}),
        json!({"name": "Renamed"}),
        json!({"order": ["file.name", "note.a b"]}),
        json!({"sort": [["note.due", false], ["file.name", true]]}),
        json!({"limit": 5}),
        json!({"filters": {"and": ["a"]}}),
        json!({"groupOrder": ["x", null, 3]}),
        json!({"coverImage": "note.c", "imageFit": "contain"}),
        json!({"summaries": {"note.a": "Sum"}}),
        json!({"formulas": {"f": "1"}}),
        json!({"displayNames": {"note.a": "A"}}),
        json!({"endField": "note.end"}),
        json!({"dateField": null}),
    ] {
        let edited = after(FOREIGN, json.clone());
        assert_ne!(edited, FOREIGN, "{json}");
        for text in kept {
            assert!(edited.contains(text), "{json} lost {text:?}:\n{edited}");
        }
        assert!(!edited.replace("\r\n", "").contains('\n'), "{json}");
    }
}

#[test]
fn an_older_pinboard_falls_back_to_a_table_and_keeps_its_settings() {
    let hint =
        "    plainva:\n      render: pinboard\n      pinboardPinned:\n        - Projects/One.md\n";
    let source = SOURCE.replace(
        "    name: Projects\n",
        &format!("    name: Projects\n{hint}"),
    );
    let result = Base::parse(&source).unwrap().query(0, &[], 0);
    assert_eq!(result.layout(), "table");
    assert_eq!(result.unsupported, ["the pinboard layout"]);
    let edited = after(&source, json!({"view": 0, "kind": "board"}));
    assert_eq!(
        edited,
        source.replace("  - type: table\n", "  - type: kanban\n")
    );
}

/// Another app's layout hint gives way to a layout chosen here, and a type
/// chosen in Obsidian gives way to neither hint.
#[test]
fn the_newest_choice_of_layout_wins() {
    let source = "views:\n  - type: table\n    name: A\n    plainva:\n      render: calendar\n";
    let layout = |source: &str| {
        Base::parse(source)
            .unwrap()
            .query(0, &[], 0)
            .layout()
            .to_owned()
    };
    assert_eq!(layout(source), "calendar");
    let edited = after(source, json!({"kind": "table"}));
    assert_eq!(layout(&edited), "table");
    assert!(edited.contains("    plainva:\n      render: calendar\n"));
    assert_eq!(
        layout(&source.replace("type: table", "type: cards")),
        "cards"
    );
    assert_eq!(
        layout(&source.replace("type: table", "type: kanban")),
        "board"
    );
}

#[test]
fn a_group_written_as_one_word_groups_and_changes() {
    let source =
        "views:\n  - type: kanban\n    name: Board\n    groupBy: status # mine\n    zoom: 3\n";
    let base = Base::parse(source).unwrap();
    assert_eq!(
        base.query(0, &[], 0).definition.group_by.as_deref(),
        Some("status")
    );
    let edit: ViewEdit = serde_json::from_value(
        json!({ "view": 0, "groupBy": { "property": "stage", "ascending": false } }),
    )
    .unwrap();
    let after = apply(source, &plan_view_edit(source, &edit).unwrap());
    let result = Base::parse(&after).unwrap().query(0, &[], 0);
    assert_eq!(result.definition.group_by.as_deref(), Some("stage"));
    assert!(!result.definition.group_ascending);
    assert!(after.contains("zoom: 3"), "{after}");
}

#[test]
fn what_one_view_cannot_show_is_not_said_of_the_others() {
    let base =
        Base::parse("views:\n  - type: table\n    name: A\n  - type: map\n    name: B\n").unwrap();
    assert!(base.query(0, &[], 0).unsupported.is_empty());
    assert_eq!(base.query(1, &[], 0).unsupported, ["the map view type"]);
}

#[test]
fn an_empty_group_order_removes_the_key_instead_of_hiding_every_note() {
    let edit: ViewEdit = serde_json::from_value(json!({ "view": 0, "groupOrder": [] })).unwrap();
    let after = apply(SOURCE, &plan_view_edit(SOURCE, &edit).unwrap());
    assert_eq!(
        after,
        SOURCE.replace("    groupOrder:\n      - status\n", "")
    );
}

fn after_edit(source: &str, edit: serde_json::Value) -> String {
    let edit: ViewEdit = serde_json::from_value(edit).unwrap();
    apply(source, &plan_view_edit(source, &edit).unwrap())
}

#[test]
fn a_comment_between_views_stays_when_views_are_copied_moved_or_deleted() {
    for newline in ["\n", "\r\n"] {
        let text = |lines: &str| lines.replace('\n', newline);
        let source = text(
            "views:\n  - type: table\n    name: A\n    # inside A\n\n  # between\n  - type: list\n    name: B\n# end\n",
        );
        assert_eq!(
            after_edit(&source, json!({ "view": 0, "op": "delete" })),
            text("views:\n\n  # between\n  - type: list\n    name: B\n# end\n")
        );
        assert_eq!(
            after_edit(&source, json!({ "view": 1, "op": "delete" })),
            text("views:\n  - type: table\n    name: A\n    # inside A\n\n  # between\n# end\n")
        );
        assert_eq!(
            after_edit(&source, json!({ "view": 0, "op": "move", "to": 1 })),
            text(
                "views:\n  - type: list\n    name: B\n\n  # between\n  - type: table\n    name: A\n    # inside A\n# end\n"
            )
        );
        for view in [0, 1] {
            let copied = after_edit(&source, json!({ "view": view, "op": "duplicate" }));
            assert_eq!(copied.matches("# between").count(), 1, "{copied}");
            assert_eq!(copied.matches("# end").count(), 1, "{copied}");
        }
    }
}

#[test]
fn a_changed_key_keeps_the_comment_after_it() {
    let source = "views:\n  - type: table # kind\n    name: \"A # 1\" # title\n    limit: 5 # max\n    groupBy: status # mine\n    order: # shown\n      - file.name\n";
    let after = after_edit(
        source,
        json!({ "view": 0, "name": "B", "limit": 7, "groupBy": { "property": "stage", "ascending": false } }),
    );
    for kept in [
        "name: B # title",
        "limit: 7 # max",
        "groupBy: # mine",
        "order: # shown",
    ] {
        assert!(after.contains(kept), "{kept}: {after}");
    }
    let after = after_edit(
        source,
        json!({ "view": 0, "order": ["file.name", "status"] }),
    );
    assert!(after.contains("order: # shown"), "{after}");
}
