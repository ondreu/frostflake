//! Object types: templated notes with frontmatter, the Capacities model.
//!
//! A vault declares its types in `.frostflake/types.json` (see
//! `docs/objects.md`). This crate reads and validates that file, plans one
//! object from a type and its template note, and renders the type's `.base`
//! view. It does no I/O: the vault layer reads the files and writes through
//! its batch path, so the same rules serve desktop, web, Android, and MCP.

pub mod seed;

use std::collections::{BTreeMap, BTreeSet};

use pkm_template::{LocalTime, VARIABLES, Vars, file_name_part, render, yaml_scalar};
use serde::{Deserialize, Serialize};
use serde_json::Value as Json;

/// The one `version` this reader supports.
pub const VERSION: u32 = 1;

/// One vault's object types, as `.frostflake/types.json` declares them.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TypeSet {
    pub version: u32,
    pub types: Vec<ObjectType>,
}

/// One object type.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ObjectType {
    pub name: String,
    #[serde(default = "default_icon")]
    pub icon: String,
    #[serde(default)]
    pub folder: String,
    #[serde(default = "default_file_name")]
    pub file_name: String,
    pub template: String,
    /// Resolved at parse time: the declared path, or `<name>.base`.
    #[serde(default)]
    pub base: String,
    #[serde(default)]
    pub properties: Vec<Property>,
    #[serde(default)]
    pub view: BaseView,
}

/// One declared property.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Property {
    pub key: String,
    pub kind: PropertyKind,
    /// The declared type a `link` property points at.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<Json>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PropertyKind {
    Text,
    Number,
    Date,
    Checkbox,
    List,
    Link,
}

impl PropertyKind {
    /// The kind's name in `.frostflake/types.json` and in typed errors.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Number => "number",
            Self::Date => "date",
            Self::Checkbox => "checkbox",
            Self::List => "list",
            Self::Link => "link",
        }
    }
}

/// The base view a type's `.base` file starts with.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BaseView {
    #[serde(default)]
    pub kind: ViewKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Resolved at parse time: the declared columns, or every declared
    /// property when the type declares none.
    #[serde(default)]
    pub columns: Vec<String>,
    #[serde(default = "default_sort")]
    pub sort: Vec<Sort>,
}

impl Default for BaseView {
    fn default() -> Self {
        Self {
            kind: ViewKind::Table,
            name: None,
            columns: Vec::new(),
            sort: default_sort(),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ViewKind {
    #[default]
    Table,
    List,
    Cards,
}

impl ViewKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Table => "table",
            Self::List => "list",
            Self::Cards => "cards",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Sort {
    pub property: String,
    #[serde(default)]
    pub descending: bool,
}

fn default_icon() -> String {
    "file".into()
}

fn default_file_name() -> String {
    "{{title}}".into()
}

fn default_sort() -> Vec<Sort> {
    vec![Sort {
        property: "file.name".into(),
        descending: false,
    }]
}

/// A type and the bytes of its template note; the vault reads the file.
pub struct ObjectTemplate<'a> {
    pub kind: &'a ObjectType,
    pub source: &'a str,
}

/// A planned object: its vault path and the note's bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlannedObject {
    pub path: String,
    pub source: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum TypeSetError {
    InvalidJson(String),
    UnsupportedVersion(u32),
    InvalidType {
        type_name: String,
        field: &'static str,
        message: String,
    },
}

impl TypeSetError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidJson(_) => "invalid_json",
            Self::UnsupportedVersion(_) => "unsupported_version",
            Self::InvalidType { .. } => "invalid_type",
        }
    }
}

impl std::fmt::Display for TypeSetError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidJson(message) => write!(formatter, "types.json: {message}"),
            Self::UnsupportedVersion(version) => {
                write!(formatter, "types.json version {version} is not supported")
            }
            Self::InvalidType {
                type_name,
                field,
                message,
            } => write!(formatter, "type {type_name:?}, {field}: {message}"),
        }
    }
}

impl std::error::Error for TypeSetError {}

#[derive(Debug, PartialEq, Eq)]
pub enum ObjectError {
    Template(pkm_template::TemplateError),
    EmptyTitle,
    UnsafePath(String),
    InvalidTemplate(String),
    PropertyKind(PropertyKindMismatch),
}

/// A caller's value does not match its property's declared kind. The code is
/// stable for MCP, desktop, and web; the fields name the property, the kind
/// it declares, and the value the caller gave.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PropertyKindMismatch {
    pub property: String,
    pub expected: PropertyKind,
    pub given: String,
}

