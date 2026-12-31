//! Object creation renders through the Knap engine: presets, conditional
//! sections, strict validation and byte-identical variable output.

use std::collections::BTreeMap;

use pkm_objects::{ObjectTemplate, TypeSet, default_types_json, plan_object};
use pkm_template::LocalTime;

fn now() -> LocalTime {
    LocalTime {
        year: 2026,
        month: 12,
        day: 14,
        hour: 9,
        minute: 5,
    }
}

fn kind() -> pkm_objects::ObjectType {
    TypeSet::parse(&default_types_json())
        .unwrap()
        .get("Person")
        .unwrap()
        .clone()
}

#[test]
fn a_preset_object_renders_every_variable_byte_for_byte() {
    let kind = kind();
    let source = "---\ntype: Person\n---\n# {{title}} ({{type}})\n{{date}} {{year}}-{{month}}-{{day}} {{time}} {{datetime}}\n";
    let planned = plan_object(
        ObjectTemplate {
            kind: &kind,
            source,
        },
        "Ada Lovelace",
        now(),
        &BTreeMap::new(),
    )
    .unwrap();
    assert!(
        planned
            .source
            .contains("# Ada Lovelace (Person)\n2026-12-14 2026-12-14 09.05 2026-12-14T09:05"),
        "{}",
        planned.source
    );
    assert_eq!(planned.path, "People/Ada Lovelace.md");
}

#[test]
fn a_conditional_section_renders_from_a_caller_value() {
    let kind = kind();
    let source = "---\ntype: Person\n---\n# {{title}}\n{% if affiliation %}Works at {{ affiliation }}{% else %}Independent{% endif %}\n";
    let mut caller = BTreeMap::new();
    caller.insert("affiliation".to_owned(), "Analytical Engines".to_owned());
    let planned = plan_object(
        ObjectTemplate {
            kind: &kind,
            source,
        },
        "Ada Lovelace",
        now(),
        &caller,
    )
    .unwrap();
    assert!(
        planned.source.contains("Works at Analytical Engines"),
        "{}",
        planned.source
    );
    let mut empty = BTreeMap::new();
    empty.insert("affiliation".to_owned(), String::new());
    let planned = plan_object(
        ObjectTemplate {
            kind: &kind,
            source,
        },
        "Ada Lovelace",
        now(),
        &empty,
    )
    .unwrap();
    assert!(planned.source.contains("Independent"), "{}", planned.source);
}

#[test]
fn a_template_with_a_title_of_any_form_gets_no_second_one() {
    let kind = kind();
    for title in ["{{title}}\n=====\n", " # {{title}}\n", "#\t{{title}}\n"] {
        let source = format!("---\ntype: Person\n---\n{title}\nText\n");
        let source = source.as_str();
        let template = ObjectTemplate {
            kind: &kind,
            source,
        };
        let planned = plan_object(template, "Ada", now(), &BTreeMap::new()).unwrap();
        assert_eq!(
            planned.source.matches("Ada").count(),
            1,
            "{title:?}: {}",
            planned.source
        );
    }
    // Neither a comment in code nor a smaller heading is a title.
    for body in ["```sh\n# comment\n```\n", "## Part\n"] {
        let source = format!("---\ntype: Person\n---\n{body}");
        let source = source.as_str();
        let template = ObjectTemplate {
            kind: &kind,
            source,
        };
        let planned = plan_object(template, "Ada", now(), &BTreeMap::new()).unwrap();
        assert!(
            planned.source.contains(&format!("---\n# Ada\n\n{body}")),
            "{}",
            planned.source
        );
    }
}

#[test]
fn a_conditional_section_can_use_a_declared_preset() {
    let kind = kind();
    let source = "---\ntype: Person\n---\n{% if active %}Active{% else %}Inactive{% endif %}\n";
    let mut caller = BTreeMap::new();
    caller.insert("active".to_owned(), "true".to_owned());
    let planned = plan_object(
        ObjectTemplate {
            kind: &kind,
            source,
        },
        "Ada",
        now(),
        &caller,
    )
    .unwrap();
    assert!(planned.source.contains("Active"), "{}", planned.source);
}

#[test]
fn an_object_template_with_an_unknown_variable_is_refused() {
    let kind = kind();
    let source = "---\ntype: Person\n---\n# {{yaer}}\n";
    let error = plan_object(
        ObjectTemplate {
            kind: &kind,
            source,
        },
        "Ada",
        now(),
        &BTreeMap::new(),
    )
    .unwrap_err();
    assert_eq!(error.code(), "invalid_template");
}
