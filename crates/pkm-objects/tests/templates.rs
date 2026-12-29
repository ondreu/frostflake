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
        // What a new vault reads from the template is the type that is declared.
        let read = pkm_objects::definition_of(template).unwrap();
        let read = read.into_type(&kind.template, &[]).unwrap();
        assert_eq!(read.file_name, kind.file_name, "{}", kind.name);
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
        let mut in_definition = false;
        for line in template.lines().skip(2) {
            if line == "---" {
                break;
            }
            if line == "frostflake:" {
                in_definition = true;
                continue;
            }
            if in_definition && line.starts_with(' ') {
                continue;
            }
            in_definition = false;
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

// ------------------------------------------------------- in-step updates

use pkm_objects::{ObjectType, sync_template};

fn book_type(properties: Vec<pkm_objects::Property>) -> ObjectType {
    let set = TypeSet::parse(
        r#"{"version": 1, "types": [{
            "name": "Book", "folder": "Books", "template": "Templates/Book.md"
        }]}"#,
    )
    .unwrap();
    let mut kind = set.get("Book").unwrap().clone();
    kind.properties = properties;
    kind
}

fn prop(key: &str, kind: PropertyKind) -> pkm_objects::Property {
    pkm_objects::Property {
        key: key.to_owned(),
        kind,
        target: None,
        default: None,
        ..Default::default()
    }
}

#[test]
fn syncing_a_generated_template_is_exact() {
    let before = book_type(vec![
        prop("author", PropertyKind::Text),
        prop("rating", PropertyKind::Number),
    ]);
    let generated = pkm_objects::generated_template(&before);
    let after = book_type(vec![
        prop("author", PropertyKind::Text),
        prop("pages", PropertyKind::Number),
    ]);
    let synced = sync_template(&generated, &before, &after);
    assert!(synced.starts_with("---\ntype: Book\n"), "{synced}");
    assert!(synced.contains("\nauthor:\n"), "{synced}");
    assert!(synced.contains("\npages:\n"), "{synced}");
    assert!(!synced.contains("\nrating:"), "{synced}");
    assert!(synced.ends_with("# {{title}}\n"), "{synced}");
}

#[test]
fn syncing_a_hand_edited_template_only_adds_and_renames() {
    let before = book_type(vec![
        prop("author", PropertyKind::Text),
        prop("rating", PropertyKind::Number),
    ]);
    let hand = "---\ntype: Book\n# my note\nauthor:  \"\"\nrating: 5\ncustom: keep me\n---\n# {{title}}\n\n## Summary\n\nMy own words.\n";
    let mut after = before.clone();
    after.properties = vec![
        prop("writer", PropertyKind::Text),
        prop("rating", PropertyKind::Number),
        prop("pages", PropertyKind::Number),
    ];
    let synced = sync_template(hand, &before, &after);
    assert!(synced.contains("writer:  \"\"\n"), "{synced}");
    assert!(synced.contains("rating: 5\n"), "{synced}");
    assert!(synced.contains("custom: keep me\n"), "{synced}");
    assert!(synced.contains("## Summary\n\nMy own words.\n"), "{synced}");
    assert!(synced.contains("# my note\n"), "{synced}");
    assert!(synced.contains("pages:\n"), "{synced}");
    assert!(!synced.contains("\nauthor:"), "{synced}");
}

#[test]
fn a_generated_template_with_presets_carries_their_values() {
    let mut kind = book_type(vec![]);
    kind.properties = vec![
        pkm_objects::Property {
            key: "status".into(),
            kind: PropertyKind::Text,
            target: None,
            default: Some(serde_json::json!("to-read")),
            ..Default::default()
        },
        prop("rating", PropertyKind::Number),
        pkm_objects::Property {
            key: "read".into(),
            kind: PropertyKind::Checkbox,
            target: None,
            default: Some(serde_json::json!(false)),
            ..Default::default()
        },
    ];
    let text = pkm_objects::generated_template(&kind);
    assert!(text.starts_with("---\ntype: Book\n"), "{text}");
    assert!(text.contains("\nstatus: to-read\n"), "{text}");
    assert!(text.contains("rating:\n"), "{text}");
    assert!(text.contains("read: false\n"), "{text}");
    assert!(text.ends_with("# {{title}}\n"), "{text}");
}

#[test]
fn a_types_colour_is_kept_in_its_template_and_can_be_taken_away() {
    let before = book_type(vec![]);
    let source = pkm_objects::generated_template(&before);
    assert!(
        !source.contains("color:"),
        "nothing is said until one is chosen"
    );
    let read = |text: &str| {
        pkm_objects::definitions_from_templates(&[("Templates/Book.md".into(), text.into())])[0]
            .color
            .clone()
    };
    let mut after = before.clone();
    after.color = Some("rose".into());
    let coloured = sync_template(&source, &before, &after);
    assert!(coloured.contains("  color: rose\n"), "{coloured}");
    assert_eq!(read(&coloured).as_deref(), Some("rose"));
    assert_eq!(sync_template(&coloured, &after, &before), source);
    // Typed by hand and no colour name: the type still opens.
    assert_eq!(read(&coloured.replace("rose", "\"#ff0000\"")), None);
}
