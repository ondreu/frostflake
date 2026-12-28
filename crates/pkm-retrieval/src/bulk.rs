//! Changes to many objects at once: the dates the app keeps for an existing
//! notebook, splitting a type, merging two types, merging two objects, another
//! name or kind for a property, and the template a type starts from.
//! Pure: it takes the notebook's files and returns every edit, so the native
//! hosts and the browser preview and write the same bytes. What cannot be
//! done for every file is refused as a whole, with the file that is in the
//! way; nothing is left out silently.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use pkm_core::{Revision, trash};
use pkm_objects::{
    Definition, PropertyKind, dates,
    join::{self, Difference, Pick},
    notebook::NotebookKind,
    schema::{
        ByteSplice, SchemaChange, TypeChangeMode, difference, plan_base_schema_edit,
        plan_link_retarget, plan_schema_edit, plan_template_schema_edit, plan_type_frontmatter,
        property_kind_registry_word, set_property_type_text,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{link_update, links::LinkResolver, metadata};

/// The vault-wide registry of property kinds.
const PROPERTY_TYPES_PATH: &str = ".obsidian/types.json";

/// Which objects of a type a split takes.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "by", rename_all = "snake_case")]
pub enum Selection {
    Paths {
        paths: Vec<String>,
    },
    /// The tag or one below it (`#sf` also takes `#sf/space`).
    Tag {
        tag: String,
    },
    /// Objects whose property has the value, or a list with it. Without a
    /// value, those that have any.
    Property {
        key: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        value: Option<Value>,
    },
    /// The folder and those in it.
    Folder {
        folder: String,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum BulkChange {
    /// Gives existing types the dates the app keeps. Objects keep the values
    /// they have; the others stay empty.
    AddDates {
        types: Vec<String>,
        /// `created`, `updated`, or both.
        keys: Vec<String>,
    },
    /// Makes a new type with the same properties and gives it some objects.
    SplitType {
        from: String,
        name: String,
        plural: String,
        select: Selection,
    },
    /// Gives all objects of one type another type, and ends the first.
    MergeTypes {
        from: String,
        into: String,
        /// Property of `from` to property of `into`.
        #[serde(default)]
        mapping: BTreeMap<String, String>,
        /// Properties of `from` that `into` gets too, with their options.
        #[serde(default)]
        add: Vec<String>,
    },
    /// Joins the second object to the first and puts the second in the Trash.
    MergeObjects {
        keep: String,
        other: String,
        /// The value to keep for each property that differs.
        #[serde(default)]
        choices: BTreeMap<String, Pick>,
    },
    /// Gives a property another name in every note, template and saved view.
    RenameProperty { key: String, to: String },
    /// Makes a property another kind everywhere. Values that fit are written
    /// as the new kind; one that does not fit stays as it is and is named.
    ChangeKind {
        key: String,
        kind: PropertyKind,
        /// The type a link points at.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target: Option<String>,
    },
    /// The template new objects of a type start from; without one it is the
    /// type's own.
    DefaultTemplate {
        name: String,
        #[serde(default)]
        template: Option<String>,
    },
    /// One text for the property in the type's template and in the objects
    /// that have none, or still have the one the template had. No value takes
    /// it from them again. An object's own value always stays.
    FillProperty {
        name: String,
        key: String,
        #[serde(default)]
        value: Option<String>,
    },
}

/// The notebook as the plan reads it.
#[derive(Debug, Default, Deserialize)]
pub struct BulkVault {
    /// Notes outside hidden folders, templates included. Merging objects
    /// needs all of them; the changes to types only those with a type.
    pub notes: Vec<(String, String)>,
    /// The path of every file outside hidden folders.
    pub paths: Vec<String>,
    #[serde(default)]
    pub canvases: Vec<(String, String)>,
    #[serde(default)]
    pub bases: Vec<(String, String)>,
    /// The folder with the type templates.
    pub templates: String,
    /// The vault-wide property registry.
    pub registry: Option<String>,
    #[serde(default)]
    pub pinned: Option<String>,
    /// What lies in the Trash already.
    #[serde(default)]
    pub trash: Vec<String>,
    /// The time of the change, as notes hold it.
    pub now: String,
    #[serde(default)]
    pub now_ms: i64,
}

/// One file a change writes, against the bytes it was planned on.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct BulkFile {
    pub path: String,
    /// `None` when the file must not exist yet.
    pub expected_revision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub splice: Option<ByteSplice>,
    /// The whole text of a new file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    /// Where the file goes, with its splice applied if it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
}

/// Something the person should know before agreeing.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct BulkNotice {
    pub code: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct BulkPlan {
    pub id: String,
    pub files: Vec<BulkFile>,
    /// The objects that change: that get a date, another type, or are merged.
    pub objects: Vec<String>,
    /// The links that follow a merged object.
    pub links: usize,
    pub differences: Vec<Difference>,
    pub notices: Vec<BulkNotice>,
}

impl BulkPlan {
    /// Whether every difference has an answer.
    pub fn decided(&self) -> bool {
        self.differences.iter().all(|value| value.picked.is_some())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct BulkError {
    pub code: &'static str,
    /// The file, type or property in the way.
    pub at: Option<String>,
}

impl From<&'static str> for BulkError {
    fn from(code: &'static str) -> Self {
        Self { code, at: None }
    }
}

fn at(code: &'static str, at: &str) -> BulkError {
    BulkError {
        code,
        at: Some(at.to_owned()),
    }
}

struct Planner<'a> {
    vault: &'a BulkVault,
    /// Type definitions by the path of their template.
    types: Vec<(&'a str, Definition)>,
    texts: BTreeMap<&'a str, &'a str>,
    /// Where objects go, by their path now.
    moves: BTreeMap<String, String>,
    /// Texts whose links follow the moves.
    relinked: HashMap<&'a str, String>,
    /// What stands for a file in the plan's ID when its text holds the time
    /// of the change: the text without it.
    timeless: BTreeMap<String, String>,
    plan: BulkPlan,
}

/// Everything a plan reads, as text for its ID. Only the time is left out.
fn read_by(vault: &BulkVault) -> Result<Vec<u8>, serde_json::Error> {
    let texts = |files: &[(String, String)]| -> BTreeMap<String, String> {
        files
            .iter()
            .map(|(path, source)| (path.clone(), revision(source)))
            .collect()
    };
    let sorted = |paths: &[String]| paths.iter().cloned().collect::<BTreeSet<_>>();
    serde_json::to_vec(&(
        texts(&vault.notes),
        texts(&vault.canvases),
        texts(&vault.bases),
        sorted(&vault.paths),
        sorted(&vault.trash),
        &vault.templates,
        &vault.registry,
        &vault.pinned,
    ))
}

/// Whether a line of a view names the property.
fn names_property(line: &str, key: &str) -> bool {
    let part = |c: char| c.is_alphanumeric() || c == '_' || c == '-';
    line.match_indices(key)
        .any(|(at, _)| !line[..at].ends_with(part) && !line[at + key.len()..].starts_with(part))
}

/// Whether a template's value is filled in when an object is made.
fn is_variable(value: &Value, kind: PropertyKind) -> bool {
    let text = value.as_str().unwrap_or_default();
    match kind {
        PropertyKind::Date => text.starts_with("{{date") && text.ends_with("}}"),
        PropertyKind::Text | PropertyKind::Link => text.contains("{{"),
        _ => false,
    }
}

/// A value as another kind, or `None` when it would lose something.
fn as_kind(value: &Value, kind: PropertyKind) -> Option<Value> {
    let empty = match value {
        Value::Null => return Some(Value::Null),
        Value::String(text) => text.trim().is_empty(),
        Value::Array(items) => items.is_empty(),
        _ => false,
    };
    if empty {
        return Some(match kind {
            PropertyKind::List if value.is_array() => value.clone(),
            PropertyKind::Text | PropertyKind::Link if value.is_string() => value.clone(),
            _ => Value::Null,
        });
    }
    if let Value::Array(items) = value
        && kind != PropertyKind::List
    {
        return match items.as_slice() {
            [Value::Array(_) | Value::Object(_) | Value::Null] => None,
            [one] => as_kind(one, kind),
            // A comma inside an entry could not be told from one between two.
            many if kind == PropertyKind::Text
                && many.iter().all(|item| {
                    !item.is_array()
                        && !item.is_object()
                        && !item.is_null()
                        && !pkm_objects::json_text(item).contains(',')
                }) =>
            {
                Some(Value::String(pkm_objects::json_text(value)))
            }
            _ => None,
        };
    }
    if value.is_object() {
        return None;
    }
    let text = pkm_objects::json_text(value);
    let text = text.trim();
    match kind {
        PropertyKind::Text | PropertyKind::Link if value.is_string() => Some(value.clone()),
        PropertyKind::Text | PropertyKind::Link => Some(Value::String(text.to_owned())),
        PropertyKind::Number => {
            // `007` and very long numbers would come back as something else.
            let digits = text.trim_start_matches('-');
            let lossy = digits.len() > 15
                || !digits.starts_with(|c: char| c.is_ascii_digit())
                || !digits.chars().all(|c| c.is_ascii_digit() || c == '.')
                || digits.ends_with('.')
                || (digits.len() > 1 && digits.starts_with('0') && !digits.starts_with("0."));
            let plain = value.is_number().then(|| value.clone());
            plain.or_else(|| {
                (value.is_string() && !lossy)
                    .then(|| pkm_objects::property_value("", kind, value).ok())?
            })
        }
        PropertyKind::Checkbox => match text.to_lowercase().as_str() {
            "true" | "yes" | "1" => Some(Value::Bool(true)),
            "false" | "no" | "0" => Some(Value::Bool(false)),
            _ => None,
        },
        PropertyKind::Date => pkm_objects::property_value("", kind, value).ok(),
        PropertyKind::List if value.is_array() => pkm_objects::property_value("", kind, value).ok(),
        // `[[Smith, John]]` is one entry.
        PropertyKind::List => {
            let (mut items, mut from, mut depth) = (Vec::new(), 0, 0_usize);
            for (at, character) in text.char_indices() {
                match character {
                    '[' => depth += 1,
                    ']' => depth = depth.saturating_sub(1),
                    ',' if depth == 0 => {
                        items.push(&text[from..at]);
                        from = at + 1;
                    }
                    _ => {}
                }
            }
            items.push(&text[from..]);
            let items = items.iter().map(|item| item.trim());
            let items = items.filter(|item| !item.is_empty());
            Some(items.map(|item| Value::String(item.to_owned())).collect())
        }
    }
}

fn revision(source: &str) -> String {
    Revision::of(source.as_bytes()).to_string()
}

fn folder_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

fn title_of(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.strip_suffix(".md").unwrap_or(name)
}

fn apply(source: &str, splice: &ByteSplice) -> String {
    let mut text = source.to_owned();
    text.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
    text
}

/// Plans `change`. The ID names the request, everything the plan read and
/// every text it writes, except the time of the change: the same request on
/// the same notebook has the same ID at any time, and on another one never.
pub fn plan(vault: &BulkVault, change: &BulkChange) -> Result<BulkPlan, BulkError> {
    let texts: BTreeMap<&str, &str> = vault
        .notes
        .iter()
        .map(|(path, source)| (path.as_str(), source.as_str()))
        .collect();
    let types = vault
        .notes
        .iter()
        .filter(|(path, _)| folder_of(path) == vault.templates)
        .filter_map(|(path, source)| Some((path.as_str(), pkm_objects::definition_of(source)?)))
        .collect();
    let mut planner = Planner {
        vault,
        types,
        texts,
        moves: BTreeMap::new(),
        relinked: HashMap::new(),
        timeless: BTreeMap::new(),
        plan: BulkPlan {
            id: String::new(),
            files: Vec::new(),
            objects: Vec::new(),
            links: 0,
            differences: Vec::new(),
            notices: Vec::new(),
        },
    };
    match change {
        BulkChange::AddDates { types, keys } => planner.add_dates(types, keys)?,
        BulkChange::SplitType {
            from,
            name,
            plural,
            select,
        } => planner.split_type(from, name, plural, select)?,
        BulkChange::MergeTypes {
            from,
            into,
            mapping,
            add,
        } => planner.merge_types(from, into, mapping, add)?,
        BulkChange::MergeObjects {
            keep,
            other,
            choices,
        } => planner.merge_objects(keep, other, choices)?,
        BulkChange::RenameProperty { key, to } => planner.rename_property(key, to)?,
        BulkChange::ChangeKind { key, kind, target } => {
            planner.change_kind(key, *kind, target.as_deref())?;
        }
        BulkChange::DefaultTemplate { name, template } => {
            planner.default_template(name, template.as_deref())?;
        }
        BulkChange::FillProperty { name, key, value } => {
            planner.fill_property(name, key, value.as_deref())?;
        }
    }
    // A note that is no text can hold nothing the app could change.
    for path in &vault.paths {
        if path.to_lowercase().ends_with(".md") && !planner.texts.contains_key(path.as_str()) {
            planner.notice("not_read", Some(path), None);
        }
    }
    let timeless = planner.timeless;
    let mut plan = planner.plan;
    plan.files.sort_by(|a, b| a.path.cmp(&b.path));
    plan.objects.sort();
    let written: Vec<_> = plan
        .files
        .iter()
        .map(|file| {
            let text = timeless.get(&file.path);
            let own = text.is_none().then_some((&file.splice, &file.source));
            (&file.path, &file.expected_revision, &file.to, text, own)
        })
        .collect();
    let read = read_by(vault).map_err(|_| "invalid_request")?;
    let read = Revision::of(&read).to_string();
    let named = serde_json::to_vec(&(change, read, written)).map_err(|_| "invalid_request")?;
    plan.id = Revision::of(&named).to_string();
    Ok(plan)
}

impl<'a> Planner<'a> {
    fn definition(&self, name: &str) -> Result<&(&'a str, Definition), BulkError> {
        self.types
            .iter()
            .find(|(_, definition)| definition.name == name)
            .ok_or_else(|| at("unknown_type", name))
    }

    fn is_definition(&self, path: &str) -> bool {
        self.types.iter().any(|(template, _)| *template == path)
    }

    /// The notes of these types, further templates included, definitions not.
    /// A note that says it has one of them but cannot be read stops the
    /// change: leaving it out would leave it behind with a type that is gone.
    fn typed(&self, names: &[&str]) -> Result<Vec<(&'a str, &'a str, String)>, BulkError> {
        let mut found = Vec::new();
        for (path, source) in &self.vault.notes {
            if self.is_definition(path) {
                continue;
            }
            match dates::type_of(source) {
                Some(name) if names.contains(&name.as_str()) => {
                    found.push((path.as_str(), source.as_str(), name));
                }
                Some(_) => {}
                None => {
                    let claims = join::values(source).is_err()
                        && source[..join::body_start(source)].lines().any(|line| {
                            line.strip_prefix("type:").is_some_and(|value| {
                                let value = value.split(" #").next().unwrap_or_default();
                                names.contains(&value.trim().trim_matches(['"', '\'']))
                            })
                        });
                    if claims {
                        return Err(at("unreadable_note", path));
                    }
                }
            }
        }
        Ok(found)
    }

    fn write(&mut self, path: &str, before: &str, after: &str) {
        let to = self.moves.get(path).cloned();
        if before != after || to.is_some() {
            self.plan.files.push(BulkFile {
                path: path.to_owned(),
                expected_revision: Some(revision(before)),
                splice: (before != after).then(|| difference(before, after)),
                source: None,
                to,
            });
        }
    }

    /// Objects live in the folder of their type, so those that change type
    /// move there, and every link to them follows. Sets the moves and the
    /// texts with their links as they are afterwards.
    fn move_to(&mut self, objects: &[&str], plural: &str) -> Result<(), BulkError> {
        let key = pkm_core::paths::path_key;
        let mut taken: HashSet<String> = self.vault.paths.iter().map(|path| key(path)).collect();
        for path in objects {
            let mut to = NotebookKind::Objects.file_path(path, Some(plural));
            if to == *path {
                continue;
            }
            if taken.contains(&key(&to)) {
                // Another object has the name there: this one gets a number.
                let stem = to.strip_suffix(".md").unwrap_or(&to).to_owned();
                to = (2..)
                    .map(|number| format!("{stem} {number}.md"))
                    .find(|free| !taken.contains(&key(free)))
                    .unwrap_or(to);
                self.notice("renamed", Some(path), Some(title_of(&to)));
            }
            taken.insert(key(&to));
            self.moves.insert((*path).to_owned(), to);
        }
        if self.moves.is_empty() {
            return Ok(());
        }
        let vault = self.vault;
        let moves = &self.moves;
        let moved = |path: &str| moves.get(path).map_or(path, String::as_str).to_owned();
        let links = link_update::plan_moved_links(&vault.notes, &vault.paths, &moved);
        let cards = link_update::plan_moved_cards(&vault.canvases, &vault.paths, moves);
        if let Some(problem) = links.problems.iter().chain(&cards.problems).next() {
            return Err(at("link_problems", &problem.path));
        }
        let mut edits: BTreeMap<&str, Vec<&link_update::LinkEdit>> = BTreeMap::new();
        for edit in links.edits.iter().chain(&cards.edits) {
            edits.entry(&edit.path).or_default().push(edit);
        }
        let redirect = Redirect::new(&vault.paths, moves, None);
        let mut relinked = HashMap::new();
        for (path, source) in vault.notes.iter().chain(&vault.canvases) {
            let mut text = match edits.get(moved(path).as_str()) {
                Some(edits) => link_update::apply_link_edits(source, edits),
                None => source.clone(),
            };
            if path.ends_with(".md") {
                text = redirect.apply(path, &text, &[])?.0;
            }
            if text != *source {
                relinked.insert(path.as_str(), text);
            }
        }
        self.plan.links = links.edits.len() + cards.edits.len();
        self.relinked = relinked;
        Ok(())
    }

    /// A text with its links as they are once the objects have moved.
    fn text(&self, path: &str) -> String {
        let moved = self.relinked.get(path).map(String::as_str);
        moved
            .or_else(|| self.texts.get(path).copied())
            .unwrap_or_default()
            .to_owned()
    }

    /// Writes the texts only links changed in, and the pins of what moved.
    fn finish_moves(&mut self) -> Result<(), BulkError> {
        let written: HashSet<String> = self.plan.files.iter().map(|f| f.path.clone()).collect();
        let vault = self.vault;
        for (path, source) in vault.notes.iter().chain(&vault.canvases) {
            if !written.contains(path)
                && let Some(text) = self.relinked.get(path.as_str()).cloned()
            {
                self.write(path, source, &text);
            }
        }
        if let Some(pinned) = &vault.pinned {
            let mut pins =
                pkm_core::pinned::Pinned::parse(Some(pinned)).map_err(|_| "invalid_pinned")?;
            let mut changed = false;
            for (from, to) in &self.moves {
                changed |= pins.rename(from, to);
            }
            if changed {
                self.write(pkm_core::pinned::PINNED_PATH, pinned, &pins.to_json());
            }
        }
        Ok(())
    }

    fn create(&mut self, path: String, source: String) -> Result<(), BulkError> {
        let key = pkm_core::paths::path_key(&path);
        if self
            .vault
            .paths
            .iter()
            .any(|taken| pkm_core::paths::path_key(taken) == key)
        {
            return Err(at("exists", &path));
        }
        self.plan.files.push(BulkFile {
            path,
            expected_revision: None,
            splice: None,
            source: Some(source),
            to: None,
        });
        Ok(())
    }

    fn notice(&mut self, code: &str, path: Option<&str>, name: Option<&str>) {
        self.plan.notices.push(BulkNotice {
            code: code.to_owned(),
            path: path.map(str::to_owned),
            name: name.map(str::to_owned),
        });
    }

    /// Registers the kinds of properties a type gets. Kinds are vault-wide,
    /// so a key that already means something else is refused.
    fn register(&mut self, kinds: &[(&str, &str)]) -> Result<(), BulkError> {
        let current = self.vault.registry.as_deref();
        let registry: Value = match current {
            Some(text) => serde_json::from_str(text).map_err(|_| "invalid_json")?,
            None => Value::Null,
        };
        let mut next = current.map(str::to_owned);
        for (key, word) in kinds {
            match registry.get(*key).and_then(Value::as_str) {
                Some(known) => {
                    let kind = |word| pkm_objects::property_kind_from_registry(word);
                    if kind(known) != kind(word) {
                        return Err(at("property_kind_conflict", key));
                    }
                }
                None => next = Some(set_property_type_text(next.as_deref(), key, Some(word))),
            }
        }
        self.write_registry(next);
        Ok(())
    }

    fn write_registry(&mut self, next: Option<String>) {
        let current = self.vault.registry.as_deref();
        if next.as_deref() != current {
            let path = PROPERTY_TYPES_PATH;
            match current {
                Some(before) => self.write(path, before, &next.unwrap_or_default()),
                None => self.plan.files.push(BulkFile {
                    path: path.to_owned(),
                    expected_revision: None,
                    splice: None,
                    source: next,
                    to: None,
                }),
            }
        }
    }

    /// The word the registry has for a property.
    fn registered(&self, key: &str) -> Result<Option<String>, BulkError> {
        let Some(text) = self.vault.registry.as_deref() else {
            return Ok(None);
        };
        let registry: Value = serde_json::from_str(text).map_err(|_| "invalid_json")?;
        Ok(registry.get(key).and_then(Value::as_str).map(str::to_owned))
    }

    /// Every note that has the property, with its value. One that names it
    /// but cannot be read stops the change: it would be left behind.
    fn holding(&self, key: &str) -> Result<Vec<(&'a str, &'a str, Value)>, BulkError> {
        let mut found = Vec::new();
        for (path, source) in &self.vault.notes {
            match join::values(source) {
                Ok(mut values) => {
                    if let Some(value) = values.remove(key) {
                        found.push((path.as_str(), source.as_str(), value));
                    }
                }
                Err(_) => {
                    let named = source[..join::body_start(source)].lines().any(|line| {
                        line.split_once(':')
                            .is_some_and(|(name, _)| name.trim_matches(['"', '\'', ' ']) == key)
                    });
                    if named {
                        return Err(at("unreadable_note", path));
                    }
                }
            }
        }
        Ok(found)
    }

    /// Refuses names the app gives a meaning of their own.
    fn own_property(&self, key: &str) -> Result<(), BulkError> {
        if matches!(
            key,
            "type" | "frostflake" | "tags" | "aliases" | "cssclasses"
        ) {
            return Err(at("reserved_property", key));
        }
        let kept = |definition: &Definition| {
            let mut properties = definition.properties.iter();
            properties.any(|property| property.auto && property.key == key)
        };
        if self.types.iter().any(|(_, definition)| kept(definition)) {
            return Err(at("automatic_property", key));
        }
        Ok(())
    }

    fn is_further(&self, path: &str, source: &str) -> bool {
        folder_of(path) == self.vault.templates && pkm_objects::template_of(source).is_some()
    }

    /// Views written into a note are the person's text: named, not edited.
    fn notice_views_with(&mut self, key: &str) {
        for (path, source) in &self.vault.notes {
            let mut inside = false;
            let asks = source.lines().any(|line| {
                let fence = line.trim_start().trim_start_matches(['`', '~']);
                if fence.len() + 3 <= line.trim_start().len() {
                    inside = !inside && fence.trim_start().starts_with("base");
                    return false;
                }
                inside && names_property(line, key)
            });
            if asks {
                self.notice("view_in_note", Some(path), None);
            }
        }
    }

    fn rename_property(&mut self, key: &str, to: &str) -> Result<(), BulkError> {
        let rename = SchemaChange::Rename {
            key: key.to_owned(),
            to: to.to_owned(),
        };
        self.own_property(key)?;
        self.own_property(to)?;
        rename.validate().map_err(|code| at(code, to))?;
        let holding = self.holding(key)?;
        let known = self.registered(key)?;
        let declared = |key: &str| {
            let mut all = self.types.iter().flat_map(|(_, d)| &d.properties);
            all.any(|property| property.key == key)
        };
        if holding.is_empty() && known.is_none() && !declared(key) {
            return Err(at("unknown_property", key));
        }
        // Two properties never become one without anybody being asked, also
        // when no note has both.
        let defines = |(_, d): &&(&str, Definition)| d.properties.iter().any(|p| p.key == to);
        if let Some(path) = self
            .holding(to)?
            .first()
            .map(|(path, _, _)| *path)
            .or_else(|| self.types.iter().find(defines).map(|(path, _)| *path))
        {
            return Err(at("property_exists", path));
        }
        let target = self.registered(to)?;
        let kind = |word: &String| pkm_objects::property_kind_from_registry(word);
        if let (Some(known), Some(target)) = (&known, &target)
            && kind(known) != kind(target)
        {
            return Err(at("property_kind_conflict", to));
        }
        for (path, source, _) in holding {
            let edit = if self.is_definition(path) {
                plan_template_schema_edit(source, &rename)
            } else {
                plan_schema_edit(source, &rename)
            }
            .map_err(|code| at(code, path))?;
            let Some(splice) = edit.splice else { continue };
            self.write(path, source, &apply(source, &splice));
            if !self.is_definition(path) && !self.is_further(path, source) {
                self.plan.objects.push(path.to_owned());
            }
        }
        if let Some(word) = &known {
            let mut next = set_property_type_text(self.vault.registry.as_deref(), key, None);
            if target.is_none() {
                next = set_property_type_text(Some(&next), to, Some(word));
            }
            self.write_registry(Some(next));
        }
        for (path, source) in &self.vault.bases {
            let text = plan_base_schema_edit(source, "", &rename);
            if text == *source && source.lines().any(|line| names_property(line, key)) {
                self.notice("view_not_changed", Some(path), None);
            }
            self.write(path, source, &text);
        }
        self.notice_views_with(key);
        Ok(())
    }

    fn change_kind(
        &mut self,
        key: &str,
        kind: PropertyKind,
        target: Option<&str>,
    ) -> Result<(), BulkError> {
        self.own_property(key)?;
        if (kind == PropertyKind::Link) != target.is_some() {
            return Err("missing_link_target".into());
        }
        if let Some(target) = target {
            self.definition(target)?;
        }
        let holding = self.holding(key)?;
        let known = self.registered(key)?;
        if holding.is_empty() && known.is_none() {
            return Err(at("unknown_property", key));
        }
        let mut timed = false;
        for (path, source, value) in holding {
            // A mapping has no kind of its own and reads as nothing.
            if value.is_null() && join::holds_mapping(source, key) {
                self.notice("value_kept", Some(path), Some("{…}"));
                continue;
            }
            let fitted = as_kind(&value, kind);
            let template = self.is_definition(path) || self.is_further(path, source);
            let mut text = source.to_owned();
            // A preset that does not fit would go into every new object.
            let next = match &fitted {
                Some(fitted) => Some(fitted.clone()),
                None if template && !is_variable(&value, kind) => {
                    self.notice("preset_cleared", Some(path), None);
                    Some(Value::Null)
                }
                None if template => None,
                None => {
                    self.notice(
                        "value_kept",
                        Some(path),
                        Some(&pkm_objects::json_text(&value)),
                    );
                    None
                }
            };
            timed |= next
                .as_ref()
                .and_then(Value::as_str)
                .is_some_and(|text| text.contains('T'));
            if let Some(next) = next.filter(|next| *next != value) {
                let splice = join::set_value(&text, key, &next).map_err(|code| at(code, path))?;
                text = apply(&text, &splice);
            }
            if self.is_definition(path) {
                let (_, definition) = self
                    .types
                    .iter()
                    .find(|(template, _)| *template == path)
                    .ok_or_else(|| at("invalid_template", path))?;
                let property = definition.properties.iter().find(|p| p.key == key);
                let (choices, stars) =
                    property.map_or((None, None), |p| (p.choices.clone(), p.stars));
                if choices.is_some() && kind != PropertyKind::Text {
                    self.notice("choices_removed", Some(path), None);
                }
                let define = SchemaChange::Define {
                    key: key.to_owned(),
                    kind,
                    target: target.map(str::to_owned),
                    choices: choices.filter(|_| kind == PropertyKind::Text),
                    stars: stars.filter(|_| kind == PropertyKind::Number),
                    preset: None,
                };
                let edit =
                    plan_template_schema_edit(&text, &define).map_err(|code| at(code, path))?;
                if let Some(splice) = edit.splice {
                    text = apply(&text, &splice);
                }
            } else if !template && text != source {
                self.plan.objects.push(path.to_owned());
            }
            self.write(path, source, &text);
        }
        let word = match kind {
            PropertyKind::Date if timed => "datetime",
            kind => property_kind_registry_word(kind),
        };
        let next = match &known {
            Some(known) if known == word => self.vault.registry.clone(),
            // A date and time stays one.
            Some(known) if kind == PropertyKind::Date && known == "datetime" => {
                self.vault.registry.clone()
            }
            _ => Some(set_property_type_text(
                self.vault.registry.as_deref(),
                key,
                Some(word),
            )),
        };
        self.write_registry(next);
        // A filter keeps comparing with what it was written for.
        for (path, source) in &self.vault.bases {
            let compares = |line: &str| {
                names_property(line, key)
                    && ["==", "!=", "<", ">", "("]
                        .iter()
                        .any(|sign| line.contains(sign))
            };
            if source.lines().any(compares) {
                self.notice("view_compares", Some(path), None);
            }
        }
        self.notice_views_with(key);
        Ok(())
    }

    fn default_template(&mut self, name: &str, template: Option<&str>) -> Result<(), BulkError> {
        let own = self.definition(name)?.0;
        let chosen = template.filter(|path| *path != own);
        let further: Vec<(&str, &str)> = self
            .vault
            .notes
            .iter()
            .filter(|(path, source)| {
                folder_of(path) == self.vault.templates
                    && pkm_objects::template_of(source).as_deref() == Some(name)
            })
            .map(|(path, source)| (path.as_str(), source.as_str()))
            .collect();
        if let Some(chosen) = chosen
            && !further.iter().any(|(path, _)| *path == chosen)
        {
            return Err(at("missing_template", chosen));
        }
        for (path, source) in further {
            let text = pkm_objects::mark_default_template(source, chosen == Some(path))
                .map_err(|code| at(code, path))?;
            self.write(path, source, &text);
        }
        Ok(())
    }

    fn fill_property(
        &mut self,
        name: &str,
        key: &str,
        value: Option<&str>,
    ) -> Result<(), BulkError> {
        let key = key.trim();
        let value = value.map(str::trim).filter(|value| !value.is_empty());
        if key.is_empty() {
            return Err("invalid_request".into());
        }
        self.own_property(key)?;
        let (template, definition) = self.definition(name)?;
        let template = *template;
        let fits = |kind| matches!(kind, PropertyKind::Text | PropertyKind::Link);
        if let Some(property) = definition.properties.iter().find(|p| p.key == key)
            && !fits(property.kind)
        {
            return Err(at("property_kind_conflict", key));
        }
        if self.registered(key)?.is_some_and(|word| word != "text") {
            return Err(at("property_kind_conflict", key));
        }
        let held = |path: &str| -> Result<Value, BulkError> {
            let mut values = join::values(self.texts[path]).map_err(|code| at(code, path))?;
            Ok(values.remove(key).unwrap_or(Value::Null))
        };
        let blank = |value: &Value| {
            value.is_null() || value.as_str().is_some_and(|text| text.trim().is_empty())
        };
        let before = held(template)?;
        let set: serde_json::Map<String, Value> = value
            .map(|value| (key.to_owned(), Value::from(value)))
            .into_iter()
            .collect();
        let remove: Vec<String> = value
            .is_none()
            .then(|| key.to_owned())
            .into_iter()
            .collect();
        let mut changes = vec![(template, false)];
        for (path, source, _) in self.typed(&[name])? {
            let own = held(path)?;
            let follows = !blank(&before) && own == before;
            if follows || (value.is_some() && blank(&own)) {
                changes.push((path, !self.is_further(path, source)));
            }
        }
        for (path, object) in changes {
            let source = self.texts[path];
            let mut text = source.to_owned();
            if let Some(edit) =
                metadata::edit_frontmatter(source, &set, &remove).map_err(|code| at(code, path))?
            {
                text.replace_range(edit.start_byte..edit.end_byte, &edit.replacement);
            }
            if text != source && object {
                self.plan.objects.push(path.to_owned());
            }
            self.write(path, source, &text);
        }
        Ok(())
    }

    fn add_dates(&mut self, types: &[String], keys: &[String]) -> Result<(), BulkError> {
        if types.is_empty()
            || keys.is_empty()
            || keys.iter().any(|key| !dates::DATES.contains(&&**key))
        {
            return Err("invalid_request".into());
        }
        let mut wanted: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        for name in types {
            let (template, definition) = self.definition(name)?;
            let template = *template;
            let mut text = self.texts[template].to_owned();
            let mut missing = Vec::new();
            // The words of an own property are never the app's to write over.
            for key in dates::DATES
                .into_iter()
                .filter(|key| keys.iter().any(|k| k == key))
            {
                let known = definition.properties.iter().find(|p| p.key == key);
                match known {
                    Some(property) if property.auto => {}
                    Some(property) if property.kind == PropertyKind::Date => {
                        let splice = join::mark_auto(&text, key).map_err(|e| at(e, template))?;
                        text = apply(&text, &splice);
                    }
                    Some(_) => return Err(at("property_kind_conflict", key)),
                    None => {
                        let add = SchemaChange::Add {
                            key: key.to_owned(),
                            kind: PropertyKind::Date,
                            preset: None,
                            target: None,
                            choices: None,
                            stars: None,
                            auto: true,
                        };
                        let edit = plan_template_schema_edit(&text, &add)
                            .map_err(|code| at(code, template))?;
                        if let Some(splice) = edit.splice {
                            text = apply(&text, &splice);
                        }
                    }
                }
                missing.push(key);
            }
            // Another type may read the same key as something else.
            for (_, other) in &self.types {
                for property in &other.properties {
                    if missing.contains(&property.key.as_str())
                        && property.kind != PropertyKind::Date
                        && !property.auto
                        && property.preset.is_some()
                    {
                        return Err(at("property_kind_conflict", &property.key));
                    }
                }
            }
            let before = self.texts[template];
            self.write(template, before, &text);
            wanted.insert(name, missing);
        }
        let kinds: Vec<(&str, &str)> = dates::DATES
            .into_iter()
            .filter(|key| keys.iter().any(|wanted| wanted == key))
            .map(|key| (key, "datetime"))
            .collect();
        self.register(&kinds)?;
        let names: Vec<&str> = wanted.keys().copied().collect();
        for (path, source, name) in self.typed(&names)? {
            let Some(keys) = wanted.get(name.as_str()) else {
                continue;
            };
            let mut text = source.to_owned();
            for key in keys {
                let add = SchemaChange::Add {
                    key: (*key).to_owned(),
                    kind: PropertyKind::Date,
                    preset: None,
                    target: None,
                    choices: None,
                    stars: None,
                    auto: true,
                };
                let edit = plan_schema_edit(&text, &add).map_err(|code| at(code, path))?;
                if let Some(splice) = edit.splice {
                    text = apply(&text, &splice);
                }
            }
            if text != source {
                self.plan.objects.push(path.to_owned());
                self.write(path, source, &text);
            }
        }
        Ok(())
    }

    fn selected(&self, path: &str, source: &str, select: &Selection) -> Result<bool, BulkError> {
        Ok(match select {
            Selection::Paths { paths } => paths.iter().any(|wanted| wanted == path),
            Selection::Folder { folder } => {
                let folder = folder.trim_matches('/');
                folder.is_empty()
                    || path
                        .strip_prefix(folder)
                        .is_some_and(|rest| rest.starts_with('/'))
            }
            Selection::Tag { tag } => {
                let wanted = metadata::normalize_tag(tag);
                !wanted.is_empty()
                    && metadata::tags(source).iter().any(|tag| {
                        let tag = metadata::normalize_tag(tag);
                        tag.strip_prefix(&wanted)
                            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
                    })
            }
            Selection::Property { key, value } => {
                let values = join::values(source).map_err(|code| at(code, path))?;
                let held = values.get(key).unwrap_or(&Value::Null);
                let same = |held: &Value| match value {
                    Some(value) => {
                        held == value
                            || !held.is_array()
                                && !held.is_null()
                                && pkm_objects::json_text(held) == pkm_objects::json_text(value)
                    }
                    None => match held {
                        Value::Null => false,
                        Value::String(text) => !text.is_empty(),
                        _ => true,
                    },
                };
                match held {
                    Value::Array(items) => same(held) && value.is_some() || items.iter().any(same),
                    held => same(held),
                }
            }
        })
    }

    fn split_type(
        &mut self,
        from: &str,
        name: &str,
        plural: &str,
        select: &Selection,
    ) -> Result<(), BulkError> {
        let (template, definition) = self.definition(from)?.clone();
        let folded = plural.to_lowercase();
        if self.types.iter().any(|(_, other)| {
            other.name.to_lowercase() == name.to_lowercase()
                || plural_of(other).to_lowercase() == folded
        }) {
            return Err(at("exists", name));
        }
        let rename = SchemaChange::RenameType {
            to: name.to_owned(),
            plural: plural.to_owned(),
        };
        rename.validate()?;
        let mut taken = Vec::new();
        for (path, source, _) in self.typed(&[from])? {
            // Further templates of the type stay with it.
            if (folder_of(path) == self.vault.templates && dates::is_template(source))
                || !self.selected(path, source, select)?
            {
                continue;
            }
            taken.push(path);
        }
        if taken.is_empty() {
            return Err("nothing_selected".into());
        }
        self.move_to(&taken, plural)?;
        for path in taken {
            let text = self.text(path);
            let edit = plan_schema_edit(&text, &rename).map_err(|code| at(code, path))?;
            let splice = edit.splice.ok_or_else(|| at("unreadable_note", path))?;
            self.write(path, self.texts[path], &apply(&text, &splice));
            self.plan.objects.push(path.to_owned());
        }
        let made = join::split_definition(&self.text(template), name, plural)
            .map_err(|code| at(code, template))?;
        if let Selection::Paths { paths } = select
            && let Some(gone) = paths.iter().find(|path| !self.plan.objects.contains(path))
        {
            // Changed or removed since it was ticked.
            return Err(at("not_this_type", gone));
        }
        let file = pkm_objects::template_file_name(name).ok_or("invalid_type")?;
        let path = if self.vault.templates.is_empty() {
            file
        } else {
            format!("{}/{file}", self.vault.templates)
        };
        // The new type's overview starts as the old one's, with its views.
        let old =
            NotebookKind::Objects.file_path(&format!("{}.base", plural_of(&definition)), None);
        let kind = pkm_objects::definition_of(&made)
            .and_then(|definition| definition.into_type(&path, &[]).ok())
            .ok_or("invalid_template")?;
        let base = self
            .vault
            .bases
            .iter()
            .find(|(path, _)| *path == old)
            .map_or_else(
                || pkm_objects::plan_type_base(&kind),
                |(_, source)| plan_base_schema_edit(source, from, &rename),
            );
        self.create(NotebookKind::Objects.type_base(&kind), base)?;
        self.create(path, made)?;
        for (_, other) in self.types.clone() {
            for property in &other.properties {
                if property.target.as_deref() == Some(from) {
                    let name = format!("{}: {}", other.name, property.key);
                    self.notice("links_stay", None, Some(&name));
                }
            }
        }
        self.finish_moves()
    }

    fn merge_types(
        &mut self,
        from: &str,
        into: &str,
        mapping: &BTreeMap<String, String>,
        add: &[String],
    ) -> Result<(), BulkError> {
        if from == into {
            return Err("same_type".into());
        }
        let (old_template, old) = self.definition(from)?.clone();
        let (template, target) = self.definition(into)?.clone();
        let of_old = |key: &str| old.properties.iter().find(|p| p.key == key);
        let of_target = |key: &str| target.properties.iter().find(|p| p.key == key);
        for (key, to) in mapping {
            if of_old(key).is_none() {
                return Err(at("unknown_property", key));
            }
            if of_target(to).is_none() {
                return Err(at("unknown_property", to));
            }
        }
        let objects = self.typed(&[from])?;
        let moving: Vec<&str> = objects
            .iter()
            .filter(|(path, source, _)| {
                !(folder_of(path) == self.vault.templates && dates::is_template(source))
            })
            .map(|(path, _, _)| *path)
            .collect();
        self.move_to(&moving, &plural_of(&target))?;
        let mut into_text = self.text(template);
        for key in add {
            let property = of_old(key).ok_or_else(|| at("unknown_property", key))?;
            if of_target(key).is_some() || mapping.contains_key(key) {
                return Err(at("property_exists", key));
            }
            // A link to the type that ends points at the one that stays.
            let target = property.target.as_deref();
            let add = SchemaChange::Add {
                key: key.clone(),
                kind: property.kind,
                preset: None,
                target: target.map(|to| if to == from { into } else { to }.to_owned()),
                choices: property.choices.clone(),
                stars: property.stars,
                auto: property.auto,
            };
            add.validate().map_err(|code| at(code, key))?;
            let edit =
                plan_template_schema_edit(&into_text, &add).map_err(|code| at(code, template))?;
            if let Some(splice) = edit.splice {
                into_text = apply(&into_text, &splice);
            }
        }
        // A property both share or that is mapped offers the options of both.
        for property in &old.properties {
            let to = mapping.get(&property.key).unwrap_or(&property.key);
            let (Some(theirs), Some(known)) = (&property.choices, of_target(to)) else {
                continue;
            };
            let Some(ours) = &known.choices else { continue };
            let mut choices = ours.clone();
            choices.extend(theirs.iter().filter(|c| !ours.contains(c)).cloned());
            if choices.len() == ours.len() {
                continue;
            }
            let define = SchemaChange::Define {
                key: to.clone(),
                kind: known.kind,
                target: None,
                choices: Some(choices),
                stars: None,
                preset: None,
            };
            define.validate().map_err(|code| at(code, to))?;
            let edit = plan_template_schema_edit(&into_text, &define)
                .map_err(|code| at(code, template))?;
            if let Some(splice) = edit.splice {
                into_text = apply(&into_text, &splice);
            }
        }
        let after = pkm_objects::definition_of(&into_text)
            .filter(|after| after.name == into)
            .ok_or_else(|| at("invalid_template", template))?;
        let destination = after
            .into_type(template, &[])
            .map_err(|_| at("invalid_template", template))?;
        // Every other definition that links to the old type follows.
        for (path, _) in self.types.clone() {
            if path == old_template {
                continue;
            }
            let before = self.texts[path];
            let text = if path == template {
                into_text.clone()
            } else {
                self.text(path)
            };
            let text = text.as_str();
            let splice = plan_link_retarget(text, from, into).map_err(|code| at(code, path))?;
            let text = splice.map_or_else(|| text.to_owned(), |splice| apply(text, &splice));
            self.write(path, before, &text);
        }
        let retype = |source: &str| -> Result<(String, Vec<String>), &'static str> {
            let values = join::values(source)?;
            // Only what this note has; a value that does not fit stays.
            let mapping = mapping
                .iter()
                .filter(|(key, _)| values.contains_key(*key))
                .map(|(key, to)| (key.clone(), Some(to.clone())))
                .collect();
            let edit =
                plan_type_frontmatter(source, &destination, &TypeChangeMode::Map { mapping })?;
            Ok((apply(source, &edit.splice), edit.kept))
        };
        // The old template stays as a further template of the type.
        let before = self.texts[old_template];
        let further = pkm_objects::extra_template(&self.text(old_template))
            .map_err(|code| at(code, old_template))?;
        let (further, _) = retype(&further).map_err(|code| at(code, old_template))?;
        if pkm_objects::template_of(&further).as_deref() != Some(into) {
            return Err(at("invalid_template", old_template));
        }
        self.write(old_template, before, &further);
        let mut unfit = BTreeSet::new();
        for (path, source, _) in objects {
            let (mut text, kept) = retype(&self.text(path)).map_err(|code| at(code, path))?;
            if self.is_further(path, source) {
                // Which template is the default is for the type that stays.
                text = pkm_objects::mark_default_template(&text, false)
                    .map_err(|code| at(code, path))?;
            }
            self.plan.objects.push(path.to_owned());
            self.write(path, source, &text);
            for key in kept {
                if mapping.contains_key(&key) && unfit.insert((path, key.clone())) {
                    self.notice("value_kept", Some(path), Some(&key));
                }
            }
        }
        for property in &old.properties {
            let key = &property.key;
            if of_target(key).is_none() && !mapping.contains_key(key) && !add.contains(key) {
                self.notice("only_in_notes", None, Some(key));
            }
        }
        // A view written into a note is the person's text: named, not edited.
        for (path, source) in &self.vault.notes {
            let asks = |line: &str| line.contains(&format!("\"{from}\"")) && line.contains("type");
            if source.contains("```base") && source.lines().any(asks) {
                self.notice("view_in_note", Some(path), None);
            }
        }
        // Saved views that ask for the old type ask for the new one.
        let own = NotebookKind::Objects.file_path(&format!("{}.base", plural_of(&old)), None);
        let rename = SchemaChange::RenameType {
            to: into.to_owned(),
            plural: plural_of(&target),
        };
        for (path, source) in &self.vault.bases {
            let mut text = source.clone();
            if *path == own {
                for (key, to) in mapping.iter().filter(|(key, to)| key != to) {
                    let rename = SchemaChange::Rename {
                        key: key.clone(),
                        to: to.clone(),
                    };
                    text = plan_base_schema_edit(&text, from, &rename);
                }
            }
            let text = plan_base_schema_edit(&text, from, &rename);
            self.write(path, source, &text);
        }
        self.finish_moves()
    }

    fn merge_objects(
        &mut self,
        keep: &str,
        other: &str,
        choices: &BTreeMap<String, Pick>,
    ) -> Result<(), BulkError> {
        if keep == other {
            return Err("same_object".into());
        }
        let read = |path: &str| {
            let source = self
                .texts
                .get(path)
                .copied()
                .ok_or_else(|| at("not_found", path))?;
            let template = folder_of(path) == self.vault.templates && dates::is_template(source);
            if template {
                return Err(at("invalid_object", path));
            }
            Ok(source)
        };
        let (first, second) = (read(keep)?, read(other)?);
        let kind = dates::type_of(first);
        if kind != dates::type_of(second) {
            return Err(at("different_types", other));
        }
        let auto = kind.as_deref().is_some_and(|name| {
            self.definition(name).is_ok_and(|(_, definition)| {
                definition
                    .properties
                    .iter()
                    .any(|property| property.auto && property.key == dates::UPDATED)
            })
        });

        let links = link_update::plan_merge_links(
            &self.vault.notes,
            &self.vault.paths,
            &self.vault.canvases,
            other,
            keep,
        );
        if let Some(problem) = links.problems.first() {
            return Err(at("link_problems", &problem.path));
        }
        self.plan.links = links.edits.iter().filter(|edit| edit.path != other).count();
        let mut edits: BTreeMap<&str, Vec<&link_update::LinkEdit>> = BTreeMap::new();
        for edit in &links.edits {
            edits.entry(&edit.path).or_default().push(edit);
        }
        let linked = |path: &str, source: &str| match edits.get(path) {
            Some(edits) => link_update::apply_link_edits(source, edits),
            None => source.to_owned(),
        };
        let moves = BTreeMap::from([(other.to_owned(), keep.to_owned())]);
        let names = Some((title_of(other).to_lowercase(), title_of(keep).to_owned()));
        let redirect = Redirect::new(&self.vault.paths, &moves, names);
        // Another note of the name may be the one a bare title means.
        let title = title_of(other).to_lowercase();
        let named = |path: &str| title_of(path).to_lowercase() == title;
        let notes = &self.vault.notes;
        let alone = notes.iter().filter(|(path, _)| named(path)).count() == 1;
        let title = alone.then_some(title.as_str());
        let titles = |source: &str| self.title_keys(source, kind.as_deref(), title);
        let (mine, own) = redirect.apply(keep, &linked(keep, first), &titles(first))?;
        let (mut theirs, _) = redirect.apply(other, &linked(other, second), &titles(second))?;
        self.plan.links += own;

        let bodies = |text: &str| text[join::body_start(text)..].to_owned();
        let ours = Marks::of(&bodies(&mine)).map_err(|code| at(code, keep))?;
        let added = Marks::of(&bodies(&theirs)).map_err(|code| at(code, other))?;
        if let Some(id) = ours.blocks.intersection(&added.blocks).next() {
            return Err(at("same_block_id", id));
        }
        if let Some((label, _)) = added
            .references
            .iter()
            .find(|(label, to)| ours.references.get(*label).is_some_and(|own| own != *to))
        {
            return Err(at("same_link_label", label));
        }
        // Footnotes with one label would run together, so theirs get another.
        let start = join::body_start(&theirs);
        let mut renamed = BTreeMap::new();
        for label in ours.footnotes.intersection(&added.footnotes) {
            let free = (2..)
                .map(|number| format!("{label}-{number}"))
                .find(|label| {
                    !ours.footnotes.contains(label)
                        && !added.footnotes.contains(label)
                        && !renamed.values().any(|taken| taken == label)
                })
                .unwrap_or_default();
            renamed.insert(label.clone(), free);
        }
        let body = rename_footnotes(&theirs[start..], &renamed);
        theirs.replace_range(start.., &body);
        for heading in ours.headings.intersection(&added.headings) {
            self.notice("same_heading", None, Some(heading));
        }

        let skip: &[&str] = if auto { &[dates::UPDATED] } else { &[] };
        let (mut text, differences) = join::join_frontmatter(&mine, &theirs, choices, skip)
            .map_err(|code| match code {
                "unknown_choice" | "invalid_choice" => code.into(),
                code => at(code, other),
            })?;
        self.plan.differences = differences;
        let start = join::body_start(&theirs);
        if !theirs[start..].trim().is_empty() {
            let eol = if first.contains("\r\n") { "\r\n" } else { "\n" };
            if !text[join::body_start(&text)..].trim().is_empty() {
                while !text.ends_with(&eol.repeat(2)) {
                    text.push_str(eol);
                }
            }
            let body = theirs[start..].replace("\r\n", "\n").replace('\n', eol);
            text.push_str(&body);
        }
        // Merging is the person's edit of the object that stays.
        if auto && let Some(splice) = dates::plan_updated(&text, &text, &self.vault.now) {
            self.timeless.insert(keep.to_owned(), text.clone());
            text = apply(&text, &splice);
        }
        self.write(keep, first, &text);
        self.plan.objects = vec![keep.to_owned(), other.to_owned()];

        let sources = self.vault.notes.iter().chain(&self.vault.canvases);
        for (path, source) in sources {
            if path != keep && path != other {
                let mut text = linked(path, source);
                if path.ends_with(".md") {
                    let titles = self.title_keys(source, kind.as_deref(), title);
                    let (next, found) = redirect.apply(path, &text, &titles)?;
                    text = next;
                    self.plan.links += found;
                }
                self.write(path, source, &text);
            }
        }
        if let Some(pinned) = &self.vault.pinned {
            let mut pins =
                pkm_core::pinned::Pinned::parse(Some(pinned)).map_err(|_| "invalid_pinned")?;
            let moved = if pins.contains(keep) {
                pins.remove(other)
            } else {
                pins.rename(other, keep)
            };
            if moved {
                self.write(pkm_core::pinned::PINNED_PATH, pinned, &pins.to_json());
            }
        }
        let to = trash::trash_path_for(other, &self.vault.trash);
        let meta = trash::trash_meta_path(&to).ok_or("invalid_object")?;
        let sidecar = serde_json::to_string(&trash::TrashMeta {
            original_path: other.to_owned(),
            deleted_at_ms: self.vault.now_ms,
        })
        .map_err(|_| "invalid_object")?;
        self.moves.insert(other.to_owned(), to);
        self.write(other, second, second);
        self.timeless.insert(meta.clone(), other.to_owned());
        self.plan.files.push(BulkFile {
            path: meta,
            expected_revision: None,
            splice: None,
            source: Some(sidecar),
            to: None,
        });
        Ok(())
    }

    /// Points the bare titles of link properties at the object that stays: a
    /// link property may name its object without brackets.
    fn title_keys(&self, source: &str, kind: Option<&str>, from: Option<&str>) -> Vec<String> {
        let (Some(kind), Some(from)) = (kind, from) else {
            return Vec::new();
        };
        if !source[..join::body_start(source)]
            .to_lowercase()
            .contains(from)
        {
            return Vec::new();
        }
        let Some(name) = dates::type_of(source) else {
            return Vec::new();
        };
        self.definition(&name).map_or_else(
            |_| Vec::new(),
            |(_, definition)| {
                definition
                    .properties
                    .iter()
                    .filter(|property| property.target.as_deref() == Some(kind))
                    .map(|property| property.key.clone())
                    .collect()
            },
        )
    }
}

/// Redirects the links in properties, which the notes' own link index does
/// not hold: `[[…]]` anywhere in a value, and bare titles under `titles`.
struct Redirect<'a> {
    before: LinkResolver,
    after: LinkResolver,
    moves: &'a BTreeMap<String, String>,
    /// The title that goes, in lower case, and the one that stays for it.
    titles: Option<(String, String)>,
}

impl<'a> Redirect<'a> {
    fn new(
        paths: &[String],
        moves: &'a BTreeMap<String, String>,
        titles: Option<(String, String)>,
    ) -> Self {
        let after: BTreeSet<String> = paths
            .iter()
            .map(|path| moves.get(path).unwrap_or(path).clone())
            .collect();
        Self {
            before: LinkResolver::new(paths.iter().cloned()),
            after: LinkResolver::new(after),
            moves,
            titles,
        }
    }

    fn moved<'p>(&'p self, path: &'p str) -> &'p str {
        self.moves.get(path).map_or(path, String::as_str)
    }

    /// `text` with its links to moved objects redirected, and how many.
    /// `None` when a link cannot be written so that it means the same, or
    /// leads nowhere now and would lead to an object after the change.
    fn links(&self, path: &str, text: &str) -> Option<(String, usize)> {
        let mut out = String::with_capacity(text.len());
        let mut count = 0;
        let mut rest = text;
        while let Some(start) = rest.find("[[") {
            let Some(end) = rest[start..].find("]]").map(|end| start + end + 2) else {
                break;
            };
            let raw = &rest[start..end];
            let inner = &raw[2..raw.len() - 2];
            let split = inner.find(['#', '|']).unwrap_or(inner.len());
            let parse = |text: &str| metadata::links_to(text, link_update::MOVABLE_EXTENSIONS);
            let leads = |text: &str| {
                let links = parse(text);
                links
                    .first()
                    .and_then(|link| self.after.resolve(self.moved(path), link))
            };
            let meant = parse(raw)
                .first()
                .and_then(|link| self.before.resolve(path, link));
            out.push_str(&rest[..start]);
            match meant.as_deref().map(|target| self.moved(target)) {
                None if leads(raw).is_some() => return None,
                Some(target) if leads(raw).as_deref() != Some(target) => {
                    let full = target.strip_suffix(".md").unwrap_or(target);
                    let next = [title_of(target), full]
                        .into_iter()
                        .map(|target| format!("[[{target}{}]]", &inner[split..]))
                        .find(|next| leads(next).as_deref() == Some(target))?;
                    out.push_str(&next);
                    count += 1;
                }
                _ => out.push_str(raw),
            }
            rest = &rest[end..];
        }
        out.push_str(rest);
        Some((out, count))
    }

    fn value(&self, path: &str, value: &Value, title: bool, count: &mut usize) -> Option<Value> {
        let named = match (value, &self.titles) {
            (Value::String(text), Some((from, to)))
                if title && text.trim().to_lowercase() == *from =>
            {
                Some(to)
            }
            _ => None,
        };
        if let Some(to) = named {
            *count += 1;
            return Some(Value::String(to.clone()));
        }
        Some(match value {
            Value::String(text) => {
                let (text, found) = self.links(path, text)?;
                *count += found;
                Value::String(text)
            }
            // An unquoted `[[Name]]` is a list in a list to YAML.
            Value::Array(items)
                if matches!(&items[..], [Value::Array(inner)]
                    if matches!(&inner[..], [Value::String(_)])) =>
            {
                let name = items[0][0].as_str().unwrap_or_default();
                let (text, found) = self.links(path, &format!("[[{name}]]"))?;
                *count += found;
                serde_json::json!([[text[2..text.len() - 2]]])
            }
            Value::Array(items) => items
                .iter()
                .map(|item| self.value(path, item, title, count))
                .collect::<Option<_>>()?,
            Value::Object(map) => map
                .iter()
                .map(|(key, value)| Some((key.clone(), self.value(path, value, false, count)?)))
                .collect::<Option<_>>()?,
            other => other.clone(),
        })
    }

    /// Redirects the properties of one note and says how many changed.
    fn apply(
        &self,
        path: &str,
        source: &str,
        titles: &[String],
    ) -> Result<(String, usize), BulkError> {
        let end = join::body_start(source);
        if titles.is_empty() && !source[..end].contains("[[") {
            return Ok((source.to_owned(), 0));
        }
        let Ok(before) = join::values(source) else {
            // Unreadable properties hold no values; only a visible link to
            // the object that goes is in the way.
            return match self.links(path, &source[..end]) {
                Some((_, 0)) => Ok((source.to_owned(), 0)),
                _ => Err(at("unreadable_note", path)),
            };
        };
        let mut count = 0;
        let wanted = before
            .iter()
            .map(|(key, value)| {
                let value = self.value(path, value, titles.contains(key), &mut count)?;
                Some((key.clone(), value))
            })
            .collect::<Option<serde_json::Map<String, Value>>>()
            .ok_or_else(|| at("link_problems", path))?;
        if count == 0 {
            return Ok((source.to_owned(), 0));
        }
        // Only the names change where the quoting allows it.
        let (head, _) = self
            .links(path, &source[..end])
            .ok_or_else(|| at("link_problems", path))?;
        let mut text = format!("{head}{}", &source[end..]);
        if join::values(&text).is_err() {
            source.clone_into(&mut text);
        }
        let now = join::values(&text).map_err(|code| at(code, path))?;
        for (key, value) in &wanted {
            if now.get(key) != Some(value) {
                let splice = join::set_value(&text, key, value).map_err(|code| at(code, path))?;
                text = apply(&text, &splice);
            }
        }
        if join::values(&text).ok().as_ref() != Some(&wanted) {
            return Err(at("unsupported_frontmatter_layout", path));
        }
        Ok((text, count))
    }
}

/// The plural a definition gives, or the one its name makes.
fn plural_of(definition: &Definition) -> String {
    if definition.plural.is_empty() {
        pkm_objects::plural_of(&definition.name)
    } else {
        definition.plural.clone()
    }
}

/// The names inside one text that mean something else when two texts join.
#[derive(Default)]
struct Marks {
    footnotes: BTreeSet<String>,
    blocks: BTreeSet<String>,
    references: BTreeMap<String, String>,
    headings: BTreeSet<String>,
}

/// The lines of a text with whether they are inside a fenced code block, and
/// whether the last block is left open.
fn fenced(text: &str) -> (Vec<(&str, bool)>, bool) {
    let mut open: Option<(char, usize)> = None;
    let lines = text
        .split_inclusive('\n')
        .map(|line| {
            let inner = line.trim_start_matches(' ');
            let indent = line.len() - inner.len();
            let mark = inner.chars().next().filter(|c| matches!(c, '`' | '~'));
            let width = mark.map_or(0, |mark| inner.chars().take_while(|c| *c == mark).count());
            let rest = inner.get(width..).unwrap_or_default().trim();
            match open {
                Some((fence, size)) => {
                    if mark == Some(fence) && width >= size && rest.is_empty() && indent < 4 {
                        open = None;
                    }
                    (line, true)
                }
                None if width >= 3 && !(mark == Some('`') && rest.contains('`')) => {
                    open = mark.map(|mark| (mark, width));
                    (line, true)
                }
                None => (line, false),
            }
        })
        .collect();
    (lines, open.is_some())
}

/// The ranges of footnote labels in a line, outside inline code.
fn footnote_labels(line: &str) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(rest) = line.get(at..).filter(|rest| !rest.is_empty()) {
        if rest.starts_with('`') {
            let width = rest.len() - rest.trim_start_matches('`').len();
            let fence = &rest[..width];
            // Code runs to the next run of exactly as many backticks.
            let mut end = width;
            let close = loop {
                let Some(next) = rest[end..].find('`') else {
                    break None;
                };
                let start = end + next;
                let run = rest[start..].len() - rest[start..].trim_start_matches('`').len();
                if run == fence.len() {
                    break Some(start + run);
                }
                end = start + run;
            };
            at += close.unwrap_or(width);
        } else if let Some(label) = rest.strip_prefix("[^") {
            match label.find(']') {
                Some(end) if end > 0 && !label[..end].contains([' ', '\t', '[', '^']) => {
                    found.push((at + 2, at + 2 + end));
                    at += end + 3;
                }
                _ => at += 2,
            }
        } else if let Some(escaped) = rest.strip_prefix('\\') {
            at += 1 + escaped.chars().next().map_or(0, char::len_utf8);
        } else {
            at += rest.chars().next().map_or(1, char::len_utf8);
        }
    }
    found
}

fn rename_footnotes(text: &str, names: &BTreeMap<String, String>) -> String {
    if names.is_empty() {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    for (line, code) in fenced(text).0 {
        let mut at = 0;
        for (start, end) in if code {
            Vec::new()
        } else {
            footnote_labels(line)
        } {
            if let Some(name) = names.get(&line[start..end]) {
                out.push_str(&line[at..start]);
                out.push_str(name);
                at = end;
            }
        }
        out.push_str(&line[at..]);
    }
    out
}

impl Marks {
    fn of(body: &str) -> Result<Self, &'static str> {
        let (lines, open) = fenced(body);
        if open {
            // Text after it would become part of the code.
            return Err("open_code_block");
        }
        let mut marks = Self::default();
        for (line, code) in lines {
            if code {
                continue;
            }
            for (start, end) in footnote_labels(line) {
                marks.footnotes.insert(line[start..end].to_owned());
            }
            let text = line.trim();
            if let Some((before, id)) = text.rsplit_once('^')
                && !id.is_empty()
                && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
                && (before.is_empty() || before.ends_with(' '))
            {
                marks.blocks.insert(id.to_lowercase());
            }
            let level = text.len() - text.trim_start_matches('#').len();
            if (1..=6).contains(&level) && text[level..].starts_with(' ') {
                marks.headings.insert(text[level..].trim().to_owned());
            }
            if let Some(rest) = text.strip_prefix('[').filter(|rest| !rest.starts_with('^'))
                && let Some((label, to)) = rest.split_once("]:")
                && !label.is_empty()
            {
                marks
                    .references
                    .insert(label.to_lowercase(), to.trim().to_owned());
            }
        }
        Ok(marks)
    }
}
