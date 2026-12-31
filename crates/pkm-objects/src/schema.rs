//! Byte-preserving frontmatter schema changes shared by notebook hosts.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use yaml_rust2::{Yaml, YamlLoader, yaml::Hash};

use crate::{
    PropertyKind, VARIABLES, closing_mark, empty_line, eol_of, first_eol, frontmatter_block,
    line_spans, offset_in, property_value, valid_property_key, yaml_key, yaml_line, yaml_to_json,
};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum SchemaChange {
    Add {
        key: String,
        kind: PropertyKind,
        #[serde(default)]
        preset: Option<Value>,
        /// The type a link points at.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        choices: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        stars: Option<u8>,
        /// A link that holds several.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        many: bool,
        /// The app keeps the value: `created` or `updated` (see `dates`).
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        auto: bool,
    },
    Remove {
        key: String,
    },
    Rename {
        key: String,
        to: String,
    },
    /// Restates what a property is: its kind, options, stars and link target.
    /// Only the definition changes; the objects keep their values.
    Define {
        key: String,
        kind: PropertyKind,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        choices: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        stars: Option<u8>,
        /// A link that holds several.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        many: bool,
        /// The value new objects start with; an empty text clears it and an
        /// absent field leaves it as it is.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        preset: Option<Value>,
    },
    /// Renames one option in the definition and in every object that has it.
    RenameChoice {
        key: String,
        from: String,
        to: String,
        /// The two options trade names, in one step: no name in between that
        /// something else might already hold.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        swap: bool,
    },
    /// Puts a property before another one, or last, in the definition.
    Move {
        key: String,
        #[serde(default)]
        before: Option<String>,
    },
    /// Renames the type: its objects, templates, overview and the links of
    /// other types follow. Objects stay where they are, so no link breaks.
    RenameType {
        to: String,
        plural: String,
    },
    /// Removes the type itself (its templates). Its objects are not changed.
    RemoveType {},
}

impl SchemaChange {
    pub fn key(&self) -> &str {
        match self {
            Self::Add { key, .. }
            | Self::Remove { key }
            | Self::Rename { key, .. }
            | Self::Define { key, .. }
            | Self::RenameChoice { key, .. }
            | Self::Move { key, .. } => key,
            Self::RemoveType {} | Self::RenameType { .. } => "",
        }
    }

    pub fn validate(&self) -> Result<(), &'static str> {
        let valid =
            |key| valid_property_key(key) && !VARIABLES.contains(&key) && key != "frostflake";
        match self {
            Self::RemoveType {} => return Ok(()),
            Self::RenameType { to, plural } => {
                let usable = crate::valid_type_name(to)
                    && crate::valid_path(plural)
                    && !plural.contains('/')
                    && !plural.contains(['[', ']', '|', '#', '?', '*', '<', '>', '"']);
                return if usable { Ok(()) } else { Err("invalid_type") };
            }
            _ => {}
        }
        if !valid(self.key()) {
            return Err("invalid_property_key");
        }
        if let Self::Add {
            key,
            kind,
            preset,
            auto: true,
            ..
        } = self
            && (*kind != PropertyKind::Date
                || preset.is_some()
                || !crate::dates::DATES.contains(&key.as_str()))
        {
            return Err("invalid_schema_change");
        }
        match self {
            Self::Rename { key, to } if key == to || !valid(to) => Err("invalid_property_key"),
            Self::Add {
                kind,
                target,
                choices,
                stars,
                many,
                ..
            }
            | Self::Define {
                kind,
                target,
                choices,
                stars,
                many,
                ..
            } => {
                if target.is_some() && *kind != PropertyKind::Link
                    || *many && *kind != PropertyKind::Link
                {
                    Err("missing_link_target")
                } else if !crate::valid_hints(*kind, choices.as_deref(), *stars) {
                    Err("invalid_choices")
                } else {
                    Ok(())
                }
            }
            Self::RenameChoice { from, to, .. }
                if from == to
                    || !crate::valid_hints(
                        PropertyKind::Text,
                        Some(std::slice::from_ref(to)),
                        None,
                    ) =>
            {
                Err("invalid_choices")
            }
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

pub(crate) fn read_mapping(inner: &str) -> Result<Hash, &'static str> {
    let docs = YamlLoader::load_from_str(inner).map_err(|_| "invalid_frontmatter")?;
    match docs.as_slice() {
        [] | [Yaml::Null] => Ok(Hash::new()),
        [Yaml::Hash(map)] => Ok(map.clone()),
        _ => Err("invalid_frontmatter"),
    }
}

/// A value the template pre-fills: one of the property's kind, or a pattern
/// that gives one when an object is made.
fn preset_value(key: &str, kind: PropertyKind, value: &Value) -> Result<Value, &'static str> {
    if crate::has_variables(value) && crate::check_default(kind, value) {
        return Ok(value.clone());
    }
    property_value(key, kind, value).map_err(|_| "property_kind_mismatch")
}

