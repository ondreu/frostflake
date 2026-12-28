//! What belongs to the Inbox and what is a daily note, by the user's own
//! rule: a folder, a property with a value, a tag, or several of them (all,
//! or any). One definition for the desktop, the web, the phone's capture
//! queue and MCP.
//!
//! The rules are the vault's, in [`RULES_PATH`]. A vault without that file
//! behaves as it always did. Pure: hosts read the file and the notes, ask
//! here, and write through their own revision-checked paths. A rule only
//! reads notes and shapes new ones; nothing here changes a note that exists.

mod api;
mod daily;
mod inbox;

pub use api::{Change, Trial, call, tasks_with_filter};
pub use daily::{
    DailyPlace, DailyRule, daily_day, daily_settings, is_daily, plan_saved, stamp_daily,
};
pub use inbox::{
    CapturePlan, Done, DoneTo, InboxEntry, InboxGroup, InboxRules, NewCapture, SetProperty,
    capture, group, inbox_source,
};

use pkm_retrieval::metadata::{self, TagMatch};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// The vault's own rules file.
pub const RULES_PATH: &str = ".frostflake/rules.json";
/// Matching paths a preview lists at most; the counts are complete.
pub const PREVIEW_PATHS: usize = 200;

/// A refusal: a stable code and a sentence the settings page can show.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RuleError {
    pub code: &'static str,
    pub message: String,
}

impl RuleError {
    pub(crate) fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for RuleError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for RuleError {}

/// Whether a note must meet every condition or one of them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Match {
    #[default]
    All,
    Any,
}

/// One thing a note can have.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(try_from = "RawCondition", into = "RawCondition")]
pub enum Condition {
    /// The note is in this folder or below it; "" is the whole vault.
    Folder(String),
    /// The property has this value; without one, any value that is not empty.
    Property(String, Option<String>),
    /// The note carries this tag or one below it.
    Tag(String),
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RawCondition {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    folder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    property: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tag: Option<String>,
}

impl TryFrom<RawCondition> for Condition {
    type Error = &'static str;

    fn try_from(raw: RawCondition) -> Result<Self, Self::Error> {
        match raw {
            RawCondition {
                folder: Some(folder),
                property: None,
                value: None,
                tag: None,
            } => Ok(Self::Folder(clean_folder(&folder))),
            RawCondition {
                folder: None,
                property: Some(property),
                value,
                tag: None,
            } => Ok(Self::Property(
                property.trim().to_owned(),
                value
                    .map(|value| value.trim().to_owned())
                    .filter(|value| !value.is_empty()),
            )),
            RawCondition {
                folder: None,
                property: None,
                value: None,
                tag: Some(tag),
            } => Ok(Self::Tag(
                tag.trim().trim_start_matches('#').trim().to_owned(),
            )),
            _ => Err("a condition is one of folder, property (with an optional value), or tag"),
        }
    }
}

impl From<Condition> for RawCondition {
    fn from(condition: Condition) -> Self {
        let mut raw = Self::default();
        match condition {
            Condition::Folder(folder) => raw.folder = Some(folder),
            Condition::Property(property, value) => {
                raw.property = Some(property);
                raw.value = value;
            }
            Condition::Tag(tag) => raw.tag = Some(tag),
        }
        raw
    }
}

/// A folder as a vault path: forward slashes, no empty or dot segments.
pub(crate) fn clean_folder(folder: &str) -> String {
    folder
        .replace('\\', "/")
        .split('/')
        .map(str::trim)
        .filter(|part| !part.is_empty() && *part != "." && *part != "..")
        .collect::<Vec<_>>()
        .join("/")
}

pub(crate) fn in_folder(path: &str, folder: &str) -> bool {
    folder.is_empty()
        || path
            .strip_prefix(folder)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// The user's rule: conditions, and how many of them a note must meet.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    #[serde(rename = "match", default)]
    pub matching: Match,
    pub conditions: Vec<Condition>,
    /// With `any`: the condition new notes get.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub new: usize,
}

fn is_zero(value: &usize) -> bool {
    *value == 0
}

/// A note as the rules read it.
pub struct NoteFacts<'a> {
    pub path: &'a str,
    source: &'a str,
    fields: Map<String, Value>,
    /// Known already; else they are read from the source.
    tags: Option<&'a [String]>,
}

impl<'a> NoteFacts<'a> {
    pub fn new(path: &'a str, source: &'a str) -> Self {
        let fields = match metadata::frontmatter(source).and_then(|block| block.value) {
            Some(Value::Object(fields)) => fields,
            _ => Map::new(),
        };
        Self {
            path,
            source,
            fields,
            tags: None,
        }
    }

    /// Of a note whose text is not at hand: enough to say whether it meets a
    /// rule.
    pub fn known(path: &'a str, fields: Map<String, Value>, tags: &'a [String]) -> Self {
        Self {
            path,
            source: "",
            fields,
            tags: Some(tags),
        }
    }

