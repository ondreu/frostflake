//! From the person's answer to the exact files of the new notebook.
//!
//! Every source file gets one place in the copy. Notes change only in their
//! properties and in links that have to follow a moved file.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use pkm_objects::{
    ObjectType, Property, PropertyKind,
    notebook::{NotebookKind, file_wrapper},
};
use pkm_retrieval::link_update::{TreeMove, plan_tree_links};
use pkm_template::file_name_part;
use serde_json::Value;

use super::{
    detect::{self, Detection, Verdict, in_part},
    facts::{self, Gathered, Note, Role, folder},
    front::{self, Edit},
    model::{Choices, Notice, ObjectsPlan, PlannedType, PropertyMap, kind_from, kind_word},
    words::kind_key,
};
use crate::{
    Counts, ImportError, ImportPlan, PlannedFile,
    plan::{self, Prepared, broken_targets, by_path, edited, is_canvas, is_markdown, key},
    source::{self, Snapshot, SourceEntry},
};

/// Folders an object notebook keeps for other files.
const TAKEN: [&str; 6] = [
    "Templates",
    "Views",
    "Tables",
    "Drawings",
    "Canvases",
    "Attachments",
];

fn refuse<T>(message: String) -> Result<T, ImportError> {
    Err(ImportError(message))
}

/// One type the person chose, with the notes that will be one.
struct Chosen {
    name: String,
    plural: Option<String>,
    icon: Option<String>,
    /// The kind it was suggested as, for its icon and property names.
    key: String,
    members: Vec<usize>,
    properties: Vec<PropertyMap>,
}

