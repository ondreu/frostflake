//! Joins the frontmatter of two objects that become one. Every property of
//! the second object ends up in the first: a key only it has moves over with
//! its own bytes, and two different values are a question for the person.

use serde_json::Value;
use yaml_rust2::{Yaml, yaml::Hash};

use crate::schema::{Entry, difference, entries, is_empty_value, read_mapping};
use crate::{frontmatter_block, yaml_key, yaml_to_json};

/// Which value a property keeps when both objects have one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Pick {
    Keep,
    Other,
    /// Both lists in one, without repeats.
    Both,
}

/// One property with two different values.
#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
pub struct Difference {
    pub key: String,
    pub keep: Value,
    pub other: Value,
    /// Whether [`Pick::Both`] makes sense: one of them is a list.
    pub both: bool,
    pub picked: Option<Pick>,
}

/// The items of a list, or a single value as one item.
fn items(value: &Yaml) -> Vec<Yaml> {
    match value {
        Yaml::Array(items) => items.clone(),
        value => vec![value.clone()],
    }
}

/// `keep` with the properties of `other`. Undecided differences keep the
/// value of `keep` and come back without a pick. Keys in `skip` stay as they
/// are in `keep`. The body of `other` is not looked at.
pub fn join_frontmatter(
    keep: &str,
    other: &str,
    picks: &std::collections::BTreeMap<String, Pick>,
    skip: &[&str],
) -> Result<(String, Vec<Difference>), &'static str> {
    let Some((_, _, theirs)) = frontmatter_block(other) else {
        return Ok((keep.to_owned(), Vec::new()));
    };
    let their_values = read_mapping(theirs)?;
    let bare = frontmatter_block(keep).is_none();
    let eol = crate::eol_of(keep);
    let mut text = keep.to_owned();
    if bare {
        let bom = keep.len() - keep.trim_start_matches('\u{feff}').len();
        if crate::opens_frontmatter(keep) {
            return Err("invalid_frontmatter");
        }
        text.insert_str(bom, &format!("---{eol}---{eol}"));
    }
    let (_, _, ours) = frontmatter_block(&text).ok_or("invalid_frontmatter")?;
    let mut expected = read_mapping(ours)?;
    let start = crate::offset_in(&text, ours);
    let end = start + ours.len();
    let own = entries(ours);
    let mut seen = std::collections::BTreeSet::new();
    if own
        .iter()
        .filter_map(|entry| entry.key)
        .any(|key| !seen.insert(key))
    {
        return Err("duplicate_key");
    }
    // Their line endings follow the note they come into.
    let lines = |raw: &str| {
        let mut raw = raw.replace("\r\n", "\n");
        if !raw.ends_with('\n') {
            raw.push('\n');
        }
        raw.replace('\n', eol)
    };
    let mut replaced: Vec<Option<String>> = own.iter().map(|_| None).collect();
    let mut added = String::new();
    let mut differences = Vec::new();
    for entry in entries(theirs) {
        let raw = &theirs[entry.start..entry.end];
        let Some(key) = entry.key else {
            // A comment on its own line is the person's words too.
            if !raw.trim().is_empty() {
                added.push_str(&lines(raw));
            }
            continue;
        };
        if key == "type" || skip.contains(&key) {
            continue;
        }
        let name = Yaml::String(key.to_owned());
        let value = their_values
            .get(&name)
            .ok_or("unsupported_frontmatter_layout")?;
        let Some(current) = expected.get(&name).cloned() else {
            added.push_str(&lines(raw));
            expected.insert(name, value.clone());
            continue;
        };
        let at = own
            .iter()
            .position(|entry| entry.key == Some(key))
            .ok_or("unsupported_frontmatter_layout")?;
        let mut comment = |entry: &Entry<'_>, inner: &str| {
            if let Some(comment) = entry.comment(inner) {
                added.push_str(comment);
                added.push_str(eol);
            }
        };
        if current == *value || is_empty_value(value) {
            comment(&entry, theirs);
            continue;
        }
        if is_empty_value(&current) {
            comment(&own[at], ours);
            replaced[at] = Some(lines(raw));
            expected.insert(name, value.clone());
            continue;
        }
        let both = matches!(current, Yaml::Array(_)) || matches!(value, Yaml::Array(_));
        let picked = picks.get(key).copied();
        if picked == Some(Pick::Both) && !both {
            return Err("invalid_choice");
        }
        differences.push(Difference {
            key: key.to_owned(),
            keep: yaml_to_json(&current),
            other: yaml_to_json(value),
            both,
            picked,
        });
        match picked {
            None | Some(Pick::Keep) => comment(&entry, theirs),
            Some(Pick::Other) => {
                comment(&own[at], ours);
                replaced[at] = Some(lines(raw));
                expected.insert(name, value.clone());
            }
            Some(Pick::Both) => {
                comment(&entry, theirs);
                let mut all = items(&current);
                for item in items(value) {
                    if !all.contains(&item) {
                        all.push(item);
                    }
                }
                let list = yaml_to_json(&Yaml::Array(all));
                let line = own[at].with_value(ours, &yaml_key(key), &list, eol);
                expected.extend(read_mapping(&line)?);
                replaced[at] = Some(line);
            }
        }
    }
    if picks
        .keys()
        .any(|key| differences.iter().all(|difference| difference.key != *key))
    {
        return Err("unknown_choice");
    }
    let mut next = String::new();
    let mut at = 0;
    for (entry, replacement) in own.iter().zip(replaced) {
        next.push_str(&ours[at..entry.start]);
        match replacement {
            Some(text) => next.push_str(&text),
            None => next.push_str(&ours[entry.start..entry.end]),
        }
        at = entry.end;
    }
    next.push_str(&ours[at..]);
    next.push_str(&added);
    if next.is_empty() {
        return Ok((keep.to_owned(), differences));
    }
    check(&next, &expected)?;
    text.replace_range(start..end, &next);
    Ok((text, differences))
}