fn add_line(change: &SchemaChange, eol: &str) -> Result<String, &'static str> {
    let SchemaChange::Add {
        key,
        kind,
        preset,
        many,
        ..
    } = change
    else {
        return Err("invalid_schema_change");
    };
    let kind = &crate::value_kind(*kind, *many);
    let Some(value) = preset else {
        return Ok(empty_line(&yaml_key(key), *kind, eol));
    };
    let value = preset_value(key, *kind, value)?;
    Ok(yaml_line(&yaml_key(key), &value, eol))
}

pub(crate) fn entry_key(line: &str) -> Option<(&str, usize)> {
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

/// Whether an unindented line starts a new entry, whatever its key looks like.
pub(crate) fn starts_entry(line: &str) -> bool {
    !line.trim().is_empty() && !line.starts_with([' ', '\t', '#', '-'])
}

// A YAML comment starts after whitespace, outside a quoted scalar.
pub(crate) fn inline_comment(line: &str) -> Option<&str> {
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
    if matches!(
        change,
        SchemaChange::Define { .. } | SchemaChange::RemoveType {} | SchemaChange::Move { .. }
    ) {
        return Ok(SchemaEdit {
            splice: None,
            former_value: None,
        });
    }
    if let SchemaChange::RenameType { to, .. } = change {
        return Ok(SchemaEdit {
            splice: Some(plan_value(source, "type", &Value::String(to.clone()))?),
            former_value: None,
        });
    }
    let mut result = SchemaEdit {
        splice: None,
        former_value: None,
    };
    let Some((_, _, inner)) = frontmatter_block(source) else {
        if let SchemaChange::Add { .. } = change {
            let bom = source.len() - source.trim_start_matches('\u{feff}').len();
            if crate::opens_frontmatter(source) {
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

    let eol = first_eol(source);
    let offset = offset_in(source, inner);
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
        SchemaChange::Define { .. }
        | SchemaChange::RemoveType {}
        | SchemaChange::Move { .. }
        | SchemaChange::RenameType { .. } => unreachable!(),
        SchemaChange::RenameChoice {
            key,
            from,
            to,
            swap,
        } => {
            let held = current
                .as_ref()
                .filter(|value| !value.is_null())
                .map(|value| crate::json_text(&yaml_to_json(value)));
            let next = match held {
                Some(held) if held == *from => to,
                Some(held) if *swap && held == *to => from,
                _ => return Ok(result),
            };
            let former = if next == to { from } else { to };
            result.former_value = Some(Value::String(former.clone()));
            return Ok(SchemaEdit {
                splice: Some(plan_value(source, key, &Value::String(next.clone()))?),
                ..result
            });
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
                        if starts_entry(line) {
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
                _ => unreachable!(),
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

/// Replaces one existing top-level value, keeping its inline comment.
pub(crate) fn plan_value(
    source: &str,
    key: &str,
    value: &Value,
) -> Result<ByteSplice, &'static str> {
    let (_, _, inner) = frontmatter_block(source).ok_or("missing_frontmatter")?;
    let eol = first_eol(source);
    let entries = entries(inner);
    let mut found = entries.iter().filter(|entry| entry.key == Some(key));
    let entry = found.next().ok_or("unsupported_frontmatter_layout")?;
    if found.next().is_some() {
        return Err("duplicate_key");
    }
    let replacement = entry.with_value(inner, &yaml_key(key), value, eol);
    let mut next = inner.to_owned();
    next.replace_range(entry.start..entry.end, &replacement);
    let mut expected = read_mapping(inner)?;
    let written = read_mapping(&replacement)?;
    expected.extend(written);
    let parsed = read_mapping(&next)?;
    if parsed.len() != expected.len()
        || parsed
            .iter()
            .any(|(key, value)| expected.get(key) != Some(value))
    {
        return Err("unsupported_frontmatter_layout");
    }
    let offset = offset_in(source, inner);
    Ok(ByteSplice {
        start_byte: offset + entry.start,
        end_byte: offset + entry.end,
        replacement,
    })
}

/// One top-level entry, or a run of comment and blank lines between entries.
pub(crate) struct Entry<'a> {
    /// `None` for lines that are no plain property.
    pub(crate) key: Option<&'a str>,
    /// Where the key ends on its line.
    width: usize,
    pub(crate) start: usize,
    first_end: usize,
    pub(crate) end: usize,
}

impl Entry<'_> {
    pub(crate) fn comment<'t>(&self, inner: &'t str) -> Option<&'t str> {
        let head = inner[self.start + self.width..self.first_end].trim_end();
        inline_comment(head)
    }

    pub(crate) fn with_value(&self, inner: &str, key: &str, value: &Value, eol: &str) -> String {
        let line = yaml_line(key, value, eol);
        match self.comment(inner) {
            Some(comment) if line.trim_end().lines().count() == 1 => {
                format!("{} {comment}{eol}", line.trim_end())
            }
            Some(comment) => format!("{line}{comment}{eol}"),
            None => line,
        }
    }
}

pub(crate) fn entries(inner: &str) -> Vec<Entry<'_>> {
    let mut entries: Vec<Entry<'_>> = Vec::new();
    // Quiet lines join the entry before them only once more of it follows.
    let mut quiet = 0;
    for (start, end) in line_spans(inner) {
        let line = &inner[start..end];
        let is_quiet = line.trim().is_empty() || line.starts_with('#');
        if !is_quiet && !starts_entry(line) && entries.len() > quiet {
            let keep = entries.len() - quiet;
            entries.truncate(keep);
            entries[keep - 1].end = end;
            quiet = 0;
            continue;
        }
        let (key, width) = entry_key(line).map_or((None, 0), |(key, width)| (Some(key), width));
        entries.push(Entry {
            key: if is_quiet { None } else { key },
            width,
            start,
            first_end: end,
            end,
        });
        quiet = if is_quiet { quiet + 1 } else { 0 };
    }
    entries
}

/// A planned frontmatter change of one object that gets another type.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct TypeEdit {
    #[serde(flatten)]
    pub splice: ByteSplice,
    /// The object's own properties the new type does not have (or whose
    /// value does not fit it). They stay in the object exactly as written.
    pub kept: Vec<String>,
}

