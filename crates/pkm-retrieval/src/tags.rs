//! The tag hierarchy (see `docs/tags.md`): a tree of normalized tag names
//! with note counts, and the byte edits that rename a tag subtree in one
//! note. No I/O, so native and WebAssembly callers share it.

use std::ops::Range;

use pkm_syntax::front;
use pkm_syntax::parsed::with_parsed;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use unicode_normalization::UnicodeNormalization;

use crate::metadata::{
    self, Frontmatter, TagMatch, edit_frontmatter, key_spans, normalize_tag, tag_matches,
};

/// One tag name in the tree.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TagNode {
    /// The full normalized name, such as `project/alpha`.
    pub name: String,
    /// The last segment, such as `alpha`.
    pub segment: String,
    /// Notes that carry this name itself.
    pub direct_notes: usize,
    /// Distinct notes that carry this name or a name below it.
    pub total_notes: usize,
    /// Sorted by segment, in code-point order.
    pub children: Vec<TagNode>,
}

/// The tag tree of a set of notes.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct TagTree {
    /// Top-level names, or only the node named by the prefix.
    pub tags: Vec<TagNode>,
    /// Notes with at least one tag in `tags`.
    pub tagged_notes: usize,
}

/// Builds the tree from each note's normalized tags (as
/// [`metadata::tags`] returns them). With a `prefix`, only that name's
/// subtree is returned, or nothing when no note carries it or a descendant.
pub fn tag_tree<'a>(
    notes: impl IntoIterator<Item = &'a [String]>,
    prefix: Option<&str>,
) -> TagTree {
    // Sorted vectors only (no maps): the web module has a size cap. Names
    // are compared segment by segment, so a name's descendants follow it.
    let prefix = prefix
        .map(normalize_tag)
        .filter(|prefix| !prefix.is_empty());
    let wanted = |name: &str| {
        prefix
            .as_deref()
            .is_none_or(|prefix| tag_matches(name, prefix, TagMatch::Descendants))
    };
    let by_segments = |a: &&str, b: &&str| a.split('/').cmp(b.split('/'));
    let mut direct: Vec<&str> = Vec::new();
    let mut total: Vec<&str> = Vec::new();
    let mut tagged = 0;
    for tags in notes {
        let start = total.len();
        for tag in tags.iter().filter(|tag| !tag.is_empty() && wanted(tag)) {
            direct.push(tag);
            total.push(tag);
            total.extend(
                tag.match_indices('/')
                    .map(|(index, _)| &tag[..index])
                    .filter(|ancestor| wanted(ancestor)),
            );
        }
        if total.len() > start {
            tagged += 1;
            let mut names = total.split_off(start);
            names.sort_unstable_by(by_segments);
            names.dedup();
            total.extend(names);
        }
    }
    direct.sort_unstable_by(by_segments);
    total.sort_unstable_by(by_segments);
    // (name, direct notes, total notes) in segment order.
    let mut entries: Vec<(&str, usize, usize)> = Vec::new();
    let mut next_direct = 0;
    for name in total {
        match entries.last_mut() {
            Some(last) if last.0 == name => last.2 += 1,
            _ => {
                let mut count = 0;
                while direct.get(next_direct) == Some(&name) {
                    count += 1;
                    next_direct += 1;
                }
                entries.push((name, count, 1));
            }
        }
    }
    /// The nodes for `entries`, which hold exactly the names below one
    /// parent, in segment order.
    fn level(entries: &[(&str, usize, usize)]) -> Vec<TagNode> {
        let mut nodes = Vec::new();
        let mut index = 0;
        while index < entries.len() {
            let (name, direct_notes, total_notes) = entries[index];
            let below = entries[index + 1..]
                .iter()
                .take_while(|(other, _, _)| {
                    other.len() > name.len()
                        && other.starts_with(name)
                        && other.as_bytes()[name.len()] == b'/'
                })
                .count();
            nodes.push(TagNode {
                name: name.to_owned(),
                segment: name.rsplit('/').next().unwrap_or(name).to_owned(),
                direct_notes,
                total_notes,
                children: level(&entries[index + 1..index + 1 + below]),
            });
            index += 1 + below;
        }
        nodes
    }
    TagTree {
        tags: level(&entries),
        tagged_notes: tagged,
    }
}

