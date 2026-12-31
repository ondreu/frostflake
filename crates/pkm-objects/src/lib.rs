//! Object types: templated notes with frontmatter, the Capacities model.
//!
//! A type's definition IS its template note (see `docs/objects.md`). Plain
//! frontmatter holds the type name and its properties: a preset carries its
//! value, a variable carries an empty one. Only what plain frontmatter cannot
//! say sits in a tiny `frostflake:` block: plural (the folder), icon, and
//! link targets. Property kinds live vault-wide in `.obsidian/types.json`; the
//! block names one only where the type means something else by the same key.
//! Only this tiny block is read. This crate does no I/O:
//! the vault layer reads the files and writes through its batch path, so the
//! same rules serve desktop, web, Android, and MCP.

mod block;
pub mod dates;
pub mod join;
pub mod notebook;
pub mod rename;
pub mod schema;
pub mod seed;

use std::collections::{BTreeMap, BTreeSet};

pub use pkm_template::LocalTime;
use pkm_template::{
    VARIABLES, Vars, file_name_part, render, render_with_cursor, yaml_key, yaml_scalar,
};
use serde::{Deserialize, Serialize};
use serde_json::Value as Json;

/// The one `version` this reader supports.
pub const VERSION: u32 = 1;

/// The seed generator's in-memory type-set shape. Object definitions live in
/// the vault's template frontmatter, not in a `.frostflake/types.json` store.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TypeSet {
    pub version: u32,
    pub types: Vec<ObjectType>,
}

/// One object type.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ObjectType {
    pub name: String,
    #[serde(default = "default_icon")]
    pub icon: String,
    /// The colour of the icon, by name; the app picks one when it is unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// The folder name a person says ("Books"); derived from `name` at parse
    /// time when unset. The type's `folder` is the plural unless declared.
    #[serde(default, skip_serializing_if = "is_default_plural")]
    pub plural: String,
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
    /// Further templates a new object can start from: notes beside the
    /// definition that carry `frostflake: {template: true}`. They share the
    /// type's properties and only differ in their values and text.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub templates: Vec<String>,
    /// The one of `templates` a new object starts from when none is named;
    /// absent when that is the definition itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_template: Option<String>,
    /// The template body a definition was read from; never serialized.
    #[serde(default, skip)]
    pub template_body: Option<String>,
}

/// One declared property.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Property {
    pub key: String,
    pub kind: PropertyKind,
    /// The declared type a `link` property points at; without one it points at
    /// any note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(default, alias = "preset", skip_serializing_if = "Option::is_none")]
    pub default: Option<Json>,
    /// The options a text property offers. Notes hold plain text, so a value
    /// outside the options stays as it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choices: Option<Vec<String>>,
    /// The highest rating a number property shows as stars.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stars: Option<u8>,
    /// The app keeps this value itself: `created` or `updated` (see [`dates`]).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub auto: bool,
    /// A link that holds several: a note keeps a plain list of links.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub many: bool,
    /// The type says the kind itself: the rest of the vault means something
    /// else by this key.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub own: bool,
}

impl Property {
    /// Compares the kind with the one the vault has for this key, and says it
    /// in the type itself when they differ.
    pub fn settle_kind(&mut self, word: Option<&str>) {
        self.own = self.kind != PropertyKind::Link
            && word.is_some_and(|word| property_kind_from_registry(word) != self.kind);
    }

    /// The default as a value on its own; one with variables has none until
    /// an object is made.
    pub(crate) fn plain_default(&self) -> Option<&Json> {
        self.default.as_ref().filter(|value| !has_variables(value))
    }

    /// Forgets options or stars that do not fit the property's kind. Kinds
    /// are vault-wide and can change elsewhere (Obsidian included); that must
    /// not make the whole type unreadable.
    pub fn drop_unfit_hints(&mut self) {
        if !valid_hints(self.kind, self.choices.as_deref(), None) {
            self.choices = None;
        }
        if !valid_hints(self.kind, None, self.stars) {
            self.stars = None;
        }
        self.auto &= self.kind == PropertyKind::Date && dates::DATES.contains(&&*self.key);
        self.many &= self.kind == PropertyKind::Link;
    }

    /// Takes the kind the vault already uses for this key. What was written
    /// for the old kind (options, stars, the value it starts with) goes.
    pub fn take_kind(&mut self, kind: PropertyKind) {
        if self.kind == kind {
            return;
        }
        self.kind = kind;
        self.drop_unfit_hints();
        if self
            .default
            .as_ref()
            .is_some_and(|default| !check_default(kind, default))
        {
            self.default = None;
        }
    }

    /// The kind of value a note keeps: several links are a list.
    pub fn value_kind(&self) -> PropertyKind {
        value_kind(self.kind, self.many)
    }

    /// The word this property gets in the vault-wide registry.
    pub fn registry_word(&self) -> &'static str {
        if self.auto {
            return "datetime";
        }
        schema::property_kind_registry_word(self.value_kind())
    }
}

/// The kind of value a property keeps: several links are a list.
pub fn value_kind(kind: PropertyKind, many: bool) -> PropertyKind {
    if many && kind == PropertyKind::Link {
        PropertyKind::List
    } else {
        kind
    }
}

/// The most options one property offers.
const MAX_CHOICES: usize = 100;

/// Whether the options and stars fit the property's kind: options are
/// distinct one-line texts of a text property, stars count 2 to 10 on a number.
pub(crate) fn valid_hints(
    kind: PropertyKind,
    choices: Option<&[String]>,
    stars: Option<u8>,
) -> bool {
    let choices_fit = choices.is_none_or(|choices| {
        let mut seen = BTreeSet::new();
        kind == PropertyKind::Text
            && choices.len() <= MAX_CHOICES
            && choices.iter().all(|choice| {
                !choice.trim().is_empty()
                    && choice.trim() == choice
                    && choice.chars().count() <= 200
                    && !choice.chars().any(char::is_control)
                    && seen.insert(choice)
            })
    });
    choices_fit
        && stars.is_none_or(|stars| kind == PropertyKind::Number && (2..=10).contains(&stars))
}

fn is_default_plural(plural: &str) -> bool {
    plural.is_empty()
}

