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