impl PropertyKindMismatch {
    pub fn code(&self) -> &'static str {
        "property_kind_mismatch"
    }

    pub fn expected_kind(&self) -> &'static str {
        self.expected.as_str()
    }
}

impl std::fmt::Display for PropertyKindMismatch {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let words = self
            .property
            .split(['_', '-'])
            .filter(|word| !word.is_empty())
            .map(|word| {
                let mut characters = word.chars();
                match characters.next() {
                    Some(first) => first.to_uppercase().collect::<String>() + characters.as_str(),
                    None => String::new(),
                }
            })
            .collect::<Vec<_>>()
            .join(" ");
        let label = if words.is_empty() {
            "This property".to_owned()
        } else {
            words
        };
        match self.expected {
            PropertyKind::Text => write!(formatter, "{label} must be text."),
            _ => write!(formatter, "{label} must be a {}.", self.expected.as_str()),
        }
    }
}

impl std::error::Error for PropertyKindMismatch {}

impl ObjectError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Template(_) | Self::InvalidTemplate(_) => "invalid_template",
            Self::EmptyTitle => "invalid_title",
            Self::UnsafePath(_) => "unsafe_path",
            Self::PropertyKind(error) => error.code(),
        }
    }
}

impl std::fmt::Display for ObjectError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Template(error) => std::fmt::Display::fmt(error, formatter),
            Self::EmptyTitle => {
                formatter.write_str("the title has no characters a file name can use")
            }
            Self::UnsafePath(path) => write!(formatter, "{path:?} is not a path in the vault"),
            Self::InvalidTemplate(message) => formatter.write_str(message),
            Self::PropertyKind(error) => std::fmt::Display::fmt(error, formatter),
        }
    }
}

impl std::error::Error for ObjectError {}

fn invalid(type_name: &str, field: &'static str, message: impl Into<String>) -> TypeSetError {
    TypeSetError::InvalidType {
        type_name: type_name.to_owned(),
        field,
        message: message.into(),
    }
}

/// A type name is shown everywhere and ends up in a base filter: plain text,
/// no quotes, slashes, backslashes, controls, or leading/trailing space.
fn valid_type_name(name: &str) -> bool {
    !name.is_empty()
        && name.chars().count() <= 80
        && !name.starts_with('.')
        && !name.starts_with(' ')
        && !name.ends_with(' ')
        && name.chars().all(|character| {
            character.is_alphanumeric()
                || matches!(
                    character,
                    ' ' | '-' | '_' | '.' | ',' | '(' | ')' | '&' | '+'
                )
        })
}

/// A property key is a plain YAML and base column name.
fn valid_property_key(key: &str) -> bool {
    let mut characters = key.chars();
    characters
        .next()
        .is_some_and(|first| first.is_ascii_alphabetic() || first == '_')
        && characters
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '_' | '-'))
}

fn valid_icon(icon: &str) -> bool {
    !icon.is_empty()
        && icon.len() <= 64
        && icon
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
}

fn is_date(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
}

/// A vault-relative path pattern: no absolute paths, `..`, hidden segments,
/// backslashes, colons, or control characters. Variables may sit anywhere.
fn valid_path(pattern: &str) -> bool {
    !pattern.starts_with('/')
        && !pattern.contains('\\')
        && !pattern.contains(':')
        && !pattern.chars().any(char::is_control)
        && pattern.split('/').all(|segment| {
            !segment.is_empty()
                && segment != "."
                && segment != ".."
                && !segment.starts_with('.')
                && !segment.ends_with(' ')
        })
}

fn extension_is(path: &str, extension: &str) -> bool {
    std::path::Path::new(path)
        .extension()
        .is_some_and(|found| found.eq_ignore_ascii_case(extension))
}

fn check_default(kind: PropertyKind, default: &Json) -> bool {
    match kind {
        PropertyKind::Text | PropertyKind::Link => default.is_string(),
        PropertyKind::Number => default.is_number(),
        PropertyKind::Date => default.as_str().is_some_and(is_date),
        PropertyKind::Checkbox => default.is_boolean(),
        PropertyKind::List => default
            .as_array()
            .is_some_and(|items| items.iter().all(Json::is_string)),
    }
}

