//! Structured note metadata without I/O: frontmatter, tags, and links.
//!
//! Parsing never changes or rejects a note. Frontmatter that is not valid YAML
//! is returned raw with the parse error, and the rest of the note is still
//! read. Byte offsets refer to the original source, including a BOM.

use std::ops::Range;

use pkm_core::task_dates::parse_clock;
use pkm_objects::{PropertyKindMismatch, TypeSet, property_value};
use pkm_syntax::front;
use pkm_syntax::parsed::with_parsed;
use pkm_syntax::query::{LinkKind as QueryLinkKind, LinkQuery};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use unicode_normalization::UnicodeNormalization;
use yaml_rust2::{Yaml, YamlLoader};

/// The frontmatter block at the start of a note.
#[derive(Debug, Serialize, PartialEq)]
pub struct Frontmatter {
    /// Byte range of the whole block, both `---` lines included.
    pub start_byte: usize,
    pub end_byte: usize,
    /// The YAML between the delimiters, exactly as written.
    pub raw: String,
    /// The parsed mapping, when the YAML is a valid mapping.
    pub value: Option<Value>,
    /// Why `value` is missing.
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LinkKind {
    /// `[[target]]`
    Wikilink,
    /// `![[target]]`
    Embed,
    /// `[text](target.md)` to a relative path
    Markdown,
}

/// A link in the note body.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Link {
    pub kind: LinkKind,
    /// The note part of the target, without heading, block, or alias.
    pub target: String,
    /// `#Heading` in the target, without `#`.
    pub heading: Option<String>,
    /// `#^block` in the target, without `#^`.
    pub block: Option<String>,
    /// `|alias` of a wikilink or the text of a Markdown link.
    pub alias: Option<String>,
    pub start_byte: usize,
    pub end_byte: usize,
}

fn yaml_to_json(yaml: &Yaml) -> Value {
    match yaml {
        Yaml::Real(text) => text
            .parse::<f64>()
            .ok()
            .and_then(serde_json::Number::from_f64)
            .map_or_else(|| Value::String(text.clone()), Value::Number),
        Yaml::Integer(number) => Value::from(*number),
        Yaml::String(text) => Value::String(text.clone()),
        Yaml::Boolean(flag) => Value::Bool(*flag),
        Yaml::Array(items) => Value::Array(items.iter().map(yaml_to_json).collect()),
        Yaml::Hash(entries) => {
            let mut object = Map::new();
            for (key, value) in entries {
                let key = match key {
                    Yaml::String(text) | Yaml::Real(text) => text.clone(),
                    Yaml::Integer(number) => number.to_string(),
                    Yaml::Boolean(flag) => flag.to_string(),
                    Yaml::Null => "null".to_owned(),
                    _ => continue,
                };
                object.insert(key, yaml_to_json(value));
            }
            Value::Object(object)
        }
        Yaml::Alias(_) | Yaml::Null | Yaml::BadValue => Value::Null,
    }
}

/// Reads the frontmatter block, if the note starts with one.
pub fn frontmatter(source: &str) -> Option<Frontmatter> {
    let found = front::block(source)?;
    let raw = source[found.body.clone()].to_owned();
    let (value, error) = match YamlLoader::load_from_str(&raw) {
        Ok(documents) => match documents.first() {
            None => (Some(Value::Object(Map::new())), None),
            Some(document @ Yaml::Hash(_)) => (Some(yaml_to_json(document)), None),
            Some(Yaml::Null) => (Some(Value::Object(Map::new())), None),
            Some(_) => (None, Some("frontmatter is not a mapping".to_owned())),
        },
        Err(error) => (None, Some(error.to_string())),
    };
    Some(Frontmatter {
        start_byte: found.start,
        end_byte: found.end(),
        raw,
        value,
        error,
    })
}

/// Normalizes a tag name (see `docs/tags.md`): trimmed, no leading `#`,
/// Unicode NFC, split at `/` into trimmed segments with the empty ones
/// dropped, each lowercased. The empty string is no tag.
pub fn normalize_tag(tag: &str) -> String {
    let composed: String = tag.trim().trim_start_matches('#').nfc().collect();
    let mut name = String::with_capacity(composed.len());
    for segment in composed.split('/').map(str::trim) {
        if segment.is_empty() {
            continue;
        }
        if !name.is_empty() {
            name.push('/');
        }
        name.push_str(&segment.to_lowercase());
    }
    name
}

/// How a tag filter matches tag names.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TagMatch {
    /// The filter's own name and every name below it: `project` matches
    /// `project/alpha`, never `projects`.
    #[default]
    Descendants,
    /// The filter's own name only.
    Exact,
}

/// Whether the normalized tag name `tag` passes the normalized `filter`.
/// The one rule for listing, search, tasks, Bases, and the tag tree.
pub fn tag_matches(tag: &str, filter: &str, mode: TagMatch) -> bool {
    if filter.is_empty() {
        return false;
    }
    match mode {
        TagMatch::Exact => tag == filter,
        TagMatch::Descendants => tag
            .strip_prefix(filter)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/')),
    }
}

/// Whether any of the note's normalized `tags` passes every filter.
pub fn tags_pass(tags: &[String], filters: &[String], mode: TagMatch) -> bool {
    filters
        .iter()
        .all(|filter| tags.iter().any(|tag| tag_matches(tag, filter, mode)))
}

/// Byte ranges of inline code spans in one line.
fn code_spans(line: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let bytes = line.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != b'`' {
            index += 1;
            continue;
        }
        let run = bytes[index..]
            .iter()
            .take_while(|byte| **byte == b'`')
            .count();
        let fence = &line[index..index + run];
        match line[index + run..].find(fence) {
            Some(close) => {
                let end = index + run + close + run;
                spans.push((index, end));
                index = end;
            }
            None => index += run,
        }
    }
    spans
}

/// Body lines outside frontmatter and fenced code, with inline code removed
/// (replaced by spaces so byte offsets stay valid).
pub(crate) fn prose_lines(source: &str) -> Vec<(usize, String)> {
    let from = front::block(source).map_or(
        if source.starts_with('\u{feff}') { 3 } else { 0 },
        |found| found.end(),
    );
    let mut fenced = false;
    let mut result = Vec::new();
    for range in front::line_ranges(source, from..source.len()) {
        let (start, line) = (range.start, front::content(source, &range));
        let trimmed = line.trim_start_matches(' ');
        if line.len() - trimmed.len() <= 3
            && (trimmed.starts_with("```") || trimmed.starts_with("~~~"))
        {
            fenced = !fenced;
            continue;
        }
        if fenced {
            continue;
        }
        let mut text = line.to_owned();
        for (from, to) in code_spans(line) {
            text.replace_range(from..to, &" ".repeat(to - from));
        }
        // Drop HTML comments on one line; multi-line comments stay text.
        while let Some(open) = text.find("<!--") {
            let Some(close) = text[open..].find("-->") else {
                break;
            };
            let end = open + close + 3;
            text.replace_range(open..end, &" ".repeat(end - open));
        }
        result.push((start, text));
    }
    result
}

/// Tags from the frontmatter (`tags` or `tag`, as a list or a string separated
/// by commas or spaces) and inline `#tags` in prose, normalized, sorted, and
/// without duplicates. A heading marker or `#123` is not a tag.
pub fn tags(source: &str) -> Vec<String> {
    let mut found = frontmatter_tags(source);
    with_parsed(source, |parsed| {
        found.extend(
            parsed
                .tags()
                .into_iter()
                .map(|tag| normalize_tag(&tag.name)),
        );
    });
    found.retain(|tag| !tag.is_empty());
    found.sort();
    found.dedup();
    found
}

/// Tags named by the `tags` or `tag` frontmatter keys.
pub fn frontmatter_tags(source: &str) -> Vec<String> {
    let mut found = Vec::new();
    if let Some(Frontmatter {
        value: Some(Value::Object(object)),
        ..
    }) = frontmatter(source)
    {
        for key in ["tags", "tag"] {
            match object.get(key) {
                Some(Value::Array(items)) => {
                    found.extend(items.iter().filter_map(Value::as_str).map(normalize_tag));
                }
                Some(Value::String(text)) => found.extend(
                    text.split([',', ' '])
                        .filter(|part| !part.trim().is_empty())
                        .map(normalize_tag),
                ),
                _ => {}
            }
        }
    }
    found
}

pub(crate) fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%'
            && let Some(hex) = text.get(index + 1..index + 3)
            && let Ok(byte) = u8::from_str_radix(hex, 16)
        {
            decoded.push(byte);
            index += 3;
            continue;
        }
        decoded.push(bytes[index]);
        index += 1;
    }
    String::from_utf8(decoded).unwrap_or_else(|_| text.to_owned())
}

fn known_extension(target: &str, extensions: &[&str]) -> bool {
    std::path::Path::new(target)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            extensions
                .iter()
                .any(|known| extension.eq_ignore_ascii_case(known))
        })
}

/// One tree link as the metadata [`Link`] callers already use: the whole
/// link's byte range, the note part of the target, and the subpath split.
fn link_from_query(link: LinkQuery, extensions: &[&str]) -> Option<Link> {
    let (kind, target) = match link.kind {
        QueryLinkKind::Wiki => (LinkKind::Wikilink, link.target),
        QueryLinkKind::Embed => (LinkKind::Embed, link.target),
        QueryLinkKind::Markdown | QueryLinkKind::Image => {
            let raw = link
                .target
                .strip_prefix('<')
                .and_then(|target| target.strip_suffix('>'))
                .unwrap_or(&link.target);
            if raw.is_empty()
                || raw.contains("://")
                || raw.starts_with("mailto:")
                || raw.starts_with('#')
            {
                return None;
            }
            let decoded = percent_decode(raw);
            if !known_extension(&decoded, extensions) {
                return None;
            }
            (LinkKind::Markdown, decoded)
        }
    };
    let (heading, block) = match link.subpath {
        Some(subpath) if subpath.starts_with('^') => (None, Some(subpath[1..].to_owned())),
        Some(subpath) => (Some(subpath), None),
        None => (None, None),
    };
    Some(Link {
        kind,
        target,
        heading,
        block,
        alias: link.alias,
        start_byte: link.range.start,
        end_byte: link.range.end,
    })
}

/// Wikilinks, embeds, and relative Markdown links in prose, in source order.
/// Links inside code, comments, and frontmatter are ignored. External URLs
/// are not note links.
pub fn links(source: &str) -> Vec<Link> {
    links_to(source, &["md"])
}

/// Like [`links`], with Markdown links to a file whose extension is one of
/// `extensions` (compared ignoring case), such as `["md", "csv"]` for
/// links to notes and sheets. Wikilinks and embeds are found whatever
/// they name.
pub fn links_to(source: &str, extensions: &[&str]) -> Vec<Link> {
    with_parsed(source, |parsed| {
        parsed
            .links()
            .into_iter()
            .filter_map(|link| link_from_query(link, extensions))
            .collect()
    })
}

/// The wikilinks in a note's property values, in order, each with the name
/// of its property. A list gives every one of its items, whatever is nested
/// in them. They have no place in the text here: a host may know a note's
/// properties without it.
pub fn property_links(properties: &Map<String, Value>) -> Vec<(&str, Link)> {
    fn collect<'a>(key: &'a str, value: &Value, found: &mut Vec<(&'a str, Link)>) {
        match value {
            Value::String(text) if text.contains("[[") => {
                found.extend(links_to(text, &[]).into_iter().map(|link| (key, link)));
            }
            Value::Array(items) => items.iter().for_each(|item| collect(key, item, found)),
            Value::Object(object) => object.values().for_each(|item| collect(key, item, found)),
            _ => {}
        }
    }
    let mut found = Vec::new();
    for (key, value) in properties {
        collect(key, value, &mut found);
    }
    found
}

/// The target of a relative Markdown link or image to any file, such as an
/// attachment: `[text](path)` or `![alt](path)` in prose.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct RelativeTarget {
    /// The path part, percent-decoded, without `#anchor`.
    pub path: String,
    /// Byte range of the path part as written (inside `<…>` when angled).
    pub start_byte: usize,
    pub end_byte: usize,
    /// The target is written as `<…>`.
    pub angle: bool,
}

/// Relative Markdown link and image targets in prose, in source order.
/// External URLs, `mailto:`, in-note anchors, and vault-absolute `/` paths
/// are skipped.
pub fn relative_targets(source: &str) -> Vec<RelativeTarget> {
    let mut found = Vec::new();
    for (start, line) in prose_lines(source) {
        let mut index = 0;
        while index < line.len() {
            let rest = &line[index..];
            if rest.starts_with("[[") {
                index += 2;
                continue;
            }
            if rest.starts_with('[')
                && let Some(text_end) = rest.find("](")
                && let Some(target_end) = rest[text_end + 2..].find(')')
                && !rest[1..text_end].contains('[')
            {
                let inner_start = text_end + 2;
                let inner = &rest[inner_start..inner_start + target_end];
                let leading = inner.len() - inner.trim_start().len();
                let trimmed = inner.trim();
                let (raw, offset, angle) = match trimmed
                    .strip_prefix('<')
                    .and_then(|value| value.strip_suffix('>'))
                {
                    Some(angled) => (angled, leading + 1, true),
                    None => (trimmed, leading, false),
                };
                let raw = &raw[..raw.find('#').unwrap_or(raw.len())];
                let external = raw.contains("://")
                    || raw.starts_with("mailto:")
                    || raw.starts_with('/')
                    || raw.is_empty();
                if !external {
                    let from = start + index + inner_start + offset;
                    found.push(RelativeTarget {
                        path: percent_decode(raw),
                        start_byte: from,
                        end_byte: from + raw.len(),
                        angle,
                    });
                }
                index += inner_start + target_end + 1;
                continue;
            }
            index += rest.chars().next().map_or(1, char::len_utf8);
        }
    }
    found
}

/// A checkbox task line.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Task {
    /// 1-based line number.
    pub line: usize,
    /// Byte range of the line without its line ending.
    pub start_byte: usize,
    pub end_byte: usize,
    /// `open` for `[ ]`, `done` for `[x]`/`[X]`, `cancelled` for `[-]`,
    /// `in_progress` for `[/]`, otherwise the character itself. The JSON
    /// name is `status`, the name the task contract uses.
    #[serde(rename = "status")]
    pub state: String,
    /// Display text: the text after the checkbox with every recognized
    /// inline field, emoji field, and (under a global filter) the filter
    /// tag removed, and whitespace collapsed to single spaces. A trailing
    /// block id (`^id`) stays, as written.
    pub text: String,
    /// `[due:: YYYY-MM-DD]`, `(due:: YYYY-MM-DD)`, or `📅 YYYY-MM-DD`.
    pub due: Option<String>,
    /// `[scheduled:: ...]` / `(scheduled:: ...)` or `⏳ YYYY-MM-DD`.
    pub scheduled: Option<String>,
    /// `[start:: ...]` / `(start:: ...)` or `🛫 YYYY-MM-DD`.
    pub start: Option<String>,
    /// `[time:: HH:MM]`: the hour on the day of those dates.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time: Option<String>,
    /// `[created:: ...]` / `(created:: ...)` or `➕ YYYY-MM-DD`.
    pub created: Option<String>,
    /// `[completion:: ...]` / `(completion:: ...)` or `✅ YYYY-MM-DD`.
    pub completion: Option<String>,
    /// `highest`, `high`, `medium`, `low`, or `lowest`, from
    /// `[priority:: ...]` / `(priority:: ...)` or the priority emojis
    /// `🔺` `⏫` `🔼` `⏬` `🔽`.
    pub priority: Option<String>,
    /// `[repeat:: every week]` / `(repeat:: ...)` or `🔁 every week`.
    pub repeat: Option<String>,
    /// `[cancelled:: ...]` / `(cancelled:: ...)` or `❌ YYYY-MM-DD`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<String>,
    /// `[id:: abc]` or `🆔 abc`: the name other tasks depend on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// `[dependsOn:: a, b]` or `⛔ a,b`: ids that must be done first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub depends_on: Vec<String>,
    /// `[onCompletion:: delete]` or `🏁 delete`: `keep` or `delete`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_completion: Option<String>,
    /// Date fields whose written value is not a real date, by name.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub invalid_dates: Vec<String>,
    /// Columns of indentation before the list marker (a tab counts as four).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub indent: usize,
    /// Whether the task is a note of its own (an object of type Task):
    /// then its fields are the note's properties and the byte range is
    /// empty. See [`crate::task_objects`].
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub object: bool,
    /// Inline tags on the line, normalized; under a global filter, without
    /// the filter tag itself.
    pub tags: Vec<String>,
    /// Whether another task of the note says exactly the same: then only its
    /// place in this revision tells which of them it is.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub twin: bool,
    /// The text indented under the line, without the indentation that ties
    /// it to the task; see [`detail_of`]. For an object, how its note starts.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub detail: String,
    /// Where the detail ends; 0 when there is none, and for an object.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub detail_end: usize,
}

impl Task {
    /// The end of everything that is the task: its line, and its detail.
    pub fn whole_end(&self) -> usize {
        self.end_byte.max(self.detail_end)
    }

    /// The task without where it stands.
    fn wording(&self) -> Self {
        Self {
            detail: String::new(),
            detail_end: 0,
            line: 0,
            start_byte: 0,
            end_byte: 0,
            indent: 0,
            twin: false,
            invalid_dates: Vec::new(),
            tags: Vec::new(),
            ..self.clone()
        }
    }
}

/// Marks the tasks of one note that cannot be told apart by what they say.
fn mark_twins(tasks: &mut [Task]) {
    let mut seen: std::collections::HashMap<String, Vec<usize>> = Default::default();
    for (index, task) in tasks.iter().enumerate() {
        seen.entry(task.text.clone()).or_default().push(index);
    }
    for same in seen.into_values().filter(|same| same.len() > 1) {
        let words: Vec<Task> = same.iter().map(|index| tasks[*index].wording()).collect();
        for (at, index) in same.iter().enumerate() {
            tasks[*index].twin = words
                .iter()
                .enumerate()
                .any(|(other, word)| other != at && *word == words[at]);
        }
    }
}

fn is_zero(value: &usize) -> bool {
    *value == 0
}

pub(crate) fn task_state(mark: char) -> String {
    match mark {
        ' ' => "open".into(),
        'x' | 'X' => "done".into(),
        '-' => "cancelled".into(),
        '/' => "in_progress".into(),
        other => other.to_string(),
    }
}

/// The `YYYY-MM-DD`-shaped date at the start of `text` (after leading
/// spaces), if it is a real calendar date. A date-shaped token that is not
/// a real date is not a date field value, so plans never write one and
/// readers never sort by one.
pub(crate) fn date_at(text: &str) -> Option<String> {
    let candidate = text.trim_start().get(..10)?;
    let bytes = candidate.as_bytes();
    let shaped = bytes.len() == 10
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            4 | 7 => *byte == b'-',
            _ => byte.is_ascii_digit(),
        });
    if !shaped {
        return None;
    }
    let (year, month, day) = (
        candidate[..4].parse::<i32>().ok()?,
        candidate[5..7].parse::<u32>().ok()?,
        candidate[8..10].parse::<u32>().ok()?,
    );
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        _ => return None,
    };
    (1..=max_day).contains(&day).then(|| candidate.to_owned())
}

