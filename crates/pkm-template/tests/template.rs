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
        "unknown variable {{yaer}}; use one of title, type, date, year, month, day, time, datetime, weekday, week, yesterday, tomorrow, platform, device"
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

// ------------------------------------------------------- daily-note helpers

#[test]
fn moment_formats_render_and_parse_back() {
    assert_eq!(
        pkm_template::format_date("2026-12-09", "ddd dddd MMM MMMM").unwrap(),
        "Wed Wednesday Dec December"
    );
    assert_eq!(
        pkm_template::format_date("2026-12-09", "YYYY/MM/DD").unwrap(),
        "2026/12/09"
    );
    assert_eq!(
        pkm_template::format_date("2023-02-29", "YYYY")
            .unwrap_err()
            .code(),
        "invalid_date"
    );
    let parts = pkm_template::date_parts("YYYY/MM/MMMM/dddd/YYYY-MM-DD").unwrap();
    let name = pkm_template::format_parts((2026, 12, 9), &parts);
    assert_eq!(name, "2026/12/December/Wednesday/2026-12-09");
    assert_eq!(
        pkm_template::parse_parts(&name, &parts),
        Some((2026, 12, 9))
    );
    assert_eq!(
        pkm_template::date_parts("YYYY [daily]").unwrap_err().code(),
        "invalid_settings"
    );
}

#[test]
fn keeping_unknown_renders_date_formats_and_leaves_the_rest() {
    let vars = Vars::new("2026-12-09", "", NOW).with_time("14:05");
    let recognized = ["date", "title", "time"];
    let pattern = "# {{title}}\nDate: {{date}} ({{date:dddd, MMMM DD}})\n{{weather}} {{date:}} {{time}}\n{{unclosed";
    assert_eq!(
        pkm_template::render_keeping_unknown(pattern, &vars, &recognized, str::to_owned).unwrap(),
        "# 2026-12-09\nDate: 2026-03-07 (Saturday, March 07)\n{{weather}} {{date:}} 14:05\n{{unclosed"
    );
    let error =
        pkm_template::render_keeping_unknown("{{date:HH}}", &vars, &recognized, str::to_owned)
            .unwrap_err();
    assert_eq!(error.code(), "invalid_template");
    // A built-in that the daily template does not recognize stays written.
    assert_eq!(
        pkm_template::render_keeping_unknown("{{type}}", &vars, &recognized, str::to_owned)
            .unwrap(),
        "{{type}}"
    );
}

#[test]
fn note_templates_render_every_variable_and_track_the_cursor() {
    // The plain note-template set (create-from and insert): every built-in,
    // the date format, and `{{cursor}}` removed with its byte position kept.
    let vars = Vars::new("Ada Lovelace", "Person", NOW).with_time("14:05");
    let rendered = pkm_template::render_note_template(
        "# {{title}} [{{type}}]\n{{year}}-{{month}}-{{day}} {{date}} {{time}} {{datetime}} {{date:dddd}}\n{{cursor}}After {{weather}}\n",
        &vars,
    )
    .unwrap();
    assert_eq!(
        rendered.text,
        "# Ada Lovelace [Person]\n2026-03-07 2026-03-07 14:05 2026-03-07T09:05 Saturday\nAfter {{weather}}\n"
    );
    // The cursor sits where `{{cursor}}` was: after the rendered prefix.
    let prefix = "# Ada Lovelace [Person]\n2026-03-07 2026-03-07 14:05 2026-03-07T09:05 Saturday\n";
    assert_eq!(rendered.cursor_byte, Some(prefix.len()));
    // A second marker is removed too, but only the first positions the caret.
    let twice = pkm_template::render_note_template("A{{cursor}}B{{cursor}}C", &vars).unwrap();
    assert_eq!(twice.text, "ABC");
    assert_eq!(twice.cursor_byte, Some(1));
    // No marker: no cursor position.
    assert_eq!(
        pkm_template::render_note_template("plain", &vars)
            .unwrap()
            .cursor_byte,
        None
    );
    // An unsupported date-format letter is still an error, never silent text.
    let error = pkm_template::render_note_template("{{date:HH}}", &vars).unwrap_err();
    assert_eq!(error.code(), "invalid_template");
}

// ------------------------------------------------- shipped Frostflake templates