    /// A property as text; "" when it is missing or not one plain value.
    pub fn text(&self, key: &str) -> String {
        self.fields.get(key).map(scalar).unwrap_or_default()
    }

    fn has(&self, key: &str, wanted: Option<&str>) -> bool {
        let one = |value: &Value| {
            let text = scalar(value);
            match wanted {
                Some(wanted) => text.to_lowercase() == wanted.to_lowercase(),
                None => !text.is_empty(),
            }
        };
        match self.fields.get(key) {
            Some(Value::Array(items)) => items.iter().any(one),
            Some(value) => one(value),
            None => false,
        }
    }

    fn meets(&self, condition: &Condition) -> bool {
        match condition {
            Condition::Folder(folder) => in_folder(self.path, folder),
            Condition::Property(key, value) => self.has(key, value.as_deref()),
            Condition::Tag(tag) => {
                let wanted = metadata::normalize_tag(tag);
                let fits =
                    |tag: &String| metadata::tag_matches(tag, &wanted, TagMatch::Descendants);
                match self.tags {
                    Some(tags) => tags.iter().any(fits),
                    None => metadata::tags(self.source).iter().any(fits),
                }
            }
        }
    }
}

pub(crate) fn scalar(value: &Value) -> String {
    match value {
        Value::String(text) => text.trim().to_owned(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number.to_string(),
        _ => String::new(),
    }
}

/// A value typed on the settings page, as a property holds it.
pub(crate) fn typed(text: &str) -> Value {
    match text.trim() {
        "true" => Value::Bool(true),
        "false" => Value::Bool(false),
        other => match serde_json::from_str::<serde_json::Number>(other) {
            // Only a number that is written back the same: not 007 or 1e3.
            Ok(number) if number.to_string() == other => Value::Number(number),
            _ => Value::String(other.to_owned()),
        },
    }
}

impl Rule {
    pub fn matches(&self, note: &NoteFacts<'_>) -> bool {
        let mut each = self
            .conditions
            .iter()
            .map(|condition| note.meets(condition));
        match self.matching {
            Match::All => !self.conditions.is_empty() && each.all(|met| met),
            Match::Any => each.any(|met| met),
        }
    }

    /// Whether the path alone decides, so no note has to be read.
    pub fn only_folders(&self) -> bool {
        self.conditions
            .iter()
            .all(|condition| matches!(condition, Condition::Folder(_)))
    }

    /// What a new note gets: everything, or with `any` the one chosen.
    pub fn for_new(&self) -> Vec<&Condition> {
        match self.matching {
            Match::All => self.conditions.iter().collect(),
            Match::Any => self
                .conditions
                .get(self.new)
                .or_else(|| self.conditions.first())
                .into_iter()
                .collect(),
        }
    }

    /// The folder new notes go to, when the rule names one: the deepest of
    /// folders inside each other.
    pub fn new_folder(&self) -> Option<&str> {
        self.for_new()
            .into_iter()
            .filter_map(|condition| match condition {
                Condition::Folder(folder) => Some(folder.as_str()),
                _ => None,
            })
            .max_by_key(|folder| folder.len())
    }

    pub(crate) fn check(&self, whole_vault: bool) -> Result<(), RuleError> {
        if self.conditions.is_empty() {
            return Err(RuleError::new(
                "empty_rule",
                "Add at least one condition: a folder, a property or a tag.",
            ));
        }
        for condition in &self.conditions {
            match condition {
                Condition::Folder(folder) if folder.is_empty() && whole_vault => {}
                Condition::Folder(folder) => check_folder(folder)?,
                Condition::Property(key, _) => check_key(key)?,
                Condition::Tag(tag) => {
                    if metadata::normalize_tag(tag).is_empty()
                        || tag.contains(|c: char| c.is_whitespace() || "#[]{},\"'`".contains(c))
                    {
                        return Err(RuleError::new(
                            "invalid_tag",
                            if tag.is_empty() {
                                "Write the tag.".to_owned()
                            } else {
                                format!("“{tag}” cannot be a tag. Leave out spaces and signs.")
                            },
                        ));
                    }
                }
            }
        }
        Ok(())
    }

    /// Gives a new note what the rule asks for and it does not have yet.
    /// `any` is written where the rule accepts every value.
    pub(crate) fn stamp(&self, source: String, any: &str) -> Result<String, RuleError> {
        let mut set = Map::new();
        let mut tags: Vec<String> = Vec::new();
        {
            let note = NoteFacts::new("", &source);
            for condition in self.for_new() {
                match condition {
                    Condition::Property(key, value) if !note.meets(condition) => {
                        let value = typed(value.as_deref().unwrap_or(any));
                        set.insert(key.clone(), value);
                    }
                    Condition::Tag(tag) if !note.meets(condition) => tags.push(tag.clone()),
                    _ => {}
                }
            }
            if !tags.is_empty() {
                // Tags the note has stay as they are written.
                let mut all: Vec<Value> = match note.fields.get("tags") {
                    Some(Value::Array(items)) => items.clone(),
                    Some(Value::String(text)) => text
                        .split([',', ' '])
                        .filter(|tag| !tag.is_empty())
                        .map(|tag| Value::String(tag.to_owned()))
                        .collect(),
                    _ => Vec::new(),
                };
                all.extend(tags.into_iter().map(Value::String));
                set.insert("tags".into(), Value::Array(all));
            }
        }
        set_properties(source, &set)
    }
}

/// `source` with these properties; every other byte stays.
pub(crate) fn set_properties(
    mut source: String,
    set: &Map<String, Value>,
) -> Result<String, RuleError> {
    if set.is_empty() {
        return Ok(source);
    }
    let edit = metadata::edit_frontmatter(&source, set, &[]).map_err(|code| {
        RuleError::new(
            "invalid_frontmatter",
            format!("The new note's properties cannot be written ({code})."),
        )
    })?;
    if let Some(edit) = edit {
        source.replace_range(edit.start_byte..edit.end_byte, &edit.replacement);
    }
    Ok(source)
}

pub(crate) fn check_folder(folder: &str) -> Result<(), RuleError> {
    if folder.is_empty() {
        return Err(RuleError::new("invalid_folder", "Write the folder's name."));
    }
    if folder.split('/').any(|part| part.starts_with('.'))
        || pkm_core::portable::check_relative_path(&format!("{folder}/note.md")).is_err()
    {
        return Err(RuleError::new(
            "invalid_folder",
            format!("“{folder}” cannot be a folder in this vault."),
        ));
    }
    Ok(())
}

pub(crate) fn check_key(key: &str) -> Result<(), RuleError> {
    if key.is_empty() {
        return Err(RuleError::new(
            "invalid_property",
            "Write the property's name.",
        ));
    }
    if key.contains(['\r', '\n']) || matches!(key, "tags" | "tag" | "frostflake") {
        return Err(RuleError::new(
            "invalid_property",
            if key.starts_with("tag") {
                "Use a tag condition for tags.".to_owned()
            } else {
                format!("“{key}” cannot be used here.")
            },
        ));
    }
    Ok(())
}

/// The whole of the rules file.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct VaultRules {
    version: u32,
    #[serde(default, skip_serializing_if = "InboxRules::is_empty")]
    pub inbox: InboxRules,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub daily: Option<DailyRule>,
}

