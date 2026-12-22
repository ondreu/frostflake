//! Bases: tables and lists of notes by their properties, evaluated the same
//! way everywhere (desktop, web through WebAssembly, MCP, later Android).
//!
//! A base is a vault file in Obsidian's `.base` shape (YAML): `filters`,
//! `formulas`, `properties` (display names), and `views`, each view with its
//! own `type`, `name`, `filters`, `order` (the columns), `sort`, `groupBy`,
//! and `limit`. Filters are expressions in Obsidian's expression language
//! (`status == "done"`, `file.hasTag("work")`, `file.mtime > now() - "1
//! week"`), or `and`, `or`, and `not` lists of them. Unknown fields are kept
//! by the file; parts this evaluator does not support are reported by name
//! and never guessed, so a base shows them as unsupported instead of wrong.
//!
//! There is no I/O and no clock here: the caller passes the notes and the
//! local wall-clock time.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value as Json};
use yaml_rust2::{Yaml, YamlLoader};

use crate::bases_edit::yaml_scalar;
pub use crate::bases_edit::{BasePatch, FilterEdit, GroupEdit, ViewEdit, ViewOp, plan_view_edit};
use crate::metadata;

/// A note as a base sees it: its file facts and its text.
#[derive(Debug, Clone, Deserialize)]
pub struct NoteInput {
    pub path: String,
    #[serde(default)]
    pub size: u64,
    /// Modification and creation time, milliseconds since the Unix epoch in
    /// local wall-clock time.
    #[serde(default)]
    pub mtime_ms: Option<i64>,
    #[serde(default)]
    pub ctime_ms: Option<i64>,
    pub text: String,
}

/// A note whose derived data (properties, tags, link targets) is already
/// parsed and cached: the evaluator borrows it instead of re-parsing the
/// note text per query. The vault fills this from its stamp-keyed parse
/// cache; the JSON path parses `text` once per request as before.
pub struct CachedNote<'a> {
    pub path: &'a str,
    pub size: u64,
    pub mtime_ms: Option<i64>,
    pub ctime_ms: Option<i64>,
    pub properties: &'a Map<String, Json>,
    pub tags: &'a [String],
    pub links: &'a [String],
    /// The targets of `![[embeds]]`, which `links` holds too.
    pub embeds: &'a [String],
}

/// Parsed data kept alive for one JSON query of [`RowRef::from_inputs`].
/// Vectors are pre-sized by the caller so their buffers never move while
/// rows borrow from them.
#[derive(Default)]
struct ParsedRows {
    properties: Vec<Map<String, Json>>,
    tags: Vec<Vec<String>>,
    links: Vec<Vec<String>>,
    embeds: Vec<Vec<String>>,
}

impl ParsedRows {
    fn with_capacity(notes: usize) -> Self {
        Self {
            properties: Vec::with_capacity(notes),
            tags: Vec::with_capacity(notes),
            links: Vec::with_capacity(notes),
            embeds: Vec::with_capacity(notes),
        }
    }
}

/// One row as the evaluator reads it: borrowed cached data when the caller
/// has it, owned parsed data on the JSON path. `path` is always borrowed
/// from the caller's storage, which outlives the query.
#[derive(Debug, Clone)]
pub struct RowRef<'a> {
    pub path: &'a str,
    pub size: u64,
    pub mtime: Option<i64>,
    pub ctime: Option<i64>,
    pub properties: &'a Map<String, Json>,
    pub tags: &'a [String],
    pub links: &'a [String],
    /// The targets of `![[embeds]]`, which `links` holds too.
    pub embeds: &'a [String],
}

impl<'a> RowRef<'a> {
    pub fn from_cached(note: &CachedNote<'a>) -> Self {
        Self {
            path: note.path,
            size: note.size,
            mtime: note.mtime_ms,
            ctime: note.ctime_ms,
            properties: note.properties,
            tags: note.tags,
            links: note.links,
            embeds: note.embeds,
        }
    }

    /// Parses one note from its text (the JSON path): frontmatter properties,
    /// tags, and link targets, exactly as the evaluator always read them,
    /// appended to `owned`. Returns the index of the new entry.
    fn parse_into(note: &NoteInput, owned: &mut ParsedRows) -> usize {
        let markdown = Path::new(&note.path)
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("md"));
        let text = if markdown { note.text.as_str() } else { "" };
        let properties = match metadata::frontmatter(text) {
            Some(metadata::Frontmatter {
                value: Some(Json::Object(object)),
                ..
            }) => object,
            _ => Map::new(),
        };
        owned.properties.push(properties);
        owned.tags.push(metadata::tags(text));
        let links = metadata::links(text);
        owned.embeds.push(
            links
                .iter()
                .filter(|link| link.kind == metadata::LinkKind::Embed)
                .map(|link| link.target.clone())
                .collect(),
        );
        owned
            .links
            .push(links.into_iter().map(|link| link.target).collect());
        owned.properties.len() - 1
    }

    /// Builds the rows of a JSON query: parses every note into `owned`
    /// first (two phases, so no mutable borrow overlaps the rows), then
    /// borrows the parsed data by index. `owned` is pre-sized by the
    /// caller, so its buffers never move while rows borrow from them.
    fn from_inputs<'b>(notes: &'b [NoteInput], owned: &'b mut ParsedRows) -> Vec<RowRef<'b>> {
        for note in notes {
            Self::parse_into(note, owned);
        }
        notes
            .iter()
            .enumerate()
            .map(|(index, note)| RowRef {
                path: &note.path,
                size: note.size,
                mtime: note.mtime_ms,
                ctime: note.ctime_ms,
                properties: &owned.properties[index],
                tags: &owned.tags[index],
                links: &owned.links[index],
                embeds: &owned.embeds[index],
            })
            .collect()
    }

    fn name(&self) -> &str {
        self.path.rsplit('/').next().unwrap_or(self.path)
    }

    fn basename(&self) -> &str {
        let name = self.name();
        name.rsplit_once('.').map_or(name, |(stem, _)| stem)
    }

    fn folder(&self) -> &str {
        self.path.rsplit_once('/').map_or("", |(folder, _)| folder)
    }

    fn ext(&self) -> &str {
        self.name().rsplit_once('.').map_or("", |(_, ext)| ext)
    }

    /// Whether a link target written in a note names this note.
    fn is_named_by(&self, target: &str) -> bool {
        let target = target.trim().trim_end_matches(".md");
        let path = self.path.trim_end_matches(".md");
        if target.eq_ignore_ascii_case(path) || target.eq_ignore_ascii_case(self.basename()) {
            return true;
        }
        // An alias names the note too.
        let alias = |value: &Json| {
            value
                .as_str()
                .is_some_and(|alias| alias.trim().eq_ignore_ascii_case(target))
        };
        ["aliases", "alias"]
            .iter()
            .filter_map(|key| self.properties.get(*key))
            .any(|value| match value {
                Json::Array(items) => items.iter().any(alias),
                other => alias(other),
            })
    }
}

// ---------------------------------------------------------------------------
// Values

/// A typed value. Dates are milliseconds since the epoch, local wall clock.
#[derive(Debug, Clone, PartialEq)]
enum Value {
    Null,
    Bool(bool),
    Number(f64),
    Text(String),
    Date {
        ms: i64,
        time: bool,
    },
    List(Vec<Value>),
    Object(Map<String, Json>),
    /// A file of the vault, by path.
    File(String),
    /// A regular expression literal.
    Pattern {
        source: String,
        flags: String,
    },
}

/// The file a link names: `[[target#heading|text]]` or a plain path.
fn link_target(text: &str) -> &str {
    let text = text.trim();
    let inner = text
        .strip_prefix('!')
        .unwrap_or(text)
        .strip_prefix("[[")
        .and_then(|rest| rest.strip_suffix("]]"))
        .unwrap_or(text);
    inner.split(['|', '#']).next().unwrap_or(inner).trim()
}

fn is_wikilink(text: &str) -> bool {
    let text = text.trim();
    text.starts_with("[[") && text.ends_with("]]")
}

fn stem(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.strip_suffix(".md").unwrap_or(name)
}

/// Whether a link's target names the file at `path`, by path or by name.
fn names_path(target: &str, path: &str) -> bool {
    let target = target.trim_end_matches(".md").to_lowercase();
    let path = path.trim_end_matches(".md").to_lowercase();
    target == path || (!target.contains('/') && target == stem(&path))
}

fn regex(source: &str, flags: &str) -> Result<regex_lite::Regex, String> {
    regex_lite::RegexBuilder::new(source)
        .case_insensitive(flags.contains('i'))
        .multi_line(flags.contains('m'))
        .dot_matches_new_line(flags.contains('s'))
        .build()
        .map_err(|_| format!("/{source}/ is not a supported pattern"))
}

fn title_case(text: &str) -> String {
    let mut start = true;
    text.chars()
        .flat_map(|c| {
            let first = start && c.is_alphanumeric();
            start = c.is_whitespace() || (start && !first);
            if first {
                c.to_uppercase().collect::<Vec<_>>()
            } else {
                c.to_lowercase().collect()
            }
        })
        .collect()
}

/// "3 days ago", "in 2 hours": the distance of a date from now.
fn relative(ms: i64, now: i64) -> String {
    let distance = (now - ms).abs();
    let (amount, unit) = [
        (365 * DAY_MS, "year"),
        (30 * DAY_MS, "month"),
        (DAY_MS, "day"),
        (3_600_000, "hour"),
        (60_000, "minute"),
    ]
    .into_iter()
    .find(|(step, _)| distance >= *step)
    .map_or((0, ""), |(step, unit)| (distance / step, unit));
    if amount == 0 {
        return "just now".into();
    }
    let plural = if amount == 1 { "" } else { "s" };
    if ms <= now {
        format!("{amount} {unit}{plural} ago")
    } else {
        format!("in {amount} {unit}{plural}")
    }
}

/// The text of an HTML snippet: a value never becomes markup in the app.
fn html_text(html: &str) -> String {
    let mut out = String::new();
    let mut tag = false;
    for c in html.chars() {
        match c {
            '<' => tag = true,
            '>' if tag => tag = false,
            _ if !tag => out.push(c),
            _ => {}
        }
    }
    out.trim().to_owned()
}

impl Value {
    fn from_json(json: &Json) -> Self {
        match json {
            Json::Null => Self::Null,
            Json::Bool(value) => Self::Bool(*value),
            Json::Number(number) => Self::Number(number.as_f64().unwrap_or(f64::NAN)),
            Json::String(text) => parse_date(text).unwrap_or_else(|| Self::Text(text.clone())),
            Json::Array(items) => Self::List(items.iter().map(Self::from_json).collect()),
            Json::Object(object) => Self::Object(object.clone()),
        }
    }

    fn to_json(&self) -> Json {
        match self {
            Self::Null => Json::Null,
            Self::Bool(value) => Json::Bool(*value),
            Self::Number(number) => number_json(*number),
            Self::Text(text) => Json::String(text.clone()),
            Self::Date { ms, time } => Json::String(format_date(*ms, *time)),
            Self::List(items) => Json::Array(items.iter().map(Self::to_json).collect()),
            Self::Object(object) => Json::Object(object.clone()),
            Self::File(path) => Json::String(format!("[[{path}|{}]]", stem(path))),
            Self::Pattern { .. } => Json::String(self.text()),
        }
    }

    fn truthy(&self) -> bool {
        match self {
            Self::Null => false,
            Self::Bool(value) => *value,
            Self::Number(number) => *number != 0.0 && !number.is_nan(),
            Self::Text(text) => !text.is_empty(),
            Self::Date { .. } => true,
            Self::List(items) => !items.is_empty(),
            Self::Object(object) => !object.is_empty(),
            Self::File(_) | Self::Pattern { .. } => true,
        }
    }

    fn is_empty(&self) -> bool {
        match self {
            Self::Null => true,
            Self::Text(text) => text.is_empty(),
            Self::List(items) => items.is_empty(),
            Self::Object(object) => object.is_empty(),
            _ => false,
        }
    }

    /// Text for display, grouping, and string methods.
    fn text(&self) -> String {
        match self {
            Self::Null => String::new(),
            Self::Bool(value) => value.to_string(),
            Self::Number(number) => number_json(*number).to_string(),
            Self::Text(text) => text.clone(),
            Self::Date { ms, time } => format_date(*ms, *time),
            Self::List(items) => items.iter().map(Self::text).collect::<Vec<_>>().join(", "),
            Self::Object(object) => Json::Object(object.clone()).to_string(),
            Self::File(path) => path.clone(),
            Self::Pattern { source, flags } => format!("/{source}/{flags}"),
        }
    }
}

