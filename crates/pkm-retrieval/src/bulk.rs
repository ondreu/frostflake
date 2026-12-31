//! Changes to many objects at once: the dates the app keeps for an existing
//! notebook, splitting a type, merging two types, merging two objects, another
//! name or kind for a property, and the template a type starts from.
//! Pure: it takes the notebook's files and returns every edit, so the native
//! hosts and the browser preview and write the same bytes. What cannot be
//! done for every file is refused as a whole, with the file that is in the
//! way; nothing is left out silently.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    ops::Range,
};

use pkm_core::{Revision, companion::companion_owner, trash};
use pkm_objects::{
    Definition, PropertyKind, dates,
    join::{self, Difference, Pick},
    notebook::NotebookKind,
    rename::{self, Reach},
    schema::{
        ByteSplice, SchemaChange, TypeChangeMode, difference, plan_base_schema_edit,
        plan_link_retarget, plan_schema_edit, plan_template_schema_edit,
        plan_template_schema_edit_as, plan_type_frontmatter, property_kind_registry_word,
        property_type_text, set_property_type_beside, set_property_type_text,
    },
    value_kind,
};
use pkm_syntax::{Kind, NodeId, Tree};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{link_update, metadata};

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

/// The notes a property is renamed in: those a base lists. Which ones that
/// are is for the caller to say, who shows them.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct RenameScope {
    /// The base, or the note it is written in.
    pub base: String,
    /// The base's text when it is written in a note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fence: Option<String>,
    pub notes: Vec<String>,
    /// Notes that changed since the person agreed: left as they are, named.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skip: Vec<String>,
    /// What other bases list, for those that read the property too while some
    /// notes keep the old name.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub listed: Vec<ListedBase>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct ListedBase {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fence: Option<String>,
    pub notes: Vec<String>,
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
    /// Gives a property another name in every note, template and saved view,
    /// or in the notes one base lists.
    RenameProperty {
        key: String,
        to: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        only: Option<Box<RenameScope>>,
    },
    /// Makes a property another kind everywhere. Values that fit are written
    /// as the new kind; one that does not fit stays as it is and is named.
    ChangeKind {
        key: String,
        kind: PropertyKind,
        /// The type a link points at.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target: Option<String>,
        /// A link that holds several.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        many: bool,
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
        at: Some(shown(at)),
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

/// A base written in a note: where its text is, without the fence's lines. One
/// in a quote or a list has their marks between its lines and is left alone.
fn base_fences(source: &str) -> Vec<Range<usize>> {
    base_views(source)
        .filter_map(|view| {
            let start = view.as_ptr() as usize - source.as_ptr() as usize;
            let line = source[..start].rfind('\n').map_or(0, |at| at + 1);
            if !source[line..start].trim_matches(' ').is_empty() {
                return None;
            }
            let body = view.find('\n')? + 1;
            let end = view.trim_end().rfind('\n')? + 1;
            Some(start + body..start + end.max(body))
        })
        .collect()
}

/// The same lines, however they end.
fn same_text(a: &str, b: &str) -> bool {
    a.trim_end().lines().eq(b.trim_end().lines())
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
        PropertyKind::List => Some(
            pkm_objects::split_items(text)
                .map(|item| Value::String(item.to_owned()))
                .collect(),
        ),
    }
}

fn revision(source: &str) -> String {
    Revision::of(source.as_bytes()).to_string()
}

fn folder_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