/// A note the WebAssembly host passes to [`tag_tree_json`].
#[derive(Deserialize)]
struct TreeNote {
    path: String,
    source: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TreeRequest {
    notes: Vec<TreeNote>,
    #[serde(default)]
    prefix: Option<String>,
}

/// The tag tree for `{"notes": [{"path", "source"}], "prefix"?}`, as the
/// same JSON the native `Vault::tag_tree` returns.
pub fn tag_tree_json(request: &str) -> Result<String, String> {
    let request: TreeRequest = serde_json::from_str(request)
        .map_err(|error| format!("The tag tree request is invalid: {error}"))?;
    let tags: Vec<Vec<String>> = request
        .notes
        .iter()
        .map(|note| metadata::tags(&note.source))
        .collect();
    let tree = tag_tree(tags.iter().map(Vec::as_slice), request.prefix.as_deref());
    serde_json::to_string(&tree).map_err(|error| error.to_string())
}

#[derive(Deserialize)]
struct TagNotesRequest {
    notes: Vec<TreeNote>,
    tag: String,
}

/// The vault-relative paths of notes carrying `tag` or one of its
/// descendants, from the same normalized tags and rule the tree counts.
pub fn tag_notes_json(request: &str) -> Result<String, String> {
    let request: TagNotesRequest = serde_json::from_str(request)
        .map_err(|error| format!("The tagged-notes request is invalid: {error}"))?;
    let tag = normalize_tag(&request.tag);
    if tag.is_empty() {
        return Err("The tag is empty.".to_owned());
    }
    let paths: Vec<&str> = request
        .notes
        .iter()
        .filter(|note| {
            metadata::tags(&note.source)
                .iter()
                .any(|name| tag_matches(name, &tag, TagMatch::Descendants))
        })
        .map(|note| note.path.as_str())
        .collect();
    serde_json::to_string(&serde_json::json!({ "paths": paths })).map_err(|error| error.to_string())
}

/// One note the browser sends to the shared rename planner.
#[derive(Deserialize)]
struct RenameNote {
    path: String,
    source: String,
    revision: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RenameRequest {
    notes: Vec<RenameNote>,
    from: String,
    to: String,
}

#[derive(Serialize)]
struct RenameUpdate<'a> {
    path: &'a str,
    expected_revision: &'a str,
    start_byte: usize,
    end_byte: usize,
    replacement: String,
}

#[derive(Serialize)]
struct RenameSkipped<'a> {
    path: &'a str,
    reason: &'static str,
}

#[derive(Serialize)]
struct RenamePlan<'a> {
    updates: Vec<RenameUpdate<'a>>,
    skipped: Vec<RenameSkipped<'a>>,
    plan: String,
}

/// Plans `{"notes":[{"path","source","revision"}],"from","to"}` with the same
/// core rules native uses, returning every byte edit and a hash of the plan.
/// No note is written here: the caller applies the edits at the revisions
/// shown, and keeps the hash for a safe replay.
pub fn tag_rename_plan_json(request: &str) -> Result<String, String> {
    use std::hash::{Hash, Hasher};

    let request: RenameRequest = serde_json::from_str(request)
        .map_err(|error| format!("The tag rename request is invalid: {error}"))?;
    let rename = TagRename::new(&request.from, &request.to)
        .map_err(|reason| format!("The tag could not be renamed: {reason}"))?;
    let mut updates = Vec::new();
    let mut skipped = Vec::new();
    for note in &request.notes {
        if !metadata::tags(&note.source)
            .iter()
            .any(|tag| rename.renamed(tag).is_some())
        {
            continue;
        }
        match plan_rename(&note.source, &rename) {
            Ok(edits) => {
                for edit in &edits {
                    updates.push(RenameUpdate {
                        path: &note.path,
                        expected_revision: &note.revision,
                        start_byte: edit.start_byte,
                        end_byte: edit.end_byte,
                        replacement: edit.replacement.clone(),
                    });
                }
            }
            Err(reason) => skipped.push(RenameSkipped {
                path: &note.path,
                reason,
            }),
        }
    }
    let fingerprint = serde_json::to_string(&(&updates, &skipped)).unwrap_or_default();
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    fingerprint.hash(&mut hasher);
    let plan = format!("{:032x}", hasher.finish());
    serde_json::to_string(&RenamePlan {
        updates,
        skipped,
        plan,
    })
    .map_err(|error| error.to_string())
}

/// A replacement of `start_byte..end_byte` in one note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TagEdit {
    pub start_byte: usize,
    pub end_byte: usize,
    pub replacement: String,
}

/// A checked rename: the normalized source name and the target as written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TagRename {
    from: String,
    to: String,
    to_normalized: String,
}