/// The type of each note, by its index in the gathered notes.
fn assign(
    choices: &Choices,
    found: &Detection,
    notes: &[Note<'_>],
) -> Result<(Vec<Chosen>, Vec<Option<usize>>), ImportError> {
    let mut chosen: Vec<Chosen> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut take = |name: &str, key: &str| -> Result<usize, ImportError> {
        let name = name.trim();
        if !pkm_objects::valid_type_name(name) || file_name_part(name) != name {
            return refuse(format!(
                "“{name}” cannot be a type name. Use letters, numbers and spaces."
            ));
        }
        if name.eq_ignore_ascii_case("file") {
            return refuse("“File” is the type of attachments. Choose another name.".to_owned());
        }
        let at = *index.entry(plan::key(name)).or_insert_with(|| {
            // A built-in type keeps its own spelling.
            let built_in = pkm_objects::object_notebook_types();
            let name = built_in
                .types()
                .iter()
                .find(|kind| kind.name.eq_ignore_ascii_case(name))
                .map_or(name, |kind| &kind.name)
                .to_owned();
            chosen.push(Chosen {
                name,
                plural: None,
                icon: None,
                key: key.to_owned(),
                members: Vec::new(),
                properties: Vec::new(),
            });
            chosen.len() - 1
        });
        Ok(at)
    };
    let known = found.kinds();
    let mut wholes: HashMap<&str, (usize, bool)> = HashMap::new();
    let mut parts: Vec<(&str, &str, usize, bool)> = Vec::new();
    let mut looks: Vec<(usize, &super::model::TypeChoice)> = Vec::new();
    for choice in &choices.types {
        let first = choice.from.first().map_or("", |from| &from.suggestion);
        let at = take(&choice.name, first)?;
        looks.push((at, choice));
        for from in &choice.from {
            if !known.contains(from.suggestion.as_str()) {
                return refuse(format!(
                    "“{}” is not one of the suggestions for these notes.",
                    from.suggestion
                ));
            }
            match &from.part {
                Some(part) => parts.push((&from.suggestion, part, at, from.include_unsure)),
                None => {
                    wholes
                        .entry(&from.suggestion)
                        .or_insert((at, from.include_unsure));
                }
            }
        }
    }
    let mut types: Vec<Option<usize>> = Vec::with_capacity(notes.len());
    for (note, verdict) in notes.iter().zip(&found.verdicts) {
        let (kind, unsure) = match verdict {
            Verdict::Sure(kind) => (kind.as_str(), false),
            Verdict::Unsure(kind) => (kind.as_str(), true),
            Verdict::Plain | Verdict::Torn(_) => {
                types.push(None);
                continue;
            }
        };
        let part = parts.iter().find(|(of, part, _, include)| {
            *of == kind && (*include || !unsure) && in_part(note, part)
        });
        let whole = wholes
            .get(kind)
            .filter(|(_, include)| *include || !unsure)
            .map(|(at, _)| *at);
        types.push(part.map(|(_, _, at, _)| *at).or(whole));
    }
    let by_source: HashMap<&str, usize> = notes
        .iter()
        .enumerate()
        .map(|(at, note)| (note.source, at))
        .collect();
    for (path, name) in &choices.notes {
        let Some(&at) = by_source.get(path.as_str()) else {
            return refuse(format!("There is no note “{path}” in the source."));
        };
        if matches!(notes[at].role, Role::Template | Role::Drawing) {
            return refuse(format!("“{path}” is a template or a drawing, not a note."));
        }
        types[at] = match name {
            Some(name) => Some(take(name, &kind_key(name))?),
            None => None,
        };
    }
    // “Note” is what a plain note is called: nothing about it changes.
    for kind in &mut types {
        kind.take_if(|kind| chosen[*kind].name == "Note");
    }
    for (at, choice) in looks {
        let kind = &mut chosen[at];
        if kind.plural.is_none() {
            kind.plural = choice.plural.as_deref().map(|text| text.trim().to_owned());
        }
        if kind.icon.is_none() {
            kind.icon.clone_from(&choice.icon);
        }
    }
    for (at, kind) in types.iter().enumerate() {
        if let Some(kind) = kind {
            chosen[*kind].members.push(at);
        }
    }
    Ok((chosen, types))
}

/// The properties of a chosen type, with the person's changes.
fn map_properties(
    chosen: &mut Chosen,
    choices: &Choices,
    notes: &[Note<'_>],
    kinds: &BTreeMap<String, PropertyKind>,
) -> Result<HashSet<String>, ImportError> {
    chosen.properties = detect::properties(&chosen.key, &chosen.members, notes, kinds);
    let mut set_by_hand = HashSet::new();
    let changes = choices
        .types
        .iter()
        .filter(|kind| key(kind.name.trim()) == key(&chosen.name))
        .flat_map(|kind| &kind.properties);
    for change in changes {
        if let Some(to) = &change.to {
            let reserved = pkm_template::VARIABLES.contains(&to.as_str())
                || matches!(to.as_str(), "frostflake");
            if reserved {
                return refuse(format!(
                    "“{to}” is a name the app uses itself. Choose another property name."
                ));
            }
            if !pkm_objects::valid_property_key(to) {
                return refuse(format!(
                    "“{to}” cannot be a property name. Use letters a to z, numbers, - and _, starting with a letter."
                ));
            }
        }
        let kind = match change.kind.as_deref() {
            Some(word) => Some(match kind_from(word) {
                Some(kind) => kind,
                None => return refuse(format!("“{word}” is not a kind of property.")),
            }),
            None => None,
        };
        // A key none of the type's notes has any more changes nothing.
        if let Some(map) = chosen
            .properties
            .iter_mut()
            .find(|map| map.from == change.from)
        {
            map.to.clone_from(&change.to);
            if let Some(kind) = kind {
                map.kind = kind_word(kind);
                if kind != PropertyKind::Text {
                    map.choices.clear();
                }
                set_by_hand.extend(change.to.clone());
            }
        }
    }
    Ok(set_by_hand)
}

fn registry_word(kind: PropertyKind) -> &'static str {
    pkm_objects::schema::property_kind_registry_word(kind)
}

/// What a link property points at: the type most of its links lead to.
fn link_target(
    from: &str,
    members: &[usize],
    notes: &[Note<'_>],
    types: &[Option<usize>],
    chosen: &[Chosen],
) -> Option<String> {
    let from = from.to_lowercase();
    let mut votes: BTreeMap<&str, usize> = BTreeMap::new();
    for &at in members {
        for (name, target) in &notes[at].roles {
            if *name == from
                && let Some(kind) = types[*target]
            {
                *votes.entry(&chosen[kind].name).or_default() += 1;
            }
        }
    }
    votes
        .into_iter()
        .max_by_key(|(_, count)| *count)
        .map(|(name, _)| name.to_owned())
}

/// The types of the new notebook: every built-in one, and the person's.
fn define(
    chosen: &[Chosen],
    choices: &Choices,
    by_hand: &HashSet<String>,
    notes: &[Note<'_>],
    types: &[Option<usize>],
    found: &Detection,
) -> Result<Vec<ObjectType>, ImportError> {
    let mut all: Vec<ObjectType> = pkm_objects::object_notebook_types().types().to_vec();
    for kind in chosen {
        let (_, plural, icon, _) = found.name(&kind.key);
        let at = all.iter().position(|known| known.name == kind.name);
        let at = at.unwrap_or_else(|| {
            let suggested = key(&found.name(&kind.key).0) == key(&kind.name);
            all.push(ObjectType {
                name: kind.name.clone(),
                plural: if suggested {
                    plural
                } else {
                    pkm_objects::plural_of(&kind.name)
                },
                icon,
                template: format!("Templates/{}.md", kind.name),
                file_name: "{{title}}".to_owned(),
                ..ObjectType::default()
            });
            all.len() - 1
        });
        let known = &mut all[at];
        if let Some(plural) = kind.plural.as_ref().filter(|plural| !plural.is_empty()) {
            let fixed = matches!(known.name.as_str(), "Note" | "Daily" | "Inbox item");
            if !fixed {
                if !pkm_objects::valid_type_name(plural) || file_name_part(plural) != *plural {
                    return refuse(format!(
                        "“{plural}” cannot be the name of a group of notes. Use letters, numbers and spaces."
                    ));
                }
                known.plural.clone_from(plural);
            }
        }
        if let Some(icon) = &kind.icon {
            let fine = !icon.is_empty()
                && icon.len() <= 64
                && icon.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
            if !fine {
                return refuse(format!("“{icon}” is not an icon."));
            }
            known.icon.clone_from(icon);
        }
        known.folder.clone_from(&known.plural);
        known.base = NotebookKind::Objects.type_base(known);

        let before = std::mem::take(&mut known.properties);
        let mut keys = HashSet::new();
        for map in &kind.properties {
            let Some(to) = map.to.as_ref().filter(|to| keys.insert((*to).clone())) else {
                continue;
            };
            let shipped = before.iter().find(|property| property.key == *to);
            let kind_of = kind_from(&map.kind).unwrap_or_default();
            // A list the type keeps as links to objects stays that.
            let many =
                kind_of == PropertyKind::List && shipped.is_some_and(|property| property.many);
            let kind_of = if many { PropertyKind::Link } else { kind_of };
            let target = (kind_of == PropertyKind::Link).then(|| {
                link_target(&map.from, &kind.members, notes, types, chosen)
                    .or_else(|| shipped.and_then(|property| property.target.clone()))
                    .unwrap_or_else(|| "Note".to_owned())
            });
            let small = kind.members.iter().all(|at| {
                notes[*at]
                    .prop(&map.from)
                    .and_then(Value::as_f64)
                    .is_none_or(|value| (0.0..=5.0).contains(&value))
            });
            known.properties.push(Property {
                key: to.clone(),
                kind: kind_of,
                target,
                default: None,
                choices: (!map.choices.is_empty()).then(|| map.choices.clone()),
                stars: shipped
                    .and_then(|property| property.stars)
                    .filter(|_| small && kind_of == PropertyKind::Number),
                // The app keeps dates only where the person says so.
                auto: false,
                many,
            });
        }
        if known.properties.is_empty() {
            known.properties = before;
        }
    }

    // One folder per type, and none of them one the notebook needs.
    let mut plurals: HashMap<String, &str> = HashMap::new();
    for kind in &all {
        if TAKEN.iter().any(|name| key(name) == key(&kind.plural)) {
            return refuse(format!(
                "“{}” is a folder every notebook has. Choose another plural for {}.",
                kind.plural, kind.name
            ));
        }
        if let Some(other) = plurals.insert(key(&kind.plural), &kind.name) {
            return refuse(format!(
                "{other} and {} are both called “{}” in the plural. Change one, or give both types the same name to merge them.",
                kind.name, kind.plural
            ));
        }
    }

    // A property has one kind in the whole notebook. What the person set
    // wins, then what most of their notes have.
    let mut votes: BTreeMap<&str, BTreeMap<&str, (usize, PropertyKind)>> = BTreeMap::new();
    for kind in chosen {
        for map in &kind.properties {
            if let (Some(to), Some(as_kind)) = (&map.to, kind_from(&map.kind)) {
                let asked = choices
                    .types
                    .iter()
                    .filter(|choice| key(choice.name.trim()) == key(&kind.name))
                    .flat_map(|choice| &choice.properties)
                    .any(|change| change.to.as_ref() == Some(to) && change.kind.is_some());
                let weight = if by_hand.contains(to) && asked {
                    usize::MAX / 2
                } else {
                    map.notes
                };
                let vote = votes
                    .entry(to)
                    .or_default()
                    .entry(registry_word(as_kind))
                    .or_insert((0, as_kind));
                vote.0 = vote.0.saturating_add(weight);
            }
        }
    }
    let settled: BTreeMap<&str, PropertyKind> = votes
        .into_iter()
        .filter_map(|(name, votes)| {
            let (_, kind) = votes.into_values().max_by_key(|(count, _)| *count)?;
            Some((name, kind))
        })
        .collect();
    for kind in &mut all {
        for property in &mut kind.properties {
            if let Some(chosen) = settled.get(property.key.as_str())
                && registry_word(*chosen) != property.registry_word()
            {
                property.kind = if *chosen == PropertyKind::Link {
                    PropertyKind::Text
                } else {
                    *chosen
                };
                property.target = None;
                property.default = None;
                property.drop_unfit_hints();
            }
        }
        kind.view.columns = kind
            .properties
            .iter()
            .map(|property| property.key.clone())
            .collect();
    }
    Ok(all)
}

/// Gives every file a name no other has, whatever the letters' case.
#[derive(Default)]
struct Names(HashSet<String>);

impl Names {
    fn reserve(&mut self, path: &str) {
        self.0.insert(key(path));
    }

    /// `place/name`, or with the folder it came from: `Index (Health).md`.
    fn place(&mut self, place: &str, stem: &str, ext: &str, from: &str) -> String {
        let plain = format!("{place}/{stem}{ext}");
        if self.0.insert(key(&plain)) {
            return plain;
        }
        let from = file_name_part(from.rsplit('/').next().unwrap_or(from));
        let base = if from.is_empty() {
            stem.to_owned()
        } else {
            format!("{stem} ({from})")
        };
        let mut count = usize::from(from.is_empty()) + 1;
        loop {
            let name = if count == 1 {
                format!("{place}/{base}{ext}")
            } else {
                format!("{place}/{base} {count}{ext}")
            };
            if self.0.insert(key(&name)) {
                return name;
            }
            count += 1;
        }
    }
}

/// What will happen to one source file.
struct Fate<'a> {
    entry: &'a SourceEntry,
    note: Option<usize>,
    /// The type written into the note's properties.
    object_type: Option<String>,
    template: bool,
    kind: &'static str,
    destination: String,
}

fn safe_name(name: &str) -> (String, String) {
    let lower = name.to_ascii_lowercase();
    let (stem, ext) = if lower.ends_with(".excalidraw.md") {
        name.split_at(name.len() - ".excalidraw.md".len())
    } else {
        plan::split_ext(name)
    };
    let mut safe = file_name_part(stem);
    if safe.is_empty() {
        "Untitled".clone_into(&mut safe);
    }
    let tail = file_name_part(ext.trim_start_matches('.'));
    let tail = tail.trim_start_matches('_');
    if tail.is_empty() {
        (safe, String::new())
    } else {
        (safe, format!(".{tail}"))
    }
}

/// Whether a query or view names something this import moved or renamed.
fn names_moved(text: &str, renamed: &BTreeSet<String>) -> bool {
    renamed.iter().any(|name| {
        text.match_indices(name.as_str()).any(|(at, _)| {
            let edge = |c: Option<char>| !c.is_some_and(|c| c.is_alphanumeric() || c == '_');
            edge(text[..at].chars().next_back()) && edge(text[at + name.len()..].chars().next())
        })
    })
}

fn stale_query(text: &str, renamed: &BTreeSet<String>) -> bool {
    let mut open: Option<usize> = None;
    for line in pkm_syntax::front::line_ranges(text, 0..text.len()) {
        let mark = text[line.clone()].trim();
        match open {
            None if mark.starts_with("```dataview") => open = Some(line.end),
            Some(start) if mark.starts_with("```") => {
                let query = &text[start..line.start];
                let lower = query.to_lowercase();
                if lower.contains("from \"")
                    || lower.contains("from '")
                    || lower.contains("dv.pages(")
                    || lower.contains("file.folder")
                    || lower.contains("type")
                    || names_moved(query, renamed)
                {
                    return true;
                }
                open = None;
            }
            _ => {}
        }
    }
    false
}

/// The type a source template makes, when the notebook has it.
fn template_type(note: &Note<'_>, all: &[ObjectType], chosen: &[Chosen]) -> Option<String> {
    let says: Vec<String> = note
        .prop("type")
        .map(facts::texts)
        .unwrap_or_default()
        .into_iter()
        .filter(|text| !text.contains("{{") && !text.contains("<%"))
        .collect();
    let wanted = kind_key(says.first().map_or(note.stem(), String::as_str));
    let wanted = wanted.trim_end_matches(" template").trim_end();
    chosen
        .iter()
        .find(|kind| kind.key == wanted || kind.name.to_lowercase() == wanted)
        .map(|kind| kind.name.clone())
        .or_else(|| {
            all.iter()
                .find(|kind| kind.name.to_lowercase() == wanted && kind.name != "File")
                .map(|kind| kind.name.clone())
        })
}

fn added_folder(note: &Note<'_>, destination: &str, object_type: &str) -> Option<String> {
    let home = note.folder();
    let implied = home.is_empty()
        || key(home) == key(folder(destination))
        || !home.contains('/') && kind_key(home) == kind_key(object_type);
    (!implied).then(|| home.to_owned())
}

pub(crate) fn convert(
    source: &str,
    target: &str,
    snapshot: &Snapshot,
    choices: &Choices,
) -> Result<(ImportPlan, Vec<Prepared>), ImportError> {
    let gathered: Gathered<'_> = facts::gather(snapshot);
    let notes = &gathered.notes;
    let found = detect::detect(&gathered);
    let (mut chosen, mut types) = assign(choices, &found, notes)?;
    let kinds = detect::property_kinds(notes, &gathered.registry);
    let mut by_hand = HashSet::new();
    for kind in &mut chosen {
        by_hand.extend(map_properties(kind, choices, notes, &kinds)?);
    }
    let all = define(&chosen, choices, &by_hand, notes, &types, &found)?;
    let plural = |name: &str| {
        all.iter()
            .find(|kind| kind.name == name)
            .map_or("Notes", |kind| kind.plural.as_str())
    };
    let renames: Vec<Vec<(&str, &str)>> = chosen
        .iter()
        .map(|kind| {
            kind.properties
                .iter()
                .filter_map(|map| {
                    let to = map.to.as_deref()?;
                    (to != map.from).then_some((map.from.as_str(), to))
                })
                .collect()
        })
        .collect();

    // Properties that cannot be changed line by line: the note stays as it
    // is, among the plain ones.
    let mut unreadable: HashSet<usize> = HashSet::new();
    for (at, note) in notes.iter().enumerate() {
        if matches!(note.role, Role::Template | Role::Drawing) {
            continue;
        }
        let edit = Edit {
            object_type: types[at].map_or("Note", |kind| &chosen[kind].name),
            renames: types[at].map_or_else(Vec::new, |kind| renames[kind].clone()),
            added: Vec::new(),
            template: false,
        };
        if front::apply(note.text, &edit).is_err() {
            unreadable.insert(at);
        }
    }
    for at in &unreadable {
        types[*at] = None;
    }
    let members: Vec<usize> = chosen
        .iter()
        .map(|kind| {
            kind.members
                .iter()
                .filter(|at| !unreadable.contains(at))
                .count()
        })
        .collect();

    let mut generated = pkm_objects::seed::object_notebook_files(&all);
    if let Some(registry) = generated.iter_mut().find(|file| file.path == facts::TYPES) {
        // What the person set in Obsidian for other properties stays set.
        let declared: HashSet<&str> = all
            .iter()
            .flat_map(|kind| &kind.properties)
            .map(|property| property.key.as_str())
            .collect();
        for (name, kind) in &gathered.registry {
            if !declared.contains(name.as_str()) && registry_word(*kind) != "text" {
                let text = String::from_utf8_lossy(&registry.bytes).into_owned();
                registry.bytes = pkm_objects::schema::set_property_type_text(
                    Some(&text),
                    name,
                    Some(registry_word(*kind)),
                )
                .into_bytes();
            }
        }
    }
    let mut names = Names::default();
    for file in &generated {
        names.reserve(&file.path);
    }

    // Where every source file goes. The shortest path keeps its plain name.
    let by_source: HashMap<&str, usize> = notes
        .iter()
        .enumerate()
        .map(|(at, note)| (note.source, at))
        .collect();
    let mut order: Vec<&SourceEntry> = snapshot.entries.iter().collect();
    order.sort_by(|a, b| {
        (a.path.matches('/').count(), &a.path).cmp(&(b.path.matches('/').count(), &b.path))
    });
    let mut fates: Vec<Fate<'_>> = Vec::with_capacity(order.len());
    let mut notices: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    for entry in order {
        let clean = plan::clean_path(&entry.path).0;
        let name = clean.rsplit('/').next().unwrap_or(&clean);
        let home = folder(&clean);
        let (mut stem, ext) = safe_name(name);
        let at = by_source.get(entry.path.as_str()).copied();
        let mut fate = Fate {
            entry,
            note: at,
            object_type: None,
            template: false,
            kind: "attachment",
            destination: String::new(),
        };
        let Some((at, note)) = at.map(|at| (at, &notes[at])) else {
            let place = if is_markdown(&entry.path) {
                // Not text, or too large to read: kept, not opened as a note.
                notices
                    .entry("not_text")
                    .or_default()
                    .push(entry.path.clone());
                "Attachments".to_owned()
            } else {
                let path = NotebookKind::Objects.file_path(&format!("{stem}{ext}"), None);
                folder(&path).to_owned()
            };
            fate.destination = names.place(&place, &stem, &ext, home);
            fates.push(fate);
            continue;
        };
        match note.role {
            Role::Drawing => fate.destination = names.place("Drawings", &stem, &ext, home),
            Role::Template => {
                fate.kind = "note";
                let kind = template_type(note, &all, &chosen);
                let definition = pkm_objects::definition_of(note.text).is_some();
                let as_type = kind.or_else(|| definition.then(|| "Note".to_owned()));
                let marked = as_type.filter(|kind| {
                    let edit = Edit {
                        object_type: kind,
                        template: true,
                        ..Edit::default()
                    };
                    front::apply(note.text, &edit).is_ok()
                });
                // A template that would define a type by accident and cannot
                // be marked is kept as a note instead.
                let place = if definition && marked.is_none() {
                    "Notes"
                } else {
                    "Templates"
                };
                fate.template = marked.is_some();
                fate.object_type = marked;
                fate.destination = names.place(place, &stem, ".md", "imported");
            }
            Role::Note | Role::Index => {
                fate.kind = "note";
                let kind = types[at].map_or("Note", |kind| &chosen[kind].name);
                if types[at].is_some() {
                    if let Some(name) = found.index_name.get(&at) {
                        stem = safe_name(&format!("{name}.md")).0;
                    }
                    if let Some(day) = note.day.as_ref().filter(|_| kind == "Daily") {
                        stem.clone_from(day);
                    }
                }
                if unreadable.contains(&at) {
                    notices
                        .entry("unreadable_properties")
                        .or_default()
                        .push(entry.path.clone());
                } else {
                    fate.object_type = Some(kind.to_owned());
                }
                fate.destination = names.place(plural(kind), &stem, ".md", home);
            }
        }
        fates.push(fate);
    }

    // Attachments are objects too: each has a File note beside it.
    let wrappers: Vec<(String, String)> = fates
        .iter()
        .filter_map(|fate| file_wrapper(&fate.destination))
        .collect();
    let report_path = names.place("Notes", "Import report", ".md", "");
    let changes_path = names.place("Tables", "Import changes", ".csv", "");

    let mut moved: HashMap<&str, &str> = fates
        .iter()
        .map(|fate| (fate.entry.path.as_str(), fate.destination.as_str()))
        .collect();
    // Properties go where their file goes. They are no notes, so no type,
    // property rename or suggestion takes them in.
    let companions =
        plan::place_companions(snapshot, &|path| moved.get(path).map(|to| (*to).to_owned()));
    moved.extend(
        companions
            .iter()
            .map(|(entry, to)| (entry.path.as_str(), to.as_str())),
    );
    let texts: Vec<(&str, &str)> = notes
        .iter()
        .map(|note| (note.source, note.text))
        .chain(
            companions
                .iter()
                .filter_map(|(entry, _)| Some((entry.path.as_str(), entry.text()?))),
        )
        .collect();
    let canvases: Vec<(&str, &str)> = fates
        .iter()
        .filter(|fate| is_canvas(&fate.entry.path))
        .filter_map(|fate| Some((fate.entry.path.as_str(), fate.entry.text()?)))
        .collect();
    let read: HashSet<&str> = texts
        .iter()
        .chain(&canvases)
        .map(|(path, _)| *path)
        .collect();
    let others: Vec<String> = fates
        .iter()
        .filter(|fate| !read.contains(fate.entry.path.as_str()))
        .map(|fate| fate.entry.path.clone())
        .collect();
    let added: Vec<String> = generated
        .iter()
        .map(|file| file.path.clone())
        .chain(wrappers.iter().map(|(path, _)| path.clone()))
        .collect();
    let links = plan_tree_links(&TreeMove {
        notes: &texts,
        canvases: &canvases,
        files: &others,
        added: &added,
        moved: &|path| {
            moved
                .get(path)
                .map_or_else(|| path.to_owned(), |to| (*to).to_owned())
        },
    });
    let edits = by_path(&links);
    let moved_texts: Vec<(&str, &str)> = texts.iter().chain(&canvases).copied().collect();
    let link_problems = plan::named_problems(&links, &moved_texts, &|path| {
        moved
            .get(path)
            .map_or_else(|| path.to_owned(), |to| (*to).to_owned())
    });
    if !link_problems.is_empty() {
        notices
            .entry("links")
            .or_default()
            .extend(link_problems.iter().cloned());
    }

    let renamed: BTreeSet<String> = renames
        .iter()
        .flatten()
        .map(|(from, _)| (*from).to_owned())
        .collect();
    let mut folders = HashSet::new();
    let mut counts = Counts {
        skipped: snapshot.skipped.len(),
        links_resolved: links.resolved,
        links_broken: links.broken.len(),
        ..Counts::default()
    };
    let mut plain_notes = 0;
    let mut prepared = Vec::with_capacity(fates.len() + added.len());
    for file in generated {
        prepared.push(made(file.path, file.bytes));
    }
    for fate in fates {
        let path = &fate.entry.path;
        let mut changes = Vec::new();
        if *path != fate.destination {
            changes.push("moved".to_owned());
        }
        let mut bytes = fate.entry.bytes.clone();
        if let Some(text) = fate.entry.text() {
            let mut out = edits
                .get(fate.destination.as_str())
                .map(|edits| edited(text, edits, &mut changes));
            if let Some(kind) = &fate.object_type
                && let Some(note) = fate.note.map(|at| &notes[at])
            {
                let home = (!fate.template)
                    .then(|| added_folder(note, &fate.destination, kind))
                    .flatten();
                let member = fate.note.and_then(|at| types[at]);
                let edit = Edit {
                    object_type: kind,
                    renames: member.map_or_else(Vec::new, |kind| renames[kind].clone()),
                    added: home
                        .iter()
                        .map(|home| ("original_folder", home.as_str()))
                        .collect(),
                    template: fate.template,
                };
                match front::apply(out.as_deref().unwrap_or(text), &edit) {
                    Ok((text, said)) => {
                        if said.iter().any(|line| line.contains(" kept: ")) {
                            notices
                                .entry("property_kept")
                                .or_default()
                                .push(fate.destination.clone());
                        }
                        changes.extend(said);
                        out = Some(text);
                    }
                    Err(_) => notices
                        .entry("unreadable_properties")
                        .or_default()
                        .push(path.clone()),
                }
                if !fate.template && kind == "Note" {
                    plain_notes += 1;
                }
            } else if fate.kind == "note" && fate.note.is_some_and(|at| unreadable.contains(&at)) {
                plain_notes += 1;
            }
            if fate.kind == "note" && stale_query(text, &renamed) {
                notices
                    .entry("folder_queries")
                    .or_default()
                    .push(fate.destination.clone());
            }
            if path.to_ascii_lowercase().ends_with(".base")
                && (text.contains("inFolder")
                    || text.contains("file.folder")
                    || text.contains("file.path")
                    || text.contains("type") && text.contains("type ==")
                    || names_moved(text, &renamed))
            {
                notices
                    .entry("folder_views")
                    .or_default()
                    .push(fate.destination.clone());
            }
            if is_markdown(path) && plan::has_frontmatter(text) {
                counts.frontmatter += 1;
            }
            if let Some(out) = out {
                bytes = out.into_bytes();
            }
        }
        if fate.kind == "note" {
            counts.notes += 1;
        } else {
            counts.attachments += 1;
        }
        folders.insert(folder(&fate.destination).to_owned());
        prepared.push(Prepared {
            file: PlannedFile {
                source: path.clone(),
                destination: fate.destination,
                kind: fate.kind.to_owned(),
                changed: !changes.is_empty(),
                changes,
                object_type: fate.object_type,
            },
            bytes,
            copy: !fate.entry.loaded(),
        });
    }
    for (entry, destination) in &companions {
        prepared.push(plan::prepare_companion(entry, destination.clone(), &edits));
    }
    for (path, text) in wrappers {
        prepared.push(made(path, text.into_bytes()));
    }
    counts.folders = folders.len();

    let objects = ObjectsPlan {
        types: chosen
            .iter()
            .zip(members)
            .filter(|(kind, notes)| kind.name != "Note" && *notes > 0)
            .filter_map(|(kind, notes)| {
                let known = all.iter().find(|known| known.name == kind.name)?;
                Some(PlannedType {
                    name: known.name.clone(),
                    plural: known.plural.clone(),
                    icon: known.icon.clone(),
                    notes,
                    properties: kind.properties.clone(),
                })
            })
            .collect(),
        plain_notes,
        added: added.len(),
        links_updated: links.plan.edits.len(),
        notices: notices
            .into_iter()
            .map(|(kind, paths)| Notice {
                kind: kind.to_owned(),
                paths,
            })
            .collect(),
        changes_path,
    };
    let plan = ImportPlan {
        source: source.to_owned(),
        destination: target.to_owned(),
        kind: snapshot.kind,
        counts,
        skipped: snapshot.skipped.clone(),
        limits: source::limits(),
        files: prepared.iter().map(|item| item.file.clone()).collect(),
        broken_links: broken_targets(&links),
        link_problems,
        report_path,
        choices: Some(choices.clone()),
        objects: Some(objects),
        resume: false,
    };
    Ok((plan, prepared))
}

/// A file the import adds, which no source file stands behind.
fn made(path: String, bytes: Vec<u8>) -> Prepared {
    Prepared {
        file: PlannedFile {
            source: String::new(),
            destination: path,
            kind: "generated".to_owned(),
            changed: false,
            changes: Vec::new(),
            object_type: None,
        },
        bytes,
        copy: false,
    }
}
