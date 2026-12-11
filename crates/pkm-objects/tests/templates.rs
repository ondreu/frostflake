//! Default templates and the template-from-fields generator (T7).
//!
//! Every default template must render through `plan_object` for its type
//! without `missing_template`/`invalid_template`, its frontmatter keys must
//! equal the type's declared properties, and a custom field list must
//! round-trip through `template_from_fields`.

use std::collections::BTreeMap;

use pkm_objects::{
    ObjectTemplate, PropertyKind, TypeSet, default_types_json, plan_object, template_from_fields,
};
use pkm_template::LocalTime;

fn now() -> LocalTime {
    LocalTime {
        year: 2026,
        month: 12,
        day: 11,
        hour: 9,
        minute: 5,
    }
}

#[test]
fn every_default_template_renders_through_plan_object() {
    let set = TypeSet::parse(&default_types_json()).unwrap();
    assert_eq!(set.types().len(), 7);
    let names: Vec<&str> = set.types().iter().map(|kind| kind.name.as_str()).collect();
    assert_eq!(
        names,
        [
            "Note", "Person", "Project", "Meeting", "Book", "Idea", "Task"
        ]
    );
    for kind in set.types() {
        let template = pkm_objects::default_template(&kind.name)
            .unwrap_or_else(|| panic!("no default template for {}", kind.name));
        let planned = plan_object(
            ObjectTemplate {
                kind,
                source: template,
            },
            "Sample title",
            now(),
            &BTreeMap::new(),
        )
        .unwrap_or_else(|error| panic!("{}: {error} (code {})", kind.name, error.code()));
        assert!(planned.source.starts_with("---\ntype: "), "{}", kind.name);
        assert!(!planned.path.is_empty(), "{}", kind.name);
    }
}

#[test]
fn default_template_frontmatter_keys_equal_the_declared_properties() {
    let set = TypeSet::parse(&default_types_json()).unwrap();
    for kind in set.types() {
        let template = pkm_objects::default_template(&kind.name).unwrap();
        let declared: Vec<String> = kind
            .properties
            .iter()
            .map(|property| property.key.clone())
            .collect();
        let mut keys: Vec<String> = Vec::new();
        for line in template.lines().skip(2) {
            if line == "---" {
                break;
            }
            if let Some((key, _)) = line.split_once(':') {
                keys.push(key.trim().to_owned());
            }
        }
        let mut declared_only = declared.clone();
        declared_only.retain(|key| key != "type");
        assert_eq!(keys, declared_only, "template of {}", kind.name);
    }
}

#[test]
fn a_custom_field_list_round_trips_through_template_from_fields() {
    let fields = vec![
        ("status".to_owned(), PropertyKind::Text),
        ("priority".to_owned(), PropertyKind::Number),
        ("due".to_owned(), PropertyKind::Date),
        ("done".to_owned(), PropertyKind::Checkbox),
        ("tags".to_owned(), PropertyKind::List),
        ("project".to_owned(), PropertyKind::Link),
    ];
    let template = template_from_fields("Project", &fields);
    let mut keys: Vec<String> = Vec::new();
    for line in template.lines().skip(2) {
        if line == "---" {
            break;
        }
        if let Some((key, _)) = line.split_once(':') {
            keys.push(key.trim().to_owned());
        }
    }
    let expected: Vec<String> = fields.iter().map(|(key, _)| key.clone()).collect();
    assert_eq!(keys, expected);
    assert!(template.starts_with("---\ntype: Project\n"), "{template}");
}

#[test]
fn template_from_fields_renders_through_plan_object() {
    let fields = vec![
        ("status".to_owned(), PropertyKind::Text),
        ("done".to_owned(), PropertyKind::Checkbox),
    ];
    let template = template_from_fields("Project", &fields);
    let set = TypeSet::parse(&default_types_json()).unwrap();
    let kind = set.get("Project").unwrap();
    let planned = plan_object(
        ObjectTemplate {
            kind,
            source: &template,
        },
        "Round trip",
        now(),
        &BTreeMap::new(),
    )
    .unwrap();
    assert!(planned.source.contains("status:"), "{}", planned.source);
    assert!(planned.source.contains("done:"), "{}", planned.source);
}