/// The inline fields a task line can carry, in either Dataview form or the
/// Tasks plugin's emoji form.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FieldKey {
    Due,
    Scheduled,
    Start,
    Time,
    Created,
    Completion,
    Priority,
    Repeat,
    Cancelled,
    Id,
    DependsOn,
    OnCompletion,
}

impl FieldKey {
    fn name(self) -> &'static str {
        match self {
            Self::Due => "due",
            Self::Scheduled => "scheduled",
            Self::Start => "start",
            Self::Time => "time",
            Self::Created => "created",
            Self::Completion => "completion",
            Self::Priority => "priority",
            Self::Repeat => "repeat",
            Self::Cancelled => "cancelled",
            Self::Id => "id",
            Self::DependsOn => "dependsOn",
            Self::OnCompletion => "onCompletion",
        }
    }

    /// The field of a lowercased Dataview key.
    fn from_name(name: &str) -> Option<Self> {
        match name {
            "cancelled" => Some(Self::Cancelled),
            "id" => Some(Self::Id),
            "dependson" => Some(Self::DependsOn),
            "oncompletion" => Some(Self::OnCompletion),
            "due" => Some(Self::Due),
            "scheduled" => Some(Self::Scheduled),
            "start" => Some(Self::Start),
            "time" => Some(Self::Time),
            "created" => Some(Self::Created),
            "completion" => Some(Self::Completion),
            "priority" => Some(Self::Priority),
            "repeat" => Some(Self::Repeat),
            _ => None,
        }
    }

    /// The emoji that carries this field, for the planner's rewrites.
    fn emoji(self) -> &'static str {
        match self {
            Self::Due => "\u{1f4c5}",          // 📅
            Self::Scheduled => "\u{23f3}",     // ⏳
            Self::Start => "\u{1f6eb}",        // 🛫
            Self::Created => "\u{2795}",       // ➕
            Self::Completion => "\u{2705}",    // ✅
            Self::Priority => "",              // one emoji per value, see below
            Self::Time => "",                  // Dataview form only
            Self::Repeat => "\u{1f501}",       // 🔁
            Self::Cancelled => "\u{274c}",     // ❌
            Self::Id => "\u{1f194}",           // 🆔
            Self::DependsOn => "\u{26d4}",     // ⛔
            Self::OnCompletion => "\u{1f3c1}", // 🏁
        }
    }
}

/// How a field occurrence is written on the line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FieldForm {
    /// `[key:: value]`
    Bracket,
    /// `(key:: value)`
    Paren,
    /// `📅 YYYY-MM-DD` and kin (emoji, a date, an optional time).
    EmojiDate,
    /// `🔁 every week`
    EmojiRepeat,
    /// A single priority emoji.
    EmojiPriority,
    /// `🆔 abc`, `⛔ a,b`, `🏁 delete`: an emoji and one word.
    EmojiWord,
}

/// One recognized inline field on a task line, with byte offsets in the
/// scanned text.
#[derive(Clone, Debug)]
struct FieldOcc {
    key: FieldKey,
    form: FieldForm,
    start: usize,
    end: usize,
    value: String,
}

const EMOJI_WORDS: [(FieldKey, &str); 3] = [
    (FieldKey::Id, "\u{1f194}"),           // 🆔
    (FieldKey::DependsOn, "\u{26d4}"),     // ⛔
    (FieldKey::OnCompletion, "\u{1f3c1}"), // 🏁
];

const EMOJI_DATES: [(FieldKey, &str); 6] = [
    (FieldKey::Cancelled, "\u{274c}"),  // ❌
    (FieldKey::Due, "\u{1f4c5}"),       // 📅
    (FieldKey::Scheduled, "\u{23f3}"),  // ⏳
    (FieldKey::Start, "\u{1f6eb}"),     // 🛫
    (FieldKey::Created, "\u{2795}"),    // ➕
    (FieldKey::Completion, "\u{2705}"), // ✅
];

const EMOJI_PRIORITIES: [(&str, &str); 5] = [
    ("\u{1f53a}", "highest"), // 🔺
    ("\u{23eb}", "high"),     // ⏫
    ("\u{1f53c}", "medium"),  // 🔼
    ("\u{23ec}", "low"),      // ⏬
    ("\u{1f53d}", "lowest"),  // 🔽
];

/// The end of `emoji` at `start` (allowing a variation selector), if any.
fn emoji_at(text: &str, start: usize, emoji: &str) -> Option<usize> {
    let rest = text.get(start..)?;
    if !rest.starts_with(emoji) {
        return None;
    }
    let mut end = start + emoji.len();
    if text[end..].starts_with('\u{fe0f}') {
        end += '\u{fe0f}'.len_utf8();
    }
    Some(end)
}

/// Whether an emoji field starts at `start`.
fn emoji_field_at(text: &str, start: usize) -> bool {
    EMOJI_PRIORITIES
        .iter()
        .any(|(emoji, _)| emoji_at(text, start, emoji).is_some())
        || EMOJI_DATES
            .iter()
            .any(|(_, emoji)| emoji_at(text, start, emoji).is_some())
        || EMOJI_WORDS
            .iter()
            .any(|(_, emoji)| emoji_at(text, start, emoji).is_some())
        || emoji_at(text, start, FieldKey::Repeat.emoji()).is_some()
}

/// Whether `[key::` / `(key::` at `start` opens a recognized field; returns
/// its key and the value range.
fn bracket_field_at(text: &str, start: usize) -> Option<(FieldKey, Range<usize>, usize)> {
    let opener = text[start..].chars().next()?;
    let closer = match opener {
        '[' => ']',
        '(' => ')',
        _ => return None,
    };
    let close = start + opener.len_utf8() + text[start + opener.len_utf8()..].find(closer)?;
    let inner = &text[start + opener.len_utf8()..close];
    let colon = inner.find("::")?;
    let key = FieldKey::from_name(inner[..colon].trim().to_lowercase().as_str())?;
    let value_start = start + opener.len_utf8() + colon + 2;
    // `[time:: 2 hours]` is somebody's own field, and stays in the words.
    if key == FieldKey::Time && parse_clock(&text[value_start..close]).is_none() {
        return None;
    }
    Some((key, value_start..close, close + 1))
}

/// The end of a `🔁` repeat value that starts at `from`: the next emoji
/// field, recognized Dataview field, `#tag`, or trailing `^id`, trimmed.
fn repeat_value_end(text: &str, from: usize) -> usize {
    let mut index = from;
    let mut end = from;
    while index < text.len() {
        let character = text[index..].chars().next().unwrap();
        let at_token = index == from || text.as_bytes()[index - 1] == b' ';
        let stops = character == '\0'
            || emoji_field_at(text, index)
            || (at_token && bracket_field_at(text, index).is_some())
            || (character == '#' && at_token)
            || (character == '^' && at_token && !text[index..].contains(' '));
        if stops {
            break;
        }
        index += character.len_utf8();
        if !character.is_whitespace() {
            end = index;
        }
    }
    end
}

/// An optional ` HH:MM` / ` HH:MM:SS` after a date at `start..` (the value
/// everywhere stays the date; the time only widens the span a rewrite or
/// the display text removes).
fn time_end(text: &str, mut end: usize) -> usize {
    let digits = |at: usize, count: usize| {
        text.get(at..at + count)
            .is_some_and(|part| part.bytes().all(|byte| byte.is_ascii_digit()))
    };
    if text[end..].starts_with(' ')
        && digits(end + 1, 2)
        && text.as_bytes().get(end + 3) == Some(&b':')
    {
        end += 6;
        if text.as_bytes().get(end) == Some(&b':') && digits(end + 1, 2) {
            end += 3;
        }
    }
    end
}

/// The end of the word value of an id-like emoji field: ids are letters,
/// digits, `-` and `_`; a dependency list joins them with commas, which
/// may have spaces around them.
fn emoji_word_end(text: &str, from: usize, list: bool) -> usize {
    let word = |at: usize| {
        at + text[at..]
            .bytes()
            .take_while(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
            .count()
    };
    let mut end = word(from);
    while list && end > from {
        let rest = &text[end..];
        let Some(after) = rest.trim_start_matches(' ').strip_prefix(',') else {
            break;
        };
        let next = text.len() - after.trim_start_matches(' ').len();
        let stop = word(next);
        if stop == next {
            break;
        }
        end = stop;
    }
    end
}

/// The parts of a line whose bytes are never a task's own fields or tags:
/// inline code, `<!-- -->` and `%% %%` comments, `[[wikilinks]]`,
/// `[links](to)` and bare web addresses. In order, without overlaps.
fn opaque_ranges(text: &str) -> Vec<Range<usize>> {
    let bytes = text.as_bytes();
    let closed = |from: usize, close: &str| {
        text[from..]
            .find(close)
            .map(|offset| from + offset + close.len())
    };
    let mut code = code_spans(text).into_iter().peekable();
    let mut found = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        while code.next_if(|(from, _)| *from < at).is_some() {}
        let rest = &bytes[at..];
        let end = match rest[0] {
            b'`' => code.next_if(|(from, _)| *from == at).map(|(_, to)| to),
            b'<' if rest.starts_with(b"<!--") => closed(at + 4, "-->"),
            b'%' if rest.starts_with(b"%%") => closed(at + 2, "%%"),
            b'[' if rest.starts_with(b"[[") => closed(at + 2, "]]"),
            b'[' => link_end(text, at),
            b':' if rest.starts_with(b"://") => {
                let scheme = bytes[..at]
                    .iter()
                    .rev()
                    .take_while(|byte| byte.is_ascii_alphanumeric())
                    .count();
                let from = at - scheme;
                let to = at
                    + rest
                        .iter()
                        .take_while(|byte| byte.is_ascii_graphic() && !b"[<`".contains(byte))
                        .count();
                if scheme > 0
                    && found
                        .last()
                        .is_none_or(|last: &Range<usize>| last.end <= from)
                {
                    found.push(from..to);
                }
                at = to;
                continue;
            }
            _ => None,
        };
        match end {
            Some(end) => {
                found.push(at..end);
                at = end;
            }
            // A run of backticks that closes nothing is one piece of text.
            None if rest[0] == b'`' => at += rest.iter().take_while(|byte| **byte == b'`').count(),
            None => at += 1,
        }
    }
    found
}

/// The end of the `[words](address)` link that starts at `start`. Two fields
/// side by side, `[due:: …](repeat:: …)`, are not a link.
fn link_end(text: &str, start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let matching = |from: usize, open: u8, close: u8| {
        let mut depth = 0usize;
        bytes[from..].iter().position(|byte| {
            depth += usize::from(*byte == open);
            depth -= usize::from(*byte == close && depth > 0);
            depth == 0
        })
    };
    let words = start + matching(start, b'[', b']')? + 1;
    if bytes.get(words) != Some(&b'(') || bracket_field_at(text, words).is_some() {
        return None;
    }
    Some(words + matching(words, b'(', b')')? + 1)
}

/// `text` with its opaque parts blanked by NULs, offsets kept: unlike
/// spaces, they also stop a value from reaching across them.
fn mask_opaque(text: &str) -> String {
    let mut masked = text.to_owned();
    for range in opaque_ranges(text) {
        let blank = "\0".repeat(range.len());
        masked.replace_range(range, &blank);
    }
    masked
}

/// The links, comments and code of a note that go on over a line's end.
fn wrapped_ranges(parsed: &pkm_syntax::parsed::Parsed) -> Vec<Range<usize>> {
    use pkm_syntax::Kind;
    let (source, tree) = (parsed.source(), parsed.tree());
    tree.nodes()
        .filter(|id| {
            matches!(
                tree.kind(*id),
                Kind::CodeSpan
                    | Kind::Comment
                    | Kind::HtmlInline
                    | Kind::Link
                    | Kind::Image
                    | Kind::Wikilink
                    | Kind::Embed
                    | Kind::InlineMath
            )
        })
        .map(|id| tree.range(id))
        .filter(|range| source[range.clone()].contains('\n'))
        .collect()
}

/// Where one of them starts on the line `start..end` and goes on below it:
/// from there on the line is opaque.
fn open_end(wrapped: &[Range<usize>], start: usize, end: usize) -> Option<usize> {
    wrapped
        .iter()
        .filter(|range| start <= range.start && range.start < end && range.end > end)
        .map(|range| range.start)
        .min()
}

/// Every recognized inline field in `text`, in order. What is shown as code,
/// in a link or in a comment is not one.
fn scan_task_fields(text: &str) -> Vec<FieldOcc> {
    let masked = mask_opaque(text);
    let mut found = Vec::new();
    let mut index = 0;
    while index < masked.len() {
        if let Some((key, value, end)) = bracket_field_at(&masked, index) {
            found.push(FieldOcc {
                key,
                form: if masked.as_bytes()[index] == b'[' {
                    FieldForm::Bracket
                } else {
                    FieldForm::Paren
                },
                start: index,
                end,
                value: text[value].trim().to_owned(),
            });
            index = end;
            continue;
        }
        if let Some((_, priority, end)) = EMOJI_PRIORITIES.iter().find_map(|(emoji, name)| {
            emoji_at(&masked, index, emoji).map(|end| (*emoji, name, end))
        }) {
            found.push(FieldOcc {
                key: FieldKey::Priority,
                form: FieldForm::EmojiPriority,
                start: index,
                end,
                value: (*priority).to_owned(),
            });
            index = end;
            continue;
        }
        if let Some((key, emoji_end)) = EMOJI_DATES
            .iter()
            .find_map(|(key, emoji)| emoji_at(&masked, index, emoji).map(|end| (*key, end)))
        {
            // Skip only the spaces between the emoji and its date.
            let date_start = masked[emoji_end..]
                .find(|character: char| character != ' ')
                .map_or(masked.len(), |offset| emoji_end + offset);
            if let Some(date) = date_at(&masked[date_start..]) {
                let end = time_end(&masked, date_start + 10);
                found.push(FieldOcc {
                    key,
                    form: FieldForm::EmojiDate,
                    start: index,
                    end,
                    value: date,
                });
                index = end;
                continue;
            }
            index = emoji_end;
            continue;
        }
        if let Some((key, emoji_end)) = EMOJI_WORDS
            .iter()
            .find_map(|(key, emoji)| emoji_at(&masked, index, emoji).map(|end| (*key, end)))
        {
            let value_start = masked.len() - masked[emoji_end..].trim_start_matches(' ').len();
            let end = emoji_word_end(&masked, value_start, key == FieldKey::DependsOn);
            if end > value_start {
                found.push(FieldOcc {
                    key,
                    form: FieldForm::EmojiWord,
                    start: index,
                    end,
                    value: masked[value_start..end].to_owned(),
                });
                index = end;
                continue;
            }
            index = emoji_end;
            continue;
        }
        if let Some(emoji_end) = emoji_at(&masked, index, FieldKey::Repeat.emoji()) {
            let value_start = masked[emoji_end..]
                .find(|character: char| character != ' ')
                .map_or(masked.len(), |offset| emoji_end + offset);
            let end = repeat_value_end(&masked, value_start);
            if end > value_start {
                found.push(FieldOcc {
                    key: FieldKey::Repeat,
                    form: FieldForm::EmojiRepeat,
                    start: index,
                    end,
                    value: masked[value_start..end].to_owned(),
                });
                index = end;
                continue;
            }
            index = emoji_end;
            continue;
        }
        index += masked[index..].chars().next().map_or(1, char::len_utf8);
    }
    found
}

pub(crate) fn priority_of(value: &str) -> Option<String> {
    let lowered = value.trim().to_lowercase();
    ["highest", "high", "medium", "low", "lowest"]
        .contains(&lowered.as_str())
        .then_some(lowered)
}

/// Whether `value` can name a task (`[A-Za-z0-9_-]+`).
pub(crate) fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// The ids of a dependency list, in order, without repeats.
pub(crate) fn id_list(value: &str) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    for id in value.split(',').map(str::trim).filter(|id| valid_id(id)) {
        if !ids.iter().any(|known| known == id) {
            ids.push(id.to_owned());
        }
    }
    ids
}

/// `keep` or `delete`, from a completion action's text.
pub(crate) fn completion_action(value: &str) -> Option<String> {
    let lowered = value.trim().to_lowercase();
    matches!(lowered.as_str(), "keep" | "delete").then_some(lowered)
}

fn field_text(occurrences: &[FieldOcc], key: FieldKey) -> Option<&str> {
    occurrences
        .iter()
        .find(|occ| occ.key == key)
        .map(|occ| occ.value.as_str())
}

/// Date fields present on the line without a real date in them.
fn invalid_dates(occurrences: &[FieldOcc]) -> Vec<String> {
    [
        FieldKey::Due,
        FieldKey::Scheduled,
        FieldKey::Start,
        FieldKey::Created,
        FieldKey::Completion,
        FieldKey::Cancelled,
    ]
    .into_iter()
    .filter(|key| {
        field_text(occurrences, *key)
            .is_some_and(|value| !value.is_empty() && date_at(value).is_none())
    })
    .map(|key| key.name().to_owned())
    .collect()
}

/// Columns of white space at the start of a line.
fn indent_of(line: &str) -> usize {
    line.chars()
        .take_while(|character| matches!(character, ' ' | '\t'))
        .map(|character| if character == '\t' { 4 } else { 1 })
        .sum()
}

fn field_date(occurrences: &[FieldOcc], key: FieldKey) -> Option<String> {
    occurrences
        .iter()
        .find(|occ| occ.key == key)
        .and_then(|occ| date_at(&occ.value))
}

/// The quote marks (`> `) a line starts with, spaces included.
fn quote_of(line: &str) -> &str {
    let mut end = 0;
    loop {
        let rest = &line[end..];
        let marks = rest.trim_start_matches(' ');
        if rest.len() - marks.len() > 3 || !marks.starts_with('>') {
            return &line[..end];
        }
        end += rest.len() - marks.len() + 1;
        if line[end..].starts_with(' ') {
            end += 1;
        }
    }
}

/// What stands under a task: see [`detail_of`].
struct Detail {
    /// The end of its last line, or the end of the task's own line.
    end: usize,
    text: String,
    /// What each of its lines starts with, up to the text.
    prefix: String,
    /// An empty line stands between the task and its detail.
    apart: bool,
}

