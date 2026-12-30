//! Object type definitions, object planning, and the generated base.

use std::collections::BTreeMap;

use pkm_objects::{
    BaseView, ObjectError, ObjectTemplate, PropertyKind, Sort, TypeSet, TypeSetError, ViewKind,
    plan_object, plan_type_base,
};
use pkm_template::LocalTime;

const NOW: LocalTime = LocalTime {
    year: 2026,
    month: 3,
    day: 7,
    hour: 9,
    minute: 5,
};

const PERSON_TEMPLATE: &str = "---\ncompany: {{company}}\n---\n# {{title}}\n\nMet on {{date}}.\n";

fn types_json(extra_type: &str) -> String {
    format!(
        r#"{{
  "version": 1,
  "types": [
    {{
      "name": "Person",
      "icon": "user",
      "folder": "People",
      "template": "Templates/Person.md",
      "properties": [
        {{ "key": "company", "kind": "text" }},
        {{ "key": "met", "kind": "date" }},
        {{ "key": "active", "kind": "checkbox", "default": true }},
        {{ "key": "rating", "kind": "number" }},
        {{ "key": "roles", "kind": "list" }},
        {{ "key": "project", "kind": "link", "target": "Project" }}
      ],
      "view": {{ "kind": "table", "name": "People", "columns": ["company", "met"] }}
    }},
    {{ "name": "Project", "folder": "Projects", "template": "Templates/Project.md" }}{extra_type}
  ]
}}"#
    )
}

fn person() -> TypeSet {
    TypeSet::parse(&types_json("")).unwrap()
}

fn no_vars() -> BTreeMap<String, String> {
    BTreeMap::new()
}

fn plan(
    set: &TypeSet,
    name: &str,
    title: &str,
    template: &str,
    vars: &BTreeMap<String, String>,
) -> Result<pkm_objects::PlannedObject, ObjectError> {
    plan_object(
        ObjectTemplate {
            kind: set.get(name).unwrap(),
            source: template,
        },
        title,
        NOW,
        vars,
    )
}

// ---------------------------------------------------------------- definitions

#[test]
fn a_type_parses_with_its_paths_kinds_and_resolved_defaults() {
    let set = person();
    let kind = set.get("Person").unwrap();
    assert_eq!(kind.name, "Person");
    assert_eq!(kind.icon, "user");
    assert_eq!(kind.folder, "People");
    assert_eq!(kind.file_name, "{{title}}");
    assert_eq!(kind.template, "Templates/Person.md");
    assert_eq!(
        kind.base, "People/Person.base",
        "the base defaults beside the folder it lists"
    );
    let kinds: Vec<PropertyKind> = kind
        .properties
        .iter()
        .map(|property| property.kind)
        .collect();
    assert_eq!(
        kinds,
        [
            PropertyKind::Text,
            PropertyKind::Date,
            PropertyKind::Checkbox,
            PropertyKind::Number,
            PropertyKind::List,
            PropertyKind::Link
        ]
    );
    assert_eq!(kind.properties[5].target.as_deref(), Some("Project"));
    let view: &BaseView = &kind.view;
    assert_eq!(view.kind, ViewKind::Table);
    assert_eq!(view.name.as_deref(), Some("People"));
    assert_eq!(view.columns, ["company", "met"]);
    assert_eq!(
        view.sort,
        [Sort {
            property: "file.name".into(),
            descending: false
        }]
    );

    let project = set.get("Project").unwrap();
    assert_eq!(project.icon, "file", "an icon defaults to file");
    assert_eq!(project.base, "Projects/Project.base");
    assert_eq!(
        project.view.columns,
        Vec::<String>::new(),
        "no columns means every declared property, which this type has none of"
    );
}

