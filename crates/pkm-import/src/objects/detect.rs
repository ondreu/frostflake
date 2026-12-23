//! Which notes are the same kind of thing.
//!
//! Every hint about a note is evidence for one kind, with a weight. Hints of
//! different sorts add up, so a tag and a fitting file name together are as
//! good as a folder. A note is *sure* from [`SURE`], *unsure* from
//! [`UNSURE`], and stays plain when two kinds are too close to call. Nothing
//! is guessed from a note's prose.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use pkm_core::conventions::{MIN_OBJECT_NOTES, NoteFacts, TaskCounts, object_candidates};
use pkm_objects::{PropertyKind, plural_of};
use serde_json::Value;

use super::{
    facts::{Gathered, Note, Role, folder, texts},
    model::{
        Part, PropertyMap, Reason, ReasonKind, Split, Suggestion, Suggestions, Undecided, kind_word,
    },
    words::{self, COMMON_KEYS, PLAIN, ROLES, SYSTEM_KEYS, kind_key, lookup, plain_name},
};

/// Weights are tenths, so they add up exactly.
const SURE: u32 = 10;
const UNSURE: u32 = 6;
/// Two kinds closer than this cannot be told apart.
const CLOSE: u32 = 3;
/// `type: book` settles it.
const SAID: u32 = 20;

/// Folders and tags name a kind of the person's own from this many notes.
const MIN_TAGGED: usize = 5;