/// The detail of the task line at `start..end`: the lines under it that are
/// indented into its list item, empty lines between them included, up to the
/// next task (`is_task`, by a line's first byte). A checklist that is no task
/// is part of it. Without the first empty line a shallower indent is enough,
/// as long as the line goes on with the task's words.
fn detail_of(source: &str, start: usize, end: usize, is_task: &dyn Fn(usize) -> bool) -> Detail {
    let line = &source[start..end];
    let quote = quote_of(line);
    let depth = quote.matches('>').count();
    let own = &line[quote.len()..];
    let indent = &own[..own.len() - own.trim_start_matches([' ', '\t']).len()];
    let marker = own.trim_start_matches([' ', '\t']);
    // `- `, `10. `: how far in a line must stand to be part of the item.
    let width = marker.find([' ', '\t']).map_or(2, |at| at + 1);
    let inside = indent_of(own) + width;
    let mut found = Detail {
        end,
        text: String::new(),
        prefix: format!("{quote}{indent}{}", " ".repeat(width)),
        apart: false,
    };
    let mut rows: Vec<&str> = Vec::new();
    let mut kept = 0;
    let mut at = end;
    while let Some(next) = source[at..].find('\n').map(|found| at + found + 1) {
        if next >= source.len() || is_task(next) {
            break;
        }
        let stop = source[next..]
            .find('\n')
            .map_or(source.len(), |found| next + found);
        let row = source[next..stop].trim_end_matches('\r');
        let marks = quote_of(row);
        if marks.matches('>').count() != depth {
            break;
        }
        let row = &row[marks.len()..];
        at = stop;
        if row.trim().is_empty() {
            rows.push("");
            continue;
        }
        let deep = indent_of(row);
        let words = row.trim_start_matches([' ', '\t']);
        let goes_on = deep > indent_of(own)
            && rows.iter().all(|row| !row.is_empty())
            && words.starts_with(|first: char| first.is_alphanumeric() || !first.is_ascii())
            && !starts_number(words);
        if deep < inside && !goes_on {
            break;
        }
        rows.push(row);
        kept = rows.len();
        found.end = next + marks.len() + row.len();
    }
    rows.truncate(kept);
    let first = rows.iter().take_while(|row| row.is_empty()).count();
    found.apart = first > 0;
    let rows = &rows[first..];
    let mut common: Option<&str> = None;
    for row in rows.iter().filter(|row| !row.is_empty()) {
        let own = &row[..row.len() - row.trim_start_matches([' ', '\t']).len()];
        let shared = common.map_or(own.len(), |common| {
            common
                .bytes()
                .zip(own.bytes())
                .take_while(|(left, right)| left == right)
                .count()
        });
        common = Some(&own[..shared]);
    }
    let Some(common) = common else {
        return found;
    };
    found.text = rows
        .iter()
        .map(|row| row.get(common.len()..).unwrap_or("").trim_end())
        .collect::<Vec<_>>()
        .join("\n");
    // A lazily indented line would fall out of the item after an empty one.
    if indent_of(common) >= inside {
        found.prefix = format!("{quote}{common}");
    }
    found
}

/// `1. ` or `1) `: a list of its own, not words that go on.
fn starts_number(words: &str) -> bool {
    let rest = words.trim_start_matches(|c: char| c.is_ascii_digit());
    rest.len() < words.len() && rest.starts_with(['.', ')'])
}

/// The lines of a new detail, each with its line ending before it.
fn detail_lines(old: &Detail, text: &str, eol: &str) -> String {
    let text = text.replace("\r\n", "\n");
    // Its first line may be indented (code), so only empty lines go.
    let rows: Vec<&str> = text.lines().map(str::trim_end).collect();
    let from = rows.iter().position(|row| !row.is_empty());
    let to = rows.iter().rposition(|row| !row.is_empty());
    let (Some(from), Some(to)) = (from, to) else {
        return String::new();
    };
    let quote = quote_of(&old.prefix).trim_end();
    // Right under the words, a line of dashes would make them a heading.
    let rule = |row: &str| {
        let row = row.trim();
        row.chars().all(|c| c == '-') || row.chars().all(|c| c == '=')
    };
    let mut out = String::new();
    if old.apart || rule(rows[from]) {
        out.push_str(eol);
        out.push_str(quote);
    }
    for row in &rows[from..=to] {
        out.push_str(eol);
        if row.is_empty() {
            out.push_str(quote);
        } else {
            out.push_str(&old.prefix);
            out.push_str(row);
        }
    }
    out
}

/// Checkbox tasks (`- [ ]`, `* [x]`, `+ [-]`, `1. [ ]`, indented or not)
/// outside frontmatter, code, comments, and math. The range is the whole
/// line without its line ending, as before. Every checkbox is a task.
pub fn tasks(source: &str) -> Vec<Task> {
    tasks_filtered(source, None)
}

/// Checkbox tasks under a global filter: only checkbox lines carrying the
/// filter tag are tasks. The filter is a tag (`#task`, with or without the
/// `#`) and matches that exact normalized tag only — `#task` does not make
/// `#task/sub` a task; pass `#task/sub` for those. This differs from the
/// descendant rule [`tags_pass`] uses for tag queries, on purpose: the
/// filter defines what counts as a task, so a subtask tag stays a tag of
/// the line, not a task marker. `None` (or a filter that normalizes to no
/// tag) keeps every checkbox. Under a filter, the tag leaves the task's
/// text and tag list.
pub fn tasks_filtered(source: &str, global_filter: Option<&str>) -> Vec<Task> {
    let filter = global_filter
        .map(normalize_tag)
        .filter(|tag| !tag.is_empty());
    let mut tasks: Vec<Task> = with_parsed(source, |parsed| {
        let tags = parsed.tags();
        let wrapped = wrapped_ranges(parsed);
        parsed
            .tasks()
            .into_iter()
            .filter_map(|marker| {
                let start = source[..marker.range.start]
                    .rfind('\n')
                    .map_or(0, |index| index + 1);
                let mut end = source[marker.range.start..]
                    .find('\n')
                    .map_or(source.len(), |index| marker.range.start + index);
                if end > start && source.as_bytes()[end - 1] == b'\r' {
                    end -= 1;
                }
                let raw = &source[marker.range.end..end];
                let shown = open_end(&wrapped, marker.range.end, end).unwrap_or(end);
                let opaque = opaque_ranges(&source[marker.range.end..shown]);
                let is_own = |tag: &&pkm_syntax::query::TagQuery| {
                    let at = tag.range.start.wrapping_sub(marker.range.end);
                    tag.range.start >= start
                        && tag.range.end <= shown
                        && !opaque.iter().any(|range| range.contains(&at))
                };
                let mut task_tags: Vec<String> = tags
                    .iter()
                    .filter(is_own)
                    .map(|tag| normalize_tag(&tag.name))
                    .collect();
                task_tags.sort();
                task_tags.dedup();
                if let Some(filter) = &filter
                    && !task_tags.iter().any(|tag| tag == filter)
                {
                    return None;
                }
                let occurrences = scan_task_fields(&source[marker.range.end..shown]);
                let mut removals: Vec<Range<usize>> =
                    occurrences.iter().map(|occ| occ.start..occ.end).collect();
                if let Some(filter) = &filter {
                    removals.extend(tags.iter().filter(is_own).filter_map(|tag| {
                        if tag.range.start >= marker.range.end
                            && normalize_tag(&tag.name) == *filter
                        {
                            Some(
                                (tag.range.start - marker.range.end)
                                    ..(tag.range.end - marker.range.end),
                            )
                        } else {
                            None
                        }
                    }));
                    task_tags.retain(|tag| tag != filter);
                }
                removals.sort_by_key(|range| (range.start, range.end));
                let mut display = String::with_capacity(raw.len());
                let mut cursor = 0;
                for range in removals {
                    if range.start > cursor {
                        display.push_str(&raw[cursor..range.start]);
                    }
                    cursor = cursor.max(range.end);
                }
                display.push_str(&raw[cursor..]);
                let text = display.split_whitespace().collect::<Vec<_>>().join(" ");
                let line = source[..start]
                    .bytes()
                    .filter(|byte| *byte == b'\n')
                    .count()
                    + 1;
                Some(Task {
                    line,
                    start_byte: start,
                    end_byte: end,
                    state: task_state(marker.state),
                    text,
                    due: field_date(&occurrences, FieldKey::Due),
                    scheduled: field_date(&occurrences, FieldKey::Scheduled),
                    start: field_date(&occurrences, FieldKey::Start),
                    time: field_text(&occurrences, FieldKey::Time).and_then(parse_clock),
                    created: field_date(&occurrences, FieldKey::Created),
                    completion: field_date(&occurrences, FieldKey::Completion),
                    priority: occurrences
                        .iter()
                        .find(|occ| occ.key == FieldKey::Priority)
                        .and_then(|occ| priority_of(&occ.value)),
                    repeat: occurrences
                        .iter()
                        .find(|occ| occ.key == FieldKey::Repeat)
                        .and_then(|occ| {
                            let value = occ.value.trim();
                            (!value.is_empty()).then(|| value.to_owned())
                        }),
                    cancelled: field_date(&occurrences, FieldKey::Cancelled),
                    id: field_text(&occurrences, FieldKey::Id)
                        .filter(|id| valid_id(id))
                        .map(str::to_owned),
                    depends_on: field_text(&occurrences, FieldKey::DependsOn)
                        .map(id_list)
                        .unwrap_or_default(),
                    on_completion: field_text(&occurrences, FieldKey::OnCompletion)
                        .and_then(completion_action),
                    invalid_dates: invalid_dates(&occurrences),
                    indent: indent_of(&source[start..end]),
                    object: false,
                    tags: task_tags,
                    twin: false,
                    detail: String::new(),
                    detail_end: 0,
                })
            })
            .collect()
    });
    let lines: std::collections::HashSet<usize> =
        tasks.iter().map(|task| task.start_byte).collect();
    for task in &mut tasks {
        let detail = detail_of(source, task.start_byte, task.end_byte, &|at| {
            lines.contains(&at)
        });
        if detail.end > task.end_byte {
            task.detail_end = detail.end;
            task.detail = detail.text;
        }
    }
    mark_twins(&mut tasks);
    tasks
}

/// A task field a task edit can set or remove. The completion and
/// cancelled dates follow the status (marking done stamps one, reopening
/// clears it); setting them corrects a stamp.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskField {
    Due,
    Scheduled,
    Start,
    Time,
    Priority,
    Repeat,
    Created,
    Completion,
    Cancelled,
    Id,
    DependsOn,
    OnCompletion,
}

impl TaskField {
    fn key(self) -> FieldKey {
        match self {
            Self::Due => FieldKey::Due,
            Self::Scheduled => FieldKey::Scheduled,
            Self::Start => FieldKey::Start,
            Self::Time => FieldKey::Time,
            Self::Priority => FieldKey::Priority,
            Self::Repeat => FieldKey::Repeat,
            Self::Created => FieldKey::Created,
            Self::Completion => FieldKey::Completion,
            Self::Cancelled => FieldKey::Cancelled,
            Self::Id => FieldKey::Id,
            Self::DependsOn => FieldKey::DependsOn,
            Self::OnCompletion => FieldKey::OnCompletion,
        }
    }

    /// The Dataview key, which is also the property name of an object task.
    pub fn name(self) -> &'static str {
        self.key().name()
    }

    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "created" => Some(Self::Created),
            "completion" => Some(Self::Completion),
            "cancelled" => Some(Self::Cancelled),
            "id" => Some(Self::Id),
            "dependsOn" => Some(Self::DependsOn),
            "onCompletion" => Some(Self::OnCompletion),
            "due" => Some(Self::Due),
            "scheduled" => Some(Self::Scheduled),
            "start" => Some(Self::Start),
            "time" => Some(Self::Time),
            "priority" => Some(Self::Priority),
            "repeat" => Some(Self::Repeat),
            _ => None,
        }
    }
}

/// One edit to plan on a task line: change the checkbox status, or set or
/// remove one inline field.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TaskEdit {
    /// Rewrite the checkbox mark (`open`/`in_progress`/`done`/`cancelled`,
    /// or a one-character custom mark). Marking `done` appends
    /// `[completion:: today]` when the line has no completion field,
    /// before a trailing block id; leaving `done` removes the completion
    /// field. `today` is `YYYY-MM-DD`.
    Status { status: String, today: String },
    /// Set a field's value (`YYYY-MM-DD` for the date fields, a priority
    /// name, or free recurrence text), or remove it with `None`. A missing
    /// field is inserted (`[key:: value]`) before a trailing block id.
    /// Duplicate occurrences beyond the first are removed.
    Field {
        field: TaskField,
        value: Option<String>,
    },
    /// Everything the edit window changed, as one edit.
    Update(Box<TaskChanges>),
    /// Tick or untick an ordinary checkbox: its mark, and nothing else.
    Check { done: bool },
    /// Turn the task into an ordinary checkbox: the global filter tag and
    /// every task field leave the line.
    MakePlain { filter: String },
    /// Turn an ordinary checkbox into a task: the filter tag is added.
    MakeTask { filter: String },
}

/// What one save of the edit window changes; an absent part stays as it
/// is on the line.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TaskChanges {
    pub status: Option<String>,
    /// The task's words, without the tags at its end (see `tags`).
    pub text: Option<String>,
    /// The tags after the words, without `#` and without the filter tag.
    pub tags: Option<Vec<String>>,
    pub fields: Vec<(TaskField, Option<String>)>,
    /// `YYYY-MM-DD`, for the completion and cancelled stamps.
    pub today: String,
    /// The vault's global filter tag; empty when every checkbox is a task.
    pub filter: String,
    /// The whole text under the task; empty takes it away.
    pub detail: Option<String>,
}

/// A byte-range replacement confined to one task line: applying it leaves
/// every byte outside `start_byte..end_byte` untouched - except
/// `next_line`, the recurrence spawn: when a recurring task is marked
/// done, the next occurrence (open, with its dates advanced) is inserted
/// as its own line directly after this one, in the same note, so the
/// completed line and its history stay exactly as written. Applying a
/// patch with a `next_line` inserts `<eol><next_line>` at `end_byte`
/// (the line's end, before its line ending); every caller folds the two
/// into one revision-checked write (see `plan_task_completion`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TaskPatch {
    pub start_byte: usize,
    pub end_byte: usize,
    pub replacement: String,
    /// The next occurrence's line (without its line ending), when this
    /// patch completes a recurring task.
    pub next_line: Option<String>,
    /// Reopening a recurring task did not find the next occurrence as it was
    /// written, so nothing was taken back and it may still be in the note.
    pub next_kept: bool,
}

impl TaskPatch {
    /// A patch with no recurrence spawn (the common case).
    pub fn new(start_byte: usize, end_byte: usize, replacement: String) -> Self {
        Self {
            start_byte,
            end_byte,
            replacement,
            next_line: None,
            next_kept: false,
        }
    }
}

/// One line-local splice the planner applies right to left.
struct LineOp {
    start: usize,
    end: usize,
    replacement: String,
}

/// The byte index of a trailing block id (`^id`) on the line, if present.
pub(crate) fn trailing_block_id(line: &str) -> Option<usize> {
    let trimmed = line.trim_end();
    let token_start = trimmed.rfind([' ', '\t']).map_or(0, |index| index + 1);
    trimmed[token_start..]
        .strip_prefix('^')
        .is_some_and(|id| !id.is_empty())
        .then_some(token_start)
}

/// The op that inserts `field` at the insertion point (the line's end,
/// before a trailing block id when there is one).
fn insert_field_op(line: &str, field: &str) -> LineOp {
    match trailing_block_id(line) {
        Some(at) => {
            let head_ends_blank = line[..at].ends_with([' ', '\t']);
            LineOp {
                start: at,
                end: at,
                replacement: if head_ends_blank {
                    format!("{field} ")
                } else {
                    format!(" {field} ")
                },
            }
        }
        None => {
            let at = line.trim_end().len();
            LineOp {
                start: at,
                end: at,
                replacement: format!(" {field}"),
            }
        }
    }
}

/// The op that removes a field occurrence and the one blank before it.
fn remove_field_op(line: &str, occ: &FieldOcc) -> LineOp {
    let start = occ.start;
    let blank_before = start > 0 && matches!(line.as_bytes()[start - 1], b' ' | b'\t');
    LineOp {
        start: if blank_before { start - 1 } else { start },
        end: occ.end,
        replacement: String::new(),
    }
}

/// The emoji for a priority value.
fn priority_emoji(value: &str) -> Option<&'static str> {
    EMOJI_PRIORITIES
        .iter()
        .find(|(_, name)| *name == value)
        .map(|(emoji, _)| *emoji)
}

/// How a field value is written back in the form it was found in.
fn field_in_form(form: FieldForm, key: FieldKey, value: &str) -> String {
    match form {
        FieldForm::Bracket => format!("[{}:: {value}]", key.name()),
        FieldForm::Paren => format!("({}:: {value})", key.name()),
        FieldForm::EmojiDate | FieldForm::EmojiRepeat | FieldForm::EmojiWord => {
            format!("{} {value}", key.emoji())
        }
        FieldForm::EmojiPriority => priority_emoji(value).unwrap_or_default().to_owned(),
    }
}

/// The canonical value a field edit may write, or `invalid_value`. Date
/// fields take exactly `YYYY-MM-DD`; priority takes a priority name
/// (case-insensitive, normalized lower); repeat takes one line of text
/// that survives both written forms.
pub(crate) fn valid_field_value(field: TaskField, value: &str) -> Result<String, &'static str> {
    match field {
        TaskField::Due
        | TaskField::Scheduled
        | TaskField::Start
        | TaskField::Created
        | TaskField::Completion
        | TaskField::Cancelled => date_at(value)
            .filter(|date| date == value)
            .ok_or("invalid_value"),
        TaskField::Time => parse_clock(value).ok_or("invalid_value"),
        TaskField::Id => valid_id(value)
            .then(|| value.to_owned())
            .ok_or("invalid_value"),
        TaskField::DependsOn => {
            let ids = id_list(value);
            (!ids.is_empty() && value.split(',').all(|id| valid_id(id.trim())))
                .then(|| ids.join(", "))
                .ok_or("invalid_value")
        }
        TaskField::OnCompletion => completion_action(value).ok_or("invalid_value"),
        TaskField::Priority => priority_of(value).ok_or("invalid_value"),
        TaskField::Repeat => {
            let trimmed = value.trim();
            let usable = !trimmed.is_empty()
                && !trimmed.contains(['\n', '\r', '[', ']'])
                && !trimmed.starts_with('#')
                && !trimmed.contains(" #");
            usable.then(|| trimmed.to_owned()).ok_or("invalid_value")
        }
    }
}

/// Plans completing (or reopening) one task line: the one completion
/// semantics every surface shares. Marking `done` stamps the completion
/// date the way [`plan_task_edit`] does; reopening removes it. When the
/// line carries a parseable repeat rule and is marked done from an open
/// state, the returned patch also carries the next occurrence in
/// `next_line` (see [`TaskPatch`]): an open copy with its due/scheduled/
/// start dates advanced by the rule, completion removed, and any
/// trailing block id dropped (the completed line keeps it). An
/// unparseable rule completes the task without spawning. `today` is
/// `YYYY-MM-DD`. Errors are [`plan_task_edit`]'s codes.
pub fn plan_task_completion(
    source: &str,
    start_byte: usize,
    end_byte: usize,
    done: bool,
    today: &str,
) -> Result<Option<TaskPatch>, &'static str> {
    let status = if done { "done" } else { "open" };
    plan_task_edit(
        source,
        start_byte,
        end_byte,
        &TaskEdit::Update(Box::new(TaskChanges {
            status: Some(status.to_owned()),
            today: today.to_owned(),
            ..TaskChanges::default()
        })),
    )
}

/// Finishes a patch whose status just became `done`: a recurring task
/// carries its next occurrence, and `onCompletion:: delete` removes the
/// completed line (with its line ending, unless the next occurrence takes
/// its place, and with what stands under it).
fn finish_completion(
    source: &str,
    mut patch: TaskPatch,
    today: &str,
    detail_end: usize,
) -> TaskPatch {
    let occurrences = scan_task_fields(&patch.replacement);
    let next = next_occurrence_line(&patch.replacement, today);
    let delete = field_text(&occurrences, FieldKey::OnCompletion)
        .and_then(completion_action)
        .is_some_and(|action| action == "delete");
    if !delete {
        patch.next_line = next;
        return patch;
    }
    if let Some(next) = next {
        patch.replacement = next;
        return patch;
    }
    patch.replacement.clear();
    patch.end_byte = patch.end_byte.max(detail_end);
    let rest = &source[patch.end_byte..];
    if rest.starts_with("\r\n") {
        patch.end_byte += 2;
    } else if rest.starts_with('\n') {
        patch.end_byte += 1;
    } else if source[..patch.start_byte].ends_with("\r\n") {
        patch.start_byte -= 2;
    } else if source[..patch.start_byte].ends_with('\n') {
        patch.start_byte -= 1;
    }
    patch
}

