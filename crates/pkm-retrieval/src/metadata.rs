//! Structured note metadata without I/O: frontmatter, tags, and links.
//!
//! Parsing never changes or rejects a note. Frontmatter that is not valid YAML
//! is returned raw with the parse error, and the rest of the note is still
//! read. Byte offsets refer to the original source, including a BOM.

use serde::Serialize;
use serde_json::{Map, Value};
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

/// The note's lines as (byte offset, content without line ending).
fn lines(source: &str) -> Vec<(usize, &str)> {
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
fn frontmatter_close(lines: &[(usize, &str)]) -> Option<usize> {
    if lines.first()?.1 != "---" {
        return None;
    }
    lines
        .iter()
        .skip(1)
        .position(|(_, line)| *line == "---" || *line == "...")
        .map(|index| index + 1)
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
    let lines = lines(source);
    let close = frontmatter_close(&lines)?;
    let body_start = lines[1].0;
    let body_end = lines[close].0;
    let end_byte = lines
        .get(close + 1)
        .map_or(source.len(), |(start, _)| *start);
    let raw = source[body_start..body_end].to_owned();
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
        start_byte: lines[0].0,
        end_byte,
        raw,
        value,
        error,
    })
}

/// Normalizes a tag for exact filtering: no leading `#`, lowercase, trimmed.
pub fn normalize_tag(tag: &str) -> String {
    tag.trim().trim_start_matches('#').to_lowercase()
}

fn is_tag_character(character: char) -> bool {
    character.is_alphanumeric() || matches!(character, '_' | '-' | '/')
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
    let lines = lines(source);
    let first = frontmatter_close(&lines).map_or(0, |close| close + 1);
    let mut fenced = false;
    let mut result = Vec::new();
    for (start, line) in lines.into_iter().skip(first) {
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
    for (_, line) in prose_lines(source) {
        let characters: Vec<(usize, char)> = line.char_indices().collect();
        for (position, &(index, character)) in characters.iter().enumerate() {
            if character != '#' {
                continue;
            }
            let after_boundary = position == 0 || characters[position - 1].1.is_whitespace();
            if !after_boundary {
                continue;
            }
            let rest = &line[index + 1..];
            let length: usize = rest
                .chars()
                .take_while(|character| is_tag_character(*character))
                .map(char::len_utf8)
                .sum();
            let tag = &rest[..length];
            if !tag.is_empty() && !tag.chars().all(|character| character.is_ascii_digit()) {
                found.push(normalize_tag(tag));
            }
        }
    }
    found.retain(|tag| !tag.is_empty());
    found.sort();
    found.dedup();
    found
}

fn split_target(target: &str) -> (String, Option<String>, Option<String>) {
    match target.split_once('#') {
        None => (target.trim().to_owned(), None, None),
        Some((note, rest)) => match rest.strip_prefix('^') {
            Some(block) => (note.trim().to_owned(), None, Some(block.trim().to_owned())),
            None => (note.trim().to_owned(), Some(rest.trim().to_owned()), None),
        },
    }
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

/// Wikilinks, embeds, and relative Markdown links in prose, in source order.
/// Links inside code, comments, and frontmatter are ignored. External URLs
/// are not note links.
pub fn links(source: &str) -> Vec<Link> {
    let mut found = Vec::new();
    for (start, line) in prose_lines(source) {
        let mut index = 0;
        while index < line.len() {
            let rest = &line[index..];
            let embed = rest.starts_with("![[");
            if (embed || rest.starts_with("[["))
                && let Some(close) = rest.find("]]")
            {
                let open = if embed { 3 } else { 2 };
                let inner = &rest[open..close];
                if !inner.is_empty() && !inner.contains("[[") {
                    let (target, alias) = match inner.split_once('|') {
                        Some((target, alias)) => (target, Some(alias.trim().to_owned())),
                        None => (inner, None),
                    };
                    let (target, heading, block) = split_target(target);
                    found.push(Link {
                        kind: if embed {
                            LinkKind::Embed
                        } else {
                            LinkKind::Wikilink
                        },
                        target,
                        heading,
                        block,
                        alias,
                        start_byte: start + index,
                        end_byte: start + index + close + 2,
                    });
                    index += close + 2;
                    continue;
                }
            }
            if rest.starts_with('[')
                && !rest.starts_with("[[")
                && let Some(text_end) = rest.find("](")
                && let Some(target_end) = rest[text_end + 2..].find(')')
            {
                let text = &rest[1..text_end];
                let raw_target = rest[text_end + 2..text_end + 2 + target_end].trim();
                let raw_target = raw_target
                    .strip_prefix('<')
                    .and_then(|target| target.strip_suffix('>'))
                    .unwrap_or(raw_target);
                let external = raw_target.contains("://")
                    || raw_target.starts_with("mailto:")
                    || raw_target.starts_with('#');
                let (note, heading, block) = split_target(&percent_decode(raw_target));
                let markdown = std::path::Path::new(&note)
                    .extension()
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("md"));
                if !text.contains('[') && !external && markdown {
                    found.push(Link {
                        kind: LinkKind::Markdown,
                        target: note,
                        heading,
                        block,
                        alias: Some(text.to_owned()).filter(|text| !text.is_empty()),
                        start_byte: start + index,
                        end_byte: start + index + text_end + 2 + target_end + 1,
                    });
                    index += text_end + 2 + target_end + 1;
                    continue;
                }
            }
            index += rest.chars().next().map_or(1, char::len_utf8);
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