#[derive(Clone, Debug)]
struct Evidence {
    key: String,
    weight: u32,
    kind: ReasonKind,
    value: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Verdict {
    Plain,
    Sure(String),
    Unsure(String),
    /// Fits several kinds equally well.
    Torn(Vec<String>),
}

pub struct Detection {
    pub verdicts: Vec<Verdict>,
    evidence: Vec<Vec<Evidence>>,
    /// How each kind of the person's own is written: singular, plural.
    named: BTreeMap<String, (String, String)>,
    /// The new name of an index note that stands for its folder.
    pub index_name: HashMap<usize, String>,
}

/// The properties a note has under any spelling, in lower case.
fn keys<'a>(note: &'a Note<'_>) -> impl Iterator<Item = String> + 'a {
    note.props
        .iter()
        .filter(|(_, value)| !value.is_null())
        .map(|(key, _)| key.to_lowercase())
        .chain(note.inline.iter().map(|(key, _)| key.clone()))
}

fn telling(key: &str) -> bool {
    !SYSTEM_KEYS.contains(&key) && !COMMON_KEYS.contains(&key)
}

/// `type:` as the note says it, from frontmatter or a Dataview field.
fn said(note: &Note<'_>) -> Vec<(&'static str, String)> {
    [
        "type",
        "fileclass",
        "class",
        "kind",
        "category",
        "categories",
    ]
    .into_iter()
    .flat_map(|key| {
        let front = note.prop(key).map(texts).unwrap_or_default();
        let inline = note
            .inline
            .iter()
            .filter(|(name, _)| name == key)
            .map(|(_, value)| value.clone());
        front
            .into_iter()
            .chain(inline)
            .filter(|value| {
                let value = value.trim();
                !value.is_empty() && value.chars().count() <= 60
            })
            .map(|value| (key, value))
            .collect::<Vec<_>>()
    })
    .collect()
}

fn is_plain(value: &str) -> bool {
    let name = plain_name(value).to_lowercase();
    PLAIN.contains(&name.as_str()) || PLAIN.contains(&words::singular(&name).as_str())
}

/// The kind a file name spells out.
fn named_kind(stem: &str) -> Option<(String, String, u32)> {
    let lower = stem.to_lowercase();
    if let Some(rest) = stem.strip_prefix('@')
        && rest.starts_with(char::is_alphabetic)
    {
        return Some(("person".to_owned(), "@".to_owned(), 7));
    }
    let found =
        |word: &str| lookup(word).map(|kind| (kind.name.to_lowercase(), word.to_owned(), 7));
    if let Some(open) = lower.rfind(" (")
        && let Some(inside) = lower[open + 2..].strip_suffix(')')
        && let Some(hit) = found(inside.trim())
    {
        return Some(hit);
    }
    for separator in [" - ", ": ", " – "] {
        if let Some((first, _)) = lower.split_once(separator)
            && let Some(hit) = found(first.trim())
        {
            return Some(hit);
        }
    }
    // `2026-03-07 Meeting with Ada`, `20260307 standup`.
    let digits = lower
        .find(|c: char| !(c.is_ascii_digit() || matches!(c, '-' | '.' | '_')))
        .unwrap_or(0);
    let day = lower[..digits].trim_end_matches(['-', '_', '.']);
    let dated = pkm_core::conventions::date_format_of(&format!("{day}.md")).is_some();
    let meeting = |text: &str, weight: u32| {
        text.split(|c: char| !c.is_alphanumeric() && c != '-')
            .find(|word| {
                matches!(
                    *word,
                    "meeting" | "standup" | "1on1" | "1-1" | "sync" | "call"
                )
            })
            .map(|word| ("meeting".to_owned(), word.to_owned(), weight))
    };
    if dated {
        return meeting(&lower[digits..], 7);
    }
    // `Meeting with Ada` says something only together with another sign.
    meeting(lower.split_whitespace().next().unwrap_or(""), 4)
}

fn note_facts(notes: &[Note<'_>]) -> Vec<NoteFacts> {
    notes
        .iter()
        .filter(|note| note.role == Role::Note && note.day.is_none())
        .map(|note| {
            let mut properties: Vec<(String, String)> = note
                .props
                .iter()
                .map(|(key, value)| {
                    let text = match value {
                        Value::String(text) => text.clone(),
                        other => other.to_string(),
                    };
                    (key.to_lowercase(), text)
                })
                .collect();
            properties.extend(note.inline.iter().cloned());
            NoteFacts {
                path: note.path.clone(),
                properties,
                tasks: TaskCounts::default(),
            }
        })
        .collect()
}

/// The person's own kinds: a `type:` several notes share, and folders whose
/// notes share properties that notes elsewhere do not have.
struct Own {
    /// kind key -> (singular, plural) as written.
    named: BTreeMap<String, (String, String)>,
    /// `type:`/`category:` values shared by enough notes.
    values: BTreeSet<String>,
    /// Topmost folder -> kind key.
    folders: BTreeMap<String, String>,
    /// Tag -> kind key.
    tags: BTreeMap<String, String>,
}

fn distinctive(members: &[usize], notes: &[Note<'_>], all_keys: &HashMap<String, usize>) -> usize {
    let mut counts: HashMap<String, usize> = HashMap::new();
    for &at in members {
        for key in keys(&notes[at]).collect::<BTreeSet<_>>() {
            *counts.entry(key).or_default() += 1;
        }
    }
    let outside = notes.len().saturating_sub(members.len());
    counts
        .iter()
        .filter(|(key, count)| {
            let elsewhere = all_keys.get(*key).copied().unwrap_or(0) - **count;
            telling(key) && **count * 5 >= members.len() * 4 && elsewhere * 10 <= outside * 3
        })
        .count()
}

/// Whether a folder only sorts the notes of a known kind above it:
/// `Books/Fiction` and `Books/Essays` with the same properties are books.
fn inside_known(
    path: &str,
    members: &[usize],
    notes: &[Note<'_>],
    below: &BTreeMap<&str, Vec<usize>>,
) -> bool {
    let mut above = folder(path);
    while !above.is_empty() {
        let name = plain_name(above).to_lowercase();
        if lookup(&kind_key(&name)).is_some_and(|kind| !kind.container) && !is_plain(&name) {
            let mut around: HashMap<String, usize> = HashMap::new();
            for at in below.get(above).into_iter().flatten() {
                for key in keys(&notes[*at]).collect::<BTreeSet<_>>() {
                    *around.entry(key).or_default() += 1;
                }
            }
            return around_only(members, notes, &around) < 2;
        }
        above = folder(above);
    }
    false
}

/// The properties most of `members` have and the notes around them do not.
fn around_only(members: &[usize], notes: &[Note<'_>], around: &HashMap<String, usize>) -> usize {
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for at in members {
        for key in keys(&notes[*at]).collect::<BTreeSet<_>>() {
            *counts.entry(key).or_default() += 1;
        }
    }
    counts
        .iter()
        .filter(|(key, count)| {
            let elsewhere = around
                .get(*key)
                .copied()
                .unwrap_or(0)
                .saturating_sub(**count);
            **count * 2 > members.len() && elsewhere * 4 <= **count
        })
        .count()
}

fn own_kinds(notes: &[Note<'_>]) -> Own {
    let mut own = Own {
        named: BTreeMap::new(),
        values: BTreeSet::new(),
        folders: BTreeMap::new(),
        tags: BTreeMap::new(),
    };
    let mut all_keys: HashMap<String, usize> = HashMap::new();
    for note in notes {
        for key in keys(note).collect::<BTreeSet<_>>() {
            *all_keys.entry(key).or_default() += 1;
        }
    }
    // The shared rules the app already uses on a notebook: a value or a
    // folder with enough notes. What they find is only a start; the checks
    // below keep folders that are topics, not kinds, out.
    let candidates: BTreeSet<String> = object_candidates(&note_facts(notes), None)
        .iter()
        .map(|found| kind_key(&found.name))
        .collect();
    // Spellings of one value can be too few on their own and enough together.
    let mut spelled: BTreeMap<String, (String, usize)> = BTreeMap::new();
    for note in notes.iter().filter(|note| note.role == Role::Note) {
        let mut seen = HashSet::new();
        for (_, value) in said(note) {
            let key = kind_key(&value);
            if !is_plain(&value) && seen.insert(key.clone()) {
                spelled
                    .entry(key)
                    .or_insert_with(|| (plain_name(&value), 0))
                    .1 += 1;
            }
        }
    }
    for (key, (name, count)) in &spelled {
        if candidates.contains(key) || *count >= MIN_OBJECT_NOTES {
            own.values.insert(key.clone());
            let singular = words::title_case(&words::singular(name));
            own.named
                .entry(key.clone())
                .or_insert_with(|| (singular.clone(), plural_of(&singular)));
        }
    }

    // Folders, topmost first, with every note below them.
    let mut below: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (at, note) in notes.iter().enumerate() {
        if note.role != Role::Note || note.day.is_some() {
            continue;
        }
        let mut here = note.folder();
        while !here.is_empty() {
            below.entry(here).or_default().push(at);
            here = folder(here);
        }
    }
    let mut order: Vec<_> = below.iter().collect();
    order.sort_by_key(|(path, _)| (path.matches('/').count(), **path));
    for (path, members) in order {
        let name = plain_name(path);
        let key = kind_key(&name);
        if members.len() < MIN_OBJECT_NOTES
            || lookup(&key).is_some()
            || is_plain(&name)
            || own
                .folders
                .keys()
                .any(|top| path.starts_with(&format!("{top}/")))
            || distinctive(members, notes, &all_keys) < 2
            || inside_known(path, members, notes, &below)
        {
            continue;
        }
        let singular = words::title_case(&words::singular(&name));
        own.named
            .entry(key.clone())
            .or_insert_with(|| (singular, words::title_case(&name)));
        own.folders.insert((*path).to_owned(), key);
    }

    let mut tagged: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (at, note) in notes.iter().enumerate() {
        if note.role == Role::Note && note.day.is_none() {
            for tag in &note.front_tags {
                tagged.entry(tag).or_default().push(at);
            }
        }
    }
    for (tag, members) in tagged {
        let key = kind_key(tag);
        if members.len() >= MIN_TAGGED
            && !tag.contains('/')
            && lookup(&key).is_none()
            && !is_plain(tag)
            && distinctive(&members, notes, &all_keys) >= 2
        {
            let singular = words::title_case(&words::singular(&plain_name(tag)));
            own.named
                .entry(key.clone())
                .or_insert_with(|| (singular.clone(), plural_of(&singular)));
            own.tags.insert(tag.to_owned(), key);
        }
    }
    own
}

/// The nearest folder above a note that names a kind, and whether the note
/// is directly in it.
fn folder_kind(path: &str, own: &Own) -> Option<(String, String, usize)> {
    let mut here = folder(path);
    let mut depth = 0;
    while !here.is_empty() {
        if let Some(key) = own.folders.get(here) {
            return Some((key.clone(), here.to_owned(), 0));
        }
        let name = plain_name(here).to_lowercase();
        let key = kind_key(&name);
        if lookup(&key).is_some() && !is_plain(&name) {
            return Some((key, here.to_owned(), depth));
        }
        if matches!(
            words::singular(&name).as_str(),
            "attachment" | "archive" | "template"
        ) && depth == 0
        {
            // `Books/Attachments/notes.md` is not a book.
            if words::singular(&name) != "archive" {
                return None;
            }
        }
        here = folder(here);
        depth += 1;
    }
    None
}

fn is_container(key: &str) -> bool {
    lookup(key).is_some_and(|kind| kind.container)
}

pub fn detect(gathered: &Gathered<'_>) -> Detection {
    let notes = &gathered.notes;
    let own = own_kinds(notes);
    let mut evidence: Vec<Vec<Evidence>> = vec![Vec::new(); notes.len()];
    let mut index_name = HashMap::new();

    // Notes that stand for their folder: `Projects/Atlas/Atlas.md`, or its
    // index when there is no such note.
    let own_named: HashSet<&str> = notes
        .iter()
        .filter(|note| {
            let own = note.folder().rsplit('/').next().unwrap_or("");
            !own.is_empty() && note.stem().eq_ignore_ascii_case(own)
        })
        .map(Note::folder)
        .collect();

    for (at, note) in notes.iter().enumerate() {
        if matches!(note.role, Role::Template | Role::Drawing) {
            continue;
        }
        let mut add = |key: String, weight: u32, kind: ReasonKind, value: String| {
            evidence[at].push(Evidence {
                key,
                weight,
                kind,
                value,
            });
        };
        for (property, value) in said(note) {
            if is_plain(&value) {
                if property == "type" {
                    add("note".into(), SAID, ReasonKind::Property, value);
                }
                continue;
            }
            let key = kind_key(&value);
            let known = lookup(&key).is_some();
            let shared = own.values.contains(&key);
            let (weight, kind) = match property {
                "type" | "fileclass" if known || shared => (SAID, ReasonKind::Property),
                // One of a kind: worth offering, never worth contradicting a folder.
                "type" | "fileclass" => (UNSURE, ReasonKind::Property),
                "class" | "kind" if known => (SAID, ReasonKind::Property),
                "category" | "categories" if known => (12, ReasonKind::Category),
                _ if shared => (6, ReasonKind::Category),
                _ => continue,
            };
            add(key, weight, kind, format!("{property}: {value}"));
        }
        if note.day.is_some() {
            add(
                "daily".into(),
                SAID - 4,
                ReasonKind::Name,
                note.stem().to_owned(),
            );
            continue;
        }

        let place = folder_kind(&note.path, &own);
        if let Some((key, home, depth)) = &place {
            // The folder a container kind's note stands for.
            let parent = folder(note.folder());
            let stands = is_container(key)
                && *depth == 1
                && parent == home
                && (note
                    .stem()
                    .eq_ignore_ascii_case(note.folder().rsplit('/').next().unwrap_or(""))
                    || note.role == Role::Index && !own_named.contains(note.folder()));
            if stands {
                add(key.clone(), SURE, ReasonKind::Folder, home.clone());
                let name = note.folder().rsplit('/').next().unwrap_or("");
                if !note.stem().eq_ignore_ascii_case(name) {
                    index_name.insert(at, name.to_owned());
                }
            } else if note.role == Role::Note && (*depth == 0 || !is_container(key)) {
                add(key.clone(), SURE, ReasonKind::Folder, home.clone());
            }
        }
        if note.role == Role::Index {
            continue;
        }
        for tag in &note.tags {
            if tag.contains('/') {
                continue; // `person/alice` is about Alice.
            }
            let front = note.front_tags.contains(tag);
            if let Some(key) = own.tags.get(tag) {
                add(
                    key.clone(),
                    if front { SURE } else { 4 },
                    ReasonKind::Tag,
                    tag.clone(),
                );
                continue;
            }
            let spaced = tag.replace(['-', '_'], " ");
            let Some(kind) = lookup(&spaced)
                .or_else(|| lookup(tag))
                .or_else(|| lookup(&words::singular(&spaced)))
            else {
                continue;
            };
            let exact = lookup(&spaced).is_some();
            let weight = match (front, kind.loose_tag, exact) {
                (true, false, true) => SURE,
                (true, true, true) => 8,
                (true, _, false) => 6,
                (false, false, _) => 4,
                (false, true, _) => 3,
            };
            add(
                kind.name.to_lowercase(),
                weight,
                ReasonKind::Tag,
                tag.clone(),
            );
        }
        if let Some((key, word, weight)) = named_kind(note.stem()) {
            add(key, weight, ReasonKind::Name, word);
        }
        let present: BTreeSet<String> = keys(note).collect();
        for kind in words::KNOWN {
            let hits: Vec<&str> = kind
                .signature
                .iter()
                .copied()
                .filter(|key| present.contains(*key))
                .collect();
            let weight = match hits.as_slice() {
                [one] if one.starts_with("isbn") || *one == "ingredients" || *one == "imdb" => 7,
                [] | [_] => continue,
                // Properties many kinds share prove little.
                _ if hits.iter().all(|key| !telling(key)) => continue,
                [_, _] => 7,
                [_, _, _] => 8,
                _ => SURE,
            };
            add(
                kind.name.to_lowercase(),
                weight,
                ReasonKind::Properties,
                hits.join(", "),
            );
        }
    }

    // What other notes say.
    let mut linked: HashMap<(usize, &str), BTreeMap<String, BTreeSet<usize>>> = HashMap::new();
    let mut up: Vec<(usize, Evidence)> = Vec::new();
    for (at, note) in notes.iter().enumerate() {
        for (key, target) in &note.roles {
            if let Some((_, kind)) = ROLES.iter().find(|(role, _)| role == key) {
                linked
                    .entry((*target, kind))
                    .or_default()
                    .entry(key.clone())
                    .or_default()
                    .insert(at);
            }
            if matches!(key.as_str(), "up" | "parent" | "moc" | "collection") {
                let name = notes[*target].stem();
                let kind = kind_key(name);
                if lookup(&kind).is_some() || own.named.contains_key(&kind) {
                    up.push((
                        at,
                        Evidence {
                            key: kind,
                            weight: 8,
                            kind: ReasonKind::Category,
                            value: format!("{key}: {name}"),
                        },
                    ));
                }
            }
        }
        // `Books.md` that links to Dune lists it.
        let list = plain_name(note.stem()).to_lowercase();
        let kind = kind_key(&list);
        if words::singular(&list) != list && lookup(&kind).is_some() && note.links.len() >= 3 {
            for target in note.links.iter().collect::<BTreeSet<_>>() {
                up.push((
                    *target,
                    Evidence {
                        key: kind.clone(),
                        weight: 4,
                        kind: ReasonKind::List,
                        value: note.stem().to_owned(),
                    },
                ));
            }
        }
    }
    for ((target, kind), by) in linked {
        let sources: BTreeSet<&usize> = by.values().flatten().collect();
        up.push((
            target,
            Evidence {
                key: kind.to_owned(),
                weight: if sources.len() >= 2 { SURE } else { 8 },
                kind: ReasonKind::Link,
                value: by.keys().cloned().collect::<Vec<_>>().join(", "),
            },
        ));
    }
    up.sort_by(|a, b| (a.0, &a.1.key, &a.1.value).cmp(&(b.0, &b.1.key, &b.1.value)));
    for (target, found) in up {
        if notes[target].role == Role::Note && notes[target].day.is_none() {
            evidence[target].push(found);
        }
    }

    let mut verdicts: Vec<Verdict> = evidence.iter().map(|found| decide(found)).collect();
    // Notes that share a folder and its properties are one type: the folder
    // says so for all of them, so a stronger sign may name the whole group
    // instead of splitting it. A note that says itself what it is keeps it.
    for (path, key) in &own.folders {
        let mut members: Vec<usize> = Vec::new();
        for (at, note) in notes.iter().enumerate() {
            if !matches!(note.role, Role::Note | Role::Index)
                || note.day.is_some()
                || matches!(verdicts[at], Verdict::Plain)
                || says_its_kind(&evidence[at], key)
            {
                continue;
            }
            if folder_kind(&note.path, &own).is_some_and(|(_, home, _)| home == *path) {
                members.push(at);
            }
        }
        if members.len() < 2 {
            continue;
        }
        let mut sums: BTreeMap<String, u32> = BTreeMap::new();
        for &at in &members {
            for (kind, total) in totals(&evidence[at]) {
                if kind != "note" {
                    *sums.entry(kind.to_owned()).or_default() += total;
                }
            }
        }
        let mut chosen = key.clone();
        let mut best = sums.get(&chosen).copied().unwrap_or(0);
        for (kind, sum) in &sums {
            if *sum > best {
                chosen = kind.clone();
                best = *sum;
            }
        }
        for at in members {
            verdicts[at] = Verdict::Sure(chosen.clone());
        }
    }
    Detection {
        verdicts,
        evidence,
        named: own.named,
        index_name,
    }
}

/// Whether the note itself names another kind than its folder.
fn says_its_kind(evidence: &[Evidence], folder: &str) -> bool {
    evidence.iter().any(|found| {
        found.key != folder
            && matches!(
                found.kind,
                ReasonKind::Property | ReasonKind::Category | ReasonKind::Tag
            )
    })
}

fn totals(evidence: &[Evidence]) -> BTreeMap<&str, u32> {
    // One sort of hint counts once per kind, however often it is repeated.
    let mut best: BTreeMap<(&str, ReasonKind), u32> = BTreeMap::new();
    for found in evidence {
        let weight = best.entry((&found.key, found.kind)).or_default();
        *weight = (*weight).max(found.weight);
    }
    let mut totals: BTreeMap<&str, u32> = BTreeMap::new();
    for ((key, _), weight) in best {
        *totals.entry(key).or_default() += weight;
    }
    totals
}

fn decide(evidence: &[Evidence]) -> Verdict {
    let mut order: Vec<(&str, u32)> = totals(evidence).into_iter().collect();
    order.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    let Some(&(first, top)) = order.first().filter(|(_, top)| *top >= UNSURE) else {
        return Verdict::Plain;
    };
    let close: Vec<String> = order
        .iter()
        .filter(|(_, weight)| *weight >= UNSURE && top - weight < CLOSE)
        .map(|(key, _)| (*key).to_owned())
        .filter(|key| key != "note")
        .collect();
    if first == "note" {
        return Verdict::Plain;
    }
    if close.len() > 1 {
        return Verdict::Torn(close);
    }
    if top >= SURE {
        Verdict::Sure(first.to_owned())
    } else {
        Verdict::Unsure(first.to_owned())
    }
}

/// The kinds each property has across the whole source. A property has one
/// kind per notebook, so it is decided from every note at once.
pub fn property_kinds(
    notes: &[Note<'_>],
    registry: &BTreeMap<String, PropertyKind>,
) -> BTreeMap<String, PropertyKind> {
    let mut votes: BTreeMap<&str, HashMap<&'static str, (PropertyKind, usize)>> = BTreeMap::new();
    for note in notes {
        for (key, value) in &note.props {
            if let Some(kind) = words::value_kind(value) {
                votes
                    .entry(key)
                    .or_default()
                    .entry(kind.as_str())
                    .or_insert((kind, 0))
                    .1 += 1;
            }
        }
    }
    votes
        .into_iter()
        .map(|(key, votes)| {
            let total: usize = votes.values().map(|(_, count)| count).sum();
            let (kind, count) = votes
                .values()
                .copied()
                .max_by_key(|(kind, count)| (*count, kind.as_str()))
                .unwrap_or_default();
            let lists = votes.get("list").map_or(0, |(_, count)| *count);
            let kind = if count * 10 >= total * 8 {
                kind
            } else if lists * 2 >= total {
                PropertyKind::List
            } else {
                PropertyKind::Text
            };
            // What the person set in Obsidian wins; a link is a text there.
            let kind = match registry.get(key) {
                Some(PropertyKind::Text) if kind == PropertyKind::Link => kind,
                Some(chosen) => *chosen,
                None => kind,
            };
            (key.to_owned(), kind)
        })
        .collect()
}

/// The most properties a type declares; the rest stay on the notes.
const MAX_PROPERTIES: usize = 15;

/// The properties of a kind's notes as its type would declare them.
pub fn properties(
    key: &str,
    members: &[usize],
    notes: &[Note<'_>],
    kinds: &BTreeMap<String, PropertyKind>,
) -> Vec<PropertyMap> {
    let mut found: Vec<(&str, usize, usize)> = Vec::new(); // key, notes, place
    let mut place: HashMap<&str, usize> = HashMap::new();
    for &at in members {
        for (order, (name, _)) in notes[at].props.iter().enumerate() {
            let slot = *place.entry(name).or_insert_with(|| {
                found.push((name, 0, order));
                found.len() - 1
            });
            found[slot].1 += 1;
        }
    }
    let has = |name: &str| place.contains_key(name);
    let same = lookup(key).map_or(&[][..], |kind| kind.same);
    let mut out: Vec<(PropertyMap, usize)> = found
        .iter()
        .filter(|(name, _, _)| {
            !SYSTEM_KEYS.contains(&name.to_lowercase().as_str()) || *name == "tags"
        })
        .map(|(name, count, order)| {
            let lower = name.to_lowercase();
            let renamed = same
                .iter()
                .find(|(from, _)| *from == lower)
                .map(|(_, to)| (*to).to_owned())
                .filter(|to| !has(to));
            let to = renamed
                .or_else(|| words::property_slug(name).filter(|slug| slug == name || !has(slug)))
                .filter(|to| !pkm_template::VARIABLES.contains(&to.as_str()) && to != "frostflake")
                // A property only a stray note has is not one of the type.
                .filter(|_| *count >= 2 || members.len() <= 3)
                .filter(|_| *count * 20 >= members.len());
            let kind = kinds.get(*name).copied().unwrap_or_default();
            let choices = choices(name, kind, members, notes);
            (
                PropertyMap {
                    from: (*name).to_owned(),
                    to,
                    kind: kind_word(kind),
                    notes: *count,
                    choices,
                },
                *order,
            )
        })
        .collect();
    out.sort_by(|a, b| b.0.notes.cmp(&a.0.notes).then(a.1.cmp(&b.1)));
    let mut declared = 0;
    let mut taken = HashSet::new();
    for (map, _) in &mut out {
        if let Some(to) = &map.to {
            if declared == MAX_PROPERTIES || !taken.insert(to.clone()) {
                map.to = None;
            } else {
                declared += 1;
            }
        }
    }
    out.sort_by_key(|(map, order)| (map.to.is_none(), *order));
    out.into_iter().map(|(map, _)| map).collect()
}

/// The options of a property whose values are a short set used again and
/// again, such as a status.
fn choices(name: &str, kind: PropertyKind, members: &[usize], notes: &[Note<'_>]) -> Vec<String> {
    if kind != PropertyKind::Text {
        return Vec::new();
    }
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut total = 0;
    for &at in members {
        if let Some((_, Value::String(text))) = notes[at].props.iter().find(|(key, _)| key == name)
        {
            let text = text.trim();
            if text.is_empty() {
                continue;
            }
            if text.chars().count() > 30 || text.contains(['\n', '[']) {
                return Vec::new();
            }
            *counts.entry(text.to_owned()).or_default() += 1;
            total += 1;
        }
    }
    let lower = name.to_lowercase();
    let state = ["status", "state", "stage", "phase", "priority"].contains(&lower.as_str());
    let enough = if state { 2 } else { 4 };
    if !(2..=8).contains(&counts.len()) || total < counts.len() * enough {
        return Vec::new();
    }
    let mut order: Vec<(String, usize)> = counts.into_iter().collect();
    order.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    order.into_iter().map(|(text, _)| text).collect()
}

/// Whether a note is in one part of a split.
pub fn in_part(note: &Note<'_>, part: &str) -> bool {
    if let Some(home) = part.strip_prefix("folder:") {
        let here = note.folder();
        return here == home
            || here
                .strip_prefix(home)
                .is_some_and(|rest| rest.starts_with('/'));
    }
    if let Some(tag) = part.strip_prefix("tag:") {
        return note.tags.contains(tag);
    }
    if let Some((key, value)) = part
        .strip_prefix("property:")
        .and_then(|rest| rest.split_once('='))
    {
        return note
            .props
            .iter()
            .find(|(name, _)| name == key)
            .is_some_and(|(_, found)| found.as_str().map(str::trim) == Some(value));
    }
    false
}

/// Text as a type name: only what [`pkm_objects::valid_type_name`] allows.
fn type_name(text: &str) -> String {
    let fine = |c: char| c.is_alphanumeric() || " -_.,()&+".contains(c);
    let text: String = text
        .chars()
        .map(|c| if fine(c) { c } else { ' ' })
        .take(60)
        .collect();
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    words::title_case(text.trim_start_matches('.'))
}

fn splits(
    members: &[usize],
    notes: &[Note<'_>],
    properties: &[PropertyMap],
    (kind, plural): (&str, &str),
) -> Vec<Split> {
    if members.len() < MIN_OBJECT_NOTES * 2 {
        return Vec::new();
    }
    let mut out = Vec::new();
    let parts = |counts: BTreeMap<String, (String, usize)>| -> Vec<Part> {
        let mut parts: Vec<Part> = counts
            .into_iter()
            .filter(|(_, (_, count))| *count >= MIN_OBJECT_NOTES && *count < members.len())
            .map(|(id, (label, notes))| {
                let (name, plural) = if id.starts_with("property:") {
                    let label = type_name(&label);
                    (format!("{kind} ({label})"), format!("{plural} ({label})"))
                } else {
                    let label = type_name(&label);
                    let one = words::singular(&label);
                    // A folder already says what many are called.
                    let many = if one == label && id.starts_with("tag:") {
                        plural_of(&label)
                    } else {
                        label
                    };
                    (one, many)
                };
                Part {
                    id,
                    label,
                    name,
                    plural,
                    notes,
                }
            })
            .filter(|part| pkm_objects::valid_type_name(&part.name))
            .collect();
        parts.sort_by(|a, b| b.notes.cmp(&a.notes).then_with(|| a.id.cmp(&b.id)));
        parts.truncate(12);
        parts
    };
    // Subfolders below the folder all the notes share.
    let mut common: Vec<&str> = notes[members[0]].folder().split('/').collect();
    for &at in members {
        let here: Vec<&str> = notes[at].folder().split('/').collect();
        let same = common.iter().zip(&here).take_while(|(a, b)| a == b).count();
        common.truncate(same);
    }
    let mut folders: BTreeMap<String, (String, usize)> = BTreeMap::new();
    for &at in members {
        let here: Vec<&str> = notes[at].folder().split('/').collect();
        if let Some(name) = here.get(common.len()).filter(|name| !name.is_empty()) {
            let path = here[..=common.len()].join("/");
            folders
                .entry(format!("folder:{path}"))
                .or_insert_with(|| (plain_name(name), 0))
                .1 += 1;
        }
    }
    let folders = parts(folders);
    if !folders.is_empty() {
        out.push(Split {
            by: "folder".into(),
            property: None,
            parts: folders,
        });
    }
    for map in properties
        .iter()
        .filter(|map| !map.choices.is_empty())
        .take(3)
    {
        let mut values: BTreeMap<String, (String, usize)> = BTreeMap::new();
        for value in &map.choices {
            let id = format!("property:{}={value}", map.from);
            let count = members
                .iter()
                .filter(|at| in_part(&notes[**at], &id))
                .count();
            values.insert(id, (value.clone(), count));
        }
        let values = parts(values);
        if values.len() >= 2 {
            out.push(Split {
                by: "property".into(),
                property: Some(map.from.clone()),
                parts: values,
            });
        }
    }
    let mut tags: BTreeMap<String, (String, usize)> = BTreeMap::new();
    for &at in members {
        for tag in &notes[at].front_tags {
            tags.entry(format!("tag:{tag}"))
                .or_insert_with(|| (format!("#{tag}"), 0))
                .1 += 1;
        }
    }
    // A note with two of the tags is in the first part only, as in the plan.
    let mut tags = parts(tags);
    let mut left: Vec<usize> = members.to_vec();
    for part in &mut tags {
        let before = left.len();
        left.retain(|at| !in_part(&notes[*at], &part.id));
        part.notes = before - left.len();
    }
    tags.retain(|part| part.notes >= MIN_OBJECT_NOTES);
    if !tags.is_empty() {
        out.push(Split {
            by: "tag".into(),
            property: None,
            parts: tags,
        });
    }
    out
}

impl Detection {
    pub fn kinds(&self) -> BTreeSet<&str> {
        self.verdicts
            .iter()
            .flat_map(|verdict| match verdict {
                Verdict::Plain => Vec::new(),
                Verdict::Sure(key) | Verdict::Unsure(key) => vec![key.as_str()],
                Verdict::Torn(keys) => keys.iter().map(String::as_str).collect(),
            })
            .collect()
    }

    /// Singular, plural, icon, and whether every object notebook has it.
    pub fn name(&self, key: &str) -> (String, String, String, bool) {
        let built_in = pkm_objects::object_notebook_types();
        if let Some(kind) = built_in
            .types()
            .iter()
            .find(|kind| kind.name.to_lowercase() == key)
        {
            return (
                kind.name.clone(),
                kind.plural.clone(),
                kind.icon.clone(),
                true,
            );
        }
        if let Some(kind) = lookup(key).or_else(|| words::by_name(key)) {
            return (
                kind.name.into(),
                kind.plural.into(),
                kind.icon.into(),
                false,
            );
        }
        let (name, plural) = self
            .named
            .get(key)
            .cloned()
            .unwrap_or_else(|| (words::title_case(key), plural_of(&words::title_case(key))));
        (name, plural, "objects".into(), false)
    }

    pub fn suggestions(&self, gathered: &Gathered<'_>) -> Suggestions {
        let notes = &gathered.notes;
        let kinds = property_kinds(notes, &gathered.registry);
        let mut types = Vec::new();
        for key in self.kinds() {
            let of = |wanted: Verdict| -> Vec<usize> {
                (0..notes.len())
                    .filter(|at| self.verdicts[*at] == wanted)
                    .collect()
            };
            let sure = of(Verdict::Sure(key.to_owned()));
            let unsure = of(Verdict::Unsure(key.to_owned()));
            let (name, plural, icon, built_in) = self.name(key);
            // One stray hint is not a kind of thing worth a new type.
            if sure.is_empty() && unsure.len() < MIN_OBJECT_NOTES && !built_in {
                continue;
            }
            let members = if sure.is_empty() { &unsure } else { &sure };
            let mut reasons: BTreeMap<(ReasonKind, &str), usize> = BTreeMap::new();
            for &at in members {
                let mut seen = HashSet::new();
                for found in self.evidence[at].iter().filter(|found| found.key == key) {
                    let value = if found.kind == ReasonKind::Name && key == "daily" {
                        ""
                    } else {
                        found.value.as_str()
                    };
                    if seen.insert((found.kind, value)) {
                        *reasons.entry((found.kind, value)).or_default() += 1;
                    }
                }
            }
            let mut reasons: Vec<Reason> = reasons
                .into_iter()
                .map(|((kind, value), notes)| Reason {
                    kind,
                    value: value.to_owned(),
                    notes,
                })
                .collect();
            reasons.sort_by(|a, b| b.notes.cmp(&a.notes).then(a.kind.cmp(&b.kind)));
            reasons.truncate(6);
            let properties = properties(key, members, notes, &kinds);
            let paths = |of: &[usize]| of.iter().map(|at| notes[*at].source.to_owned()).collect();
            let splits = splits(members, notes, &properties, (&name, &plural));
            types.push(Suggestion {
                id: key.to_owned(),
                name,
                plural,
                icon,
                built_in,
                recommended: !sure.is_empty() && (built_in || sure.len() >= MIN_OBJECT_NOTES),
                reasons,
                examples: members
                    .iter()
                    .step_by((members.len() / 5).max(1))
                    .take(5)
                    .map(|at| notes[*at].source.to_owned())
                    .collect(),
                splits,
                properties,
                sure: paths(&sure),
                unsure: paths(&unsure),
            });
        }
        types.sort_by(|a, b| {
            (b.recommended, b.sure.len(), b.unsure.len(), &a.name).cmp(&(
                a.recommended,
                a.sure.len(),
                a.unsure.len(),
                &b.name,
            ))
        });
        let offered: HashSet<&str> = types.iter().map(|kind| kind.id.as_str()).collect();
        let undecided = notes
            .iter()
            .zip(&self.verdicts)
            .filter_map(|(note, verdict)| match verdict {
                Verdict::Torn(keys) => Some(Undecided {
                    path: note.source.to_owned(),
                    could_be: keys
                        .iter()
                        .filter(|key| offered.contains(key.as_str()))
                        .cloned()
                        .collect(),
                }),
                _ => None,
            })
            .collect();
        let taken: usize = types
            .iter()
            .filter(|kind| kind.recommended)
            .map(|kind| kind.sure.len())
            .sum();
        let total = notes
            .iter()
            .filter(|note| !matches!(note.role, Role::Template | Role::Drawing))
            .count();
        Suggestions {
            undecided,
            notes: total,
            plain: total - taken,
            types,
        }
    }
}