pub(crate) fn is_empty_value(value: &Yaml) -> bool {
    match value {
        Yaml::Null => true,
        Yaml::String(text) => text.is_empty(),
        Yaml::Array(items) => items.is_empty(),
        _ => false,
    }
}

/// Maps an object's properties onto another type, entry by entry: comments,
/// order, unmapped and unknown properties keep their bytes.
fn map_type(
    source: &str,
    destination: &crate::ObjectType,
    mapping: &std::collections::BTreeMap<String, Option<String>>,
) -> Result<TypeEdit, &'static str> {
    let (bom, end, inner) = frontmatter_block(source).ok_or("missing_frontmatter")?;
    let eol = first_eol(source);
    let old = read_mapping(inner)?;
    let value_of = |key: &str| old.get(&Yaml::String(key.to_owned()));
    let mut moves = std::collections::BTreeMap::<&str, (&str, Option<Value>)>::new();
    let mut dropped = std::collections::BTreeSet::<&str>::new();
    let mut targets = std::collections::BTreeSet::<&str>::new();
    for (from, to) in mapping {
        if from == "type" || from == "frostflake" {
            return Err("invalid_property_mapping");
        }
        let value = value_of(from).ok_or("unknown_source_property")?;
        let Some(to) = to else {
            dropped.insert(from);
            continue;
        };
        let property = destination
            .properties
            .iter()
            .find(|property| property.key == *to)
            .ok_or("unknown_destination_property")?;
        if !targets.insert(to) {
            return Err("duplicate_destination_property");
        }
        if value.is_null() {
            moves.insert(from, (to, None));
            continue;
        }
        let given = yaml_to_json(value);
        // A value that does not fit stays under its old name.
        if let Ok(fitted) = property_value(to, property.value_kind(), &given) {
            moves.insert(from, (to, (fitted != given).then_some(fitted)));
        }
    }
    // A destination name the object already uses is free only once its own
    // value moves away, is dropped, or is empty.
    loop {
        let blocked: Vec<&str> = moves
            .iter()
            .filter(|(from, (to, _))| {
                *from != to
                    && !dropped.contains(to)
                    && moves.get(to).is_none_or(|(next, _)| next == to)
                    && value_of(to)
                        .is_some_and(|value| moves.contains_key(to) || !is_empty_value(value))
            })
            .map(|(from, _)| *from)
            .collect();
        if blocked.is_empty() {
            break;
        }
        for from in blocked {
            moves.remove(from);
        }
    }
    let taken: std::collections::BTreeSet<&str> = moves
        .iter()
        .filter(|(from, (to, _))| *from != to)
        .map(|(_, (to, _))| *to)
        .collect();

    let mut expected = Hash::new();
    for (key, value) in &old {
        let Some(name) = key.as_str() else {
            expected.insert(key.clone(), value.clone());
            continue;
        };
        if name == "type" {
            expected.insert(key.clone(), Yaml::String(destination.name.clone()));
        } else if let Some((to, fitted)) = moves.get(name) {
            let value = match fitted {
                Some(value) => read_mapping(&yaml_line("v", value, "\n"))?
                    .get(&Yaml::String("v".into()))
                    .cloned()
                    .unwrap_or(Yaml::Null),
                None => value.clone(),
            };
            expected.insert(Yaml::String((*to).to_owned()), value);
        } else if !dropped.contains(name) && !taken.contains(name) {
            expected.insert(key.clone(), value.clone());
        }
    }

    let mut next = String::new();
    for entry in entries(inner) {
        let raw = &inner[entry.start..entry.end];
        match entry.key {
            Some("type") => next.push_str(&entry.with_value(
                inner,
                "type",
                &Value::String(destination.name.clone()),
                eol,
            )),
            Some(key) if moves.contains_key(key) => {
                let (to, fitted) = &moves[key];
                match fitted {
                    Some(value) => {
                        next.push_str(&entry.with_value(inner, &yaml_key(to), value, eol));
                    }
                    None if *to == key => next.push_str(raw),
                    None => {
                        next.push_str(&yaml_key(to));
                        next.push_str(&raw[entry.width..]);
                    }
                }
            }
            Some(key) if dropped.contains(key) || taken.contains(key) => {
                if let Some(comment) = entry.comment(inner) {
                    next.push_str(comment);
                    next.push_str(eol);
                }
            }
            _ => next.push_str(raw),
        }
    }
    for property in &destination.properties {
        if expected.contains_key(&Yaml::String(property.key.clone())) {
            continue;
        }
        let key = yaml_key(&property.key);
        let line = match property.plain_default() {
            Some(value) => yaml_line(&key, value, eol),
            None => empty_line(&key, property.value_kind(), eol),
        };
        expected.extend(read_mapping(&line)?);
        next.push_str(&line);
    }
    let parsed = read_mapping(&next)?;
    if parsed.len() != expected.len()
        || parsed
            .iter()
            .any(|(key, value)| expected.get(key) != Some(value))
    {
        return Err("unsupported_frontmatter_layout");
    }
    let kept = expected
        .iter()
        .filter_map(|(key, value)| {
            let key = key.as_str()?;
            if key == "type" || key == "frostflake" {
                return None;
            }
            let fits = destination
                .properties
                .iter()
                .find(|property| property.key == key)
                .is_some_and(|property| {
                    is_empty_value(value)
                        || property_value(key, property.value_kind(), &yaml_to_json(value)).is_ok()
                });
            (!fits).then(|| key.to_owned())
        })
        .collect();
    let mut replacement = format!("---{eol}{next}{}", closing_mark(source));
    if source[..end].ends_with('\n') {
        replacement.push_str(eol);
    }
    Ok(TypeEdit {
        splice: ByteSplice {
            start_byte: bom,
            end_byte: end,
            replacement,
        },
        kept,
    })
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub enum TypeChangeMode {
    Map {
        /// Every named old key is mapped to a destination key or dropped
        /// (`null`). Keys that are not named stay in the object as they are.
        mapping: std::collections::BTreeMap<String, Option<String>>,
    },
    Template,
}