fn check(inner: &str, expected: &Hash) -> Result<(), &'static str> {
    let parsed = read_mapping(inner)?;
    let same = parsed.len() == expected.len()
        && parsed
            .iter()
            .all(|(key, value)| expected.get(key) == Some(value));
    if same {
        Ok(())
    } else {
        Err("unsupported_frontmatter_layout")
    }
}

/// Where the body of a note starts.
pub fn body_start(source: &str) -> usize {
    frontmatter_block(source).map_or_else(
        || source.len() - source.trim_start_matches('\u{feff}').len(),
        |(_, end, _)| end,
    )
}

/// A copy of a type's definition under another name.
pub fn split_definition(source: &str, name: &str, plural: &str) -> Result<String, &'static str> {
    let rename = crate::schema::SchemaChange::RenameType {
        to: name.to_owned(),
        plural: plural.to_owned(),
    };
    rename.validate()?;
    let mut text = source.to_owned();
    if let Some(splice) = crate::schema::plan_template_schema_edit(source, &rename)?.splice {
        text.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
    }
    let made = crate::definition_of(&text).ok_or("invalid_template")?;
    if made.name != name || made.plural != plural {
        return Err("unsupported_frontmatter_layout");
    }
    Ok(text)
}

/// Says in the type that `key` is a date in it, whatever it is elsewhere.
pub fn say_date(source: &str, key: &str) -> Result<String, &'static str> {
    crate::block::set(source, Some("kinds"), key, Some("date"))
}

/// Marks a date a type already lists as one the app keeps.
pub fn mark_auto(source: &str, key: &str) -> Result<crate::schema::ByteSplice, &'static str> {
    let mut updated = crate::block::set(source, Some("auto"), key, Some("true"))?;
    // The template's own value (often `{{date}}`) was only a preset.
    if let Ok(splice) = crate::schema::plan_value(&updated, key, &Value::Null) {
        updated.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
    }
    let landed = crate::definition_of(&updated).is_some_and(|definition| {
        definition
            .properties
            .iter()
            .any(|property| property.key == key && property.auto)
    });
    if !landed {
        return Err("unsupported_frontmatter_layout");
    }
    Ok(difference(source, &updated))
}

/// Replaces one top-level value of a note, keeping its comment.
pub fn set_value(
    source: &str,
    key: &str,
    value: &Value,
) -> Result<crate::schema::ByteSplice, &'static str> {
    crate::schema::plan_value(source, key, value)
}

