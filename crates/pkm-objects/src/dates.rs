//! The two dates the app keeps for an object: `created`, written once, and
//! `updated`, written with the first save of an editing session. A type opts
//! in through `frostflake: {auto: {created: true, updated: true}}`, so a
//! property of the same name that a person keeps by hand is never taken over.

use serde_json::Value;
use yaml_rust2::Yaml;

use crate::schema::{ByteSplice, SchemaChange, plan_schema_edit, plan_value, read_mapping};
use crate::{ObjectType, Property, PropertyKind, frontmatter_block};

pub const CREATED: &str = "created";
pub const UPDATED: &str = "updated";
/// Both, in the order a new type lists them.
pub const DATES: [&str; 2] = [CREATED, UPDATED];

/// The type of a day's page, and the property that says which day it is.
pub const DAILY: &str = "Daily";
pub const DAY: &str = "date";

/// The property the app keeps under `key`.
pub fn date_property(key: &str) -> Property {
    Property {
        key: key.to_owned(),
        kind: PropertyKind::Date,
        auto: true,
        ..Default::default()
    }
}

/// Whether the app keeps `key` for objects of this type.
pub fn keeps(kind: &ObjectType, key: &str) -> bool {
    kind.properties
        .iter()
        .any(|property| property.auto && property.key == key)
}

/// Gives a new type the dates it asks for. A date property of the same name
/// becomes the app's; one of another kind is the person's own and stays.
pub fn add_dates(kind: &mut ObjectType, keys: &[&str]) {
    for key in DATES.into_iter().filter(|key| keys.contains(key)) {
        match kind.properties.iter_mut().find(|found| found.key == key) {
            Some(found) if found.kind == PropertyKind::Date => found.auto = true,
            Some(_) => {}
            None => kind.properties.push(date_property(key)),
        }
    }
}

/// One top-level frontmatter value; `None` for a missing key, no frontmatter
/// or frontmatter that does not read.
fn value_of(source: &str, key: &str) -> Option<Yaml> {
    let (_, _, inner) = frontmatter_block(source)?;
    read_mapping(inner)
        .ok()?
        .get(&Yaml::String(key.to_owned()))
        .cloned()
}

/// The type a note says it has.
pub fn type_of(source: &str) -> Option<String> {
    value_of(source, "type")?.as_str().map(str::to_owned)
}

/// The type a template defines, when it is `type_name` and the app keeps a
/// date for it. `word` is the vault-wide kind of a property: a key registered
/// as something else than a date is not the app's to write.
pub fn dated_type(
    path: &str,
    template: &str,
    type_name: &str,
    word: impl Fn(&str) -> Option<String>,
) -> Option<ObjectType> {
    let definition = crate::definition_of(template)?;
    if definition.name != type_name {
        return None;
    }
    let mut kind = definition.into_type(path, &[]).ok()?;
    let shared = |property: &&mut crate::Property| property.auto && !property.own;
    for property in kind.properties.iter_mut().filter(shared) {
        if let Some(word) = word(&property.key) {
            property.kind = crate::property_kind_from_registry(&word);
        }
        property.drop_unfit_hints();
    }
    Some(kind)
}

/// Whether a file directly in the templates folder defines a type or belongs
/// to one. It lists the same properties, but it is no object.
pub fn is_template(source: &str) -> bool {
    crate::has_definition(source) || crate::template_of(source).is_some()
}

/// The note's `updated` time, when it holds one.
pub fn updated_of(source: &str) -> Option<String> {
    let value = value_of(source, UPDATED)?;
    let text = value.as_str()?;
    pkm_syntax::instant(text).map(|_| text.to_owned())
}

/// Whether the session that wrote `stamped` still stands in this text: its
/// time, or a later one from another device. An undo may have put back an
/// older one.
pub fn still_stamped(source: &str, stamped: &str) -> bool {
    updated_of(source).is_some_and(|value| {
        value == stamped || pkm_syntax::instant(&value) > pkm_syntax::instant(stamped)
    })
}

