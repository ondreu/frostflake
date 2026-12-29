//! Links in the properties of a note, for the link planner alone: where they
//! are, what they name, and how another name is written in their place.
//!
//! YAML writes one text in many ways: in single or double quotes, bare, over
//! several lines, with escapes. So nothing is guessed from the characters
//! around a link. A mark is put where the name stands and the properties are
//! read again: what the mark became part of says what the name is, and the
//! properties with the new name must read as they did with the mark, but for
//! the mark. What cannot be written like that is not written.

use std::ops::Range;

use pkm_syntax::front;
use serde_json::Value;

use crate::metadata::{self, Link, LinkKind};

/// The part of a link's text that names the file, without the brackets.
fn name_of(inner: &str) -> &str {
    let target = pkm_syntax::query::split_alias(inner).0;
    target.split('#').next().unwrap_or(target)
}

/// Every `[[…]]` in the properties of `source`, also one that YAML folds over
/// two lines, with the name as YAML reads it.
pub(crate) fn property_links(source: &str) -> Vec<Link> {
    let Some(block) = front::block(source) else {
        return Vec::new();
    };
    let text = &source[block.body.clone()];
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(open) = text[at..].find("[[").map(|open| at + open) {
        let Some(close) = text[open..].find("]]").map(|close| open + close) else {
            break;
        };
        let inner = &text[open + 2..close];
        if inner.contains('[') || inner.trim().is_empty() {
            at = open + 1;
            continue;
        }
        let name = name_of(inner);
        let lead = name.len() - name.trim_start().len();
        let start = block.body.start + open + 2 + lead;
        let span = start..start + name.trim().len();
        let target = if name.contains(['\'', '"', '\\', '\n']) {
            Properties::around(source, &block, start)
                .and_then(|properties| properties.name_at(&span))
                .unwrap_or_else(|| name.trim().to_owned())
        } else {
            name.trim().to_owned()
        };
        found.push(Link {
            kind: LinkKind::Wikilink,
            target,
            heading: None,
            block: None,
            alias: None,
            start_byte: block.body.start + open,
            end_byte: block.body.start + close + 2,
        });
        at = close + 2;
    }
    found
}

/// The properties of a note as far as YAML reads them: all of them, or where
/// others are broken (a template's `{{date}} {{time}}`), the one at hand.
pub(crate) struct Properties<'a> {
    source: &'a str,
    range: Range<usize>,
    value: Value,
}

fn read(text: &str) -> Option<Value> {
    metadata::frontmatter(&format!("---\n{text}\n---\n"))?.value
}

impl<'a> Properties<'a> {
    pub(crate) fn around(source: &'a str, block: &front::Block, at: usize) -> Option<Self> {
        let whole = block.body.clone();
        let one = || {
            front::entries(source, block.body.clone())
                .into_iter()
                .map(|entry| entry.range)
                .find(|range| range.contains(&at))
        };
        std::iter::once(whole)
            .chain(std::iter::once_with(one).flatten())
            .find_map(|range| {
                Some(Self {
                    source,
                    value: read(&source[range.clone()])?,
                    range,
                })
            })
    }

    pub(crate) fn is_all_of(&self, block: &front::Block) -> bool {
        self.range == block.body
    }

    /// The values once each span holds its text.
    fn with(&self, edits: &[(&Range<usize>, &str)]) -> Option<Value> {
        let mut text = self.source[self.range.clone()].to_owned();
        let mut edits = edits.to_vec();
        edits.sort_by_key(|(span, _)| std::cmp::Reverse(span.start));
        for (span, inserted) in edits {
            if span.start < self.range.start || span.end > self.range.end {
                return None;
            }
            text.replace_range(
                span.start - self.range.start..span.end - self.range.start,
                inserted,
            );
        }
        read(&text)
    }

    /// A word that stands nowhere in the note.
    fn mark(&self, number: usize) -> String {
        let mut mark = format!("zqx{number}link");
        while self.source.contains(&mark) {
            mark.push_str("xqz");
        }
        // No mark is the beginning of another one.
        mark.push_str("end");
        mark
    }