/// The plural a type name gets when a person does not say one:
/// `Person` → `People`, `Book` → `Books`, `Folder` → `Folders`.
pub fn plural_of(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with("people") {
        return name.to_owned();
    }
    if lower == "person" {
        return "People".to_owned();
    }
    if lower.ends_with("y")
        && !lower.ends_with("ay")
        && !lower.ends_with("ey")
        && !lower.ends_with("iy")
        && !lower.ends_with("oy")
        && !lower.ends_with("uy")
    {
        let mut plural = name.to_owned();
        plural.pop();
        plural.push_str("ies");
        return plural;
    }
    if lower.ends_with(['s', 'x', 'z']) || lower.ends_with("ch") || lower.ends_with("sh") {
        return format!("{name}es");
    }
    format!("{name}s")
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PropertyKind {
    #[default]
    Text,
    Number,
    Date,
    Checkbox,
    List,
    Link,
}

impl PropertyKind {
    fn named(name: &str) -> Option<Self> {
        [
            Self::Text,
            Self::Number,
            Self::Date,
            Self::Checkbox,
            Self::List,
            Self::Link,
        ]
        .into_iter()
        .find(|kind| kind.as_str() == name)
    }

    /// The kind's name in a definition; Obsidian's registry uses a slightly
    /// different vocabulary (see [`property_kind_from_registry`]).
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

/// Reads one `.obsidian/types.json` word as an object property kind. Obsidian
/// types map onto the kinds the core already checks: tags and aliases are
/// lists, date-times are dates, an unknown word falls back to text. `link` is
/// not an Obsidian type but is accepted for hand-written registries.
pub fn property_kind_from_registry(word: &str) -> PropertyKind {
    match word {
        "number" => PropertyKind::Number,
        "checkbox" => PropertyKind::Checkbox,
        "list" | "tags" | "aliases" => PropertyKind::List,
        "date" | "datetime" => PropertyKind::Date,
        "link" => PropertyKind::Link,
        _ => PropertyKind::Text,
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
    /// Cards that show a picture, a page or the first words.
    Gallery,
}

impl ViewKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Table => "table",
            Self::List => "list",
            Self::Cards => "cards",
            Self::Gallery => "gallery",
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
    /// Where the template's `{{cursor}}` was, in bytes from the end of
    /// `source`: dates written into the frontmatter later do not move it.
    pub cursor_from_end: Option<usize>,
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
pub fn valid_type_name(name: &str) -> bool {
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
pub fn valid_property_key(key: &str) -> bool {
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

/// A colour is a word the app knows; one it does not know shows as unset, so
/// a newer app may have more of them.
fn valid_color(color: &str) -> bool {
    (1..=16).contains(&color.len()) && color.bytes().all(|byte| byte.is_ascii_lowercase())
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

/// Whether a default is filled in when an object is made: `{{date}}`.
fn has_variables(default: &Json) -> bool {
    match default {
        Json::String(text) => text.contains("{{"),
        Json::Array(items) => items.iter().any(has_variables),
        _ => false,
    }
}

/// A default with its variables filled in, as a value of the property's kind.
fn filled_default(
    key: &str,
    kind: PropertyKind,
    default: &Json,
    vars: &Vars<'_>,
) -> Result<Json, ObjectError> {
    let fill = |text: &str| render(text, vars, str::to_owned).map_err(ObjectError::Template);
    let value = match default {
        Json::String(text) => Json::String(fill(text)?),
        Json::Array(items) => items
            .iter()
            .map(|item| match item {
                Json::String(text) => fill(text).map(Json::String),
                other => Ok(other.clone()),
            })
            .collect::<Result<_, _>>()?,
        other => other.clone(),
    };
    property_value(key, kind, &value).map_err(ObjectError::PropertyKind)
}

/// Variables for trying a pattern out, before any object is made.
fn sample_vars(title: &str) -> Vars<'_> {
    let now = LocalTime {
        year: 2026,
        month: 1,
        day: 2,
        hour: 9,
        minute: 5,
    };
    Vars::new(title, "Type", now)
}

/// A file name pattern a type may have: one file name, of variables that exist.
pub fn valid_file_name_pattern(pattern: &str) -> bool {
    !pattern.contains(['/', '\\'])
        && !pattern.chars().any(char::is_control)
        && render(pattern, &sample_vars("Title"), file_name_part)
            .is_ok_and(|name| file_name_part(&name).chars().any(char::is_alphanumeric))
}

/// Whether the pattern asks for the title; one that does not names the object
/// by itself (`{{type}} {{date}}`).
fn uses_title(pattern: &str) -> bool {
    let named = |title: &str| {
        let vars = sample_vars(title);
        render(pattern, &vars, str::to_owned).ok()
    };
    let first = named("Title");
    // A pattern with a property in it cannot be tried out here.
    first.is_none() || first != named("Other")
}

fn check_default(kind: PropertyKind, default: &Json) -> bool {
    if matches!(
        kind,
        PropertyKind::Date | PropertyKind::Number | PropertyKind::Checkbox
    ) && has_variables(default)
    {
        return filled_default("value", kind, default, &sample_vars("Title")).is_ok();
    }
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
    /// Parses and checks the seed generator's in-memory type-set JSON, filling
    /// defaults (each folder from `plural`, each file name from `{{title}}`).
    /// This reads no vault file: object types are template frontmatter.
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
            if kind
                .color
                .as_deref()
                .is_some_and(|color| !valid_color(color))
            {
                return Err(invalid(&kind.name, "color", "not a usable colour name"));
            }
            if kind.plural.is_empty() {
                kind.plural = plural_of(&kind.name);
            }
            if !valid_path(&kind.plural) {
                return Err(invalid(
                    &kind.name,
                    "plural",
                    format!("{:?} is not a usable plural name", kind.plural),
                ));
            }
            if kind.folder.is_empty() {
                kind.folder = kind.plural.clone();
            }
            if !valid_path(&kind.folder) {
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
                kind.base = if kind.folder.contains("{{") {
                    format!("{}.base", kind.name)
                } else {
                    format!("{}/{}.base", kind.folder.trim_end_matches('/'), kind.name)
                };
            } else if !valid_path(&kind.base) || !extension_is(&kind.base, "base") {
                return Err(invalid(
                    &kind.name,
                    "base",
                    format!("{:?} is not a vault-relative .base path", kind.base),
                ));
            }
            let mut keys = BTreeSet::new();
            for property in &mut kind.properties {
                property.drop_unfit_hints();
            }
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
                        if let Some(target) = property.target.as_deref()
                            && !names.contains(target)
                        {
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
                    && !check_default(property.value_kind(), default)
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

/// Keeps a frontmatter delimiter intact when a logic tag is the first body
/// line: Knap trims the whitespace before a standalone tag, and our frontmatter
/// assembly needs its closing `---` line to stay on its own line.
fn protect_frontmatter(source: &str) -> std::borrow::Cow<'_, str> {
    match frontmatter_block(source) {
        Some((_, end, _)) if source[end..].starts_with('{') => {
            let (head, body) = source.split_at(end);
            std::borrow::Cow::Owned(format!("{head}{}{body}", first_eol(source)))
        }
        _ => std::borrow::Cow::Borrowed(source),
    }
}

/// The template without its `frostflake:` block, which describes the type and
/// is no text of the note: a pattern in it must not be filled in.
fn without_definition(source: &str) -> std::borrow::Cow<'_, str> {
    match block::without(source) {
        Ok(bare) if bare != source => std::borrow::Cow::Owned(bare),
        _ => std::borrow::Cow::Borrowed(source),
    }
}

/// The scalar of a frontmatter line, without its quotes, when the line holds a
/// variable and nothing of the template language.
fn variable_line(line: &str) -> Option<(&str, String)> {
    let (key, after) = schema::entry_key(line)?;
    let raw = line[after..].trim_start().strip_prefix(':')?.trim();
    if !raw.contains("{{") || raw.contains("{%") {
        return None;
    }
    if raw.starts_with(['"', '\'']) {
        let documents = yaml_rust2::YamlLoader::load_from_str(raw).ok()?;
        return Some((key, documents.first()?.as_str()?.to_owned()));
    }
    // Lists and blocks are written out as they stand.
    (!raw.starts_with(['[', '|', '>', '&', '*', '!', '#']) && !raw.contains(" #"))
        .then(|| (key, raw.to_owned()))
}

/// Takes the frontmatter lines with a variable out of the template and writes
/// them as values: a title with a quote or a colon in it stays one text, and a
/// date is a date. The lines are put back by `assemble`, by their key.
fn fill_lines(
    kind: &ObjectType,
    source: &str,
    vars: &Vars<'_>,
) -> Result<(String, BTreeMap<String, Json>), ObjectError> {
    let mut filled = BTreeMap::new();
    let Some((start, end, inner)) = frontmatter_block(source) else {
        return Ok((source.to_owned(), filled));
    };
    let offset = offset_in(source, inner);
    let mut text = source[..offset].to_owned();
    for (from, to) in line_spans(inner) {
        let line = &inner[from..to];
        let Some((key, pattern)) = variable_line(line) else {
            text.push_str(line);
            continue;
        };
        let declared = kind.properties.iter().find(|property| property.key == key);
        let value = render(&pattern, vars, str::to_owned).map_err(ObjectError::Template)?;
        let value = Json::String(value);
        // One the kind refuses stays the text it is.
        let value = declared
            .and_then(|property| property_value(key, property.kind, &value).ok())
            .unwrap_or(value);
        filled.insert(key.to_owned(), value);
        text.push_str(&format!("{}:{}", yaml_key(key), eol_of(inner)));
    }
    debug_assert!(start <= offset && end >= offset + inner.len());
    text.push_str(&source[offset + inner.len()..]);
    Ok((text, filled))
}

/// The path and bytes of one object of `template.kind` called `title`.
///
/// A name pattern without `{{title}}` names the object by itself: the title is
/// then that name, or `title` when it is that name with a number after it.
pub fn plan_object(
    template: ObjectTemplate<'_>,
    title: &str,
    now: LocalTime,
    caller: &BTreeMap<String, String>,
) -> Result<PlannedObject, ObjectError> {
    let kind = template.kind;
    // One line: a title never breaks the heading or the frontmatter.
    let mut title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    let own_name = !uses_title(&kind.file_name);
    if own_name && title.is_empty() {
        let vars = Vars::new("", &kind.name, now);
        title = render(&kind.file_name, &vars, file_name_part).map_err(ObjectError::Template)?;
    }
    if !file_name_part(&title).chars().any(char::is_alphanumeric) {
        return Err(ObjectError::EmptyTitle);
    }
    let plain = Vars::new(&title, &kind.name, now);
    // The defaults with their variables filled in, for the template's text and
    // for the properties it leaves out.
    let mut defaults = BTreeMap::new();
    for property in &kind.properties {
        if let Some(default) = &property.default {
            let value = if has_variables(default) {
                filled_default(&property.key, property.value_kind(), default, &plain)?
            } else {
                default.clone()
            };
            defaults.insert(property.key.clone(), value);
        }
    }
    let mut caller = std::borrow::Cow::Borrowed(caller);
    if kind.name == dates::DAILY
        && caller
            .get(dates::DAY)
            .is_none_or(|day| day.trim().is_empty())
        && kind
            .properties
            .iter()
            .any(|property| property.key == dates::DAY)
    {
        // A day's page says which day, by its name where that is one.
        let day = if is_calendar_date(&title) {
            title.clone()
        } else {
            format!("{:04}-{:02}-{:02}", now.year, now.month, now.day)
        };
        caller.to_mut().insert(dates::DAY.into(), day);
    }
    let caller = &*caller;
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
                .or_else(|| defaults.get(&property.key).map(json_text))
                .unwrap_or_else(|| empty_text(property.kind).to_owned());
            (property.key.clone(), value)
        })
        .collect();
    values.extend(
        caller
            .iter()
            .map(|(key, value)| (key.clone(), value.clone())),
    );
    // A property may be called like a built-in variable, as `date` is: the
    // variable keeps its meaning in the text, the value goes to the property.
    values.retain(|key, _| {
        !pkm_template::VARIABLES.contains(&key.as_str())
            || !kind.properties.iter().any(|property| property.key == *key)
    });
    // Every caller value for a declared property is checked before the first
    // byte is planned, even when the template sets that key itself.
    let checked = kind
        .properties
        .iter()
        .filter_map(|property| {
            caller.get(&property.key).map(|text| {
                property_value(
                    &property.key,
                    property.value_kind(),
                    &Json::String(text.clone()),
                )
                .map(|value| (property.key.clone(), value))
            })
        })
        .collect::<Result<BTreeMap<String, Json>, _>>()
        .map_err(ObjectError::PropertyKind)?;
    let vars = plain.with_extra(&values).map_err(ObjectError::Template)?;
    let folder = render(&kind.folder, &vars, file_name_part).map_err(ObjectError::Template)?;
    let folder = folder.trim_matches('/');
    if !folder.is_empty()
        && folder.split('/').any(|segment| {
            segment.is_empty() || segment == "." || segment == ".." || segment.starts_with('.')
        })
    {
        return Err(ObjectError::UnsafePath(folder.into()));
    }
    let mut name = file_name_part(
        &render(&kind.file_name, &vars, file_name_part).map_err(ObjectError::Template)?,
    );
    if own_name && let Some(number) = file_name_part(&title).strip_prefix(&name) {
        // The host numbers a second object of the same name.
        if number
            .trim_start()
            .bytes()
            .all(|byte| byte.is_ascii_digit())
        {
            name = file_name_part(&title);
        }
    }
    if name.is_empty() {
        return Err(ObjectError::EmptyTitle);
    }
    let path = if folder.is_empty() {
        format!("{name}.md")
    } else {
        format!("{folder}/{name}.md")
    };
    let source = without_definition(template.source);
    let (source, mut filled) = fill_lines(kind, &source, &vars)?;
    filled.extend(checked);
    let rendered = render_with_cursor(&protect_frontmatter(&source), &vars, str::to_owned)
        .map_err(ObjectError::Template)?;
    let source = assemble(kind, &title, &rendered.text, &filled, &defaults)?;
    let cursor_from_end = rendered
        .cursor_byte
        .map(|cursor| (rendered.text.len() - cursor).min(source.len()));
    Ok(PlannedObject {
        path,
        source,
        cursor_from_end,
    })
}

/// The note around a rendered template: its frontmatter, with the type set
/// and missing properties added, and a title heading unless the template
/// opens with its own.
fn assemble(
    kind: &ObjectType,
    title: &str,
    text: &str,
    filled: &BTreeMap<String, Json>,
    defaults: &BTreeMap<String, Json>,
) -> Result<String, ObjectError> {
    let start = text.len() - text.trim_start_matches('\u{feff}').len();
    let bom = &text[..start];
    let (eol, frontmatter, body) = match frontmatter_block(text) {
        Some((_, end, inner)) => (first_eol(text), inner, &text[end..]),
        None if opens_frontmatter(text) => {
            return Err(ObjectError::InvalidTemplate(
                "the template's frontmatter has no closing --- line".into(),
            ));
        }
        None => ("\n", "", &text[start..]),
    };
    let mut keys = frontmatter_keys(frontmatter)?;
    let mut kept = String::new();
    let mut in_definition = false;
    let mut replaced = false;
    for (start, end) in line_spans(frontmatter) {
        let line = &frontmatter[start..end];
        let content = line.trim_end_matches(['\r', '\n']);
        if is_key_line(content, "frostflake") {
            in_definition = true;
            continue;
        }
        if in_definition && (content.starts_with(' ') || content.starts_with('\t')) {
            continue;
        }
        in_definition = false;
        if is_key_line(content, "type") {
            continue;
        }
        // The rest of a list whose value was replaced goes with it.
        if replaced && content.starts_with([' ', '\t', '-']) {
            continue;
        }
        // A caller-supplied value wins over the template's line for a
        // declared property (the preset is a default, the variable is
        // prompted), written at the template line's own position.
        replaced = false;
        if let Some((key, _)) = schema::entry_key(content)
            && let Some(value) = filled.get(key)
        {
            kept.push_str(&yaml_line(&yaml_key(key), value, eol));
            replaced = true;
            continue;
        }
        kept.push_str(line);
    }
    keys.remove("frostflake");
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
        match filled.get(&property.key).or(defaults.get(&property.key)) {
            Some(value) => written.push_str(&yaml_line(&property.key, value, eol)),
            None => written.push_str(&empty_line(&property.key, property.value_kind(), eol)),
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
    if !pkm_syntax::query::opens_with_title(&format!("{source}{body}")) {
        source.push_str("# ");
        source.push_str(title);
        source.push_str(eol);
        source.push_str(eol);
    }
    source.push_str(body);
    Ok(source)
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

/// The items of a list written as one text; a comma inside `[[…]]` belongs to
/// the name it is in.
pub fn split_items(text: &str) -> impl Iterator<Item = &str> {
    let mut inside = false;
    let mut last = '\0';
    text.split(move |now: char| {
        match (last, now) {
            ('[', '[') => inside = true,
            (']', ']') => inside = false,
            _ => {}
        }
        last = now;
        now == ',' && !inside
    })
    .map(str::trim)
    .filter(|item| !item.is_empty())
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
                split_items(text)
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

pub fn json_text(value: &Json) -> String {
    match value {
        Json::String(text) => text.clone(),
        Json::Number(number) => number.to_string(),
        Json::Bool(flag) => flag.to_string(),
        Json::Array(items) => items.iter().map(json_text).collect::<Vec<_>>().join(", "),
        Json::Null => String::new(),
        other => other.to_string(),
    }
}

fn is_date_time(text: &str) -> bool {
    !is_date(text) && is_iso_date(text) && !text.contains(char::is_whitespace)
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
            // Obsidian shows a date and time only when it stands without
            // quotes, and YAML reads it back as the same text.
            if is_date_time(text) {
                line.push_str(text);
            } else {
                line.push_str(&yaml_scalar(text));
            }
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

/// Views a base gets for what its type's properties are, besides the list of
/// all objects and the board.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Extras {
    gallery: bool,
    calendar: bool,
    /// As written until 30 December 2026: a photo was not how one looks for a
    /// person, a gift or a car, and days were cards.
    old_order: bool,
}

/// The property that holds an object's picture, and whether the picture is
/// how one looks for it: a cover or a photo is, a logo is not.
fn picture_of(kind: &ObjectType) -> Option<(&str, bool)> {
    let named = |names: &[&str]| {
        kind.properties
            .iter()
            .find(|property| {
                property.kind == PropertyKind::Text && names.contains(&property.key.as_str())
            })
            .map(|property| property.key.as_str())
    };
    named(&["cover", "poster", "picture", "photo"])
        .map(|key| (key, true))
        .or_else(|| named(&["logo", "image"]).map(|key| (key, false)))
}

/// The day an object is about; the dates the app keeps are not.
fn day_of(kind: &ObjectType) -> Option<&str> {
    kind.properties
        .iter()
        .find(|property| {
            property.kind == PropertyKind::Date
                && !dates::keeps(kind, &property.key)
                // Years back, or never looked up by the day.
                && !matches!(property.key.as_str(), "birthday" | "bought" | "since")
        })
        .map(|property| property.key.as_str())
}

/// The `.base` file a type starts with: its objects with their declared
/// properties as columns and the type's sort, then a gallery for a picture, a
/// board for a choice and a calendar for a date. Where the picture is how one
/// looks for the object, the gallery comes first.
pub fn plan_type_base(kind: &ObjectType) -> String {
    type_base(
        kind,
        Extras {
            gallery: true,
            calendar: true,
            old_order: false,
        },
    )
}

/// The base of `next` when `current` is still what was generated for
/// `before`; `None` when somebody changed it, and it is theirs. The views stay
/// the ones it has: a type that gets a picture later keeps opening as it did.
pub fn replan_type_base(current: &str, before: &ObjectType, next: &ObjectType) -> Option<String> {
    let every = [(true, true), (true, false), (false, true), (false, false)];
    let found = [false, true]
        .into_iter()
        .flat_map(|old_order| {
            every.map(|(gallery, calendar)| Extras {
                gallery,
                calendar,
                old_order,
            })
        })
        .find(|extras| type_base(before, *extras) == current)?;
    Some(type_base(
        next,
        Extras {
            gallery: found.gallery && picture_of(before).is_some(),
            calendar: found.calendar && day_of(before).is_some(),
            old_order: found.old_order,
        },
    ))
}

fn type_base(kind: &ObjectType, extras: Extras) -> String {
    let mut out = String::new();
    let filter = format!("type == \"{}\" && file.ext == \"md\"", kind.name);
    out.push_str("filters: '");
    out.push_str(&filter.replace('\'', "''"));
    out.push_str("'\n");
    out.push_str("views:\n");
    // Seeded and freshly built types have no resolved columns yet: they show
    // every declared property, as a parsed type does.
    let columns: Vec<&str> = if kind.view.columns.is_empty() {
        kind.properties
            .iter()
            .map(|property| property.key.as_str())
            .collect()
    } else {
        kind.view.columns.iter().map(String::as_str).collect()
    };
    // The dates the app keeps stay out of the way until someone adds them.
    let columns: Vec<&str> = columns
        .into_iter()
        .filter(|column| !dates::keeps(kind, column))
        .collect();
    let choice = kind.properties.iter().find(|property| {
        property
            .choices
            .as_ref()
            .is_some_and(|choices| !choices.is_empty())
    });
    let all = format!("All {}", kind.plural.to_lowercase());
    let name = match (&kind.view.name, choice) {
        (Some(name), _) => name.as_str(),
        (None, Some(_)) => all.as_str(),
        (None, None) if kind.plural.is_empty() => kind.name.as_str(),
        (None, None) => all.as_str(),
    };
    // A table of names alone says little: without a property worth a column
    // the objects show as cards.
    // A day is already named after its date.
    let bare = kind.view.kind == ViewKind::Table
        && (kind.name != dates::DAILY || extras.old_order)
        && columns.iter().all(|column| {
            matches!(*column, "tags" | "aliases")
                || kind.name == dates::DAILY && *column == dates::DAY
        });
    let picture = picture_of(kind)
        .filter(|_| extras.gallery)
        .map(|(key, first)| (key, first && !(extras.old_order && key == "photo")));
    let gallery = |out: &mut String, name: &str| {
        let cover = picture.map(|(key, _)| key);
        let rest: Vec<&str> = columns
            .iter()
            .copied()
            .filter(|column| Some(*column) != cover)
            .collect();
        base_view(out, kind, "gallery", name, &rest, cover);
    };
    let day = day_of(kind).filter(|_| extras.calendar);
    let calendar = |out: &mut String| {
        if let Some(day) = day {
            let rest: Vec<&str> = columns
                .iter()
                .copied()
                .filter(|column| *column != day)
                .collect();
            base_view(out, kind, "calendar", "Calendar", &rest, Some(day));
        }
    };
    if picture.is_some_and(|(_, first)| first) {
        gallery(&mut out, "Gallery");
    }
    // What starts at some time, and goes through no states, is looked for by its day.
    let by_day = day == Some("starts") && choice.is_none();
    if by_day {
        calendar(&mut out);
    }
    // A file is its own picture.
    let own = (kind.view.kind == ViewKind::Gallery)
        .then(|| {
            kind.properties
                .iter()
                .find(|property| property.key == "file")
        })
        .flatten()
        .map(|property| property.key.as_str());
    base_view(
        &mut out,
        kind,
        if bare {
            "cards"
        } else {
            kind.view.kind.as_str()
        },
        name,
        &columns,
        own,
    );
    if let Some(choice) = choice {
        let rest: Vec<&str> = columns
            .iter()
            .copied()
            .filter(|column| *column != choice.key)
            .collect();
        let name = format!("By {}", choice.key.replace(['_', '-'], " "));
        base_view(&mut out, kind, "board", &name, &rest, Some(&choice.key));
    }
    if picture.is_some_and(|(_, first)| !first) {
        gallery(&mut out, "Gallery");
    }
    if !by_day {
        calendar(&mut out);
    }
    out
}

/// One view. `by` is the property the layout is built on: the columns of a
/// board, the day of a calendar, the cover of a gallery.
fn base_view(
    out: &mut String,
    kind: &ObjectType,
    layout: &str,
    name: &str,
    columns: &[&str],
    by: Option<&str>,
) {
    // On disk a view has a type Obsidian knows, with a hint of our own.
    let kept_as = match layout {
        "gallery" => "cards",
        "calendar" => "table",
        other => other,
    };
    out.push_str(&format!(
        "  - type: {kept_as}\n    name: {}\n",
        yaml_scalar(name)
    ));
    if kept_as != layout {
        out.push_str(&format!("    frostflake:\n      render: {layout}\n"));
    }
    if let Some(day) = by.filter(|_| layout == "calendar") {
        out.push_str(&format!(
            "      dateField: {}\n",
            yaml_scalar(&format!("note.{day}"))
        ));
    }
    if let Some(cover) = by.filter(|_| layout == "gallery") {
        out.push_str(&format!(
            "    image: {}\n",
            yaml_scalar(&format!("note.{cover}"))
        ));
    }
    if let Some(group) = by.filter(|_| layout == "board") {
        out.push_str(&format!(
            "    groupBy:\n      property: {}\n      direction: ASC\n",
            yaml_scalar(group)
        ));
    }
    out.push_str("    order:\n      - file.name\n");
    for column in columns {
        out.push_str(&format!("      - {}\n", yaml_scalar(column)));
    }
    if kind.view.sort.is_empty() {
        out.push_str("    sort: []\n");
        return;
    }
    out.push_str("    sort:\n");
    for sort in &kind.view.sort {
        out.push_str(&format!(
            "      - property: {}\n        direction: {}\n",
            yaml_scalar(&sort.property),
            if sort.descending { "DESC" } else { "ASC" }
        ));
    }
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
            ..Default::default()
        }
    }
    fn link(key: &str, target: &str) -> Property {
        Property {
            key: key.to_owned(),
            kind: PropertyKind::Link,
            target: Some(target.to_owned()),
            default: None,
            ..Default::default()
        }
    }
    fn text(key: &str, default: &str) -> Property {
        Property {
            key: key.to_owned(),
            kind: PropertyKind::Text,
            target: None,
            default: Some(Json::String(default.to_owned())),
            ..Default::default()
        }
    }
    fn choice(key: &str, default: &str, choices: &[&str]) -> Property {
        Property {
            choices: Some(choices.iter().map(|choice| (*choice).to_owned()).collect()),
            ..text(key, default)
        }
    }
    let types = vec![
        ObjectType {
            name: "Note".into(),
            icon: "file".into(),
            plural: "Notes".into(),
            folder: "Notes".into(),
            file_name: default_file_name(),
            template: "Templates/Note.md".into(),
            base: "Notes.base".into(),
            properties: vec![Property {
                key: "tags".into(),
                kind: PropertyKind::List,
                target: None,
                default: None,
                ..Default::default()
            }],
            view: BaseView::default(),
            template_body: None,
            ..Default::default()
        },
        ObjectType {
            name: "Person".into(),
            icon: "user".into(),
            plural: "People".into(),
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
                    ..Default::default()
                },
                text("email", ""),
                text("phone", ""),
                property("birthday", PropertyKind::Date),
                property("photo", PropertyKind::Text),
            ],
            view: BaseView::default(),
            template_body: None,
            ..Default::default()
        },
        ObjectType {
            name: "Project".into(),
            icon: "project".into(),
            plural: "Projects".into(),
            folder: "Projects".into(),
            file_name: default_file_name(),
            template: "Templates/Project.md".into(),
            base: "Projects.base".into(),
            properties: vec![
                choice(
                    "status",
                    "Todo",
                    &["Todo", "In progress", "On hold", "Done"],
                ),
                property("due", PropertyKind::Date),
                link("lead", "Person"),
            ],
            view: BaseView::default(),
            template_body: None,
            ..Default::default()
        },
        ObjectType {
            name: "Meeting".into(),
            icon: "people".into(),
            plural: "Meetings".into(),
            folder: "Meetings".into(),
            file_name: default_file_name(),
            template: "Templates/Meeting.md".into(),
            base: "Meetings.base".into(),
            properties: vec![
                Property {
                    key: "held_on".into(),
                    kind: PropertyKind::Date,
                    target: None,
                    default: Some(Json::String("{{date}}".into())),
                    ..Default::default()
                },
                Property {
                    many: true,
                    ..link("attendees", "Person")
                },
                text("location", ""),
            ],
            view: BaseView {
                // The last one is the one somebody looks for.
                sort: vec![Sort {
                    property: "held_on".into(),
                    descending: true,
                }],
                ..BaseView::default()
            },
            template_body: None,
            ..Default::default()
        },
        ObjectType {
            name: "Book".into(),
            icon: "book".into(),
            plural: "Books".into(),
            folder: "Books".into(),
            file_name: default_file_name(),
            template: "Templates/Book.md".into(),
            base: "Books.base".into(),
            properties: vec![
                property("cover", PropertyKind::Text),
                link("author", "Person"),
                choice("status", "To read", &["To read", "Reading", "Read"]),
                Property {
                    key: "rating".into(),
                    kind: PropertyKind::Number,
                    target: None,
                    default: None,
                    stars: Some(5),
                    ..Default::default()
                },
                Property {
                    key: "finished".into(),
                    kind: PropertyKind::Date,
                    target: None,
                    default: None,
                    ..Default::default()
                },
            ],
            view: BaseView::default(),
            template_body: None,
            ..Default::default()
        },
        ObjectType {
            name: "Idea".into(),
            icon: "lightbulb".into(),
            plural: "Ideas".into(),
            folder: "Ideas".into(),
            file_name: default_file_name(),
            template: "Templates/Idea.md".into(),
            base: "Ideas.base".into(),
            properties: vec![
                choice("status", "New", &["New", "Exploring", "Done"]),
                Property {
                    key: "tags".into(),
                    kind: PropertyKind::List,
                    target: None,
                    default: None,
                    ..Default::default()
                },
            ],
            view: BaseView::default(),
            template_body: None,
            ..Default::default()
        },
        ObjectType {
            name: "Task".into(),
            icon: "tasks".into(),
            plural: "Tasks".into(),
            folder: "Tasks".into(),
            file_name: default_file_name(),
            template: "Templates/Task.md".into(),
            base: "Tasks/Task.base".into(),
            properties: vec![
                choice(
                    "status",
                    "Todo",
                    &["Todo", "In progress", "Done", "Cancelled"],
                ),
                Property {
                    key: "due".into(),
                    kind: PropertyKind::Date,
                    target: None,
                    default: None,
                    ..Default::default()
                },
                Property {
                    choices: Some(["high", "medium", "low"].map(str::to_owned).to_vec()),
                    ..property("priority", PropertyKind::Text)
                },
                link("project", "Project"),
            ],
            view: BaseView::default(),
            template_body: None,
            ..Default::default()
        },
    ];
    let mut set = TypeSet {
        version: VERSION,
        types,
    };
    for kind in &mut set.types {
        dates::add_dates(kind, &dates::DATES);
    }
    set
}

/// Built-in definitions installed in a new object notebook.
pub fn object_notebook_types() -> TypeSet {
    let mut set = default_types();
    let property = |key: &str, kind: PropertyKind, default: Option<Json>| Property {
        key: key.into(),
        kind,
        default,
        target: None,
        ..Default::default()
    };
    let choice = |key: &str, choices: &[&str]| Property {
        choices: Some(choices.iter().map(|choice| (*choice).to_owned()).collect()),
        ..property(
            key,
            PropertyKind::Text,
            choices.first().map(|first| Json::String((*first).into())),
        )
    };
    let stars = || Property {
        stars: Some(5),
        ..property("rating", PropertyKind::Number, None)
    };
    let text = |key: &str| property(key, PropertyKind::Text, None);
    for (name, plural, icon, properties) in [
        (
            "Recipe",
            "Recipes",
            "pot",
            vec![
                text("picture"),
                choice("status", &["To try", "Tried", "Favourite"]),
                property("minutes", PropertyKind::Number, None),
                property("servings", PropertyKind::Number, None),
                stars(),
                text("url"),
                property("tags", PropertyKind::List, None),
            ],
        ),
        (
            "Place",
            "Places",
            "place",
            vec![
                text("picture"),
                choice("status", &["To visit", "Visited"]),
                text("address"),
                property("visited", PropertyKind::Date, None),
                stars(),
                text("url"),
            ],
        ),
        (
            "Bookmark",
            "Bookmarks",
            "bookmark",
            vec![
                text("url"),
                choice("status", &["To read", "Read"]),
                property("tags", PropertyKind::List, None),
            ],
        ),
        (
            "Inbox item",
            "Inbox",
            "inbox",
            vec![
                property("processed", PropertyKind::Checkbox, Some(Json::Bool(false))),
                property("processed_to", PropertyKind::Text, None),
            ],
        ),
        (
            "File",
            "Files",
            "file",
            vec![property("file", PropertyKind::Text, None)],
        ),
        (
            "Daily",
            "Daily",
            "calendar",
            vec![property("date", PropertyKind::Date, None)],
        ),
    ] {
        set.types.push(ObjectType {
            name: name.into(),
            plural: plural.into(),
            folder: plural.into(),
            template: format!("Templates/{name}.md"),
            icon: icon.into(),
            properties,
            file_name: default_file_name(),
            base: String::new(),
            view: BaseView {
                // A file shows itself.
                kind: if name == "File" {
                    ViewKind::Gallery
                } else {
                    ViewKind::Table
                },
                ..BaseView::default()
            },
            template_body: (name == "Recipe")
                .then(|| "# {{title}}\n\n## Ingredients\n\n## Steps\n\n".to_owned()),
            ..Default::default()
        });
    }
    for kind in &mut set.types {
        dates::add_dates(kind, &dates::DATES);
        kind.base = notebook::NotebookKind::Objects.type_base(kind);
    }
    set
}

/// The template text a new vault ships for `type_name` (`Templates/<name>.md`),
/// or `None` when the name is not one of the default types. The frontmatter
/// declares exactly the type's properties, in order, after `type:`.
/// `.frostflake/types.json` for the default types (tests and the profile
/// generator; vaults no longer store types there).
pub fn default_types_json() -> String {
    let mut json = serde_json::to_string_pretty(&default_types()).expect("types serialize");
    json.push('\n');
    json
}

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

/// The template text a definition generates: frontmatter with a plain `type:`
/// key, the tiny namespaced `frostflake:` block (plural, icon, link targets),
/// one plain line per property (its preset value when declared, else the
/// kind's empty value), and the body — the kind's stored template body, or
/// `# {{title}}` for a plain generation. Plain frontmatter is the definition;
/// nothing about kinds or presets goes into the namespace.
pub fn generated_template(kind: &ObjectType) -> String {
    let body = kind
        .template_body
        .as_deref()
        .map_or("# {{title}}\n", |body| body);
    let mut out = String::from("---\n");
    out.push_str("type: ");
    out.push_str(&yaml_scalar(&kind.name));
    out.push('\n');
    out.push_str(&definition_yaml(kind));
    for property in &kind.properties {
        match &property.default {
            Some(value) => out.push_str(&yaml_line(&property.key, value, "\n")),
            None => out.push_str(&empty_line(&property.key, property.value_kind(), "\n")),
        }
    }
    out.push_str("---\n");
    out.push_str(body);
    if !body.ends_with('\n') {
        out.push('\n');
    }
    out
}

/// The tiny namespaced block: only what plain frontmatter cannot say. The
/// name is the plain `type:` key, the folder is the plural, the base is
/// derived beside it, so none of those belong here; the file name pattern is
/// written only when it is more than the title.
pub fn definition_yaml(kind: &ObjectType) -> String {
    let mut out = String::from("frostflake:\n");
    out.push_str(&format!("  plural: {}\n", yaml_scalar(&kind.plural)));
    out.push_str(&format!("  icon: {}\n", yaml_scalar(&kind.icon)));
    if let Some(color) = &kind.color {
        out.push_str(&format!("  color: {}\n", yaml_scalar(color)));
    }
    if let Some(pattern) = own_file_name(kind) {
        out.push_str(&format!("  file_name: {}\n", yaml_scalar(pattern)));
    }
    for section in SECTIONS {
        let entries: Vec<(&str, String)> = kind
            .properties
            .iter()
            .filter_map(|property| {
                section_value(section, property).map(|value| (property.key.as_str(), value))
            })
            .collect();
        if entries.is_empty() {
            continue;
        }
        out.push_str(&format!("  {section}:\n"));
        for (key, value) in entries {
            out.push_str(&format!("    {}: {value}\n", yaml_key(key)));
        }
    }
    out
}

/// Until 30 December 2026 the app wrote this into every vault's Meeting
/// template, so a meeting was called otherwise than it was named. Nobody chose
/// it there, so it counts as none. Who does choose it for meetings gets
/// [`CHOSEN_MEETING_NAME`] written, which means the same.
const OLD_MEETING_NAME: &str = "{{date}} {{title}}";
const CHOSEN_MEETING_NAME: &str = "{{ date }} {{title}}";

/// The type's file name pattern when it is more than the title.
fn own_file_name(kind: &ObjectType) -> Option<&str> {
    let pattern = kind.file_name.trim();
    if kind.name == "Meeting" && pattern == OLD_MEETING_NAME {
        return Some(CHOSEN_MEETING_NAME);
    }
    (!pattern.is_empty() && pattern != default_file_name()).then_some(pattern)
}

/// The maps of the `frostflake:` block that describe single properties.
pub(crate) const SECTIONS: [&str; 6] = ["links", "kinds", "many", "choices", "stars", "auto"];

/// What `property` says in one of the [`SECTIONS`], as inline YAML.
pub(crate) fn section_value(section: &str, property: &Property) -> Option<String> {
    match section {
        "links" if property.kind == PropertyKind::Link => {
            property.target.as_deref().map(yaml_scalar)
        }
        // A link to any note has no target to name.
        "kinds" => {
            let any = property.kind == PropertyKind::Link && property.target.is_none();
            (any || property.own && property.kind != PropertyKind::Link)
                .then(|| property.kind.as_str().into())
        }
        "many" => (property.many && property.kind == PropertyKind::Link).then(|| "true".into()),
        "choices" => property.choices.as_ref().map(|choices| {
            let items: Vec<String> = choices.iter().map(|choice| flow_scalar(choice)).collect();
            format!("[{}]", items.join(", "))
        }),
        "stars" => property.stars.map(|stars| stars.to_string()),
        "auto" => (property.auto && property.kind == PropertyKind::Date).then(|| "true".into()),
        _ => None,
    }
}

/// A scalar inside `[...]`, where a comma would end it.
fn flow_scalar(text: &str) -> String {
    if text.contains([',', ':', '\'']) {
        return serde_json::to_string(text).expect("a string serializes");
    }
    yaml_scalar(text)
}

/// The base path a type gets when it declares none: beside its folder.
pub fn derived_base(kind: &ObjectType) -> String {
    if kind.folder.contains("{{") || kind.folder.is_empty() {
        format!("{}.base", kind.name)
    } else {
        format!("{}/{}.base", kind.folder.trim_end_matches('/'), kind.name)
    }
}

/// Where a note's frontmatter starts and ends, and its lines, as the whole
/// app reads them.
fn frontmatter_block(source: &str) -> Option<(usize, usize, &str)> {
    let block = pkm_syntax::front::block(source)?;
    Some((block.start, block.end(), &source[block.body.clone()]))
}

/// Whether the first line opens frontmatter, closed or not.
fn opens_frontmatter(source: &str) -> bool {
    let text = source.strip_prefix('\u{feff}').unwrap_or(source);
    text.split_once('\n')
        .is_some_and(|(line, _)| line.trim_end() == "---")
}

/// The line that closes a note's frontmatter, without its ending.
fn closing_mark(source: &str) -> &str {
    pkm_syntax::front::block(source).map_or("---", |block| source[block.close].trim_end())
}

/// The ending of the first line.
fn first_eol(source: &str) -> &'static str {
    match source.split_once('\n') {
        Some((line, _)) if line.ends_with('\r') => "\r\n",
        _ => "\n",
    }
}

/// Where a part of `source` starts in it.
fn offset_in(source: &str, part: &str) -> usize {
    part.as_ptr() as usize - source.as_ptr() as usize
}

fn split_frontmatter(source: &str) -> Option<(String, String, String)> {
    let (start, end, inner) = frontmatter_block(source)?;
    Some((
        source[..start].to_owned(),
        source[end..].to_owned(),
        inner.to_owned(),
    ))
}

fn eol_of(frontmatter: &str) -> &'static str {
    if frontmatter.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}

