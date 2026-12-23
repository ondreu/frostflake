//! Frontmatter changes that touch only the lines they are about.
//!
//! Every edit is checked by reading the result back: if any other value
//! would come out different, nothing is changed.

use pkm_retrieval::metadata;
use pkm_syntax::front;
use pkm_template::{yaml_key, yaml_scalar};
use serde_json::{Map, Value};

/// What to change in one note.
#[derive(Debug, Default)]
pub struct Edit<'a> {
    pub object_type: &'a str,
    pub renames: Vec<(&'a str, &'a str)>,
    /// Text properties added when the note does not have them.
    pub added: Vec<(&'a str, &'a str)>,
    /// A further template of the type rather than one of its objects.
    pub template: bool,
}

/// The key of an entry as YAML reads it.
pub fn key_text(raw: &str) -> String {
    let raw = raw.trim();
    for quote in ['"', '\''] {
        if let Some(inner) = raw
            .strip_prefix(quote)
            .and_then(|rest| rest.strip_suffix(quote))
        {
            return inner.to_owned();
        }
    }
    raw.to_owned()
}

fn unused(map: &Map<String, Value>, base: &str) -> String {
    std::iter::once(base.to_owned())
        .chain((2..).map(|count| format!("{base}_{count}")))
        .find(|key| !map.contains_key(key))
        .expect("numbers do not run out")
}