impl TagRename {
    /// Checks a rename. `from` may be any tag name; `to` must read back as one
    /// inline tag (`#to`). The target keeps its letter case; `#`, spaces
    /// around segments, and empty segments are dropped, and it is composed
    /// to NFC. Errors: `invalid_tag` for an empty name or a target the
    /// inline parser would not read as one tag.
    pub fn new(from: &str, to: &str) -> Result<Self, &'static str> {
        let from = normalize_tag(from);
        let composed: String = to.trim().trim_start_matches('#').nfc().collect();
        let to: String = composed
            .split('/')
            .map(str::trim)
            .filter(|segment| !segment.is_empty())
            .collect::<Vec<_>>()
            .join("/");
        if from.is_empty() || to.is_empty() {
            return Err("invalid_tag");
        }
        let probe = format!("#{to}\n");
        let one_tag = with_parsed(&probe, |parsed| {
            let tags = parsed.tags();
            tags.len() == 1 && tags[0].range == (0..to.len() + 1)
        });
        let to_normalized = normalize_tag(&to);
        if !one_tag || to_normalized.is_empty() {
            return Err("invalid_tag");
        }
        Ok(Self {
            from,
            to,
            to_normalized,
        })
    }

    pub fn from(&self) -> &str {
        &self.from
    }

    pub fn to(&self) -> &str {
        &self.to
    }

    /// Whether the rename changes nothing anywhere.
    pub fn is_noop(&self) -> bool {
        self.from == self.to
    }

    /// The normalized name `name` becomes, if the rename touches it.
    pub fn renamed(&self, name: &str) -> Option<String> {
        if !tag_matches(name, &self.from, TagMatch::Descendants) {
            return None;
        }
        Some(format!(
            "{}{}",
            self.to_normalized,
            &name[self.from.len()..]
        ))
    }

    /// Within one written tag (`#Project/Alpha`, ` project/x `), the byte
    /// range to replace with the target: from after leading whitespace and
    /// `#` to the end of the segments that make up `from`.
    fn span(&self, text: &str) -> Option<Range<usize>> {
        if !tag_matches(&normalize_tag(text), &self.from, TagMatch::Descendants) {
            return None;
        }
        let lead = text.len()
            - text
                .trim_start_matches(|c: char| c.is_whitespace() || c == '#')
                .len();
        text.match_indices('/')
            .map(|(index, _)| index)
            .chain([text.len()])
            .filter(|end| *end > lead)
            .find(|end| normalize_tag(&text[..*end]) == self.from)
            .map(|end| lead..end)
    }
}

/// The inline `#` tag occurrences and frontmatter items `rename` rewrites in
/// `source`, as non-overlapping edits sorted by offset. `Ok(empty)` means
/// nothing changes. `Err` names why the note must be left alone:
/// `unexpected_result` (the edited note would not carry exactly the renamed
/// tags), or `frontmatter_unsupported` (no checked way to edit the tags key).
pub fn plan_rename(source: &str, rename: &TagRename) -> Result<Vec<TagEdit>, &'static str> {
    let mut edits = Vec::new();
    let inline = with_parsed(source, |parsed| parsed.tags());
    for tag in inline {
        let name_start = tag.range.end - tag.name.len();
        let Some(span) = rename.span(&tag.name) else {
            continue;
        };
        let range = name_start + span.start..name_start + span.end;
        if source[range.clone()] != *rename.to {
            edits.push(TagEdit {
                start_byte: range.start,
                end_byte: range.end,
                replacement: rename.to.clone(),
            });
        }
    }
    edits.extend(frontmatter_edits(source, rename)?);
    edits.sort_by_key(|edit| edit.start_byte);
    if edits.is_empty() {
        return Ok(edits);
    }
    let edited = apply(source, &edits);
    let mut expected: Vec<String> = metadata::tags(source)
        .into_iter()
        .map(|tag| rename.renamed(&tag).unwrap_or(tag))
        .collect();
    expected.sort();
    expected.dedup();
    let mut kept_outside = true;
    let mut cursor = 0;
    for edit in &edits {
        kept_outside &= edit.start_byte >= cursor;
        cursor = edit.end_byte;
    }
    if !kept_outside || metadata::tags(&edited) != expected {
        return Err("unexpected_result");
    }
    Ok(edits)
}