/// The frontmatter with `day: {{date}}` read as the text it is; YAML alone
/// reads the braces as two nested maps, and the property would be lost.
fn quoted_variables(inner: &str) -> std::borrow::Cow<'_, str> {
    if !inner.contains("{{") {
        return std::borrow::Cow::Borrowed(inner);
    }
    let mut out = String::with_capacity(inner.len());
    for (start, end) in line_spans(inner) {
        let line = &inner[start..end];
        match variable_line(line) {
            Some((key, text)) => out.push_str(&format!(
                "{}: {}\n",
                yaml_key(key),
                serde_json::to_string(&text).expect("a string serializes")
            )),
            None => out.push_str(line),
        }
    }
    std::borrow::Cow::Owned(out)
}

/// Reads a template's definition. Plain frontmatter is the source of truth:
/// `type:` names the type and every other plain key is a property (a preset
/// carries its value, a variable an empty one). The `frostflake:` block only
/// supplies plural, icon and link targets; name, folder, base, file name and
/// property kinds are derived from the name and the vault-wide registry.
pub fn definition_of(source: &str) -> Option<Definition> {
    let (_, _, inner) = split_frontmatter(source)?;
    let documents = yaml_rust2::YamlLoader::load_from_str(&quoted_variables(&inner)).ok()?;
    let root = documents.first()?.as_hash()?;
    let type_name = root
        .get(&yaml_rust2::Yaml::String("type".into()))
        .and_then(yaml_rust2::Yaml::as_str)
        .unwrap_or_default()
        .to_owned();
    if type_name.is_empty() || is_extra_template(root) {
        return None;
    }
    let block = root
        .get(&yaml_rust2::Yaml::String("frostflake".into()))
        .and_then(yaml_rust2::Yaml::as_hash);
    Some(compact_definition(root, block, type_name))
}