fn number_json(number: f64) -> Json {
    if number.fract() == 0.0 && number.abs() < 9e15 {
        Json::Number(Number::from(number as i64))
    } else {
        Number::from_f64(number).map_or(Json::Null, Json::Number)
    }
}

/// Equality as a filter sees it: a date equals the same date written as
/// text; numbers compare by value.
fn equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Date { ms: a, .. }, Value::Date { ms: b, .. }) => a == b,
        (Value::Text(text), date @ Value::Date { .. })
        | (date @ Value::Date { .. }, Value::Text(text)) => {
            parse_date(text).is_some_and(|parsed| equal(&parsed, date))
        }
        (Value::List(a), Value::List(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(x, y)| equal(x, y))
        }
        (Value::File(path), Value::Text(text)) | (Value::Text(text), Value::File(path)) => {
            names_path(link_target(text), path)
        }
        (Value::Text(a), Value::Text(b)) => {
            a == b
                || (is_wikilink(a)
                    && is_wikilink(b)
                    && link_target(a).eq_ignore_ascii_case(link_target(b)))
        }
        _ => left == right,
    }
}

/// Ordering for comparisons and sorting; None when the types do not compare.
fn compare(left: &Value, right: &Value) -> Option<Ordering> {
    match (left, right) {
        (Value::Number(a), Value::Number(b)) => a.partial_cmp(b),
        (Value::Date { ms: a, .. }, Value::Date { ms: b, .. }) => Some(a.cmp(b)),
        (Value::Text(text), date @ Value::Date { .. }) => compare(&parse_date(text)?, date),
        (date @ Value::Date { .. }, Value::Text(text)) => compare(date, &parse_date(text)?),
        (Value::Text(a), Value::Text(b)) => Some(
            a.to_lowercase()
                .cmp(&b.to_lowercase())
                .then_with(|| a.cmp(b)),
        ),
        (Value::Bool(a), Value::Bool(b)) => Some(a.cmp(b)),
        _ => None,
    }
}

/// The sort order of a column: typed, empty values last, then by text.
fn sort_order(left: &Value, right: &Value) -> Ordering {
    match (left.is_empty(), right.is_empty()) {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        _ => compare(left, right).unwrap_or_else(|| {
            let rank = |value: &Value| match value {
                Value::Bool(_) => 0,
                Value::Number(_) => 1,
                Value::Date { .. } => 2,
                Value::Text(_) => 3,
                _ => 4,
            };
            rank(left)
                .cmp(&rank(right))
                .then_with(|| left.text().cmp(&right.text()))
        }),
    }
}

// ---------------------------------------------------------------------------
// Dates (proleptic Gregorian, no time zones: the caller's wall clock)

const DAY_MS: i64 = 86_400_000;

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let yoe = year - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(month <= 2), month, day)
}

fn days_in_month(year: i64, month: i64) -> i64 {
    let next = if month == 12 {
        days_from_civil(year + 1, 1, 1)
    } else {
        days_from_civil(year, month + 1, 1)
    };
    next - days_from_civil(year, month, 1)
}

/// `YYYY-MM-DD`, optionally with `THH:MM[:SS]` (or a space instead of `T`).
fn parse_date(text: &str) -> Option<Value> {
    let text = text.trim();
    let bytes = text.as_bytes();
    let digits = |range: std::ops::Range<usize>| -> Option<i64> {
        let part = text.get(range)?;
        part.bytes()
            .all(|byte| byte.is_ascii_digit())
            .then(|| part.parse().ok())?
    };
    if text.len() < 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let (year, month, day) = (digits(0..4)?, digits(5..7)?, digits(8..10)?);
    if !(1..=12).contains(&month) || day < 1 || day > days_in_month(year, month) {
        return None;
    }
    let mut ms = days_from_civil(year, month, day) * DAY_MS;
    if text.len() == 10 {
        return Some(Value::Date { ms, time: false });
    }
    if !matches!(bytes[10], b'T' | b' ') || text.len() < 16 || bytes[13] != b':' {
        return None;
    }
    let (hour, minute) = (digits(11..13)?, digits(14..16)?);
    let mut second = 0;
    let mut rest = &text[16..];
    if let Some(after) = rest.strip_prefix(':') {
        second = digits(17..19)?;
        rest = &after[2.min(after.len())..];
    }
    // Fractions and an offset are accepted and ignored: the wall clock counts.
    let rest = rest.trim_start_matches(|c: char| c == '.' || c.is_ascii_digit());
    if !(rest.is_empty()
        || rest == "Z"
        || (rest.len() == 6 && (rest.starts_with('+') || rest.starts_with('-'))))
    {
        return None;
    }
    if hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    ms += ((hour * 60 + minute) * 60 + second) * 1000;
    Some(Value::Date { ms, time: true })
}

fn format_date(ms: i64, time: bool) -> String {
    let days = ms.div_euclid(DAY_MS);
    let (year, month, day) = civil_from_days(days);
    if !time {
        return format!("{year:04}-{month:02}-{day:02}");
    }
    let seconds = ms.rem_euclid(DAY_MS) / 1000;
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}",
        seconds / 3600,
        seconds / 60 % 60,
        seconds % 60
    )
}

const WEEKDAYS: [&str; 7] = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
];

const MONTHS: [&str; 12] = [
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

/// Formats a date with Moment.js-style tokens: `YYYY`, `YY`, `MM`, `M`, `DD`,
/// `D`, `HH`, `H`, `mm`, `ss`, `ddd`, `dddd`, `MMM`, and `MMMM` (English
/// names). Text in `[brackets]` is copied without the brackets, and any other
/// character is copied as it is. A date without a time has midnight fields.
fn format_pattern(ms: i64, time: bool, pattern: &str) -> String {
    let days = ms.div_euclid(DAY_MS);
    let (year, month, day) = civil_from_days(days);
    // 1970-01-01 was a Thursday; Monday is index 0.
    let weekday = WEEKDAYS[(days + 3).rem_euclid(7) as usize];
    let seconds = if time {
        ms.rem_euclid(DAY_MS) / 1000
    } else {
        0
    };
    let (hour, minute, second) = (seconds / 3600, seconds / 60 % 60, seconds % 60);
    let month_name = MONTHS[(month - 1) as usize];
    let mut out = String::new();
    let mut rest = pattern;
    while let Some(ch) = rest.chars().next() {
        if let Some(bracketed) = rest.strip_prefix('[')
            && let Some(end) = bracketed.find(']')
            && !bracketed[..end].contains('[')
        {
            out.push_str(&bracketed[..end]);
            rest = &bracketed[end + 1..];
            continue;
        }
        // Longest tokens first, so MMMM is not read as MM and M.
        const TOKENS: [&str; 14] = [
            "YYYY", "YY", "MMMM", "MMM", "MM", "M", "DD", "D", "dddd", "ddd", "HH", "H", "mm", "ss",
        ];
        match TOKENS.iter().find(|token| rest.starts_with(**token)) {
            Some(token) => {
                out.push_str(&match *token {
                    "YYYY" => format!("{year:04}"),
                    "YY" => format!("{:02}", year.rem_euclid(100)),
                    "MMMM" => month_name.to_owned(),
                    "MMM" => month_name[..3].to_owned(),
                    "MM" => format!("{month:02}"),
                    "M" => month.to_string(),
                    "DD" => format!("{day:02}"),
                    "D" => day.to_string(),
                    "dddd" => weekday.to_owned(),
                    "ddd" => weekday[..3].to_owned(),
                    "HH" => format!("{hour:02}"),
                    "H" => hour.to_string(),
                    "mm" => format!("{minute:02}"),
                    _ => format!("{second:02}"),
                });
                rest = &rest[token.len()..];
            }
            None => {
                out.push(ch);
                rest = &rest[ch.len_utf8()..];
            }
        }
    }
    out
}

/// A number with `digits` decimals, rounding half away from zero, as in
/// JavaScript's toFixed but on the exact binary value, so 1.005 (stored just
/// below one half) rounds down and 2.345 (stored just above) rounds up.
fn to_fixed(number: f64, digits: usize) -> String {
    if !number.is_finite() {
        return format!("{number:.digits$}");
    }
    // Every finite f64 has a decimal expansion of at most 1074 digits, so
    // this expansion is exact.
    let exact = format!("{:.1100}", number.abs());
    let (whole, fraction) = exact.split_once('.').unwrap_or((exact.as_str(), ""));
    let mut kept: Vec<u8> = whole.bytes().chain(fraction.bytes().take(digits)).collect();
    let mut whole_len = whole.len();
    if fraction
        .as_bytes()
        .get(digits)
        .is_some_and(|next| *next >= b'5')
    {
        let mut carry = true;
        for byte in kept.iter_mut().rev() {
            if *byte == b'9' {
                *byte = b'0';
            } else {
                *byte += 1;
                carry = false;
                break;
            }
        }
        if carry {
            kept.insert(0, b'1');
            whole_len += 1;
        }
    }
    let mut out = String::new();
    if number < 0.0 {
        out.push('-');
    }
    for (index, byte) in kept.iter().enumerate() {
        if index == whole_len && digits > 0 {
            out.push('.');
        }
        out.push(char::from(*byte));
    }
    out
}

/// The parts of a duration such as `"1 week"`, `"3d"`, `"-2M"`, or
/// `"1y 2M 3d"`: each an amount and a unit, months for calendar units and
/// milliseconds for fixed ones.
fn duration_parts(duration: &str) -> Option<Vec<(i64, Option<i64>)>> {
    let mut parts = Vec::new();
    let mut rest = duration.trim();
    while !rest.is_empty() {
        let digits = rest
            .find(|c: char| !(c.is_ascii_digit() || c == '-' || c == '+'))
            .unwrap_or(rest.len());
        let amount: i64 = rest[..digits].parse().ok()?;
        let after = rest[digits..].trim_start();
        let letters = after
            .find(|c: char| !c.is_ascii_alphabetic())
            .unwrap_or(after.len());
        let unit = &after[..letters];
        let step = match unit {
            "s" | "sec" | "second" | "seconds" => Some(1000),
            "m" | "min" | "minute" | "minutes" => Some(60_000),
            "h" | "hour" | "hours" => Some(3_600_000),
            "d" | "day" | "days" => Some(DAY_MS),
            "w" | "week" | "weeks" => Some(7 * DAY_MS),
            "M" | "month" | "months" => None,
            "y" | "year" | "years" => {
                parts.push((amount.checked_mul(12)?, None));
                rest = after[letters..].trim_start_matches([' ', ',']);
                continue;
            }
            _ => return None,
        };
        parts.push((amount, step));
        rest = after[letters..].trim_start_matches([' ', ',']);
    }
    (!parts.is_empty()).then_some(parts)
}

/// A duration's length in milliseconds, with a month as 30 days.
fn duration_ms(duration: &str) -> Option<i64> {
    duration_parts(duration)?
        .into_iter()
        .try_fold(0i64, |total, (amount, step)| {
            total.checked_add(amount.checked_mul(step.unwrap_or(30 * DAY_MS))?)
        })
}

/// Adds a duration (see [`duration_parts`]) to a date: calendar units
/// first, keeping the day within the month, then fixed ones.
fn add_duration(ms: i64, time: bool, duration: &str, sign: i64) -> Option<Value> {
    let parts = duration_parts(duration)?;
    let months: i64 = parts
        .iter()
        .filter(|(_, step)| step.is_none())
        .map(|(amount, _)| amount * sign)
        .sum();
    let mut ms = ms;
    if months != 0 {
        let (year, month, day) = civil_from_days(ms.div_euclid(DAY_MS));
        let index = year * 12 + (month - 1) + months;
        let (year, month) = (index.div_euclid(12), index.rem_euclid(12) + 1);
        let day = day.min(days_in_month(year, month));
        ms = days_from_civil(year, month, day) * DAY_MS + ms.rem_euclid(DAY_MS);
    }
    let mut time = time;
    for (amount, step) in parts {
        if let Some(step) = step {
            ms = ms.checked_add((amount * sign).checked_mul(step)?)?;
            time |= step < DAY_MS;
        }
    }
    Some(Value::Date { ms, time })
}

/// The start and end of `slice(start, end)` over `len` items; negative
/// positions count from the end.
fn slice_range(len: usize, start: &Value, end: &Value) -> (usize, usize) {
    let at = |value: &Value, default: usize| match value {
        Value::Number(number) if *number < 0.0 => len.saturating_sub((-number) as usize),
        Value::Number(number) => (*number as usize).min(len),
        _ => default,
    };
    let start = at(start, 0);
    (start, at(end, len).max(start))
}

/// A digit count argument, such as `round(2)`: 0 to `max`. Anything that is
/// not a finite number counts as 0, and larger numbers are clamped to `max`.
fn digits(value: &Value, max: i32) -> i32 {
    match value {
        Value::Number(number) if number.is_finite() => number.clamp(0.0, f64::from(max)) as i32,
        _ => 0,
    }
}

// ---------------------------------------------------------------------------
// Expressions

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Text(String),
    Number(f64),
    Name(String),
    Op(&'static str),
    Pattern { source: String, flags: String },
}

const OPERATORS: &[&str] = &[
    "==", "!=", "<=", ">=", "&&", "||", "<", ">", "!", "+", "-", "*", "/", "%", "(", ")", "[", "]",
    ",", ".",
];

fn tokenize(source: &str) -> Result<Vec<Token>, String> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = source.chars().collect();
    let mut index = 0;
    while index < chars.len() {
        let c = chars[index];
        if c.is_whitespace() {
            index += 1;
        } else if c == '"' || c == '\'' {
            let mut text = String::new();
            index += 1;
            loop {
                let Some(&next) = chars.get(index) else {
                    return Err("a text value is not closed".into());
                };
                index += 1;
                match next {
                    '\\' => {
                        let escaped = chars.get(index).copied().unwrap_or('\\');
                        index += 1;
                        text.push(match escaped {
                            'n' => '\n',
                            't' => '\t',
                            other => other,
                        });
                    }
                    _ if next == c => break,
                    _ => text.push(next),
                }
            }
            tokens.push(Token::Text(text));
        } else if c == '/'
            && matches!(tokens.last(), None | Some(Token::Op(_)))
            && !matches!(tokens.last(), Some(Token::Op(")" | "]")))
        {
            // After a value `/` divides; anywhere else it opens a pattern.
            let mut pattern = String::new();
            let mut class = false;
            index += 1;
            loop {
                let Some(&next) = chars.get(index) else {
                    return Err("a pattern is not closed".into());
                };
                index += 1;
                match next {
                    '\\' => {
                        let escaped = chars.get(index).copied().unwrap_or('\\');
                        index += 1;
                        if escaped != '/' {
                            pattern.push('\\');
                        }
                        pattern.push(escaped);
                        continue;
                    }
                    '[' => class = true,
                    ']' => class = false,
                    '/' if !class => break,
                    _ => {}
                }
                pattern.push(next);
            }
            let start = index;
            while chars.get(index).is_some_and(char::is_ascii_alphabetic) {
                index += 1;
            }
            tokens.push(Token::Pattern {
                source: pattern,
                flags: chars[start..index].iter().collect(),
            });
        } else if c.is_ascii_digit() {
            let start = index;
            while index < chars.len() && (chars[index].is_ascii_digit() || chars[index] == '.') {
                index += 1;
            }
            let text: String = chars[start..index].iter().collect();
            tokens.push(Token::Number(
                text.parse()
                    .map_err(|_| format!("{text} is not a number"))?,
            ));
        } else if c.is_alphabetic() || c == '_' {
            let start = index;
            while index < chars.len() && (chars[index].is_alphanumeric() || chars[index] == '_') {
                index += 1;
            }
            tokens.push(Token::Name(chars[start..index].iter().collect()));
        } else {
            let rest: String = chars[index..chars.len().min(index + 2)].iter().collect();
            let op = OPERATORS
                .iter()
                .find(|op| rest.starts_with(**op))
                .ok_or_else(|| format!("unexpected {c:?}"))?;
            tokens.push(Token::Op(op));
            index += op.chars().count();
        }
    }
    Ok(tokens)
}