/// Applies sorted, non-overlapping edits.
pub fn apply(source: &str, edits: &[TagEdit]) -> String {
    let mut text = String::with_capacity(source.len());
    let mut cursor = 0;
    for edit in edits {
        text.push_str(&source[cursor..edit.start_byte]);
        text.push_str(&edit.replacement);
        cursor = edit.end_byte;
    }
    text.push_str(&source[cursor..]);
    text
}

/// A scalar in the frontmatter source: the bytes of its value (inside the
/// quotes when quoted) and the whole scalar with its quotes.
#[derive(Debug)]
struct Scalar {
    content: Range<usize>,
    raw: Range<usize>,
    /// The line the item stands on, line ending included (block lists).
    line: Option<Range<usize>>,
}

/// The `#` that starts a comment: after whitespace, outside quotes.
fn strip_comment(text: &str) -> &str {
    let mut quote: Option<char> = None;
    let mut previous = ' ';
    for (index, character) in text.char_indices() {
        match quote {
            Some(open) if character == open => quote = None,
            Some(_) => {}
            None if character == '"' || character == '\'' => quote = Some(character),
            None if character == '#' && previous.is_whitespace() => return &text[..index],
            None => {}
        }
        previous = character;
    }
    text
}

/// One scalar written at `offset..offset + text.len()`, plain or with
/// simple quotes (no escapes), or `None`.
fn scalar(text: &str, offset: usize, line: Option<Range<usize>>) -> Option<Scalar> {
    let leading = text.len() - text.trim_start().len();
    let text = text.trim();
    let start = offset + leading;
    let raw = start..start + text.len();
    let content = match text.chars().next()? {
        quote @ ('"' | '\'') => {
            let inner = text.strip_prefix(quote)?.strip_suffix(quote)?;
            if inner.contains(quote) || (quote == '"' && inner.contains('\\')) {
                return None;
            }
            start + 1..start + 1 + inner.len()
        }
        '[' | '{' | '&' | '*' | '!' | '|' | '>' | '%' | '@' | '`' => return None,
        _ => raw.clone(),
    };
    Some(Scalar { content, raw, line })
}

/// The items of the key's value: `Some((items, is_list))`, or `None` when
/// the layout is not one this edits byte by byte.
fn scan_value(source: &str, span: &Range<usize>) -> Option<(Vec<Scalar>, bool)> {
    let mut lines = front::line_ranges(source, span.clone());
    let first = lines.next()?;
    let head = front::content(source, &first);
    if head.starts_with(['"', '\'']) {
        return None;
    }
    let colon = head.find(':')?;
    let value_start = first.start + colon + 1;
    let value = strip_comment(&head[colon + 1..]);
    let rest: Vec<Range<usize>> = lines.collect();
    if value.trim().is_empty() {
        // A block list: `- item` lines.
        let mut items = Vec::new();
        for line in rest {
            let text = front::content(source, &line);
            let trimmed = text.trim_start();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            let after = trimmed.strip_prefix('-')?;
            if !(after.is_empty() || after.starts_with([' ', '\t'])) {
                return None;
            }
            let offset = line.start + (text.len() - after.len());
            items.push(scalar(strip_comment(after), offset, Some(line.clone()))?);
        }
        return Some((items, true));
    }
    if rest
        .iter()
        .any(|line| !front::content(source, line).trim().is_empty())
    {
        return None;
    }
    let trimmed = value.trim();
    if let Some(inner) = trimmed
        .strip_prefix('[')
        .and_then(|inner| inner.strip_suffix(']'))
    {
        let inner_start = value_start + (value.len() - value.trim_start().len()) + 1;
        let mut items = Vec::new();
        if inner.trim().is_empty() {
            return Some((items, true));
        }
        let mut quote: Option<char> = None;
        let mut item_start = 0;
        for (index, character) in inner.char_indices().chain([(inner.len(), ',')]) {
            match quote {
                Some(open) if character == open => quote = None,
                Some(_) => {}
                None if character == '"' || character == '\'' => quote = Some(character),
                None if character == ',' => {
                    items.push(scalar(
                        &inner[item_start..index],
                        inner_start + item_start,
                        None,
                    )?);
                    item_start = index + 1;
                }
                None if "[]{}".contains(character) => return None,
                None => {}
            }
        }
        return Some((items, true));
    }
    Some((vec![scalar(value, value_start, None)?], false))
}