fn is_extra_template(root: &yaml_rust2::yaml::Hash) -> bool {
    root.get(&yaml_rust2::Yaml::String("frostflake".into()))
        .is_some_and(|block| block["template"].as_bool() == Some(true))
}

/// The type a further template belongs to: a note in the templates folder
/// with `type: <name>` and `frostflake: {template: true}`.
pub fn template_of(source: &str) -> Option<String> {
    let (_, _, inner) = split_frontmatter(source)?;
    let documents = yaml_rust2::YamlLoader::load_from_str(&inner).ok()?;
    let root = documents.first()?.as_hash()?;
    let name = root
        .get(&yaml_rust2::Yaml::String("type".into()))?
        .as_str()?;
    (is_extra_template(root) && !name.is_empty()).then(|| name.to_owned())
}

/// The file name of a further template, or `None` when nothing usable is left.
pub fn template_file_name(name: &str) -> Option<String> {
    let name = file_name_part(name.trim());
    name.chars()
        .any(char::is_alphanumeric)
        .then(|| format!("{name}.md"))
}

/// A further template made from the type's own: the same properties, prefilled
/// values and text, marked so it is never read as a second definition.
pub fn extra_template(definition: &str) -> Result<String, &'static str> {
    let bare = block::without(definition)?;
    let marked = block::set(&bare, None, "template", Some("true"))?;
    template_of(&marked).ok_or("invalid_frontmatter")?;
    Ok(marked)
}