/// Finishes a patch that reopens the done `line`. The next occurrence that
/// finishing it added goes with it, but only from its place under the line
/// and only when it is byte for byte what was written there.
fn take_back_next(source: &str, mut patch: TaskPatch, line: &str) -> TaskPatch {
    let completed = field_date(&scan_task_fields(line), FieldKey::Completion);
    let Some(next) = next_occurrence_line(line, completed.as_deref().unwrap_or_default()) else {
        return patch;
    };
    let below = &source[patch.end_byte..];
    let start = match below {
        _ if below.starts_with("\r\n") => 2,
        _ if below.starts_with('\n') => 1,
        _ => 0,
    };
    let end = below[start..]
        .find('\n')
        .map_or(below.len(), |at| start + at);
    if start > 0 && below[start..end].trim_end_matches('\r') == next {
        patch.end_byte += start + next.len();
    } else {
        patch.next_kept = true;
    }
    patch
}

/// The next occurrence's line for a recurring task being completed, built
/// from the completed (planned) line, or `None` when the line has no
/// repeat rule, the rule does not parse, or no date can be advanced
/// (then the task simply completes, and the caller says so).
fn next_occurrence_line(planned: &str, today: &str) -> Option<String> {
    let occurrences = scan_task_fields(planned);
    let repeat = occurrences
        .iter()
        .find(|occ| occ.key == FieldKey::Repeat)
        .map(|occ| occ.value.clone())?;
    let rule = pkm_core::task_dates::parse_repeat(&repeat)?;
    let due = field_date(&occurrences, FieldKey::Due);
    let scheduled = field_date(&occurrences, FieldKey::Scheduled);
    let start = field_date(&occurrences, FieldKey::Start);
    let dates = pkm_core::task_dates::TaskDates {
        due: due.as_deref(),
        scheduled: scheduled.as_deref(),
        start: start.as_deref(),
    };
    let next = pkm_core::task_dates::next_dates_owned(&rule, dates, today)?;
    Some(spawn_line(planned, &occurrences, &next))
}

/// Builds the next occurrence from a completed task's planned line: the
/// checkbox mark back to open, the completion field gone, every
/// date/priority/repeat field kept in its own written form with the
/// date values replaced by the advanced ones, and a trailing block id
/// dropped (the completed line keeps it).
fn spawn_line(
    line: &str,
    occurrences: &[FieldOcc],
    next: &pkm_core::task_dates::NextDates,
) -> String {
    let mut ops: Vec<LineOp> = Vec::new();
    // The checkbox mark back to open: the mark character of the first
    // `[.]` in the line (the checkbox itself, never task text after it).
    let bytes = line.as_bytes();
    let mut at = 0;
    while at + 2 < bytes.len() {
        if bytes[at] == b'[' && bytes[at + 2] == b']' {
            ops.push(LineOp {
                start: at + 1,
                end: at + 2,
                replacement: " ".to_owned(),
            });
            break;
        }
        at += 1;
    }
    for occ in occurrences {
        match occ.key {
            // The new occurrence starts clean: no stamps, and no part in
            // the finished one's dependencies.
            FieldKey::Completion | FieldKey::Cancelled | FieldKey::Id | FieldKey::DependsOn => {
                ops.push(remove_field_op(line, occ))
            }
            FieldKey::Due | FieldKey::Scheduled | FieldKey::Start => {
                let value = match occ.key {
                    FieldKey::Due => &next.due,
                    FieldKey::Scheduled => &next.scheduled,
                    _ => &next.start,
                };
                match value {
                    Some(value) => ops.push(LineOp {
                        start: occ.start,
                        end: occ.end,
                        replacement: field_in_form(occ.form, occ.key, value),
                    }),
                    None => ops.push(remove_field_op(line, occ)),
                }
            }
            _ => {}
        }
    }
    if let Some(at) = trailing_block_id(line) {
        ops.push(remove_field_op(
            line,
            &FieldOcc {
                key: FieldKey::Repeat,
                form: FieldForm::Bracket,
                start: at,
                end: line.trim_end().len(),
                value: String::new(),
            },
        ));
    }
    ops.sort_by(|left, right| {
        right
            .start
            .cmp(&left.start)
            .then_with(|| right.end.cmp(&left.end))
    });
    let mut out = line.to_owned();
    for op in ops {
        out.replace_range(op.start..op.end, &op.replacement);
    }
    out.trim_end().to_owned()
}

/// Plans one edit on the task line at `start_byte..end_byte` (a range from
/// [`tasks`] or [`tasks_filtered`]) as one byte patch on that line, or
/// `Ok(None)` when nothing would change. Errors name the reason:
/// `invalid_range` for a range that is not a whole line in the source,
/// `invalid_task` when no checkbox task has that range, `invalid_status`
/// and `invalid_date` for a status edit, and `invalid_value` for a field
/// edit. Bytes outside the line and its detail never change, and the detail
/// only when the edit names it or takes the task out of the note.
pub fn plan_task_edit(
    source: &str,
    start_byte: usize,
    end_byte: usize,
    edit: &TaskEdit,
) -> Result<Option<TaskPatch>, &'static str> {
    if start_byte >= end_byte
        || end_byte > source.len()
        || !source.is_char_boundary(start_byte)
        || !source.is_char_boundary(end_byte)
    {
        return Err("invalid_range");
    }
    let line = &source[start_byte..end_byte];
    if line.contains('\n') || line.ends_with('\r') {
        return Err("invalid_range");
    }
    let (marker, open) = with_parsed(source, |parsed| {
        let marker = parsed.tasks().into_iter().find_map(|marker| {
            let start = source[..marker.range.start]
                .rfind('\n')
                .map_or(0, |index| index + 1);
            let mut end = source[marker.range.start..]
                .find('\n')
                .map_or(source.len(), |index| marker.range.start + index);
            if end > start && source.as_bytes()[end - 1] == b'\r' {
                end -= 1;
            }
            (start == start_byte && end == end_byte).then_some(marker.range)
        })?;
        let open = open_end(&wrapped_ranges(parsed), marker.end, end_byte);
        Some((marker, open))
    })
    .ok_or("invalid_task")?;
    let mark_at = marker.start - start_byte + 1;
    let mark = line[mark_at..].chars().next().ok_or("invalid_task")?;
    // What goes on in the next line is left alone, and so is its start here.
    let (line, rest) = line.split_at(open.map_or(line.len(), |at| at - start_byte));
    if !rest.is_empty()
        && let TaskEdit::Update(changes) = edit
        && (changes.text.is_some()
            || changes.tags.is_some()
            || changes.detail.is_some()
            || changes.status.as_deref() == Some("done")
                && scan_task_fields(line)
                    .iter()
                    .any(|occ| matches!(occ.key, FieldKey::Repeat | FieldKey::OnCompletion)))
    {
        return Err("spans_lines");
    }
    let edited = edit_line(line, mark_at, edit)?;
    let detail = match edit {
        TaskEdit::Update(changes) => {
            let filter = Some(changes.filter.as_str()).filter(|filter| !filter.is_empty());
            let lines: Vec<usize> = tasks_filtered(source, filter)
                .iter()
                .map(|task| task.start_byte)
                .collect();
            Some(detail_of(source, start_byte, end_byte, &|at| {
                lines.contains(&at)
            }))
        }
        _ => None,
    };
    let new_detail = match (edit, &detail) {
        (TaskEdit::Update(changes), Some(old)) => changes.detail.as_deref().and_then(|text| {
            let eol = if source.contains("\r\n") {
                "\r\n"
            } else {
                "\n"
            };
            let lines = detail_lines(old, text, eol);
            (lines != source[end_byte..old.end]).then_some(lines)
        }),
        _ => None,
    };
    if edited == line && new_detail.is_none() {
        return Ok(None);
    }
    // A line that changes at all is stored in one form: its emoji fields
    // become Dataview fields with it. An ordinary checkbox has no fields.
    let written = match edit {
        TaskEdit::Check { .. } => edited,
        // Only what stands under it changes.
        _ if edited == line => edited,
        _ => dataview_line(&edited),
    };
    let detail_end = detail.map_or(end_byte, |detail| detail.end);
    let patch = finish_status(
        source,
        TaskPatch::new(start_byte, end_byte, written + rest),
        (line, task_state(mark)),
        edit,
        detail_end,
    );
    Ok(Some(match new_detail {
        Some(lines) => with_detail(source, patch, &lines, detail_end),
        None => patch,
    }))
}

/// Puts the new text under a task's planned line. The next occurrence comes
/// first and takes the text along, as it does when the text is not edited.
fn with_detail(source: &str, mut patch: TaskPatch, lines: &str, detail_end: usize) -> TaskPatch {
    if patch.replacement.is_empty() {
        return patch;
    }
    if let Some(next) = patch.next_line.take() {
        let eol = if source.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        patch.replacement.push_str(eol);
        patch.replacement.push_str(&next);
    }
    patch.replacement.push_str(lines);
    patch.end_byte = patch.end_byte.max(detail_end);
    patch
}

/// What a change of status does besides the mark: see [`finish_completion`]
/// and [`take_back_next`]. `was` is the line as it was, and its status.
fn finish_status(
    source: &str,
    patch: TaskPatch,
    (line, was): (&str, String),
    edit: &TaskEdit,
    detail_end: usize,
) -> TaskPatch {
    let status = match edit {
        TaskEdit::Update(changes) => changes.status.as_deref(),
        TaskEdit::Status { status, .. } => Some(status.as_str()),
        _ => None,
    };
    if was == "done" && status.is_some_and(|to| !matches!(to, "done" | "cancelled")) {
        return take_back_next(source, patch, line);
    }
    if let TaskEdit::Update(changes) = edit
        && changes.status.as_deref() == Some("done")
        && was != "done"
    {
        return finish_completion(source, patch, &changes.today, detail_end);
    }
    patch
}

/// The line with every emoji field written as a Dataview field, in place.
/// A time after an emoji date moves into the brackets, so no byte of the
/// value is lost.
pub(crate) fn dataview_line(line: &str) -> String {
    let mut out = line.to_owned();
    for occ in scan_task_fields(line).iter().rev() {
        let value = match occ.form {
            FieldForm::Bracket | FieldForm::Paren => continue,
            FieldForm::EmojiPriority => occ.value.as_str(),
            FieldForm::EmojiDate | FieldForm::EmojiRepeat | FieldForm::EmojiWord => line
                [occ.start + occ.key.emoji().len()..occ.end]
                .trim_start_matches('\u{fe0f}')
                .trim(),
        };
        out.replace_range(
            occ.start..occ.end,
            &format!("[{}:: {value}]", occ.key.name()),
        );
    }
    out
}

/// The tags at the end of a task's words, and where the words stop.
fn trailing_tags(text: &str) -> (usize, Vec<String>) {
    let mut end = text.trim_end().len();
    let mut tags = Vec::new();
    loop {
        let start = text[..end].rfind([' ', '\t']).map_or(0, |index| index + 1);
        let word = &text[start..end];
        let is_tag = word.strip_prefix('#').is_some_and(|name| {
            !name.is_empty() && !name.contains(['#', '[', ']', '(', ')', ',', '.', ';', ':'])
        });
        if !is_tag {
            break;
        }
        tags.insert(0, word[1..].to_owned());
        end = text[..start].trim_end().len();
        if end == 0 {
            break;
        }
    }
    (end, tags)
}

/// A task's display text as its words and the tags that close it (without
/// `#`): the edit window shows the two apart.
pub fn split_trailing_tags(text: &str) -> (String, Vec<String>) {
    let (end, tags) = trailing_tags(text);
    (text[..end].to_owned(), tags)
}

/// Rewrites the words and closing tags of a task line, keeping its marker,
/// its filter tag, every field as written, and its block id.
fn rewrite_words(
    line: &str,
    body_at: usize,
    changes: &TaskChanges,
) -> Result<String, &'static str> {
    let block = trailing_block_id(line).filter(|at| *at >= body_at);
    let body = &line[body_at..block.unwrap_or(line.len())];
    let filter = normalize_tag(&changes.filter);
    let mut words = String::new();
    let mut fields: Vec<&str> = Vec::new();
    let mut cursor = 0;
    for occ in scan_task_fields(body) {
        words.push_str(&body[cursor..occ.start]);
        fields.push(&body[occ.start..occ.end]);
        cursor = occ.end;
    }
    words.push_str(&body[cursor..]);
    let mut filter_tag = None;
    let kept: Vec<&str> = split_words(&words)
        .into_iter()
        .filter(|word| {
            let is_filter = !filter.is_empty()
                && word.strip_prefix('#').map(normalize_tag).as_ref() == Some(&filter);
            if is_filter {
                filter_tag = Some((*word).to_owned());
            }
            !is_filter
        })
        .collect();
    let words = kept.join(" ");
    let (end, old_tags) = trailing_tags(&words);
    let text = match &changes.text {
        Some(text) if text.contains(['\n', '\r']) || text.trim().is_empty() => {
            return Err("invalid_text");
        }
        Some(text) => text.split_whitespace().collect::<Vec<_>>().join(" "),
        None => words[..end].to_owned(),
    };
    let tags = match &changes.tags {
        None => old_tags,
        Some(tags) => {
            let mut clean = Vec::new();
            for tag in tags {
                let tag = tag.trim().trim_start_matches('#');
                if tag.is_empty()
                    || tag.contains(|character: char| {
                        character.is_whitespace() || "#[](),;:".contains(character)
                    })
                    || tag.chars().all(|character| character.is_ascii_digit())
                {
                    return Err("invalid_tag");
                }
                if normalize_tag(tag) != filter && !clean.iter().any(|known| known == tag) {
                    clean.push(tag.to_owned());
                }
            }
            clean
        }
    };
    let mut parts = vec![text];
    parts.extend(tags.iter().map(|tag| format!("#{tag}")));
    parts.extend(filter_tag);
    parts.extend(fields.into_iter().map(str::to_owned));
    if let Some(at) = block {
        parts.push(line[at..].trim_end().to_owned());
    }
    parts.retain(|part| !part.is_empty());
    Ok(format!("{}{}", &line[..body_at], parts.join(" ")))
}

/// The words of `text`, with the blanks inside code, links and comments kept.
fn split_words(text: &str) -> Vec<&str> {
    let mut opaque = opaque_ranges(text).into_iter().peekable();
    let mut words = Vec::new();
    let mut from = None;
    for (at, character) in text.char_indices() {
        while opaque.next_if(|range| range.end <= at).is_some() {}
        let blank = character.is_whitespace() && opaque.peek().is_none_or(|range| at < range.start);
        match (blank, from) {
            (true, Some(start)) => {
                words.push(&text[start..at]);
                from = None;
            }
            (false, None) => from = Some(at),
            _ => {}
        }
    }
    words.extend(from.map(|start| &text[start..]));
    words
}

/// Where a task's words start: after `[x]` and the blanks that follow it.
fn body_start(line: &str, mark_at: usize) -> usize {
    let after = line[mark_at..]
        .find(']')
        .map_or(line.len(), |at| mark_at + at + 1);
    line.len() - line[after..].trim_start_matches([' ', '\t']).len()
}

/// The filter tag's byte ranges on the line, code, links and comments left out.
fn filter_ranges(line: &str, filter: &str) -> Vec<Range<usize>> {
    let wanted = normalize_tag(filter);
    if wanted.is_empty() {
        return Vec::new();
    }
    let opaque = opaque_ranges(line);
    let mut found = Vec::new();
    let mut at = 0;
    for word in line.split([' ', '\t']) {
        let end = at + word.len();
        if word.strip_prefix('#').map(normalize_tag).as_ref() == Some(&wanted)
            && !opaque
                .iter()
                .any(|range| range.start < end && at < range.end)
        {
            found.push(at..end);
        }
        at = end + 1;
    }
    found
}

/// One task line after `edit`, before its emoji fields are normalized.
fn edit_line(line: &str, mark_at: usize, edit: &TaskEdit) -> Result<String, &'static str> {
    let mark = line[mark_at..].chars().next().ok_or("invalid_task")?;
    let occurrences = scan_task_fields(line);
    let mut ops: Vec<LineOp> = Vec::new();
    match edit {
        TaskEdit::Update(changes) => {
            let mut current = line.to_owned();
            if let Some(status) = &changes.status {
                current = edit_line(
                    &current,
                    mark_at,
                    &TaskEdit::Status {
                        status: status.clone(),
                        today: changes.today.clone(),
                    },
                )?;
            }
            for (field, value) in &changes.fields {
                current = edit_line(
                    &current,
                    mark_at,
                    &TaskEdit::Field {
                        field: *field,
                        value: value.clone(),
                    },
                )?;
            }
            if changes.text.is_some() || changes.tags.is_some() {
                current = rewrite_words(&current, body_start(&current, mark_at), changes)?;
            }
            return Ok(current);
        }
        TaskEdit::Check { done } => {
            let new_mark = if *done { "x" } else { " " };
            if mark.to_string() != new_mark {
                return Ok(format!(
                    "{}{new_mark}{}",
                    &line[..mark_at],
                    &line[mark_at + mark.len_utf8()..]
                ));
            }
        }
        TaskEdit::MakePlain { filter } => {
            for occ in &occurrences {
                ops.push(remove_field_op(line, occ));
            }
            for range in filter_ranges(line, filter) {
                let blank = matches!(line.as_bytes()[range.start - 1], b' ' | b'\t');
                ops.push(LineOp {
                    start: range.start - usize::from(blank),
                    end: range.end,
                    replacement: String::new(),
                });
            }
        }
        TaskEdit::MakeTask { filter } => {
            let tag = normalize_tag(filter);
            if !tag.is_empty() && filter_ranges(line, filter).is_empty() {
                ops.push(insert_field_op(
                    line,
                    &format!("#{}", filter.trim().trim_start_matches('#')),
                ));
            }
        }
        TaskEdit::Status { status, today } => {
            let new_mark = match status.as_str() {
                "open" => ' ',
                "in_progress" => '/',
                "done" => 'x',
                "cancelled" => '-',
                one if one.chars().count() == 1 => {
                    let character = one.chars().next().unwrap();
                    if matches!(character, '[' | ']' | '\n' | '\r') {
                        return Err("invalid_status");
                    }
                    character
                }
                _ => return Err("invalid_status"),
            };
            if new_mark != mark {
                ops.push(LineOp {
                    start: mark_at,
                    end: mark_at + mark.len_utf8(),
                    replacement: new_mark.to_string(),
                });
            }
            for (state, key) in [
                ("done", FieldKey::Completion),
                ("cancelled", FieldKey::Cancelled),
            ] {
                let stamps: Vec<&FieldOcc> =
                    occurrences.iter().filter(|occ| occ.key == key).collect();
                if status == state {
                    if stamps.is_empty() {
                        let today = date_at(today)
                            .filter(|date| date == today)
                            .ok_or("invalid_date")?;
                        ops.push(insert_field_op(
                            line,
                            &format!("[{}:: {today}]", key.name()),
                        ));
                    }
                } else if task_state(mark) == state {
                    for occ in stamps {
                        ops.push(remove_field_op(line, occ));
                    }
                }
            }
        }
        TaskEdit::Field { field, value } => {
            let present: Vec<&FieldOcc> = occurrences
                .iter()
                .filter(|occ| occ.key == field.key())
                .collect();
            match value {
                None => {
                    for occ in present {
                        ops.push(remove_field_op(line, occ));
                    }
                }
                Some(value) => {
                    let value = valid_field_value(*field, value)?;
                    if present.is_empty() {
                        let field_text = format!("[{}:: {value}]", field.key().name());
                        ops.push(match occurrences.first() {
                            // Obsidian's Tasks plugin reads a line's fields from
                            // the end up to one it does not know: this one goes
                            // before all that it does.
                            Some(first) if *field == TaskField::Time => LineOp {
                                start: first.start,
                                end: first.start,
                                replacement: format!("{field_text} "),
                            },
                            _ => insert_field_op(line, &field_text),
                        });
                    } else {
                        let first = present[0];
                        ops.push(LineOp {
                            start: first.start,
                            end: first.end,
                            replacement: field_in_form(first.form, field.key(), &value),
                        });
                        for occ in &present[1..] {
                            ops.push(remove_field_op(line, occ));
                        }
                    }
                }
            }
        }
    }
    ops.sort_by(|left, right| {
        right
            .start
            .cmp(&left.start)
            .then_with(|| right.end.cmp(&left.end))
    });
    let mut replacement = line.to_owned();
    for op in ops {
        replacement.replace_range(op.start..op.end, &op.replacement);
    }
    Ok(replacement)
}

