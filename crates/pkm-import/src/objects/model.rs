//! What a detection says and what a person can answer, as the app and MCP
//! exchange it.

use std::collections::BTreeMap;

use pkm_objects::PropertyKind;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// Why notes look like one kind of thing.
#[derive(
    Clone, Copy, Debug, Deserialize, Eq, Hash, JsonSchema, Ord, PartialEq, PartialOrd, Serialize,
)]
#[serde(rename_all = "snake_case")]
pub enum ReasonKind {
    /// The note says so (`type: book`).
    Property,
    /// `category: book`, or `up: [[Books]]`.
    Category,
    Folder,
    Tag,
    /// The file name (`2026-03-07 Meeting`, `@Ada`, `Dune (book)`).
    Name,
    /// Properties such notes tend to have.
    Properties,
    /// Other notes link to it in a role (`author: [[Ada]]`).
    Link,
    /// A list note (`Books`) links to it.
    List,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct Reason {
    pub kind: ReasonKind,
    /// The folder, tag, value, or property names the reason is about.
    pub value: String,
    pub notes: usize,
}

/// One property as the notes have it and as the type will declare it.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct PropertyMap {
    /// The key in the notes.
    pub from: String,
    /// The type's property; `null` leaves the key on the notes only.
    pub to: Option<String>,
    /// `text`, `number`, `date`, `checkbox`, `list` or `link`.
    pub kind: String,
    /// How many of the notes have it.
    pub notes: usize,
    /// The options, when the values are a short repeated set.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<String>,
}

/// One way to split a suggestion, such as by subfolder.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct Split {
    /// `folder`, `property` or `tag`.
    pub by: String,
    /// The property split on, when `by` is `property`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub property: Option<String>,
    pub parts: Vec<Part>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct Part {
    /// Names the part in [`From::part`].
    pub id: String,
    pub label: String,
    /// What the part would be called as a type of its own.
    pub name: String,
    pub plural: String,
    pub notes: usize,
}

/// A kind of thing found in the notes.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct Suggestion {
    pub id: String,
    pub name: String,
    pub plural: String,
    pub icon: String,
    /// Every object notebook has this type.
    pub built_in: bool,
    /// Whether it is part of the suggested plan; a weak one is only offered.
    pub recommended: bool,
    pub reasons: Vec<Reason>,
    /// Source paths of the notes that clearly are one.
    pub sure: Vec<String>,
    /// Notes that may be one. They stay plain notes unless included.
    pub unsure: Vec<String>,
    pub examples: Vec<String>,
    pub properties: Vec<PropertyMap>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub splits: Vec<Split>,
}

/// A note that could be two things at once, so it stays plain.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct Undecided {
    pub path: String,
    /// Ids of the suggestions it fits.
    pub could_be: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct Suggestions {
    pub types: Vec<Suggestion>,
    pub undecided: Vec<Undecided>,
    pub notes: usize,
    /// Notes that stay plain under the suggested plan.
    pub plain: usize,
}

/// Where the notes of a chosen type come from.
#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct From {
    /// A [`Suggestion::id`].
    pub suggestion: String,
    /// A [`Part::id`], for one part of it. A part wins over the whole.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part: Option<String>,
    /// Also take the notes that only may be one.
    #[serde(default)]
    pub include_unsure: bool,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PropertyChoice {
    pub from: String,
    /// The type's property name; `null` leaves the key on the notes only.
    pub to: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

/// A type the new notebook will have. Two entries with one name are one
/// type, so renaming a type to another's name merges them.
#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TypeChoice {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plural: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub from: Vec<From>,
    /// Changes to the suggested properties; what is not named is as suggested.
    #[serde(default)]
    pub properties: Vec<PropertyChoice>,
}

/// The person's answer. A suggestion no type takes is skipped: its notes
/// stay plain notes.
#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Choices {
    pub types: Vec<TypeChoice>,
    /// Single notes decided by hand: source path to type name, or `null`
    /// for a plain note.
    #[serde(default)]
    pub notes: BTreeMap<String, Option<String>>,
}

impl Suggestions {
    /// The plan as suggested: every recommended type, only sure notes.
    pub fn as_suggested(&self) -> Choices {
        Choices {
            types: self
                .types
                .iter()
                .filter(|kind| kind.recommended)
                .map(|kind| TypeChoice {
                    name: kind.name.clone(),
                    plural: Some(kind.plural.clone()),
                    icon: Some(kind.icon.clone()),
                    from: vec![From {
                        suggestion: kind.id.clone(),
                        ..From::default()
                    }],
                    properties: Vec::new(),
                })
                .collect(),
            notes: BTreeMap::new(),
        }
    }
}

/// One type of a plan, with its notes counted.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct PlannedType {
    pub name: String,
    pub plural: String,
    pub icon: String,
    pub notes: usize,
    pub properties: Vec<PropertyMap>,
}

/// Something the person should know, with the files it is about.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct Notice {
    /// `unreadable_properties`, `folder_queries`, `folder_views`,
    /// `property_kept`, `not_text`, `link_not_moved`.
    pub kind: String,
    pub paths: Vec<String>,
}

/// The object side of an import plan.
#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct ObjectsPlan {
    pub types: Vec<PlannedType>,
    pub plain_notes: usize,
    /// Files the import adds: types, views, File notes.
    pub added: usize,
    pub links_updated: usize,
    pub notices: Vec<Notice>,
    /// The table that lists every file and what changed in it.
    pub changes_path: String,
}

pub(crate) fn kind_word(kind: PropertyKind) -> String {
    kind.as_str().to_owned()
}

pub(crate) fn kind_from(word: &str) -> Option<PropertyKind> {
    serde_json::from_value(serde_json::Value::String(word.to_owned())).ok()
}