#[derive(Debug, Clone, PartialEq)]
enum Expr {
    Literal(Value),
    Name(String),
    Member(Box<Expr>, String),
    Index(Box<Expr>, Box<Expr>),
    Call(Box<Expr>, Vec<Expr>),
    Unary(&'static str, Box<Expr>),
    Binary(&'static str, Box<Expr>, Box<Expr>),
    List(Vec<Expr>),
}

struct Parser {
    tokens: Vec<Token>,
    at: usize,
}

impl Parser {
    fn parse(source: &str) -> Result<Expr, String> {
        let mut parser = Self {
            tokens: tokenize(source)?,
            at: 0,
        };
        let expr = parser.binary(0)?;
        if parser.at != parser.tokens.len() {
            return Err(format!("unexpected {:?}", parser.tokens[parser.at]));
        }
        Ok(expr)
    }

    fn peek_op(&self) -> Option<&'static str> {
        match self.tokens.get(self.at) {
            Some(Token::Op(op)) => Some(op),
            _ => None,
        }
    }

    fn eat(&mut self, op: &str) -> bool {
        if self.peek_op() == Some(op) {
            self.at += 1;
            true
        } else {
            false
        }
    }

    fn expect(&mut self, op: &str) -> Result<(), String> {
        if self.eat(op) {
            Ok(())
        } else {
            Err(format!("expected {op}"))
        }
    }

    fn binary(&mut self, level: usize) -> Result<Expr, String> {
        const LEVELS: &[&[&str]] = &[
            &["||"],
            &["&&"],
            &["==", "!="],
            &["<", "<=", ">", ">="],
            &["+", "-"],
            &["*", "/", "%"],
        ];
        if level == LEVELS.len() {
            return self.unary();
        }
        let mut left = self.binary(level + 1)?;
        while let Some(op) = self.peek_op().filter(|op| LEVELS[level].contains(op)) {
            self.at += 1;
            let right = self.binary(level + 1)?;
            left = Expr::Binary(op, Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    fn unary(&mut self) -> Result<Expr, String> {
        if self.eat("!") {
            return Ok(Expr::Unary("!", Box::new(self.unary()?)));
        }
        if self.eat("-") {
            return Ok(Expr::Unary("-", Box::new(self.unary()?)));
        }
        self.postfix()
    }

    fn postfix(&mut self) -> Result<Expr, String> {
        let mut expr = self.primary()?;
        loop {
            if self.eat(".") {
                match self.tokens.get(self.at).cloned() {
                    Some(Token::Name(name)) => {
                        self.at += 1;
                        expr = Expr::Member(Box::new(expr), name);
                    }
                    _ => return Err("expected a name after .".into()),
                }
            } else if self.eat("(") {
                let args = self.items(")")?;
                expr = Expr::Call(Box::new(expr), args);
            } else if self.eat("[") {
                let index = self.binary(0)?;
                self.expect("]")?;
                expr = Expr::Index(Box::new(expr), Box::new(index));
            } else {
                return Ok(expr);
            }
        }
    }

    fn items(&mut self, close: &str) -> Result<Vec<Expr>, String> {
        let mut items = Vec::new();
        if self.eat(close) {
            return Ok(items);
        }
        loop {
            items.push(self.binary(0)?);
            if self.eat(close) {
                return Ok(items);
            }
            self.expect(",")?;
        }
    }

    fn primary(&mut self) -> Result<Expr, String> {
        let token = self
            .tokens
            .get(self.at)
            .cloned()
            .ok_or("the expression ends early")?;
        self.at += 1;
        Ok(match token {
            Token::Text(text) => Expr::Literal(Value::Text(text)),
            Token::Number(number) => Expr::Literal(Value::Number(number)),
            Token::Pattern { source, flags } => Expr::Literal(Value::Pattern { source, flags }),
            Token::Name(name) => match name.as_str() {
                "true" => Expr::Literal(Value::Bool(true)),
                "false" => Expr::Literal(Value::Bool(false)),
                "null" => Expr::Literal(Value::Null),
                _ => Expr::Name(name),
            },
            Token::Op("(") => {
                let inner = self.binary(0)?;
                self.expect(")")?;
                inner
            }
            Token::Op("[") => Expr::List(self.items("]")?),
            Token::Op(op) => return Err(format!("unexpected {op}")),
        })
    }
}

/// What an expression is evaluated against.
struct Scope<'a> {
    row: &'a RowRef<'a>,
    rows: &'a [RowRef<'a>],
    /// The base file, which `this` refers to; `None` without a base file.
    this: Option<&'a RowRef<'a>>,
    formulas: &'a BTreeMap<String, String>,
    now_ms: i64,
    depth: usize,
    /// The implicit `value`, `index`, and `acc` inside a list method's
    /// argument; `None` outside those arguments.
    lambda: Option<Lambda<'a>>,
    /// `values` in a summary formula; `None` everywhere else.
    values: Option<&'a [Value]>,
}

/// The implicit variables of one evaluation of a list method's argument.
#[derive(Clone, Copy)]
struct Lambda<'a> {
    value: &'a Value,
    index: usize,
    /// Only `reduce` binds `acc`; elsewhere `acc` stays a property.
    acc: Option<&'a Value>,
}

type Eval = Result<Value, String>;

impl Scope<'_> {
    fn eval(&self, expr: &Expr) -> Eval {
        match expr {
            Expr::Literal(value) => Ok(value.clone()),
            Expr::List(items) => Ok(Value::List(
                items
                    .iter()
                    .map(|item| self.eval(item))
                    .collect::<Result<_, _>>()?,
            )),
            Expr::Name(name) => match (name.as_str(), self.lambda) {
                ("value", Some(lambda)) => Ok(lambda.value.clone()),
                ("index", Some(lambda)) => Ok(Value::Number(lambda.index as f64)),
                ("acc", Some(Lambda { acc: Some(acc), .. })) => Ok(acc.clone()),
                // Without a base file, `this` is null, as in the automatic view.
                ("this", _) => Ok(self.this_file()),
                ("file", _) => Ok(Value::File(self.row.path.to_owned())),
                // A summary formula reads the column's values.
                ("values", None) if self.values.is_some() => {
                    Ok(Value::List(self.values.unwrap_or_default().to_vec()))
                }
                ("note" | "formula", _) => {
                    Err(format!("{name} needs a property, as in {name}.name"))
                }
                _ => Ok(self.property(name)),
            },
            Expr::Member(target, name) => self.member(target, name),
            Expr::Index(target, index) => {
                let key = self.eval(index)?;
                match (target.as_ref(), &key) {
                    (Expr::Name(scope), Value::Text(key)) if scope == "note" => {
                        Ok(self.property(key))
                    }
                    (Expr::Name(scope), Value::Text(key)) if scope == "formula" => {
                        self.formula(key)
                    }
                    _ => match (self.eval(target)?, key) {
                        (Value::List(items), Value::Number(index)) => {
                            Ok(items.get(index as usize).cloned().unwrap_or(Value::Null))
                        }
                        (Value::Object(object), Value::Text(key)) => {
                            Ok(object.get(&key).map_or(Value::Null, Value::from_json))
                        }
                        _ => Ok(Value::Null),
                    },
                }
            }
            Expr::Call(callee, args) => self.call(callee, args),
            Expr::Unary(op, inner) => {
                let value = self.eval(inner)?;
                Ok(match *op {
                    "!" => Value::Bool(!value.truthy()),
                    _ => match value {
                        Value::Number(number) => Value::Number(-number),
                        _ => Value::Null,
                    },
                })
            }
            Expr::Binary(op, left, right) => self.binary(op, left, right),
        }
    }

    fn property(&self, name: &str) -> Value {
        self.row
            .properties
            .get(name)
            .map_or(Value::Null, Value::from_json)
    }

    fn formula(&self, name: &str) -> Eval {
        let source = self
            .formulas
            .get(name)
            .ok_or_else(|| format!("there is no formula {name}"))?;
        if self.depth > 16 {
            return Err(format!("formula {name} refers to itself"));
        }
        let expr = Parser::parse(source)?;
        // A formula is its own expression: it does not see a list method's
        // implicit variables, even when it is named inside one.
        Scope {
            depth: self.depth + 1,
            lambda: None,
            ..*self
        }
        .eval(&expr)
    }

