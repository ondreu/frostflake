//! Byte-preserving frontmatter schema changes shared by notebook hosts.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use yaml_rust2::{Yaml, YamlLoader, yaml::Hash};

use crate::{
    PropertyKind, VARIABLES, empty_line, eol_of, frontmatter_block, line_spans, property_value,
    valid_property_key, yaml_key, yaml_line, yaml_to_json,
};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum SchemaChange {
    Add {
        key: String,
        kind: PropertyKind,
        #[serde(default)]
        preset: Option<Value>,
    },
    Remove {
        key: String,
    },
    Rename {
        key: String,
        to: String,
    },
}

impl SchemaChange {
    pub fn key(&self) -> &str {
        match self {
            Self::Add { key, .. } | Self::Remove { key } | Self::Rename { key, .. } => key,
        }
    }

    pub fn validate(&self) -> Result<(), &'static str> {
        let valid =
            |key| valid_property_key(key) && !VARIABLES.contains(&key) && key != "frostflake";
        if !valid(self.key()) {
            return Err("invalid_property_key");
        }
        match self {
            Self::Rename { key, to } if key == to || !valid(to) => Err("invalid_property_key"),
            // A typed link requires a target, which the schema-add contract
            // does not supply. A vault-wide text property can hold wiki links.
            Self::Add {
                kind: PropertyKind::Link,
                ..
            } => Err("missing_link_target"),
            _ => Ok(()),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct ByteSplice {
    pub start_byte: usize,
    pub end_byte: usize,
    pub replacement: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SchemaEdit {
    pub splice: Option<ByteSplice>,
    /// The value at the old key, including an explicit YAML null.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub former_value: Option<Value>,
}

fn read_mapping(inner: &str) -> Result<Hash, &'static str> {
    let docs = YamlLoader::load_from_str(inner).map_err(|_| "invalid_frontmatter")?;
    match docs.as_slice() {
        [] | [Yaml::Null] => Ok(Hash::new()),
        [Yaml::Hash(map)] => Ok(map.clone()),
        _ => Err("invalid_frontmatter"),
    }
}

fn add_line(change: &SchemaChange, eol: &str) -> Result<String, &'static str> {
    let SchemaChange::Add { key, kind, preset } = change else {
        return Err("invalid_schema_change");
    };
    let Some(value) = preset else {
        return Ok(empty_line(&yaml_key(key), *kind, eol));
    };
    let value = property_value(key, *kind, value).map_err(|_| "property_kind_mismatch")?;
    Ok(yaml_line(&yaml_key(key), &value, eol))
}

fn entry_key(line: &str) -> Option<(&str, usize)> {
    if line.starts_with([' ', '\t', '#', '-']) {
        return None;
    }
    let colon = line.find(':')?;
    let key = line[..colon].trim_end();
    let bare = key
        .strip_prefix('"')
        .and_then(|value| value.strip_suffix('"'))
        .or_else(|| {
            key.strip_prefix('\'')
                .and_then(|value| value.strip_suffix('\''))
        })
        .unwrap_or(key);
    valid_property_key(bare).then_some((bare, key.len()))
}

// A YAML comment starts after whitespace, outside a quoted scalar.
fn inline_comment(line: &str) -> Option<&str> {
    let mut previous = ' ';
    let mut quote = None;
    let mut chars = line.char_indices();
    while let Some((at, character)) = chars.next() {
        match quote {
            Some('"') if character == '\\' => {
                chars.next();
            }
            Some(open) if character == open => quote = None,
            Some(_) => {}
            None if character == '#' && previous.is_whitespace() => return Some(&line[at..]),
            None if matches!(character, '\'' | '"')
                && (previous.is_whitespace() || matches!(previous, '[' | '{' | ',')) =>
            {
                quote = Some(character);
            }
            None => {}
        }
        previous = character;
    }
    None
}

/// Plans an exact edit to a Markdown frontmatter block. For layouts that
/// cannot be edited byte-locally, refuses before any write.
pub fn plan_schema_edit(source: &str, change: &SchemaChange) -> Result<SchemaEdit, &'static str> {
    change.validate()?;
    let mut result = SchemaEdit {
        splice: None,
        former_value: None,
    };
    let Some((bom, _, inner)) = frontmatter_block(source) else {
        if let SchemaChange::Add { .. } = change {
            let bom = source.len() - source.trim_start_matches('\u{feff}').len();
            if source[bom..].starts_with("---\n") || source[bom..].starts_with("---\r\n") {
                return Err("invalid_frontmatter");
            }
            let eol = eol_of(source);
            result.splice = Some(ByteSplice {
                start_byte: bom,
                end_byte: bom,
                replacement: format!("---{eol}{}---{eol}", add_line(change, eol)?),
            });
        }
        return Ok(result);
    };

