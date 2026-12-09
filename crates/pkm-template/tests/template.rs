//! The shared template engine: variables, safe file names, and YAML text.

use std::collections::BTreeMap;

use pkm_template::{LocalTime, VARIABLES, Vars, file_name_part, render, yaml_key, yaml_scalar};

const NOW: LocalTime = LocalTime {
    year: 2026,
    month: 3,
    day: 7,
    hour: 9,
    minute: 5,
};

fn vars<'a>(extra: &'a BTreeMap<String, String>) -> Vars<'a> {
    Vars::new("Ada Lovelace", "Person", NOW)
        .with_extra(extra)
        .unwrap()
}

#[test]
fn every_builtin_renders_from_the_local_time() {
    let extra = BTreeMap::new();
    let pattern = "{{title}}|{{type}}|{{date}}|{{year}}|{{month}}|{{day}}|{{time}}|{{datetime}}";
    assert_eq!(
        render(pattern, &vars(&extra), str::to_owned).unwrap(),
        "Ada Lovelace|Person|2026-03-07|2026|03|07|09.05|2026-03-07T09:05"
    );
    assert_eq!(VARIABLES.len(), 8);
}

#[test]
fn extra_variables_render_and_spaces_inside_braces_are_ignored() {
    let mut extra = BTreeMap::new();
    extra.insert("project".to_owned(), "Frostflake".to_owned());
    assert_eq!(
        render("{{ project }} / {{title}}", &vars(&extra), str::to_owned).unwrap(),
        "Frostflake / Ada Lovelace"
    );
}

#[test]
fn an_unknown_variable_names_the_pattern() {
    let extra = BTreeMap::new();
    let error = render("{{yaer}}", &vars(&extra), str::to_owned).unwrap_err();
    assert_eq!(
        error.to_string(),
        "unknown variable {{yaer}}; use one of title, type, date, year, month, day, time, datetime"
    );
    assert_eq!(error.code(), "invalid_template");
}

#[test]
fn an_unclosed_brace_is_an_error_not_text() {
    let extra = BTreeMap::new();
    let error = render("Plan {{title", &vars(&extra), str::to_owned).unwrap_err();
    assert_eq!(error.to_string(), "\"Plan {{title\" has {{ without }}");
}

#[test]
fn extra_names_cannot_shadow_a_builtin_or_be_unusable() {
    let extra = BTreeMap::new();
    let base = Vars::new("T", "Note", NOW);
    for name in ["title", "date", "", "with space", "with-dash", "ünïcode"] {
        let mut map = extra.clone();
        map.insert(name.to_owned(), "x".to_owned());
        assert!(
            base.clone().with_extra(&map).is_err(),
            "{name:?} should be refused"
        );
    }
    let mut good = extra.clone();
    good.insert("project_2".to_owned(), "x".to_owned());
    assert!(base.with_extra(&good).is_ok());
}

#[test]
fn the_escape_function_applies_to_values_only() {
    let extra = BTreeMap::new();
    let escaped = render("People/{{title}}.md", &vars(&extra), file_name_part).unwrap();
    assert_eq!(escaped, "People/Ada Lovelace.md");
}

#[test]
fn file_names_are_safe_on_every_platform() {
    assert_eq!(
        file_name_part("a/b\\c:d*e?f\"g<h>i|j"),
        "a-b-c-d-e-f-g-h-i-j"
    );
    assert_eq!(file_name_part("#tag ^ [x]"), "tag x");
    assert_eq!(file_name_part("  .hidden.  "), "hidden");
    assert_eq!(file_name_part("CON"), "_CON");
    assert_eq!(file_name_part("lpt1.txt"), "_lpt1.txt");
    assert_eq!(file_name_part("Cafe\u{301}"), "Cafe\u{301}");
    assert_eq!(file_name_part(&"x".repeat(300)).len(), 120);
}

#[test]
fn yaml_keys_and_scalars_are_quoted_only_when_needed() {
    assert_eq!(yaml_key("plain-key_1"), "plain-key_1");
    assert_eq!(yaml_key("with space"), "\"with space\"");
    assert_eq!(yaml_scalar("Acme"), "Acme");
    assert_eq!(yaml_scalar("2026-03-07"), "2026-03-07");
    assert_eq!(yaml_scalar("true"), "\"true\"");
    assert_eq!(yaml_scalar("12"), "\"12\"");
    assert_eq!(yaml_scalar("a: b"), "\"a: b\"");
    assert_eq!(yaml_scalar("#tag"), "\"#tag\"");
    assert_eq!(yaml_scalar("say \"hi\""), "\"say \\\"hi\\\"\"");
}