    /// Evaluates a list method's argument for one element, with `value` and
    /// `index` (and `acc` for reduce) bound. A missing argument is null.
    fn element(
        &self,
        expr: Option<&Expr>,
        value: &Value,
        index: usize,
        acc: Option<&Value>,
    ) -> Eval {
        let Some(expr) = expr else {
            return Ok(Value::Null);
        };
        Scope {
            lambda: Some(Lambda { value, index, acc }),
            ..*self
        }
        .eval(expr)
    }

    /// `filter`, `map`, and `reduce`. The argument is not evaluated until a
    /// list receiver asks for it, once per element.
    fn list_method(&self, method: &str, receiver: &Value, args: &[Expr]) -> Eval {
        let expr = args.first();
        match receiver {
            Value::List(items) => match method {
                "filter" => {
                    let mut kept = Vec::new();
                    for (index, item) in items.iter().enumerate() {
                        if self.element(expr, item, index, None)?.truthy() {
                            kept.push(item.clone());
                        }
                    }
                    Ok(Value::List(kept))
                }
                "map" => items
                    .iter()
                    .enumerate()
                    .map(|(index, item)| self.element(expr, item, index, None))
                    .collect::<Result<_, _>>()
                    .map(Value::List),
                _ => {
                    let mut acc = match args.get(1) {
                        Some(initial) => self.eval(initial)?,
                        None => Value::Null,
                    };
                    for (index, item) in items.iter().enumerate() {
                        acc = self.element(expr, item, index, Some(&acc))?;
                    }
                    Ok(acc)
                }
            },
            // Like the other list methods: a missing value gives null.
            Value::Null => Ok(Value::Null),
            _ => Err(format!("{method}() is not supported on this value")),
        }
    }

    fn member(&self, target: &Expr, name: &str) -> Eval {
        if let Expr::Name(scope) = target {
            match scope.as_str() {
                "note" => return Ok(self.property(name)),
                "formula" => return self.formula(name),
                "this" => return self.this_property(name),
                "file" => return self.file_field(name),
                _ => {}
            }
        }
        // this.file.<field> is the base file's file facts.
        let is_this_file = matches!(
            target,
            Expr::Member(inner, field)
                if field == "file" && matches!(inner.as_ref(), Expr::Name(scope) if scope == "this")
        );
        if is_this_file {
            return match self.this {
                Some(row) => self.file_field_of(row, name),
                None => Ok(Value::Null),
            };
        }
        let value = self.eval(target)?;
        Ok(match (name, &value) {
            ("length", Value::Text(text)) => Value::Number(text.chars().count() as f64),
            ("length", Value::List(items)) => Value::Number(items.len() as f64),
            ("year", Value::Date { ms, .. }) => {
                Value::Number(civil_from_days(ms.div_euclid(DAY_MS)).0 as f64)
            }
            ("month", Value::Date { ms, .. }) => {
                Value::Number(civil_from_days(ms.div_euclid(DAY_MS)).1 as f64)
            }
            ("day", Value::Date { ms, .. }) => {
                Value::Number(civil_from_days(ms.div_euclid(DAY_MS)).2 as f64)
            }
            ("hour" | "minute" | "second" | "millisecond", Value::Date { ms, .. }) => {
                let ms = ms.rem_euclid(DAY_MS);
                Value::Number(match name {
                    "hour" => ms / 3_600_000,
                    "minute" => ms / 60_000 % 60,
                    "second" => ms / 1000 % 60,
                    _ => ms % 1000,
                } as f64)
            }
            (_, Value::File(_)) => match self.find_file(&value) {
                Some(row) => self.file_field_of(row, name)?,
                None => Value::Null,
            },
            (_, Value::Object(object)) => object.get(name).map_or(Value::Null, Value::from_json),
            // A missing property has no fields; that is empty, not an error.
            (_, Value::Null) => Value::Null,
            _ => return Err(format!("{name} is not supported on this value")),
        })
    }

    /// `this.<name>`: a property of the note the base is embedded in, or
    /// `this.file`. A base file itself has no properties, so null.
    fn this_property(&self, name: &str) -> Eval {
        Ok(match name {
            "file" => self.this_file(),
            _ => self
                .this
                .and_then(|row| row.properties.get(name))
                .map_or(Value::Null, Value::from_json),
        })
    }

    fn this_file(&self) -> Value {
        self.this
            .map_or(Value::Null, |row| Value::File(row.path.to_owned()))
    }