/// Gives an object another type while preserving the original BOM and body.
/// The new type's schema supplies defaults for unmapped destination keys;
/// only the `template` mode drops the object's old properties, except the
/// dates the app keeps in the new type too: when the object was made is still
/// true.
pub fn plan_type_frontmatter(
    source: &str,
    destination: &crate::ObjectType,
    mode: &TypeChangeMode,
) -> Result<TypeEdit, &'static str> {
    let (bom, end, inner) = frontmatter_block(source).ok_or("missing_frontmatter")?;
    let old = read_mapping(inner)?;
    if !old
        .get(&Yaml::String("type".into()))
        .is_some_and(|value| value.as_str().is_some())
    {
        return Err("untyped_note");
    }
    if let TypeChangeMode::Map { mapping } = mode {
        return map_type(source, destination, mapping);
    }
    let eol = first_eol(source);
    let mut replacement = format!("---{eol}");
    replacement.push_str(&yaml_line(
        "type",
        &Value::String(destination.name.clone()),
        eol,
    ));
    let written = entries(inner);
    for property in &destination.properties {
        let key = yaml_key(&property.key);
        let kept = written
            .iter()
            .find(|entry| property.auto && entry.key == Some(property.key.as_str()))
            .map(|entry| inner[entry.start..entry.end].trim_end_matches(['\r', '\n']));
        match (kept, property.plain_default()) {
            (Some(line), _) => {
                replacement.push_str(line);
                replacement.push_str(eol);
            }
            (None, Some(value)) => replacement.push_str(&yaml_line(&key, value, eol)),
            (None, None) => replacement.push_str(&empty_line(&key, property.value_kind(), eol)),
        }
    }
    replacement.push_str(closing_mark(source));
    if source[..end].ends_with('\n') {
        replacement.push_str(eol);
    }
    Ok(TypeEdit {
        splice: ByteSplice {
            start_byte: bom,
            end_byte: end,
            replacement,
        },
        kept: Vec::new(),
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

/// The word a registry has for a property. Obsidian keeps them under `types`,
/// this app beside each other; both are read.
pub fn property_type_text(text: &str, property: &str) -> serde_json::Result<Option<String>> {
    let registry: Value = serde_json::from_str(text)?;
    let word = |value: &Value| value.get(property)?.as_str().map(str::to_owned);
    Ok(word(&registry).or_else(|| word(registry.get("types")?)))
}

/// [`set_property_type_text`] for a property that belongs where `beside` is.
pub fn set_property_type_beside(
    text: &str,
    beside: &str,
    property: &str,
    kind: Option<&str>,
) -> String {
    let nested = serde_json::from_str::<Value>(text).is_ok_and(|registry| {
        registry.get(beside).is_none_or(|word| !word.is_string())
            && registry
                .get("types")
                .is_some_and(|types| types.get(beside).is_some())
    });
    let types = nested
        .then(|| find_json_entry(text.as_bytes(), "types"))
        .flatten();
    match types {
        Some(types) => {
            let place = types.value_start..types.value_end;
            let inner = set_property_type_text(Some(&text[place.clone()]), property, kind);
            format!("{}{inner}{}", &text[..place.start], &text[place.end..])
        }
        None => set_property_type_text(Some(text), property, kind),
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

/// Plans a schema edit to a definition: its plain line and what the
/// `frostflake:` block says about the property.
pub fn plan_template_schema_edit(
    source: &str,
    action: &SchemaChange,
) -> Result<SchemaEdit, &'static str> {
    plan_template_edit(source, action, None)
}

/// [`plan_template_schema_edit`] for a property that is `own` here and
/// something else in the rest of the vault, or, without one, the same.
pub fn plan_template_schema_edit_as(
    source: &str,
    action: &SchemaChange,
    own: Option<PropertyKind>,
) -> Result<SchemaEdit, &'static str> {
    plan_template_edit(source, action, Some(own))
}

fn plan_template_edit(
    source: &str,
    action: &SchemaChange,
    own: Option<Option<PropertyKind>>,
) -> Result<SchemaEdit, &'static str> {
    let mut edit = plan_schema_edit(source, action)?;
    if matches!(action, SchemaChange::RemoveType {}) {
        return Ok(edit);
    }
    if let SchemaChange::Move { key, before } = action {
        let moved = move_entry(source, key, before.as_deref())?;
        edit.splice = (moved != source).then(|| difference(source, &moved));
        return Ok(edit);
    }
    let mut updated = source.to_owned();
    if let Some(splice) = &edit.splice {
        updated.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
    }
    if let SchemaChange::RenameType { plural, .. } = action {
        let plural = pkm_template::yaml_scalar(plural);
        updated = crate::block::set(&updated, None, "plural", Some(&plural))?;
        edit.splice = Some(difference(source, &updated));
        return Ok(edit);
    }
    let before = crate::definition_of(source);
    let known = before.as_ref().and_then(|definition| {
        definition
            .properties
            .iter()
            .find(|property| property.key == action.key())
    });
    let mut property = crate::Property {
        key: action.key().to_owned(),
        ..Default::default()
    };
    if let Some(known) = known {
        property.kind = known.kind;
        property.target.clone_from(&known.target);
        property.choices.clone_from(&known.choices);
        property.stars = known.stars;
        property.auto = known.auto;
        property.many = known.many;
        property.own = known.own;
    }
    if let SchemaChange::Add { auto, .. } = action {
        property.auto = *auto;
    }
    match action {
        SchemaChange::Add {
            kind,
            target,
            choices,
            stars,
            many,
            ..
        }
        | SchemaChange::Define {
            kind,
            target,
            choices,
            stars,
            many,
            ..
        } => {
            property.many = *many;
            property.kind = *kind;
            property.target.clone_from(target);
            property.choices.clone_from(choices);
            property.stars = *stars;
            property.own = false;
        }
        // Under another name nothing would keep it any more.
        SchemaChange::Rename { .. } if property.auto => return Err("automatic_property"),
        SchemaChange::Rename { to, .. } => property.key.clone_from(to),
        SchemaChange::RenameChoice { from, to, swap, .. } => {
            let choices = property.choices.as_mut().ok_or("unknown_choice")?;
            if !choices.contains(from) || (*swap && !choices.contains(to)) {
                return Err("unknown_choice");
            }
            if *swap {
                for choice in choices.iter_mut() {
                    if choice == from {
                        choice.clone_from(to);
                    } else if choice == to {
                        choice.clone_from(from);
                    }
                }
            } else {
                // Renaming onto another option joins the two.
                let merged = choices.contains(to);
                choices.retain(|choice| !merged || choice != from);
                for choice in choices.iter_mut().filter(|choice| *choice == from) {
                    choice.clone_from(to);
                }
            }
        }
        SchemaChange::Remove { .. }
        | SchemaChange::RemoveType {}
        | SchemaChange::Move { .. }
        | SchemaChange::RenameType { .. } => {}
    }
    if let Some(own) = own
        && property.kind != PropertyKind::Link
    {
        property.own = own.is_some();
        property.kind = own.unwrap_or(property.kind);
    }
    if let SchemaChange::Define {
        key,
        kind,
        many,
        preset: Some(preset),
        ..
    } = action
    {
        let empty = preset.is_null() || preset.as_str().is_some_and(str::is_empty);
        let value = if empty {
            Value::Null
        } else {
            preset_value(key, crate::value_kind(*kind, *many), preset)?
        };
        let current = known
            .and_then(|known| known.preset.as_ref())
            .map_or(Value::Null, yaml_to_json);
        if value != current {
            let splice = plan_value(&updated, key, &value)?;
            updated.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
        }
    }
    for section in crate::SECTIONS {
        if !matches!(
            action,
            SchemaChange::Add { .. } | SchemaChange::Define { .. }
        ) && known.is_none()
        {
            break;
        }
        if property.key != action.key() || matches!(action, SchemaChange::Remove { .. }) {
            updated = crate::block::set(&updated, Some(section), action.key(), None)?;
        }
        if !matches!(action, SchemaChange::Remove { .. }) {
            let value = crate::section_value(section, &property);
            updated = crate::block::set(&updated, Some(section), &property.key, value.as_deref())?;
        }
    }
    if updated == source {
        edit.splice = None;
        return Ok(edit);
    }
    let after = crate::definition_of(&updated).ok_or("invalid_frontmatter")?;
    let landed = after
        .properties
        .iter()
        .find(|candidate| candidate.key == property.key);
    let consistent = match action {
        SchemaChange::Remove { .. } => landed.is_none(),
        _ => {
            landed.is_some_and(|landed| {
                landed.target == property.target
                    && landed.choices == property.choices
                    && landed.stars == property.stars
                    && landed.many == property.many
                    && landed.own == property.own
                    && (landed.kind == PropertyKind::Link) == (property.kind == PropertyKind::Link)
                    && landed.auto == (property.auto && property.kind == PropertyKind::Date)
            }) && (property.key == action.key()
                || after.properties.iter().all(|p| p.key != action.key()))
        }
    };
    if !consistent {
        return Err("unsupported_frontmatter_layout");
    }
    edit.splice = Some(difference(source, &updated));
    Ok(edit)
}

/// The frontmatter with one property's lines moved, everything else as it was.
fn move_entry(source: &str, key: &str, before: Option<&str>) -> Result<String, &'static str> {
    let (_, _, inner) = frontmatter_block(source).ok_or("unknown_property")?;
    read_mapping(inner)?;
    let entries = entries(inner);
    let find = |name: &str| entries.iter().find(|entry| entry.key == Some(name));
    let moving = find(key).ok_or("unknown_property")?;
    let lines = &inner[moving.start..moving.end];
    let to = match before {
        Some(before) if before == key => return Ok(source.to_owned()),
        Some(before) => find(before).ok_or("unknown_property")?.start,
        // Last among the properties: before the definition block when it closes the list.
        None => entries
            .iter()
            .rev()
            .find(|entry| entry.key.is_some_and(|name| name != "frostflake"))
            .map_or(inner.len(), |entry| entry.end),
    };
    let base = inner.as_ptr() as usize - source.as_ptr() as usize;
    let (start, end, to) = (base + moving.start, base + moving.end, base + to);
    if !lines.ends_with('\n') {
        return Err("unsupported_frontmatter_layout");
    }
    Ok(if to <= start {
        [&source[..to], lines, &source[to..start], &source[end..]].concat()
    } else {
        [&source[..start], &source[end..to], lines, &source[to..]].concat()
    })
}

