//! Shared template variables, safe file names, and YAML text.
//!
//! One engine for every place a pattern such as `{{year}}` or `{{title}}`
//! fills a path, a property value, or a note template: typed creates
//! (`pkm-profile`), object types (`pkm-objects`), and, later, daily notes.
//! Unknown variables are errors; a pattern with `{{` never passes silently.

use std::collections::BTreeMap;

pub use crate::date::{
    DateFormatError, DatePart, date_parts, format_date, format_parts, parse_date, parse_parts,
};
use serde::{Deserialize, Serialize};

mod date;

/// The variables every pattern may use.
pub const VARIABLES: [&str; 8] = [
    "title", "type", "date", "year", "month", "day", "time", "datetime",
];

/// The local date and time the pattern is rendered at; the caller converts
/// from its clock and time zone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct LocalTime {
    pub year: u16,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
}

/// A property value: text, or a list of texts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Value {
    Text(String),
    List(Vec<String>),
}

/// A variable that is not built in.
#[derive(Debug, PartialEq, Eq)]
pub enum TemplateError {
    /// A pattern names a variable that does not exist (`{{yaer}}`).
    UnknownVariable(String),
    /// A pattern has `{{` without a matching `}}`.
    Unclosed(String),
    /// An extra variable is not a usable name, or shadows a built-in.
    InvalidVariableName(String),
    /// A `{{date:FMT}}` format that moment-style text cannot render.
    InvalidFormat(String),
}

impl TemplateError {
    /// The stable error code hosts report.
    pub fn code(&self) -> &'static str {
        "invalid_template"
    }
}

impl std::fmt::Display for TemplateError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownVariable(name) => write!(
                formatter,
                "unknown variable {{{{{name}}}}}; use one of {}",
                VARIABLES.join(", ")
            ),
            Self::Unclosed(pattern) => write!(formatter, "{pattern:?} has {{{{ without }}}}"),
            Self::InvalidVariableName(name) => write!(
                formatter,
                "{name:?} is not a variable name, or it is built in"
            ),
            Self::InvalidFormat(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for TemplateError {}

/// The values a pattern is rendered with: the title, the type, the local
/// time, and any extra variables the caller passed.
#[derive(Clone, Debug)]
pub struct Vars<'a> {
    title: &'a str,
    kind: &'a str,
    now: LocalTime,
    time: Option<&'a str>,
    extra: BTreeMap<&'a str, &'a str>,
}

impl<'a> Vars<'a> {
    pub fn new(title: &'a str, kind: &'a str, now: LocalTime) -> Self {
        Self {
            title,
            kind,
            now,
            time: None,
            extra: BTreeMap::new(),
        }
    }

    /// `{{time}}` as the caller spells it (`14:05`), instead of the
    /// file-name form (`14.05`) built from the local time.
    pub fn with_time(mut self, time: &'a str) -> Self {
        self.time = Some(time);
        self
    }

    /// The local date as `YYYY-MM-DD`.
    pub fn date(&self) -> String {
        let LocalTime {
            year, month, day, ..
        } = self.now;
        format!("{year:04}-{month:02}-{day:02}")
    }

    /// Adds caller variables. Names are letters, digits, and `_`; a built-in
    /// name cannot be replaced.
    pub fn with_extra(
        mut self,
        extra: &'a BTreeMap<String, String>,
    ) -> Result<Self, TemplateError> {
        for (name, value) in extra {
            if VARIABLES.contains(&name.as_str())
                || name.is_empty()
                || !name
                    .chars()
                    .all(|character| character.is_ascii_alphanumeric() || character == '_')
            {
                return Err(TemplateError::InvalidVariableName(name.clone()));
            }
            self.extra.insert(name, value);
        }
        Ok(self)
    }

    /// The variable's value, or `None` when it does not exist.
    pub fn get(&self, name: &str) -> Option<String> {
        let LocalTime {
            year,
            month,
            day,
            hour,
            minute,
        } = self.now;
        Some(match name {
            "title" => self.title.to_owned(),
            "type" => self.kind.to_owned(),
            "date" => format!("{year:04}-{month:02}-{day:02}"),
            "year" => format!("{year:04}"),
            "month" => format!("{month:02}"),
            "day" => format!("{day:02}"),
            "time" => self
                .time
                .map_or_else(|| format!("{hour:02}.{minute:02}"), str::to_owned),
            "datetime" => format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}"),
            other => return self.extra.get(other).map(|value| (*value).to_owned()),
        })
    }
}

/// Replaces `{{name}}` (spaces inside allowed) with `escape(value)`.
pub fn render(
    pattern: &str,
    vars: &Vars<'_>,
    escape: impl Fn(&str) -> String,
) -> Result<String, TemplateError> {
    let mut output = String::with_capacity(pattern.len());
    let mut rest = pattern;
    while let Some(start) = rest.find("{{") {
        output.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let end = after
            .find("}}")
            .ok_or_else(|| TemplateError::Unclosed(pattern.into()))?;
        let name = after[..end].trim();
        let value = vars
            .get(name)
            .ok_or_else(|| TemplateError::UnknownVariable(name.into()))?;
        output.push_str(&escape(&value));
        rest = &after[end + 2..];
    }
    output.push_str(rest);
    Ok(output)
}

