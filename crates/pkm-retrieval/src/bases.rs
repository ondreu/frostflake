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
}

/// Parsed data kept alive for one JSON query of [`RowRef::from_inputs`].
/// Vectors are pre-sized by the caller so their buffers never move while
/// rows borrow from them.
#[derive(Default)]
struct ParsedRows {
    properties: Vec<Map<String, Json>>,
    tags: Vec<Vec<String>>,
    links: Vec<Vec<String>>,
}

impl ParsedRows {
    fn with_capacity(notes: usize) -> Self {
        Self {
            properties: Vec::with_capacity(notes),
            tags: Vec::with_capacity(notes),
            links: Vec::with_capacity(notes),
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
        owned.links.push(
            metadata::links(text)
                .into_iter()
                .map(|link| link.target)
                .collect(),
        );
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
    Date { ms: i64, time: bool },
    List(Vec<Value>),
    Object(Map<String, Json>),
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
                ("this", None) => Ok(Value::Null),
                ("file" | "note" | "formula" | "this", _) => {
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
            (_, Value::Object(object)) => object.get(name).map_or(Value::Null, Value::from_json),
            // A missing property has no fields; that is empty, not an error.
            (_, Value::Null) => Value::Null,
            _ => return Err(format!("{name} is not supported on this value")),
        })
    }

