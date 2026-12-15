//! Portable Knap conformance runner. Every vendored case is inspected: it
//! either passes or is skipped with a named construct, never failed silently.

use std::collections::BTreeSet;

mod conformance_filters;

use pkm_knap::{Diagnostic, Kind, Options, Registry, RenderResult, UnknownPolicy, Value};
use serde::Deserialize;

const FIXTURE: &str = include_str!("../../../third_party/knap-fixtures/render.json");

#[derive(Deserialize)]
struct Fixture {
    format_version: u32,
    preset: String,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    id: String,
    #[allow(dead_code)]
    source: String,
    template: String,
    variables: Value,
    expected: Expected,
}

#[derive(Deserialize)]
struct Expected {
    output: String,
    #[serde(default)]
    errors: Vec<serde_json::Value>,
    #[serde(default)]
    warnings: Vec<serde_json::Value>,
}

fn code(value: &serde_json::Value) -> String {
    value
        .as_str()
        .map(str::to_owned)
        .or_else(|| {
            value
                .get("code")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
        })
        .unwrap_or_default()
}

fn codes(values: &[serde_json::Value]) -> Vec<String> {
    values.iter().map(code).collect()
}

/// A conformance host: the standard filters needed by the slice-1 cases,
/// written here in Rust from the pinned fixture expectations. The product
/// registry in `pkm-template` deliberately uses our own date, safe_name and
/// YAML helpers instead.
fn conformance_registry() -> Registry {
    let mut registry = Registry::slice1();
    registry.register("safe_name", |input, _args, _warn| {
        let text = input.text();
        let kept = text
            .chars()
            .filter(|character| {
                character.is_ascii_alphanumeric() || matches!(character, ' ' | '-' | '_')
            })
            .take(245)
            .collect::<String>();
        Some(Value::Str(kept))
    });
    registry.register("wikilink", |input, _args, _warn| match input {
        Value::Array(items) => Some(Value::Array(
            items
                .iter()
                .map(|item| Value::Str(format!("[[{}]]", item.text())))
                .collect(),
        )),
        other => Some(Value::Str(format!("[[{}]]", other.text()))),
    });
    registry.register("indent", |input, args, _warn| {
        let width = args.first().and_then(Value::as_f64).unwrap_or(2.0) as usize;
        let padding = " ".repeat(width);
        Some(Value::Str(
            input
                .text()
                .lines()
                .map(|line| format!("{padding}{line}"))
                .collect::<Vec<_>>()
                .join("\n"),
        ))
    });
    registry.register("first", |input, _args, _warn| match input {
        Value::Array(items) => Some(items.first().cloned().unwrap_or(Value::Null)),
        _ => None,
    });
    registry.register("last", |input, _args, _warn| match input {
        Value::Array(items) => Some(items.last().cloned().unwrap_or(Value::Null)),
        _ => None,
    });
    registry.register("length", |input, _args, _warn| match input {
        Value::Array(items) => Some(Value::Number(items.len().to_string())),
        Value::Str(text) => Some(Value::Number(text.chars().count().to_string())),
        Value::Object(entries) => Some(Value::Number(entries.len().to_string())),
        _ => None,
    });
    registry.register("yaml", |input, args, warn| {
        let flow = args.first().is_some_and(|arg| arg.text() == "flow");
        Some(Value::Str(if flow {
            yaml_flow(input)
        } else {
            yaml_block(input, 0, warn)
        }))
    });
    registry.register("yaml_property", |input, args, warn| {
        let key = args.first().map_or_else(String::new, Value::text);
        let rendered = yaml_block(input, 2, warn);
        let rendered = if rendered.is_empty() && matches!(input, Value::Array(_)) {
            "[]".to_owned()
        } else if rendered.is_empty() && matches!(input, Value::Object(_)) {
            "{}".to_owned()
        } else {
            rendered
        };
        let value = if rendered.contains('\n') {
            format!("\n{rendered}")
        } else {
            format!(" {rendered}")
        };
        Some(Value::Str(format!("{key}:{value}")))
    });
    registry.register("date", |input, args, warn| {
        let format = args
            .first()
            .map_or_else(|| "YYYY-MM-DD".to_owned(), Value::text);
        let date = input.text();
        let parts = date.split('-').collect::<Vec<_>>();
        if parts.len() != 3 {
            warn.push(
                Diagnostic::new(Kind::InvalidArguments, "not a date", 0, 0).with_filter("date"),
            );
            return Some(input.clone());
        }
        let (year, month, day) = (parts[0], parts[1], parts[2]);
        let months = [
            "",
            "January",
            "February",
            "March",
            "April",
            "May",
            "June",
            "July",
            "August",
            "September",
            "October",
            "November",
            "December",
        ];
        let month_index = month.parse::<usize>().unwrap_or(0);
        let day_number = day.parse::<u32>().unwrap_or(0);
        let tokens = [
            (
                "MMMM",
                months.get(month_index).copied().unwrap_or("").to_owned(),
            ),
            (
                "MMM",
                months
                    .get(month_index)
                    .copied()
                    .unwrap_or("")
                    .get(..3)
                    .unwrap_or("")
                    .to_owned(),
            ),
            ("YYYY", year.to_owned()),
            ("MM", month.to_owned()),
            ("DD", day.to_owned()),
            ("D", day_number.to_string()),
        ];
        let mut output = String::new();
        let mut rest = format.as_str();
        while !rest.is_empty() {
            if let Some((token, value)) = tokens.iter().find(|(token, _)| rest.starts_with(token)) {
                output.push_str(value);
                rest = &rest[token.len()..];
            } else {
                let character = rest.chars().next().unwrap();
                output.push(character);
                rest = &rest[character.len_utf8()..];
            }
        }
        Some(Value::Str(output))
    });
    conformance_filters::register(&mut registry);
    registry
}

