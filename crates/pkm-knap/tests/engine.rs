//! Slice-1 engine behaviour: constructs, modes, limits and diagnostics.

use pkm_knap::{Kind, Limits, Options, UnknownPolicy, Value, render};

fn vars() -> Value {
    Value::object([
        ("title".to_owned(), Value::Str("  Hello World  ".to_owned())),
        (
            "tags".to_owned(),
            Value::Array(vec![
                Value::Str("one".to_owned()),
                Value::Str("two".to_owned()),
            ]),
        ),
        ("draft".to_owned(), Value::Bool(true)),
        ("date".to_owned(), Value::Str("2026-12-14".to_owned())),
    ])
}

fn options(unknown: UnknownPolicy) -> Options<'static> {
    Options {
        unknown,
        ..Options::default()
    }
}

#[test]
fn pipes_filters_fallback_and_whitespace_control() {
    let registry = pkm_knap::slice1();
    let rendered = render(
        "{{ title | trim | lower }}|{{ tags | join:\", \" }}|{{ missing ?? \"fallback\" }}|{%- set slug = title | trim | kebab -%}{{ slug }}",
        &vars(),
        &registry,
        &options(UnknownPolicy::Empty),
    );
    assert!(rendered.errors.is_empty(), "{:?}", rendered.errors);
    assert_eq!(rendered.output, "hello world|one, two|fallback|hello-world");
}

#[test]
fn conditional_sections_and_comments() {
    let registry = pkm_knap::slice1();
    let template = "{% if draft %}Draft{% elseif title %}Title{% else %}Other{% endif %}{# gone #}";
    let rendered = render(template, &vars(), &registry, &options(UnknownPolicy::Error));
    assert_eq!(rendered.output, "Draft");
    assert!(rendered.errors.is_empty());
}

#[test]
fn unknown_variables_are_errors_only_in_strict_mode() {
    let registry = pkm_knap::slice1();
    let strict = render(
        "{{yaer}}",
        &vars(),
        &registry,
        &options(UnknownPolicy::Error),
    );
    assert_eq!(strict.errors[0].kind, Kind::UnknownVariable);
    let lenient = render(
        "{{yaer}}",
        &vars(),
        &registry,
        &options(UnknownPolicy::Keep),
    );
    assert_eq!(lenient.output, "{{yaer}}");
    assert!(lenient.errors.is_empty());
    let empty = render(
        "{{yaer}}",
        &vars(),
        &registry,
        &options(UnknownPolicy::Empty),
    );
    assert_eq!(empty.output, "");
}

#[test]
fn limits_are_errors_with_no_partial_output() {
    let registry = pkm_knap::slice1();
    let small = Options {
        limits: Limits {
            max_output: 4,
            ..Limits::default()
        },
        ..options(UnknownPolicy::Empty)
    };
    let rendered = render("abcdefgh", &vars(), &registry, &small);
    assert_eq!(rendered.output, "");
    assert_eq!(rendered.errors[0].kind, Kind::LimitExceeded);
    let short = Options {
        limits: Limits {
            max_template: 2,
            ..Limits::default()
        },
        ..options(UnknownPolicy::Empty)
    };
    assert_eq!(
        render("abcdef", &vars(), &registry, &short).errors[0].kind,
        Kind::LimitExceeded
    );
}

#[test]
fn a_typo_in_a_filter_name_is_reported_not_ignored() {
    let registry = pkm_knap::slice1();
    let rendered = render(
        "{{title | trimm}}",
        &vars(),
        &registry,
        &options(UnknownPolicy::Error),
    );
    assert_eq!(rendered.errors[0].kind, Kind::UnknownFilter);
    assert_eq!(rendered.warnings.len(), 0);
}

#[test]
fn an_escape_hook_applies_to_interpolated_values_only() {
    let registry = pkm_knap::slice1();
    let escape = |text: &str| text.trim().to_uppercase();
    let options = Options {
        unknown: UnknownPolicy::Error,
        escape: Some(&escape),
        ..Options::default()
    };
    let rendered = render("Hello {{title}}", &vars(), &registry, &options);
    assert_eq!(rendered.output, "Hello HELLO WORLD");
}

// -------------------------------------------------------- slice-2 engine cases

#[test]
fn a_list_valued_property_renders_as_one_line_per_item() {
    let registry = pkm_knap::slice1();
    let template = "{% for tag in tags %}- #{{ tag | kebab }}{% endfor %}";
    let source = Value::object([(
        "tags".to_owned(),
        Value::Array(vec![
            Value::Str("science fiction".to_owned()),
            Value::Str("space opera".to_owned()),
        ]),
    )]);
    let rendered = render(template, &source, &registry, &options(UnknownPolicy::Empty));
    assert!(rendered.errors.is_empty(), "{:?}", rendered.errors);
    assert_eq!(rendered.output, "- #science-fiction\n- #space-opera");
}

#[test]
fn nested_loops_restore_their_loop_metadata() {
    let registry = pkm_knap::slice1();
    let template = "{% for item in items %}{{loop.index}}:{% for tag in item.tags %}{{tag}}{% endfor %};{{loop.index}}/{% endfor %}";
    let source = Value::object([(
        "items".to_owned(),
        Value::Array(vec![
            Value::object([(
                "tags".to_owned(),
                Value::Array(vec![Value::Str("a".to_owned()), Value::Str("b".to_owned())]),
            )]),
            Value::object([(
                "tags".to_owned(),
                Value::Array(vec![Value::Str("c".to_owned())]),
            )]),
        ]),
    )]);
    let rendered = render(template, &source, &registry, &options(UnknownPolicy::Empty));
    assert!(rendered.errors.is_empty(), "{:?}", rendered.errors);
    assert_eq!(rendered.output, "1:a\nb;1/\n2:c;2/");
}

#[test]
fn a_missing_loop_closer_reports_a_plain_parse_error() {
    let registry = pkm_knap::slice1();
    let rendered = render(
        "{% for tag in tags %}{{tag}}",
        &vars(),
        &registry,
        &options(UnknownPolicy::Empty),
    );
    assert_eq!(rendered.errors[0].kind, Kind::Parse);
    assert_eq!(rendered.errors[0].message, "for without endfor");
    assert!(!rendered.errors[0].message.contains("tag in tags"));
}