/// The host JSON request [`task_edit_json`] reads.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TaskEditRequest {
    start_byte: usize,
    end_byte: usize,
    #[serde(default)]
    object: bool,
    edit: TaskEditRequestEdit,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum TaskEditRequestEdit {
    Status {
        status: String,
        today: String,
    },
    Field {
        field: String,
        value: Option<String>,
    },
    Update {
        #[serde(default)]
        status: Option<String>,
        #[serde(default)]
        text: Option<String>,
        #[serde(default)]
        tags: Option<Vec<String>>,
        /// Field name to value; null removes the field.
        #[serde(default)]
        fields: std::collections::BTreeMap<String, Option<String>>,
        today: String,
        #[serde(default)]
        filter: String,
        #[serde(default)]
        detail: Option<String>,
    },
    Check {
        done: bool,
    },
    MakePlain {
        filter: String,
    },
    MakeTask {
        filter: String,
    },
}

/// The changes of an `update` request; field names are the Dataview keys.
pub(crate) fn changes_from_request(
    status: Option<String>,
    text: Option<String>,
    tags: Option<Vec<String>>,
    fields: std::collections::BTreeMap<String, Option<String>>,
    today: String,
    filter: String,
) -> Result<TaskChanges, &'static str> {
    Ok(TaskChanges {
        status,
        text,
        tags,
        fields: fields
            .into_iter()
            .map(|(name, value)| {
                TaskField::from_name(&name)
                    .map(|field| (field, value))
                    .ok_or("invalid_request")
            })
            .collect::<Result<_, _>>()?,
        today,
        filter,
        detail: None,
    })
}

/// Plans a task edit from JSON `{"start_byte", "end_byte", "edit"}` where
/// the edit is `{"kind": "status", "status", "today"}` or `{"kind":
/// "field", "field", "value"}` (`value` may be null to remove): the one
/// byte patch `{"start_byte", "end_byte", "replacement"}` that
/// [`plan_task_edit`] gives, or `null` when nothing changes. Malformed
/// JSON is `invalid_request`; other errors are [`plan_task_edit`]'s codes.
///
/// With `"object": true` the note itself is the task (see
/// [`crate::task_objects`]): the range is ignored, and `status`, `field`
/// and `update` edits become one frontmatter patch.
pub fn task_edit_json(source: &str, request: &str) -> Result<String, &'static str> {
    let request: TaskEditRequest = serde_json::from_str(request).map_err(|_| "invalid_request")?;
    let object = request.object;
    let edit = match request.edit {
        TaskEditRequestEdit::Status { status, today } => TaskEdit::Status { status, today },
        TaskEditRequestEdit::Field { field, value } => TaskEdit::Field {
            field: TaskField::from_name(&field).ok_or("invalid_request")?,
            value,
        },
        TaskEditRequestEdit::Update {
            status,
            text,
            tags,
            fields,
            today,
            filter,
            detail,
        } => TaskEdit::Update(Box::new(TaskChanges {
            detail,
            ..changes_from_request(status, text, tags, fields, today, filter)?
        })),
        TaskEditRequestEdit::Check { done } => TaskEdit::Check { done },
        TaskEditRequestEdit::MakePlain { filter } => TaskEdit::MakePlain { filter },
        TaskEditRequestEdit::MakeTask { filter } => TaskEdit::MakeTask { filter },
    };
    let patch = if object {
        let changes = match edit {
            TaskEdit::Update(changes) => *changes,
            TaskEdit::Status { status, today } => TaskChanges {
                status: Some(status),
                today,
                ..TaskChanges::default()
            },
            TaskEdit::Field { field, value } => TaskChanges {
                fields: vec![(field, value)],
                ..TaskChanges::default()
            },
            TaskEdit::Check { .. } | TaskEdit::MakePlain { .. } | TaskEdit::MakeTask { .. } => {
                return Err("invalid_request");
            }
        };
        crate::task_objects::plan_object_update(source, &changes)?
    } else {
        plan_task_edit(source, request.start_byte, request.end_byte, &edit)?
    };
    match patch {
        None => Ok("null".to_owned()),
        Some(patch) => Ok(serde_json::json!({
            "start_byte": patch.start_byte,
            "end_byte": patch.end_byte,
            "replacement": patch.replacement,
            "next_line": patch.next_line,
            "next_kept": patch.next_kept,
        })
        .to_string()),
    }
}

/// A byte-range replacement that applies a frontmatter edit.
#[derive(Debug, PartialEq, Eq)]
pub struct FrontmatterEdit {
    pub start_byte: usize,
    pub end_byte: usize,
    pub replacement: String,
}

/// A refusal from the property-edit planner. The code is stable across MCP,
/// desktop, and web; a kind mismatch also carries the property, its declared
/// kind, and the caller's value, and `message` is the sentence every app shows.
#[derive(Debug, PartialEq, Eq)]
pub struct PropertyEditError {
    pub code: &'static str,
    pub message: String,
    pub detail: Option<PropertyKindMismatch>,
}

impl PropertyEditError {
    fn simple(code: &'static str) -> Self {
        let message = match code {
            "invalid_request" => "The property edit could not be read.",
            "invalid_frontmatter" => {
                "The properties can't be read, so nothing was changed. Fix them in the Source view."
            }
            "duplicate_key" => {
                "This property appears twice, so nothing was changed. Fix it in the Source view."
            }
            "invalid_key" => {
                "A property name can't be empty, start or end with a space, or span lines."
            }
            "unrepresentable" => {
                "This value can't be stored as a property, so nothing was changed."
            }
            _ => "The property edit could not be planned.",
        };
        Self {
            code,
            message: message.to_owned(),
            detail: None,
        }
    }

    pub fn code(&self) -> &'static str {
        self.code
    }

    pub fn message(&self) -> &str {
        &self.message
    }

    /// The stable code and, for a mismatch, the sentence and its fields as
    /// JSON. Other refusals keep the old `{code}` shape.
    pub fn json(&self) -> String {
        match &self.detail {
            None => serde_json::json!({ "code": self.code }).to_string(),
            Some(detail) => serde_json::json!({
                "code": self.code,
                "message": &self.message,
                "property": &detail.property,
                "expected_kind": detail.expected_kind(),
                "given": &detail.given,
            })
            .to_string(),
        }
    }
}

impl From<&'static str> for PropertyEditError {
    fn from(code: &'static str) -> Self {
        Self::simple(code)
    }
}

impl From<PropertyKindMismatch> for PropertyEditError {
    fn from(detail: PropertyKindMismatch) -> Self {
        Self {
            code: detail.code(),
            message: detail.to_string(),
            detail: Some(detail),
        }
    }
}

const YAML_WORDS: &[&str] = &[
    "true", "false", "null", "yes", "no", "on", "off", "y", "n", "~",
];

fn plain_safe(text: &str) -> bool {
    let Some(first) = text.chars().next() else {
        return false;
    };
    first.is_alphanumeric()
        && !text.ends_with(' ')
        && text
            .chars()
            .all(|character| character.is_alphanumeric() || " _-./".contains(character))
        && !YAML_WORDS.contains(&text.to_lowercase().as_str())
        && text.parse::<f64>().is_err()
}

/// Writes a JSON value as one line of YAML flow syntax.
fn yaml_inline(value: &Value) -> String {
    match value {
        Value::String(text) if plain_safe(text) => text.clone(),
        Value::Array(items) => format!(
            "[{}]",
            items.iter().map(yaml_inline).collect::<Vec<_>>().join(", ")
        ),
        Value::Object(object) => format!(
            "{{{}}}",
            object
                .iter()
                .map(|(key, value)| format!("{}: {}", yaml_key(key), yaml_inline(value)))
                .collect::<Vec<_>>()
                .join(", ")
        ),
        // JSON scalars are valid YAML 1.2 flow scalars.
        other => other.to_string(),
    }
}

fn yaml_key(key: &str) -> String {
    if plain_safe(key) {
        key.to_owned()
    } else {
        Value::String(key.to_owned()).to_string()
    }
}

/// The top-level key a frontmatter line starts, if any.
pub(crate) fn line_key(line: &str) -> Option<String> {
    if line.starts_with([' ', '\t', '#', '-']) || line.is_empty() {
        return None;
    }
    let (key, rest) = if let Some(quoted) = line.strip_prefix('"') {
        let close = quoted.find('"')?;
        (quoted[..close].to_owned(), &quoted[close + 1..])
    } else if let Some(quoted) = line.strip_prefix('\'') {
        let close = quoted.find('\'')?;
        (quoted[..close].to_owned(), &quoted[close + 1..])
    } else {
        let colon = line.find(':')?;
        (line[..colon].trim_end().to_owned(), &line[colon..])
    };
    let rest = rest.trim_start_matches(' ');
    let after = rest.strip_prefix(':')?;
    (after.is_empty() || after.starts_with([' ', '\t'])).then_some(key)
}

/// The top-level keys of a block body with the bytes each owns: the key line
/// and the continuation lines after it (indented or `-` lines, and blank
/// lines only when an indented line follows). Comments, trailing blank lines,
/// and lines under neither stay with no key.
pub(crate) fn key_spans(source: &str, body: &Range<usize>) -> Vec<(String, Range<usize>)> {
    let indented = |text: &str| text.starts_with([' ', '\t', '-']);
    let mut spans = Vec::new();
    for entry in front::entries(source, body.clone()) {
        let Some(key) = (entry.kind == front::EntryKind::Key)
            .then(|| line_key(&source[entry.head.clone()]))
            .flatten()
        else {
            continue;
        };
        let mut lines = front::line_ranges(source, entry.range.clone());
        let mut end = lines.next().map_or(entry.range.start, |line| line.end);
        for line in lines {
            let text = front::content(source, &line);
            let continues = indented(text)
                || (text.trim().is_empty()
                    && front::line_ranges(source, line.end..body.end)
                        .map(|next| front::content(source, &next))
                        .find(|next| !next.trim().is_empty())
                        .is_some_and(indented));
            if !continues {
                break;
            }
            end = line.end;
        }
        spans.push((key, entry.range.start..end));
    }
    spans
}

/// The `# comment` at the end of a key's first line, with the spaces before
/// it. The YAML scanner decides what is one: without a comment the key and
/// its value read the same.
pub(crate) fn key_comment<'a>(source: &'a str, span: &Range<usize>) -> Option<&'a str> {
    let line = front::content(source, &front::line_ranges(source, span.clone()).next()?);
    let entry = &source[span.clone()];
    let mut whole = None;
    line.match_indices('#')
        .filter(|(at, _)| line[..*at].ends_with([' ', '\t']))
        .find(|(at, _)| {
            let whole = whole.get_or_insert_with(|| yaml_tokens(entry));
            whole.is_some()
                && *whole == yaml_tokens(&format!("{}{}", &line[..*at], &entry[line.len()..]))
        })
        .map(|(at, _)| &line[line[..at].trim_end().len()..])
}

fn yaml_tokens(text: &str) -> Option<Vec<yaml_rust2::scanner::TokenType>> {
    let mut scanner = yaml_rust2::scanner::Scanner::new(text.chars());
    let tokens = scanner.by_ref().map(|token| token.1).collect();
    scanner.get_error().is_none().then_some(tokens)
}

/// Sets and removes top-level frontmatter keys while keeping every other
/// byte, including comments and the formatting of untouched keys. A note
/// without frontmatter gets a new block at its start. Returns `Ok(None)` when
/// nothing would change. Errors name the reason: `invalid_frontmatter` when
/// the current block is not a YAML mapping, `duplicate_key` when a key to
/// change appears twice, `invalid_key` for an empty key or one with a line
/// break, and `unrepresentable` when the result would not read back as
/// requested.
pub fn edit_frontmatter(
    source: &str,
    set: &Map<String, Value>,
    remove: &[String],
) -> Result<Option<FrontmatterEdit>, &'static str> {
    if set
        .keys()
        .chain(remove)
        .any(|key| key.trim().is_empty() || key.contains(['\r', '\n']) || key != key.trim())
    {
        return Err("invalid_key");
    }
    let newline = source
        .find('\n')
        .filter(|offset| source[..*offset].ends_with('\r'))
        .map_or("\n", |_| "\r\n");
    let edit = match front::block(source) {
        None => {
            if set.is_empty() {
                return Ok(None);
            }
            let bom = if source.starts_with('\u{feff}') { 3 } else { 0 };
            let mut block = format!("---{newline}");
            for (key, value) in set {
                block.push_str(&format!(
                    "{}: {}{newline}",
                    yaml_key(key),
                    yaml_inline(value)
                ));
            }
            block.push_str(&format!("---{newline}"));
            FrontmatterEdit {
                start_byte: bom,
                end_byte: bom,
                replacement: block,
            }
        }
        Some(found) => {
            let current = frontmatter(source).ok_or("invalid_frontmatter")?;
            if current.value.is_none() {
                return Err("invalid_frontmatter");
            }
            let body = found.body;
            let spans = key_spans(source, &body);
            for key in set.keys().chain(remove) {
                if spans.iter().filter(|(name, _)| name == key).count() > 1 {
                    return Err("duplicate_key");
                }
            }
            // Removals first: a key both set and removed is set.
            let mut changes: Vec<(&Range<usize>, Option<String>)> = Vec::new();
            for (name, range) in &spans {
                if let Some(value) = set.get(name) {
                    let comment = key_comment(source, range).unwrap_or_default();
                    let text = format!(
                        "{}: {}{comment}{newline}",
                        yaml_key(name),
                        yaml_inline(value)
                    );
                    changes.push((range, Some(text)));
                } else if remove.contains(name) {
                    changes.push((range, None));
                }
            }
            let appended: String = set
                .iter()
                .filter(|(key, _)| !spans.iter().any(|(name, _)| name == *key))
                .map(|(key, value)| format!("{}: {}{newline}", yaml_key(key), yaml_inline(value)))
                .collect();
            let mut replacement = String::new();
            let mut cursor = body.start;
            for (range, text) in changes {
                replacement.push_str(&source[cursor..range.start]);
                replacement.extend(text);
                cursor = range.end;
            }
            replacement.push_str(&source[cursor..body.end]);
            if !appended.is_empty() && !replacement.is_empty() && !replacement.ends_with('\n') {
                replacement.push_str(newline);
            }
            replacement.push_str(&appended);
            FrontmatterEdit {
                start_byte: body.start,
                end_byte: body.end,
                replacement,
            }
        }
    };
    if source[edit.start_byte..edit.end_byte] == edit.replacement {
        return Ok(None);
    }
    let mut result = source.to_owned();
    result.replace_range(edit.start_byte..edit.end_byte, &edit.replacement);
    let Some(Frontmatter {
        value: Some(Value::Object(object)),
        ..
    }) = frontmatter(&result)
    else {
        return Err("unrepresentable");
    };
    let set_ok = set
        .iter()
        .all(|(key, value)| object.get(key) == Some(value));
    let removed_ok = remove
        .iter()
        .all(|key| set.contains_key(key) || !object.contains_key(key));
    if !set_ok || !removed_ok {
        return Err("unrepresentable");
    }
    Ok(Some(edit))
}

/// The note's properties for an editor, in source order, as JSON:
/// `{"present": bool, "properties": [[key, value], ...] | null, "error":
/// string | null}`. Values are typed (text, number, true/false, lists,
/// nested mappings); `properties` is null when the block is not a valid
/// mapping, which an editor shows as such instead of the YAML.
pub fn properties_json(source: &str) -> String {
    let Some(block) = frontmatter(source) else {
        return serde_json::json!({"present": false, "properties": [], "error": null}).to_string();
    };
    let ordered = match YamlLoader::load_from_str(&block.raw) {
        Ok(documents) => match documents.first() {
            None | Some(Yaml::Null) => Some(Vec::new()),
            Some(Yaml::Hash(hash)) => Some(
                hash.iter()
                    .map(|(key, value)| {
                        let key = match key {
                            Yaml::String(text) => text.clone(),
                            other => yaml_to_json(other).to_string(),
                        };
                        Value::Array(vec![Value::String(key), yaml_to_json(value)])
                    })
                    .collect::<Vec<_>>(),
            ),
            Some(_) => None,
        },
        Err(_) => None,
    };
    serde_json::json!({
        "present": true,
        "properties": ordered,
        "error": block.error.or_else(|| ordered_error(&ordered)),
    })
    .to_string()
}

fn ordered_error(ordered: &Option<Vec<Value>>) -> Option<String> {
    ordered
        .is_none()
        .then(|| "frontmatter is not a mapping".to_owned())
}

/// Plans a property edit from JSON `{"set": {key: value}, "remove": [key]}`:
/// the one byte patch `{"start_byte", "end_byte", "replacement"}` that
/// [`edit_frontmatter`] gives, or `null` when nothing changes. The same
/// rules as MCP's `set_frontmatter`; errors are its codes, plus
/// `invalid_request` for malformed JSON. Use
/// [`frontmatter_edit_json_with_types`] to check the note's declared kinds.
pub fn frontmatter_edit_json(source: &str, request: &str) -> Result<String, &'static str> {
    frontmatter_edit_json_with_types(source, request, None).map_err(|error| error.code())
}