/// Another type's template after a rename: links to `from` point at `to`.
pub fn plan_link_retarget(
    source: &str,
    from: &str,
    to: &str,
) -> Result<Option<ByteSplice>, &'static str> {
    let Some(definition) = crate::definition_of(source) else {
        return Ok(None);
    };
    let mut updated = source.to_owned();
    for property in &definition.properties {
        if property.target.as_deref() == Some(from) {
            let target = pkm_template::yaml_scalar(to);
            updated = crate::block::set(&updated, Some("links"), &property.key, Some(&target))?;
        }
    }
    Ok((updated != source).then(|| difference(source, &updated)))
}

/// The one splice that turns `source` into `updated`.
pub fn difference(source: &str, updated: &str) -> ByteSplice {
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
    ByteSplice {
        start_byte: prefix,
        end_byte: source.len() - suffix,
        replacement: updated[prefix..updated.len() - suffix].into(),
    }
}

/// The type's overview (`.base`) after a schema change: a new property gets a
/// column, a removed one loses its column, a renamed one keeps its columns,
/// sorting, grouping, label and filters. Every other line stays as it is; a
/// file that cannot be edited this way is returned unchanged.
pub fn plan_base_schema_edit(source: &str, type_name: &str, change: &SchemaChange) -> String {
    let next = match change {
        SchemaChange::Define { .. }
        | SchemaChange::RemoveType {}
        | SchemaChange::Add { auto: true, .. } => return source.to_owned(),
        _ => edit_base_lines(source, type_name, change),
    };
    let reads = |text: &str| YamlLoader::load_from_str(text).is_ok_and(|docs| docs.len() == 1);
    if reads(source) && reads(&next) {
        next
    } else {
        source.to_owned()
    }
}