#[test]
fn an_empty_type_set_is_valid() {
    let set = TypeSet::parse(r#"{"version": 1, "types": []}"#).unwrap();
    assert!(set.types().is_empty());
    assert!(set.get("Person").is_none());
}

#[test]
fn invalid_json_and_an_unknown_version_are_typed_errors() {
    let error = TypeSet::parse(r#"{"version": 1, "types": ["#).unwrap_err();
    assert_eq!(error.code(), "invalid_json");
    assert!(error.to_string().contains("types.json"), "{error}");
    let error = TypeSet::parse(r#"{"version": 2, "types": []}"#).unwrap_err();
    assert_eq!(error.code(), "unsupported_version");
    assert!(error.to_string().contains('2'), "{error}");
}

fn invalid(extra: &str) -> TypeSetError {
    TypeSet::parse(&types_json(extra)).unwrap_err()
}

#[test]
fn two_types_of_the_same_name_are_refused() {
    let error = invalid(r#", {"name": "Person", "template": "Templates/Other.md"}"#);
    assert_eq!(error.code(), "invalid_type");
    assert!(error.to_string().contains("Person"), "{error}");
}

#[test]
fn a_link_to_an_undeclared_type_is_refused() {
    let error = invalid(
        r#", {"name": "Team", "template": "Templates/Team.md", "properties": [{"key": "lead", "kind": "link", "target": "Person"}, {"key": "owner", "kind": "link", "target": "Nobody"}]}"#,
    );
    assert_eq!(error.code(), "invalid_type");
    assert!(error.to_string().contains("Nobody"), "{error}");
    assert!(error.to_string().contains("owner"), "{error}");
}

#[test]
fn a_default_must_match_its_kind() {
    for (kind, default) in [
        ("checkbox", "\"yes\""),
        ("number", "\"many\""),
        ("list", "3"),
        ("text", "[]"),
    ] {
        let error = invalid(&format!(
            r#", {{"name": "Bad", "template": "Templates/Bad.md", "properties": [{{"key": "value", "kind": "{kind}", "default": {default}}}]}}"#
        ));
        assert_eq!(error.code(), "invalid_type", "{kind}");
        assert!(error.to_string().contains("value"), "{error}");
    }
}

#[test]
fn paths_must_stay_inside_the_vault_and_be_visible() {
    for (field, value) in [
        ("template", "\"../T.md\""),
        ("template", "\"Templates/T.txt\""),
        ("base", "\"x.base/../y.base\""),
        ("base", "\"x.txt\""),
        ("folder", "\".hidden\""),
        ("folder", "\"/abs\""),
    ] {
        let template = if field == "template" {
            String::new()
        } else {
            r#", "template": "Templates/Bad.md""#.to_owned()
        };
        let error = invalid(&format!(
            r#", {{"name": "Bad"{template}, "{field}": {value}}}"#
        ));
        assert_eq!(error.code(), "invalid_type", "{field} = {value}");
        assert!(error.to_string().contains(field), "{error}");
    }
}

#[test]
fn property_keys_are_plain_and_unique_and_not_reserved() {
    for (key, reason) in [
        ("first name", "plain"),
        ("with:colon", "plain"),
        ("title", "reserved"),
        ("type", "reserved"),
        ("", "plain"),
    ] {
        let error = invalid(&format!(
            r#", {{"name": "Bad", "template": "Templates/Bad.md", "properties": [{{"key": "{key}", "kind": "text"}}]}}"#
        ));
        assert_eq!(error.code(), "invalid_type", "{key:?} {reason}");
    }
    let error = invalid(
        r#", {"name": "Bad", "template": "Templates/Bad.md", "properties": [{"key": "a", "kind": "text"}, {"key": "a", "kind": "number"}]}"#,
    );
    assert_eq!(error.code(), "invalid_type");
}

#[test]
fn a_view_column_must_name_a_declared_property_or_a_file_fact() {
    let error = invalid(
        r#", {"name": "Bad", "template": "Templates/Bad.md", "view": {"columns": ["file.name", "nope"]}}"#,
    );
    assert_eq!(error.code(), "invalid_type");
    assert!(error.to_string().contains("nope"), "{error}");
}

#[test]
fn type_names_are_plain_text() {
    for name in ["", "a/b", "a\\b", ".hidden", "a\"b", " a"] {
        let json_name = name.replace('\\', "\\\\").replace('"', "\\\"");
        let error = invalid(&format!(
            r#", {{"name": "{json_name}", "template": "Templates/Bad.md"}}"#
        ));
        assert_eq!(error.code(), "invalid_type", "{name:?}");
    }
}

// ------------------------------------------------------------------- planning

#[test]
fn an_object_renders_the_template_and_lands_in_its_folder() {
    let set = person();
    let planned = plan(&set, "Person", "Ada Lovelace", PERSON_TEMPLATE, &no_vars()).unwrap();
    assert_eq!(planned.path, "People/Ada Lovelace.md");
    assert!(
        planned
            .source
            .starts_with("---\ntype: Person\ncompany: \"\"\n"),
        "{}",
        planned.source
    );
    assert!(
        planned.source.contains("# Ada Lovelace\n"),
        "{}",
        planned.source
    );
    assert!(
        planned.source.contains("Met on 2026-03-07.\n"),
        "{}",
        planned.source
    );
}

#[test]
fn declared_properties_the_template_omits_get_defaults_or_empty_values() {
    let set = person();
    let planned = plan(&set, "Person", "Ada", PERSON_TEMPLATE, &no_vars()).unwrap();
    let frontmatter = planned.source.split("---\n").nth(1).unwrap();
    assert_eq!(
        frontmatter,
        "type: Person\ncompany: \"\"\nmet:\nactive: true\nrating:\nroles: []\nproject:\n"
    );
}

#[test]
fn a_template_without_frontmatter_gains_one_and_a_heading() {
    let set = person();
    let planned = plan(&set, "Person", "Ada", "Body only.\n", &no_vars()).unwrap();
    assert_eq!(
        planned.source,
        "---\ntype: Person\ncompany:\nmet:\nactive: true\nrating:\nroles: []\nproject:\n---\n# Ada\n\nBody only.\n"
    );
}

#[test]
fn a_template_that_opens_with_a_heading_keeps_it() {
    let set = person();
    let planned = plan(
        &set,
        "Person",
        "Ada",
        "# Ada, the analyst\n\nBody.\n",
        &no_vars(),
    )
    .unwrap();
    let body = planned.source.split("---\n").nth(2).unwrap();
    assert_eq!(body, "# Ada, the analyst\n\nBody.\n");
}

#[test]
fn the_type_value_is_forced_to_the_creating_type() {
    let set = person();
    let template = "---\ntype: Wrong\ncompany: Acme\n---\n# {{title}}\n";
    let planned = plan(&set, "Person", "Ada", template, &no_vars()).unwrap();
    assert!(
        planned.source.contains("type: Person\n"),
        "{}",
        planned.source
    );
    assert!(!planned.source.contains("Wrong"), "{}", planned.source);
    assert_eq!(planned.source.matches("type:").count(), 1);
}

#[test]
fn caller_variables_render_and_fill_properties() {
    let set = person();
    let mut vars = BTreeMap::new();
    vars.insert("company".to_owned(), "Acme".to_owned());
    vars.insert("project".to_owned(), "[[Frostflake]]".to_owned());
    let planned = plan(&set, "Person", "Ada", PERSON_TEMPLATE, &vars).unwrap();
    assert!(
        planned.source.contains("company: Acme\n"),
        "{}",
        planned.source
    );
    assert!(
        planned.source.contains("project: \"[[Frostflake]]\"\n"),
        "{}",
        planned.source
    );
}

#[test]
fn caller_values_are_written_by_the_kind_of_their_property() {
    // Desktop, web, and MCP pass every value as text; a checkbox, a number,
    // and a list must still land as a YAML boolean, number, and sequence.
    let set = person();
    let mut vars = BTreeMap::new();
    vars.insert("active".to_owned(), "false".to_owned());
    vars.insert("rating".to_owned(), "4.5".to_owned());
    vars.insert("roles".to_owned(), "lead,  author ,".to_owned());
    vars.insert("met".to_owned(), "2026-03-01".to_owned());
    let planned = plan(&set, "Person", "Ada", PERSON_TEMPLATE, &vars).unwrap();
    let frontmatter = planned.source.split("---\n").nth(1).unwrap();
    assert_eq!(
        frontmatter,
        "type: Person\ncompany: \"\"\nmet: 2026-03-01\nactive: false\nrating: 4.5\nroles:\n  - lead\n  - author\nproject:\n"
    );
    // A value of the wrong kind is refused, never written as text.
    let mut odd = BTreeMap::new();
    odd.insert("active".to_owned(), "maybe".to_owned());
    let error = plan(&set, "Person", "Ada", PERSON_TEMPLATE, &odd).unwrap_err();
    assert_eq!(error.code(), "property_kind_mismatch");
    assert_eq!(error.to_string(), "Active must be a checkbox.");
}

#[test]
fn a_number_property_refuses_text_that_is_not_a_number_but_accepts_a_decimal() {
    let set = person();
    let mut vars = BTreeMap::new();
    vars.insert("rating".to_owned(), "many".to_owned());
    let error = plan(&set, "Person", "Ada", PERSON_TEMPLATE, &vars).unwrap_err();
    assert_eq!(error.code(), "property_kind_mismatch");
    assert_eq!(error.to_string(), "Rating must be a number.");
    vars.insert("rating".to_owned(), "4.5".to_owned());
    let planned = plan(&set, "Person", "Ada", PERSON_TEMPLATE, &vars).unwrap();
    assert!(
        planned.source.contains("rating: 4.5\n"),
        "{}",
        planned.source
    );
}

#[test]
fn a_date_property_refuses_text_that_is_not_an_iso_date_but_accepts_one() {
    let set = person();
    let mut vars = BTreeMap::new();
    vars.insert("met".to_owned(), "yesterday".to_owned());
    let error = plan(&set, "Person", "Ada", PERSON_TEMPLATE, &vars).unwrap_err();
    assert_eq!(error.code(), "property_kind_mismatch");
    assert_eq!(error.to_string(), "Met must be a date.");
    vars.insert("met".to_owned(), "2026-03-01T10:30:00Z".to_owned());
    let planned = plan(&set, "Person", "Ada", PERSON_TEMPLATE, &vars).unwrap();
    assert!(
        planned.source.contains("met: 2026-03-01T10:30:00Z\n"),
        "{}",
        planned.source
    );
}

#[test]
fn a_checkbox_property_refuses_text_that_is_not_true_or_false_but_accepts_both() {
    let set = person();
    let mut vars = BTreeMap::new();
    vars.insert("active".to_owned(), "maybe".to_owned());
    let error = plan(&set, "Person", "Ada", PERSON_TEMPLATE, &vars).unwrap_err();
    assert_eq!(error.code(), "property_kind_mismatch");
    assert_eq!(error.to_string(), "Active must be a checkbox.");
    vars.insert("active".to_owned(), "true".to_owned());
    let planned = plan(&set, "Person", "Ada", PERSON_TEMPLATE, &vars).unwrap();
    assert!(
        planned.source.contains("active: true\n"),
        "{}",
        planned.source
    );
}

#[test]
fn a_list_property_accepts_a_comma_separated_form_value_and_text_kinds_accept_text() {
    let set = person();
    let mut vars = BTreeMap::new();
    vars.insert("roles".to_owned(), "lead,  author ,".to_owned());
    vars.insert("company".to_owned(), "Analytical Engines".to_owned());
    vars.insert("project".to_owned(), "[[Frostflake]]".to_owned());
    let planned = plan(&set, "Person", "Ada", PERSON_TEMPLATE, &vars).unwrap();
    assert!(
        planned.source.contains("  - lead\n  - author\n"),
        "{}",
        planned.source
    );
    assert!(
        planned.source.contains("company: Analytical Engines\n"),
        "{}",
        planned.source
    );
    assert!(
        planned.source.contains("project: \"[[Frostflake]]\"\n"),
        "{}",
        planned.source
    );
}

#[test]
fn an_unknown_variable_and_a_broken_rendered_frontmatter_are_refused() {
    let set = person();
    let error = plan(&set, "Person", "Ada", "{{nope}}\n", &no_vars()).unwrap_err();
    assert_eq!(error.code(), "invalid_template");
    let template = "---\ncompany: [{{company}}\n---\n";
    let error = plan(&set, "Person", "Ada", template, &no_vars()).unwrap_err();
    assert_eq!(error.code(), "invalid_template");
}

#[test]
fn a_title_without_a_usable_character_is_refused() {
    let set = person();
    let error = plan(&set, "Person", "...", PERSON_TEMPLATE, &no_vars()).unwrap_err();
    assert_eq!(error.code(), "invalid_title");
}

#[test]
fn a_bom_and_crlf_frontmatter_keep_their_bytes() {
    let set = person();
    let template = "\u{feff}---\r\ncompany: Acme\r\n---\r\n# {{title}}\r\n";
    let planned = plan(&set, "Person", "Ada", template, &no_vars()).unwrap();
    assert!(
        planned.source.starts_with("\u{feff}---\r\n"),
        "{:?}",
        planned.source
    );
    assert!(
        planned.source.contains("\r\ntype: Person\r\n"),
        "{:?}",
        planned.source
    );
    assert!(
        planned.source.contains("active: true\r\n"),
        "{:?}",
        planned.source
    );
    assert_eq!(
        planned.source.matches("\r\n").count(),
        planned.source.matches('\n').count()
    );
}

#[test]
fn the_file_name_pattern_places_a_dated_meeting() {
    let set = TypeSet::parse(
        r#"{"version": 1, "types": [{
            "name": "Meeting", "folder": "Meetings/{{year}}/{{month}}",
            "file_name": "{{date}} {{title}}", "template": "Templates/Meeting.md"
        }]}"#,
    )
    .unwrap();
    let planned = plan(&set, "Meeting", "Standup", "# {{title}}\n", &no_vars()).unwrap();
    assert_eq!(planned.path, "Meetings/2026/03/2026-03-07 Standup.md");
}

// ----------------------------------------------------------------------- base

fn base_yaml(set: &TypeSet, name: &str) -> Vec<(String, yaml_rust2::Yaml)> {
    let text = plan_type_base(set.get(name).unwrap());
    let documents = yaml_rust2::YamlLoader::load_from_str(&text).unwrap();
    let root = documents.into_iter().next().unwrap();
    match root {
        yaml_rust2::Yaml::Hash(hash) => hash
            .into_iter()
            .map(|(key, value)| (key.as_str().unwrap().to_owned(), value))
            .collect(),
        other => panic!("a base is a YAML map, got {other:?}"),
    }
}

#[test]
fn the_base_filters_the_type_and_lists_the_view_columns() {
    let set = person();
    let text = plan_type_base(set.get("Person").unwrap());
    assert!(
        text.contains(r#"filters: 'type == "Person" && file.ext == "md"'"#),
        "{text}"
    );
    let root = base_yaml(&set, "Person");
    let views = root
        .iter()
        .find(|(key, _)| key == "views")
        .map(|(_, value)| value.as_vec().unwrap())
        .unwrap();
    let view = &views[0];
    assert_eq!(view["type"].as_str(), Some("table"));
    assert_eq!(view["name"].as_str(), Some("People"));
    let order: Vec<&str> = view["order"]
        .as_vec()
        .unwrap()
        .iter()
        .filter_map(|item| item.as_str())
        .collect();
    assert_eq!(order, ["file.name", "company", "met"]);
    assert_eq!(view["sort"][0]["property"].as_str(), Some("file.name"));
    assert_eq!(view["sort"][0]["direction"].as_str(), Some("ASC"));
}

#[test]
fn an_empty_column_list_shows_every_declared_property() {
    let set = TypeSet::parse(
        r#"{"version": 1, "types": [{
            "name": "Project", "folder": "Projects", "template": "Templates/Project.md",
            "properties": [{"key": "status", "kind": "text"}, {"key": "due", "kind": "date"}]
        }]}"#,
    )
    .unwrap();
    let text = plan_type_base(set.get("Project").unwrap());
    assert!(text.contains("- status\n"), "{text}");
    assert!(text.contains("- due\n"), "{text}");
    assert!(text.contains("name: All projects\n"), "{text}");
}