    fn marked(&self, span: &Range<usize>) -> Option<(String, Value)> {
        let mark = self.mark(0);
        let value = self.with(&[(span, &mark)])?;
        Some((mark, value))
    }

    /// Whether the span is part of a value, not of a comment or a key; `None`
    /// when that cannot be told.
    pub(crate) fn holds(&self, span: &Range<usize>) -> Option<bool> {
        self.marked(span).map(|(mark, value)| holds(&value, &mark))
    }

    /// The text of the span as YAML reads it.
    fn name_at(&self, span: &Range<usize>) -> Option<String> {
        let (mark, marked) = self.marked(span)?;
        replaced_by(&self.value, &marked, &mark)
    }

    /// `name` as it is to be written in place of the span, so that every value
    /// stays what it is but for the name.
    pub(crate) fn written(&self, span: &Range<usize>, name: &str) -> Option<String> {
        let (mark, marked) = self.marked(span)?;
        let expected = filled(&marked, &[(&mark, name)]);
        if !holds(&marked, &mark) || expected == marked {
            return None;
        }
        [
            name.to_owned(),
            name.replace('\'', "''"),
            name.replace('\\', "\\\\").replace('"', "\\\""),
        ]
        .into_iter()
        .find(|text| self.with(&[(span, text)]).as_ref() == Some(&expected))
    }

    /// Whether all of `edits` together (the span, what is written there, the
    /// name it means) change the names and nothing else.
    pub(crate) fn takes(&self, edits: &[(Range<usize>, &str, &str)]) -> bool {
        let marks: Vec<String> = (0..edits.len()).map(|number| self.mark(number)).collect();
        let marking: Vec<_> = edits
            .iter()
            .zip(&marks)
            .map(|((span, _, _), mark)| (span, mark.as_str()))
            .collect();
        let naming: Vec<_> = edits
            .iter()
            .zip(&marks)
            .map(|((_, _, name), mark)| (mark.as_str(), *name))
            .collect();
        let writing: Vec<_> = edits.iter().map(|(span, text, _)| (span, *text)).collect();
        self.with(&marking)
            .is_some_and(|marked| self.with(&writing).as_ref() == Some(&filled(&marked, &naming)))
    }
}

/// Whether a text in `value`, not a key, has the mark in it.
fn holds(value: &Value, mark: &str) -> bool {
    match value {
        Value::String(text) => text.contains(mark),
        Value::Array(items) => items.iter().any(|item| holds(item, mark)),
        Value::Object(map) => map.values().any(|item| holds(item, mark)),
        _ => false,
    }
}

/// `value` with each mark in its texts replaced.
fn filled(value: &Value, names: &[(&str, &str)]) -> Value {
    match value {
        Value::String(text) => Value::String(
            names
                .iter()
                .fold(text.clone(), |text, (mark, name)| text.replace(mark, name)),
        ),
        Value::Array(items) => items.iter().map(|item| filled(item, names)).collect(),
        Value::Object(map) => map
            .iter()
            .map(|(key, item)| (key.clone(), filled(item, names)))
            .collect(),
        other => other.clone(),
    }
}

/// What stands in `before` where `marked` has the mark.
fn replaced_by(before: &Value, marked: &Value, mark: &str) -> Option<String> {
    match (before, marked) {
        (Value::String(before), Value::String(marked)) => {
            let (head, tail) = marked.split_once(mark)?;
            let name = before.strip_prefix(head)?.strip_suffix(tail)?;
            Some(name.to_owned())
        }
        (Value::Array(before), Value::Array(marked)) => before
            .iter()
            .zip(marked)
            .find_map(|(before, marked)| replaced_by(before, marked, mark)),
        (Value::Object(before), Value::Object(marked)) => marked
            .iter()
            .find_map(|(key, marked)| replaced_by(before.get(key)?, marked, mark)),
        _ => None,
    }
}