    /// `this.<name>` for a name other than `file`: a base has no frontmatter
    /// properties, so this is null. Bare `this.file` is an error, as bare
    /// `file` is, unless there is no base file.
    fn this_property(&self, name: &str) -> Eval {
        match (name, self.this) {
            ("file", Some(_)) => Err("this.file needs a property, as in this.file.name".into()),
            _ => Ok(Value::Null),
        }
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
        let texts =
            || -> Result<Vec<String>, String> { Ok(values()?.iter().map(Value::text).collect()) };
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
                        Value::Text(text) => text.trim().parse().map_or(Value::Null, Value::Number),
                        _ => Value::Null,
                    }),
                    _ => Err(format!("{function}() is not supported")),
                }
            }
            Expr::Member(target, method) => {
                if matches!(target.as_ref(), Expr::Name(name) if name == "file") {
                    let row = self.row;
                    return Ok(Value::Bool(match method.as_str() {
                        "hasTag" => texts()?.iter().any(|wanted| {
                            let wanted = metadata::normalize_tag(wanted);
                            row.tags.iter().any(|tag| {
                                metadata::tag_matches(tag, &wanted, metadata::TagMatch::Descendants)
                            })
                        }),
                        // Null (for example `this.file.folder` without a base
                        // file) is no folder, so it matches nothing; only an
                        // explicit empty string is the vault root.
                        "inFolder" => values()?.iter().any(|value| match value {
                            Value::Null => false,
                            value => {
                                let text = value.text();
                                let folder = text.trim_matches('/');
                                folder.is_empty()
                                    || row.folder() == folder
                                    || row.folder().starts_with(&format!("{folder}/"))
                            }
                        }),
                        "hasLink" => texts()?.iter().any(|target| {
                            let target = target.trim().trim_end_matches(".md");
                            row.links.iter().any(|link| {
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
                        "hasProperty" => texts()?
                            .iter()
                            .any(|name| row.properties.contains_key(name)),
                        _ => return Err(format!("file.{method}() is not supported")),
                    }));
                }
                let value = self.eval(target)?;
                if matches!(method.as_str(), "filter" | "map" | "reduce") {
                    return self.list_method(method, &value, args);
                }
                let args = values()?;
                let arg = |index: usize| args.get(index).cloned().unwrap_or(Value::Null);
                Ok(match (method.as_str(), &value) {
                    ("isEmpty", _) => Value::Bool(value.is_empty()),
                    ("isTruthy", _) => Value::Bool(value.truthy()),
                    ("toString", _) => Value::Text(value.text()),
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
                        let separator = arg(0).text();
                        Value::List(if separator.is_empty() {
                            text.chars().map(|c| Value::Text(c.to_string())).collect()
                        } else {
                            text.split(separator.as_str())
                                .map(|part| Value::Text(part.to_owned()))
                                .collect()
                        })
                    }
                    ("replace", Value::Text(text)) => {
                        Value::Text(text.replacen(&arg(0).text(), &arg(1).text(), 1))
                    }
                    ("replaceAll", Value::Text(text)) => {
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
    /// Render hint (`frostflake.render`, or the shared `plainva.render` on
    /// disk): board/calendar/timeline/pinboard in Frostflake and Plainva.
    render: Option<String>,
    /// `render: gallery` cover property (a column id) for Gallery views.
    cover_image: Option<String>,
    /// Calendar start / Timeline start date property (a column id).
    date_field: Option<String>,
    /// Timeline end date property (a column id).
    end_field: Option<String>,
    /// Manual board column order (group values; `__UNGROUPED__` = no value).
    board_column_order: Vec<String>,
    /// Pinboard manual order of unpinned/pinned card paths.
    pinboard_order: Vec<String>,
    pinboard_pinned: Vec<String>,
}

/// A parsed base: the parts this evaluator uses.
#[derive(Debug, Clone, Default)]
pub struct Base {
    /// The vault path of the `.base` file, if known: what `this` refers to.
    path: Option<String>,
    filters: Option<Filter>,
    formulas: BTreeMap<String, String>,
    display: BTreeMap<String, String>,
    views: Vec<View>,
    /// Fields and view types read but not supported, by name.
    unsupported: Vec<String>,
}

fn yaml_text(yaml: &Yaml) -> Option<String> {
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
        let known = matches!(
            kind.as_str(),
            "table" | "list" | "cards" | "board" | "calendar" | "timeline" | "pinboard" | "gallery"
        ) || matches!(
            render_hint.as_deref(),
            Some("board" | "calendar" | "timeline" | "pinboard")
        );
        if !known {
            self.unsupported.push(format!("the {kind} view type"));
        }
        let mut view = View {
            name: yaml["name"].as_str().unwrap_or(&kind).to_owned(),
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
        } else if let Some(property) =
            yaml_text(&frostflake["groupBy"]).or_else(|| yaml_text(&plainva["groupBy"]))
        {
            view.group_by = Some((property, true));
        }
        // Render hints and per-view options (Frostflake's own namespace,
        // with Plainva's shared spelling read as well).
        view.render = render_hint;
        let hint_field =
            |key: &str| yaml_text(&frostflake[key]).or_else(|| yaml_text(&plainva[key]));
        view.date_field = hint_field("dateField");
        view.end_field = hint_field("endField");
        view.cover_image = hint_field("coverImage");
        let hint_list = |key: &str| {
            frostflake[key]
                .as_vec()
                .or_else(|| plainva[key].as_vec())
                .map(|items| items.iter().filter_map(yaml_text).collect())
                .unwrap_or_default()
        };
        view.board_column_order = hint_list("boardColumnOrder");
        view.pinboard_order = hint_list("pinboardOrder");
        view.pinboard_pinned = hint_list("pinboardPinned");
        view.limit = yaml["limit"].as_i64().and_then(|n| usize::try_from(n).ok());
        // Layout settings such as column widths change nothing in the result;
        // anything else read and not applied is reported.
        for key in ["groupOrder", "summaries"] {
            if !yaml[key].is_badvalue() {
                self.unsupported
                    .push(format!("{key} in view {}", view.name));
            }
        }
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

        // Per-type views are appended below; remember where the automatic
        // views end so one of them can be saved as its own `.base` file.
        let automatic_views = base.views.len();
        for (kind, members) in types {
            base.views.push(View {
                kind: "table".into(),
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
        let _ = automatic_views;
        base
    }

    /// The `.base` source that materialises one automatic view (index
    /// `view`) as a saved file: the automatic base's own filter, one view
    /// with the view's name, kind, columns and sort. Saving an automatic
    /// view's definition starts from exactly this text, so the definition
    /// editor's byte patches apply unchanged.
    pub fn automatic_view_source(&self, view: usize) -> Option<String> {
        let view = self.views.get(view)?;
        let mut out = String::new();
        let mut base_filters: Vec<String> = Vec::new();
        match &self.filters {
            Some(Filter::Expr(expression)) => base_filters.push(expression.clone()),
            Some(Filter::And(items)) => {
                for item in items {
                    if let Filter::Expr(expression) = item {
                        base_filters.push(expression.clone());
                    }
                }
            }
            _ => {}
        }
        if let Some(Filter::Expr(expression)) = &view.filters {
            base_filters.push(expression.clone());
        }
        if !base_filters.is_empty() {
            out.push_str("filters:\n");
            for expression in &base_filters {
                out.push_str(&format!("  - '{}'\n", expression.replace('\'', "''")));
            }
        }
        out.push_str("views:\n");
        out.push_str(&format!("  - type: {}\n", yaml_scalar(&view.kind)));
        out.push_str(&format!("    name: {}\n", yaml_scalar(&view.name)));
        out.push_str("    order:\n");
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
        if let Some((property, ascending)) = &view.group_by {
            out.push_str("    groupBy:\n");
            out.push_str(&format!(
                "      property: {}\n        direction: {}\n",
                yaml_scalar(property),
                if *ascending { "ASC" } else { "DESC" }
            ));
        }
        let mut hints: Vec<String> = Vec::new();
        if let Some(render) = &view.render {
            hints.push(format!("render: {}", yaml_scalar(render)));
        }
        if let Some(field) = &view.date_field {
            hints.push(format!("dateField: {}", yaml_scalar(field)));
        }
        if let Some(field) = &view.end_field {
            hints.push(format!("endField: {}", yaml_scalar(field)));
        }
        if let Some(field) = &view.cover_image {
            hints.push(format!("coverImage: {}", yaml_scalar(field)));
        }
        for list in [
            ("boardColumnOrder", &view.board_column_order),
            ("pinboardOrder", &view.pinboard_order),
            ("pinboardPinned", &view.pinboard_pinned),
        ] {
            if !list.1.is_empty() {
                let block = list
                    .1
                    .iter()
                    .map(|item| format!("\n        - {}", yaml_scalar(item)))
                    .collect::<String>();
                hints.push(format!("{}:{}", list.0, block));
            }
        }
        if !hints.is_empty() {
            out.push_str("    frostflake:\n");
            for hint in hints {
                out.push_str(&format!("      {hint}\n"));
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
    #[serde(rename = "type")]
    pub kind: String,
}

/// A view's result.
#[derive(Debug, Serialize, PartialEq)]
pub struct QueryResult {
    pub views: Vec<ViewInfo>,
    pub view: usize,
    /// The current view's `groupBy` property (column id), or null.
    #[serde(rename = "groupBy")]
    pub group_by: Option<String>,
    /// The current view's effective kind: the render hint (board, calendar,
    /// timeline, pinboard) when set, else the on-disk `type` (gallery
    /// views report `cards`; the UI labels them Gallery by name).
    pub render: Option<String>,
    /// Gallery cover property (column id), or null.
    #[serde(rename = "coverImage")]
    pub cover_image: Option<String>,
    /// Calendar/timeline start date property (column id), or null.
    #[serde(rename = "dateField")]
    pub date_field: Option<String>,
    /// Timeline end date property (column id), or null.
    #[serde(rename = "endField")]
    pub end_field: Option<String>,
    /// Manual board column order; empty = the group order as evaluated.
    #[serde(rename = "boardColumnOrder")]
    pub board_column_order: Vec<String>,
    /// Pinboard manual orders; empty = evaluated order.
    #[serde(rename = "pinboardOrder")]
    pub pinboard_order: Vec<String>,
    #[serde(rename = "pinboardPinned")]
    pub pinboard_pinned: Vec<String>,
    pub columns: Vec<Column>,
    pub groups: Vec<Group>,
    /// Matching notes before the view's limit.
    pub total: usize,
    /// What this base uses that is not supported, in words, without
    /// duplicates.
    pub unsupported: Vec<String>,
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
        let mut unsupported: Vec<String> = self.unsupported.clone();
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
        for row in rows {
            let base_ok = self
                .filters
                .as_ref()
                .is_none_or(|filter| matches(filter, row, &mut note));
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
        let mut value_of = |id: &str, row: &RowRef| -> Value {
            match self.scope(row, rows, this, now_ms).eval(&column_expr(id)) {
                Ok(value) => value,
                Err(error) => {
                    note(format!("{id}: {error}"));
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
        let mut groups: Vec<(Value, Vec<ResultRow>)> = Vec::new();
        for (_, group, row) in keyed {
            let cells = order.iter().map(|id| value_of(id, row).to_json()).collect();
            let result = ResultRow {
                path: row.path.to_string(),
                cells,
            };
            let key = group.unwrap_or(Value::Null);
            let key = if key.is_empty() { Value::Null } else { key };
            match groups.iter_mut().find(|(k, _)| equal(k, &key)) {
                Some((_, rows)) => rows.push(result),
                None => groups.push((key, vec![result])),
            }
        }
        if let Some((_, ascending)) = &view.group_by {
            groups.sort_by(|a, b| {
                let order = sort_order(&a.0, &b.0);
                if *ascending || a.0.is_empty() || b.0.is_empty() {
                    order
                } else {
                    order.reverse()
                }
            });
        }
        QueryResult {
            views: self
                .views
                .iter()
                .map(|view| ViewInfo {
                    name: view.name.clone(),
                    kind: view.kind.clone(),
                })
                .collect(),
            view: index,
            group_by: self.views[index]
                .group_by
                .as_ref()
                .map(|(property, _)| property.clone()),
            render: self.views[index].render.clone(),
            cover_image: self.views[index].cover_image.clone(),
            date_field: self.views[index].date_field.clone(),
            end_field: self.views[index].end_field.clone(),
            board_column_order: self.views[index].board_column_order.clone(),
            pinboard_order: self.views[index].pinboard_order.clone(),
            pinboard_pinned: self.views[index].pinboard_pinned.clone(),
            columns: order
                .iter()
                .map(|id| Column {
                    id: id.clone(),
                    name: column_name(id, &self.display),
                })
                .collect(),
            groups: groups
                .into_iter()
                .map(|(key, rows)| Group {
                    key: key.to_json(),
                    rows,
                })
                .collect(),
            total,
            unsupported,
        }
    }
}

/// The request [`query_json`] reads.
#[derive(Debug, Deserialize)]
pub struct QueryRequest {
    /// The `.base` file's text; absent for the automatic base.
    #[serde(default)]
    pub base: Option<String>,
    /// The `.base` file's vault path, which `this` refers to. Absent when
    /// the caller does not know it: `this` is then null.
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

// ---------------------------------------------------------------------------
// View-definition editing

/// One edit of a saved base's view definition. `None` leaves a field alone;
/// `limit: Some(None)` removes the limit. Expressions in `filters` are
/// written as an `and:` list, the same form the evaluator reads.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Deserialize)]
pub struct ViewEdit {
    pub view: usize,
    pub kind: Option<String>,
    pub name: Option<String>,
    pub filters: Option<Vec<String>>,
    pub order: Option<Vec<String>>,
    /// YAML `groupOrder`; an empty list removes the key.
    #[serde(rename = "groupOrder")]
    pub group_order: Option<Vec<String>>,
    /// The view's `groupBy` property (a column id such as `note.status`);
    /// Absent leaves the key alone; `null` removes it; a string sets it.
    #[serde(default, deserialize_with = "de_group_by", rename = "groupBy")]
    pub group_by: Option<Option<String>>,
    pub sort: Option<Vec<(String, bool)>>,
    /// The view's `frostflake.render` hint: board/calendar/timeline/
    /// pinboard, or `gallery` with on-disk `type: cards`. Absent leaves
    /// the hint alone; `null` removes the `render` key (the on-disk
    /// `type` then decides alone).
    #[serde(default, deserialize_with = "de_group_by", rename = "render")]
    pub render: Option<Option<String>>,
    /// `frostflake.dateField` (calendar/timeline start). Same null rule.
    #[serde(default, deserialize_with = "de_group_by", rename = "dateField")]
    pub date_field: Option<Option<String>>,
    /// `frostflake.endField` (timeline end). Same null rule.
    #[serde(default, deserialize_with = "de_group_by", rename = "endField")]
    pub end_field: Option<Option<String>>,
    /// `frostflake.coverImage` (gallery cover). Same null rule.
    #[serde(default, deserialize_with = "de_group_by", rename = "coverImage")]
    pub cover_image: Option<Option<String>>,
    /// `frostflake.boardColumnOrder`; an empty list removes the key.
    #[serde(rename = "boardColumnOrder")]
    pub board_column_order: Option<Vec<String>>,
    /// `frostflake.pinboardOrder`; an empty list removes the key.
    #[serde(rename = "pinboardOrder")]
    pub pinboard_order: Option<Vec<String>>,
    /// `frostflake.pinboardPinned`; an empty list removes the key.
    #[serde(rename = "pinboardPinned")]
    pub pinboard_pinned: Option<Vec<String>>,
    /// Absent leaves the key alone; `null` removes it; a number sets it.
    #[serde(default, deserialize_with = "de_limit")]
    pub limit: Option<Option<usize>>,
}

fn de_group_by<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::<String>::deserialize(deserializer)?))
}

fn de_limit<'de, D>(deserializer: D) -> Result<Option<Option<usize>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::<usize>::deserialize(deserializer)?))
}

/// A byte patch: replace `start..end` with `replacement`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BasePatch {
    pub start: usize,
    pub end: usize,
    pub replacement: String,
}

fn yaml_scalar(text: &str) -> String {
    let needs = text.is_empty()
        || text.trim() != text
        || text.contains([':', '#', '\n', '\r', '"', '\''])
        || text.starts_with(['-', '?', '!', '&', '*', '{', '[', '|', '>', '%', '@', '`']);
    if needs {
        format!("'{}'", text.replace('\'', "''"))
    } else {
        text.to_owned()
    }
}

fn line_at(lines: &[&str], start: usize, end: usize, key: &str) -> Option<usize> {
    (start..end).find(|&index| {
        let line = lines[index].trim_end_matches(['\n', '\r']);
        line.trim_start()
            .strip_prefix(key)
            .is_some_and(|rest| rest.starts_with(':'))
            && line.len() - line.trim_start().len() == 4
    })
}

/// The byte offset of a line in `source`.
fn offset(lines: &[&str], index: usize) -> usize {
    lines[..index].iter().map(|line| line.len()).sum()
}

/// The end of a key's YAML block: the next key at the same indentation, or
/// the end of the view.
fn block_end(lines: &[&str], start: usize, end: usize) -> usize {
    (start + 1..end)
        .find(|&index| {
            let line = lines[index].trim_end_matches(['\n', '\r']);
            let indent = line.len() - line.trim_start().len();
            indent <= 4 && !line.trim_start().starts_with('-')
        })
        .unwrap_or(end)
}

fn render_value(key: &str, edit: &ViewEdit, first: bool) -> Option<String> {
    let indent = if first { "  - " } else { "    " };
    let plain = |text: String| format!("{indent}{key}: {text}\n");
    match key {
        "type" => edit.kind.as_ref().map(|text| plain(yaml_scalar(text))),
        "name" => edit.name.as_ref().map(|text| plain(yaml_scalar(text))),
        "limit" => match edit.limit {
            None => None,
            Some(None) => Some(String::new()),
            Some(Some(value)) => Some(plain(value.to_string())),
        },
        "filters" => edit.filters.as_ref().map(|items| {
            let mut out = format!("{indent}filters:\n");
            for item in items {
                out.push_str(&format!("{indent}  - '{}'\n", item.replace('\'', "''")));
            }
            out
        }),
        "order" => edit.order.as_ref().map(|items| {
            let mut out = format!("{indent}order:\n");
            for item in items {
                out.push_str(&format!("      - {}\n", yaml_scalar(item)));
            }
            out
        }),
        "groupBy" => match edit.group_by.as_ref() {
            None => None,
            Some(None) => Some(String::new()),
            Some(Some(property)) => Some(format!(
                "{indent}groupBy:\n{indent}  property: {}\n",
                yaml_scalar(property)
            )),
        },
        "groupOrder" => match edit.group_order.as_ref() {
            None => None,
            Some(items) if items.is_empty() => Some(String::new()),
            Some(items) => {
                let mut out = format!("{indent}groupOrder:\n");
                for item in items {
                    out.push_str(&format!("      - {}\n", yaml_scalar(item)));
                }
                Some(out)
            }
        },
        "frostflake" => {
            let mut lines: Vec<String> = Vec::new();
            let mut scalar = |key: &str, value: &Option<Option<String>>| {
                if let Some(Some(text)) = value {
                    lines.push(format!("{indent}  {key}: {}", yaml_scalar(text)));
                }
            };
            scalar("render", &edit.render);
            scalar("dateField", &edit.date_field);
            scalar("endField", &edit.end_field);
            scalar("coverImage", &edit.cover_image);
            let mut list = |key: &str, value: &Option<Vec<String>>| {
                if let Some(items) = value {
                    if items.is_empty() {
                        lines.push(format!("__REMOVE__{key}"));
                    } else {
                        lines.push(format!("{indent}  {key}:"));
                        for item in items {
                            lines.push(format!("{indent}    - {}", yaml_scalar(item)));
                        }
                    }
                }
            };
            list("boardColumnOrder", &edit.board_column_order);
            list("pinboardOrder", &edit.pinboard_order);
            list("pinboardPinned", &edit.pinboard_pinned);
            if lines.is_empty() {
                None
            } else {
                Some(format!("{indent}frostflake:\n{}\n", lines.join("\n")))
            }
        }
        "sort" => edit.sort.as_ref().map(|items| {
            let mut out = format!("{indent}sort:\n");
            for (property, ascending) in items {
                out.push_str(&format!(
                    "      - property: {}\n        direction: {}\n",
                    yaml_scalar(property),
                    if *ascending { "asc" } else { "desc" }
                ));
            }
            out
        }),
        _ => None,
    }
}

/// Plans the smallest set of byte patches that applies `edit` to a saved
/// base. Only the edited keys are replaced: unknown keys, comments, other
/// views and line endings outside those spans stay byte-for-byte.
/// The `.base` source materialising automatic view `view` over `notes`
/// (the same notes the automatic query saw), or an error in words when the
/// view does not exist. Saving an automatic view's definition starts from
/// exactly this text.
pub fn automatic_view_source_for(notes: &[NoteInput], view: usize) -> Result<String, String> {
    Base::automatic(notes)
        .automatic_view_source(view)
        .ok_or_else(|| "this automatic base has no such view".to_owned())
}

pub fn plan_view_edit(source: &str, edit: &ViewEdit) -> Result<Vec<BasePatch>, String> {
    let lines: Vec<&str> = source.split_inclusive('\n').collect();
    let views_line = lines
        .iter()
        .position(|line| line.trim_end_matches(['\n', '\r']) == "views:")
        .ok_or("this base has no views")?;
    let is_view = |index: usize| {
        let line = lines[index].trim_end_matches(['\n', '\r']);
        line.starts_with("  - ") && line.len() > 4
    };
    let starts: Vec<usize> = (views_line + 1..lines.len())
        .filter(|&index| is_view(index))
        .collect();
    let start = *starts.get(edit.view).ok_or("this base has no such view")?;
    let end = starts.get(edit.view + 1).copied().unwrap_or_else(|| {
        (start + 1..lines.len())
            .find(|&index| {
                let line = lines[index].trim_end_matches(['\n', '\r']);
                !line.is_empty() && line.len() - line.trim_start().len() == 0
            })
            .unwrap_or(lines.len())
    });

    let mut patches = Vec::new();
    // The `frostflake.render` family cannot be planned one key at a time
    // across two different keys (`type` and the hint block) the way the
    // other keys are. But the UI sends the view's desired kind together
    // with the whole hint set, so plan the pair here as one edit: rewrite
    // the on-disk `type` from the kind (board/calendar/timeline/pinboard
    // store `table`; gallery stores `cards`; the rest store themselves)
    // and replace the whole `frostflake:` block (removing it when no hint
    // survives). A `plainva:` block is never touched: when one carries
    // the render we keep the disk type `table` and leave the hint there.
    {
        let plainva_present = line_at(&lines, start, end, "plainva").is_some();
        let frostflake_at = line_at(&lines, start, end, "frostflake");
        let wants_render = edit.kind.is_some() || edit.render.is_some();
        if wants_render {
            let disk_type = edit.kind.as_deref().map(|kind| match kind {
                "board" | "calendar" | "timeline" | "pinboard" | "graph" => "table",
                "gallery" => "cards",
                other => other,
            });
            let mut hints: Vec<String> = Vec::new();
            let mut scalar = |key: &str, value: &Option<Option<String>>| {
                if let Some(Some(text)) = value {
                    hints.push(format!("      {key}: {}", yaml_scalar(text)));
                }
            };
            scalar("render", &edit.render);
            scalar("dateField", &edit.date_field);
            scalar("endField", &edit.end_field);
            scalar("coverImage", &edit.cover_image);
            let mut list = |key: &str, value: &Option<Vec<String>>| {
                if let Some(items) = value
                    && !items.is_empty()
                {
                    hints.push(format!("      {key}:"));
                    for item in items {
                        hints.push(format!("        - {}", yaml_scalar(item)));
                    }
                }
            };
            list("boardColumnOrder", &edit.board_column_order);
            list("pinboardOrder", &edit.pinboard_order);
            list("pinboardPinned", &edit.pinboard_pinned);
            let affinity =
                disk_type.is_some() || !hints.is_empty() || matches!(edit.render, Some(None));
            if affinity && !plainva_present {
                if let Some(disk) = disk_type
                    && is_view(start)
                {
                    let line = lines[start].trim_end_matches(['\n', '\r']);
                    if line
                        .strip_prefix("  - ")
                        .and_then(|rest| rest.strip_prefix("type:"))
                        .is_some()
                    {
                        let from = offset(&lines, start) + 4;
                        let to = offset(&lines, start + 1);
                        let replacement = format!("type: {}\n", yaml_scalar(disk));
                        if source[from..to] != replacement {
                            patches.push(BasePatch {
                                start: from,
                                end: to,
                                replacement,
                            });
                        }
                    }
                }
                let block = if hints.is_empty() {
                    String::new()
                } else {
                    format!("    frostflake:\n{}\n", hints.join("\n"))
                };
                match frostflake_at {
                    Some(index) => {
                        let stop = block_end(&lines, index, end);
                        let from = offset(&lines, index);
                        let to = offset(&lines, stop);
                        if source[from..to] != block {
                            patches.push(BasePatch {
                                start: from,
                                end: to,
                                replacement: block,
                            });
                        }
                    }
                    None if !hints.is_empty() => {
                        let mut insert = end;
                        while insert > start && lines[insert - 1].trim().is_empty() {
                            insert -= 1;
                        }
                        patches.push(BasePatch {
                            start: offset(&lines, insert),
                            end: offset(&lines, insert),
                            replacement: block,
                        });
                    }
                    None => {}
                }
            }
        }
    }
    for key in [
        "type",
        "name",
        "filters",
        "order",
        "groupOrder",
        "groupBy",
        "sort",
        "limit",
    ] {
        // `type` is planned with the frostflake block above whenever a
        // render edit is present; planning it again here would rewrite
        // the on-disk spelling from the UI kind (board -> table) twice.
        if key == "type" && (edit.render.is_some() || edit.kind.is_some()) {
            continue;
        }
        // The first key of a view shares its line with the list dash.
        let first = key == "type" && is_view(start);
        let Some(replacement) = render_value(key, edit, first) else {
            continue;
        };
        let found = if first {
            let line = lines[start].trim_end_matches(['\n', '\r']);
            line.strip_prefix("  - ")
                .and_then(|rest| rest.strip_prefix("type:"))
                .map(|_| start)
        } else {
            line_at(&lines, start, end, key)
        };
        match found {
            Some(index) => {
                let stop = block_end(&lines, index, end);
                let mut from = offset(&lines, index);
                let mut replacement = replacement;
                if key == "type" && index == start {
                    // Keep the leading `  - ` of the first key of the view.
                    from += 4;
                    replacement = replacement.trim_start_matches("  - ").to_owned();
                }
                let to = offset(&lines, stop);
                if source[from..to] != replacement {
                    patches.push(BasePatch {
                        start: from,
                        end: to,
                        replacement,
                    });
                }
            }
            None => {
                // Add a key that was not there at the end of the view block,
                // before any trailing blank line.
                let mut insert = end;
                while insert > start && lines[insert - 1].trim().is_empty() {
                    insert -= 1;
                }
                if !replacement.is_empty() {
                    patches.push(BasePatch {
                        start: offset(&lines, insert),
                        end: offset(&lines, insert),
                        replacement,
                    });
                }
            }
        }
    }
    patches.sort_by_key(|patch| patch.start);
    Ok(patches)
}