/// The note with its changes, and what they were in words. `Err` when the
/// frontmatter cannot be read or cannot be changed line by line.
pub fn apply(source: &str, edit: &Edit<'_>) -> Result<(String, Vec<String>), &'static str> {
    let mut said = Vec::new();
    let eol = if source
        .find('\n')
        .is_some_and(|at| source[..at].ends_with('\r'))
    {
        "\r\n"
    } else {
        "\n"
    };
    let mut head = format!("type: {}{eol}", yaml_scalar(edit.object_type));
    if edit.template {
        head.push_str(&format!("frostflake:{eol}  template: true{eol}"));
    }
    let Some(block) = front::block(source) else {
        let start = if source.starts_with('\u{feff}') { 3 } else { 0 };
        said.push(format!("type set to {}", edit.object_type));
        for (key, value) in &edit.added {
            head.push_str(&format!("{key}: {}{eol}", yaml_scalar(value)));
            said.push(format!("{key} added"));
        }
        let out = format!(
            "{}---{eol}{head}---{eol}{}",
            &source[..start],
            &source[start..]
        );
        return Ok((out, said));
    };
    let empty = source[block.body.clone()].trim().is_empty();
    let before = match metadata::frontmatter(source).and_then(|found| found.value) {
        Some(Value::Object(before)) => before,
        _ if empty => Map::new(),
        _ => return Err("unreadable_properties"),
    };
    let mut renames = edit.renames.clone();
    let former = unused(&before, "original_frostflake");
    if edit.template && before.contains_key("frostflake") {
        renames.push(("frostflake", &former));
    }
    let mut expected = before.clone();
    // (range, replacement), in source order.
    let mut splices: Vec<(std::ops::Range<usize>, String)> = Vec::new();
    let entries = front::entries(source, block.body.clone());
    for (from, to) in &renames {
        if from == to || !before.contains_key(*from) {
            continue;
        }
        if expected.contains_key(*to) {
            said.push(format!("property {from} kept: {to} is already used"));
            continue;
        }
        let mut found = entries.iter().filter_map(|entry| {
            let key = entry.key.clone()?;
            (key_text(&source[key.clone()]) == *from).then_some(key)
        });
        let (Some(key), None) = (found.next(), found.next()) else {
            return Err("unreadable_properties");
        };
        let value = expected.remove(*from).unwrap_or_default();
        expected.insert((*to).to_owned(), value);
        splices.push((key, yaml_key(to)));
        said.push(format!("property {from} renamed to {to}"));
    }

    let type_entry = entries.iter().find_map(|entry| {
        let key = entry.key.clone()?;
        (key_text(&source[key.clone()]) == "type").then_some((entry, key))
    });
    let new_type = Value::String(edit.object_type.to_owned());
    let mut insert_type = true;
    match before.get("type") {
        Some(current) if *current == new_type => insert_type = false,
        Some(current) => {
            let (entry, key) = type_entry.ok_or("unreadable_properties")?;
            let same = current
                .as_str()
                .is_some_and(|text| text.trim().eq_ignore_ascii_case(edit.object_type));
            let written = &source[key.end + 1..entry.head.end];
            let value = written.trim();
            let simple = entry.head.end + 2 >= entry.range.end
                && current.as_str() == Some(super::words::unquoted(value));
            if (same || current.is_null()) && (simple || value.is_empty()) {
                // Only the value on the line, so spacing stays as it was.
                let lead = written.len() - written.trim_start().len();
                let from = key.end + 1 + lead;
                let space = if value.is_empty() && lead == 0 {
                    " "
                } else {
                    ""
                };
                splices.push((
                    from..from + value.len(),
                    format!("{space}{}", yaml_scalar(edit.object_type)),
                ));
                insert_type = false;
                said.push(format!("type set to {}", edit.object_type));
            } else {
                let kept = unused(&before, "original_type");
                splices.push((key, kept.clone()));
                expected.insert(kept.clone(), current.clone());
                said.push(format!(
                    "type set to {}, the former value kept as {kept}",
                    edit.object_type
                ));
            }
        }
        None => said.push(format!("type set to {}", edit.object_type)),
    }
    expected.insert("type".to_owned(), new_type);
    if !insert_type {
        head = head
            .split_once('\n')
            .map_or("", |(_, rest)| rest)
            .to_owned();
    }
    if edit.template {
        expected.insert(
            "frostflake".to_owned(),
            serde_json::json!({ "template": true }),
        );
    }
    if !head.is_empty() {
        splices.push((block.body.start..block.body.start, head));
    }
    let mut tail = String::new();
    for (key, value) in &edit.added {
        if !expected.contains_key(*key) {
            tail.push_str(&format!("{key}: {}{eol}", yaml_scalar(value)));
            expected.insert((*key).to_owned(), Value::String((*value).to_owned()));
            said.push(format!("{key} added"));
        }
    }
    if !tail.is_empty() {
        splices.push((block.body.end..block.body.end, tail));
    }

    splices.sort_by_key(|(range, _)| (range.start, range.end));
    let mut out = source.to_owned();
    for (range, replacement) in splices.iter().rev() {
        out.replace_range(range.clone(), replacement);
    }
    let body_before = &source[block.end()..];
    let after = metadata::frontmatter(&out).ok_or("unreadable_properties")?;
    if out[after.end_byte..] != *body_before
        || !after
            .value
            .is_some_and(|value| same_values(&value, &Value::Object(expected)))
    {
        return Err("unreadable_properties");
    }
    Ok((out, said))
}

/// Equal, where a text that spells a date or number may have been written
/// plainly: only the values this module adds.
fn same_values(found: &Value, expected: &Value) -> bool {
    match (found, expected) {
        (Value::Object(found), Value::Object(expected)) => {
            found.len() == expected.len()
                && expected
                    .iter()
                    .all(|(key, value)| found.get(key) == Some(value))
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edit<'a>(object_type: &'a str, renames: &[(&'a str, &'a str)]) -> Edit<'a> {
        Edit {
            object_type,
            renames: renames.to_vec(),
            added: vec![("original_folder", "Library/2026")],
            template: false,
        }
    }

    #[test]
    fn only_the_lines_named_change() {
        let source = "\u{feff}---\r\n# mine\r\nType : x\r\n\"Due Date\":  2026-01-02 # soon\r\ntype: book  # kind\r\nitems:\r\n- a\r\n\r\n- b\r\n---\r\nBody\r\n---\r\n";
        let (out, said) = apply(source, &edit("Book", &[("Due Date", "due_date")])).unwrap();
        // The value has a comment beside it, so the line is kept whole.
        assert_eq!(
            out,
            "\u{feff}---\r\ntype: Book\r\n# mine\r\nType : x\r\ndue_date:  2026-01-02 # soon\r\noriginal_type: book  # kind\r\nitems:\r\n- a\r\n\r\n- b\r\noriginal_folder: Library/2026\r\n---\r\nBody\r\n---\r\n"
        );
        assert_eq!(said.len(), 3, "{said:?}");
    }

    #[test]
    fn a_value_that_means_the_type_is_set_in_place() {
        let (out, _) = apply("---\na: 1\ntype: \"book\"\n---\n", &edit("Book", &[])).unwrap();
        assert_eq!(
            out,
            "---\na: 1\ntype: Book\noriginal_folder: Library/2026\n---\n"
        );
        let (out, _) = apply("---\ntype:\n---\n", &edit("Book", &[])).unwrap();
        assert_eq!(out, "---\ntype: Book\noriginal_folder: Library/2026\n---\n");
        let same = "---\ntype: Book\noriginal_folder: x\n---\nText";
        assert_eq!(apply(same, &edit("Book", &[])).unwrap().0, same);
    }

    #[test]
    fn a_note_without_properties_gets_them_above_its_text() {
        let (out, _) = apply("# A\n", &edit("Note", &[])).unwrap();
        assert_eq!(
            out,
            "---\ntype: Note\noriginal_folder: Library/2026\n---\n# A\n"
        );
        let (out, _) = apply("", &edit("Note", &[])).unwrap();
        assert!(out.starts_with("---\ntype: Note\n"));
        // A rule at the top is not frontmatter.
        let (out, _) = apply("---\ntext", &edit("Note", &[])).unwrap();
        assert!(out.ends_with("---\n---\ntext"), "{out}");
    }

    #[test]
    fn what_cannot_be_read_back_is_refused() {
        for source in [
            "---\na: [1\n---\n",
            "---\na: 1\na: 2\n---\n",
            "---\n{a: 1, b: 2}\n---\n",
            "---\n- a\n---\n",
        ] {
            assert!(
                apply(source, &edit("Book", &[("a", "c")])).is_err(),
                "{source}"
            );
        }
    }

    #[test]
    fn a_rename_never_replaces_another_property() {
        let source = "---\ntype: Person\ncompany: A\norganization: B\n---\n";
        let (out, said) = apply(
            source,
            &Edit {
                object_type: "Person",
                renames: vec![("company", "organization")],
                ..Edit::default()
            },
        )
        .unwrap();
        assert_eq!(out, source);
        assert!(said[0].contains("kept"), "{said:?}");
    }
}