/// Whether a further template says new objects start from it
/// (`frostflake: {template: true, default: true}`). The mark lives in the
/// template, so it follows a rename and goes with the file.
pub fn is_default_template(source: &str) -> bool {
    template_of(source).is_some()
        && split_frontmatter(source)
            .and_then(|(_, _, inner)| yaml_rust2::YamlLoader::load_from_str(&inner).ok())
            .and_then(|documents| documents.into_iter().next())
            .is_some_and(|root| root["frostflake"]["default"].as_bool() == Some(true))
}

/// A further template with the mark set or taken away; every other byte stays.
pub fn mark_default_template(source: &str, default: bool) -> Result<String, &'static str> {
    if !default && !is_default_template(source) {
        return Ok(source.to_owned());
    }
    let marked = block::set(source, None, "default", default.then_some("true"))?;
    if template_of(&marked) != template_of(source) || is_default_template(&marked) != default {
        return Err("unsupported_frontmatter_layout");
    }
    Ok(marked)
}

/// The further templates of a type and which one is its default, from the
/// notes in the templates folder. Should two claim it, the first path wins.
pub fn further_templates<'a>(
    notes: impl IntoIterator<Item = (&'a str, &'a str)>,
    type_name: &str,
) -> (Vec<String>, Option<String>) {
    let mut own: Vec<(&str, bool)> = notes
        .into_iter()
        .filter(|(_, source)| template_of(source).as_deref() == Some(type_name))
        .map(|(path, source)| (path, is_default_template(source)))
        .collect();
    own.sort_unstable();
    let default = own.iter().find(|(_, default)| *default);
    let default = default.map(|(path, _)| (*path).to_owned());
    (
        own.iter().map(|(path, _)| (*path).to_owned()).collect(),
        default,
    )
}