impl TypeSet {
    /// Reads and checks `.frostflake/types.json`, filling defaults.
    pub fn parse(json: &str) -> Result<Self, TypeSetError> {
        let mut set: Self = serde_json::from_str(json)
            .map_err(|error| TypeSetError::InvalidJson(error.to_string()))?;
        if set.version != VERSION {
            return Err(TypeSetError::UnsupportedVersion(set.version));
        }
        let mut names = BTreeSet::new();
        for kind in &set.types {
            if !valid_type_name(&kind.name) {
                return Err(invalid(&kind.name, "name", "not a usable type name"));
            }
            if !names.insert(kind.name.clone()) {
                return Err(invalid(
                    &kind.name,
                    "name",
                    "two types have this name; names must be unique",
                ));
            }
        }
        for kind in &mut set.types {
            if !valid_icon(&kind.icon) {
                return Err(invalid(&kind.name, "icon", "not a usable icon token"));
            }
            if !kind.folder.is_empty() && !valid_path(&kind.folder) {
                return Err(invalid(
                    &kind.name,
                    "folder",
                    format!("{:?} is not a vault folder", kind.folder),
                ));
            }
            if kind.template.is_empty()
                || !valid_path(&kind.template)
                || !extension_is(&kind.template, "md")
            {
                return Err(invalid(
                    &kind.name,
                    "template",
                    format!("{:?} is not a vault-relative .md path", kind.template),
                ));
            }
            if kind.base.is_empty() {
                kind.base = format!("{}.base", kind.name);
            } else if !valid_path(&kind.base) || !extension_is(&kind.base, "base") {
                return Err(invalid(
                    &kind.name,
                    "base",
                    format!("{:?} is not a vault-relative .base path", kind.base),
                ));
            }
            let mut keys = BTreeSet::new();
            for property in &kind.properties {
                if !valid_property_key(&property.key) {
                    return Err(invalid(
                        &kind.name,
                        "properties",
                        format!("{:?} is not a plain property key", property.key),
                    ));
                }
                if VARIABLES.contains(&property.key.as_str()) {
                    return Err(invalid(
                        &kind.name,
                        "properties",
                        format!("{:?} is reserved", property.key),
                    ));
                }
                if !keys.insert(property.key.clone()) {
                    return Err(invalid(
                        &kind.name,
                        "properties",
                        format!("the property {:?} is declared twice", property.key),
                    ));
                }
                match property.kind {
                    PropertyKind::Link => {
                        let Some(target) = property.target.as_deref() else {
                            return Err(invalid(
                                &kind.name,
                                "properties",
                                format!("the link {:?} has no target type", property.key),
                            ));
                        };
                        if !names.contains(target) {
                            return Err(invalid(
                                &kind.name,
                                "properties",
                                format!(
                                    "the link {:?} points at {target:?}, which is not a declared type",
                                    property.key
                                ),
                            ));
                        }
                    }
                    _ if property.target.is_some() => {
                        return Err(invalid(
                            &kind.name,
                            "properties",
                            format!("only a link names a target type ({:?})", property.key),
                        ));
                    }
                    _ => {}
                }
                if let Some(default) = &property.default
                    && !check_default(property.kind, default)
                {
                    return Err(invalid(
                        &kind.name,
                        "properties",
                        format!(
                            "the default of {:?} is not a {} value",
                            property.key,
                            match property.kind {
                                PropertyKind::Text => "text",
                                PropertyKind::Number => "number",
                                PropertyKind::Date => "date (YYYY-MM-DD)",
                                PropertyKind::Checkbox => "true or false",
                                PropertyKind::List => "list of text",
                                PropertyKind::Link => "text",
                            }
                        ),
                    ));
                }
            }
            for column in &kind.view.columns {
                if column != "file.name" && !keys.contains(column) {
                    return Err(invalid(
                        &kind.name,
                        "view",
                        format!("the column {column:?} is not a declared property"),
                    ));
                }
            }
            for sort in &kind.view.sort {
                if sort.property != "file.name" && !keys.contains(&sort.property) {
                    return Err(invalid(
                        &kind.name,
                        "view",
                        format!("the sort {sort:?} is not a declared property"),
                    ));
                }
            }
            if let Some(name) = &kind.view.name
                && (name.trim().is_empty() || name.chars().any(char::is_control))
            {
                return Err(invalid(
                    &kind.name,
                    "view",
                    "the view name is empty or unsafe",
                ));
            }
            if kind.view.columns.is_empty() {
                kind.view.columns = kind
                    .properties
                    .iter()
                    .map(|property| property.key.clone())
                    .collect();
            }
        }
        Ok(set)
    }

    pub fn types(&self) -> &[ObjectType] {
        &self.types
    }

    pub fn get(&self, name: &str) -> Option<&ObjectType> {
        self.types.iter().find(|kind| kind.name == name)
    }
}