#[test]
fn a_configured_sort_kind_and_name_are_used() {
    let set = TypeSet::parse(
        r#"{"version": 1, "types": [{
            "name": "Source", "folder": "Sources", "template": "Templates/Source.md",
            "properties": [{"key": "read", "kind": "checkbox"}, {"key": "added", "kind": "date"}],
            "view": {"kind": "list", "name": "Reading list", "sort": [{"property": "added", "descending": true}]}
        }]}"#,
    )
    .unwrap();
    let text = plan_type_base(set.get("Source").unwrap());
    assert!(text.contains("- type: list\n"), "{text}");
    assert!(text.contains("  name: Reading list\n"), "{text}");
    assert!(text.contains("direction: DESC\n"), "{text}");
    assert!(text.contains("- property: added\n"), "{text}");
}

#[test]
fn the_serialized_form_parses_again_to_the_same_set() {
    let set = person();
    let text = serde_json::to_string_pretty(&set).unwrap();
    assert_eq!(TypeSet::parse(&text).unwrap(), set);
    let compact = serde_json::to_string(&set).unwrap();
    assert_eq!(TypeSet::parse(&compact).unwrap(), set);
}

// ------------------------------------------------------- December 13 model

#[test]
fn a_type_derives_its_plural_folder_base_and_template() {
    let set = TypeSet::parse(
        r#"{"version": 1, "types": [
            {"name": "Book", "template": "Templates/Book.md", "properties": [{"key": "author", "kind": "text"}]},
            {"name": "Person", "template": "Templates/Person.md"},
            {"name": "Meeting", "template": "Templates/Meeting.md"},
            {"name": "Project", "plural": "Projects", "template": "Templates/Project.md"},
            {"name": "Folder", "template": "Templates/Folder.md"},
            {"name": "Idea", "folder": "Notes/Ideas", "template": "Templates/Idea.md"}
        ]}"#,
    )
    .unwrap();
    let book = set.get("Book").unwrap();
    assert_eq!(book.plural, "Books");
    assert_eq!(book.folder, "Books");
    assert_eq!(book.base, "Books/Book.base");
    assert_eq!(set.get("Person").unwrap().plural, "People");
    assert_eq!(set.get("Person").unwrap().folder, "People");
    assert_eq!(set.get("Meeting").unwrap().folder, "Meetings");
    assert_eq!(set.get("Folder").unwrap().folder, "Folders");
    let project = set.get("Project").unwrap();
    assert_eq!(project.folder, "Projects");
    assert_eq!(project.base, "Projects/Project.base");
    let idea = set.get("Idea").unwrap();
    assert_eq!(idea.folder, "Notes/Ideas");
    assert_eq!(idea.base, "Notes/Ideas/Idea.base");
}