fn edit_base_lines(source: &str, type_name: &str, change: &SchemaChange) -> String {
    let key = change.key();
    let eol = eol_of(source);
    let bare = |text: &str| {
        let text = text.trim().trim_matches(['"', '\'']);
        text.strip_prefix("note.").unwrap_or(text) == key
    };
    let mut out: Vec<String> = Vec::new();
    // The `order:` list being read: its indentation, and whether it is the
    // first view's.
    let mut order: Option<usize> = None;
    let mut orders = 0;
    let mut last_column: Option<(usize, usize)> = None;
    let mut root = String::new();
    let mut expressions: Option<usize> = None;
    for line in source.split_inclusive('\n') {
        let text = line.trim_end();
        let indent = text.len() - text.trim_start_matches(' ').len();
        let content = text.trim_start();
        if content.starts_with('#') {
            // A comment is the person's own words, and ends no list.
            out.push(line.to_owned());
            continue;
        }
        if indent == 0 && !content.is_empty() && !content.starts_with(['-', '#']) {
            content
                .split(':')
                .next()
                .unwrap_or_default()
                .clone_into(&mut root);
        }
        let entry = content.trim_start_matches("- ");
        if order.is_some_and(|at| !content.is_empty() && (indent < at || !content.starts_with('-')))
        {
            order = None;
        }
        if expressions.is_some_and(|at| {
            !content.is_empty() && (indent < at || (indent == at && !content.starts_with('-')))
        }) {
            expressions = None;
        }
        if entry.starts_with("order:") {
            orders += 1;
            order = Some(indent);
            out.push(line.to_owned());
            continue;
        }
        if entry.starts_with("filters:") || (indent == 0 && entry.starts_with("formulas:")) {
            expressions = Some(indent);
        }
        if order.is_some() && content.starts_with('-') {
            if orders == 1 {
                last_column = Some((out.len(), indent));
            }
            if bare(&content[1..]) {
                match change {
                    SchemaChange::Remove { .. } => {
                        if orders == 1 {
                            last_column = out.len().checked_sub(1).map(|at| (at, indent));
                        }
                        continue;
                    }
                    SchemaChange::Rename { to, .. } => {
                        out.push(rename_id(line, key, to));
                        continue;
                    }
                    _ => {}
                }
            }
        }
        if expressions.is_some() {
            out.push(edit_expression(line, |text| match change {
                SchemaChange::Rename { to, .. } => rename_identifier(text, key, to),
                SchemaChange::RenameChoice { from, to, swap, .. }
                    if rename_identifier(text, key, "\u{0}") != text =>
                {
                    rename_text(text, from, to, *swap)
                }
                SchemaChange::RenameType { to, .. } => rename_type_test(text, type_name, to),
                _ => text.to_owned(),
            }));
            continue;
        }
        if let SchemaChange::Rename { to, .. } = change {
            if entry.strip_prefix("property:").is_some_and(bare) {
                let at = line.find("property:").map_or(0, |at| at + 9);
                out.push(format!(
                    "{}{}",
                    &line[..at],
                    rename_id(&line[at..], key, to)
                ));
                continue;
            }
            if matches!(root.as_str(), "properties" | "summaries")
                && indent > 0
                && let Some((name, rest)) = line.split_once(':')
                && bare(name)
            {
                out.push(format!("{}:{rest}", rename_id(name, key, to)));
                continue;
            }
        }
        out.push(line.to_owned());
    }
    if matches!(change, SchemaChange::Add { .. })
        && let Some((at, indent)) = last_column
    {
        if !out[at].ends_with('\n') {
            out[at].push_str(eol);
        }
        out.insert(
            at + 1,
            format!("{}- {}{eol}", " ".repeat(indent), yaml_key(key)),
        );
    }
    out.concat()
}