/// Like [`render`], for templates that keep unknown variables as written and
/// accept `{{date:FMT}}`: only `recognized` names render, and an unclosed
/// `{{` is left as text. The daily-note template uses this, so a template
/// written for Obsidian's core plugin still shows an unknown `{{weather}}`
/// instead of failing.
pub fn render_keeping_unknown(
    pattern: &str,
    vars: &Vars<'_>,
    recognized: &[&str],
    escape: impl Fn(&str) -> String,
) -> Result<String, TemplateError> {
    let mut output = String::with_capacity(pattern.len());
    let mut rest = pattern;
    while let Some(start) = rest.find("{{") {
        output.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            output.push_str(&rest[start..]);
            return Ok(output);
        };
        let inner = &after[..end];
        let name = inner.trim();
        let known = recognized.contains(&"date");
        if name == "date" && known {
            output.push_str(&escape(&vars.date()));
        } else if let Some(format) = name.strip_prefix("date:") {
            if format.is_empty() || !known {
                output.push_str("{{");
                output.push_str(inner);
                output.push_str("}}");
            } else {
                let value = format_date(&vars.date(), format)
                    .map_err(|error| TemplateError::InvalidFormat(error.to_string()))?;
                output.push_str(&escape(&value));
            }
        } else if recognized.contains(&name) {
            match vars.get(name) {
                Some(value) => output.push_str(&escape(&value)),
                None => {
                    output.push_str("{{");
                    output.push_str(inner);
                    output.push_str("}}");
                }
            }
        } else {
            output.push_str("{{");
            output.push_str(inner);
            output.push_str("}}");
        }
        rest = &after[end + 2..];
    }
    output.push_str(rest);
    Ok(output)
}

/// A rendered note template: its text (cursor markers removed) and the
/// byte offset of the first `{{cursor}}` in that text, when one was written.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RenderedTemplate {
    pub text: String,
    /// Byte offset in `text` of the first `{{cursor}}`; later markers are
    /// removed without moving it.
    pub cursor_byte: Option<usize>,
}

/// Renders a plain note template (new-from-template and insert-template):
/// every built-in variable, `{{date:FORMAT}}`, and `{{cursor}}` (removed,
/// its position kept — the first marker wins). Unknown variables stay as
/// written, as Obsidian-core daily templates require; an unsupported date
/// format is `invalid_template`.
pub fn render_note_template(
    pattern: &str,
    vars: &Vars<'_>,
) -> Result<RenderedTemplate, TemplateError> {
    let mut output = String::with_capacity(pattern.len());
    let mut cursor_byte = None;
    let mut rest = pattern;
    while let Some(start) = rest.find("{{") {
        output.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            // An unclosed `{{` stays as text, as in daily templates.
            output.push_str(&rest[start..]);
            return Ok(RenderedTemplate {
                text: output,
                cursor_byte,
            });
        };
        let inner = &after[..end];
        let name = inner.trim();
        if name == "cursor" {
            if cursor_byte.is_none() {
                cursor_byte = Some(output.len());
            }
        } else if let Some(format) = name.strip_prefix("date:") {
            if format.is_empty() {
                output.push_str("{{");
                output.push_str(inner);
                output.push_str("}}");
            } else {
                let value = format_date(&vars.date(), format)
                    .map_err(|error| TemplateError::InvalidFormat(error.to_string()))?;
                output.push_str(&value);
            }
        } else {
            match vars.get(name) {
                Some(value) => output.push_str(&value),
                None => {
                    output.push_str("{{");
                    output.push_str(inner);
                    output.push_str("}}");
                }
            }
        }
        rest = &after[end + 2..];
    }
    output.push_str(rest);
    Ok(RenderedTemplate {
        text: output,
        cursor_byte,
    })
}

/// `text` made safe as one path segment on Linux, Windows, Android, and in
/// browser storage: no separators or characters Windows refuses, no control
/// characters, no leading dot (hidden files), no trailing dots or spaces,
/// not a reserved device name, and at most 120 bytes.
pub fn file_name_part(text: &str) -> String {
    let mut name: String = text
        .chars()
        .map(|character| match character {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            '#' | '^' | '[' | ']' => ' ',
            character if character.is_control() => ' ',
            character => character,
        })
        .collect();
    name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = name
        .trim_start_matches(['.', ' '])
        .trim_end_matches(['.', ' ']);
    let mut name = trimmed.to_owned();
    if name.len() > 120 {
        let mut end = 120;
        while !name.is_char_boundary(end) {
            end -= 1;
        }
        name.truncate(end);
        name = name.trim_end_matches(['.', ' ']).to_owned();
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit());
    if reserved {
        name.insert(0, '_');
    }
    name
}

/// `key` written as a YAML key, quoted when it is not a plain name.
pub fn yaml_key(key: &str) -> String {
    if !key.is_empty()
        && key
            .chars()
            .all(|character| character.is_alphanumeric() || matches!(character, '_' | '-'))
    {
        key.to_owned()
    } else {
        serde_json::to_string(key).expect("a string serializes")
    }
}

/// Plain when YAML reads it back as the same text (or as the date it
/// spells, which Obsidian shows as a date), double-quoted otherwise.
pub fn yaml_scalar(value: &str) -> String {
    let lower = value.to_ascii_lowercase();
    let keyword = matches!(
        lower.as_str(),
        "true" | "false" | "yes" | "no" | "on" | "off" | "null" | "~" | "y" | "n"
    );
    let number = value.parse::<f64>().is_ok() && !is_date(value);
    let plain = !keyword
        && !number
        && value
            .chars()
            .next()
            .is_some_and(|first| first.is_alphanumeric())
        && !value.ends_with(' ')
        && !value.contains(": ")
        && !value.contains(" #")
        && value
            .chars()
            .all(|character| character.is_alphanumeric() || " _-./:,()'".contains(character));
    if plain {
        value.to_owned()
    } else {
        serde_json::to_string(value).expect("a string serializes")
    }
}

fn is_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
}