/// The path and bytes of one object of `template.kind` called `title`.
pub fn plan_object(
    template: ObjectTemplate<'_>,
    title: &str,
    now: LocalTime,
    caller: &BTreeMap<String, String>,
) -> Result<PlannedObject, ObjectError> {
    let kind = template.kind;
    // One line: a title never breaks the heading or the frontmatter.
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if !file_name_part(&title).chars().any(char::is_alphanumeric) {
        return Err(ObjectError::EmptyTitle);
    }
    // A template may use any declared property, filled from the caller, its
    // default, or the empty value of its kind, besides the caller's own
    // variables.
    let mut values: BTreeMap<String, String> = kind
        .properties
        .iter()
        .map(|property| {
            let value = caller
                .get(&property.key)
                .cloned()
                .or_else(|| property.default.as_ref().map(json_text))
                .unwrap_or_else(|| empty_text(property.kind).to_owned());
            (property.key.clone(), value)
        })
        .collect();
    values.extend(
        caller
            .iter()
            .map(|(key, value)| (key.clone(), value.clone())),
    );
    // Every caller value for a declared property is checked before the first
    // byte is planned, even when the template sets that key itself.
    let checked = kind
        .properties
        .iter()
        .filter_map(|property| {
            caller.get(&property.key).map(|text| {
                property_value(&property.key, property.kind, &Json::String(text.clone()))
                    .map(|value| (property.key.clone(), value))
            })
        })
        .collect::<Result<BTreeMap<String, Json>, _>>()
        .map_err(ObjectError::PropertyKind)?;
    let vars = Vars::new(&title, &kind.name, now)
        .with_extra(&values)
        .map_err(ObjectError::Template)?;
    let folder = render(&kind.folder, &vars, file_name_part).map_err(ObjectError::Template)?;
    let folder = folder.trim_matches('/');
    if !folder.is_empty()
        && folder.split('/').any(|segment| {
            segment.is_empty() || segment == "." || segment == ".." || segment.starts_with('.')
        })
    {
        return Err(ObjectError::UnsafePath(folder.into()));
    }
    let name = file_name_part(
        &render(&kind.file_name, &vars, file_name_part).map_err(ObjectError::Template)?,
    );
    if name.is_empty() {
        return Err(ObjectError::EmptyTitle);
    }
    let path = if folder.is_empty() {
        format!("{name}.md")
    } else {
        format!("{folder}/{name}.md")
    };
    let text = render(template.source, &vars, str::to_owned).map_err(ObjectError::Template)?;
    let source = assemble(kind, &title, &text, &checked)?;
    Ok(PlannedObject { path, source })
}

/// The note around a rendered template: its frontmatter, with the type set
/// and missing properties added, and a title heading unless the template
/// opens with its own.
fn assemble(
    kind: &ObjectType,
    title: &str,
    text: &str,
    checked: &BTreeMap<String, Json>,
) -> Result<String, ObjectError> {
    let (bom, rest) = match text.strip_prefix('\u{feff}') {
        Some(rest) => ("\u{feff}", rest),
        None => ("", text),
    };
    let (eol, open) = if rest.starts_with("---\r\n") {
        ("\r\n", 5)
    } else if rest.starts_with("---\n") {
        ("\n", 4)
    } else {
        ("\n", 0)
    };
    let (frontmatter, body) = if open > 0 {
        let close = closing_line(rest, open).ok_or_else(|| {
            ObjectError::InvalidTemplate(
                "the template's frontmatter has no closing --- line".into(),
            )
        })?;
        (&rest[open..close.0], &rest[close.1..])
    } else {
        ("", rest)
    };
    let mut keys = frontmatter_keys(frontmatter)?;
    let mut kept = String::new();
    for (start, end) in line_spans(frontmatter) {
        let line = &frontmatter[start..end];
        let content = line.trim_end_matches(['\r', '\n']);
        if is_key_line(content, "type") {
            continue;
        }
        kept.push_str(line);
    }
    if !kept.is_empty() && !kept.ends_with('\n') {
        kept.push_str(eol);
    }
    let mut written = format!("type: {}{eol}", yaml_scalar(&kind.name));
    written.push_str(&kept);
    keys.remove("type");
    for property in &kind.properties {
        if keys.contains(&property.key) {
            continue;
        }
        let from_caller = checked.get(&property.key).cloned();
        match from_caller.as_ref().or(property.default.as_ref()) {
            Some(value) => written.push_str(&yaml_line(&property.key, value, eol)),
            None => written.push_str(&empty_line(&property.key, property.kind, eol)),
        }
    }
    // The added lines must still read as one YAML mapping.
    frontmatter_keys(&written).map_err(|_| {
        ObjectError::InvalidTemplate(
            "the template's frontmatter is not YAML after the type and properties are set".into(),
        )
    })?;
    let mut source = String::new();
    source.push_str(bom);
    source.push_str("---");
    source.push_str(eol);
    source.push_str(&written);
    source.push_str("---");
    source.push_str(eol);
    if !body.trim_start_matches(['\r', '\n']).starts_with("# ") {
        source.push_str("# ");
        source.push_str(title);
        source.push_str(eol);
        source.push_str(eol);
    }
    source.push_str(body);
    Ok(source)
}