/// A column id (`status`, `note.status`, quoted or not) with its new name.
fn rename_id(text: &str, key: &str, to: &str) -> String {
    let at = text.rfind(key).unwrap_or(text.len());
    let end = (at + key.len()).min(text.len());
    [&text[..at], to, &text[end..]].concat()
}

/// One line of a filter or formula with `edit` applied to the expression
/// itself: not to the name before it, to YAML's own quotes or to a comment.
fn edit_expression(line: &str, edit: impl Fn(&str) -> String) -> String {
    let comment = inline_comment(line).map_or(line.len(), |comment| line.len() - comment.len());
    let end = line[..comment].trim_end().len();
    if end == 0 {
        return line.to_owned();
    }
    let mut start = line.len() - line.trim_start().len();
    while line[start..end].starts_with("- ") {
        start += 2;
        start += line[start..end].len() - line[start..end].trim_start().len();
    }
    // Past a `name:` in front, which may be quoted.
    let quoted = quoted_end(&line[start..end]).unwrap_or(0);
    if quoted == 0 || line[start + quoted..end].starts_with(':') {
        let from = start + quoted;
        let colon = line[from..end].find(": ").map(|at| from + at + 2);
        // A colon inside an expression's text is not YAML's.
        if let Some(at) = colon.filter(|at| !line[from..*at].contains(['"', '\'', '[', '{'])) {
            start = at + line[at..end].len() - line[at..end].trim_start().len();
        }
    }
    let scalar = &line[start..end];
    let whole = quoted_end(scalar) == Some(scalar.len());
    let next = if whole && scalar.starts_with('\'') {
        let text = scalar[1..scalar.len() - 1].replace("''", "'");
        let next = edit(&text);
        if next == text {
            return line.to_owned();
        }
        format!("'{}'", next.replace('\'', "''"))
    } else if whole {
        let text = YamlLoader::load_from_str(scalar)
            .ok()
            .and_then(|docs| docs.first()?.as_str().map(str::to_owned));
        let Some(text) = text else {
            return line.to_owned();
        };
        let next = edit(&text);
        if next == text {
            return line.to_owned();
        }
        serde_json::to_string(&next).expect("a string serializes")
    } else {
        edit(scalar)
    };
    [&line[..start], &next, &line[end..]].concat()
}