#[test]
fn an_explicit_base_still_wins_over_the_derived_one() {
    let set = person();
    assert_eq!(set.get("Person").unwrap().base, "People/Person.base");
    let set = TypeSet::parse(
        r#"{"version": 1, "types": [{
            "name": "Book", "folder": "Books", "template": "Templates/Book.md", "base": "Lists/Reading.base"
        }]}"#,
    )
    .unwrap();
    assert_eq!(set.get("Book").unwrap().base, "Lists/Reading.base");
}

// ------------------------------------------------- variables in a template

fn meeting(source: &str) -> pkm_objects::ObjectType {
    pkm_objects::definition_of(source)
        .unwrap()
        .into_type("Templates/Meeting.md", &[])
        .unwrap()
}

fn plan_own(source: &str, title: &str) -> pkm_objects::PlannedObject {
    let kind = meeting(source);
    let template = ObjectTemplate {
        kind: &kind,
        source,
    };
    plan_object(template, title, NOW, &no_vars()).unwrap()
}

#[test]
fn a_value_with_a_colon_or_a_quote_stays_one_text_in_the_frontmatter() {
    let mut vars = BTreeMap::new();
    vars.insert("company".to_owned(), "Acme: \"Inc\"".to_owned());
    let template = "---\ncompany: {{company}}\nnote: \"About {{title}}\"\n---\n";
    let planned = plan(&person(), "Person", "Ada \"A\"", template, &vars).unwrap();
    let front = planned.source.split("---").nth(1).unwrap();
    let yaml = &yaml_rust2::YamlLoader::load_from_str(front).unwrap()[0];
    assert_eq!(yaml["company"].as_str(), Some("Acme: \"Inc\""));
    assert_eq!(yaml["note"].as_str(), Some("About Ada \"A\""));
}

