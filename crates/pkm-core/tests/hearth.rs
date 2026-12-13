use std::collections::BTreeMap;

use pkm_core::hearth::{
    LAYOUT_PATH, LayoutError, MAX_LAYOUT_BYTES, card_path, conflict_info_for_path,
    default_card_sources, default_layout, is_card_path, merge_layout3, merge3_for_path,
    serialize_layout, validate_layout,
};
use pkm_core::merge::{ConflictKind, Merge};
use serde_json::{Value, json};

fn rect(x: u32, y: u32) -> Value {
    json!({"x": x, "y": y, "w": 4, "h": 2})
}

fn card(id: &str, title: &str, x: u32, y: u32, phone_order: u32) -> Value {
    let mut card = json!({
        "id": id,
        "title": title,
        "template": "tasks",
        "grid": {"wide": rect(x, y), "medium": rect(0, y)},
        "phoneOrder": phone_order,
        "permissions": ["query:tasks"],
        "futureCardField": {"keep": true}
    });
    card["grid"]["layoutHint"] = json!("future-grid");
    card["grid"]["wide"]["futureRectField"] = json!(true);
    card
}

fn layout(cards: Vec<Value>) -> String {
    serde_json::to_string(&json!({
        "version": 1,
        "columns": {"wide": 12, "phone": 1},
        "futureLayoutField": {"keep": true},
        "cards": cards,
    }))
    .unwrap()
}

fn parsed(source: &str) -> Value {
    serde_json::from_str(source).unwrap()
}

#[test]
fn card_paths_are_safe_and_default_layout_validates() {
    assert_eq!(
        card_path("abc-1_X"),
        Some(".frostflake/home/cards/abc-1_X.html".into())
    );
    assert!(is_card_path(".frostflake/home/cards/abc-1_X.html"));
    assert!(!is_card_path(".frostflake/home/cards/../layout.html"));
    let long = "x".repeat(65);
    for bad in ["", "../layout", "a/b", "a.b", "é", long.as_str()] {
        assert_eq!(card_path(bad), None);
    }
    let default = default_layout();
    assert_eq!(default.cards.len(), 4);
    assert_eq!(
        default_card_sources()
            .iter()
            .map(|(id, _)| *id)
            .collect::<Vec<_>>(),
        ["tasks", "notes", "quick-capture", "daily-note"]
    );
    let source = serialize_layout(&default).unwrap();
    assert!(source.ends_with('\n'));
    assert!(validate_layout(&source).is_ok());
}

#[test]
fn validation_retains_unknown_fields_and_rejects_bad_ids_and_duplicates() {
    let source = layout(vec![card("safe", "Tasks", 0, 0, 1)]);
    let parsed_layout = validate_layout(&source).unwrap();
    assert!(parsed_layout.extra.contains_key("futureLayoutField"));
    assert!(parsed_layout.cards[0].extra.contains_key("futureCardField"));
    assert!(parsed_layout.cards[0].grid.extra.contains_key("layoutHint"));
    assert!(
        parsed_layout.cards[0]
            .grid
            .wide
            .extra
            .contains_key("futureRectField")
    );

    let bad_id = layout(vec![card("../notes", "Bad", 0, 0, 1)]);
    assert_eq!(
        validate_layout(&bad_id),
        Err(LayoutError::UnsafeCardId("../notes".into()))
    );
    let duplicate = layout(vec![card("same", "A", 0, 0, 0), card("same", "B", 4, 0, 1)]);
    assert_eq!(
        validate_layout(&duplicate),
        Err(LayoutError::DuplicateCardId("same".into()))
    );
    let invalid_geometry = layout(vec![
        json!({"id":"zero","title":"Zero","grid":{"wide":{"x":0,"y":0,"w":0,"h":1}},"phoneOrder":0}),
    ]);
    assert_eq!(
        validate_layout(&invalid_geometry),
        Err(LayoutError::InvalidGrid("zero".into()))
    );
    let out_of_bounds = layout(vec![card("wide", "Wide", 9, 0, 0)]);
    assert_eq!(
        validate_layout(&out_of_bounds),
        Err(LayoutError::InvalidGrid("wide".into()))
    );
    let invalid_order = layout(vec![card("order", "Order", 0, 0, 1_000_001)]);
    assert_eq!(
        validate_layout(&invalid_order),
        Err(LayoutError::InvalidPhoneOrder("order".into()))
    );
    assert_eq!(
        validate_layout(&" ".repeat(MAX_LAYOUT_BYTES + 1)),
        Err(LayoutError::TooLarge)
    );
}

#[test]
fn independent_card_adds_field_edits_and_remove_vs_move_merge() {
    let base = layout(vec![card("a", "A", 0, 0, 0), card("b", "B", 4, 0, 1)]);
    let mut ours_a = card("a", "Renamed", 0, 0, 0);
    ours_a["agentHint"] = json!("kept");
    let mut theirs_a = card("a", "A", 2, 0, 0);
    theirs_a["template"] = json!("custom");
    let ours = layout(vec![ours_a, card("new-left", "Left", 0, 4, 2)]);
    let theirs = layout(vec![
        theirs_a,
        card("b", "B", 8, 0, 1),
        card("new-right", "Right", 4, 4, 3),
    ]);

    let Merge::Clean(merged) = merge_layout3(&base, &ours, &theirs) else {
        panic!("disjoint fields, adds, and remove-vs-move should merge")
    };
    let merged = parsed(&merged);
    let cards = merged["cards"].as_array().unwrap();
    let by_id: BTreeMap<_, _> = cards
        .iter()
        .map(|card| (card["id"].as_str().unwrap(), card))
        .collect();
    assert_eq!(cards.len(), 4);
    assert_eq!(by_id["a"]["title"], "Renamed");
    assert_eq!(by_id["a"]["grid"]["wide"]["x"], 2);
    assert_eq!(by_id["a"]["template"], "custom");
    assert_eq!(by_id["a"]["agentHint"], "kept");
    assert_eq!(by_id["b"]["grid"]["wide"]["x"], 8);
    assert_eq!(merged["futureLayoutField"]["keep"], true);
}