/// The frontmatter's closing `---` line: (start, end after its newline).
fn closing_line(text: &str, open: usize) -> Option<(usize, usize)> {
    let mut start = open;
    while start <= text.len() {
        let end = text[start..].find('\n')? + start;
        if text[start..end].trim_end_matches('\r') == "---" {
            return Some((start, end + 1));
        }
        start = end + 1;
    }
    None
}

/// Byte spans of each line, including its ending.
fn line_spans(text: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut start = 0;
    for (index, byte) in text.bytes().enumerate() {
        if byte == b'\n' {
            spans.push((start, index + 1));
            start = index + 1;
        }
    }
    if start < text.len() {
        spans.push((start, text.len()));
    }
    spans
}

fn is_key_line(content: &str, key: &str) -> bool {
    content
        .strip_prefix(key)
        .is_some_and(|rest| rest.starts_with(':'))
}

/// The top-level keys of a frontmatter block; empty text has none.
fn frontmatter_keys(frontmatter: &str) -> Result<BTreeSet<String>, ObjectError> {
    let trimmed = frontmatter.trim_start_matches(['\r', '\n']);
    if trimmed.trim().is_empty() {
        return Ok(BTreeSet::new());
    }
    let documents = yaml_rust2::YamlLoader::load_from_str(frontmatter).map_err(|error| {
        ObjectError::InvalidTemplate(format!("the template's frontmatter is not YAML: {error}"))
    })?;
    match documents.first() {
        None => Ok(BTreeSet::new()),
        Some(yaml_rust2::Yaml::Hash(hash)) => Ok(hash
            .keys()
            .filter_map(|key| key.as_str().map(str::to_owned))
            .collect()),
        Some(_) => Err(ObjectError::InvalidTemplate(
            "the template's frontmatter is not a set of keys".into(),
        )),
    }
}

/// The one value check every writer uses: a caller's text or JSON value as
/// the declared kind of its property. Forms send text; MCP sends JSON. Values
/// that are a valid form of the kind are normalized as the note writes them
/// (a number, a boolean, a list of text, an ISO date); anything else is a
/// typed mismatch and never written as text.
pub fn property_value(
    property: &str,
    kind: PropertyKind,
    value: &Json,
) -> Result<Json, PropertyKindMismatch> {
    let mismatch = || PropertyKindMismatch {
        property: property.to_owned(),
        expected: kind,
        given: given_text(value),
    };
    let normalized = match kind {
        PropertyKind::Text | PropertyKind::Link => match value {
            Json::String(_) => value.clone(),
            _ => return Err(mismatch()),
        },
        PropertyKind::Number => match value {
            Json::Number(number) if number.as_f64().is_some_and(f64::is_finite) => value.clone(),
            Json::String(text) => {
                let trimmed = text.trim();
                trimmed
                    .parse::<i64>()
                    .map(Json::from)
                    .ok()
                    .or_else(|| {
                        trimmed
                            .parse::<f64>()
                            .ok()
                            .and_then(serde_json::Number::from_f64)
                            .map(Json::Number)
                    })
                    .ok_or_else(mismatch)?
            }
            _ => return Err(mismatch()),
        },
        PropertyKind::Date => match value {
            Json::String(text) if is_iso_date(text.trim()) => Json::String(text.trim().to_owned()),
            _ => return Err(mismatch()),
        },
        PropertyKind::Checkbox => match value {
            Json::Bool(_) => value.clone(),
            Json::String(text) => match text.trim().to_ascii_lowercase().as_str() {
                "true" => Json::Bool(true),
                "false" => Json::Bool(false),
                _ => return Err(mismatch()),
            },
            _ => return Err(mismatch()),
        },
        PropertyKind::List => match value {
            Json::Array(items) => {
                let mut text = Vec::with_capacity(items.len());
                for item in items {
                    match item {
                        Json::String(_) | Json::Number(_) | Json::Bool(_) => {
                            text.push(Json::String(json_text(item)))
                        }
                        _ => return Err(mismatch()),
                    }
                }
                Json::Array(text)
            }
            Json::String(text) => Json::Array(
                text.split(',')
                    .map(str::trim)
                    .filter(|item| !item.is_empty())
                    .map(|item| Json::String(item.to_owned()))
                    .collect(),
            ),
            _ => return Err(mismatch()),
        },
    };
    Ok(normalized)
}