#[test]
fn a_given_list_replaces_the_whole_list_of_the_template() {
    let mut vars = BTreeMap::new();
    vars.insert("roles".to_owned(), "lead".to_owned());
    let template = "---\nroles:\n  - old\n  - older\ncompany: Acme\n---\n";
    let planned = plan(&person(), "Person", "Ada", template, &vars).unwrap();
    assert!(
        planned.source.contains("roles:\n  - lead\ncompany: Acme\n"),
        "{}",
        planned.source
    );
}

#[test]
fn defaults_with_variables_are_properties_and_are_filled_in() {
    let source = "---\ntype: Meeting\nfrostflake:\n  plural: Meetings\nheld_on: {{date}}\nnext: \"{{tomorrow}}\"\nsubject: \"{{type}} on {{weekday}}\"\n---\n# {{title}}\n\n{{date:D. M. YYYY}}\n\n{{cursor}}\nEnd\n";
    let kind = meeting(source);
    let kinds: Vec<_> = kind
        .properties
        .iter()
        .map(|property| (property.key.as_str(), property.kind))
        .collect();
    assert_eq!(
        kinds,
        [
            ("held_on", PropertyKind::Date),
            ("next", PropertyKind::Date),
            ("subject", PropertyKind::Text)
        ]
    );
    let planned = plan_own(source, "Standup");
    assert_eq!(
        planned.source,
        "---\ntype: Meeting\nheld_on: 2026-03-07\nnext: 2026-03-08\nsubject: Meeting on Saturday\n---\n# Standup\n\n7. 3. 2026\n\n\nEnd\n"
    );
    assert_eq!(planned.cursor_from_end, Some("\nEnd\n".len()));
    // A default the template no longer holds is filled in all the same.
    let bare = ObjectTemplate {
        kind: &kind,
        source: "# {{title}}\n",
    };
    let planned = plan_object(bare, "Standup", NOW, &no_vars()).unwrap();
    assert!(planned.source.contains("held_on: 2026-03-07\n"));
}