    /// The vault file a path, link, or file value names.
    fn find_file(&self, value: &Value) -> Option<&RowRef<'_>> {
        let text = value.text();
        let target = link_target(&text);
        if target.is_empty() {
            return None;
        }
        self.rows
            .iter()
            .find(|row| row.path == target)
            .or_else(|| self.rows.iter().find(|row| row.is_named_by(target)))
    }

    /// `hasTag`, `inFolder`, `hasLink`, `hasProperty` and `asLink` of a file.
    fn file_method(&self, row: &RowRef, method: &str, args: &[Value]) -> Eval {
        let texts = || args.iter().map(Value::text);
        Ok(Value::Bool(match method {
            "hasTag" => texts().any(|wanted| {
                let wanted = metadata::normalize_tag(&wanted);
                row.tags
                    .iter()
                    .any(|tag| metadata::tag_matches(tag, &wanted, metadata::TagMatch::Descendants))
            }),
            // Null (for example `this.file.folder` without a base file) is
            // no folder, so it matches nothing; only an explicit empty
            // string is the vault root.
            "inFolder" => args.iter().any(|value| match value {
                Value::Null => false,
                value => {
                    let text = value.text();
                    let folder = text.trim_matches('/');
                    folder.is_empty()
                        || row.folder() == folder
                        || row.folder().starts_with(&format!("{folder}/"))
                }
            }),
            "hasLink" => texts().any(|target| {
                let target = link_target(&target).trim_end_matches(".md");
                !target.is_empty()
                    && row.links.iter().any(|link| {
                        let link = link.trim_end_matches(".md");
                        link.eq_ignore_ascii_case(target)
                            || link.rsplit('/').next().is_some_and(|name| {
                                target
                                    .rsplit('/')
                                    .next()
                                    .is_some_and(|wanted| name.eq_ignore_ascii_case(wanted))
                            })
                    })
            }),
            "hasProperty" => texts().any(|name| row.properties.contains_key(&name)),
            "asLink" => {
                let shown = args
                    .first()
                    .map_or_else(|| stem(row.path).to_owned(), Value::text);
                return Ok(Value::Text(format!("[[{}|{shown}]]", row.path)));
            }
            _ => return Err(format!("file.{method}() is not supported")),
        }))
    }

    fn file_field(&self, name: &str) -> Eval {
        self.file_field_of(self.row, name)
    }

    /// A file fact of `row`, with backlinks read from every row.
    fn file_field_of(&self, row: &RowRef, name: &str) -> Eval {
        let text = |value: &str| Value::Text(value.to_owned());
        let date = |ms: Option<i64>| ms.map_or(Value::Null, |ms| Value::Date { ms, time: true });
        Ok(match name {
            "name" => text(row.name()),
            "basename" => text(row.basename()),
            "path" => text(row.path),
            "folder" => text(row.folder()),
            "ext" => text(row.ext()),
            "size" => Value::Number(row.size as f64),
            "mtime" => date(row.mtime),
            "ctime" => date(row.ctime),
            "tags" => Value::List(row.tags.iter().map(|tag| text(tag)).collect()),
            "file" => Value::File(row.path.to_owned()),
            "embeds" => Value::List(row.embeds.iter().map(|link| text(link)).collect()),
            "links" => Value::List(row.links.iter().map(|link| text(link)).collect()),
            "backlinks" => Value::List(
                self.rows
                    .iter()
                    .filter(|other| other.links.iter().any(|link| row.is_named_by(link)))
                    .map(|other| text(other.path))
                    .collect(),
            ),
            "properties" => Value::Object(row.properties.clone()),
            _ => return Err(format!("file.{name} is not supported")),
        })
    }

    fn call(&self, callee: &Expr, args: &[Expr]) -> Eval {
        let values =
            || -> Result<Vec<Value>, String> { args.iter().map(|arg| self.eval(arg)).collect() };
        match callee {
            Expr::Name(function) if function == "if" => {
                // Only the branch taken is evaluated, as in Obsidian.
                let condition = match args.first() {
                    Some(arg) => self.eval(arg)?,
                    None => Value::Null,
                };
                let branch = if condition.truthy() { 1 } else { 2 };
                args.get(branch)
                    .map_or(Ok(Value::Null), |arg| self.eval(arg))
            }
            Expr::Name(function) => {
                let args = values()?;
                let first = args.first().cloned().unwrap_or(Value::Null);
                match function.as_str() {
                    "now" => Ok(Value::Date {
                        ms: self.now_ms,
                        time: true,
                    }),
                    "today" => Ok(Value::Date {
                        ms: self.now_ms.div_euclid(DAY_MS) * DAY_MS,
                        time: false,
                    }),
                    "date" => Ok(match first {
                        Value::Text(text) => parse_date(&text).unwrap_or(Value::Null),
                        date @ Value::Date { .. } => date,
                        _ => Value::Null,
                    }),
                    "min" | "max" => {
                        let numbers: Vec<f64> = args
                            .iter()
                            .filter_map(|arg| match arg {
                                Value::Number(number) => Some(*number),
                                _ => None,
                            })
                            .collect();
                        Ok(numbers
                            .into_iter()
                            .reduce(|a, b| {
                                if function == "min" {
                                    a.min(b)
                                } else {
                                    a.max(b)
                                }
                            })
                            .map_or(Value::Null, Value::Number))
                    }
                    "duration" => Ok(match first {
                        Value::Text(text) => {
                            duration_ms(&text).map_or(Value::Null, |ms| Value::Number(ms as f64))
                        }
                        _ => Value::Null,
                    }),
                    "list" => Ok(match first {
                        list @ Value::List(_) => list,
                        Value::Null => Value::List(Vec::new()),
                        other => Value::List(vec![other]),
                    }),
                    "number" => Ok(match first {
                        Value::Number(number) => Value::Number(number),
                        Value::Bool(value) => Value::Number(f64::from(u8::from(value))),
                        Value::Date { ms, .. } => Value::Number(ms as f64),
                        Value::Text(text) => text.trim().parse().map_or(Value::Null, Value::Number),
                        _ => Value::Null,
                    }),
                    "file" => Ok(self
                        .find_file(&first)
                        .map_or(Value::Null, |row| Value::File(row.path.to_owned()))),
                    "link" => {
                        let text = first.text();
                        let shown = args.get(1).map(Value::text);
                        let target = link_target(&text);
                        Ok(Value::Text(if text.is_empty() {
                            return Ok(Value::Null);
                        } else if target.contains("://") {
                            shown.map_or(text.clone(), |shown| format!("[{shown}]({text})"))
                        } else {
                            let shown = shown.unwrap_or_else(|| stem(target).to_owned());
                            if shown == target {
                                format!("[[{target}]]")
                            } else {
                                format!("[[{target}|{shown}]]")
                            }
                        }))
                    }
                    "image" => {
                        let text = first.text();
                        Ok(match link_target(&text) {
                            "" => Value::Null,
                            url if url.contains("://") => Value::Text(format!("![]({url})")),
                            path => Value::Text(format!("![[{path}]]")),
                        })
                    }
                    "html" => Ok(Value::Text(html_text(&first.text()))),
                    "icon" => Ok(Value::Text(first.text())),
                    "escapeHTML" => Ok(Value::Text(
                        first
                            .text()
                            .replace('&', "&amp;")
                            .replace('<', "&lt;")
                            .replace('>', "&gt;")
                            .replace('"', "&quot;")
                            .replace('\'', "&#39;"),
                    )),
                    // New on every query; the row's path keeps rows apart.
                    "random" => {
                        let seed = self
                            .row
                            .path
                            .bytes()
                            .fold(self.now_ms as u64 ^ 0xcbf2_9ce4_8422_2325, |hash, byte| {
                                (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
                            });
                        let mixed = (seed ^ (seed >> 31)).wrapping_mul(0x9e37_79b9_7f4a_7c15);
                        Ok(Value::Number((mixed >> 11) as f64 / (1u64 << 53) as f64))
                    }
                    _ => Err(format!("{function}() is not supported")),
                }
            }
            Expr::Member(target, method) => {
                let value = self.eval(target)?;
                if matches!(method.as_str(), "filter" | "map" | "reduce") {
                    return self.list_method(method, &value, args);
                }
                let args = values()?;
                let arg = |index: usize| args.get(index).cloned().unwrap_or(Value::Null);
                if let Value::File(path) = &value
                    && !matches!(
                        method.as_str(),
                        "isEmpty" | "isTruthy" | "toString" | "isType"
                    )
                {
                    if path == self.row.path {
                        return self.file_method(self.row, method, &args);
                    }
                    return match self.rows.iter().find(|row| row.path == path) {
                        Some(row) => self.file_method(row, method, &args),
                        None => Ok(Value::Null),
                    };
                }
                Ok(match (method.as_str(), &value) {
                    ("isEmpty", _) => Value::Bool(value.is_empty()),
                    ("isTruthy", _) => Value::Bool(value.truthy()),
                    ("toString", _) => Value::Text(value.text()),
                    ("isType", _) => {
                        let kind = match &value {
                            Value::Null => "null",
                            Value::Bool(_) => "boolean",
                            Value::Number(_) => "number",
                            Value::Text(text) if is_wikilink(text) => "link",
                            Value::Text(_) => "string",
                            Value::Date { .. } => "date",
                            Value::List(_) => "list",
                            Value::Object(_) => "object",
                            Value::File(_) => "file",
                            Value::Pattern { .. } => "regexp",
                        };
                        let wanted = arg(0).text();
                        Value::Bool(wanted == kind || (kind == "link" && wanted == "string"))
                    }
                    ("keys", Value::Object(object)) => {
                        Value::List(object.keys().cloned().map(Value::Text).collect())
                    }
                    ("values", Value::Object(object)) => {
                        Value::List(object.values().map(Value::from_json).collect())
                    }
                    ("matches", Value::Pattern { source, flags }) => {
                        Value::Bool(regex(source, flags)?.is_match(&arg(0).text()))
                    }
                    ("asFile", Value::Text(_)) => self
                        .find_file(&value)
                        .map_or(Value::Null, |row| Value::File(row.path.to_owned())),
                    ("linksTo", Value::Text(_)) => match self.find_file(&value) {
                        Some(row) => self.file_method(row, "hasLink", &args)?,
                        None => Value::Bool(false),
                    },
                    ("containsAll", Value::Text(text)) => {
                        Value::Bool(args.iter().all(|wanted| text.contains(&wanted.text())))
                    }
                    ("containsAny", Value::Text(text)) => {
                        Value::Bool(args.iter().any(|wanted| text.contains(&wanted.text())))
                    }
                    ("repeat", Value::Text(text)) => {
                        let count = digits(&arg(0), 10_000) as usize;
                        if text.len().saturating_mul(count) > 1 << 20 {
                            return Err("repeat() makes a text that is too long".into());
                        }
                        Value::Text(text.repeat(count))
                    }
                    ("reverse", Value::Text(text)) => Value::Text(text.chars().rev().collect()),
                    ("title", Value::Text(text)) => Value::Text(title_case(text)),
                    ("time", Value::Date { ms, .. }) => {
                        Value::Text(format_date(*ms, true)[11..].to_owned())
                    }
                    ("relative", Value::Date { ms, .. }) => Value::Text(relative(*ms, self.now_ms)),
                    ("mean" | "sum", Value::List(items)) => {
                        let numbers = numbers(items);
                        let sum: f64 = numbers.iter().sum();
                        match (method.as_str(), numbers.len()) {
                            ("sum", _) => Value::Number(sum),
                            (_, 0) => Value::Null,
                            (_, count) => Value::Number(sum / count as f64),
                        }
                    }
                    ("contains", Value::List(items)) => {
                        Value::Bool(items.iter().any(|item| equal(item, &arg(0))))
                    }
                    ("containsAll", Value::List(items)) => Value::Bool(
                        args.iter()
                            .all(|wanted| items.iter().any(|item| equal(item, wanted))),
                    ),
                    ("containsAny", Value::List(items)) => Value::Bool(
                        args.iter()
                            .any(|wanted| items.iter().any(|item| equal(item, wanted))),
                    ),
                    ("join", Value::List(items)) => Value::Text(
                        items
                            .iter()
                            .map(Value::text)
                            .collect::<Vec<_>>()
                            .join(&arg(0).text()),
                    ),
                    ("contains", Value::Text(text)) => Value::Bool(text.contains(&arg(0).text())),
                    ("startsWith", Value::Text(text)) => {
                        Value::Bool(text.starts_with(&arg(0).text()))
                    }
                    ("endsWith", Value::Text(text)) => Value::Bool(text.ends_with(&arg(0).text())),
                    ("lower", Value::Text(text)) => Value::Text(text.to_lowercase()),
                    ("upper", Value::Text(text)) => Value::Text(text.to_uppercase()),
                    ("trim", Value::Text(text)) => Value::Text(text.trim().to_owned()),
                    // Without a pattern, ISO text, as Obsidian formats a date.
                    ("format", Value::Date { ms, time }) if args.is_empty() => {
                        Value::Text(format_date(*ms, *time))
                    }
                    ("format", Value::Date { ms, time }) => {
                        Value::Text(format_pattern(*ms, *time, &arg(0).text()))
                    }
                    ("date", Value::Date { ms, .. }) => Value::Date {
                        ms: ms.div_euclid(DAY_MS) * DAY_MS,
                        time: false,
                    },
                    ("split", Value::Text(text)) => {
                        let limit = match arg(1) {
                            Value::Number(limit) if limit >= 0.0 => limit as usize,
                            _ => usize::MAX,
                        };
                        if let Value::Pattern { source, flags } = arg(0) {
                            let parts = regex(&source, &flags)?;
                            return Ok(Value::List(
                                parts
                                    .split(text)
                                    .take(limit)
                                    .map(|part| Value::Text(part.to_owned()))
                                    .collect(),
                            ));
                        }
                        let separator = arg(0).text();
                        let mut parts: Vec<Value> = if separator.is_empty() {
                            text.chars().map(|c| Value::Text(c.to_string())).collect()
                        } else {
                            text.split(separator.as_str())
                                .map(|part| Value::Text(part.to_owned()))
                                .collect()
                        };
                        parts.truncate(limit);
                        Value::List(parts)
                    }
                    ("replace", Value::Text(text)) if matches!(arg(0), Value::Pattern { .. }) => {
                        let Value::Pattern { source, flags } = arg(0) else {
                            return Ok(Value::Null);
                        };
                        let pattern = regex(&source, &flags)?;
                        // `$1a` is group 1 and an `a`, as in JavaScript.
                        let with = arg(1).text();
                        let limit = usize::from(!flags.contains('g'));
                        let replaced =
                            pattern.replacen(text, limit, |found: &regex_lite::Captures| {
                                expand(&with, found)
                            });
                        Value::Text(replaced.into_owned())
                    }
                    // A text pattern replaces every occurrence, as in Obsidian.
                    ("replace" | "replaceAll", Value::Text(text)) => {
                        Value::Text(text.replace(&arg(0).text(), &arg(1).text()))
                    }
                    ("slice", Value::Text(text)) => {
                        let chars: Vec<char> = text.chars().collect();
                        let (start, end) = slice_range(chars.len(), &arg(0), &arg(1));
                        Value::Text(chars[start..end].iter().collect())
                    }
                    ("slice", Value::List(items)) => {
                        let (start, end) = slice_range(items.len(), &arg(0), &arg(1));
                        Value::List(items[start..end].to_vec())
                    }
                    ("reverse", Value::List(items)) => {
                        Value::List(items.iter().rev().cloned().collect())
                    }
                    ("unique", Value::List(items)) => {
                        let mut unique: Vec<Value> = Vec::new();
                        for item in items {
                            if !unique.iter().any(|seen| equal(seen, item)) {
                                unique.push(item.clone());
                            }
                        }
                        Value::List(unique)
                    }
                    ("sort", Value::List(items)) => {
                        let mut sorted = items.clone();
                        sorted.sort_by(sort_order);
                        Value::List(sorted)
                    }
                    ("flat", Value::List(items)) => Value::List(
                        items
                            .iter()
                            .flat_map(|item| match item {
                                Value::List(inner) => inner.clone(),
                                other => vec![other.clone()],
                            })
                            .collect(),
                    ),
                    ("round", Value::Number(number)) => {
                        let scale = 10f64.powi(digits(&arg(0), 15));
                        Value::Number((number * scale).round() / scale)
                    }
                    ("floor", Value::Number(number)) => Value::Number(number.floor()),
                    ("ceil", Value::Number(number)) => Value::Number(number.ceil()),
                    ("abs", Value::Number(number)) => Value::Number(number.abs()),
                    ("toFixed", Value::Number(number)) => {
                        Value::Text(to_fixed(*number, digits(&arg(0), 20) as usize))
                    }
                    ("contains" | "startsWith" | "endsWith", Value::Null) => Value::Bool(false),
                    (_, Value::Null) => Value::Null,
                    _ => return Err(format!("{method}() is not supported on this value")),
                })
            }
            _ => Err("only functions and methods can be called".into()),
        }
    }

    fn binary(&self, op: &str, left: &Expr, right: &Expr) -> Eval {
        if op == "&&" {
            return Ok(Value::Bool(
                self.eval(left)?.truthy() && self.eval(right)?.truthy(),
            ));
        }
        if op == "||" {
            return Ok(Value::Bool(
                self.eval(left)?.truthy() || self.eval(right)?.truthy(),
            ));
        }
        let (left, right) = (self.eval(left)?, self.eval(right)?);
        Ok(match op {
            "==" => Value::Bool(equal(&left, &right)),
            "!=" => Value::Bool(!equal(&left, &right)),
            "<" | "<=" | ">" | ">=" => {
                Value::Bool(compare(&left, &right).is_some_and(|order| match op {
                    "<" => order.is_lt(),
                    "<=" => order.is_le(),
                    ">" => order.is_gt(),
                    _ => order.is_ge(),
                }))
            }
            "+" | "-" => match (&left, &right) {
                (Value::Number(a), Value::Number(b)) => {
                    Value::Number(if op == "+" { a + b } else { a - b })
                }
                (Value::Date { ms, time }, Value::Text(duration)) => {
                    add_duration(*ms, *time, duration, if op == "+" { 1 } else { -1 })
                        .ok_or_else(|| format!("{duration:?} is not a duration"))?
                }
                (Value::Date { ms: a, .. }, Value::Date { ms: b, .. }) if op == "-" => {
                    Value::Number((a - b) as f64)
                }
                (Value::Text(a), _) if op == "+" => Value::Text(format!("{a}{}", right.text())),
                _ => Value::Null,
            },
            _ => match (&left, &right) {
                (Value::Number(a), Value::Number(b)) => Value::Number(match op {
                    "*" => a * b,
                    "/" => a / b,
                    _ => a % b,
                }),
                _ => Value::Null,
            },
        })
    }
}