fn given_text(value: &Json) -> String {
    match value {
        Json::String(text) => text.clone(),
        Json::Null => "nothing".to_owned(),
        other => other.to_string(),
    }
}

/// An ISO date, or a date-time with an offset (`Z` or `±HH:MM`). A date kind
/// holds both: the time is part of the date value when the caller supplies it.
/// Whether `text` (in `YYYY-MM-DD` shape) is a real calendar date.
fn is_calendar_date(text: &str) -> bool {
    if !is_date(text) {
        return false;
    }
    let (Ok(year), Ok(month), Ok(day)) = (
        text[..4].parse::<i32>(),
        text[5..7].parse::<u32>(),
        text[8..10].parse::<u32>(),
    ) else {
        return false;
    };
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        _ => return false,
    };
    (1..=max_day).contains(&day)
}

fn is_iso_date(text: &str) -> bool {
    if is_date(text) {
        return is_calendar_date(text);
    }
    let Some((date, rest)) = text.split_once(['T', 't']) else {
        return false;
    };
    if !is_calendar_date(date) {
        return false;
    }
    let rest = rest.strip_suffix(['Z', 'z']).unwrap_or(rest);
    let (time, zone) = match rest.find(['+', '-']) {
        Some(index) => (&rest[..index], Some(&rest[index..])),
        None => (rest, None),
    };
    if !valid_hms(time) {
        return false;
    }
    zone.is_none_or(|zone| {
        zone.len() == 6
            && matches!(zone.as_bytes()[0], b'+' | b'-')
            && zone[1..3].parse::<u32>().is_ok_and(|hour| hour < 24)
            && zone[4..6].parse::<u32>().is_ok_and(|minute| minute < 60)
            && zone.as_bytes()[3] == b':'
    })
}

fn valid_hms(time: &str) -> bool {
    let mut parts = time.split(':');
    let (Some(hour), Some(minute), Some(seconds)) = (parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    if parts.next().is_some() {
        return false;
    }
    let seconds = seconds.split_once('.').map_or(seconds, |(whole, _)| whole);
    hour.parse::<u32>().is_ok_and(|hour| hour < 24)
        && minute.parse::<u32>().is_ok_and(|minute| minute < 60)
        && seconds.parse::<u32>().is_ok_and(|seconds| seconds < 60)
}

fn empty_text(kind: PropertyKind) -> &'static str {
    match kind {
        PropertyKind::Checkbox => "false",
        _ => "",
    }
}

fn json_text(value: &Json) -> String {
    match value {
        Json::String(text) => text.clone(),
        Json::Number(number) => number.to_string(),
        Json::Bool(flag) => flag.to_string(),
        Json::Array(items) => items.iter().map(json_text).collect::<Vec<_>>().join(", "),
        Json::Null => String::new(),
        other => other.to_string(),
    }
}

fn empty_line(key: &str, kind: PropertyKind, eol: &str) -> String {
    match kind {
        PropertyKind::Checkbox => format!("{key}: false{eol}"),
        PropertyKind::List => format!("{key}: []{eol}"),
        _ => format!("{key}:{eol}"),
    }
}

fn yaml_line(key: &str, value: &Json, eol: &str) -> String {
    let mut line = String::new();
    line.push_str(key);
    line.push(':');
    match value {
        Json::String(text) => {
            line.push(' ');
            line.push_str(&yaml_scalar(text));
            line.push_str(eol);
        }
        Json::Number(number) => {
            line.push(' ');
            line.push_str(&number.to_string());
            line.push_str(eol);
        }
        Json::Bool(flag) => {
            line.push_str(if *flag { " true" } else { " false" });
            line.push_str(eol);
        }
        Json::Array(items) if items.is_empty() => {
            line.push_str(" []");
            line.push_str(eol);
        }
        Json::Array(items) => {
            line.push_str(eol);
            for item in items {
                line.push_str("  - ");
                match item {
                    Json::String(text) => line.push_str(&yaml_scalar(text)),
                    other => line.push_str(&other.to_string()),
                }
                line.push_str(eol);
            }
        }
        Json::Null => line.push_str(eol),
        other => {
            line.push(' ');
            line.push_str(&yaml_scalar(&other.to_string()));
            line.push_str(eol);
        }
    }
    line
}