    let eol = if source[bom..].starts_with("---\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let offset = bom + 3 + eol.len();
    let mut expected = read_mapping(inner)?;
    let old = Yaml::String(change.key().to_owned());
    let current = expected.get(&old).cloned();

    let (start, end, replacement) = match change {
        SchemaChange::Add { .. } => {
            if current.is_some() {
                // A hand-added value belongs to the object.
                return Ok(result);
            }
            let line = add_line(change, eol)?;
            expected.extend(read_mapping(&line)?);
            (inner.len(), inner.len(), line)
        }
        SchemaChange::Remove { .. } | SchemaChange::Rename { .. } => {
            let Some(current) = current else {
                return Ok(result);
            };
            result.former_value = Some(yaml_to_json(&current));
            expected.remove(&old);
            let ranges = line_spans(inner);
            let mut matching = ranges
                .iter()
                .enumerate()
                .filter_map(|(index, &(start, end))| {
                    let (key, width) = entry_key(&inner[start..end])?;
                    (key == change.key()).then_some((index, start, end, width))
                });
            let (index, start, end, width) =
                matching.next().ok_or("unsupported_frontmatter_layout")?;
            if matching.next().is_some() {
                return Err("duplicate_key");
            }
            match change {
                SchemaChange::Rename { to, .. } => {
                    let next = Yaml::String(to.clone());
                    if expected.insert(next, current).is_some() {
                        return Err("property_exists");
                    }
                    (start, start + width, yaml_key(to))
                }
                SchemaChange::Remove { .. } => {
                    let mut remove_end = end;
                    for &(start, end) in &ranges[index + 1..] {
                        let line = &inner[start..end];
                        if entry_key(line).is_some() {
                            break;
                        }
                        if !line.trim().is_empty() && !line.trim_start().starts_with('#') {
                            remove_end = end;
                        }
                    }
                    // Keep comment lines even when they lie between items of
                    // a removed sequence. A block scalar owns its content.
                    let head = inner[start + width..end].trim_start_matches([' ', '\t', ':']);
                    let mut replacement = inline_comment(head).unwrap_or_default().to_owned();
                    if !head.starts_with(['|', '>']) {
                        replacement.extend(
                            inner[end..remove_end]
                                .split_inclusive('\n')
                                .filter(|line| line.trim_start().starts_with('#')),
                        );
                    }
                    (start, remove_end, replacement)
                }
                SchemaChange::Add { .. } => unreachable!(),
            }
        }
    };

    let mut next = inner.to_owned();
    next.replace_range(start..end, &replacement);
    let parsed = read_mapping(&next)?;
    if parsed.len() != expected.len()
        || parsed
            .iter()
            .any(|(key, value)| expected.get(key) != Some(value))
    {
        return Err("unsupported_frontmatter_layout");
    }
    result.splice = Some(ByteSplice {
        start_byte: offset + start,
        end_byte: offset + end,
        replacement,
    });
    Ok(result)
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub enum TypeChangeMode {
    Map {
        /// Every named old key is mapped to a destination key or dropped.
        mapping: std::collections::BTreeMap<String, Option<String>>,
    },
    Template,
}

/// Replaces the frontmatter while preserving the original BOM and body.
/// The new type's schema supplies defaults for unmapped destination keys.
pub fn plan_type_frontmatter(
    source: &str,
    destination: &crate::ObjectType,
    mode: &TypeChangeMode,
) -> Result<ByteSplice, &'static str> {
    let (bom, end, inner) = frontmatter_block(source).ok_or("missing_frontmatter")?;
    let old = read_mapping(inner)?;
    if !old
        .get(&Yaml::String("type".into()))
        .is_some_and(|value| value.as_str().is_some())
    {
        return Err("untyped_note");
    }
    let mut mapped = std::collections::BTreeMap::new();
    if let TypeChangeMode::Map { mapping } = mode {
        for (from, to) in mapping {
            if from == "type" || from == "frostflake" {
                return Err("invalid_property_mapping");
            }
            let value = old
                .get(&Yaml::String(from.clone()))
                .ok_or("unknown_source_property")?;
            if let Some(to) = to {
                let property = destination
                    .properties
                    .iter()
                    .find(|property| property.key == *to)
                    .ok_or("unknown_destination_property")?;
                let value = if value.is_null() {
                    Value::Null
                } else {
                    property_value(to, property.kind, &yaml_to_json(value))
                        .map_err(|_| "property_kind_mismatch")?
                };
                if mapped.insert(to.as_str(), value).is_some() {
                    return Err("duplicate_destination_property");
                }
            }
        }
    }
    let eol = if source[bom..].starts_with("---\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let mut replacement = format!("---{eol}");
    replacement.push_str(&yaml_line(
        "type",
        &Value::String(destination.name.clone()),
        eol,
    ));
    for property in &destination.properties {
        let key = yaml_key(&property.key);
        match mapped
            .get(property.key.as_str())
            .or(property.default.as_ref())
        {
            Some(value) => replacement.push_str(&yaml_line(&key, value, eol)),
            None => replacement.push_str(&empty_line(&key, property.kind, eol)),
        }
    }
    replacement.push_str("---");
    if source[..end].ends_with('\n') {
        replacement.push_str(eol);
    }
    Ok(ByteSplice {
        start_byte: bom,
        end_byte: end,
        replacement,
    })
}

pub fn property_kind_registry_word(kind: PropertyKind) -> &'static str {
    match kind {
        PropertyKind::Text | PropertyKind::Link => "text",
        PropertyKind::Number => "number",
        PropertyKind::Date => "date",
        PropertyKind::Checkbox => "checkbox",
        PropertyKind::List => "list",
    }
}

/// The `.obsidian/types.json` text with one entry set or removed. Every
/// other byte — whitespace, key order, unknown keys and their values — is
/// carried over exactly: only the edited value (or the one entry) changes.
pub fn set_property_type_text(current: Option<&str>, property: &str, kind: Option<&str>) -> String {
    let Some(text) = current else {
        return match kind {
            Some(kind) => format!(
                "{{\n  {}: {}\n}}\n",
                json_string(property),
                json_string(kind)
            ),
            None => "{}\n".to_owned(),
        };
    };
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return text.to_owned();
    };
    if !value.is_object() {
        return text.to_owned();
    }
    let bytes = text.as_bytes();
    let Some(entry) = find_json_entry(bytes, property) else {
        if kind.is_none() {
            return text.to_owned();
        }
        return insert_json_entry(text, property, kind.unwrap());
    };
    match kind {
        Some(kind) => {
            let mut out = String::with_capacity(text.len() + kind.len());
            out.push_str(&text[..entry.value_start]);
            out.push_str(&json_string(kind));
            out.push_str(&text[entry.value_end..]);
            out
        }
        None => {
            let (start, end) = entry.removal_span(bytes);
            format!("{}{}", &text[..start], &text[end..])
        }
    }
}