/// A replacement with `$1`…`$99` filled in from a match.
fn expand(with: &str, found: &regex_lite::Captures) -> String {
    let mut out = String::new();
    let mut rest = with;
    while let Some(at) = rest.find('$') {
        out.push_str(&rest[..at]);
        let after = &rest[at + 1..];
        let count = after.bytes().take(2).take_while(u8::is_ascii_digit).count();
        // `$12` is group 1 and a 2 when there are fewer than twelve groups.
        let group = (1..=count).rev().find_map(|len| {
            let index: usize = after[..len].parse().ok()?;
            (index > 0 && index < found.len()).then_some((index, len))
        });
        match group {
            Some((index, len)) => {
                out.push_str(found.get(index).map_or("", |part| part.as_str()));
                rest = &after[len..];
            }
            None => {
                out.push('$');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

fn numbers(values: &[Value]) -> Vec<f64> {
    values
        .iter()
        .filter_map(|value| match value {
            Value::Number(number) if number.is_finite() => Some(*number),
            _ => None,
        })
        .collect()
}

/// One of Obsidian's named summaries; `None` for an unknown name.
fn summary(name: &str, values: &[Value]) -> Option<Value> {
    let count = |test: &dyn Fn(&Value) -> bool| {
        Value::Number(values.iter().filter(|value| test(value)).count() as f64)
    };
    let numbers = numbers(values);
    let mut dates: Vec<(i64, bool)> = values
        .iter()
        .filter_map(|value| match value {
            Value::Date { ms, time } => Some((*ms, *time)),
            _ => None,
        })
        .collect();
    dates.sort_unstable();
    let of = |value: Option<f64>| value.map_or(Value::Null, Value::Number);
    let date = |value: Option<&(i64, bool)>| {
        value.map_or(Value::Null, |&(ms, time)| Value::Date { ms, time })
    };
    let min = numbers.iter().copied().reduce(f64::min);
    let max = numbers.iter().copied().reduce(f64::max);
    let mean = (!numbers.is_empty()).then(|| numbers.iter().sum::<f64>() / numbers.len() as f64);
    Some(match name {
        "Average" => of(mean),
        "Min" => of(min),
        "Max" => of(max),
        "Sum" => of((!numbers.is_empty()).then(|| numbers.iter().sum())),
        "Range" if numbers.is_empty() && !dates.is_empty() => {
            let days = (dates[dates.len() - 1].0 - dates[0].0) / DAY_MS;
            Value::Text(format!("{days} day{}", if days == 1 { "" } else { "s" }))
        }
        "Range" => of(max.zip(min).map(|(max, min)| max - min)),
        "Median" => {
            let mut sorted = numbers;
            sorted.sort_by(f64::total_cmp);
            let middle = sorted.len() / 2;
            of(match sorted.len() {
                0 => None,
                len if len % 2 == 1 => Some(sorted[middle]),
                _ => Some(f64::midpoint(sorted[middle - 1], sorted[middle])),
            })
        }
        "Stddev" => of(mean.map(|mean| {
            let squares: f64 = numbers.iter().map(|n| (n - mean).powi(2)).sum();
            (squares / numbers.len() as f64).sqrt()
        })),
        "Earliest" => date(dates.first()),
        "Latest" => date(dates.last()),
        "Checked" => count(&|value| matches!(value, Value::Bool(true))),
        "Unchecked" => count(&|value| matches!(value, Value::Bool(false))),
        "Empty" => count(&Value::is_empty),
        "Filled" => count(&|value| !value.is_empty()),
        "Unique" => {
            let unique: std::collections::HashSet<String> = values
                .iter()
                .filter(|value| !value.is_empty())
                .map(Value::text)
                .collect();
            Value::Number(unique.len() as f64)
        }
        _ => return None,
    })
}

// ---------------------------------------------------------------------------
// The base file

/// A filter: an expression, or `and`, `or`, `not` of filters.
#[derive(Debug, Clone)]
enum Filter {
    Expr(String),
    And(Vec<Filter>),
    Or(Vec<Filter>),
    Not(Vec<Filter>),
}

#[derive(Debug, Clone, Default)]
struct View {
    kind: String,
    name: String,
    filters: Option<Filter>,
    order: Vec<String>,
    sort: Vec<(String, bool)>,
    group_by: Option<(String, bool)>,
    limit: Option<usize>,
    /// How the view is drawn: table, list, cards, gallery, board, calendar
    /// or timeline.
    layout: String,
    /// The groups shown and their order (`groupOrder`); null is the group
    /// without a value.
    group_order: Option<Vec<Json>>,
    /// Column order only, from an older hint: other groups follow.
    board_order: Vec<Json>,
    /// Card cover property (a column id).
    cover_image: Option<String>,
    image_fit: Option<String>,
    /// Calendar start / Timeline start date property (a column id).
    date_field: Option<String>,
    /// Timeline end date property (a column id).
    end_field: Option<String>,
    /// Summary name by column id.
    summaries: BTreeMap<String, String>,
    column_size: BTreeMap<String, u32>,
    /// What this view uses that is not supported, in words.
    unsupported: Vec<String>,
}

impl Filter {
    /// The filter as JSON: an expression, or `{and|or|not: [...]}`.
    fn to_json(&self) -> Json {
        let (key, items) = match self {
            Self::Expr(source) => return Json::String(source.clone()),
            Self::And(items) => ("and", items),
            Self::Or(items) => ("or", items),
            Self::Not(items) => ("not", items),
        };
        let items = items.iter().map(Self::to_json).collect();
        Json::Object(Map::from_iter([(key.to_owned(), Json::Array(items))]))
    }
}

/// A parsed base: the parts this evaluator uses.
#[derive(Debug, Clone, Default)]
pub struct Base {
    /// The vault path of the `.base` file, if known: what `this` refers to.
    path: Option<String>,
    filters: Option<Filter>,
    formulas: BTreeMap<String, String>,
    display: BTreeMap<String, String>,
    /// Custom summary formulas by name.
    summaries: BTreeMap<String, String>,
    views: Vec<View>,
    /// Fields and view types read but not supported, by name.
    unsupported: Vec<String>,
}

pub(crate) fn yaml_text(yaml: &Yaml) -> Option<String> {
    match yaml {
        Yaml::String(text) | Yaml::Real(text) => Some(text.clone()),
        Yaml::Integer(number) => Some(number.to_string()),
        Yaml::Boolean(value) => Some(value.to_string()),
        _ => None,
    }
}

fn parse_filter(yaml: &Yaml) -> Result<Filter, String> {
    if let Some(text) = yaml_text(yaml) {
        return Ok(Filter::Expr(text));
    }
    // A bare list of expressions is the same as an `and:` group of them:
    // the definition editor writes filters this way.
    if let Yaml::Array(items) = yaml {
        let expressions: Vec<Filter> = items.iter().map(parse_filter).collect::<Result<_, _>>()?;
        return Ok(Filter::And(expressions));
    }
    let Yaml::Hash(hash) = yaml else {
        return Err("a filter is an expression or an and, or, or not list".into());
    };
    let (key, value) = hash
        .iter()
        .next()
        .filter(|_| hash.len() == 1)
        .ok_or("a filter group has exactly one of and, or, not")?;
    let items = match value {
        Yaml::Array(items) => items.iter().map(parse_filter).collect::<Result<_, _>>()?,
        other => vec![parse_filter(other)?],
    };
    match key.as_str() {
        Some("and") => Ok(Filter::And(items)),
        Some("or") => Ok(Filter::Or(items)),
        Some("not") => Ok(Filter::Not(items)),
        _ => Err("a filter group is and, or, or not".into()),
    }
}

/// A YAML scalar as JSON; lists and mappings have no scalar.
fn yaml_scalar_json(yaml: &Yaml) -> Option<Json> {
    Some(match yaml {
        Yaml::Null => Json::Null,
        Yaml::Boolean(value) => Json::Bool(*value),
        Yaml::Integer(number) => Json::Number((*number).into()),
        Yaml::Real(text) => text
            .parse()
            .ok()
            .and_then(Number::from_f64)
            .map_or_else(|| Json::String(text.clone()), Json::Number),
        Yaml::String(text) => Json::String(text.clone()),
        _ => return None,
    })
}

/// How a view is drawn, from its on-disk type and the layout hint beside
/// it. The hint counts only while the type is the one it is stored with: a
/// type changed in Obsidian wins.
fn layout(kind: &str, hint: Option<&str>) -> Option<&'static str> {
    let hinted = match (kind, hint) {
        ("cards", Some("gallery")) => Some("gallery"),
        ("table", Some("board")) => Some("board"),
        ("table", Some("calendar")) => Some("calendar"),
        ("table", Some("timeline")) => Some("timeline"),
        _ => None,
    };
    hinted.or(match kind {
        "table" => Some("table"),
        "list" => Some("list"),
        "cards" => Some("cards"),
        "gallery" => Some("gallery"),
        // Obsidian 1.14 draws `kanban` itself.
        "kanban" | "board" => Some("board"),
        "calendar" => Some("calendar"),
        "timeline" => Some("timeline"),
        _ => None,
    })
}

fn direction(yaml: &Yaml) -> bool {
    !yaml["direction"]
        .as_str()
        .is_some_and(|text| text.eq_ignore_ascii_case("desc"))
}

impl Base {
    /// Sets the vault path of this `.base` file, which `this` refers to. A
    /// base without a path (the automatic view, or a request that gives only
    /// the text) has no `this`, and `this` is null in it.
    pub fn with_path(mut self, path: &str) -> Self {
        self.path = Some(path.to_owned());
        self
    }

    /// Reads a `.base` file. Errors are in words for the user.
    pub fn parse(source: &str) -> Result<Self, String> {
        let documents = YamlLoader::load_from_str(source.trim_start_matches('\u{feff}'))
            .map_err(|error| format!("The base file is not valid: {error}"))?;
        let root = documents.into_iter().next().unwrap_or(Yaml::Null);
        let mut base = Self::default();
        let Yaml::Hash(hash) = &root else {
            if root.is_null() {
                base.views.push(View {
                    kind: "table".into(),
                    layout: "table".into(),
                    name: "Table".into(),
                    ..View::default()
                });
                return Ok(base);
            }
            return Err("The base file is not a set of fields.".into());
        };
        for (key, value) in hash {
            match key.as_str().unwrap_or_default() {
                "filters" => base.filters = Some(parse_filter(value)?),
                "formulas" => {
                    if let Yaml::Hash(formulas) = value {
                        for (name, source) in formulas {
                            if let (Some(name), Some(source)) = (name.as_str(), yaml_text(source)) {
                                base.formulas.insert(name.to_owned(), source);
                            }
                        }
                    }
                }
                "summaries" => {
                    if let Yaml::Hash(summaries) = value {
                        for (name, source) in summaries {
                            if let (Some(name), Some(source)) = (yaml_text(name), yaml_text(source))
                            {
                                base.summaries.insert(name, source);
                            }
                        }
                    }
                }
                "properties" => {
                    if let Yaml::Hash(properties) = value {
                        for (id, settings) in properties {
                            if let (Some(id), Some(name)) =
                                (id.as_str(), settings["displayName"].as_str())
                            {
                                base.display.insert(id.to_owned(), name.to_owned());
                            }
                        }
                    }
                }
                "views" => {
                    for view in value.as_vec().map(Vec::as_slice).unwrap_or_default() {
                        let parsed = base.parse_view(view)?;
                        base.views.push(parsed);
                    }
                }
                other => base.unsupported.push(format!("the {other} field")),
            }
        }
        if base.views.is_empty() {
            base.views.push(View {
                kind: "table".into(),
                layout: "table".into(),
                name: "Table".into(),
                ..View::default()
            });
        }
        Ok(base)
    }

    fn parse_view(&mut self, yaml: &Yaml) -> Result<View, String> {
        let kind = yaml["type"].as_str().unwrap_or("table").to_owned();
        let plainva = &yaml["plainva"];
        let frostflake = &yaml["frostflake"];
        let render_hint =
            yaml_text(&frostflake["render"]).or_else(|| yaml_text(&plainva["render"]));
        let drawn = layout(&kind, render_hint.as_deref());
        let mut unsupported = Vec::new();
        if drawn.is_none() {
            unsupported.push(format!("the {kind} view type"));
        }
        if render_hint.as_deref() == Some("pinboard") {
            unsupported.push("the pinboard layout".into());
        }
        let mut view = View {
            name: yaml["name"].as_str().unwrap_or(&kind).to_owned(),
            layout: drawn.unwrap_or("table").to_owned(),
            unsupported,
            kind,
            ..View::default()
        };
        if !yaml["filters"].is_badvalue() {
            view.filters = Some(parse_filter(&yaml["filters"])?);
        }
        if let Some(order) = yaml["order"].as_vec() {
            view.order = order.iter().filter_map(yaml_text).collect();
        }
        if let Some(sort) = yaml["sort"].as_vec() {
            view.sort = sort
                .iter()
                .filter_map(|item| Some((yaml_text(&item["property"])?, direction(item))))
                .collect();
        }
        if let Some(property) = yaml_text(&yaml["groupBy"]["property"]) {
            view.group_by = Some((property, direction(&yaml["groupBy"])));
        } else if let Some(property) = yaml_text(&yaml["groupBy"])
            .or_else(|| yaml_text(&frostflake["groupBy"]))
            .or_else(|| yaml_text(&plainva["groupBy"]))
        {
            view.group_by = Some((property, true));
        }
        // Settings Obsidian has no key for live in Frostflake's own block;
        // Plainva's shared spelling is read as well.
        let hint_field =
            |key: &str| yaml_text(&frostflake[key]).or_else(|| yaml_text(&plainva[key]));
        view.date_field = hint_field("dateField");
        view.end_field = hint_field("endField");
        view.cover_image = yaml_text(&yaml["image"]).or_else(|| hint_field("coverImage"));
        view.image_fit = yaml_text(&yaml["imageFit"]);
        let values = |yaml: &Yaml| -> Option<Vec<Json>> {
            Some(yaml.as_vec()?.iter().filter_map(yaml_scalar_json).collect())
        };
        view.group_order = values(&yaml["groupOrder"]);
        view.board_order = values(&frostflake["boardColumnOrder"])
            .or_else(|| values(&plainva["boardColumnOrder"]))
            .unwrap_or_default()
            .into_iter()
            .map(|item| {
                if item == "__UNGROUPED__" {
                    Json::Null
                } else {
                    item
                }
            })
            .collect();
        if let Yaml::Hash(summaries) = &yaml["summaries"] {
            view.summaries = summaries
                .iter()
                .filter_map(|(column, name)| Some((yaml_text(column)?, yaml_text(name)?)))
                .collect();
        }
        if let Yaml::Hash(sizes) = &yaml["columnSize"] {
            view.column_size = sizes
                .iter()
                .filter_map(|(column, size)| {
                    let size = size.as_f64().or_else(|| size.as_i64().map(|n| n as f64))?;
                    Some((yaml_text(column)?, size.clamp(0.0, 10_000.0) as u32))
                })
                .collect();
        }
        view.limit = yaml["limit"].as_i64().and_then(|n| usize::try_from(n).ok());
        Ok(view)
    }

    /// An automatic base for a vault: one table of every note, and one per
    /// note type (the `type` property), with the properties those notes use
    /// as columns, most used first.
    pub fn automatic(notes: &[NoteInput]) -> Self {
        let mut owned = ParsedRows::with_capacity(notes.len());
        let rows = RowRef::from_inputs(notes, &mut owned);
        Self::automatic_from_rows(&rows)
    }

    /// [`Self::automatic`] over rows whose derived data is already parsed.
    pub fn automatic_from_rows(rows: &[RowRef<'_>]) -> Self {
        let columns = |rows: &[&RowRef]| {
            let mut counts: HashMap<&str, usize> = HashMap::new();
            for row in rows {
                for key in row.properties.keys() {
                    *counts.entry(key.as_str()).or_default() += 1;
                }
            }
            let mut keys: Vec<(&str, usize)> = counts.into_iter().collect();
            keys.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
            let mut order = vec!["file.name".to_owned()];
            order.extend(
                keys.into_iter()
                    .filter(|(key, _)| *key != "type" && *key != "frostflake")
                    .take(8)
                    .map(|(key, _)| format!("note.{key}")),
            );
            order
        };
        let all: Vec<&RowRef> = rows.iter().collect();
        // The automatic base is of notes; a `.base` file sees every file.
        let mut base = Self {
            filters: Some(Filter::Expr("file.ext.lower() == \"md\"".into())),
            ..Self::default()
        };
        let mut all_view = View {
            kind: "table".into(),
            layout: "table".into(),
            name: "All notes".into(),
            order: columns(&all),
            sort: vec![("file.name".into(), true)],
            ..View::default()
        };
        let mut types: BTreeMap<String, Vec<&RowRef>> = BTreeMap::new();
        for row in rows {
            if let Some(Json::String(kind)) = row.properties.get("type")
                && !kind.trim().is_empty()
            {
                types.entry(kind.clone()).or_default().push(row);
            }
        }
        if !types.is_empty() {
            all_view.order.insert(1, "note.type".into());
        }
        base.views.push(all_view);
        for (kind, members) in types {
            base.views.push(View {
                kind: "table".into(),
                layout: "table".into(),
                filters: Some(Filter::Expr(format!(
                    "type == {}",
                    Json::String(kind.clone())
                ))),
                order: columns(&members),
                sort: vec![("file.name".into(), true)],
                name: kind,
                ..View::default()
            });
        }
        base
    }

    /// The `.base` source of one automatic view: the automatic base's own
    /// filter and the view's, its name, columns and sort. Saving an
    /// automatic view starts from exactly this text.
    pub fn automatic_view_source(&self, view: usize) -> Option<String> {
        let view = self.views.get(view)?;
        let mut out = String::new();
        let filters: Vec<&str> = [&self.filters, &view.filters]
            .into_iter()
            .filter_map(|filter| match filter {
                Some(Filter::Expr(expression)) => Some(expression.as_str()),
                _ => None,
            })
            .collect();
        if !filters.is_empty() {
            out.push_str("filters:\n  and:\n");
            for expression in filters {
                out.push_str(&format!("    - {}\n", yaml_scalar(expression)));
            }
        }
        out.push_str(&format!(
            "views:\n  - type: table\n    name: {}\n    order:\n",
            yaml_scalar(&view.name)
        ));
        for column in &view.order {
            out.push_str(&format!("      - {}\n", yaml_scalar(column)));
        }
        if !view.sort.is_empty() {
            out.push_str("    sort:\n");
            for (property, ascending) in &view.sort {
                out.push_str(&format!(
                    "      - property: {}\n        direction: {}\n",
                    yaml_scalar(property),
                    if *ascending { "ASC" } else { "DESC" }
                ));
            }
        }
        Some(out)
    }
}

// ---------------------------------------------------------------------------
// Queries

impl Base {
    fn scope<'a>(
        &'a self,
        row: &'a RowRef<'a>,
        rows: &'a [RowRef<'a>],
        this: Option<&'a RowRef<'a>>,
        now_ms: i64,
    ) -> Scope<'a> {
        Scope {
            row,
            rows,
            this,
            formulas: &self.formulas,
            now_ms,
            depth: 0,
            lambda: None,
            values: None,
        }
    }
}

/// One column of a result.
#[derive(Debug, Serialize, PartialEq)]
pub struct Column {
    pub id: String,
    pub name: String,
}

/// One row: the note's path and a typed value per column.
#[derive(Debug, Serialize, PartialEq)]
pub struct ResultRow {
    pub path: String,
    pub cells: Vec<Json>,
    /// What the layout needs (its dates and image) and the columns do not
    /// show, by column id.
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub fields: Map<String, Json>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Group {
    /// The group's value; null for notes without one.
    pub key: Json,
    pub rows: Vec<ResultRow>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct ViewInfo {
    pub name: String,
    /// The type in the file.
    #[serde(rename = "type")]
    pub kind: String,
    /// How the app draws it: table, list, cards, gallery, board, calendar
    /// or timeline.
    pub layout: String,
}

/// A column's summary over the rows shown.
#[derive(Debug, Serialize, PartialEq)]
pub struct Summary {
    pub column: String,
    pub name: String,
    pub value: Json,
}

/// A property the base's notes have, for choosing and editing.
#[derive(Debug, Serialize, PartialEq)]
pub struct PropertyInfo {
    /// The column id, such as `note.status`.
    pub id: String,
    pub name: String,
    /// text, number, checkbox, date, datetime, list, tags, or link: what
    /// most notes hold.
    pub kind: &'static str,
    /// How many notes have a value.
    pub count: usize,
    /// How many different values there are.
    pub distinct: usize,
    /// The values used, most used first; text, list and tag kinds only.
    pub values: Vec<String>,
}

/// The settings of the evaluated view, as the file has them.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Definition {
    /// The filters all views share.
    pub base_filters: Json,
    pub filters: Json,
    /// `[column id, ascending]`.
    pub sort: Vec<(String, bool)>,
    pub limit: Option<usize>,
    pub group_by: Option<String>,
    pub group_ascending: bool,
    pub group_order: Option<Vec<Json>>,
    pub date_field: Option<String>,
    pub end_field: Option<String>,
    pub cover_image: Option<String>,
    pub image_fit: Option<String>,
    pub column_size: BTreeMap<String, u32>,
    pub formulas: BTreeMap<String, String>,
    /// Names of the base's own summary formulas.
    pub custom_summaries: Vec<String>,
}

/// A view's result.
#[derive(Debug, Serialize, PartialEq)]
pub struct QueryResult {
    pub views: Vec<ViewInfo>,
    pub view: usize,
    /// The current view's `groupBy` property (column id), or null.
    #[serde(rename = "groupBy")]
    pub group_by: Option<String>,
    pub columns: Vec<Column>,
    pub groups: Vec<Group>,
    pub summaries: Vec<Summary>,
    /// Matching notes before the view's limit.
    pub total: usize,
    /// What this base uses that is not supported, in words, without
    /// duplicates.
    pub unsupported: Vec<String>,
    pub definition: Definition,
    /// The properties of the notes the base covers, most used first.
    pub properties: Vec<PropertyInfo>,
}

/// Values offered per property, and the longest one.
const MAX_CHOICES: usize = 60;
const MAX_CHOICE_CHARS: usize = 80;

/// What kind of value a property holds, judged by one note.
fn value_kind(name: &str, value: &Json) -> Option<&'static str> {
    if matches!(name.to_ascii_lowercase().as_str(), "tags" | "tag") {
        return Some("tags");
    }
    Some(match value {
        Json::Null => return None,
        Json::Bool(_) => "checkbox",
        Json::Number(_) => "number",
        Json::Array(_) => "list",
        Json::Object(_) => return None,
        Json::String(text) if text.is_empty() => return None,
        Json::String(text) => match parse_date(text) {
            Some(Value::Date { time: true, .. }) => "datetime",
            Some(_) => "date",
            None if is_wikilink(text) => "link",
            None => "text",
        },
    })
}

/// The properties of `rows`, most used first.
fn inventory(rows: &[&RowRef], display: &BTreeMap<String, String>) -> Vec<PropertyInfo> {
    #[derive(Default)]
    struct Seen<'a> {
        kinds: BTreeMap<&'static str, usize>,
        values: HashMap<&'a str, usize>,
    }
    let mut seen: HashMap<&str, Seen> = HashMap::new();
    for row in rows {
        for (name, value) in row.properties {
            if name == "frostflake" {
                continue;
            }
            let entry = seen.entry(name).or_default();
            if let Some(kind) = value_kind(name, value) {
                *entry.kinds.entry(kind).or_default() += 1;
            }
            let items = match value {
                Json::Array(items) => items.as_slice(),
                other => std::slice::from_ref(other),
            };
            for text in items.iter().filter_map(Json::as_str) {
                if !text.is_empty() && text.chars().count() <= MAX_CHOICE_CHARS {
                    *entry.values.entry(text).or_default() += 1;
                }
            }
        }
    }
    let mut found: Vec<PropertyInfo> = seen
        .into_iter()
        .map(|(name, seen)| {
            let kind = seen
                .kinds
                .iter()
                .max_by_key(|(_, count)| **count)
                .map_or("text", |(kind, _)| *kind);
            let mut values: Vec<(&str, usize)> =
                if matches!(kind, "text" | "list" | "tags" | "link") {
                    seen.values.into_iter().collect()
                } else {
                    Vec::new()
                };
            values.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
            let id = format!("note.{name}");
            PropertyInfo {
                name: column_name(&id, display),
                id,
                kind,
                count: seen.kinds.values().sum(),
                distinct: values.len(),
                values: values
                    .into_iter()
                    .take(MAX_CHOICES)
                    .map(|(text, _)| text.to_owned())
                    .collect(),
            }
        })
        .collect();
    found.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.id.cmp(&b.id)));
    found
}