/// One date written into a note: over an empty or older value, or at the end
/// of the frontmatter when the object lacks what its type keeps. Words that
/// are no time stay, and so does frontmatter that cannot be edited safely.
fn plan_date(source: &str, key: &str, now: &str) -> Option<ByteSplice> {
    let value = Value::String(now.to_owned());
    match value_of(source, key) {
        None => {
            frontmatter_block(source)?;
            let add = SchemaChange::Add {
                key: key.to_owned(),
                kind: PropertyKind::Date,
                preset: Some(value),
                target: None,
                choices: None,
                stars: None,
                many: false,
                auto: false,
            };
            plan_schema_edit(source, &add).ok()?.splice
        }
        Some(Yaml::Null) => plan_value(source, key, &value).ok(),
        Some(Yaml::String(text)) if text.is_empty() || pkm_syntax::instant(&text).is_some() => {
            plan_value(source, key, &value).ok()
        }
        Some(_) => None,
    }
}

/// Writes `now` as `updated` into the text an edit turned `before` into.
/// `None` leaves the edit alone, as when it set `updated` itself.
pub fn plan_updated(before: &str, after: &str, now: &str) -> Option<ByteSplice> {
    if value_of(after, UPDATED) != value_of(before, UPDATED) {
        return None;
    }
    plan_date(after, UPDATED, now)
}

/// Writes `value` as `created` where a note of a type that keeps it has none.
pub fn plan_created(source: &str, value: &str) -> Option<ByteSplice> {
    let blank = value_of(source, CREATED).is_none_or(|found| match found {
        Yaml::Null => true,
        found => found.as_str().is_some_and(str::is_empty),
    });
    blank.then(|| plan_date(source, CREATED, value)).flatten()
}

/// Whether two texts say the same under `key`.
pub fn same_value(left: &str, right: &str, key: &str) -> bool {
    value_of(left, key) == value_of(right, key)
}

/// `patches` of `source` (sorted, not overlapping) with one more change that
/// was planned on their result, as patches of `source` again.
pub fn with_splice(source: &str, patches: &[ByteSplice], splice: ByteSplice) -> Vec<ByteSplice> {
    let mut shift = 0isize;
    let mut at = patches.len();
    for (index, patch) in patches.iter().enumerate() {
        let start = patch.start_byte.wrapping_add_signed(shift);
        let end = start + patch.replacement.len();
        if splice.end_byte <= start {
            at = index;
            break;
        }
        if splice.start_byte < end {
            // Both changed the same place: one patch says it all.
            let mut text = apply(source, patches);
            text.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
            return vec![crate::schema::difference(source, &text)];
        }
        shift += patch.replacement.len() as isize - (patch.end_byte - patch.start_byte) as isize;
    }
    let mut out = patches.to_vec();
    let start_byte = splice.start_byte.wrapping_add_signed(-shift);
    let end_byte = splice.end_byte.wrapping_add_signed(-shift);
    // Two that start at one byte are refused as overlapping: they become one.
    if let Some(next) = out.get_mut(at)
        && next.start_byte == start_byte
    {
        next.replacement.insert_str(0, &splice.replacement);
    } else if let Some(last) = at.checked_sub(1).and_then(|at| out.get_mut(at))
        && last.start_byte == start_byte
    {
        last.end_byte = end_byte;
        last.replacement.push_str(&splice.replacement);
    } else {
        out.insert(
            at,
            ByteSplice {
                start_byte,
                end_byte,
                replacement: splice.replacement,
            },
        );
    }
    out
}

/// The text after sorted, non-overlapping patches.
pub fn apply(source: &str, patches: &[ByteSplice]) -> String {
    let mut out = String::with_capacity(source.len());
    let mut at = 0;
    for patch in patches {
        out.push_str(&source[at..patch.start_byte]);
        out.push_str(&patch.replacement);
        at = patch.end_byte;
    }
    out.push_str(&source[at..]);
    out
}

