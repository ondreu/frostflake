//! Structured note metadata without I/O: frontmatter, tags, and links.
//!
//! Parsing never changes or rejects a note. Frontmatter that is not valid YAML
//! is returned raw with the parse error, and the rest of the note is still
//! read. Byte offsets refer to the original source, including a BOM.

use std::ops::Range;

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
fn prose_lines(source: &str) -> Vec<(usize, String)> {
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
fn frontmatter_tags(source: &str) -> Vec<String> {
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

fn percent_decode(text: &str) -> String {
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
    /// `in_progress` for `[/]`, otherwise the character itself.
    pub state: String,
    /// The text after the checkbox.
    pub text: String,
    /// `[due:: YYYY-MM-DD]`, `(due:: YYYY-MM-DD)`, or `📅 YYYY-MM-DD`.
    pub due: Option<String>,
    /// Inline tags on the line, normalized.
    pub tags: Vec<String>,
}

fn task_state(mark: char) -> String {
    match mark {
        ' ' => "open".into(),
        'x' | 'X' => "done".into(),
        '-' => "cancelled".into(),
        '/' => "in_progress".into(),
        other => other.to_string(),
    }
}

fn date_at(text: &str) -> Option<String> {
    let candidate = text.trim_start().get(..10)?;
    let bytes = candidate.as_bytes();
    let valid = bytes.iter().enumerate().all(|(index, byte)| match index {
        4 | 7 => *byte == b'-',
        _ => byte.is_ascii_digit(),
    });
    valid.then(|| candidate.to_owned())
}

fn task_due(text: &str) -> Option<String> {
    for marker in ["[due::", "(due::"] {
        if let Some(index) = text.find(marker)
            && let Some(date) = date_at(&text[index + marker.len()..])
        {
            return Some(date);
        }
    }
    let index = text.find('📅')?;
    date_at(&text[index + '📅'.len_utf8()..])
}

/// Checkbox tasks (`- [ ]`, `* [x]`, `+ [-]`, `1. [ ]`, indented or not)
/// outside frontmatter, code, comments, and math. The range is the whole
/// line without its line ending, as before.
pub fn tasks(source: &str) -> Vec<Task> {
    with_parsed(source, |parsed| {
        let tags = parsed.tags();
        parsed
            .tasks()
            .into_iter()
            .map(|marker| {
                let start = source[..marker.range.start]
                    .rfind('\n')
                    .map_or(0, |index| index + 1);
                let mut end = source[marker.range.start..]
                    .find('\n')
                    .map_or(source.len(), |index| marker.range.start + index);
                if end > start && source.as_bytes()[end - 1] == b'\r' {
                    end -= 1;
                }
                let text = source[marker.range.end..end].trim().to_owned();
                let line = source[..start]
                    .bytes()
                    .filter(|byte| *byte == b'\n')
                    .count()
                    + 1;
                let mut task_tags: Vec<String> = tags
                    .iter()
                    .filter(|tag| tag.range.start >= start && tag.range.end <= end)
                    .map(|tag| normalize_tag(&tag.name))
                    .collect();
                task_tags.sort();
                task_tags.dedup();
                Task {
                    line,
                    start_byte: start,
                    end_byte: end,
                    state: task_state(marker.state),
                    due: task_due(&text),
                    tags: task_tags,
                    text,
                }
            })
            .collect()
    })
}

/// A byte-range replacement that applies a frontmatter edit.
#[derive(Debug, PartialEq, Eq)]
pub struct FrontmatterEdit {
    pub start_byte: usize,
    pub end_byte: usize,
    pub replacement: String,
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
                    let text = format!("{}: {}{newline}", yaml_key(name), yaml_inline(value));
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
/// `invalid_request` for malformed JSON.
pub fn frontmatter_edit_json(source: &str, request: &str) -> Result<String, &'static str> {
    let request: Value = serde_json::from_str(request).map_err(|_| "invalid_request")?;
    let empty = Map::new();
    let set = match request.get("set") {
        None => &empty,
        Some(Value::Object(set)) => set,
        Some(_) => return Err("invalid_request"),
    };
    let remove = match request.get("remove") {
        None => Vec::new(),
        Some(Value::Array(keys)) => keys
            .iter()
            .map(|key| key.as_str().map(str::to_owned).ok_or("invalid_request"))
            .collect::<Result<Vec<_>, _>>()?,
        Some(_) => return Err("invalid_request"),
    };
    Ok(match edit_frontmatter(source, set, &remove)? {
        None => "null".to_owned(),
        Some(edit) => serde_json::json!({
            "start_byte": edit.start_byte,
            "end_byte": edit.end_byte,
            "replacement": edit.replacement,
        })
        .to_string(),
    })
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
                (
                    4,
                    "open",
                    "Call Novak [due:: 2026-12-08] #ops",
                    Some("2026-12-08")
                ),
                (5, "done", "Done (due:: 2026-11-30)", Some("2026-11-30")),
                (6, "cancelled", "Dropped 📅 2026-12-01", Some("2026-12-01")),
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
}