impl QueryResult {
    /// How the evaluated view is drawn.
    pub fn layout(&self) -> &str {
        self.views
            .get(self.view)
            .map_or("table", |view| view.layout.as_str())
    }
}

fn column_name(id: &str, display: &BTreeMap<String, String>) -> String {
    let bare = id.strip_prefix("note.").unwrap_or(id);
    // `note.status` and `status` name the same property.
    let display_name = display
        .get(id)
        .or_else(|| display.get(bare))
        .or_else(|| display.get(&format!("note.{bare}")));
    if let Some(name) = display_name {
        return name.clone();
    }
    match bare {
        "file.name" | "file.basename" => "Name".into(),
        "file.path" => "Path".into(),
        "file.folder" => "Folder".into(),
        "file.mtime" => "Modified".into(),
        "file.ctime" => "Created".into(),
        "file.size" => "Size".into(),
        "file.tags" => "Tags".into(),
        "file.links" => "Links".into(),
        "file.backlinks" => "Backlinks".into(),
        "file.ext" => "Extension".into(),
        _ => bare.strip_prefix("formula.").unwrap_or(bare).to_owned(),
    }
}

/// A column id as an expression: `note.status`, `file.name`, `formula.x`, or
/// a bare property name (which may contain spaces).
fn column_expr(id: &str) -> Expr {
    for scope in ["note", "file", "formula"] {
        if let Some(name) = id
            .strip_prefix(scope)
            .and_then(|rest| rest.strip_prefix('.'))
        {
            return Expr::Member(Box::new(Expr::Name(scope.into())), name.into());
        }
    }
    Expr::Member(Box::new(Expr::Name("note".into())), id.into())
}