#[test]
fn overlapping_field_and_same_id_concurrent_add_conflict() {
    let base = layout(vec![card("a", "A", 0, 0, 0)]);
    let ours = layout(vec![card("a", "left", 0, 0, 0)]);
    let theirs = layout(vec![card("a", "right", 0, 0, 0)]);
    assert_eq!(merge_layout3(&base, &ours, &theirs), Merge::Conflict);
    assert_eq!(
        conflict_info_for_path(LAYOUT_PATH, &base, &ours, &theirs)
            .unwrap()
            .kind,
        ConflictKind::Structure
    );

    let empty = layout(vec![]);
    let left_add = layout(vec![card("collision", "Left", 0, 0, 0)]);
    let right_add = layout(vec![card("collision", "Right", 0, 0, 0)]);
    assert_eq!(
        merge_layout3(&empty, &left_add, &right_add),
        Merge::Conflict
    );
}

#[test]
fn same_card_geometry_uses_valid_breakpoint_and_phone_clocks() {
    let no_clock_base = layout(vec![card("no-clock", "No clock", 0, 0, 0)]);
    let no_clock_left = layout(vec![card("no-clock", "No clock", 2, 0, 0)]);
    let no_clock_right = layout(vec![card("no-clock", "No clock", 4, 0, 0)]);
    assert_eq!(
        merge_layout3(&no_clock_base, &no_clock_left, &no_clock_right),
        Merge::Conflict
    );

    let mut base_card = card("a", "A", 0, 0, 0);
    base_card["gridUpdatedAt"] = json!({"wide": 100, "medium": 100});
    base_card["phoneUpdatedAt"] = json!(100);
    let base = layout(vec![base_card.clone()]);

    let mut ours_card = base_card.clone();
    ours_card["grid"]["wide"]["x"] = json!(2);
    ours_card["grid"]["wide"]["oursRectField"] = json!(true);
    ours_card["gridUpdatedAt"]["wide"] = json!(200);
    ours_card["phoneOrder"] = json!(2);
    ours_card["phoneUpdatedAt"] = json!(200);
    let ours = layout(vec![ours_card]);

    let mut theirs_card = base_card;
    theirs_card["grid"]["wide"]["x"] = json!(4);
    theirs_card["grid"]["wide"]["theirsRectField"] = json!(true);
    theirs_card["gridUpdatedAt"]["wide"] = json!(300);
    theirs_card["phoneOrder"] = json!(3);
    theirs_card["phoneUpdatedAt"] = json!(300);
    let theirs = layout(vec![theirs_card]);

    let Merge::Clean(forward) = merge_layout3(&base, &ours, &theirs) else {
        panic!("valid geometry clocks should resolve the overlap")
    };
    let Merge::Clean(reverse) = merge_layout3(&base, &theirs, &ours) else {
        panic!("valid geometry clocks should resolve the overlap")
    };
    assert_eq!(forward, reverse);
    let merged = parsed(&forward);
    assert_eq!(merged["cards"][0]["grid"]["wide"]["x"], 4);
    assert_eq!(merged["cards"][0]["grid"]["wide"]["oursRectField"], true);
    assert_eq!(merged["cards"][0]["grid"]["wide"]["theirsRectField"], true);
    assert_eq!(merged["cards"][0]["gridUpdatedAt"]["wide"], 300);
    assert_eq!(merged["cards"][0]["phoneOrder"], 3);
    assert_eq!(merged["cards"][0]["phoneUpdatedAt"], 300);

    let mut stale_clock = parsed(&ours);
    stale_clock["cards"][0]["gridUpdatedAt"]["wide"] = json!(-1);
    let stale_clock = serde_json::to_string(&stale_clock).unwrap();
    assert_eq!(merge_layout3(&base, &stale_clock, &theirs), Merge::Conflict);
}

#[test]
fn path_dispatch_is_exact_and_card_html_uses_artifact_state_union() {
    let base = layout(vec![]);
    let left = layout(vec![card("a", "A", 0, 0, 0)]);
    let right = layout(vec![card("b", "B", 4, 0, 1)]);
    assert!(matches!(
        merge3_for_path(LAYOUT_PATH, &base, &left, &right),
        Merge::Clean(_)
    ));
    assert_eq!(
        merge3_for_path(".frostflake/home/layout.json.bak", &base, &left, &right),
        Merge::Conflict
    );

    let html_base = "<main>unchanged</main>\n<script type=\"application/json\" data-frostflake-state=\"ndjson\">\n</script>\n";
    let html_left = html_base.replace(
        "</script>",
        "{\"id\":\"left\",\"ts\":\"2026-01\",\"d\":\"a\",\"v\":1}\n</script>",
    );
    let html_right = html_base.replace(
        "</script>",
        "{\"id\":\"right\",\"ts\":\"2026-02\",\"d\":\"b\",\"v\":2}\n</script>",
    );
    assert!(matches!(
        merge3_for_path(&card_path("a").unwrap(), html_base, &html_left, &html_right),
        Merge::Clean(_)
    ));
}