/// The parts of a tags string (split at commas and spaces, as
/// [`metadata::tags`] reads it) as byte ranges in `text`.
fn string_tokens(text: &str) -> Vec<Range<usize>> {
    let mut tokens = Vec::new();
    let mut start = None;
    for (index, character) in text.char_indices().chain([(text.len(), ' ')]) {
        if character == ',' || character == ' ' {
            if let Some(from) = start.take() {
                tokens.push(from..index);
            }
        } else if start.is_none() {
            start = Some(index);
        }
    }
    tokens
}

/// One planned change of a key: the parts it writes or removes, with their
/// ranges relative to the parts' text.
struct Planned {
    /// The new value of the key.
    value: Value,
    /// Byte edits in the source, when the layout allows them.
    edits: Option<Vec<TagEdit>>,
}

/// Renames the items of `parts` (text of each, `None` for non-strings) and
/// returns, for each, its new text and whether it is removed as a duplicate
/// the rename created.
fn rename_parts(parts: &[Option<&str>], rename: &TagRename) -> Vec<(Option<String>, bool)> {
    let mut result: Vec<(Option<String>, bool)> = Vec::with_capacity(parts.len());
    // Normalized name of each kept part, and whether the rename touched it.
    let mut kept: Vec<(String, bool)> = Vec::new();
    for part in parts {
        let Some(text) = part else {
            result.push((None, false));
            continue;
        };
        let (new_text, touched) = match rename.span(text) {
            Some(span) => (
                format!("{}{}{}", &text[..span.start], rename.to, &text[span.end..]),
                true,
            ),
            None => ((*text).to_owned(), false),
        };
        let name = normalize_tag(&new_text);
        let duplicate = !name.is_empty()
            && kept
                .iter()
                .any(|(other, other_touched)| *other == name && (touched || *other_touched));
        if !duplicate {
            kept.push((name, touched));
        }
        result.push((Some(new_text), duplicate));
    }
    result
}

fn plan_key(
    source: &str,
    value: &Value,
    span: Option<&Range<usize>>,
    rename: &TagRename,
) -> Option<Planned> {
    let scanned = span.and_then(|span| scan_value(source, span));
    match value {
        Value::Array(items) => {
            let parts: Vec<Option<&str>> = items.iter().map(Value::as_str).collect();
            if !parts
                .iter()
                .flatten()
                .any(|text| rename.span(text).is_some())
            {
                return None;
            }
            let renamed = rename_parts(&parts, rename);
            let new_value = Value::Array(
                items
                    .iter()
                    .zip(&renamed)
                    .filter(|(_, (_, removed))| !removed)
                    .map(|(item, (text, _))| {
                        text.clone().map_or_else(|| item.clone(), Value::String)
                    })
                    .collect(),
            );
            let edits = scanned.and_then(|(scalars, is_list)| {
                if !is_list || scalars.len() != items.len() {
                    return None;
                }
                let mut edits = Vec::new();
                for (index, (scalar, part)) in scalars.iter().zip(&parts).enumerate() {
                    let written = &source[scalar.content.clone()];
                    if part.is_some_and(|part| part != written) {
                        return None;
                    }
                    let (Some(new_text), removed) = &renamed[index] else {
                        continue;
                    };
                    if *removed {
                        let range = match &scalar.line {
                            Some(line) => line.clone(),
                            None => scalars[index - 1].raw.end..scalar.raw.end,
                        };
                        edits.push(TagEdit {
                            start_byte: range.start,
                            end_byte: range.end,
                            replacement: String::new(),
                        });
                    } else if new_text != written {
                        let span = rename.span(written)?;
                        edits.push(TagEdit {
                            start_byte: scalar.content.start + span.start,
                            end_byte: scalar.content.start + span.end,
                            replacement: rename.to.clone(),
                        });
                    }
                }
                Some(edits)
            });
            Some(Planned {
                value: new_value,
                edits,
            })
        }
        Value::String(text) => {
            let tokens = string_tokens(text);
            let parts: Vec<Option<&str>> = tokens
                .iter()
                .map(|token| Some(&text[token.clone()]))
                .collect();
            if !parts
                .iter()
                .flatten()
                .any(|part| rename.span(part).is_some())
            {
                return None;
            }
            let renamed = rename_parts(&parts, rename);
            // Edits relative to the string's own text.
            let mut relative = Vec::new();
            for (index, token) in tokens.iter().enumerate() {
                let (Some(new_text), removed) = &renamed[index] else {
                    continue;
                };
                if *removed {
                    relative.push(TagEdit {
                        start_byte: tokens[index - 1].end,
                        end_byte: token.end,
                        replacement: String::new(),
                    });
                } else if new_text != &text[token.clone()] {
                    let span = rename.span(&text[token.clone()])?;
                    relative.push(TagEdit {
                        start_byte: token.start + span.start,
                        end_byte: token.start + span.end,
                        replacement: rename.to.clone(),
                    });
                }
            }
            let new_value = Value::String(apply(text, &relative));
            let edits = scanned.and_then(|(scalars, is_list)| {
                let [scalar] = scalars.as_slice() else {
                    return None;
                };
                if is_list || source[scalar.content.clone()] != **text {
                    return None;
                }
                Some(
                    relative
                        .iter()
                        .map(|edit| TagEdit {
                            start_byte: scalar.content.start + edit.start_byte,
                            end_byte: scalar.content.start + edit.end_byte,
                            replacement: edit.replacement.clone(),
                        })
                        .collect(),
                )
            });
            Some(Planned {
                value: new_value,
                edits,
            })
        }
        _ => None,
    }
}

