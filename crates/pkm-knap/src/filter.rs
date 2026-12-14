//! Host-owned filter registry. The engine registers nothing implicitly: a
//! template can only call a filter the host has chosen to expose.

use std::collections::BTreeMap;

use crate::error::Diagnostic;
use crate::value::Value;

pub type FilterFn = dyn Fn(&Value, &[Value], &mut Vec<Diagnostic>) -> Option<Value>;

#[derive(Default)]
pub struct Registry {
    filters: BTreeMap<String, Box<FilterFn>>,
}

impl Registry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(
        &mut self,
        name: impl Into<String>,
        filter: impl Fn(&Value, &[Value], &mut Vec<Diagnostic>) -> Option<Value> + 'static,
    ) {
        self.filters.insert(name.into(), Box::new(filter));
    }

    pub fn get(&self, name: &str) -> Option<&FilterFn> {
        self.filters.get(name).map(Box::as_ref)
    }

    /// The text/collection filters shared by every host. No regex, no clock,
    /// no HTML: those need a reviewed host decision.
    pub fn slice1() -> Self {
        let mut registry = Self::new();
        registry.register("trim", |input, _args, _warn| {
            Some(Value::Str(input.text().trim().to_owned()))
        });
        registry.register("lower", |input, _args, _warn| {
            Some(Value::Str(input.text().to_lowercase()))
        });
        registry.register("upper", |input, _args, _warn| {
            Some(Value::Str(input.text().to_uppercase()))
        });
        registry.register("capitalize", |input, _args, _warn| {
            let text = input.text().to_lowercase();
            let mut chars = text.chars();
            Some(Value::Str(match chars.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                None => text,
            }))
        });
        registry.register("title", |input, _args, _warn| {
            Some(Value::Str(
                words(&input.text())
                    .iter()
                    .map(|word| {
                        let mut chars = word.chars();
                        match chars.next() {
                            Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                            None => String::new(),
                        }
                    })
                    .collect::<Vec<_>>()
                    .join(" "),
            ))
        });
        registry.register("camel", |input, _args, _warn| {
            let words = words(&input.text());
            let mut output = String::new();
            for (index, word) in words.iter().enumerate() {
                let mut chars = word.chars();
                if index == 0 {
                    output.push_str(&chars.as_str().to_lowercase());
                } else if let Some(first) = chars.next() {
                    output.push_str(&first.to_uppercase().to_string());
                    output.push_str(&chars.as_str().to_lowercase());
                }
            }
            Some(Value::Str(output))
        });
        registry.register("pascal", |input, _args, _warn| {
            let words = words(&input.text());
            let mut output = String::new();
            for word in words {
                let mut chars = word.chars();
                if let Some(first) = chars.next() {
                    output.push_str(&first.to_uppercase().to_string());
                    output.push_str(&chars.as_str().to_lowercase());
                }
            }
            Some(Value::Str(output))
        });
        for (name, separator) in [("kebab", "-"), ("snake", "_")] {
            registry.register(name, move |input, _args, _warn| {
                Some(Value::Str(
                    words(&input.text())
                        .iter()
                        .map(|word| word.to_lowercase())
                        .collect::<Vec<_>>()
                        .join(separator),
                ))
            });
        }
        registry.register("uncamel", |input, _args, _warn| {
            Some(Value::Str(
                split_camel(&input.text())
                    .iter()
                    .map(|word| word.to_lowercase())
                    .collect::<Vec<_>>()
                    .join(" "),
            ))
        });
        registry.register("join", |input, args, warn| {
            let separator = args.first().map_or(String::new(), Value::text);
            let items = match input {
                Value::Array(items) => items.as_slice(),
                Value::Null => &[][..],
                other => {
                    warn.push(Diagnostic::new(
                        crate::error::Kind::InvalidArguments,
                        "join needs a list",
                        0,
                        0,
                    ));
                    return Some(other.clone());
                }
            };
            Some(Value::Str(
                items
                    .iter()
                    .map(Value::text)
                    .collect::<Vec<_>>()
                    .join(&separator),
            ))
        });
        registry.register("replace", |input, args, warn| {
            let text = input.text();
            let mut output = text.clone();
            let mut flat = Vec::new();
            for arg in args {
                match arg {
                    Value::Array(pair) if pair.len() == 2 => flat.extend(pair.iter().cloned()),
                    other => flat.push(other.clone()),
                }
            }
            for pair in flat.chunks(2) {
                if pair.len() < 2 {
                    continue;
                }
                let from = pair[0].text();
                let to = pair[1].text();
                if from.starts_with('/') {
                    // Regex support needs a reviewed decision; stay literal.
                    warn.push(
                        Diagnostic::new(
                            crate::error::Kind::InvalidArguments,
                            "replace is literal-only",
                            0,
                            0,
                        )
                        .with_filter("replace"),
                    );
                    continue;
                }
                if !from.is_empty() {
                    output = output.replace(&from, &to);
                }
            }
            Some(Value::Str(output))
        });
        registry
    }
}

/// Splits on whitespace, punctuation and case boundaries, keeping acronym
/// words together (`myHTMLParser` -> ["my", "HTML", "Parser"]).
pub fn words(text: &str) -> Vec<String> {
    split_camel(text)
        .into_iter()
        .flat_map(|part| {
            part.split(|character: char| !character.is_alphanumeric())
                .filter(|word| !word.is_empty())
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
        .collect()
}

fn split_camel(text: &str) -> Vec<String> {
    let chars = text.chars().collect::<Vec<_>>();
    let mut parts = Vec::new();
    let mut start = 0;
    for index in 1..chars.len() {
        let previous = chars[index - 1];
        let current = chars[index];
        let next = chars.get(index + 1).copied();
        let boundary = (previous.is_lowercase() && current.is_uppercase())
            || (current.is_uppercase()
                && next.is_some_and(char::is_lowercase)
                && previous.is_uppercase());
        if boundary {
            parts.push(chars[start..index].iter().collect());
            start = index;
        }
    }
    if start < chars.len() {
        parts.push(chars[start..].iter().collect());
    }
    parts
}

pub fn arg_text(args: &[Value], index: usize, default: &str) -> String {
    args.get(index)
        .map_or_else(|| default.to_owned(), Value::text)
}