/// The `.base` file a type starts with: one table of its objects, their
/// declared properties as columns, and the type's sort.
pub fn plan_type_base(kind: &ObjectType) -> String {
    let mut out = String::new();
    let filter = format!("type == \"{}\" && file.ext == \"md\"", kind.name);
    out.push_str("filters: '");
    out.push_str(&filter.replace('\'', "''"));
    out.push_str("'\n");
    out.push_str("views:\n");
    out.push_str("  - type: ");
    out.push_str(kind.view.kind.as_str());
    out.push('\n');
    out.push_str("    name: ");
    out.push_str(&yaml_scalar(
        kind.view.name.as_deref().unwrap_or(&kind.name),
    ));
    out.push('\n');
    out.push_str("    order:\n      - file.name\n");
    for column in &kind.view.columns {
        out.push_str("      - ");
        out.push_str(&yaml_scalar(column));
        out.push('\n');
    }
    if kind.view.sort.is_empty() {
        out.push_str("    sort: []\n");
    } else {
        out.push_str("    sort:\n");
        for sort in &kind.view.sort {
            out.push_str("      - property: ");
            out.push_str(&yaml_scalar(&sort.property));
            out.push('\n');
            out.push_str("        direction: ");
            out.push_str(if sort.descending { "DESC" } else { "ASC" });
            out.push('\n');
        }
    }
    out
}

/// The seven default object types a new vault starts with, in menu order:
/// Note, Person, Project, Meeting, Book, Idea, Task. Each declares a
/// folder one deep, its template under `Templates/`, a `.base` beside it,
/// and its properties (see [`default_template`]).
pub fn default_types() -> TypeSet {
    fn property(key: &str, kind: PropertyKind) -> Property {
        Property {
            key: key.to_owned(),
            kind,
            target: None,
            default: None,
        }
    }
    fn link(key: &str, target: &str) -> Property {
        Property {
            key: key.to_owned(),
            kind: PropertyKind::Link,
            target: Some(target.to_owned()),
            default: None,
        }
    }
    fn checkbox(key: &str, default: bool) -> Property {
        Property {
            key: key.to_owned(),
            kind: PropertyKind::Checkbox,
            target: None,
            default: Some(Json::Bool(default)),
        }
    }
    fn text(key: &str, default: &str) -> Property {
        Property {
            key: key.to_owned(),
            kind: PropertyKind::Text,
            target: None,
            default: Some(Json::String(default.to_owned())),
        }
    }
    let types = vec![
        ObjectType {
            name: "Note".into(),
            icon: "file".into(),
            folder: "Notes".into(),
            file_name: default_file_name(),
            template: "Templates/Note.md".into(),
            base: "Notes.base".into(),
            properties: vec![
                text("status", "active"),
                Property {
                    key: "tags".into(),
                    kind: PropertyKind::List,
                    target: None,
                    default: None,
                },
            ],
            view: BaseView::default(),
        },
        ObjectType {
            name: "Person".into(),
            icon: "user".into(),
            folder: "People".into(),
            file_name: default_file_name(),
            template: "Templates/Person.md".into(),
            base: "People.base".into(),
            properties: vec![
                text("organization", ""),
                Property {
                    key: "roles".into(),
                    kind: PropertyKind::List,
                    target: None,
                    default: None,
                },
                Property {
                    key: "met".into(),
                    kind: PropertyKind::Date,
                    target: None,
                    default: None,
                },
                checkbox("active", true),
            ],
            view: BaseView::default(),
        },
        ObjectType {
            name: "Project".into(),
            icon: "folder".into(),
            folder: "Projects".into(),
            file_name: default_file_name(),
            template: "Templates/Project.md".into(),
            base: "Projects.base".into(),
            properties: vec![
                text("status", "Todo"),
                Property {
                    key: "due".into(),
                    kind: PropertyKind::Date,
                    target: None,
                    default: None,
                },
                checkbox("completed", false),
                link("lead", "Person"),
            ],
            view: BaseView::default(),
        },
        ObjectType {
            name: "Meeting".into(),
            icon: "calendar".into(),
            folder: "Meetings".into(),
            file_name: "{{date}} {{title}}".into(),
            template: "Templates/Meeting.md".into(),
            base: "Meetings.base".into(),
            properties: vec![
                Property {
                    key: "held_on".into(),
                    kind: PropertyKind::Date,
                    target: None,
                    default: None,
                },
                Property {
                    key: "attendees".into(),
                    kind: PropertyKind::List,
                    target: None,
                    default: None,
                },
                text("location", ""),
            ],
            view: BaseView::default(),
        },
        ObjectType {
            name: "Book".into(),
            icon: "book".into(),
            folder: "Books".into(),
            file_name: default_file_name(),
            template: "Templates/Book.md".into(),
            base: "Books.base".into(),
            properties: vec![
                text("author", ""),
                text("status", "to-read"),
                Property {
                    key: "rating".into(),
                    kind: PropertyKind::Number,
                    target: None,
                    default: None,
                },
                Property {
                    key: "finished".into(),
                    kind: PropertyKind::Date,
                    target: None,
                    default: None,
                },
            ],
            view: BaseView::default(),
        },
        ObjectType {
            name: "Idea".into(),
            icon: "lightbulb".into(),
            folder: "Ideas".into(),
            file_name: default_file_name(),
            template: "Templates/Idea.md".into(),
            base: "Ideas.base".into(),
            properties: vec![
                text("status", "new"),
                Property {
                    key: "tags".into(),
                    kind: PropertyKind::List,
                    target: None,
                    default: None,
                },
            ],
            view: BaseView::default(),
        },
        ObjectType {
            name: "Task".into(),
            icon: "check".into(),
            folder: "Tasks".into(),
            file_name: default_file_name(),
            template: "Templates/Task.md".into(),
            base: "Task.base".into(),
            properties: vec![
                text("status", "Todo"),
                Property {
                    key: "due".into(),
                    kind: PropertyKind::Date,
                    target: None,
                    default: None,
                },
                text("priority", "medium"),
                checkbox("done", false),
                link("project", "Project"),
            ],
            view: BaseView::default(),
        },
    ];
    let _ = property;
    TypeSet {
        version: VERSION,
        types,
    }
}