/// Normalizes `set` against the note's declared object type, read from its
/// `type` field and the vault's `.frostflake/types.json` text. Missing,
/// unusable, or undeclared definitions leave the values to the frontmatter
/// writer's own rules, as for batch writes. A mismatch is returned before an
/// edit is planned, using the same `pkm_objects` value rule as object creation.
fn checked_set(
    source: &str,
    set: &Map<String, Value>,
    types_json: Option<&str>,
) -> Result<Map<String, Value>, PropertyKindMismatch> {
    let Some(types_json) = types_json else {
        return Ok(set.clone());
    };
    let Ok(types) = TypeSet::parse(types_json) else {
        return Ok(set.clone());
    };
    let Some(type_name) = frontmatter(source)
        .and_then(|block| block.value)
        .and_then(|fields| {
            fields
                .get("type")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
    else {
        return Ok(set.clone());
    };
    let Some(kind) = types.get(&type_name) else {
        return Ok(set.clone());
    };
    let mut checked = Map::new();
    for (key, value) in set {
        let normalized = match kind.properties.iter().find(|property| property.key == *key) {
            Some(property) => property_value(key, property.value_kind(), value)?,
            None => value.clone(),
        };
        checked.insert(key.clone(), normalized);
    }
    Ok(checked)
}

/// As [`frontmatter_edit_json`], with the vault's `.frostflake/types.json`
/// text. A declared value of the wrong kind fails with `property_kind_mismatch`
/// and the readable sentence before any byte patch exists. The text may also
/// be passed by the caller as the request's `types` field.
pub fn frontmatter_edit_json_with_types(
    source: &str,
    request: &str,
    types_json: Option<&str>,
) -> Result<String, PropertyEditError> {
    Ok(match property_edit(source, request, types_json)? {
        None => "null".to_owned(),
        Some((range, replacement)) => serde_json::json!({
            "start_byte": range.start,
            "end_byte": range.end,
            "replacement": replacement,
        })
        .to_string(),
    })
}

/// [`frontmatter_edit_json_with_types`] for a caller in Rust: the range to
/// replace and the new text, or `None` when nothing changes.
pub fn property_edit(
    source: &str,
    request: &str,
    types_json: Option<&str>,
) -> Result<Option<(std::ops::Range<usize>, String)>, PropertyEditError> {
    let request: Value =
        serde_json::from_str(request).map_err(|_| PropertyEditError::simple("invalid_request"))?;
    let empty = Map::new();
    let set = match request.get("set") {
        None => &empty,
        Some(Value::Object(set)) => set,
        Some(_) => return Err(PropertyEditError::simple("invalid_request")),
    };
    let remove = match request.get("remove") {
        None => Vec::new(),
        Some(Value::Array(keys)) => keys
            .iter()
            .map(|key| {
                key.as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| PropertyEditError::simple("invalid_request"))
            })
            .collect::<Result<Vec<_>, _>>()?,
        Some(_) => return Err(PropertyEditError::simple("invalid_request")),
    };
    let types = types_json.or_else(|| request.get("types").and_then(Value::as_str));
    let set = checked_set(source, set, types)?;
    Ok(edit_frontmatter(source, &set, &remove)
        .map_err(PropertyEditError::simple)?
        .map(|edit| (edit.start_byte..edit.end_byte, edit.replacement)))
}

#[cfg(test)]
mod tests {
    #[test]
    fn tags_merge_frontmatter_and_tree_tags_and_follow_the_tree_quirks() {
        let source = "---\ntags: [Draft, area/x]\n---\nBody #inline and `#code`.\n";
        assert_eq!(tags(source), ["area/x", "draft", "inline"]);
        // Obsidian wants a non-numeric character in a tag: the tree refuses
        // the old scanner's `#2026-12-07`.
        // The tree also drops a trailing slash, which names no deeper tag.
        assert_eq!(tags("Due #2026-12-07 and #area/path/.\n"), ["area/path"]);
        // A heading link is not a tag.
        assert_eq!(
            tags("See [[#Top]] and [[Note#Part]].\n"),
            Vec::<String>::new()
        );
    }

    #[test]
    fn links_and_tasks_inside_code_are_not_consumers_input() {
        let source = "```\n[[Note]] [x](Note.md) - [ ] fake\n```\n\n[[Note]]\n\n- [x] real\n";
        let links = links(source);
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].start_byte, source.rfind("[[Note]]").unwrap());
        let tasks = tasks(source);
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].state, "done");
        assert_eq!(tasks[0].start_byte, source.find("- [x] real").unwrap());
    }

    use super::*;

    /// The scanners `frontmatter` and `edit_frontmatter` used before
    /// frontmatter splitting moved to `pkm_syntax::front`, kept as the
    /// reference for the agreement test.
    mod legacy {
        use serde_json::{Map, Value};

        use super::super::{
            Frontmatter, FrontmatterEdit, frontmatter, line_key, yaml_inline, yaml_key,
        };

        /// The note's lines as (byte offset, content without line ending).
        pub fn lines(source: &str) -> Vec<(usize, &str)> {
            let bom = if source.starts_with('\u{feff}') { 3 } else { 0 };
            let mut offset = bom;
            source[bom..]
                .split_inclusive('\n')
                .map(|raw| {
                    let start = offset;
                    offset += raw.len();
                    let content = raw.strip_suffix('\n').unwrap_or(raw);
                    (start, content.strip_suffix('\r').unwrap_or(content))
                })
                .collect()
        }

        /// Index of the closing `---` line, when the note starts with frontmatter.
        pub fn frontmatter_close(lines: &[(usize, &str)]) -> Option<usize> {
            if lines.first()?.1 != "---" {
                return None;
            }
            lines
                .iter()
                .skip(1)
                .position(|(_, line)| *line == "---" || *line == "...")
                .map(|index| index + 1)
        }

        /// The old block range: `(start_byte, end_byte, raw)`.
        pub fn block(source: &str) -> Option<(usize, usize, String)> {
            let lines = lines(source);
            let close = frontmatter_close(&lines)?;
            let body_start = lines[1].0;
            let body_end = lines[close].0;
            let end_byte = lines
                .get(close + 1)
                .map_or(source.len(), |(start, _)| *start);
            Some((
                lines[0].0,
                end_byte,
                source[body_start..body_end].to_owned(),
            ))
        }

        pub fn edit(
            source: &str,
            set: &Map<String, Value>,
            remove: &[String],
        ) -> Result<Option<FrontmatterEdit>, &'static str> {
            if set
                .keys()
                .chain(remove)
                .any(|key| key.trim().is_empty() || key.contains(['\r', '\n']) || key != key.trim())
            {
                return Err("invalid_key");
            }
            let newline = source
                .find('\n')
                .filter(|offset| source[..*offset].ends_with('\r'))
                .map_or("\n", |_| "\r\n");
            let all = lines(source);
            let edit = match frontmatter_close(&all) {
                None => {
                    if set.is_empty() {
                        return Ok(None);
                    }
                    let bom = if source.starts_with('\u{feff}') { 3 } else { 0 };
                    let mut block = format!("---{newline}");
                    for (key, value) in set {
                        block.push_str(&format!(
                            "{}: {}{newline}",
                            yaml_key(key),
                            yaml_inline(value)
                        ));
                    }
                    block.push_str(&format!("---{newline}"));
                    FrontmatterEdit {
                        start_byte: bom,
                        end_byte: bom,
                        replacement: block,
                    }
                }
                Some(close) => {
                    let current = frontmatter(source).ok_or("invalid_frontmatter")?;
                    if current.value.is_none() {
                        return Err("invalid_frontmatter");
                    }
                    let body = &all[1..close];
                    // Spans of top-level keys: the key line and its continuation lines.
                    let mut spans: Vec<(String, usize, usize)> = Vec::new();
                    for (index, (_, line)) in body.iter().enumerate() {
                        if let Some(key) = line_key(line) {
                            spans.push((key, index, index + 1));
                        } else if let Some(last) = spans.last_mut()
                            && last.2 == index
                            && (line.starts_with([' ', '\t', '-'])
                                || (line.trim().is_empty()
                                    && body[index + 1..]
                                        .iter()
                                        .find(|(_, next)| !next.trim().is_empty())
                                        .is_some_and(|(_, next)| {
                                            next.starts_with([' ', '\t', '-'])
                                        })))
                        {
                            last.2 = index + 1;
                        }
                    }
                    for key in set.keys().chain(remove) {
                        if spans.iter().filter(|(name, _, _)| name == key).count() > 1 {
                            return Err("duplicate_key");
                        }
                    }
                    let mut replaced: Vec<Option<String>> = vec![None; body.len()];
                    let mut dropped = vec![false; body.len()];
                    let mut appended = String::new();
                    for (key, value) in set {
                        let text = format!("{}: {}{newline}", yaml_key(key), yaml_inline(value));
                        match spans.iter().find(|(name, _, _)| name == key) {
                            Some((_, from, to)) => {
                                replaced[*from] = Some(text);
                                for slot in &mut dropped[from + 1..*to] {
                                    *slot = true;
                                }
                            }
                            None => appended.push_str(&text),
                        }
                    }
                    for key in remove {
                        if let Some((_, from, to)) = spans.iter().find(|(name, _, _)| name == key) {
                            for slot in &mut dropped[*from..*to] {
                                *slot = true;
                            }
                        }
                    }
                    let start = all[1].0;
                    let end = all[close].0;
                    let mut replacement = String::new();
                    for (index, (offset, _)) in body.iter().enumerate() {
                        let next = body.get(index + 1).map_or(end, |(next, _)| *next);
                        if let Some(text) = &replaced[index] {
                            replacement.push_str(text);
                        } else if !dropped[index] {
                            replacement.push_str(&source[*offset..next]);
                        }
                    }
                    if !appended.is_empty()
                        && !replacement.is_empty()
                        && !replacement.ends_with('\n')
                    {
                        replacement.push_str(newline);
                    }
                    replacement.push_str(&appended);
                    FrontmatterEdit {
                        start_byte: start,
                        end_byte: end,
                        replacement,
                    }
                }
            };
            if source[edit.start_byte..edit.end_byte] == edit.replacement {
                return Ok(None);
            }
            let mut result = source.to_owned();
            result.replace_range(edit.start_byte..edit.end_byte, &edit.replacement);
            let Some(Frontmatter {
                value: Some(Value::Object(object)),
                ..
            }) = frontmatter(&result)
            else {
                return Err("unrepresentable");
            };
            let set_ok = set
                .iter()
                .all(|(key, value)| object.get(key) == Some(value));
            let removed_ok = remove
                .iter()
                .all(|key| set.contains_key(key) || !object.contains_key(key));
            if !set_ok || !removed_ok {
                return Err("unrepresentable");
            }
            Ok(Some(edit))
        }
    }

    const NOTE: &str = "\u{feff}---\r\ntags: [Lab, safety]\r\nupdated: 2026-12-01\r\nowner:\r\n  name: Novak\r\n---\r\n# Spills\r\n\r\nSee [[Waste bins#Yellow|bins]] and ![[diagram.png]] #Chem/acids #42\r\nAlso [protocol](Procedures/Spill%20kit.md#Steps) and [web](https://example.org/a.md).\r\n`[[not a link]] #nottag` <!-- [[hidden]] -->\r\n```\r\n[[fenced]] #fenced\r\n```\r\nBlock ref [[Résumé#^abc123]].\r\n";

    #[test]
    fn frontmatter_parses_yaml_and_keeps_raw_text_and_range() {
        let parsed = frontmatter(NOTE).unwrap();
        assert_eq!(parsed.start_byte, 3);
        assert!(NOTE[parsed.start_byte..parsed.end_byte].starts_with("---\r\ntags:"));
        assert!(NOTE[parsed.end_byte..].starts_with("# Spills"));
        let value = parsed.value.unwrap();
        assert_eq!(value["tags"], serde_json::json!(["Lab", "safety"]));
        assert_eq!(value["updated"], "2026-12-01");
        assert_eq!(value["owner"]["name"], "Novak");
        assert!(parsed.raw.starts_with("tags: [Lab, safety]\r\n"));
    }

    #[test]
    fn invalid_yaml_is_returned_raw_with_an_error() {
        let source = "---\ntags: [unclosed\n---\nBody #ok\n";
        let parsed = frontmatter(source).unwrap();
        assert!(
            parsed.value.is_none() && parsed.error.is_some(),
            "{parsed:?}"
        );
        assert_eq!(parsed.raw, "tags: [unclosed\n");
        assert_eq!(tags(source), ["ok"]);
        let scalar = frontmatter("---\njust text\n---\n").unwrap();
        assert_eq!(
            scalar.error.as_deref(),
            Some("frontmatter is not a mapping")
        );
        assert!(frontmatter("No frontmatter\n---\n").is_none());
    }

    #[test]
    fn tags_merge_frontmatter_and_prose_outside_code() {
        assert_eq!(tags(NOTE), ["chem/acids", "lab", "safety"]);
        assert_eq!(
            tags("---\ntags: one, Two three\n---\n"),
            ["one", "three", "two"]
        );
        assert!(tags("# Heading\nissue#5 and #7\n").is_empty());
    }

    #[test]
    fn tags_accept_numeric_nested_and_combining_forms() {
        assert_eq!(
            tags("#2026/12 #2026 #12/a #a/2026\n"),
            ["12/a", "2026/12", "a/2026"]
        );
        assert_eq!(tags("#cafe\u{301} #café\n"), ["café"]);
    }

    #[test]
    fn links_cover_wikilinks_embeds_and_relative_markdown() {
        let found = links(NOTE);
        let summary: Vec<_> = found
            .iter()
            .map(|link| {
                (
                    link.kind,
                    link.target.as_str(),
                    link.heading.as_deref(),
                    link.block.as_deref(),
                    link.alias.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            summary,
            [
                (
                    LinkKind::Wikilink,
                    "Waste bins",
                    Some("Yellow"),
                    None,
                    Some("bins")
                ),
                (LinkKind::Embed, "diagram.png", None, None, None),
                (
                    LinkKind::Markdown,
                    "Procedures/Spill kit.md",
                    Some("Steps"),
                    None,
                    Some("protocol")
                ),
                (LinkKind::Wikilink, "Résumé", None, Some("abc123"), None),
            ]
        );
        for link in &found {
            let text = &NOTE[link.start_byte..link.end_byte];
            assert!(text.ends_with("]]") || text.ends_with(')'), "{text}");
        }
        assert_eq!(
            &NOTE[found[0].start_byte..found[0].end_byte],
            "[[Waste bins#Yellow|bins]]"
        );
    }

    /// The shared `pkm_syntax::front` splitting gives the metadata layer the
    /// same block range, raw text, and property-edit patches as its former
    /// line scanner, on generated notes with comments, blank lines, nested
    /// values, block scalars, quoted and duplicate keys, CRLF, a BOM, and
    /// unterminated fences.
    #[test]
    fn shared_splitting_agrees_with_the_former_scanner() {
        const LINES: &[&str] = &[
            "title: Pump",
            "count: 3",
            "tags: [a, b]",
            "tags:",
            "  - a",
            "  - b",
            "- stray",
            "'quoted': 1",
            "\"a:b\": 2",
            "plain words",
            "# comment",
            "  # indented comment",
            "",
            "",
            "   ",
            "nested:",
            "  inner: 1",
            "  list:",
            "    - x",
            "summary: |",
            "  text: here",
            "",
            "  more",
            "folded: >-",
            "  fold",
            "title: Again",
            "---x",
            "key:",
            "other: [x,",
            "  y]",
        ];
        const KEYS: &[&str] = &[
            "title", "count", "tags", "quoted", "summary", "new", "nested",
        ];
        let mut state: u64 = 0xbadc0de;
        let mut next = |limit: usize| {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (state >> 33) as usize % limit
        };
        let (mut blocks, mut edits, mut refused) = (0, 0, 0);
        for _ in 0..6000 {
            let eol = if next(3) == 0 { "\r\n" } else { "\n" };
            let mut source = String::new();
            if next(8) == 0 {
                source.push('\u{feff}');
            }
            if next(12) != 0 {
                source.push_str("---");
                source.push_str(eol);
                for _ in 0..next(9) {
                    source.push_str(LINES[next(LINES.len())]);
                    source.push_str(eol);
                }
                match next(10) {
                    0 => source.push_str("---"),
                    1 => source.push_str(&format!("...{eol}")),
                    2 => source.push_str("--- \n"),
                    _ => source.push_str(&format!("---{eol}")),
                }
            }
            source.push_str("Body\n");

            let old = legacy::block(&source);
            let new = frontmatter(&source);
            assert_eq!(
                old,
                new.map(|found| (found.start_byte, found.end_byte, found.raw)),
                "{source:?}"
            );
            blocks += usize::from(old.is_some());

            let mut set = Map::new();
            for _ in 0..next(3) {
                let key = KEYS[next(KEYS.len())];
                set.insert(key.to_owned(), serde_json::json!([next(100), "x y"]));
            }
            let remove: Vec<String> = (0..next(3))
                .map(|_| KEYS[next(KEYS.len())].to_owned())
                .collect();
            let (old, new) = (
                legacy::edit(&source, &set, &remove),
                edit_frontmatter(&source, &set, &remove),
            );
            assert_eq!(old, new, "{source:?} set {set:?} remove {remove:?}");
            match old {
                Ok(Some(_)) => edits += 1,
                Err(_) => refused += 1,
                Ok(None) => {}
            }
        }
        // The corpus reaches blocks, real patches, and refusals.
        assert!(
            blocks > 3000 && edits > 1500 && refused > 100,
            "{blocks} {edits} {refused}"
        );
    }

    fn apply(source: &str, set: Value, remove: &[&str]) -> Result<String, &'static str> {
        let set = set.as_object().cloned().unwrap_or_default();
        let remove: Vec<String> = remove.iter().map(|key| key.to_string()).collect();
        Ok(match edit_frontmatter(source, &set, &remove)? {
            None => source.to_owned(),
            Some(edit) => {
                let mut result = source.to_owned();
                result.replace_range(edit.start_byte..edit.end_byte, &edit.replacement);
                result
            }
        })
    }

    #[test]
    fn properties_for_an_editor_keep_source_order_and_types() {
        let source = "\u{feff}---\r\ntitle: Plan\r\ntags: [b, a]\r\ncount: 3\r\ndone: true\r\nwhen: 2026-12-05\r\n---\r\nBody\r\n";
        let json: Value = serde_json::from_str(&properties_json(source)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"present": true, "error": null, "properties": [
                ["title", "Plan"], ["tags", ["b", "a"]], ["count", 3], ["done", true], ["when", "2026-12-05"],
            ]})
        );
        let none: Value = serde_json::from_str(&properties_json("Body\n")).unwrap();
        assert_eq!(none["present"], false);
        let broken: Value = serde_json::from_str(&properties_json("---\n- a\n---\n")).unwrap();
        assert_eq!(broken["properties"], Value::Null);
        assert!(broken["error"].is_string());
        // An edit plan is one byte patch; applying it changes only that key.
        let plan: Value = serde_json::from_str(
            &frontmatter_edit_json(source, r#"{"set": {"count": 4}}"#).unwrap(),
        )
        .unwrap();
        let (start, end) = (
            plan["start_byte"].as_u64().unwrap() as usize,
            plan["end_byte"].as_u64().unwrap() as usize,
        );
        let mut edited = source.to_owned();
        edited.replace_range(start..end, plan["replacement"].as_str().unwrap());
        assert_eq!(edited, source.replace("count: 3", "count: 4"));
        assert_eq!(
            frontmatter_edit_json(source, r#"{"set": {"count": 3}}"#).unwrap(),
            "null"
        );
        assert_eq!(
            frontmatter_edit_json(source, "nope"),
            Err("invalid_request")
        );
    }

    #[test]
    fn a_changed_value_keeps_the_comment_after_it() {
        for (line, expected) in [
            ("a: 1 # crowns", "a: 2 # crowns"),
            ("a: 'x # y'   # why", "a: 2   # why"),
            ("a: \"x \\\" # y\"", "a: 2"),
            ("a: it's fine # it's", "a: 2 # it's"),
            ("a: the 'old one # note", "a: 2 # note"),
            ("a: [x, 'b # c'] # list", "a: 2 # list"),
            ("a: x#y", "a: 2"),
            ("a: Smith, \"Bob # note", "a: 2 # note"),
            ("a: 'it''s # 1'", "a: 2"),
            ("a: 'it''s # 1' # real", "a: 2 # real"),
            ("a: {\"b\":\"c # d\", e: 'f # g'} # map", "a: 2 # map"),
            ("a: [it's, \"b # c\"] # list", "a: 2 # list"),
            ("a: !!str \"b # c\" # tag", "a: 2 # tag"),
            ("a: {\"k\" :'v # c'} # real", "a: 2 # real"),
            ("a: {[b]:'v # c'} # real", "a: 2 # real"),
            ("a: &x['b # c'] # real", "a: 2 # real"),
            ("a: b [\"x # y\"] # real", "a: 2 # y\"] # real"),
            ("a: [x, # first\r\n  y]", "a: 2 # first"),
            ("a: 'x # y\r\n  z'", "a: 2"),
            ("a: | # text\r\n  x # y", "a: 2 # text"),
            ("a: # empty", "a: 2 # empty"),
            ("a: # items\r\n  - x", "a: 2 # items"),
        ] {
            let source = format!("---\r\n{line}\r\nb: 1\r\n---\r\n");
            assert_eq!(
                apply(&source, serde_json::json!({ "a": 2 }), &[]).unwrap(),
                format!("---\r\n{expected}\r\nb: 1\r\n---\r\n")
            );
        }
    }

    #[test]
    fn frontmatter_edits_keep_comments_and_untouched_keys() {
        let source = "\u{feff}---\r\n# owner comment\r\ntitle: \"Spills\"   # keep\r\ntags:\r\n  - lab\r\n  - safety\r\nupdated: 2026-11-01\r\n---\r\nBody [[link]]\r\n";
        let result = apply(
            source,
            serde_json::json!({"updated": "2026-12-06", "tags": ["lab", "chem/acids"], "reviewed": true}),
            &["title"],
        )
        .unwrap();
        assert_eq!(
            result,
            "\u{feff}---\r\n# owner comment\r\ntags: [lab, chem/acids]\r\nupdated: 2026-12-06\r\nreviewed: true\r\n---\r\nBody [[link]]\r\n"
        );
        assert_eq!(
            apply(source, serde_json::json!({"updated": "2026-11-01"}), &[]).unwrap(),
            source
        );
        assert_eq!(
            apply(source, serde_json::json!({}), &["missing"]).unwrap(),
            source
        );
    }

    #[test]
    fn frontmatter_edits_create_blocks_quote_values_and_refuse_unsafe_input() {
        assert_eq!(
            apply(
                "Body\n",
                serde_json::json!({"status": "draft", "note": "a: b # c", "n": "42"}),
                &[]
            )
            .unwrap(),
            "---\n\"n\": \"42\"\nnote: \"a: b # c\"\nstatus: draft\n---\nBody\n"
        );
        assert_eq!(
            apply("Body\n", serde_json::json!({}), &["x"]).unwrap(),
            "Body\n"
        );
        assert_eq!(
            apply(
                "---\ntags: [unclosed\n---\n",
                serde_json::json!({"a": 1}),
                &[]
            ),
            Err("invalid_frontmatter")
        );
        assert_eq!(
            apply("---\na: 1\na: 2\n---\n", serde_json::json!({"a": 3}), &[]),
            Err("invalid_frontmatter")
        );
        assert_eq!(
            apply("x\n", serde_json::json!({" a": 1}), &[]),
            Err("invalid_key")
        );
        let nested = apply(
            "---\nowner:\n  name: Novak\n\n  team: lab\nkeep: yes\n---\n",
            serde_json::json!({"owner": {"name": "Haddad"}}),
            &[],
        )
        .unwrap();
        assert_eq!(nested, "---\nowner: {name: Haddad}\nkeep: yes\n---\n");
    }

    #[test]
    fn tasks_cover_states_due_dates_and_tags_outside_code() {
        let source = "---\nnote: - [ ] not a task\n---\n- [ ] Call Novak [due:: 2026-12-08] #ops\r\n  * [x] Done (due:: 2026-11-30)\n1. [-] Dropped 📅 2026-12-01\n- [/] Halfway\n- [?] Odd\n- [ ]no space\n```\n- [ ] fenced\n```\n- plain item\n";
        let found = tasks(source);
        let summary: Vec<_> = found
            .iter()
            .map(|task| {
                (
                    task.line,
                    task.state.as_str(),
                    task.text.as_str(),
                    task.due.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            summary,
            [
                (4, "open", "Call Novak #ops", Some("2026-12-08")),
                (5, "done", "Done", Some("2026-11-30")),
                (6, "cancelled", "Dropped", Some("2026-12-01")),
                (7, "in_progress", "Halfway", None),
                (8, "?", "Odd", None),
            ]
        );
        assert_eq!(found[0].tags, ["ops"]);
        assert_eq!(
            &source[found[0].start_byte..found[0].end_byte],
            "- [ ] Call Novak [due:: 2026-12-08] #ops"
        );
        assert_eq!(
            &source[found[1].start_byte..found[1].end_byte],
            "  * [x] Done (due:: 2026-11-30)"
        );
    }

    #[test]
    fn tasks_read_every_dataview_field_form() {
        let source = "- [x] Write report [due:: 2026-12-12] (scheduled:: 2026-12-10) \
                      [start:: 2026-12-09] [created:: 2026-12-01] \
                      [completion:: 2026-12-11] [priority:: HIGH] \
                      [repeat:: every week] #ops\n";
        let found = tasks(source);
        assert_eq!(found.len(), 1);
        let task = &found[0];
        assert_eq!(task.state, "done");
        assert_eq!(task.due.as_deref(), Some("2026-12-12"));
        assert_eq!(task.scheduled.as_deref(), Some("2026-12-10"));
        assert_eq!(task.start.as_deref(), Some("2026-12-09"));
        assert_eq!(task.created.as_deref(), Some("2026-12-01"));
        assert_eq!(task.completion.as_deref(), Some("2026-12-11"));
        assert_eq!(task.priority.as_deref(), Some("high"));
        assert_eq!(task.repeat.as_deref(), Some("every week"));
        assert_eq!(task.text, "Write report #ops");
        assert_eq!(task.tags, ["ops"]);
    }

    #[test]
    fn tasks_read_emoji_fields_and_every_priority_emoji() {
        let source = "- [ ] Ship it 📅 2026-12-12 ⏳ 2026-12-10 🛫 2026-12-09 \
                      ➕ 2026-12-01 ✅ 2026-12-11 🔁 every month 🔺\n";
        let found = tasks(source);
        assert_eq!(found.len(), 1);
        let task = &found[0];
        assert_eq!(task.due.as_deref(), Some("2026-12-12"));
        assert_eq!(task.scheduled.as_deref(), Some("2026-12-10"));
        assert_eq!(task.start.as_deref(), Some("2026-12-09"));
        assert_eq!(task.created.as_deref(), Some("2026-12-01"));
        assert_eq!(task.completion.as_deref(), Some("2026-12-11"));
        assert_eq!(task.priority.as_deref(), Some("highest"));
        assert_eq!(task.repeat.as_deref(), Some("every month"));
        assert_eq!(task.text, "Ship it");

        let by_emoji = [
            ("🔺", "highest"),
            ("⏫", "high"),
            ("🔼", "medium"),
            ("⏬", "low"),
            ("🔽", "lowest"),
        ];
        for (emoji, priority) in by_emoji {
            let line = format!("- [/] Job {emoji}\n");
            let found = tasks(&line);
            assert_eq!(found.len(), 1);
            assert_eq!(found[0].priority.as_deref(), Some(priority), "{emoji}");
            assert_eq!(found[0].text, "Job", "{emoji}");
        }
    }

    #[test]
    fn tasks_global_filter_matches_the_exact_tag_only() {
        let source = "- [ ] A #task\n- [ ] B #task/sub\n- [ ] C #Task\n- [ ] D\n";
        let found = tasks_filtered(source, Some("#task"));
        let texts: Vec<_> = found.iter().map(|task| task.text.as_str()).collect();
        assert_eq!(texts, ["A", "C"]);
        assert!(
            found[0].tags.is_empty(),
            "the global tag leaves the tag list"
        );

        let every = tasks_filtered(source, None);
        assert_eq!(every.len(), 4);
        assert_eq!(every[0].tags, ["task"]);

        let nested = tasks_filtered(source, Some("#task/sub"));
        assert_eq!(nested.len(), 1);
        assert_eq!(nested[0].text, "B");
    }

    fn plan_on(source: &str, edit: &TaskEdit) -> Result<Option<TaskPatch>, &'static str> {
        let (start, end) = {
            let task = &tasks(source)[0];
            (task.start_byte, task.end_byte)
        };
        plan_task_edit(source, start, end, edit)
    }

    fn applied(source: &str, patch: &TaskPatch) -> String {
        let mut result = source.to_owned();
        result.replace_range(patch.start_byte..patch.end_byte, &patch.replacement);
        result
    }

    fn status(status: &str, today: &str) -> TaskEdit {
        TaskEdit::Status {
            status: status.to_owned(),
            today: today.to_owned(),
        }
    }

    fn field(field: TaskField, value: Option<&str>) -> TaskEdit {
        TaskEdit::Field {
            field,
            value: value.map(str::to_owned),
        }
    }

    #[test]
    fn plan_task_edit_marking_done_appends_completion_before_block_id() {
        let source = "- [ ] Call Novak #task ^call1\nnext\n";
        let patch = plan_on(source, &status("done", "2026-12-09"))
            .unwrap()
            .unwrap();
        assert_eq!(
            applied(source, &patch),
            "- [x] Call Novak #task [completion:: 2026-12-09] ^call1\nnext\n"
        );
    }

    #[test]
    fn checking_an_ordinary_checkbox_changes_its_mark_only() {
        let source = "- [ ] Milk 📅 2026-12-01 [x:: 1]\r\n";
        let patch = plan_on(source, &TaskEdit::Check { done: true })
            .unwrap()
            .unwrap();
        assert_eq!(
            applied(source, &patch),
            "- [x] Milk 📅 2026-12-01 [x:: 1]\r\n"
        );
        assert_eq!(plan_on(source, &TaskEdit::Check { done: false }), Ok(None));
    }

    #[test]
    fn plan_task_edit_reopening_removes_completion() {
        let source = "- [x] Call Novak [completion:: 2026-12-09]\n";
        let patch = plan_on(source, &status("open", "2026-12-09"))
            .unwrap()
            .unwrap();
        assert_eq!(applied(source, &patch), "- [ ] Call Novak\n");

        let patch = plan_on(source, &status("in_progress", "2026-12-09"))
            .unwrap()
            .unwrap();
        assert_eq!(applied(source, &patch), "- [/] Call Novak\n");
    }

    #[test]
    fn plan_task_edit_done_keeps_existing_completion_and_no_change_is_none() {
        let done = "- [x] Done [completion:: 2026-12-01]\n";
        assert_eq!(plan_on(done, &status("done", "2026-12-09")), Ok(None));
        let open = "- [ ] Open\n";
        assert_eq!(plan_on(open, &status("open", "2026-12-09")), Ok(None));
        let half = "- [/] Half\n";
        assert_eq!(
            plan_on(half, &status("in_progress", "2026-12-09")),
            Ok(None)
        );
    }

    #[test]
    fn plan_task_edit_preserves_bytes_outside_line_in_crlf_frontmatter_note() {
        let source = "---\ntitle: x\n---\nbefore\n- [ ] Call #task\r\nafter\r\n";
        let patch = plan_on(source, &status("done", "2026-12-09"))
            .unwrap()
            .unwrap();
        let result = applied(source, &patch);
        assert!(result.starts_with(&source[..patch.start_byte]));
        assert!(result.ends_with(&source[patch.end_byte..]));
        assert!(result.contains("\r\nafter\r\n"), "{result:?}");
        assert!(result.contains("- [x] Call #task [completion:: 2026-12-09]\r\n"));
    }

    #[test]
    fn plan_task_edit_field_replaces_in_place_as_dataview() {
        let cases = [
            (
                "- [ ] A [due:: 2026-12-01] [due:: 2026-12-02]\n",
                TaskField::Due,
                "2026-12-12",
                "- [ ] A [due:: 2026-12-12]\n",
            ),
            (
                "- [ ] A (due:: 2026-12-01)\n",
                TaskField::Due,
                "2026-12-12",
                "- [ ] A (due:: 2026-12-12)\n",
            ),
            (
                "- [ ] A 📅 2026-12-01\n",
                TaskField::Due,
                "2026-12-12",
                "- [ ] A [due:: 2026-12-12]\n",
            ),
            (
                "- [ ] A 🔺\n",
                TaskField::Priority,
                "low",
                "- [ ] A [priority:: low]\n",
            ),
            (
                "- [ ] A 🔁 every week\n",
                TaskField::Repeat,
                "every month",
                "- [ ] A [repeat:: every month]\n",
            ),
        ];
        for (source, which, value, expected) in cases {
            let patch = plan_on(source, &field(which, Some(value)))
                .unwrap()
                .unwrap();
            assert_eq!(applied(source, &patch), expected, "{source}");
        }
    }

    #[test]
    fn plan_task_edit_field_inserts_dataview_before_block_id() {
        let source = "- [ ] A #task ^id1\n";
        let patch = plan_on(source, &field(TaskField::Scheduled, Some("2026-12-10")))
            .unwrap()
            .unwrap();
        assert_eq!(
            applied(source, &patch),
            "- [ ] A #task [scheduled:: 2026-12-10] ^id1\n"
        );

        let source = "- [ ] A\n";
        let patch = plan_on(source, &field(TaskField::Priority, Some("high")))
            .unwrap()
            .unwrap();
        assert_eq!(applied(source, &patch), "- [ ] A [priority:: high]\n");
    }

    #[test]
    fn plan_task_edit_field_remove_clears_dataview_and_emoji_forms() {
        let cases = [
            ("- [ ] A [due:: 2026-12-01] now\n", "- [ ] A now\n"),
            ("- [ ] A 📅 2026-12-01\n", "- [ ] A\n"),
            ("- [ ] A (due:: 2026-12-01)\n", "- [ ] A\n"),
        ];
        for (source, expected) in cases {
            let patch = plan_on(source, &field(TaskField::Due, None))
                .unwrap()
                .unwrap();
            assert_eq!(applied(source, &patch), expected, "{source}");
        }
        assert_eq!(plan_on("- [ ] A\n", &field(TaskField::Due, None)), Ok(None));
    }

    #[test]
    fn plan_task_edit_refuses_bad_status_date_value_and_range() {
        let source = "- [ ] A\n";
        assert_eq!(
            plan_on(source, &status("doing stuff", "2026-12-09")),
            Err("invalid_status")
        );
        assert_eq!(
            plan_on(source, &status("done", "tomorrow")),
            Err("invalid_date")
        );
        assert_eq!(
            plan_on(source, &field(TaskField::Due, Some("next week"))),
            Err("invalid_value")
        );
        assert_eq!(
            plan_on(source, &field(TaskField::Priority, Some("urgent"))),
            Err("invalid_value")
        );
        assert_eq!(
            plan_on(source, &field(TaskField::Repeat, Some("every ] week"))),
            Err("invalid_value")
        );
        let plain = "- [ ] A\nplain\n";
        assert_eq!(
            plan_task_edit(
                plain,
                plain.find("plain").unwrap(),
                plain.find("plain").unwrap() + 5,
                &field(TaskField::Due, Some("2026-12-12")),
            ),
            Err("invalid_task")
        );
        // A one-character custom status is the mark itself.
        let patch = plan_on(source, &status("?", "2026-12-09"))
            .unwrap()
            .unwrap();
        assert_eq!(applied(source, &patch), "- [?] A\n");
    }

    fn update(source: &str, change: impl FnOnce(&mut TaskChanges)) -> String {
        let mut changes = TaskChanges {
            today: "2026-12-22".into(),
            filter: "#task".into(),
            ..TaskChanges::default()
        };
        change(&mut changes);
        let patch = plan_on(source, &TaskEdit::Update(Box::new(changes)))
            .unwrap()
            .unwrap();
        applied(source, &patch)
    }

    #[test]
    fn every_plugin_field_reads_in_both_written_forms() {
        let dataview = "  - [ ] A #task [id:: a-1] [dependsOn:: b, c_2] [onCompletion:: delete] [cancelled:: 2026-12-01] [due:: 2026-02-30]\n";
        let emoji = "  - [ ] A #task \u{1f194} a-1 \u{26d4} b,c_2 \u{1f3c1} delete \u{274c} 2026-12-01 [due:: 2026-02-30]\n";
        for source in [dataview, emoji] {
            let task = &tasks_filtered(source, Some("#task"))[0];
            assert_eq!(task.text, "A", "{source}");
            assert_eq!(task.id.as_deref(), Some("a-1"));
            assert_eq!(task.depends_on, ["b", "c_2"]);
            assert_eq!(task.on_completion.as_deref(), Some("delete"));
            assert_eq!(task.cancelled.as_deref(), Some("2026-12-01"));
            assert_eq!(task.invalid_dates, ["due"]);
            assert_eq!(task.indent, 2);
        }
    }

    #[test]
    fn one_update_edits_words_tags_and_fields_and_keeps_the_rest_of_the_line() {
        let source = "x\r\n* [ ] Old words #home #task (due:: 2026-12-20) \u{23eb} ^b1\r\ny\r\n";
        let result = update(source, |change| {
            change.text = Some("Call  #mom today".into());
            change.tags = Some(vec!["family".into()]);
            change.fields = vec![(TaskField::Due, Some("2026-12-24".into()))];
        });
        assert_eq!(
            result,
            "x\r\n* [ ] Call #mom today #family #task (due:: 2026-12-24) [priority:: high] ^b1\r\ny\r\n"
        );
    }

    #[test]
    fn an_emoji_line_keeps_the_time_after_its_date() {
        let result = update("- [ ] A \u{1f4c5} 2026-12-20 14:30\n", |change| {
            change.fields = vec![(TaskField::Priority, Some("low".into()))];
        });
        assert_eq!(
            result,
            "- [ ] A [due:: 2026-12-20 14:30] [priority:: low]\n"
        );
        assert_eq!(tasks(&result)[0].due.as_deref(), Some("2026-12-20"));
    }

    #[test]
    fn cancelling_stamps_a_date_and_ends_the_repeat() {
        let source = "- [ ] A [repeat:: every day] [due:: 2026-12-22]\n";
        let result = update(source, |change| change.status = Some("cancelled".into()));
        assert_eq!(
            result,
            "- [-] A [repeat:: every day] [due:: 2026-12-22] [cancelled:: 2026-12-22]\n"
        );
        let back = update(&result, |change| change.status = Some("open".into()));
        assert_eq!(back, source);
    }

    #[test]
    fn on_completion_delete_removes_only_the_finished_line() {
        let done = |source: &str| {
            let task = &tasks(source)[0];
            let patch =
                plan_task_completion(source, task.start_byte, task.end_byte, true, "2026-12-22")
                    .unwrap()
                    .unwrap();
            assert_eq!(patch.next_line, None);
            applied(source, &patch)
        };
        assert_eq!(
            done("a\r\n- [ ] B [onCompletion:: delete]\r\nc\r\n"),
            "a\r\nc\r\n"
        );
        assert_eq!(done("a\n- [ ] B [onCompletion:: delete]"), "a");
        assert_eq!(
            done("- [ ] B [repeat:: every day] [due:: 2026-12-22] [onCompletion:: delete]\nc\n"),
            "- [ ] B [repeat:: every day] [due:: 2026-12-23] [onCompletion:: delete]\nc\n"
        );
    }

    #[test]
    fn code_links_and_comments_in_a_task_are_left_alone() {
        for kept in [
            "`code #task  [due:: 2026-01-01]`",
            "``a ` 📅 2026-01-02``",
            "[[Note #task (due:: 2026-01-03)|the  words]]",
            "[see  #task 📅 2026-01-04](https://example.com/a_(id::3)?x=🔁)",
            "![pic (id:: a)](pic.png)",
            "<!-- #task  [due:: 2026-01-05] ⏫ -->",
            "%% #task  (repeat:: every day) %%",
            "https://example.com/(id::9)#task",
        ] {
            let source = format!("- [ ] Old {kept} end #task [due:: 2026-12-30] ^b\n");
            let task = &tasks_filtered(&source, Some("#task"))[0];
            assert_eq!(task.due.as_deref(), Some("2026-12-30"), "{kept}");
            assert_eq!(
                (&task.repeat, &task.id, &task.priority),
                (&None, &None, &None)
            );
            assert!(task.tags.is_empty(), "{kept}: {:?}", task.tags);
            // Every edit that rewrites the line keeps the bytes in there.
            let after = update(&source, |change| {
                change.tags = Some(vec!["home".into()]);
                change.fields = vec![
                    (TaskField::Due, Some("2026-12-31".into())),
                    (TaskField::Priority, Some("low".into())),
                ];
            });
            let wanted = format!(
                "- [ ] Old {kept} end #home #task [due:: 2026-12-31] [priority:: low] ^b\n"
            );
            assert_eq!(after, wanted);
            let plain = TaskEdit::MakePlain {
                filter: "#task".into(),
            };
            let patch = plan_on(&source, &plain).unwrap().unwrap();
            assert_eq!(
                applied(&source, &patch),
                format!("- [ ] Old {kept} end ^b\n")
            );
            // The tag in there does not make a checkbox a task.
            let checkbox = format!("- [ ] Old {kept} end\n");
            assert!(
                tasks_filtered(&checkbox, Some("#task")).is_empty(),
                "{kept}"
            );
        }
        // Fields that only look like a link, and an open `%%`, are fields and text.
        let task = &tasks("- [ ] 100%% [due:: 2026-12-30](repeat:: every week)\n")[0];
        assert_eq!(task.due.as_deref(), Some("2026-12-30"));
        assert_eq!(task.repeat.as_deref(), Some("every week"));
    }

    #[test]
    fn a_link_that_goes_on_in_the_next_line_is_not_cut() {
        let source = "- [ ] See #task [the\n  plan](a.md) now\n";
        let result = update(source, |change| change.status = Some("done".into()));
        assert_eq!(
            result,
            "- [x] See #task [completion:: 2026-12-22] [the\n  plan](a.md) now\n"
        );
        let words = TaskEdit::Update(Box::new(TaskChanges {
            text: Some("Other".into()),
            ..TaskChanges::default()
        }));
        assert_eq!(plan_on(source, &words), Err("spans_lines"));
    }

    #[test]
    fn reopening_takes_back_the_next_occurrence_only_as_it_was_written() {
        for eol in ["\n", "\r\n"] {
            for rule in ["every week", "every week when done"] {
                let source = [
                    "a",
                    &format!("  - [ ] B #task [repeat:: {rule}] [due:: 2026-12-20] ^b"),
                    "    - [ ] step",
                    "c",
                ]
                .join(eol);
                let line = |text: &str, at: usize| text.split(eol).nth(at).unwrap().to_owned();
                let edit = |text: &str, status: &str| {
                    let task = tasks(text)[0].clone();
                    let edit = TaskEdit::Update(Box::new(TaskChanges {
                        status: Some(status.into()),
                        today: "2026-12-22".into(),
                        ..TaskChanges::default()
                    }));
                    plan_task_edit(text, task.start_byte, task.end_byte, &edit)
                        .unwrap()
                        .unwrap()
                };
                let patch = edit(&source, "done");
                let next = patch.next_line.clone().unwrap();
                let mut done = source.clone();
                done.replace_range(
                    patch.start_byte..patch.end_byte,
                    &format!("{}{eol}{next}", patch.replacement),
                );
                assert_eq!(line(&done, 2), next);

                let patch = edit(&done, "open");
                assert_eq!(applied(&done, &patch), source);
                assert!(!patch.next_kept);
                // A cancelled task stays finished, and the series goes on.
                assert!(applied(&done, &edit(&done, "cancelled")).contains(&next));

                // Changed, ticked, moved or pushed away: it is the user's now.
                for changed in [
                    done.replace(&next, &format!("{next} more")),
                    done.replace(&next, &next.replace("[ ]", "[x]")),
                    done.replace(&next, &format!("new{eol}{next}")),
                ] {
                    let patch = edit(&changed, "open");
                    assert!(patch.next_kept);
                    let first = line(&changed, 1);
                    assert_eq!(
                        applied(&changed, &patch),
                        changed.replace(&first, &line(&source, 1)),
                    );
                }
            }
        }
        // Without a rule nothing was added, so there is nothing to tell.
        let patch = plan_task_completion("- [x] A\n", 0, 7, false, "2026-12-22");
        assert!(!patch.unwrap().unwrap().next_kept);
    }

    #[test]
    fn tasks_that_say_the_same_know_it() {
        let found = tasks("- [ ] A\n  - [ ] A\n- [x] A\n- [ ] A ^one\n- [ ] B\n");
        let twins: Vec<bool> = found.iter().map(|task| task.twin).collect();
        assert_eq!(twins, [true, true, false, false, false]);
    }

    #[test]
    fn a_task_becomes_a_checkbox_and_back() {
        let source = "- [ ] Milk #shop #task [due:: 2026-12-24] ^m\n";
        let filter = || "#task".to_owned();
        let patch = plan_on(source, &TaskEdit::MakePlain { filter: filter() })
            .unwrap()
            .unwrap();
        let plain = applied(source, &patch);
        assert_eq!(plain, "- [ ] Milk #shop ^m\n");
        assert!(tasks_filtered(&plain, Some("#task")).is_empty());
        let patch = plan_on(&plain, &TaskEdit::MakeTask { filter: filter() })
            .unwrap()
            .unwrap();
        assert_eq!(applied(&plain, &patch), "- [ ] Milk #shop #task ^m\n");
    }

    #[test]
    fn plan_task_completion_spawns_the_next_occurrence() {
        // Emoji line, completing on Friday 2026-12-11: the done line is
        // stored as Dataview and gains the completion stamp; the spawn is
        // open, its due advanced a week, no completion field.
        let source = "- [ ] Sweep floors \u{1f501} every week \u{1f4c5} 2026-12-11 ^id9\n";
        let task = &tasks(source)[0];
        let patch =
            plan_task_completion(source, task.start_byte, task.end_byte, true, "2026-12-11")
                .unwrap()
                .unwrap();
        assert!(
            patch.replacement.starts_with("- [x] Sweep floors"),
            "{}",
            patch.replacement
        );
        assert!(
            patch.replacement.contains("[completion:: 2026-12-11]"),
            "{}",
            patch.replacement
        );
        let next = patch.next_line.expect("spawn");
        assert!(next.starts_with("- [ ] Sweep floors"), "{next}");
        assert!(next.contains("[due:: 2026-12-18]"), "{next}");
        assert!(next.contains("[repeat:: every week]"), "{next}");
        assert!(!next.contains("completion"), "{next}");
        assert!(!next.contains("^id9"), "{next}");

        // Dataview line: dates advance in bracket form, priority kept.
        let source = "- [ ] Report [priority:: high] [due:: 2026-12-11] [repeat:: every 2 weeks]\n";
        let task = &tasks(source)[0];
        let patch =
            plan_task_completion(source, task.start_byte, task.end_byte, true, "2026-12-11")
                .unwrap()
                .unwrap();
        let next = patch.next_line.expect("spawn");
        assert!(next.contains("[due:: 2026-12-25]"), "{next}");
        assert!(next.contains("[priority:: high]"), "{next}");

        // `when done`: advance from today, not the stale due date.
        let source = "- [ ] Sweep \u{1f501} every week when done \u{1f4c5} 2026-11-27\n";
        let task = &tasks(source)[0];
        let patch =
            plan_task_completion(source, task.start_byte, task.end_byte, true, "2026-12-11")
                .unwrap()
                .unwrap();
        let next = patch.next_line.expect("spawn");
        assert!(next.contains("[due:: 2026-12-18]"), "{next}");

        // `[/]` in-progress recurring task completes and spawns open.
        let source = "- [/] Water plants [due:: 2026-12-11] [repeat:: every day]\n";
        let task = &tasks(source)[0];
        let patch =
            plan_task_completion(source, task.start_byte, task.end_byte, true, "2026-12-11")
                .unwrap()
                .unwrap();
        assert!(
            patch.replacement.starts_with("- [x] Water plants"),
            "{}",
            patch.replacement
        );
        let next = patch.next_line.expect("spawn");
        assert!(next.starts_with("- [ ] Water plants"), "{next}");
        assert!(next.contains("[due:: 2026-12-12]"), "{next}");
    }

    #[test]
    fn plan_task_completion_without_a_rule_just_completes() {
        // No repeat: no spawn. Unparseable repeat: completes, no spawn.
        let source = "- [ ] One-off [due:: 2026-12-11]\n";
        let task = &tasks(source)[0];
        let patch =
            plan_task_completion(source, task.start_byte, task.end_byte, true, "2026-12-11")
                .unwrap()
                .unwrap();
        assert_eq!(patch.next_line, None);
        let source = "- [ ] Odd \u{1f501} every someday \u{1f4c5} 2026-12-11\n";
        let task = &tasks(source)[0];
        let patch =
            plan_task_completion(source, task.start_byte, task.end_byte, true, "2026-12-11")
                .unwrap()
                .unwrap();
        assert_eq!(patch.next_line, None);
        // Reopening never spawns.
        let source =
            "- [x] Done [due:: 2026-12-11] [repeat:: every week] [completion:: 2026-12-11]\n";
        let task = &tasks(source)[0];
        let patch =
            plan_task_completion(source, task.start_byte, task.end_byte, false, "2026-12-11")
                .unwrap()
                .unwrap();
        assert_eq!(patch.next_line, None);
        assert!(
            patch.replacement.starts_with("- [ ] Done"),
            "{}",
            patch.replacement
        );
        assert!(
            !patch.replacement.contains("completion"),
            "{}",
            patch.replacement
        );
        // Already done, no completion field yet: stamping it again is
        // still a no-change done (the planner keeps completion-less
        // done lines done) - nothing spawns twice.
        let source =
            "- [x] Done [due:: 2026-12-11] [repeat:: every week] [completion:: 2026-12-11]\n";
        let task = &tasks(source)[0];
        assert_eq!(
            plan_task_completion(source, task.start_byte, task.end_byte, true, "2026-12-11"),
            Ok(None)
        );
    }

    #[test]
    fn task_edit_json_round_trips_the_host_request() {
        let source = "- [ ] A [due:: 2026-12-01]\n";
        let task = &tasks(source)[0];
        let (start, end) = (task.start_byte, task.end_byte);
        let request = format!(
            "{{\"start_byte\":{start},\"end_byte\":{end},\"edit\":{{\"kind\":\"field\",\"field\":\"due\",\"value\":null}}}}"
        );
        let json = task_edit_json(source, &request).unwrap();
        let patch: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(patch["start_byte"], start);
        assert_eq!(patch["end_byte"], end);
        assert_eq!(patch["replacement"], "- [ ] A");
        assert_eq!(
            task_edit_json(source, "{\"start_byte\":0}"),
            Err("invalid_request")
        );
    }

    /// The one task of `source` that says `text`, and an update planned on it.
    fn update_under(source: &str, text: &str, changes: TaskChanges) -> String {
        let task = tasks_filtered(source, Some("#task"))
            .into_iter()
            .find(|task| task.text == text)
            .unwrap();
        let changes = TaskChanges {
            today: "2026-12-25".into(),
            filter: "#task".into(),
            ..changes
        };
        let patch = plan_task_edit(
            source,
            task.start_byte,
            task.end_byte,
            &TaskEdit::Update(Box::new(changes)),
        )
        .unwrap();
        let mut after = source.to_owned();
        if let Some(patch) = patch {
            let next = patch.next_line.map(|next| format!("\n{next}"));
            after.replace_range(
                patch.start_byte..patch.end_byte,
                &(patch.replacement + next.as_deref().unwrap_or("")),
            );
        }
        after
    }

    fn details(source: &str) -> Vec<(String, String)> {
        tasks_filtered(source, Some("#task"))
            .into_iter()
            .map(|task| {
                if task.detail_end > 0 {
                    assert!(source[..task.detail_end].ends_with(|c: char| !c.is_whitespace()));
                }
                (task.text, task.detail)
            })
            .collect()
    }

    #[test]
    fn the_detail_of_a_task_is_what_is_indented_under_it() {
        let of = |source: &str| details(source).remove(0).1;
        assert_eq!(of("- [ ] A #task\n  one\n  two\n\nPlain"), "one\ntwo");
        assert_eq!(
            of("- [ ] A #task\r\n\tone\r\n\t  - deeper\r\n\r\n\tthree\r\n- [ ] B #task\r\n"),
            "one\n  - deeper\n\nthree"
        );
        assert_eq!(
            of("- [ ] A #task\n  - [ ] milk\n  - [x] eggs\n"),
            "- [ ] milk\n- [x] eggs",
            "a checklist that is no task"
        );
        assert_eq!(
            of("- [ ] A #task\n  one\n  - [ ] B #task\n    two\n"),
            "one"
        );
        assert_eq!(of("1. [ ] A #task\n one\n"), "one", "words that go on");
        for none in [
            "- [ ] A #task\n",
            "- [ ] A #task",
            "- [ ] A #task\n\n",
            "- [ ] A #task\nlazy\n",
            "- [ ] A #task\n - sibling\n",
            "- [ ] A #task\n # Heading\n",
            "- [ ] A #task\n\n  \n\nAfter",
            "  - [ ] A #task\n  - other\n",
            "- [ ] A #task\n> quote\n",
        ] {
            assert_eq!(of(none), "", "{none:?}");
        }
        assert_eq!(
            of("> - [ ] A #task\n>   one\n>\n>   two\n> out\n"),
            "one\n\ntwo"
        );
    }

    #[test]
    fn an_edited_detail_changes_only_what_stands_under_the_task() {
        let detail = |text: &str| TaskChanges {
            detail: Some(text.into()),
            ..TaskChanges::default()
        };
        let source = "Top\n- [ ] A #task 📅 2026-12-30\n    one\n- [ ] B #task\n\nEnd";
        assert_eq!(
            update_under(source, "A", detail("one\n\n- two\n  deep\n")),
            "Top\n- [ ] A #task 📅 2026-12-30\n    one\n\n    - two\n      deep\n- [ ] B #task\n\nEnd"
        );
        assert_eq!(update_under(source, "A", detail("one")), source);
        assert_eq!(
            update_under(source, "A", detail(" \n")),
            "Top\n- [ ] A #task 📅 2026-12-30\n- [ ] B #task\n\nEnd"
        );
        assert_eq!(
            update_under(source, "B", detail("---\nmore")),
            "Top\n- [ ] A #task 📅 2026-12-30\n    one\n- [ ] B #task\n\n  ---\n  more\n\nEnd"
        );
        assert_eq!(
            update_under("- [ ] A #task\r\nEnd", "A", detail("one\ntwo")),
            "- [ ] A #task\r\n  one\r\n  two\r\nEnd"
        );
        assert_eq!(
            update_under("> 1. [ ] A #task", "A", detail("one\n\ntwo")),
            "> 1. [ ] A #task\n>    one\n>\n>    two"
        );
        // Written and read again, it says the same.
        for text in [
            "one",
            "a\n\nb",
            "- x\n  - y",
            "---\na",
            "```\ncode\n```",
            "    code\nx",
        ] {
            let after = update_under(source, "B", detail(text));
            assert_eq!(details(&after)[1].1, text, "{after}");
            assert_eq!(update_under(&after, "B", detail("")), source);
        }
    }

    #[test]
    fn a_finished_task_takes_its_detail_with_it() {
        let done = |detail: Option<&str>| TaskChanges {
            status: Some("done".into()),
            detail: detail.map(str::to_owned),
            ..TaskChanges::default()
        };
        assert_eq!(
            update_under(
                "x\n- [ ] A #task [onCompletion:: delete]\n  one\n\n  two\ny\n",
                "A",
                done(None)
            ),
            "x\ny\n"
        );
        let weekly = "- [ ] A #task [repeat:: every week] [due:: 2026-12-25]\n  one\n";
        let next = "- [x] A #task [repeat:: every week] [due:: 2026-12-25] [completion:: 2026-12-25]\n- [ ] A #task [repeat:: every week] [due:: 2027-01-01]\n";
        assert_eq!(
            update_under(weekly, "A", done(None)),
            format!("{next}  one\n")
        );
        assert_eq!(
            update_under(weekly, "A", done(Some("two"))),
            format!("{next}  two\n")
        );
    }

    #[test]
    fn a_task_has_a_time_of_day() {
        let line = "- [ ] Call Ada [time:: 9:00] [due:: 2026-12-24] [repeat:: every day] #task";
        let task = &tasks(line)[0];
        assert_eq!(
            (task.text.as_str(), task.time.as_deref()),
            ("Call Ada #task", Some("09:00"))
        );
        let edit = |line: &str, value: Option<&str>| {
            let edit = TaskEdit::Field {
                field: TaskField::Time,
                value: value.map(str::to_owned),
            };
            plan_task_edit(line, 0, line.len(), &edit).map(|patch| patch.unwrap().replacement)
        };
        assert_eq!(
            edit(line, Some("15:00")).unwrap(),
            line.replace("9:00", "15:00")
        );
        assert_eq!(
            edit(line, None).unwrap(),
            line.replace(" [time:: 9:00]", "")
        );
        assert_eq!(edit(line, Some("soon")), Err("invalid_value"));
        // A new one goes before the fields of the Tasks plugin, or to the end.
        assert_eq!(
            edit("- [ ] Call \u{1F4C5} 2026-12-24 ^a", Some("15:00")).unwrap(),
            "- [ ] Call [time:: 15:00] [due:: 2026-12-24] ^a"
        );
        assert_eq!(
            edit("- [ ] Call ^a", Some("15:00")).unwrap(),
            "- [ ] Call [time:: 15:00] ^a"
        );
        // The next one of a repeated task has the same time.
        let done = plan_task_completion(line, 0, line.len(), true, "2026-12-24")
            .unwrap()
            .unwrap();
        assert_eq!(
            done.next_line.unwrap(),
            "- [ ] Call Ada [time:: 9:00] [due:: 2026-12-25] [repeat:: every day] #task"
        );
        // Somebody's own field of that name stays in the words.
        let own = &tasks("- [ ] Paint [time:: 2 hours]")[0];
        assert_eq!(
            (own.text.as_str(), &own.time),
            ("Paint [time:: 2 hours]", &None)
        );
    }
}
