//! What each note says about itself and what other notes say about it.

use std::collections::{BTreeMap, BTreeSet};

use pkm_core::conventions::{self, DAILY_NOTES, PERIODIC_NOTES, TEMPLATER, TEMPLATES};
use pkm_objects::PropertyKind;
use pkm_retrieval::{
    link_update::MOVABLE_EXTENSIONS,
    links::LinkResolver,
    metadata::{self, Link, LinkKind},
};
use serde_json::Value;

use super::words;
use crate::source::Snapshot;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Note,
    Template,
    Drawing,
    /// A note that lists a folder's notes: `Books/Books.md`, `index.md`.
    Index,
}

#[derive(Debug)]
pub struct Note<'a> {
    /// The path in the source, and the same path as detection reads it
    /// (without Notion ids).
    pub source: &'a str,
    pub path: String,
    pub text: &'a str,
    pub role: Role,
    /// Frontmatter, in source order.
    pub props: Vec<(String, Value)>,
    /// `key:: value` lines of the Dataview plugin.
    pub inline: Vec<(String, String)>,
    pub front_tags: BTreeSet<String>,
    pub tags: BTreeSet<String>,
    /// Index of the notes its text links to.
    pub links: Vec<usize>,
    /// The notes its frontmatter links to, with the key.
    pub roles: Vec<(String, usize)>,
    /// `YYYY-MM-DD` when the name is a day and the note is a daily one.
    pub day: Option<String>,
}

impl Note<'_> {
    pub fn stem(&self) -> &str {
        stem(&self.path)
    }

    pub fn folder(&self) -> &str {
        folder(&self.path)
    }

    pub fn prop(&self, key: &str) -> Option<&Value> {
        self.props
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(key))
            .map(|(_, value)| value)
    }
}

pub fn folder(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

pub fn stem(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    let cut = name.len().saturating_sub(3);
    match name.get(cut..) {
        Some(end) if end.eq_ignore_ascii_case(".md") => &name[..cut],
        _ => name,
    }
}

pub struct Gathered<'a> {
    pub notes: Vec<Note<'a>>,
    /// Property kinds the person set in Obsidian.
    pub registry: BTreeMap<String, PropertyKind>,
}

/// `.obsidian/types.json`: Obsidian keeps the kinds under `types`.
fn registry(snapshot: &Snapshot) -> BTreeMap<String, PropertyKind> {
    let Some(Value::Object(map)) = snapshot
        .config(TYPES)
        .and_then(|text| serde_json::from_str(text).ok())
    else {
        return BTreeMap::new();
    };
    let map = match map.get("types") {
        Some(Value::Object(types)) => types.clone(),
        _ => map,
    };
    map.iter()
        .filter_map(|(key, word)| {
            Some((
                key.clone(),
                pkm_objects::property_kind_from_registry(word.as_str()?),
            ))
        })
        .collect()
}

/// Obsidian's own list of property kinds.
pub const TYPES: &str = ".obsidian/types.json";

/// Scalar texts of a value: itself, or the items of a list.
pub fn texts(value: &Value) -> Vec<String> {
    match value {
        Value::String(text) => vec![text.clone()],
        Value::Number(number) => vec![number.to_string()],
        Value::Bool(flag) => vec![flag.to_string()],
        Value::Array(items) => items.iter().flat_map(texts).collect(),
        Value::Null | Value::Object(_) => Vec::new(),
    }
}

fn wiki(target: &str) -> Link {
    Link {
        kind: LinkKind::Wikilink,
        target: target.to_owned(),
        heading: None,
        block: None,
        alias: None,
        start_byte: 0,
        end_byte: 0,
    }
}

fn inline_fields(text: &str) -> Vec<(String, String)> {
    if !text.contains("::") {
        return Vec::new();
    }
    let tree = pkm_syntax::parse(text);
    let mut prose = pkm_syntax::query::prose_ranges(text, &tree)
        .into_iter()
        .peekable();
    pkm_syntax::front::line_ranges(text, 0..text.len())
        .filter_map(|range| {
            let line = &text[range.clone()];
            let (written, value) = line.split_once("::")?;
            let at = range.start + written.len();
            while prose.next_if(|own| own.end <= at).is_some() {}
            if prose.peek().is_none_or(|own| at < own.start) {
                return None;
            }
            let key = written
                .trim_start_matches(['-', '*', ' ', '\t'])
                .trim_matches(['*', '_', ' ']);
            (!key.is_empty()
                && key.len() < 40
                && key
                    .chars()
                    .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_'))
                && !value.trim().is_empty())
            .then(|| (key.to_lowercase(), value.trim().to_owned()))
        })
        .collect()
}

/// The day a daily note's name stands for.
struct Daily {
    folder: Option<String>,
    parts: Option<Vec<pkm_template::DatePart>>,
}

impl Daily {
    fn new(snapshot: &Snapshot, names: &[String]) -> Self {
        let config = conventions::daily_from_configs(
            snapshot.config(DAILY_NOTES),
            snapshot.config(PERIODIC_NOTES),
        )
        .or_else(|| conventions::infer_daily(names));
        let format = config.as_ref().map(|found| {
            let format = found.date_format.as_str();
            format.rsplit('/').next().unwrap_or(format).to_owned()
        });
        Self {
            folder: config.map(|found| found.folder.trim_matches('/').to_owned()),
            parts: format.and_then(|format| pkm_template::date_parts(&format).ok()),
        }
    }