/// Where the quoted YAML scalar that `text` starts with ends.
pub(crate) fn quoted_end(text: &str) -> Option<usize> {
    let quote = text
        .chars()
        .next()
        .filter(|open| matches!(open, '"' | '\''))?;
    let mut characters = text.char_indices().skip(1).peekable();
    while let Some((at, character)) = characters.next() {
        if quote == '"' && character == '\\' {
            characters.next();
        } else if character == quote {
            if quote == '\'' && characters.next_if(|(_, next)| *next == quote).is_some() {
                continue;
            }
            return Some(at + 1);
        }
    }
    None
}

#[derive(Clone, Copy, PartialEq)]
enum Piece {
    Name,
    Text,
    Other,
}

/// An expression cut into names, texts and everything else, nothing left out.
fn pieces(text: &str) -> Vec<(Piece, &str)> {
    let word = |character: char| character.is_alphanumeric() || character == '_';
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(first) = rest.chars().next() {
        let (piece, length) = if matches!(first, '"' | '\'') {
            let mut escaped = false;
            let end = rest.char_indices().skip(1).find(|&(_, character)| {
                let closes = character == first && !escaped;
                escaped = character == '\\' && !escaped;
                closes
            });
            (Piece::Text, end.map_or(rest.len(), |(at, _)| at + 1))
        } else if word(first) {
            let end = rest.find(|character| !word(character));
            (Piece::Name, end.unwrap_or(rest.len()))
        } else {
            (Piece::Other, first.len_utf8())
        };
        out.push((piece, &rest[..length]));
        rest = &rest[length..];
    }
    out
}

/// Names that never read a property of the note by themselves.
pub(crate) const RESERVED: [&str; 11] = [
    "true", "false", "null", "this", "file", "note", "formula", "value", "index", "acc", "values",
];

/// The property `key` under its new name in a filter or formula: as `key`,
/// `note.key` or `note["key"]`. `file.ext` is about the file, `key(` calls a
/// function and `other.key` is a member of something else.
fn rename_identifier(text: &str, key: &str, to: &str) -> String {
    let pieces = pieces(text);
    let indexed = format!(
        "note[{}]",
        serde_json::to_string(to).expect("a string serializes")
    );
    let plain = !to.contains('-') && !RESERVED.contains(&to);
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    let is = |at: usize, text: &str| pieces.get(at).is_some_and(|(_, piece)| *piece == text);
    while let Some(&(piece, own)) = pieces.get(at) {
        let member = at > 0 && is(at - 1, ".");
        let after = pieces[at + 1..]
            .iter()
            .find(|(_, next)| !next.trim().is_empty());
        let after = after.map_or("", |(_, next)| *next);
        if piece == Piece::Name && own == "note" && !member {
            let end = if is(at + 1, ".") && is(at + 2, key) && !is(at + 3, "(") {
                Some(at + 3)
            } else if is(at + 1, "[")
                && is(at + 3, "]")
                && pieces[at + 2].0 == Piece::Text
                && pieces[at + 2].1[1..].strip_suffix(['"', '\'']) == Some(key)
            {
                Some(at + 4)
            } else {
                None
            };
            if let Some(end) = end {
                if plain && is(at + 1, ".") {
                    out.push_str("note.");
                    out.push_str(to);
                } else {
                    out.push_str(&indexed);
                }
                at = end;
                continue;
            }
        }
        if piece == Piece::Name
            && own == key
            && !member
            && !RESERVED.contains(&key)
            && !matches!(after, "(" | ":")
        {
            out.push_str(if plain { to } else { &indexed });
        } else {
            out.push_str(own);
        }
        at += 1;
    }
    out
}

/// The text `from` as `to` in an expression, and the other way for a swap.
fn rename_text(text: &str, from: &str, to: &str, swap: bool) -> String {
    let quoted = |text: &str| serde_json::to_string(text).expect("a string serializes");
    let (from, to) = (quoted(from), quoted(to));
    pieces(text)
        .into_iter()
        .map(|(_, piece)| match piece {
            _ if piece == from => to.as_str(),
            _ if swap && piece == to => from.as_str(),
            _ => piece,
        })
        .collect()
}

/// `type == "Book"` about the type's new name.
fn rename_type_test(text: &str, name: &str, to: &str) -> String {
    let quoted = |text: &str| serde_json::to_string(text).expect("a string serializes");
    let (name, to) = (quoted(name), quoted(to));
    let mut out = String::with_capacity(text.len());
    let mut tested = false;
    let pieces = pieces(text);
    for (at, &(piece, own)) in pieces.iter().enumerate() {
        match piece {
            Piece::Name => {
                let member = at > 0 && pieces[at - 1].1 == ".";
                let of_note = at > 1 && pieces[at - 2].1 == "note";
                tested = own == "type" && (!member || of_note);
            }
            Piece::Text if tested && own == name => {
                out.push_str(&to);
                tested = false;
                continue;
            }
            Piece::Text => tested = false,
            Piece::Other => tested &= matches!(own, "=" | "!") || own.trim().is_empty(),
        }
        out.push_str(own);
    }
    out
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
            target: None,
            choices: None,
            stars: None,
            many: false,
            auto: false,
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