#[test]
fn the_shipped_project_object_template_renders_frontmatter_and_heading() {
    // scripts/fixtures/snowbox/vault/Templates/Project.md, byte for byte.
    let extra = BTreeMap::new();
    let pattern =
        "---\ntype: {{type}}\nstatus: Todo\ncompleted: false\n---\n\n# {{title}}\n\n## Summary\n";
    assert_eq!(
        render(pattern, &vars(&extra), str::to_owned).unwrap(),
        "---\ntype: Person\nstatus: Todo\ncompleted: false\n---\n\n# Ada Lovelace\n\n## Summary\n"
    );
}

#[test]
fn a_meeting_object_template_uses_conditionals_and_a_date_format() {
    let mut extra = BTreeMap::new();
    extra.insert("project".to_owned(), "Atlas".to_owned());
    let pattern =
        "# {{title}}\n\nDate: {{date}}\n\n{% if project %}Project: {{project}}{% endif %}\n";
    assert_eq!(
        render(pattern, &vars(&extra), str::to_owned).unwrap(),
        "# Ada Lovelace\n\nDate: 2026-03-07\nProject: Atlas"
    );
}

#[test]
fn a_daily_note_keeps_unknown_obsidian_variables_and_comments() {
    let vars = Vars::new("2026-12-15", "", NOW).with_time("14:05");
    let pattern = "# {{date:dddd, MMMM DD}}\n\n{{title}} at {{time}}\n{# generated by Frostflake #}\n{{weather}}\n";
    assert_eq!(
        pkm_template::render_keeping_unknown(
            pattern,
            &vars,
            &["date", "title", "time"],
            str::to_owned,
        )
        .unwrap(),
        "# Saturday, March 07\n\n2026-12-15 at 14:05\n\n{{weather}}\n"
    );
}

// ------------------------------------------------------- more variables

#[test]
fn days_weeks_formats_and_the_place_render() {
    let mut extra = BTreeMap::new();
    let first = Vars::new(
        "T",
        "Note",
        LocalTime {
            year: 2027,
            month: 1,
            day: 1,
            hour: 14,
            minute: 5,
        },
    );
    let one = |pattern: &str| render(pattern, &first, str::to_owned).unwrap();
    assert_eq!(
        one("{{weekday}} {{week}} {{yesterday}} {{tomorrow}}"),
        "Friday 53 2026-12-31 2027-01-02"
    );
    assert_eq!(
        one("{{date:D. M. YYYY}}|{{date:dddd D MMMM YY}}|{{yesterday:DD/MM/YYYY}}|{{date:WW}}"),
        "1. 1. 2027|Friday 1 January 27|31/12/2026|53"
    );
    assert_eq!(
        one("{{time:HH:mm}}|{{time:h:mm A}}|{{datetime:D. M. YYYY H:mm}}"),
        "14:05|2:05 PM|1. 1. 2027 14:05"
    );
    assert!(!one("{{device}}").is_empty());
    assert!(render("{{time:YYYY}}", &first, str::to_owned).is_err());
    // A property of the type has the name first: a game's platform is its own.
    extra.insert("platform".to_owned(), "Switch".to_owned());
    assert_eq!(
        render(
            "{{platform}}",
            &first.clone().with_extra(&extra).unwrap(),
            str::to_owned
        )
        .unwrap(),
        "Switch"
    );
}

#[test]
fn iso_weeks_follow_the_calendar() {
    for (day, week) in [
        ((2026, 1, 1), 1),
        ((2026, 12, 28), 53),
        ((2027, 1, 3), 53),
        ((2027, 1, 4), 1),
        ((2024, 12, 30), 1),
        ((2021, 1, 3), 53),
        ((2023, 1, 1), 52),
        ((2024, 2, 29), 9),
    ] {
        assert_eq!(pkm_template::iso_week(day), week, "{day:?}");
    }
}

#[test]
fn a_cursor_in_an_object_template_leaves_its_place_and_no_text() {
    let vars = Vars::new("T", "Note", NOW);
    let rendered =
        pkm_template::render_with_cursor("# {{title}}\n{{cursor}}\n", &vars, str::to_owned)
            .unwrap();
    assert_eq!(
        (rendered.text.as_str(), rendered.cursor_byte),
        ("# T\n\n", Some(4))
    );
}