    fn day(&self, path: &str) -> Option<String> {
        let home = self.folder.as_deref()?;
        let here = folder(path);
        let inside = home.is_empty() && here.is_empty()
            || !home.is_empty()
                && (here == home
                    || here
                        .strip_prefix(home)
                        .is_some_and(|rest| rest.starts_with('/')));
        if !inside {
            return None;
        }
        let name = stem(path);
        let parsed = self
            .parts
            .as_deref()
            .and_then(|parts| pkm_template::parse_parts(name, parts))
            .or_else(|| pkm_template::parse_date(name))?;
        Some(format!("{:04}-{:02}-{:02}", parsed.0, parsed.1, parsed.2))
    }
}

fn template_folder(path: &str, configured: Option<&str>) -> bool {
    let here = folder(path);
    if let Some(home) = configured
        .map(|home| home.trim_matches('/'))
        .filter(|home| !home.is_empty())
        && (here == home
            || here
                .strip_prefix(home)
                .is_some_and(|rest| rest.starts_with('/')))
    {
        return true;
    }
    here.split('/')
        .any(|part| words::singular(&words::plain_name(part)).eq_ignore_ascii_case("template"))
}

fn is_index(path: &str) -> bool {
    let name = stem(path).to_lowercase();
    let own = folder(path).rsplit('/').next().unwrap_or("").to_lowercase();
    let bare = words::plain_name(&name).to_lowercase();
    matches!(
        bare.as_str(),
        "index" | "readme" | "moc" | "home" | "dashboard" | "contents" | "start here"
    ) || name.ends_with(" moc")
        || name.starts_with("moc ")
        || !own.is_empty() && (name == own || bare == words::plain_name(&own))
}

pub fn gather(snapshot: &Snapshot) -> Gathered<'_> {
    let mut sources: Vec<(&str, String, &str)> = snapshot
        .entries
        .iter()
        .filter(|entry| crate::plan::is_markdown(&entry.path))
        .filter_map(|entry| {
            let text = entry.text()?;
            Some((
                entry.path.as_str(),
                crate::plan::clean_path(&entry.path).0,
                text,
            ))
        })
        .collect();
    sources.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(b.0)));
    let names: Vec<String> = sources.iter().map(|(_, path, _)| path.clone()).collect();
    let daily = Daily::new(snapshot, &names);
    let templates =
        conventions::templates_from_configs(snapshot.config(TEMPLATES), snapshot.config(TEMPLATER));
    let resolver = LinkResolver::new(names.iter().cloned());
    let index: std::collections::HashMap<&str, usize> = names
        .iter()
        .enumerate()
        .map(|(at, path)| (path.as_str(), at))
        .collect();
    let notes = sources
        .into_iter()
        .map(|(source, path, text)| {
            let role = if path.to_ascii_lowercase().ends_with(".excalidraw.md") {
                Role::Drawing
            } else if template_folder(&path, templates.as_deref()) {
                Role::Template
            } else if is_index(&path) {
                Role::Index
            } else {
                Role::Note
            };
            if role == Role::Drawing {
                return Note {
                    source,
                    path,
                    text,
                    role,
                    props: Vec::new(),
                    inline: Vec::new(),
                    front_tags: BTreeSet::new(),
                    tags: BTreeSet::new(),
                    links: Vec::new(),
                    roles: Vec::new(),
                    day: None,
                };
            }
            let front = metadata::frontmatter(text);
            let mut props: Vec<(String, Value)> = match front.and_then(|front| front.value) {
                Some(Value::Object(map)) => map.into_iter().collect(),
                _ => Vec::new(),
            };
            if let Some(block) = pkm_syntax::front::block(text) {
                let order: Vec<String> = pkm_syntax::front::entries(text, block.body)
                    .into_iter()
                    .filter_map(|entry| Some(super::front::key_text(&text[entry.key?])))
                    .collect();
                props.sort_by_key(|(key, _)| order.iter().position(|named| named == key));
            }
            let resolve = |link: &Link| {
                resolver
                    .resolve(&path, link)
                    .and_then(|found| index.get(found.as_str()).copied())
            };
            let mut roles = Vec::new();
            for (key, value) in &props {
                for text in texts(value) {
                    if let Some(at) =
                        words::wikilink(&text).and_then(|target| resolve(&wiki(target)))
                    {
                        roles.push((key.to_lowercase(), at));
                    }
                }
            }
            let links = metadata::links_to(text, MOVABLE_EXTENSIONS)
                .iter()
                .filter(|link| !link.target.is_empty())
                .filter_map(resolve)
                .collect();
            Note {
                source,
                role,
                inline: inline_fields(text),
                front_tags: metadata::frontmatter_tags(text).into_iter().collect(),
                tags: metadata::tags(text).into_iter().collect(),
                links,
                roles,
                day: (role != Role::Template).then(|| daily.day(&path)).flatten(),
                props,
                text,
                path,
            }
        })
        .collect();
    Gathered {
        notes,
        registry: registry(snapshot),
    }
}

#[cfg(test)]
mod tests {
    use super::inline_fields;

    #[test]
    fn fields_shown_in_code_are_no_values() {
        let text = "Author:: Ada\n\n````\n```\nIn:: code\n```\nStill:: code\n````\n\n    Also:: code\n\n- **Year**:: 2026\n\n%%\nHidden:: x\n%%\n";
        let found = inline_fields(text);
        let keys: Vec<&str> = found.iter().map(|(key, _)| key.as_str()).collect();
        assert_eq!(keys, ["author", "year"]);
    }
}