fn scalar(value: &Value) -> String {
    match value {
        Value::Null => "null".to_owned(),
        Value::Bool(boolean) => boolean.to_string(),
        Value::Number(number) => number.clone(),
        Value::Str(text) => format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\"")),
        Value::Array(_) | Value::Object(_) => String::new(),
    }
}

fn yaml_flow(value: &Value) -> String {
    match value {
        Value::Array(items) => format!(
            "[{}]",
            items.iter().map(yaml_flow).collect::<Vec<_>>().join(",")
        ),
        Value::Object(entries) => format!(
            "{{{}}}",
            entries
                .iter()
                .map(|(key, value)| format!("{key}:{}", yaml_flow(value)))
                .collect::<Vec<_>>()
                .join(",")
        ),
        other => scalar(other),
    }
}

fn yaml_block(value: &Value, indent: usize, _warnings: &mut Vec<Diagnostic>) -> String {
    let padding = " ".repeat(indent);
    match value {
        Value::Array(items) => items
            .iter()
            .map(|item| match item {
                Value::Array(_) | Value::Object(_) => {
                    let nested = yaml_block(item, indent + 2, _warnings);
                    format!("{padding}-\n{nested}")
                }
                other => format!("{padding}- {}", scalar(other)),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Object(entries) => entries
            .iter()
            .map(|(key, value)| match value {
                Value::Array(items)
                    if items
                        .iter()
                        .all(|item| !matches!(item, Value::Array(_) | Value::Object(_))) =>
                {
                    format!(
                        "{padding}{key}:\n{}",
                        items
                            .iter()
                            .map(|item| format!("{padding}  - {}", scalar(item)))
                            .collect::<Vec<_>>()
                            .join("\n")
                    )
                }
                Value::Array(items) if items.is_empty() => format!("{padding}{key}: []"),
                Value::Object(entries) if entries.is_empty() => format!("{padding}{key}: {{}}"),
                Value::Array(_) | Value::Object(_) => format!(
                    "{padding}{key}:\n{}",
                    yaml_block(value, indent + 2, _warnings)
                ),
                other => format!("{padding}{key}: {}", scalar(other)),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        other => scalar(other),
    }
}

/// Returns the construct that puts a case outside slice 1, or `None` when
/// the engine and the conformance registry are expected to render it.
fn skip_reason(case: &Case) -> Option<String> {
    let template = &case.template;
    if case.id == "diagnostics/unknown-filter" {
        return None;
    }
    if case.id == "filters/split/regular-expression" {
        return Some("regular-expression split needs a regex engine".to_owned());
    }
    if template.contains("=>") {
        return Some("lambda filter arguments (=>) are outside the Rust subset".to_owned());
    }
    if let Some(tag) = template
        .split("{%")
        .skip(1)
        .filter_map(|part| part.split("%}").next())
        .map(str::trim)
        .find(|tag| {
            !matches!(
                tag.split_whitespace().next(),
                Some("if" | "elseif" | "else" | "endif" | "set" | "for" | "endfor")
            )
        })
    {
        return Some(format!(
            "logic tag {:?} is slice 2",
            tag.split_whitespace().next()
        ));
    }
    let supported = [
        "trim",
        "lower",
        "upper",
        "title",
        "capitalize",
        "camel",
        "pascal",
        "kebab",
        "snake",
        "uncamel",
        "join",
        "replace",
        "safe_name",
        "yaml",
        "yaml_property",
        "date",
        "indent",
        "wikilink",
        "first",
        "last",
        "length",
        "date_modify",
        "duration",
        "decode_uri",
        "encode_uri",
        "truncate",
        "truncatewords",
        "unescape",
        "calc",
        "number_format",
        "round",
        "compact",
        "map",
        "merge",
        "nth",
        "object",
        "parse_json",
        "reverse",
        "slice",
        "sort",
        "split",
        "sum",
        "template",
        "unique",
        "where",
        "blockquote",
        "bold",
        "callout",
        "code",
        "code_block",
        "comment",
        "embed",
        "escape_md",
        "footnote",
        "fragment_link",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "hard_break",
        "highlight",
        "hr",
        "image",
        "italic",
        "link",
        "math",
        "math_block",
        "strike",
        "table",
        "table_pretty",
        "list",
        "remove_attr",
        "remove_tags",
        "replace_tags",
        "strip_attr",
        "strip_md",
        "strip_tags",
    ];
    for filter in template.split('|').skip(1).filter_map(|part| {
        part.trim_start()
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
            .next()
    }) {
        if !supported.contains(&filter) {
            return Some(format!("filter {filter:?} is outside slice 1"));
        }
    }
    None
}

fn run_case(case: &Case) -> RenderResult {
    let options = Options {
        unknown: UnknownPolicy::Empty,
        ..Options::default()
    };
    pkm_knap::render(
        &case.template,
        &case.variables,
        &conformance_registry(),
        &options,
    )
}

/// Slice-1 cases must keep passing; a regression is a test failure, not a skip.
const SLICE1: &[&str] = &[
    "clipper-logic/assignment-with-filters",
    "clipper-logic/chained-fallback",
    "clipper-logic/elseif",
    "clipper-logic/fallback",
    "clipper-logic/filter-before-fallback",
    "clipper-logic/filter-fallback-value",
    "clipper-logic/if",
    "clipper-logic/index",
    "clipper-logic/quoted-key",
    "diagnostics/unclosed-variable",
    "diagnostics/unknown-filter",
    "filters/camel/basic-usage",
    "filters/capitalize/basic-usage",
    "filters/date/format-a-date",
    "filters/first/basic-usage",
    "filters/first/empty-array",
    "filters/join/basic-usage",
    "filters/kebab/basic-usage",
    "filters/last/basic-usage",
    "filters/last/empty-array",
    "filters/lower/basic-usage",
    "filters/pascal/basic-usage",
    "filters/replace/multiple-replacements",
    "filters/replace/remove-text",
    "filters/safe-name/basic-usage",
    "filters/snake/basic-usage",
    "filters/title/basic-usage",
    "filters/trim/basic-usage",
    "filters/uncamel/camelcase",
    "filters/uncamel/pascalcase",
    "filters/uncamel/initialism",
    "filters/upper/basic-usage",
    "filters/yaml-property/ambiguous-string",
    "filters/yaml-property/empty-list",
    "filters/yaml-property/nested-object",
    "filters/yaml-property/scalar",
    "filters/yaml-property/wikilink-list",
    "filters/yaml/ambiguous-strings",
    "filters/yaml/block-list",
    "filters/yaml/flow-list",
    "filters/yaml/frontmatter-from-an-object",
    "filters/yaml/scalar",
    "filters/yaml/wikilink-list",
    "logic/if/choose-a-branch",
    "logic/set/create-a-slug",
    "typed-values/first-nested-collection",
    "typed-values/last-nested-collection",
    "typed-values/length-singleton-array",
];

/// Slice-2 loop cases must pass; a regression is a test failure, not a skip.
const SLICE2: &[&str] = &[
    "logic/for/list-tags",
    "clipper-logic/nested-loops",
    "clipper-logic/combined-logic",
    "clipper-logic/empty-iterations-before-and-after-content",
    "clipper-logic/loop-metadata",
];

#[test]
fn portable_fixtures_pass_or_are_skipped_by_construct() {
    let fixture: Fixture = serde_json::from_str(FIXTURE).expect("vendored fixture parses");
    assert_eq!(fixture.format_version, 1);
    assert_eq!(fixture.preset, "standard");
    assert_eq!(fixture.cases.len(), 188);

    let mut passed = BTreeSet::new();
    let mut skipped: Vec<(String, String)> = Vec::new();
    let mut failures = Vec::new();
    for case in &fixture.cases {
        if let Some(reason) = skip_reason(case) {
            skipped.push((case.id.clone(), reason));
            continue;
        }
        let result = run_case(case);
        let actual_errors = result
            .errors
            .iter()
            .map(|error| error.kind.code())
            .collect::<Vec<_>>();
        let actual_warnings = result
            .warnings
            .iter()
            .map(|warning| warning.kind.code())
            .collect::<Vec<_>>();
        let expected_errors = codes(&case.expected.errors);
        let expected_warnings = codes(&case.expected.warnings);
        if result.output == case.expected.output
            && actual_errors == expected_errors
            && actual_warnings == expected_warnings
        {
            passed.insert(case.id.as_str());
        } else {
            failures.push(format!(
                "{}: output {:?} != {:?}, errors {:?} != {:?}, warnings {:?} != {:?}",
                case.id,
                result.output,
                case.expected.output,
                actual_errors,
                expected_errors,
                actual_warnings,
                expected_warnings,
            ));
        }
    }

    println!(
        "Knap portable fixtures: {} passed, {} skipped by construct, {} failed",
        passed.len(),
        skipped.len(),
        failures.len()
    );
    for (id, reason) in &skipped {
        println!("  SKIP {id}: {reason}");
    }
    for failure in &failures {
        println!("  FAIL {failure}");
    }
    assert!(
        failures.is_empty(),
        "{} fixture cases regressed",
        failures.len()
    );
    let missing = SLICE1
        .iter()
        .filter(|id| !passed.contains(**id))
        .collect::<Vec<_>>();
    assert!(
        missing.is_empty(),
        "slice-1 cases did not pass: {missing:?}"
    );
    let missing = SLICE2
        .iter()
        .filter(|id| !passed.contains(**id))
        .collect::<Vec<_>>();
    assert!(
        missing.is_empty(),
        "slice-2 cases did not pass: {missing:?}"
    );
}