/// The top-level values of a note's frontmatter; empty without any.
pub fn values(source: &str) -> Result<serde_json::Map<String, Value>, &'static str> {
    let Some((_, _, inner)) = frontmatter_block(source) else {
        return Ok(serde_json::Map::new());
    };
    Ok(read_mapping(inner)?
        .iter()
        .filter_map(|(key, value)| Some((key.as_str()?.to_owned(), yaml_to_json(value))))
        .collect())
}

/// Whether the property holds a mapping, which no kind of property reads.
pub fn holds_mapping(source: &str, key: &str) -> bool {
    frontmatter_block(source)
        .and_then(|(_, _, inner)| read_mapping(inner).ok())
        .is_some_and(|map| {
            let value = map.get(&Yaml::String(key.to_owned()));
            value.is_some_and(|value| value.as_hash().is_some())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picks(list: &[(&str, Pick)]) -> std::collections::BTreeMap<String, Pick> {
        list.iter()
            .map(|(key, pick)| ((*key).to_owned(), *pick))
            .collect()
    }

    const KEEP: &str = "\u{feff}---\r\ntype: Book # k\r\nauthor: Herbert\r\ntags:\r\n  - a\r\n  - é\r\nstatus:\r\nodd:   1\r\n---\r\nBody\r\n";
    const OTHER: &str = "---\ntype: Book\n# theirs\nauthor: Frank # full\ntags: [é, b]\nstatus: Read\nodd: 1 # same\npages: |\n  four\n  lines\n---\nOther\n";

    #[test]
    fn every_property_arrives_and_differences_are_asked() {
        let (text, asked) = join_frontmatter(KEEP, OTHER, &picks(&[]), &[]).unwrap();
        assert_eq!(
            text,
            "\u{feff}---\r\ntype: Book # k\r\nauthor: Herbert\r\ntags:\r\n  - a\r\n  - é\r\nstatus: Read\r\nodd:   1\r\n# theirs\r\n# full\r\n# same\r\npages: |\r\n  four\r\n  lines\r\n---\r\nBody\r\n"
        );
        let keys: Vec<_> = asked.iter().map(|d| (d.key.as_str(), d.both)).collect();
        assert_eq!(keys, [("author", false), ("tags", true)]);
        assert!(asked.iter().all(|d| d.picked.is_none()));
    }

    #[test]
    fn picks_decide() {
        let chosen = picks(&[("author", Pick::Other), ("tags", Pick::Both)]);
        let (text, asked) = join_frontmatter(KEEP, OTHER, &chosen, &[]).unwrap();
        let read = values(&text).unwrap();
        assert_eq!(read["author"], "Frank");
        assert_eq!(read["tags"], serde_json::json!(["a", "é", "b"]));
        assert!(asked.iter().all(|d| d.picked.is_some()));
        assert!(text.ends_with("---\r\nBody\r\n"));
        assert_eq!(
            join_frontmatter(KEEP, OTHER, &picks(&[("author", Pick::Both)]), &[]).unwrap_err(),
            "invalid_choice"
        );
        assert_eq!(
            join_frontmatter(KEEP, OTHER, &picks(&[("gone", Pick::Keep)]), &[]).unwrap_err(),
            "unknown_choice"
        );
    }

    #[test]
    fn a_note_without_properties_takes_theirs_and_broken_ones_are_refused() {
        let (text, _) = join_frontmatter("Plain\n", "---\na: 1\n---\n", &picks(&[]), &[]).unwrap();
        assert_eq!(text, "---\na: 1\n---\nPlain\n");
        assert_eq!(
            join_frontmatter("Plain\n", "No\n", &picks(&[]), &[])
                .unwrap()
                .0,
            "Plain\n"
        );
        for broken in ["---\na: [\n---\n", "---\na: 1\na: 2\n---\n"] {
            assert!(join_frontmatter("Plain\n", broken, &picks(&[]), &[]).is_err());
            assert!(join_frontmatter(broken, "---\nb: 1\n---\n", &picks(&[]), &[]).is_err());
        }
    }
}