/// Fills the dates a note was created without: notes made from a template or
/// a capture, not through [`crate::plan_object`]. A value it has stays.
pub fn fill_new(source: &str, kind: &ObjectType, now: &str) -> String {
    let mut text = source.to_owned();
    for key in DATES.into_iter().filter(|key| keeps(kind, key)) {
        let open = value_of(&text, key).is_none_or(|value| match value {
            Yaml::Null => true,
            value => value.as_str().is_some_and(str::is_empty),
        });
        if let Some(splice) = plan_date(&text, key, now).filter(|_| open) {
            text.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;

    const NOW: &str = "2026-12-22T14:03:05+01:00";

    fn splice(start_byte: usize, end_byte: usize, replacement: &str) -> ByteSplice {
        ByteSplice {
            start_byte,
            end_byte,
            replacement: replacement.into(),
        }
    }

    /// The edit with the time folded in, as one patch list on `before`.
    fn save(before: &str, patches: &[ByteSplice]) -> String {
        let after = apply(before, patches);
        let Some(stamp) = plan_updated(before, &after, NOW) else {
            return after;
        };
        let folded = with_splice(before, patches, stamp);
        assert!(
            folded
                .windows(2)
                .all(|pair| pair[0].end_byte <= pair[1].start_byte),
            "{folded:?}"
        );
        apply(before, &folded)
    }

    #[test]
    fn a_save_writes_the_time_and_nothing_else() {
        for eol in ["\n", "\r\n"] {
            let lines = |lines: &[&str]| lines.join(eol);
            let before = lines(&[
                "---",
                "type: Book # mine",
                "updated: 2026-01-01T00:00:00Z # kept",
                "x:   odd",
                "---",
                "Body é",
                "",
            ]);
            let at = before.find("Body").unwrap();
            let status = before.find("odd").unwrap();
            let saved = save(
                &before,
                &[splice(status, status + 3, "even"), splice(at, at, "New ")],
            );
            let expected = before
                .replace("2026-01-01T00:00:00Z", NOW)
                .replace("odd", "even")
                .replace("Body", "New Body");
            assert_eq!(saved, expected);
        }
    }

    #[test]
    fn an_edit_around_the_property_still_lands_whole() {
        let before = "---\ntype: Book\nupdated:\nstatus: a\n---\nBody\n";
        // One patch over the whole note, as a restored draft writes it.
        let after = "---\ntype: Book\nupdated:\nstatus: b\n---\nText\n";
        assert_eq!(
            save(before, &[splice(0, before.len(), after)]),
            after.replace("updated:", &format!("updated: {NOW}"))
        );
        // A patch that ends where the property starts, and one after it.
        let at = before.find("updated").unwrap();
        assert_eq!(
            save(before, &[splice(at, at, "more: 1\n")]),
            before.replace("updated:", &format!("more: 1\nupdated: {NOW}"))
        );
    }

    #[test]
    fn an_edit_of_updated_itself_and_words_are_left_alone() {
        let before = "---\ntype: Book\nupdated: 2026-01-01T00:00:00Z\n---\n";
        let at = before.find("2026").unwrap();
        let undone = [splice(at, at + 20, "2025-01-01T00:00:00Z")];
        assert_eq!(save(before, &undone), apply(before, &undone));
        let words = "---\ntype: Book\nupdated: last week\n---\nBody\n";
        assert!(plan_updated(words, &format!("{words}x"), NOW).is_none());
        // Looks like a time, but names none: also the person's own text.
        for odd in [
            "2026-01-01T00:00:00+99:99",
            "2026-01-01T00:00:00+1:00",
            "2026-01-01T00:00:00.1234567890Z",
        ] {
            let note = format!("---\ntype: Book\nupdated: {odd}\n---\nBody\n");
            assert!(plan_updated(&note, &format!("{note}x"), NOW).is_none());
        }
        assert!(plan_updated("no frontmatter", "none", NOW).is_none());
        let twice = "---\nupdated:\nupdated:\n---\n";
        assert!(plan_updated(twice, &format!("{twice}x"), NOW).is_none());
    }

    #[test]
    fn a_missing_property_is_added_at_the_end() {
        let before = "---\ntype: Book\n---\nBody\n";
        assert_eq!(
            save(before, &[splice(before.len(), before.len(), "x")]),
            format!("---\ntype: Book\nupdated: {NOW}\n---\nBody\nx")
        );
    }

    #[test]
    fn a_session_stands_until_something_older_is_back() {
        let note = |value: &str| format!("---\ntype: Book\nupdated: {value}\n---\n");
        assert!(still_stamped(&note(NOW), NOW));
        assert!(still_stamped(&note("2026-12-22T13:30:00Z"), NOW));
        assert!(!still_stamped(&note("2026-12-22T13:00:00Z"), NOW));
        assert!(!still_stamped(&note(""), NOW));
    }

    #[test]
    fn a_type_says_which_dates_the_app_keeps() {
        let template = "---\ntype: Book\nfrostflake:\n  auto:\n    created: true\n    \
                        updated: true\ncreated: {{date}}\nupdated:\n---\n# {{title}}\n";
        let definition = crate::definition_of(template).unwrap();
        let kind = definition.into_type("Templates/Book.md", &[]).unwrap();
        assert!(keeps(&kind, CREATED) && keeps(&kind, UPDATED));
        assert!(kind.properties.iter().all(|p| p.default.is_none()));
        // The same names without the mark are the person's own.
        let own = "---\ntype: Book\nupdated: 2026-01-01\ncreated:\n---\n";
        let kind = crate::definition_of(own).unwrap();
        let mut kind = kind.into_type("Templates/Book.md", &[]).unwrap();
        assert!(!keeps(&kind, UPDATED));
        kind.properties[1].kind = PropertyKind::Text;
        add_dates(&mut kind, &DATES);
        assert!(keeps(&kind, UPDATED) && !keeps(&kind, CREATED));
        assert_eq!(kind.properties.len(), 2);
    }

    #[test]
    fn a_new_object_carries_both_and_a_given_value_wins() {
        let set = crate::object_notebook_types();
        for kind in set.types() {
            assert!(
                keeps(kind, CREATED) && keeps(kind, UPDATED),
                "{}",
                kind.name
            );
            let template = crate::default_template(&kind.name)
                .map_or_else(|| crate::generated_template(kind), str::to_owned);
            let read = crate::definition_of(&template).unwrap();
            assert_eq!(read.properties.iter().filter(|p| p.auto).count(), 2);
            let given = BTreeMap::from([(CREATED.to_owned(), "2020-02-02".to_owned())]);
            let note = crate::plan_object(
                crate::ObjectTemplate {
                    kind,
                    source: &template,
                },
                "One",
                crate::LocalTime {
                    year: 2026,
                    month: 12,
                    day: 22,
                    hour: 14,
                    minute: 3,
                },
                &given,
            )
            .unwrap();
            let source = fill_new(&note.source, kind, NOW);
            assert!(source.contains("\ncreated: 2020-02-02\n"), "{source}");
            assert!(source.contains(&format!("\nupdated: {NOW}\n")));
        }
        let kind = set.get("Daily").unwrap();
        let filled = fill_new("---\ntype: Daily\ncreated:\n---\n# Day\n", kind, NOW);
        assert_eq!(
            filled,
            format!("---\ntype: Daily\ncreated: {NOW}\nupdated: {NOW}\n---\n# Day\n")
        );
        assert_eq!(fill_new(&filled, kind, "2030-01-01T00:00:00Z"), filled);
    }

    #[test]
    fn removing_a_date_forgets_it_and_renaming_is_refused() {
        let template = crate::default_template("Idea").unwrap();
        let change = |change: SchemaChange| {
            crate::schema::plan_template_schema_edit(template, &change)
                .map(|edit| apply(template, &[edit.splice.unwrap()]))
        };
        let without = change(SchemaChange::Remove {
            key: UPDATED.into(),
        })
        .unwrap();
        assert!(!without.contains("updated"), "{without}");
        assert!(without.contains("  auto:\n    created: true\n"));
        assert_eq!(
            change(SchemaChange::Rename {
                key: UPDATED.into(),
                to: "changed".into()
            }),
            Err("automatic_property")
        );
        // Another kind makes it the person's own property.
        let text = change(SchemaChange::Define {
            key: UPDATED.into(),
            kind: PropertyKind::Text,
            target: None,
            choices: None,
            stars: None,
            many: false,
            preset: None,
        })
        .unwrap();
        assert!(!text.contains("updated: true") && text.contains("\nupdated:\n"));
    }
}