/// `held_on: {{date}}`: a template that puts the day in. YAML reads the braces
/// as a map in a map.
fn fills_in_a_date(value: &yaml_rust2::Yaml) -> bool {
    let only = |value: &yaml_rust2::Yaml| {
        let map = value.as_hash()?;
        (map.len() == 1).then(|| map.front().map(|(key, _)| key.clone()))?
    };
    only(value)
        .and_then(|inner| only(&inner))
        .is_some_and(|name| matches!(name.as_str(), Some("date" | "datetime")))
}

/// The properties of a compact definition come from plain frontmatter. A
/// preset is the plain value; an empty value is a variable. Only link targets
/// need the namespace, because a plain value cannot name a target type.
fn compact_definition(
    root: &yaml_rust2::yaml::Hash,
    block: Option<&yaml_rust2::yaml::Hash>,
    name: String,
) -> Definition {
    let get = |key: &str| block.and_then(|block| block.get(&yaml_rust2::Yaml::String(key.into())));
    let text = |key: &str| get(key).and_then(|value| value.as_str()).map(str::to_owned);
    let mut properties = Vec::new();
    for (key, value) in root {
        let Some(key) = key.as_str() else { continue };
        if key == "type"
            || key == "frostflake"
            || !valid_property_key(key)
            || VARIABLES.contains(&key)
            || (matches!(value, yaml_rust2::Yaml::Hash(_)) && !fills_in_a_date(value))
        {
            continue;
        }
        let (kind, preset) = if fills_in_a_date(value) {
            (PropertyKind::Date, None)
        } else {
            preset_of(value)
        };
        properties.push(DefinitionProperty {
            key: key.to_owned(),
            kind,
            target: None,
            preset,
            choices: None,
            stars: None,
            auto: false,
            many: false,
            own: false,
        });
    }
    if let Some(links) = get("links").and_then(|value| value.as_hash()) {
        for (key, target) in links {
            let (Some(key), Some(target)) = (key.as_str(), target.as_str()) else {
                continue;
            };
            if !valid_property_key(key) {
                continue;
            }
            if let Some(property) = properties.iter_mut().find(|property| property.key == key) {
                property.kind = PropertyKind::Link;
                property.target = Some(target.to_owned());
            } else {
                properties.push(DefinitionProperty {
                    key: key.to_owned(),
                    kind: PropertyKind::Link,
                    target: Some(target.to_owned()),
                    preset: None,
                    choices: None,
                    stars: None,
                    auto: false,
                    many: false,
                    own: false,
                });
            }
        }
    }
    // An app that does not know this section reads the property as text.
    let hints = |section: &str| {
        get(section)
            .and_then(|value| value.as_hash())
            .into_iter()
            .flatten()
            .filter_map(|(key, value)| Some((key.as_str()?.to_owned(), value)))
    };
    for (key, value) in hints("kinds") {
        let Some(kind) = value.as_str().and_then(PropertyKind::named) else {
            continue;
        };
        if let Some(property) = properties.iter_mut().find(|property| property.key == key)
            && property.target.is_none()
        {
            property.kind = kind;
            property.own = kind != PropertyKind::Link;
        }
    }
    for (key, value) in hints("many") {
        if value.as_bool() == Some(true)
            && let Some(property) = properties.iter_mut().find(|property| property.key == key)
        {
            property.many = property.kind == PropertyKind::Link;
        }
    }
    for (key, value) in hints("choices") {
        let (Some(property), Some(items)) = (
            properties.iter_mut().find(|property| property.key == key),
            value.as_vec(),
        ) else {
            continue;
        };
        let choices: Vec<String> = items
            .iter()
            .map(|item| json_text(&yaml_to_json(item)))
            .collect();
        if valid_hints(PropertyKind::Text, Some(&choices), None)
            && property.kind != PropertyKind::Link
        {
            property.choices = Some(choices);
        }
    }
    for (key, value) in hints("stars") {
        let stars = value.as_i64().and_then(|stars| u8::try_from(stars).ok());
        if let Some(property) = properties.iter_mut().find(|property| property.key == key)
            && property.kind != PropertyKind::Link
            && valid_hints(PropertyKind::Number, None, stars)
        {
            property.stars = stars;
            property.kind = PropertyKind::Number;
        }
    }
    for (key, value) in hints("auto") {
        if value.as_bool() != Some(true) || !dates::DATES.contains(&&*key) {
            continue;
        }
        // The value is the app's to write, so a template's own value (often
        // `{{date}}`, which is no YAML text) is not a preset.
        match properties.iter_mut().find(|property| property.key == key) {
            Some(property) if property.kind == PropertyKind::Link => {}
            Some(property) => {
                property.auto = true;
                property.kind = PropertyKind::Date;
                property.preset = None;
            }
            None => properties.push(DefinitionProperty {
                key,
                kind: PropertyKind::Date,
                target: None,
                preset: None,
                choices: None,
                stars: None,
                auto: true,
                many: false,
                own: false,
            }),
        }
    }
    // A value written for another kind is no start for a new object.
    for property in &mut properties {
        if (property.own || property.kind == PropertyKind::Link)
            && property.preset.as_ref().is_some_and(|preset| {
                !check_default(
                    value_kind(property.kind, property.many),
                    &yaml_to_json(preset),
                )
            })
        {
            property.preset = None;
        }
    }
    let is_meeting = name == "Meeting";
    Definition {
        name,
        plural: text("plural").unwrap_or_default(),
        icon: text("icon"),
        // One typed by hand that is no colour name is as good as none.
        color: text("color").filter(|color| valid_color(color)),
        folder: None,
        base: None,
        // One typed by hand that names no file is as good as none.
        file_name: text("file_name").filter(|pattern| {
            valid_file_name_pattern(pattern) && !(is_meeting && pattern == OLD_MEETING_NAME)
        }),
        properties,
    }
}