#[test]
fn a_file_name_pattern_is_kept_in_the_template_and_used() {
    let mut set = pkm_objects::default_types();
    let index = set.types.iter().position(|kind| kind.name == "Meeting");
    let before = set.types.swap_remove(index.unwrap());
    let source = pkm_objects::generated_template(&before);
    // A meeting is called what it is named: its day is a property.
    assert!(!source.contains("file_name"), "{source}");
    assert_eq!(plan_own(&source, "Standup").path, "Meetings/Standup.md");
    // Vaults made before have the pattern the app wrote there. Nobody chose it.
    let old = source.replace(
        "frostflake:\n",
        "frostflake:\n  file_name: \"{{date}} {{title}}\"\n",
    );
    assert_ne!(old, source);
    assert_eq!(meeting(&old).file_name, "{{title}}");
    // Who does choose it gets it.
    let mut dated = before.clone();
    dated.file_name = "{{date}} {{title}}".into();
    let chosen = pkm_objects::sync_template(&old, &meeting(&old), &dated);
    assert_eq!(
        plan_own(&chosen, "Standup").path,
        "Meetings/2026-03-07 Standup.md"
    );
    let mut next = before.clone();
    next.file_name = "{{type}} {{date}}".into();
    let source = pkm_objects::sync_template(&source, &before, &next);
    assert_eq!(meeting(&source).file_name, "{{type}} {{date}}");
    // It names the object by itself; a second one that day gets a number.
    assert_eq!(plan_own(&source, "").path, "Meetings/Meeting 2026-03-07.md");
    let second = plan_own(&source, "Meeting 2026-03-07 2");
    assert_eq!(second.path, "Meetings/Meeting 2026-03-07 2.md");
    assert!(second.source.contains("# Meeting 2026-03-07 2\n"));
    next.file_name = "{{title}}".into();
    let plain = pkm_objects::sync_template(&source, &meeting(&source), &next);
    assert!(!plain.contains("file_name"), "{plain}");
    // One that names no file falls back to the title.
    let odd = source.replace("{{type}} {{date}}", "a/{{nope}}");
    assert_eq!(meeting(&odd).file_name, "{{title}}");
}