fn json_string(value: &str) -> String {
    serde_json::to_string(value).expect("a property type serializes")
}

fn skip_json_ws(bytes: &[u8], mut at: usize) -> usize {
    while at < bytes.len() && bytes[at].is_ascii_whitespace() {
        at += 1;
    }
    at
}

fn skip_json_ws_backwards(bytes: &[u8], mut at: usize) -> usize {
    while at > 0 && bytes[at - 1].is_ascii_whitespace() {
        at -= 1;
    }
    at
}

fn json_string_end(bytes: &[u8], at: usize) -> Option<usize> {
    if bytes.get(at) != Some(&b'"') {
        return None;
    }
    let mut index = at + 1;
    while index < bytes.len() {
        match bytes[index] {
            b'\\' => index += 2,
            b'"' => return Some(index + 1),
            _ => index += 1,
        }
    }
    None
}

fn json_at(bytes: &[u8], at: usize, word: &str) -> bool {
    bytes.get(at..at + word.len()) == Some(word.as_bytes())
}

fn json_value_end(bytes: &[u8], at: usize) -> Option<usize> {
    let at = skip_json_ws(bytes, at);
    match bytes.get(at)? {
        b'"' => json_string_end(bytes, at),
        b'{' | b'[' => {
            let mut depth = 0usize;
            let mut in_string = false;
            let mut escaped = false;
            for (index, byte) in bytes.iter().enumerate().skip(at) {
                if in_string {
                    if escaped {
                        escaped = false;
                    } else if *byte == b'\\' {
                        escaped = true;
                    } else if *byte == b'"' {
                        in_string = false;
                    }
                } else {
                    match *byte {
                        b'"' => in_string = true,
                        b'{' | b'[' => depth += 1,
                        b'}' | b']' => {
                            depth = depth.checked_sub(1)?;
                            if depth == 0 {
                                return Some(index + 1);
                            }
                        }
                        _ => {}
                    }
                }
            }
            None
        }
        b't' if json_at(bytes, at, "true") => Some(at + 4),
        b'f' if json_at(bytes, at, "false") => Some(at + 5),
        b'n' if json_at(bytes, at, "null") => Some(at + 4),
        b'-' | b'0'..=b'9' => {
            let mut index = at;
            while index < bytes.len()
                && matches!(bytes[index], b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E')
            {
                index += 1;
            }
            Some(index)
        }
        _ => None,
    }
}

/// Byte spans of one top-level entry: the key's opening quote, and the
/// value's start and end.
struct JsonEntry {
    key_start: usize,
    value_start: usize,
    value_end: usize,
}

impl JsonEntry {
    /// The bytes to delete for `None`: the entry plus exactly one comma, so
    /// every other key keeps its own bytes.
    fn removal_span(&self, bytes: &[u8]) -> (usize, usize) {
        let after = skip_json_ws(bytes, self.value_end);
        if bytes.get(after) == Some(&b',') {
            return (self.key_start, after + 1);
        }
        let mut before = self.key_start;
        while before > 0 && bytes[before - 1].is_ascii_whitespace() {
            before -= 1;
        }
        if before > 0 && bytes[before - 1] == b',' {
            return (before - 1, self.value_end);
        }
        (self.key_start, self.value_end)
    }
}

fn find_json_entry(bytes: &[u8], property: &str) -> Option<JsonEntry> {
    let mut at = skip_json_ws(bytes, 0);
    if bytes.get(at) != Some(&b'{') {
        return None;
    }
    at = skip_json_ws(bytes, at + 1);
    while at < bytes.len() && bytes.get(at) != Some(&b'}') {
        let key_start = at;
        let key_end = json_string_end(bytes, at)?;
        let key: String = serde_json::from_slice(&bytes[key_start..key_end]).ok()?;
        at = skip_json_ws(bytes, key_end);
        if bytes.get(at) != Some(&b':') {
            return None;
        }
        let value_start = skip_json_ws(bytes, at + 1);
        let value_end = json_value_end(bytes, value_start)?;
        if key == property {
            return Some(JsonEntry {
                key_start,
                value_start,
                value_end,
            });
        }
        at = skip_json_ws(bytes, value_end);
        if bytes.get(at) == Some(&b',') {
            at = skip_json_ws(bytes, at + 1);
        } else if bytes.get(at) != Some(&b'}') {
            return None;
        }
    }
    None
}

/// Prepends one entry without rewriting any existing byte: everything after
/// the opening brace is copied verbatim after the insertion.
fn insert_json_entry(text: &str, property: &str, kind: &str) -> String {
    let bytes = text.as_bytes();
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let open = skip_json_ws(bytes, 0);
    let close = skip_json_ws_backwards(bytes, bytes.len()).saturating_sub(1);
    let empty = skip_json_ws(bytes, open + 1) == close;
    let mut entry = format!("{eol}  {}: {}", json_string(property), json_string(kind));
    if empty {
        entry.push_str(eol);
    } else {
        entry.push(',');
    }
    format!("{}{entry}{}", &text[..open + 1], &text[open + 1..])
}

/// Plans a schema edit to a definition, including a link property's target
/// in the template's namespaced metadata.
pub fn plan_template_schema_edit(
    source: &str,
    action: &SchemaChange,
) -> Result<SchemaEdit, &'static str> {
    let mut edit = plan_schema_edit(source, action)?;
    if matches!(action, SchemaChange::Add { .. })
        || !crate::definition_of(source).is_some_and(|definition| {
            definition
                .properties
                .iter()
                .any(|property| property.key == action.key() && property.target.is_some())
        })
    {
        return Ok(edit);
    }

    let mut updated = source.to_owned();
    if let Some(splice) = &edit.splice {
        updated.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
    }
    let (_, _, inner) = frontmatter_block(&updated).ok_or("invalid_frontmatter")?;
    let offset = inner.as_ptr() as usize - updated.as_ptr() as usize;
    let mut inside_definition = false;
    let mut links_indent = None;
    let mut span = None;
    for (start, end) in line_spans(inner) {
        let line = &inner[start..end];
        let field = line.trim_start_matches(' ');
        let indent = line.len() - field.len();
        let Some((key, width)) = entry_key(field) else {
            continue;
        };
        if indent == 0 {
            inside_definition = key == "frostflake";
            links_indent = None;
        } else if inside_definition {
            if let Some(parent) = links_indent {
                if indent <= parent {
                    links_indent = None;
                } else if key == action.key() {
                    span = Some((start + indent, start + indent + width, start, end));
                    break;
                }
            }
            if key == "links" {
                links_indent = Some(indent);
            }
        }
    }
    let (key_start, key_end, line_start, line_end) =
        span.ok_or("unsupported_frontmatter_layout")?;
    match action {
        SchemaChange::Rename { to, .. } => {
            updated.replace_range(offset + key_start..offset + key_end, &yaml_key(to))
        }
        SchemaChange::Remove { .. } => {
            let suffix = &inner[key_end..line_end];
            let comment = inline_comment(suffix);
            let indentation = &inner[line_start..key_start];
            let replacement =
                comment.map_or_else(String::new, |comment| format!("{indentation}{comment}"));
            updated.replace_range(offset + line_start..offset + line_end, &replacement);
        }
        SchemaChange::Add { .. } => unreachable!(),
    }
    let definition = crate::definition_of(&updated).ok_or("invalid_frontmatter")?;
    if definition
        .properties
        .iter()
        .any(|property| property.key == action.key())
    {
        return Err("unsupported_frontmatter_layout");
    }
    if let SchemaChange::Rename { to, .. } = action
        && !definition
            .properties
            .iter()
            .any(|property| property.key == *to && property.target.is_some())
    {
        return Err("unsupported_frontmatter_layout");
    }
    let prefix = source
        .chars()
        .zip(updated.chars())
        .take_while(|(before, after)| before == after)
        .map(|(character, _)| character.len_utf8())
        .sum::<usize>();
    let suffix = source[prefix..]
        .chars()
        .rev()
        .zip(updated[prefix..].chars().rev())
        .take_while(|(before, after)| before == after)
        .map(|(character, _)| character.len_utf8())
        .sum::<usize>();
    edit.splice = Some(ByteSplice {
        start_byte: prefix,
        end_byte: source.len() - suffix,
        replacement: updated[prefix..updated.len() - suffix].into(),
    });
    Ok(edit)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn removing_a_property_keeps_its_inline_comment() {
        let source =
            "---\r\nweight: \"before # inside\" # keep this\r\n# standalone\r\n---\r\nbody";
        let action = SchemaChange::Remove {
            key: "weight".into(),
        };
        let edit = plan_schema_edit(source, &action).unwrap().splice.unwrap();
        let mut after = source.to_owned();
        after.replace_range(edit.start_byte..edit.end_byte, &edit.replacement);
        assert_eq!(after, "---\r\n# keep this\r\n# standalone\r\n---\r\nbody");
    }

    #[test]
    fn only_add_creates_missing_frontmatter_after_the_bom() {
        let source = "\u{feff}A body\r\n";
        let add = SchemaChange::Add {
            key: "weight".into(),
            kind: PropertyKind::Number,
            preset: Some(json!(3)),
        };
        let edit = plan_schema_edit(source, &add).unwrap().splice.unwrap();
        assert_eq!((edit.start_byte, edit.end_byte), (3, 3));
        assert_eq!(edit.replacement, "---\r\nweight: 3\r\n---\r\n");
        assert!(
            plan_schema_edit(
                source,
                &SchemaChange::Remove {
                    key: "weight".into()
                }
            )
            .unwrap()
            .splice
            .is_none()
        );
        assert!(
            plan_schema_edit(
                source,
                &SchemaChange::Rename {
                    key: "weight".into(),
                    to: "mass".into()
                }
            )
            .unwrap()
            .splice
            .is_none()
        );
    }
}