/// The file a person knows: the canvas, drawing or table for the hidden note
/// with its properties.
fn shown(path: &str) -> String {
    companion_owner(path).unwrap_or_else(|| path.to_owned())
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
        BulkChange::RenameProperty { key, to, only } => match only {
            Some(only) => planner.rename_listed(key, to, only)?,
            None => planner.rename_property(key, to)?,
        },
        BulkChange::ChangeKind {
            key,
            kind,
            target,
            many,
        } => {
            planner.change_kind(key, *kind, target.as_deref(), *many)?;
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
    plan.objects.dedup();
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
    /// texts with their links as they are afterwards, when the files `added`
    /// are there too.
    fn move_to(
        &mut self,
        objects: &[&str],
        plural: &str,
        added: &[String],
    ) -> Result<(), BulkError> {
        let key = pkm_core::paths::path_key;
        let mut taken: HashSet<String> = self.vault.paths.iter().map(|path| key(path)).collect();
        for path in objects {
            // The properties of a canvas, drawing or table stay beside it.
            if companion_owner(path).is_some() {
                continue;
            }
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
        if self.moves.is_empty() && added.is_empty() {
            return Ok(());
        }
        let vault = self.vault;
        let moves = &self.moves;
        let moved = |path: &str| moves.get(path).map_or(path, String::as_str).to_owned();
        let links = link_update::plan_moved_links(&vault.notes, &vault.paths, &moved, added);
        let cards = link_update::plan_moved_cards(&vault.canvases, &vault.paths, moves);
        let starts = |link: &&link_update::LinkProblem| link.reason == "would_resolve_elsewhere";
        let starting = links.unwritten.iter().filter(starts);
        let refused = links.problems.iter().chain(&cards.problems).chain(starting);
        if let Some(problem) = refused.min_by_key(|problem| &problem.path) {
            return Err(at("link_problems", &problem.path));
        }
        let mut edits: BTreeMap<&str, Vec<&link_update::LinkEdit>> = BTreeMap::new();
        for edit in links.edits.iter().chain(&cards.edits) {
            edits.entry(&edit.path).or_default().push(edit);
        }
        let mut relinked = HashMap::new();
        for (path, source) in vault.notes.iter().chain(&vault.canvases) {
            if let Some(edits) = edits.get(moved(path).as_str()) {
                let text = link_update::apply_link_edits(source, edits);
                relinked.insert(path.as_str(), text);
            }
        }
        self.plan.links = links.edits.len() + cards.edits.len();
        self.relinked = relinked;
        self.notice_unwritten(&links);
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

    /// Links in properties that stay as they are, by the file they are of.
    fn notice_unwritten(&mut self, links: &link_update::LinkPlan) {
        for link in &links.unwritten {
            self.notice("link_unwritten", Some(&link.path), None);
        }
    }

    /// Counts what `path` holds as a changed object.
    fn changed(&mut self, path: &str) {
        self.plan.objects.push(shown(path));
    }

    fn notice(&mut self, code: &str, path: Option<&str>, name: Option<&str>) {
        self.plan.notices.push(BulkNotice {
            code: code.to_owned(),
            path: path.map(shown),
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
        // Nobody has the new name, so what the registry says about it is left
        // over from a property that is gone.
        let target = self.registered(to)?;
        let kind = |word: &String| pkm_objects::property_kind_from_registry(word);
        let fits = |known| target.as_ref().is_some_and(|to| kind(to) == kind(known));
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
                self.changed(path);
            }
        }
        if let Some(word) = &known {
            let mut next = set_property_type_text(self.vault.registry.as_deref(), key, None);
            if !fits(word) {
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

    /// The notes among `paths` get the new name, with everything that reads
    /// it there. A property of a type is renamed for the whole type.
    fn rename_listed(&mut self, key: &str, to: &str, only: &RenameScope) -> Result<(), BulkError> {
        self.own_property(key)?;
        self.own_property(to)?;
        if key == to || !rename::usable_name(to) {
            return Err(at("invalid_property", to));
        }
        let vault = self.vault;
        let set = |paths: &[String]| paths.iter().cloned().collect::<BTreeSet<_>>();
        let (listed, skip) = (set(&only.notes), set(&only.skip));
        let mut holders = Vec::new();
        let mut keep: BTreeSet<String> = BTreeSet::new();
        let mut taken: Vec<(&str, Option<String>)> = Vec::new();
        for (path, source) in &vault.notes {
            let start = join::body_start(source);
            let head = &source[..start];
            if !head.contains(key) && !head.contains(to) && !head.contains('\\') {
                continue;
            }
            let name = shown(path);
            let Ok(values) = join::values(source) else {
                if head.lines().any(|line| names_property(line, key)) {
                    if listed.contains(&name) {
                        self.notice("not_renamed", Some(path), None);
                    }
                    keep.insert(name);
                }
                continue;
            };
            if values.contains_key(to) {
                taken.push((path, dates::type_of(source)));
            }
            if !values.contains_key(key) {
                continue;
            }
            if skip.contains(&name) {
                self.notice("changed_meanwhile", Some(path), None);
                keep.insert(name);
            } else {
                holders.push((path.as_str(), source.as_str(), dates::type_of(source)));
            }
        }
        let has = |definition: &Definition, key: &str| {
            definition
                .properties
                .iter()
                .any(|property| property.key == key)
        };
        let mut types: BTreeMap<String, &str> = BTreeMap::new();
        for (path, _, kind) in &holders {
            if listed.contains(&shown(path))
                && let Some((template, definition)) = kind
                    .as_ref()
                    .and_then(|kind| self.types.iter().find(|(_, d)| d.name == *kind))
                && has(definition, key)
            {
                if has(definition, to) {
                    return Err(at("property_exists", template));
                }
                types.insert(definition.name.clone(), template);
            }
        }
        if !types.is_empty() && !pkm_objects::valid_property_key(to) {
            return Err(at("invalid_property", to));
        }
        let of_type = |kind: &Option<String>| kind.as_ref().is_some_and(|k| types.contains_key(k));
        // Two properties never become one without anybody being asked.
        if let Some((path, _)) = taken
            .iter()
            .find(|(path, kind)| listed.contains(&shown(path)) || of_type(kind))
        {
            return Err(at("property_exists", path));
        }
        let mut renamed: BTreeSet<String> = BTreeSet::new();
        for (path, source, kind) in holders {
            let name = shown(path);
            let defines = types.values().any(|template| *template == path);
            if !defines && !listed.contains(&name) && !of_type(&kind) {
                keep.insert(name);
                continue;
            }
            let edit = if defines {
                let rename = SchemaChange::Rename {
                    key: key.to_owned(),
                    to: to.to_owned(),
                };
                plan_template_schema_edit(source, &rename)
                    .map_err(|code| at(code, path))?
                    .splice
            } else {
                match rename::rename_in_note(source, key, to) {
                    Ok(edit) => edit,
                    Err(_) => {
                        self.notice("not_renamed", Some(path), None);
                        keep.insert(name);
                        continue;
                    }
                }
            };
            let Some(splice) = edit else { continue };
            self.write(path, source, &apply(source, &splice));
            if !defines && !self.is_further(path, source) {
                self.changed(path);
            }
            renamed.insert(name);
        }
        for name in types.keys() {
            self.notice("type_follows", None, Some(name));
        }
        self.rename_kind(key, to, keep.is_empty())?;
        self.rename_views(key, to, only, &renamed, &keep)
    }

    /// The new name is the same kind of property; the old one is forgotten
    /// once nobody has it.
    fn rename_kind(&mut self, key: &str, to: &str, forget: bool) -> Result<(), BulkError> {
        let Some(text) = self.vault.registry.as_deref() else {
            return Ok(());
        };
        let word = |key| property_type_text(text, key).map_err(|_| BulkError::from("invalid_json"));
        let Some(known) = word(key)? else {
            return Ok(());
        };
        let mut next = text.to_owned();
        match word(to)? {
            Some(target) => {
                let kind = |word: &str| pkm_objects::property_kind_from_registry(word);
                if kind(&known) != kind(&target) {
                    return Err(at("property_kind_conflict", to));
                }
            }
            None => next = set_property_type_beside(&next, key, to, Some(&known)),
        }
        if forget {
            next = set_property_type_beside(&next, key, key, None);
        }
        self.write_registry(Some(next));
        Ok(())
    }

    fn rename_views(
        &mut self,
        key: &str,
        to: &str,
        only: &RenameScope,
        renamed: &BTreeSet<String>,
        keep: &BTreeSet<String>,
    ) -> Result<(), BulkError> {
        let vault = self.vault;
        let everywhere = keep.is_empty();
        let own = |path: &str, fence: Option<&str>| {
            path == only.base
                && match (&only.fence, fence) {
                    (None, None) => true,
                    (Some(own), Some(text)) => same_text(own, text),
                    _ => false,
                }
        };
        // The base's text afterwards; nothing when it stays as it is.
        let follow =
            |view: &str, path: &str, fence: bool| -> Result<Option<String>, &'static str> {
                let in_renamed = fence && renamed.contains(path);
                let is_own = own(path, fence.then_some(view));
                let reach = Reach {
                    this: everywhere || in_renamed,
                    others: everywhere,
                    label: is_own,
                };
                let next = rename::rename_in_base(view, key, to, reach);
                if is_own {
                    return next.map(Some).ok_or("view_not_changed");
                }
                let full = Reach {
                    this: true,
                    others: true,
                    label: false,
                };
                let reads = match rename::rename_in_base(view, key, to, full) {
                    Some(text) => text != view,
                    None => view.lines().any(|line| names_property(line, key)),
                };
                if !reads {
                    return Ok(None);
                }
                if !everywhere {
                    let listed = only.listed.iter().find(|listed| {
                        listed.path == path
                            && match &listed.fence {
                                Some(text) => fence && same_text(text, view),
                                None => !fence,
                            }
                    });
                    let Some(listed) = listed else {
                        return Err("view_unsure");
                    };
                    let some =
                        |of: &BTreeSet<String>| listed.notes.iter().any(|path| of.contains(path));
                    if !some(renamed) && !(in_renamed && view.contains("this")) {
                        return Ok(None);
                    }
                    if some(keep) || !some(renamed) {
                        return Err("view_mixed");
                    }
                }
                next.map(Some).ok_or("view_not_changed")
            };
        let mut found = false;
        for (path, source) in &vault.bases {
            found |= own(path, None);
            match follow(source, path, false) {
                Ok(Some(text)) => self.write(path, source, &text),
                Ok(None) => {}
                Err(code) if own(path, None) => return Err(at(code, path)),
                Err(code) => self.notice(code, Some(path), None),
            }
        }
        for (path, source) in &vault.notes {
            if !source.contains("base") {
                continue;
            }
            let mut edits = Vec::new();
            for place in base_fences(source) {
                let view = &source[place.clone()];
                let is_own = own(path, Some(view));
                found |= is_own;
                match follow(view, path, true) {
                    Ok(Some(text)) => edits.push((place, text)),
                    Ok(None) => {}
                    Err(code) if is_own => return Err(at(code, path)),
                    Err(code) => self.notice(code, Some(path), None),
                }
            }
            if edits.is_empty() {
                continue;
            }
            // Its property may have changed already.
            let written = self.plan.files.iter().position(|file| file.path == *path);
            let before = written.and_then(|at| self.plan.files.remove(at).splice);
            let mut text = source.clone();
            for (place, next) in edits.into_iter().rev() {
                text.replace_range(place, &next);
            }
            if let Some(splice) = before {
                text = apply(&text, &splice);
            }
            self.write(path, source, &text);
        }
        if found {
            Ok(())
        } else {
            Err(at("view_not_found", &only.base))
        }
    }

    fn change_kind(
        &mut self,
        key: &str,
        kind: PropertyKind,
        target: Option<&str>,
        many: bool,
    ) -> Result<(), BulkError> {
        self.own_property(key)?;
        if kind != PropertyKind::Link && target.is_some() || many && kind != PropertyKind::Link {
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
            let fitted = as_kind(&value, value_kind(kind, many));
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
                    many,
                    preset: None,
                };
                let edit =
                    plan_template_schema_edit(&text, &define).map_err(|code| at(code, path))?;
                if let Some(splice) = edit.splice {
                    text = apply(&text, &splice);
                }
            } else if !template && text != source {
                self.changed(path);
            }
            self.write(path, source, &text);
        }
        let word = match kind {
            PropertyKind::Date if timed => "datetime",
            kind => property_kind_registry_word(value_kind(kind, many)),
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
        let property = definition.properties.iter().find(|p| p.key == key);
        if property.is_some_and(|property| !fits(property.kind)) {
            return Err(at("property_kind_conflict", key));
        }
        let own = property.is_some_and(|p| p.own || p.kind == PropertyKind::Link && !p.many);
        if !own && self.registered(key)?.is_some_and(|word| word != "text") {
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
                self.changed(path);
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
        // What the rest of the vault means something else by: there the types
        // that get it say themselves that it is a date.
        let mut own = Vec::new();
        for key in dates::DATES {
            let kind = |word: String| pkm_objects::property_kind_from_registry(&word);
            let other = |property: &pkm_objects::DefinitionProperty| {
                property.key == key
                    && property.kind != PropertyKind::Date
                    && !property.own
                    && property.preset.is_some()
            };
            if match self.registered(key)? {
                Some(word) => kind(word) != PropertyKind::Date,
                None => self
                    .types
                    .iter()
                    .any(|(_, d)| d.properties.iter().any(other)),
            } {
                own.push(key);
            }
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
                            many: false,
                            auto: true,
                        };
                        let edit = plan_template_schema_edit(&text, &add)
                            .map_err(|code| at(code, template))?;
                        if let Some(splice) = edit.splice {
                            text = apply(&text, &splice);
                        }
                    }
                }
                if own.contains(&key) {
                    text = join::say_date(&text, key).map_err(|e| at(e, template))?;
                }
                missing.push(key);
            }
            let before = self.texts[template];
            self.write(template, before, &text);
            wanted.insert(name, missing);
        }
        let kinds: Vec<(&str, &str)> = dates::DATES
            .into_iter()
            .filter(|key| keys.iter().any(|wanted| wanted == key) && !own.contains(key))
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
                    many: false,
                    auto: true,
                };
                let edit = plan_schema_edit(&text, &add).map_err(|code| at(code, path))?;
                if let Some(splice) = edit.splice {
                    text = apply(&text, &splice);
                }
            }
            if text != source {
                self.changed(path);
                self.write(path, source, &text);
            }
        }
        Ok(())
    }

    fn selected(&self, path: &str, source: &str, select: &Selection) -> Result<bool, BulkError> {
        Ok(match select {
            Selection::Paths { paths } => {
                let name = shown(path);
                paths.iter().any(|wanted| wanted == path || *wanted == name)
            }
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
        let file = pkm_objects::template_file_name(name).ok_or("invalid_type")?;
        let path = if self.vault.templates.is_empty() {
            file
        } else {
            format!("{}/{file}", self.vault.templates)
        };
        let base_path = NotebookKind::Objects.file_path(&format!("{plural}.base"), None);
        self.move_to(&taken, plural, &[path.clone(), base_path.clone()])?;
        for path in taken {
            let text = self.text(path);
            let edit = plan_schema_edit(&text, &rename).map_err(|code| at(code, path))?;
            let splice = edit.splice.ok_or_else(|| at("unreadable_note", path))?;
            self.write(path, self.texts[path], &apply(&text, &splice));
            self.changed(path);
        }
        let made = join::split_definition(&self.text(template), name, plural)
            .map_err(|code| at(code, template))?;
        if let Selection::Paths { paths } = select
            && let Some(gone) = paths
                .iter()
                .find(|path| !self.plan.objects.contains(&shown(path)))
        {
            // Changed or removed since it was ticked.
            return Err(at("not_this_type", gone));
        }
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
        self.create(base_path, base)?;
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
        self.move_to(&moving, &plural_of(&target), &[])?;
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
                many: property.many,
                auto: property.auto,
            };
            add.validate().map_err(|code| at(code, key))?;
            let own = property.own.then_some(property.kind);
            let edit = plan_template_schema_edit_as(&into_text, &add, own)
                .map_err(|code| at(code, template))?;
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
                many: false,
                preset: None,
            };
            define.validate().map_err(|code| at(code, to))?;
            let own = known.own.then_some(known.kind);
            let edit = plan_template_schema_edit_as(&into_text, &define, own)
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
            self.changed(path);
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
            // Only a note with the word can hold a view, so only it is parsed.
            let views = source.contains("base") && source.lines().any(asks);
            if views && base_views(source).any(|view| view.lines().any(asks)) {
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
        self.notice_unwritten(&links);
        self.plan.links = links.edits.iter().filter(|edit| edit.path != other).count();
        let mut edits: BTreeMap<&str, Vec<&link_update::LinkEdit>> = BTreeMap::new();
        for edit in &links.edits {
            edits.entry(&edit.path).or_default().push(edit);
        }
        let linked = |path: &str, source: &str| match edits.get(path) {
            Some(edits) => link_update::apply_link_edits(source, edits),
            None => source.to_owned(),
        };
        let renamed_title = BareTitle {
            from: title_of(other).to_lowercase(),
            to: title_of(keep).to_owned(),
        };
        // Another note of the name may be the one a bare title means.
        let title = title_of(other).to_lowercase();
        let named = |path: &str| title_of(path).to_lowercase() == title;
        let notes = &self.vault.notes;
        let alone = notes.iter().filter(|(path, _)| named(path)).count() == 1;
        let title = alone.then_some(title.as_str());
        let titles = |source: &str| self.title_keys(source, kind.as_deref(), title);
        let (mine, own) = renamed_title.apply(keep, &linked(keep, first), &titles(first))?;
        let (mut theirs, _) =
            renamed_title.apply(other, &linked(other, second), &titles(second))?;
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
            // The line that closes the properties may be the last one.
            if !text.is_empty() && !text.ends_with('\n') {
                text.push_str(eol);
            }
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
        self.changed(keep);
        self.changed(other);

        let sources = self.vault.notes.iter().chain(&self.vault.canvases);
        for (path, source) in sources {
            if path != keep && path != other {
                let mut text = linked(path, source);
                if path.ends_with(".md") {
                    let titles = self.title_keys(source, kind.as_deref(), title);
                    let (next, found) = renamed_title.apply(path, &text, &titles)?;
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

/// Replaces the bare title of an object that goes, where a link property names
/// its object without brackets. That is no link, so the link planner leaves it.
struct BareTitle {
    /// In lower case.
    from: String,
    to: String,
}

impl BareTitle {
    fn value(&self, value: &Value, count: &mut usize) -> Value {
        match value {
            Value::String(text) if text.trim().to_lowercase() == self.from => {
                *count += 1;
                Value::String(self.to.clone())
            }
            Value::Array(items) => items.iter().map(|item| self.value(item, count)).collect(),
            other => other.clone(),
        }
    }

    /// Renames the title under `keys` in one note and says how many it had.
    fn apply(
        &self,
        path: &str,
        source: &str,
        keys: &[String],
    ) -> Result<(String, usize), BulkError> {
        // Unreadable properties hold no values.
        let Some(before) = (!keys.is_empty())
            .then(|| join::values(source).ok())
            .flatten()
        else {
            return Ok((source.to_owned(), 0));
        };
        let mut count = 0;
        let mut wanted = before.clone();
        let mut text = source.to_owned();
        for key in keys {
            let Some(value) = before.get(key) else {
                continue;
            };
            let next = self.value(value, &mut count);
            if next != *value {
                let splice = join::set_value(&text, key, &next).map_err(|code| at(code, path))?;
                text = apply(&text, &splice);
                wanted.insert(key.clone(), next);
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

/// The saved views written into a note, as blocks of code.
fn base_views(source: &str) -> impl Iterator<Item = &str> {
    let tree = pkm_syntax::parse(source);
    let fences: Vec<Range<usize>> = tree
        .nodes()
        .filter(|id| tree.kind(*id) == Kind::Fence)
        .filter(|id| tree.detail(*id).is_some_and(|info| info.trim() == "base"))
        .map(|id| tree.range(id))
        .collect();
    fences.into_iter().map(|range| &source[range])
}

/// The names inside one text that mean something else when two texts join.
#[derive(Default)]
struct Marks {
    footnotes: BTreeSet<String>,
    blocks: BTreeSet<String>,
    references: BTreeMap<String, String>,
    headings: BTreeSet<String>,
}

/// Where the names of footnotes stand in a text: at their marks, at their
/// texts, and in a mark whose text is missing, which a joined one could find.
fn footnote_labels(text: &str, tree: &Tree) -> Vec<Range<usize>> {
    let mut found = Vec::new();
    for id in tree.nodes() {
        let range = tree.range(id);
        let raw = &text[range.clone()];
        let mut at = 0;
        match tree.kind(id) {
            Kind::FootnoteReference | Kind::FootnoteDefinition | Kind::Text => {
                while let Some(open) = raw[at..].find("[^").map(|open| at + open + 2) {
                    let Some(close) = raw[open..].find(']').map(|close| open + close) else {
                        break;
                    };
                    at = close;
                    if close > open && !raw[open..close].contains([' ', '\t', '[', '^', '\n']) {
                        found.push(range.start + open..range.start + close);
                    }
                    // What stands in a footnote's text is a node of its own.
                    if tree.kind(id) != Kind::Text {
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    found.sort_by_key(|range| range.start);
    found.dedup();
    found
}

fn rename_footnotes(text: &str, names: &BTreeMap<String, String>) -> String {
    let mut out = text.to_owned();
    if names.is_empty() {
        return out;
    }
    let labels = footnote_labels(text, &pkm_syntax::parse(text));
    for range in labels.into_iter().rev() {
        if let Some(name) = names.get(&text[range.clone()]) {
            out.replace_range(range, name);
        }
    }
    out
}

impl Marks {
    fn of(body: &str) -> Result<Self, &'static str> {
        let tree = pkm_syntax::parse(body);
        let mut marks = Self::default();
        for range in footnote_labels(body, &tree) {
            marks.footnotes.insert(body[range].to_owned());
        }
        for heading in pkm_syntax::query::headings(body, &tree) {
            marks.headings.insert(heading.text);
        }
        let is_name =
            |id: &str| !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
        // What a quote leaves open ends with the quote.
        let quoted = |id: NodeId| {
            std::iter::successors(tree.parent(id), |id| tree.parent(*id))
                .any(|id| matches!(tree.kind(id), Kind::Quote | Kind::Callout))
        };
        for id in tree.nodes() {
            let raw = &body[tree.range(id)];
            match tree.kind(id) {
                // Text after a block that is never closed would become part of it.
                Kind::Unknown
                    if ["```", "~~~", "$$", "%%"]
                        .iter()
                        .any(|open| raw.starts_with(open))
                        && !quoted(id) =>
                {
                    return Err("open_code_block");
                }
                Kind::HtmlBlock if raw.starts_with("<!--") && !raw.contains("-->") => {
                    return Err("open_code_block");
                }
                Kind::BlockId => {
                    marks.blocks.extend(tree.detail(id).map(str::to_lowercase));
                }
                // On a line of its own it names the block above.
                Kind::Paragraph => marks.blocks.extend(
                    raw.lines()
                        .filter_map(|line| line.trim().strip_prefix('^'))
                        .filter(|id| is_name(id))
                        .map(str::to_lowercase),
                ),
                Kind::ReferenceDefinition => {
                    if let Some((label, to)) = raw
                        .trim_start_matches('[')
                        .split_once("]:")
                        .filter(|(label, _)| !label.is_empty())
                    {
                        marks
                            .references
                            .insert(label.to_lowercase(), to.trim().to_owned());
                    }
                }
                _ => {}
            }
        }
        Ok(marks)
    }
}

#[cfg(test)]
mod tests {
    use super::base_fences;

    #[test]
    fn bases_are_found_where_the_core_sees_a_block_of_code() {
        let note = "# A\r\n\r\n```base\r\nviews: []\r\n```\r\n\r\n````md\n```base\nnot this\n```\n````\n\n<!--\n```base\nnor this\n```\n-->\n\n> ```base\n> quoted\n> ```\n\n~~~ base\nX.base\n~~~\n\n```base\n```\n\n```base\nopen\n";
        let found: Vec<&str> = base_fences(note)
            .into_iter()
            .map(|range| &note[range])
            .collect();
        assert_eq!(found, ["views: []\r\n", "X.base\n", ""]);
    }
}
