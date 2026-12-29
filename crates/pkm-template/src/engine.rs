//! Bridge from the shared `pkm-template` API to the Knap engine. The filters
//! registered here are ours: no regex, no clock, no DOM, no upstream source.

use super::{RenderedTemplate, TemplateError, Vars, file_name_part, format_date, yaml_scalar};
use crate::date::{date_parts, format_parts};
use pkm_knap as knap;
use pkm_knap::{Diagnostic, Kind, Registry, Value};

pub(super) fn registry() -> Registry {
    let mut registry = knap::slice1();
    registry.register("safe_name", |input, _args, _warnings| {
        Some(Value::Str(file_name_part(&input.text())))
    });
    registry.register("date", |input, args, warnings| {
        let format = args
            .first()
            .map_or_else(|| "YYYY-MM-DD".to_owned(), Value::text);
        let text = input.text();
        let rendered = if let Some(input_format) = args.get(1) {
            match (super::parse_date(&text), date_parts(&input_format.text())) {
                (Some(date), Ok(parts)) => format_parts(date, &parts),
                _ => {
                    warnings.push(
                        Diagnostic::new(Kind::InvalidArguments, "not a date", 0, 0)
                            .with_filter("date"),
                    );
                    text.clone()
                }
            }
        } else {
            match format_date(&text, &format) {
                Ok(rendered) => rendered,
                Err(_) => {
                    warnings.push(
                        Diagnostic::new(Kind::InvalidArguments, "not a date", 0, 0)
                            .with_filter("date"),
                    );
                    text.clone()
                }
            }
        };
        Some(Value::Str(rendered))
    });
    registry.register("yaml", |input, args, _warnings| {
        let flow = args.first().is_some_and(|arg| arg.text() == "flow");
        Some(Value::Str(if flow {
            flow_value(input)
        } else {
            block_value(input, 0)
        }))
    });
    registry.register("yaml_property", |input, args, _warnings| {
        let key = args.first().map_or_else(String::new, Value::text);
        let value = block_value(input, 2);
        Some(Value::Str(if value.is_empty() {
            format!("{key}: []")
        } else if value.contains('\n') {
            format!("{key}:\n{value}")
        } else {
            format!("{key}: {value}")
        }))
    });
    registry
}

fn scalar(value: &Value) -> String {
    match value {
        Value::Str(text) => yaml_scalar(text),
        Value::Null => String::new(),
        Value::Bool(boolean) => boolean.to_string(),
        Value::Number(number) => number.clone(),
        Value::Array(_) | Value::Object(_) => String::new(),
    }
}

fn flow_value(value: &Value) -> String {
    match value {
        Value::Array(items) => format!(
            "[{}]",
            items
                .iter()
                .map(|item| match item {
                    Value::Str(_) | Value::Number(_) | Value::Bool(_) => scalar(item),
                    other => flow_value(other),
                })
                .collect::<Vec<_>>()
                .join(",")
        ),
        Value::Object(entries) => format!(
            "{{{}}}",
            entries
                .iter()
                .map(|(key, value)| format!("{key}: {}", flow_value(value)))
                .collect::<Vec<_>>()
                .join(",")
        ),
        other => scalar(other),
    }
}

fn block_value(value: &Value, indent: usize) -> String {
    let padding = " ".repeat(indent);
    match value {
        Value::Array(items) => items
            .iter()
            .map(|item| format!("{padding}- {}", scalar(item)))
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Object(entries) => entries
            .iter()
            .map(|(key, value)| format!("{padding}{key}: {}", scalar(value)))
            .collect::<Vec<_>>()
            .join("\n"),
        other => scalar(other),
    }
}

pub(super) fn minimal_registry() -> Registry {
    Registry::new()
}

pub(super) fn vars_value(vars: &Vars<'_>) -> Value {
    let mut entries = Vec::new();
    let extra = vars.extra_pairs();
    for name in super::VARIABLES.into_iter().chain(super::MORE_VARIABLES) {
        // One that the caller or the type has of its own wins.
        if !extra.iter().any(|(own, _)| *own == name)
            && let Some(value) = vars.get(name)
        {
            entries.push((name.to_owned(), Value::Str(value)));
        }
    }
    for (name, value) in extra {
        entries.push((name.to_owned(), Value::Str(value.to_owned())));
    }
    // `Vars` keeps extras in a BTreeMap, so order is deterministic.
    Value::object(entries)
}

pub(super) fn recognized_vars(vars: &Vars<'_>, recognized: &[&str]) -> Value {
    let all = vars_value(vars);
    match all {
        Value::Object(entries) => Value::object(
            entries
                .into_iter()
                .filter(|(name, _)| recognized.contains(&name.as_str())),
        ),
        other => other,
    }
}

/// Writes a day or the time of `vars` in the format of `{{name:FORMAT}}`.
pub(super) fn formatter<'a>(
    vars: &'a Vars<'a>,
) -> impl Fn(&str, &str, &str) -> Result<String, String> + 'a {
    |name, value, format| vars.formatted(name, value, format)
}

pub(super) fn options<'a>(
    unknown: knap::UnknownPolicy,
    escape: Option<&'a dyn Fn(&str) -> String>,
    formatter: &'a dyn Fn(&str, &str, &str) -> Result<String, String>,
) -> knap::Options<'a> {
    knap::Options {
        unknown,
        legacy_note: true,
        keep_unclosed: true,
        escape,
        date_formatter: Some(formatter),
        limits: knap::Limits::default(),
    }
}

/// The text and the place of the caret.
pub(super) fn with_cursor(
    rendered: knap::RenderResult,
    pattern: &str,
) -> Result<RenderedTemplate, TemplateError> {
    let cursor_byte = rendered.cursor_byte;
    Ok(RenderedTemplate {
        text: result(rendered, pattern)?,
        cursor_byte,
    })
}

/// Maps the first structured diagnostic to our stable host error codes.
pub(super) fn result(result: knap::RenderResult, pattern: &str) -> Result<String, TemplateError> {
    if let Some(error) = result.errors.first() {
        return Err(match error.kind {
            Kind::UnknownVariable => {
                let name = error
                    .message
                    .trim_start_matches("unknown variable {{")
                    .trim_end_matches("}}")
                    .to_owned();
                TemplateError::UnknownVariable(name)
            }
            Kind::Parse => TemplateError::Unclosed(pattern.to_owned()),
            Kind::InvalidFormat => TemplateError::InvalidFormat(error.message.clone()),
            _ => TemplateError::InvalidFormat(error.message.clone()),
        });
    }
    Ok(result.output)
}