/// The kind a preset's own value implies, and the value to pre-fill. Empty
/// values are variables: their kind is deliberately left open for the vault
/// registry (or inference from other notes) to supply.
fn preset_of(value: &yaml_rust2::Yaml) -> (PropertyKind, Option<yaml_rust2::Yaml>) {
    match value {
        yaml_rust2::Yaml::Null => (PropertyKind::Text, None),
        yaml_rust2::Yaml::Boolean(_) => (PropertyKind::Checkbox, Some(value.clone())),
        yaml_rust2::Yaml::Integer(_) | yaml_rust2::Yaml::Real(_) => {
            (PropertyKind::Number, Some(value.clone()))
        }
        yaml_rust2::Yaml::Array(items) if items.is_empty() => (PropertyKind::List, None),
        yaml_rust2::Yaml::Array(_) => (PropertyKind::List, Some(value.clone())),
        yaml_rust2::Yaml::String(text) if text.is_empty() => (PropertyKind::Text, None),
        yaml_rust2::Yaml::String(text) if is_iso_date(text) => {
            (PropertyKind::Date, Some(value.clone()))
        }
        // `{{date}}` alone fills in a day.
        yaml_rust2::Yaml::String(text)
            if text.contains("{{")
                && check_default(PropertyKind::Date, &Json::String(text.clone())) =>
        {
            (PropertyKind::Date, Some(value.clone()))
        }
        yaml_rust2::Yaml::String(_) => (PropertyKind::Text, Some(value.clone())),
        _ => (PropertyKind::Text, None),
    }
}

/// The definition inside a template's frontmatter.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Definition {
    pub name: String,
    pub plural: String,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub folder: Option<String>,
    pub base: Option<String>,
    pub file_name: Option<String>,
    pub properties: Vec<DefinitionProperty>,
}

/// One property of a template definition.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DefinitionProperty {
    pub key: String,
    pub kind: PropertyKind,
    pub target: Option<String>,
    pub preset: Option<yaml_rust2::Yaml>,
    pub choices: Option<Vec<String>>,
    pub stars: Option<u8>,
    pub auto: bool,
    pub many: bool,
    /// The type says the kind itself, whatever the vault says.
    pub own: bool,
}

impl Definition {
    /// The definition as a type, completing derivations from the name and
    /// the template path it was read from.
    pub fn into_type(
        self,
        template_path: &str,
        all_types: &[String],
    ) -> Result<ObjectType, String> {
        let _ = all_types;
        let plural = if self.plural.is_empty() {
            plural_of(&self.name)
        } else {
            self.plural
        };
        let folder = self
            .folder
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| plural.clone());
        let name = self.name.clone();
        let mut kind = ObjectType {
            name: name.clone(),
            icon: self.icon.unwrap_or_else(|| "file".into()),
            color: self.color,
            plural,
            folder,
            file_name: self.file_name.unwrap_or_else(|| "{{title}}".into()),
            template: template_path.to_owned(),
            base: String::new(),
            properties: self
                .properties
                .iter()
                .map(|property| Property {
                    key: property.key.clone(),
                    kind: property.kind,
                    target: property.target.clone(),
                    default: property.preset.as_ref().map(yaml_to_json),
                    choices: property.choices.clone(),
                    stars: property.stars,
                    auto: property.auto,
                    many: property.many,
                    own: property.own,
                })
                .collect(),
            view: BaseView::default(),
            template_body: None,
            ..Default::default()
        };
        kind.base = match self.base.filter(|value| !value.is_empty()) {
            Some(base) => base,
            None => derived_base(&kind),
        };
        Ok(kind)
    }
}