/// `.frostflake/types.json` for a new vault: the default types, serialized
/// deterministically (two-space indent, keys in declaration order) so every
/// host writes the same bytes.
pub fn default_types_json() -> String {
    let mut json = serde_json::to_string_pretty(&default_types()).expect("types serialize");
    json.push('\n');
    json
}

/// The template text a new vault ships for `type_name` (`Templates/<name>.md`),
/// or `None` when the name is not one of the default types. The frontmatter
/// declares exactly the type's properties, in order, after `type:`.
pub fn default_template(type_name: &str) -> Option<&'static str> {
    Some(match type_name {
        "Note" => NOTE_TEMPLATE,
        "Person" => PERSON_TEMPLATE,
        "Project" => PROJECT_TEMPLATE,
        "Meeting" => MEETING_TEMPLATE,
        "Book" => BOOK_TEMPLATE,
        "Idea" => IDEA_TEMPLATE,
        "Task" => TASK_TEMPLATE,
        _ => return None,
    })
}

/// A template note for `type_name` whose frontmatter declares exactly
/// `properties`, in order, each with the empty value of its kind (`""` for
/// text, `0` for number, `false` for checkbox, `[]` for list, empty for
/// date and link), under a `# {{title}}` heading. Rendering it through
/// [`plan_object`] fills any declared property the template leaves out, so
/// the result always carries every key.
pub fn template_from_fields(type_name: &str, properties: &[(String, PropertyKind)]) -> String {
    let mut out = String::from("---\n");
    out.push_str("type: ");
    out.push_str(&yaml_scalar(type_name));
    out.push('\n');
    for (key, kind) in properties {
        out.push_str(&empty_line(key, *kind, "\n"));
    }
    out.push_str("---\n# {{title}}\n");
    out
}

const NOTE_TEMPLATE: &str = "\
---
type: Note
status: active
tags: []
---
# {{title}}

## Notes

";

const PERSON_TEMPLATE: &str = "\
---
type: Person
organization:
roles: []
met:
active: true
---
# {{title}}

## Notes

";

const PROJECT_TEMPLATE: &str = "\
---
type: Project
status: Todo
due:
completed: false
lead:
---
# {{title}}

## Goal

## Tasks

- [ ] 
";

const MEETING_TEMPLATE: &str = "\
---
type: Meeting
held_on: {{date}}
attendees: []
location:
---
# {{title}}

## Agenda

## Notes

## Actions

- [ ] 
";

const BOOK_TEMPLATE: &str = "\
---
type: Book
author:
status: to-read
rating:
finished:
---
# {{title}}

## Summary

## Notes

";

const IDEA_TEMPLATE: &str = "\
---
type: Idea
status: new
tags: []
---
# {{title}}

## What it is

## Why it matters

";

const TASK_TEMPLATE: &str = "\
---
type: Task
status: Todo
due:
priority: medium
done: false
project:
---
# {{title}}

## Details

- [ ] 
";