impl VaultRules {
    /// The rules in the file's text; none without a file.
    pub fn parse(text: Option<&str>) -> Result<Self, RuleError> {
        let Some(text) = text else {
            return Ok(Self {
                version: 1,
                ..Self::default()
            });
        };
        // Through a value, like the requests: one reader of the rules, not two.
        let rules: Self =
            serde_json::from_str::<serde_json::Value>(text.trim_start_matches('\u{feff}'))
                .and_then(serde_json::from_value)
                .map_err(|error| RuleError::new("invalid_rules", error.to_string()))?;
        if rules.version != 1 {
            return Err(RuleError::new(
                "invalid_rules",
                format!("version {} is not known to this app", rules.version),
            ));
        }
        Ok(rules)
    }

    /// The file's text, only when the rules can be followed: a note made by
    /// them is one they find. No listing shows the notes in the `templates`
    /// folder, so nothing may be put there.
    pub fn text(&self, objects: bool, templates: &str) -> Result<String, RuleError> {
        self.inbox.check(objects)?;
        if let Some(daily) = &self.daily {
            daily.check()?;
        }
        let rule = self.inbox.rule.as_ref().and_then(Rule::new_folder);
        let done = self.inbox.done.as_ref().and_then(Done::folder);
        let daily = self
            .daily
            .as_ref()
            .and_then(|daily| daily.rule.new_folder());
        for folder in rule.into_iter().chain(done.as_deref()).chain(daily) {
            // Some disks do not tell upper from lower case.
            if is_template(
                &format!("{}/", folder.to_lowercase()),
                &templates.to_lowercase(),
            ) {
                return Err(RuleError::new(
                    "templates_folder",
                    format!(
                        "“{folder}” belongs to your templates, and notes there are never listed. Choose another folder."
                    ),
                ));
            }
        }
        let mut text = serde_json::to_string_pretty(self).unwrap_or_default();
        text.push('\n');
        Ok(text)
    }
}

/// What a rule would find, counted note by note.
#[derive(Debug, Default, Serialize)]
pub struct Preview {
    /// Notes the rule finds.
    pub count: usize,
    /// Inbox: notes that match but are dealt with already.
    pub finished: usize,
    /// Daily: notes that match but have no day in their name.
    pub undated: usize,
    /// The first of the notes found.
    pub paths: Vec<String>,
}

impl Preview {
    pub(crate) fn found(&mut self, path: &str) {
        self.count += 1;
        if self.paths.len() < PREVIEW_PATHS {
            self.paths.push(path.to_owned());
        }
    }
}

/// Whether a note is one of the vault's templates, which no rule takes.
pub fn is_template(path: &str, templates: &str) -> bool {
    !templates.is_empty() && in_folder(path, templates)
}