/// The edits that rename the tag in the `tags` and `tag` keys: byte edits
/// when every changed key allows them and the result reads back as planned,
/// otherwise one `edit_frontmatter` replacement of the block body.
fn frontmatter_edits(source: &str, rename: &TagRename) -> Result<Vec<TagEdit>, &'static str> {
    let Some(Frontmatter {
        value: Some(Value::Object(object)),
        ..
    }) = metadata::frontmatter(source)
    else {
        return Ok(Vec::new());
    };
    let Some(block) = front::block(source) else {
        return Ok(Vec::new());
    };
    let spans = key_spans(source, &block.body);
    let mut set = Map::new();
    let mut edits = Vec::new();
    let mut direct = true;
    for key in ["tags", "tag"] {
        let Some(value) = object.get(key) else {
            continue;
        };
        let mut found = spans.iter().filter(|(name, _)| name == key);
        let span = match (found.next(), found.next()) {
            (Some((_, span)), None) => Some(span),
            _ => None,
        };
        let Some(planned) = plan_key(source, value, span, rename) else {
            continue;
        };
        match planned.edits {
            Some(key_edits) => edits.extend(key_edits),
            None => direct = false,
        }
        set.insert(key.to_owned(), planned.value);
    }
    if set.is_empty() {
        return Ok(Vec::new());
    }
    if direct {
        edits.sort_by_key(|edit| edit.start_byte);
        let mut expected = object.clone();
        expected.extend(set.clone());
        let read_back = metadata::frontmatter(&apply(source, &edits)).and_then(|block| block.value);
        if read_back == Some(Value::Object(expected)) {
            return Ok(edits);
        }
    }
    match edit_frontmatter(source, &set, &[]) {
        Ok(Some(edit)) => Ok(vec![TagEdit {
            start_byte: edit.start_byte,
            end_byte: edit.end_byte,
            replacement: edit.replacement,
        }]),
        Ok(None) => Ok(Vec::new()),
        Err(_) => Err("frontmatter_unsupported"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rename(source: &str, from: &str, to: &str) -> Result<String, &'static str> {
        let rename = TagRename::new(from, to)?;
        let edits = plan_rename(source, &rename)?;
        Ok(apply(source, &edits))
    }

    #[test]
    fn matching_follows_the_hierarchy() {
        use metadata::tag_matches as m;
        let d = TagMatch::Descendants;
        assert!(m("project", "project", d));
        assert!(m("project/alpha/design", "project", d));
        assert!(m("project/alpha", "project/alpha", d));
        assert!(!m("project", "project/alpha", d));
        assert!(!m("project", "pro", d));
        assert!(!m("projects", "project", d));
        assert!(!m("project-x/a", "project", d));
        assert!(!m("project/alpha", "project", TagMatch::Exact));
        assert!(m("project", "project", TagMatch::Exact));
        assert!(!m("x", "", d));
    }

    #[test]
    fn normalization_drops_empty_segments_and_folds_case_and_forms() {
        assert_eq!(normalize_tag("#Project/Alpha"), "project/alpha");
        assert_eq!(normalize_tag("a//b"), "a/b");
        assert_eq!(normalize_tag("/a/"), "a");
        assert_eq!(normalize_tag(" a / b "), "a/b");
        assert_eq!(normalize_tag("/"), "");
        assert_eq!(normalize_tag("##"), "");
        assert_eq!(normalize_tag("cafe\u{301}"), normalize_tag("café"));
        assert_eq!(normalize_tag("ŽLUŤOUČKÝ/Kůň"), "žluťoučký/kůň");
        assert_eq!(
            metadata::tags("#a/ #/b #c//d #Project #PROJECT\n"),
            ["a", "b", "c/d", "project"]
        );
        assert_eq!(
            metadata::tags("---\ntags: [Caf\u{e9}, \"cafe\u{301}\", a/, /b]\n---\n"),
            ["a", "b", "café"]
        );
        assert_eq!(metadata::tags("---\ntag: x/y\n---\n"), ["x/y"]);
        assert_eq!(
            metadata::tags("---\ntags: project/alpha, area/home\n---\n"),
            ["area/home", "project/alpha"]
        );
    }

    #[test]
    fn the_tree_counts_each_note_once_per_name() {
        let notes = [
            vec!["project".to_owned(), "project/alpha".to_owned()],
            vec!["project/alpha/design".to_owned()],
            vec!["project/beta".to_owned(), "area".to_owned()],
            vec![],
        ];
        let tree = tag_tree(notes.iter().map(Vec::as_slice), None);
        assert_eq!(tree.tagged_notes, 3);
        let names: Vec<_> = tree.tags.iter().map(|node| node.name.as_str()).collect();
        assert_eq!(names, ["area", "project"]);
        let project = &tree.tags[1];
        assert_eq!((project.direct_notes, project.total_notes), (1, 3));
        let alpha = &project.children[0];
        assert_eq!(alpha.segment, "alpha");
        assert_eq!((alpha.direct_notes, alpha.total_notes), (1, 2));
        assert_eq!(
            (
                alpha.children[0].name.as_str(),
                alpha.children[0].direct_notes
            ),
            ("project/alpha/design", 1)
        );
        let scoped = tag_tree(notes.iter().map(Vec::as_slice), Some("#Project/Alpha"));
        assert_eq!(scoped.tagged_notes, 2);
        assert_eq!(scoped.tags.len(), 1);
        assert_eq!(scoped.tags[0].name, "project/alpha");
        assert_eq!(scoped.tags[0].total_notes, 2);
        assert!(
            tag_tree(notes.iter().map(Vec::as_slice), Some("pro"))
                .tags
                .is_empty()
        );
    }

    #[test]
    fn targets_must_read_back_as_one_inline_tag() {
        assert_eq!(TagRename::new("a", "2026"), Err("invalid_tag"));
        assert_eq!(TagRename::new("a", "two words"), Err("invalid_tag"));
        assert!(TagRename::new("a", "🙂").is_ok());
        assert!(TagRename::new("a", "🎉").is_ok());
        assert_eq!(TagRename::new("", "b"), Err("invalid_tag"));
        assert_eq!(TagRename::new("a", "#/"), Err("invalid_tag"));
        let rename = TagRename::new("#A", "#Area//Home/").unwrap();
        assert_eq!((rename.from(), rename.to()), ("a", "Area/Home"));
        assert!(TagRename::new("a", "2026/q4").is_ok());
    }

    #[test]
    fn inline_rename_changes_only_tag_bytes() {
        let source = "\u{feff}# Title\r\nSee #project/alpha and #Project, not #projects or #pro.\r\n`#project` <!-- #project --> [#project](https://x.org/#project) [[N#project]]\r\n```\r\n#project\r\n```\r\nŽluťoučký kůň 🐎 #project/alpha/design\r\n";
        let renamed = rename(source, "project", "work").unwrap();
        assert_eq!(
            renamed,
            "\u{feff}# Title\r\nSee #work/alpha and #work, not #projects or #pro.\r\n`#project` <!-- #project --> [#work](https://x.org/#project) [[N#project]]\r\n```\r\n#project\r\n```\r\nŽluťoučký kůň 🐎 #work/alpha/design\r\n"
        );
        assert_eq!(rename(source, "nothing", "x").unwrap(), source);
        // A child only: the parent stays.
        assert_eq!(
            rename("#a #a/b #a/b/c #a/bc\n", "a/b", "z").unwrap(),
            "#a #z #z/c #a/bc\n"
        );
        // A leading slash belongs to the matched name; slashes after it stay.
        assert_eq!(rename("#/a/x #a//b\n", "a", "q").unwrap(), "#q/x #q//b\n");
    }

    #[test]
    fn nfd_bytes_outside_a_renamed_tag_stay_untouched() {
        let source = "Before cafe\u{301} and #cafe\u{301} after cafe\u{301}.\n";
        let renamed = rename(source, "café", "tea").unwrap();
        assert_eq!(renamed, "Before cafe\u{301} and #tea after cafe\u{301}.\n");
    }

    #[test]
    fn frontmatter_keeps_style_quotes_and_order() {
        let cases = [
            (
                "---\r\ntitle: X\r\ntags: [Project/Alpha, \"project\", 'other']  # keep\r\n---\r\nBody\r\n",
                "---\r\ntitle: X\r\ntags: [work/Alpha, \"work\", 'other']  # keep\r\n---\r\nBody\r\n",
            ),
            (
                "---\ntags:\n  - project\n  - 'project/x'   # comment\n  - other\n---\n",
                "---\ntags:\n  - work\n  - 'work/x'   # comment\n  - other\n---\n",
            ),
            (
                "---\ntags: project/alpha, area/home\n---\n",
                "---\ntags: work/alpha, area/home\n---\n",
            ),
            (
                "---\ntag: \"#project\"\n---\n",
                "---\ntag: \"#work\"\n---\n",
            ),
            (
                "---\ntags: [123, project, 2026/12]\n---\n",
                "---\ntags: [123, work, 2026/12]\n---\n",
            ),
        ];
        for (before, after) in cases {
            assert_eq!(
                rename(before, "project", "work").unwrap(),
                after,
                "{before}"
            );
        }
    }

    #[test]
    fn merging_into_an_existing_tag_leaves_one() {
        let cases = [
            ("---\ntags: [a, b, c]\n---\n", "---\ntags: [b, c]\n---\n"),
            ("---\ntags: [b, a, c]\n---\n", "---\ntags: [b, c]\n---\n"),
            (
                "---\ntags:\n  - b\n  - a\n  - c\n---\n",
                "---\ntags:\n  - b\n  - c\n---\n",
            ),
            ("---\ntags: b, a c\n---\n", "---\ntags: b c\n---\n"),
            // Pre-existing duplicates the rename does not touch stay.
            ("---\ntags: [c, c, a]\n---\n", "---\ntags: [c, c, b]\n---\n"),
        ];
        for (before, after) in cases {
            let renamed = rename(before, "a", "b").unwrap();
            assert_eq!(renamed, after, "{before}");
        }
        // Inline duplicates stay text; the note carries one tag.
        let renamed = rename("#a and #b\n", "a", "b").unwrap();
        assert_eq!(renamed, "#b and #b\n");
        assert_eq!(metadata::tags(&renamed), ["b"]);
    }

    #[test]
    fn unusual_frontmatter_falls_back_or_refuses() {
        // An escape in a quoted scalar: edit_frontmatter rewrites the key.
        let renamed = rename("---\ntags: [\"a\\u0062\", a]\nz: 1\n---\nx\n", "a", "q").unwrap();
        assert_eq!(renamed, "---\ntags: [ab, q]\nz: 1\n---\nx\n");
        // Duplicate keys are invalid YAML: no frontmatter tags, no change.
        assert_eq!(
            rename("---\ntags: [a]\ntags: [a]\n---\n", "a", "q").unwrap(),
            "---\ntags: [a]\ntags: [a]\n---\n"
        );
        // Invalid YAML has no frontmatter tags; inline tags still change.
        assert_eq!(
            rename("---\ntags: [a\n---\n#a\n", "a", "q").unwrap(),
            "---\ntags: [a\n---\n#q\n"
        );
    }

    #[test]
    fn a_case_only_rename_touches_differing_bytes() {
        assert_eq!(
            rename("#Project #project/x\n", "project", "Project").unwrap(),
            "#Project #Project/x\n"
        );
        assert_eq!(
            plan_rename("#Project\n", &TagRename::new("project", "Project").unwrap()),
            Ok(Vec::new())
        );
    }

    #[test]
    fn json_tree_matches_the_native_tree() {
        let request = serde_json::json!({"notes": [
            {"path": "a.md", "source": "---\ntags: [x/y]\n---\n#x/y #x\n"},
            {"path": "b.md", "source": "#x/z\n"},
        ]})
        .to_string();
        let json = tag_tree_json(&request).unwrap();
        let tree: TagTree = serde_json::from_str(&json).unwrap();
        assert_eq!(tree.tagged_notes, 2);
        assert_eq!(
            (tree.tags[0].direct_notes, tree.tags[0].total_notes),
            (1, 2)
        );
        assert_eq!(tree.tags[0].children.len(), 2);
    }
}