impl Base {
    /// Evaluates view `view` (clamped to the views there are) over `notes`.
    /// `now_ms` is the local wall-clock time for `now()` and `today()`.
    pub fn query(&self, view: usize, notes: &[NoteInput], now_ms: i64) -> QueryResult {
        let mut owned = ParsedRows::with_capacity(notes.len());
        let rows = RowRef::from_inputs(notes, &mut owned);
        self.query_with_rows(view, &rows, now_ms)
    }

    /// Evaluates view `view` over notes whose derived data is already
    /// parsed and cached (see [`CachedNote`]): no full-text clone and no
    /// per-query frontmatter/tags/links parse. Results are identical to
    /// [`Self::query`] over the same notes' texts.
    pub fn query_with_rows(&self, view: usize, rows: &[RowRef<'_>], now_ms: i64) -> QueryResult {
        let index = view.min(self.views.len().saturating_sub(1));
        let fallback = View::default();
        let view = self.views.get(index).unwrap_or(&fallback);
        let mut unsupported: Vec<String> =
            [self.unsupported.clone(), view.unsupported.clone()].concat();
        let mut note = |message: String| {
            if !unsupported.contains(&message) {
                unsupported.push(message);
            }
        };
        // The base file's row, for `this`: its facts when it is among the
        // rows, otherwise its path alone (empty text parses to no
        // properties/tags/links, as before).
        let empty_properties = Map::new();
        let this_row: Option<RowRef> =
            self.path
                .as_deref()
                .map(|path| match rows.iter().find(|row| row.path == path) {
                    Some(row) => row.clone(),
                    None => RowRef {
                        path,
                        size: 0,
                        mtime: None,
                        ctime: None,
                        properties: &empty_properties,
                        tags: &[],
                        links: &[],
                        embeds: &[],
                    },
                });
        let this = this_row.as_ref();
        let mut parsed: HashMap<String, Result<Expr, String>> = HashMap::new();
        let mut matches = |filter: &Filter, row: &RowRef, note: &mut dyn FnMut(String)| {
            fn check(
                filter: &Filter,
                scope: &Scope,
                parsed: &mut HashMap<String, Result<Expr, String>>,
                note: &mut dyn FnMut(String),
            ) -> bool {
                match filter {
                    Filter::And(items) => items.iter().all(|f| check(f, scope, parsed, note)),
                    Filter::Or(items) => items.iter().any(|f| check(f, scope, parsed, note)),
                    Filter::Not(items) => !items.iter().any(|f| check(f, scope, parsed, note)),
                    Filter::Expr(source) => {
                        let expr = parsed
                            .entry(source.clone())
                            .or_insert_with(|| Parser::parse(source));
                        match expr {
                            Ok(expr) => match scope.eval(expr) {
                                Ok(value) => value.truthy(),
                                Err(error) => {
                                    note(format!("filter {source}: {error}"));
                                    false
                                }
                            },
                            Err(error) => {
                                note(format!("filter {source}: {error}"));
                                false
                            }
                        }
                    }
                }
            }
            check(
                filter,
                &self.scope(row, rows, this, now_ms),
                &mut parsed,
                note,
            )
        };
        let mut kept: Vec<&RowRef> = Vec::new();
        let mut covered: Vec<&RowRef> = Vec::new();
        for row in rows {
            let base_ok = self
                .filters
                .as_ref()
                .is_none_or(|filter| matches(filter, row, &mut note));
            if base_ok {
                covered.push(row);
            }
            if base_ok
                && view
                    .filters
                    .as_ref()
                    .is_none_or(|filter| matches(filter, row, &mut note))
            {
                kept.push(row);
            }
        }
        let order: Vec<String> = if view.order.is_empty() {
            vec!["file.name".into()]
        } else {
            view.order.clone()
        };
        let mut problems: Vec<(String, String)> = Vec::new();
        let mut value_of = |id: &str, row: &RowRef| -> Value {
            match self.scope(row, rows, this, now_ms).eval(&column_expr(id)) {
                Ok(value) => value,
                Err(error) => {
                    if !problems.contains(&(id.to_owned(), error.clone())) {
                        problems.push((id.to_owned(), error));
                    }
                    Value::Null
                }
            }
        };
        // Sort by the view's keys, then by file name and path, so ties are
        // stable.
        let mut keyed: Vec<(Vec<Value>, Option<Value>, &RowRef)> = kept
            .into_iter()
            .map(|row| {
                let keys = view.sort.iter().map(|(id, _)| value_of(id, row)).collect();
                let group = view.group_by.as_ref().map(|(id, _)| value_of(id, row));
                (keys, group, row)
            })
            .collect();
        keyed.sort_by(|a, b| {
            for (index, (_, ascending)) in view.sort.iter().enumerate() {
                let order = sort_order(&a.0[index], &b.0[index]);
                let order = if *ascending || a.0[index].is_empty() || b.0[index].is_empty() {
                    order
                } else {
                    order.reverse()
                };
                if order.is_ne() {
                    return order;
                }
            }
            a.2.name()
                .to_lowercase()
                .cmp(&b.2.name().to_lowercase())
                .then_with(|| a.2.path.cmp(b.2.path))
        });
        let total = keyed.len();
        keyed.truncate(view.limit.unwrap_or(usize::MAX));
        let hidden_fields: Vec<&String> = [&view.date_field, &view.end_field, &view.cover_image]
            .into_iter()
            .flatten()
            .filter(|id| !order.contains(id))
            .collect();
        let mut shown: Vec<(Value, Vec<(ResultRow, &RowRef)>)> = Vec::new();
        for (_, group, row) in keyed {
            let cells = order.iter().map(|id| value_of(id, row).to_json()).collect();
            let result = ResultRow {
                path: row.path.to_string(),
                cells,
                fields: hidden_fields
                    .iter()
                    .map(|id| ((*id).clone(), value_of(id, row).to_json()))
                    .collect(),
            };
            let key = group.unwrap_or(Value::Null);
            let key = if key.is_empty() { Value::Null } else { key };
            match shown.iter_mut().find(|(k, _)| equal(k, &key)) {
                Some((_, rows)) => rows.push((result, row)),
                None => shown.push((key, vec![(result, row)])),
            }
        }
        if let Some((_, ascending)) = &view.group_by {
            shown.sort_by(|a, b| {
                let order = sort_order(&a.0, &b.0);
                if *ascending || a.0.is_empty() || b.0.is_empty() {
                    order
                } else {
                    order.reverse()
                }
            });
        }
        if view.group_by.is_some() {
            let same = |item: &Json, key: &Value| {
                let item = Value::from_json(item);
                (item.is_empty() && key.is_empty())
                    || equal(&item, key)
                    || (!key.is_empty() && item.text() == key.text())
            };
            if let Some(wanted) = &view.group_order {
                // Only the groups listed are shown, in that order; one that
                // has no notes is shown empty, as in Obsidian.
                let mut rest = std::mem::take(&mut shown);
                for item in wanted {
                    match rest.iter().position(|(key, _)| same(item, key)) {
                        Some(at) => shown.push(rest.remove(at)),
                        None if !shown.iter().any(|(key, _)| same(item, key)) => {
                            shown.push((Value::from_json(item), Vec::new()));
                        }
                        None => {}
                    }
                }
            } else if !view.board_order.is_empty() {
                let place = |key: &Value| {
                    view.board_order
                        .iter()
                        .position(|item| same(item, key))
                        .unwrap_or(usize::MAX)
                };
                shown.sort_by_key(|(key, _)| place(key));
            }
        }
        let mut summaries = Vec::new();
        for (column, name) in &view.summaries {
            let values: Vec<Value> = shown
                .iter()
                .flat_map(|(_, rows)| rows)
                .map(|(_, row)| value_of(column, row))
                .collect();
            let value = match (self.summaries.get(name), rows.first()) {
                (Some(source), Some(row)) => {
                    let scope = Scope {
                        values: Some(&values),
                        ..self.scope(row, rows, this, now_ms)
                    };
                    match Parser::parse(source).and_then(|expr| scope.eval(&expr)) {
                        Ok(value) => value,
                        Err(error) => {
                            note(format!("summary {name}: {error}"));
                            continue;
                        }
                    }
                }
                (Some(_), None) => Value::Null,
                (None, _) => match summary(name, &values) {
                    Some(value) => value,
                    None => {
                        note(format!("the summary {name}"));
                        continue;
                    }
                },
            };
            summaries.push(Summary {
                column: column.clone(),
                name: name.clone(),
                value: value.to_json(),
            });
        }
        for (id, error) in problems {
            note(format!("{id}: {error}"));
        }
        let json = |filter: &Option<Filter>| filter.as_ref().map_or(Json::Null, Filter::to_json);
        QueryResult {
            views: self
                .views
                .iter()
                .map(|view| ViewInfo {
                    name: view.name.clone(),
                    kind: view.kind.clone(),
                    layout: view.layout.clone(),
                })
                .collect(),
            view: index,
            group_by: view.group_by.as_ref().map(|(property, _)| property.clone()),
            columns: order
                .iter()
                .map(|id| Column {
                    id: id.clone(),
                    name: column_name(id, &self.display),
                })
                .collect(),
            groups: shown
                .into_iter()
                .map(|(key, rows)| Group {
                    key: key.to_json(),
                    rows: rows.into_iter().map(|(row, _)| row).collect(),
                })
                .collect(),
            summaries,
            total,
            unsupported,
            definition: Definition {
                base_filters: json(&self.filters),
                filters: json(&view.filters),
                sort: view.sort.clone(),
                limit: view.limit,
                group_by: view.group_by.as_ref().map(|(property, _)| property.clone()),
                group_ascending: view
                    .group_by
                    .as_ref()
                    .is_none_or(|(_, ascending)| *ascending),
                group_order: view.group_order.clone(),
                date_field: view.date_field.clone(),
                end_field: view.end_field.clone(),
                cover_image: view.cover_image.clone(),
                image_fit: view.image_fit.clone(),
                column_size: view.column_size.clone(),
                formulas: self.formulas.clone(),
                custom_summaries: self.summaries.keys().cloned().collect(),
            },
            properties: inventory(&covered, &self.display),
        }
    }
}

/// The request [`query_json`] reads.
#[derive(Debug, Deserialize)]
pub struct QueryRequest {
    /// The `.base` file's text; absent for the automatic base.
    #[serde(default)]
    pub base: Option<String>,
    /// The path `this` refers to: the `.base` file, or the note it is
    /// embedded in. Absent when the caller does not know it: `this` is null.
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub view: usize,
    pub now_ms: i64,
    pub notes: Vec<NoteInput>,
}

/// Runs a query from JSON (for WebAssembly and the desktop):
/// [`QueryRequest`] in, [`QueryResult`] out. Errors are in words.
pub fn query_json(request: &str) -> Result<String, String> {
    let request: QueryRequest =
        serde_json::from_str(request).map_err(|error| format!("invalid request: {error}"))?;
    let base = match &request.base {
        Some(source) => {
            let base = Base::parse(source)?;
            match &request.path {
                Some(path) => base.with_path(path),
                None => base,
            }
        }
        None => Base::automatic(&request.notes),
    };
    let result = base.query(request.view, &request.notes, request.now_ms);
    serde_json::to_string(&result).map_err(|error| error.to_string())
}

/// The `.base` source materialising automatic view `view` over `notes`
/// (the same notes the automatic query saw), or an error in words when the
/// view does not exist.
pub fn automatic_view_source_for(notes: &[NoteInput], view: usize) -> Result<String, String> {
    Base::automatic(notes)
        .automatic_view_source(view)
        .ok_or_else(|| "this automatic base has no such view".to_owned())
}