fn yaml_to_json(value: &yaml_rust2::Yaml) -> Json {
    match value {
        yaml_rust2::Yaml::Real(text) => text
            .parse::<f64>()
            .ok()
            .and_then(serde_json::Number::from_f64)
            .map_or(Json::Null, Json::Number),
        yaml_rust2::Yaml::Integer(number) => Json::from(*number),
        yaml_rust2::Yaml::String(text) => Json::String(text.clone()),
        yaml_rust2::Yaml::Boolean(flag) => Json::Bool(*flag),
        yaml_rust2::Yaml::Array(items) => Json::Array(items.iter().map(yaml_to_json).collect()),
        _ => Json::Null,
    }
}

/// Whether `source` carries a `frostflake:` definition block.
pub fn has_definition(source: &str) -> bool {
    definition_of(source).is_some_and(|definition| !definition.name.is_empty())
}

/// Every template definition among `(path, source)` pairs, as types.
pub fn definitions_from_templates(templates: &[(String, String)]) -> Vec<ObjectType> {
    let mut out = Vec::new();
    for (path, source) in templates {
        if let Some(definition) = definition_of(source)
            && let Ok(kind) = definition.into_type(path, &[])
        {
            out.push(kind);
        }
    }
    out
}

/// Brings `current` in step with `next`: adds new property lines, renames
/// followed keys (values stay), and — only when `current` is still exactly
/// the text `before` generates — removes lines of deleted properties.
/// Every other byte of a hand-edited template is preserved.
pub fn sync_template(current: &str, before: &ObjectType, next: &ObjectType) -> String {
    // Always take the line-preserving path. With plain frontmatter as the
    // definition, a hand-filled value is indistinguishable from a preset by
    // reading alone, so a whole-file regeneration would silently erase it.
    let Some((head, body, inner)) = split_frontmatter(current) else {
        return current.to_owned();
    };
    let eol = eol_of(&inner);
    let renamed_to: std::collections::BTreeMap<&str, &str> = next
        .properties
        .iter()
        .zip(before.properties.iter())
        .filter_map(|(next_property, before_property)| {
            if next_property.key != before_property.key
                && !next
                    .properties
                    .iter()
                    .any(|property| property.key == before_property.key)
                && !before
                    .properties
                    .iter()
                    .any(|property| property.key == next_property.key)
            {
                Some((before_property.key.as_str(), next_property.key.as_str()))
            } else {
                None
            }
        })
        .collect();
    let mut out = String::new();
    out.push_str(&head);
    out.push_str("---");
    out.push_str(eol);
    out.push_str("type: ");
    out.push_str(&yaml_scalar(&next.name));
    out.push_str(eol);
    // The block keeps its own lines, comments and unknown fields; only what
    // the change says is set below.
    let mut in_block = false;
    for (start, end) in line_spans(&inner) {
        let content = inner[start..end].trim_end_matches(['\r', '\n']);
        in_block =
            is_key_line(content, "frostflake") || (in_block && content.starts_with([' ', '\t']));
        if in_block {
            out.push_str(content);
            out.push_str(eol);
        }
    }
    let mut kept_keys: BTreeSet<String> = BTreeSet::new();
    kept_keys.insert("type".into());
    let mut in_definition = false;
    let mut property_lines: Vec<String> = Vec::new();
    for (start, end) in line_spans(&inner) {
        let line = &inner[start..end];
        let content = line.trim_end_matches(['\r', '\n']);
        if is_key_line(content, "frostflake") {
            in_definition = true;
            continue;
        }
        if in_definition && (content.starts_with(' ') || content.starts_with('\t')) {
            continue;
        }
        in_definition = false;
        if is_key_line(content, "type") {
            continue;
        }
        if let Some((key, rest)) = top_level_key(content) {
            if let Some(new_key) = renamed_to.get(key.as_str()) {
                property_lines.push(format!("{}{}", yaml_key(new_key), rest));
                kept_keys.insert((*new_key).to_owned());
                continue;
            }
            property_lines.push(content.to_owned());
            kept_keys.insert(key);
            continue;
        }
        property_lines.push(content.to_owned());
    }
    for line in &property_lines {
        out.push_str(line);
        out.push_str(eol);
    }
    for property in &next.properties {
        if kept_keys.contains(&property.key) {
            continue;
        }
        let line = match &property.default {
            Some(value) => yaml_line(&property.key, value, eol),
            None => empty_line(&property.key, property.value_kind(), eol),
        };
        out.push_str(line.trim_end_matches(['\r', '\n']));
        out.push_str(eol);
        kept_keys.insert(property.key.clone());
    }
    out.push_str(closing_mark(current));
    out.push_str(eol);
    out.push_str(&body);
    sync_block(&out, next, before).unwrap_or(out)
}

/// The template with its `frostflake:` block saying what `next` says. A
/// layout that cannot be edited line by line is left as it is.
fn sync_block(
    source: &str,
    next: &ObjectType,
    before: &ObjectType,
) -> Result<String, &'static str> {
    let mut text = block::set(source, None, "plural", Some(&yaml_scalar(&next.plural)))?;
    text = block::set(&text, None, "icon", Some(&yaml_scalar(&next.icon)))?;
    if next.color != before.color {
        let color = next.color.as_deref().map(yaml_scalar);
        text = block::set(&text, None, "color", color.as_deref())?;
    }
    let pattern = own_file_name(next);
    if pattern != own_file_name(before) {
        text = block::set(
            &text,
            None,
            "file_name",
            pattern.map(yaml_scalar).as_deref(),
        )?;
    }
    for section in SECTIONS {
        for property in &before.properties {
            if !next.properties.iter().any(|kept| kept.key == property.key) {
                text = block::set(&text, Some(section), &property.key, None)?;
            }
        }
        for property in &next.properties {
            let value = section_value(section, property);
            text = block::set(&text, Some(section), &property.key, value.as_deref())?;
        }
    }
    Ok(text)
}

fn top_level_key(content: &str) -> Option<(String, String)> {
    if content.starts_with([' ', '\t', '#', '-']) {
        return None;
    }
    let colon = content.find(':')?;
    let key = content[..colon].trim().trim_matches(['"', '\'']).to_owned();
    if key.is_empty() {
        return None;
    }
    Some((key, content[colon..].to_owned()))
}

const NOTE_TEMPLATE: &str = "\
---
type: Note
frostflake:
  plural: Notes
  icon: file
  auto:
    created: true
    updated: true
tags: []
created:
updated:
---
# {{title}}

";

const PERSON_TEMPLATE: &str = "\
---
type: Person
frostflake:
  plural: People
  icon: user
  auto:
    created: true
    updated: true
organization:
roles: []
email:
phone:
birthday:
photo:
created:
updated:
---
# {{title}}

## Notes

";

const PROJECT_TEMPLATE: &str = "\
---
type: Project
frostflake:
  plural: Projects
  icon: project
  links:
    lead: Person
  choices:
    status: [Todo, In progress, On hold, Done]
  auto:
    created: true
    updated: true
status: Todo
due:
lead:
created:
updated:
---
# {{title}}

## Goal

## Tasks

";

const MEETING_TEMPLATE: &str = "\
---
type: Meeting
frostflake:
  plural: Meetings
  icon: people
  links:
    attendees: Person
  many:
    attendees: true
  auto:
    created: true
    updated: true
held_on: {{date}}
attendees: []
location:
created:
updated:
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
frostflake:
  plural: Books
  icon: book
  links:
    author: Person
  choices:
    status: [To read, Reading, Read]
  stars:
    rating: 5
  auto:
    created: true
    updated: true
cover:
author:
status: To read
rating:
finished:
created:
updated:
---
# {{title}}

## Summary

## Notes

";

const IDEA_TEMPLATE: &str = "\
---
type: Idea
frostflake:
  plural: Ideas
  icon: lightbulb
  choices:
    status: [New, Exploring, Done]
  auto:
    created: true
    updated: true
status: New
tags: []
created:
updated:
---
# {{title}}

## What it is

## Why it matters

";

const TASK_TEMPLATE: &str = "\
---
type: Task
frostflake:
  plural: Tasks
  icon: tasks
  links:
    project: Project
  choices:
    status: [Todo, In progress, Done, Cancelled]
    priority: [high, medium, low]
  auto:
    created: true
    updated: true
status: Todo
due:
priority:
project:
created:
updated:
---
# {{title}}

";
