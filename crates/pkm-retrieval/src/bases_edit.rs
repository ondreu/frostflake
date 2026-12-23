//! Editing a `.base` file: views, filters, formulas, names and summaries.
//!
//! The file belongs to the user and to Obsidian, so an edit replaces the
//! lines of the keys it names and nothing else: comments, unknown keys, the
//! other views and line endings keep their bytes. Each step is checked: the
//! edited text is parsed again and must equal the old content with exactly
//! that one change. When it does not (an anchor used elsewhere, a layout this
//! editor cannot follow), the edit is refused and nothing is written.

use std::collections::BTreeMap;

use serde::{Deserialize, Deserializer};
use serde_json::Value as Json;
use yaml_rust2::{Yaml, YamlLoader};

use crate::metadata::key_comment;

const REFUSED: &str =
    "This base is written in a way the app cannot change safely. Edit it as text instead.";

/// A byte patch: replace `start..end` with `replacement`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BasePatch {
    pub start: usize,
    pub end: usize,
    pub replacement: String,
}

/// A filter as the app edits it: an expression, or a group of filters.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FilterEdit {
    Expr(String),
    Group(&'static str, Vec<FilterEdit>),
}

impl FilterEdit {
    fn from_json(value: &Json) -> Result<Self, String> {
        match value {
            Json::String(text) if !text.trim().is_empty() => Ok(Self::Expr(text.trim().into())),
            // A bare list means "all of these".
            Json::Array(items) => Ok(Self::Group(
                "and",
                items
                    .iter()
                    .map(Self::from_json)
                    .collect::<Result<_, _>>()?,
            )),
            Json::Object(object) if object.len() == 1 => {
                let (key, items) = object.iter().next().expect("one entry");
                let key = ["and", "or", "not"]
                    .into_iter()
                    .find(|name| name == key)
                    .ok_or("a filter group is and, or, or not")?;
                let items = items.as_array().ok_or("a filter group holds a list")?;
                Ok(Self::Group(
                    key,
                    items
                        .iter()
                        .map(Self::from_json)
                        .collect::<Result<_, _>>()?,
                ))
            }
            _ => Err("a filter is an expression or an and, or, or not group".into()),
        }
    }

    fn is_empty(&self) -> bool {
        matches!(self, Self::Group(_, items) if items.is_empty())
    }

    /// Obsidian reads an expression or one group at the top, never a bare
    /// list, so a single expression is written as an `and` group of one.
    fn node(&self, top: bool) -> Node {
        match self {
            Self::Expr(text) if top => Node::Map(vec![(
                "and".into(),
                Node::List(vec![Node::Text(text.clone())]),
            )]),
            Self::Expr(text) => Node::Text(text.clone()),
            Self::Group(key, items) => Node::Map(vec![(
                (*key).into(),
                Node::List(items.iter().map(|item| item.node(false)).collect()),
            )]),
        }
    }
}

impl<'de> Deserialize<'de> for FilterEdit {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::from_json(&Json::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

/// The view's grouping: a property id, or a property with a direction.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(untagged)]
pub enum GroupEdit {
    Property(String),
    Directed { property: String, ascending: bool },
}

/// What happens to the view itself, before any field is set on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ViewOp {
    /// Append a view (`kind` and `name` describe it); `view` is ignored.
    Add,
    /// Copy the view, with every unknown key, right after itself.
    Duplicate,
    Delete,
    /// Move the view to position `to`.
    Move,
}

type Clearable<T> = Option<Option<T>>;

/// One edit of a saved base. An absent field is left alone. In the fields
/// that can be cleared, `null` removes the key.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ViewEdit {
    pub view: usize,
    pub op: Option<ViewOp>,
    /// The target position of [`ViewOp::Move`].
    pub to: Option<usize>,
    /// The layout: table, list, cards, gallery, board, calendar, timeline.
    pub kind: Option<String>,
    pub name: Option<String>,
    #[serde(deserialize_with = "clearable")]
    pub filters: Clearable<FilterEdit>,
    pub order: Option<Vec<String>>,
    /// The groups shown, in order; an empty list hides every group, as in
    /// Obsidian. `null` inside the list is the group without a value.
    #[serde(deserialize_with = "clearable")]
    pub group_order: Clearable<Vec<Json>>,
    #[serde(deserialize_with = "clearable")]
    pub group_by: Clearable<GroupEdit>,
    pub sort: Option<Vec<(String, bool)>>,
    #[serde(deserialize_with = "clearable")]
    pub limit: Clearable<usize>,
    /// Calendar and timeline start (`frostflake.dateField`).
    #[serde(deserialize_with = "clearable")]
    pub date_field: Clearable<String>,
    /// Timeline end (`frostflake.endField`).
    #[serde(deserialize_with = "clearable")]
    pub end_field: Clearable<String>,
    /// Cards and gallery cover: Obsidian's own `image` key.
    #[serde(deserialize_with = "clearable")]
    pub cover_image: Clearable<String>,
    /// `cover` or `contain`: Obsidian's `imageFit`.
    #[serde(deserialize_with = "clearable")]
    pub image_fit: Clearable<String>,
    /// Summary name by column id; `null` removes that summary.
    pub summaries: Option<BTreeMap<String, Option<String>>>,
    /// Column width in pixels by column id (Obsidian's `columnSize`).
    pub column_size: Option<BTreeMap<String, Option<u32>>>,
    /// Filters of the whole base, which every view shares.
    #[serde(deserialize_with = "clearable")]
    pub base_filters: Clearable<FilterEdit>,
    /// Formula source by name; `null` removes the formula.
    pub formulas: Option<BTreeMap<String, Option<String>>>,
    /// Display name by property id; `null` removes it.
    pub display_names: Option<BTreeMap<String, Option<String>>>,
}

/// The keys an edit may hold. The struct above ignores others, which suits
/// the app's own hosts; a caller that types the object needs to be told.
const EDIT_KEYS: [&str; 20] = [
    "view",
    "op",
    "to",
    "kind",
    "name",
    "filters",
    "order",
    "groupOrder",
    "groupBy",
    "sort",
    "limit",
    "dateField",
    "endField",
    "coverImage",
    "imageFit",
    "summaries",
    "columnSize",
    "baseFilters",
    "formulas",
    "displayNames",
];

impl ViewEdit {
    /// Reads an edit, refusing a key it does not know.
    pub fn from_json_strict(value: Json) -> Result<Self, String> {
        let Json::Object(object) = &value else {
            return Err("an edit is an object".into());
        };
        if let Some(key) = object.keys().find(|key| !EDIT_KEYS.contains(&key.as_str())) {
            return Err(format!(
                "{key:?} is not a field of a base edit; the fields are {}",
                EDIT_KEYS.join(", ")
            ));
        }
        serde_json::from_value(value).map_err(|error| error.to_string())
    }
}

fn clearable<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Clearable<T>, D::Error> {
    Ok(Some(Option::<T>::deserialize(deserializer)?))
}

// ---------------------------------------------------------------------------
// YAML values

/// A YAML value, for writing and for checking an edit.
#[derive(Debug, Clone, PartialEq)]
enum Node {
    Null,
    /// A number or boolean, as written.
    Plain(String),
    Text(String),
    List(Vec<Node>),
    Map(Vec<(String, Node)>),
}

impl Node {
    fn from_yaml(yaml: &Yaml) -> Result<Self, String> {
        Ok(match yaml {
            Yaml::Null | Yaml::BadValue => Self::Null,
            Yaml::Real(text) => Self::Plain(text.clone()),
            Yaml::Integer(number) => Self::Plain(number.to_string()),
            Yaml::Boolean(value) => Self::Plain(value.to_string()),
            Yaml::String(text) => Self::Text(text.clone()),
            Yaml::Array(items) => Self::List(
                items
                    .iter()
                    .map(Self::from_yaml)
                    .collect::<Result<_, _>>()?,
            ),
            Yaml::Hash(hash) => Self::Map(
                hash.iter()
                    .map(|(key, value)| {
                        let key = crate::bases::yaml_text(key).ok_or(REFUSED)?;
                        Ok::<_, String>((key, Self::from_yaml(value)?))
                    })
                    .collect::<Result<_, _>>()?,
            ),
            Yaml::Alias(_) => return Err(REFUSED.into()),
        })
    }

    fn from_json(value: &Json) -> Self {
        match value {
            Json::Null => Self::Null,
            Json::Bool(value) => Self::Plain(value.to_string()),
            Json::Number(number) => Self::Plain(number.to_string()),
            Json::String(text) => Self::Text(text.clone()),
            Json::Array(items) => Self::List(items.iter().map(Self::from_json).collect()),
            Json::Object(object) => Self::Map(
                object
                    .iter()
                    .map(|(key, value)| (key.clone(), Self::from_json(value)))
                    .collect(),
            ),
        }
    }

    fn number(value: impl ToString) -> Self {
        Self::Plain(value.to_string())
    }

    fn inline(&self) -> Option<String> {
        Some(match self {
            Self::Null => "null".into(),
            Self::Plain(text) => text.clone(),
            Self::Text(text) => yaml_scalar(text),
            Self::List(items) if items.is_empty() => "[]".into(),
            Self::Map(entries) if entries.is_empty() => "{}".into(),
            _ => return None,
        })
    }

    /// The lines of this value under a key at `indent`, each with `eol`.
    fn block(&self, indent: usize, eol: &str, out: &mut String) {
        let pad = " ".repeat(indent);
        match self {
            Self::List(items) => {
                for item in items {
                    out.push_str(&pad);
                    out.push_str("- ");
                    item.after_dash(indent + 2, eol, out);
                }
            }
            Self::Map(entries) => {
                for (key, value) in entries {
                    out.push_str(&pad);
                    entry(key, value, indent, eol, out);
                }
            }
            _ => {}
        }
    }

    /// This value right after a `- `, whose content column is `indent`.
    fn after_dash(&self, indent: usize, eol: &str, out: &mut String) {
        if let Some(text) = self.inline() {
            out.push_str(&text);
            out.push_str(eol);
            return;
        }
        let mut block = String::new();
        self.block(indent, eol, &mut block);
        out.push_str(&block[indent..]);
    }

    /// The same change on the parsed value: what an edited file must hold.
    fn set(&mut self, path: &[Seg], value: Option<&Node>) {
        let Some((seg, rest)) = path.split_first() else {
            return;
        };
        match seg {
            Seg::Item(index) => {
                if let Self::List(items) = self
                    && let Some(item) = items.get_mut(*index)
                {
                    item.set(rest, value);
                }
            }
            Seg::Key(key) => {
                if !matches!(self, Self::Map(_)) {
                    *self = Self::Map(Vec::new());
                }
                let Self::Map(entries) = self else { return };
                let at = entries.iter().position(|(name, _)| name == key);
                if rest.is_empty() {
                    match (at, value) {
                        (Some(at), Some(value)) => entries[at].1 = value.clone(),
                        (None, Some(value)) => entries.push((key.clone(), value.clone())),
                        (Some(at), None) => {
                            entries.remove(at);
                        }
                        (None, None) => {}
                    }
                    return;
                }
                let at = match at {
                    Some(at) => at,
                    None if value.is_none() => return,
                    None => {
                        entries.push((key.clone(), Self::Map(Vec::new())));
                        entries.len() - 1
                    }
                };
                entries[at].1.set(rest, value);
            }
        }
    }
}

/// `key: value` from the key's own column on; nested lines are indented.
fn entry(key: &str, value: &Node, indent: usize, eol: &str, out: &mut String) {
    out.push_str(&yaml_scalar(key));
    out.push(':');
    match value.inline() {
        Some(text) => {
            out.push(' ');
            out.push_str(&text);
            out.push_str(eol);
        }
        None => {
            out.push_str(eol);
            value.block(indent + 2, eol, out);
        }
    }
}

/// Text as a YAML scalar that every YAML 1.1 and 1.2 reader reads as text.
pub(crate) fn yaml_scalar(text: &str) -> String {
    if text.chars().any(char::is_control) {
        // JSON strings are valid double-quoted YAML.
        return Json::String(text.to_owned()).to_string();
    }
    let word = text.to_ascii_lowercase();
    let first = text.chars().next().unwrap_or(' ');
    let quoted = text.is_empty()
        || text.trim() != text
        || text.contains([':', '#', '"', '\''])
        || first.is_ascii_digit()
        || "-?!&*{}[]|>%@`,+.=~<".contains(first)
        || matches!(
            word.as_str(),
            "true" | "false" | "null" | "yes" | "no" | "on" | "off" | "y" | "n"
        );
    if quoted {
        format!("'{}'", text.replace('\'', "''"))
    } else {
        text.to_owned()
    }
}

// ---------------------------------------------------------------------------
// The text

#[derive(Debug, Clone, PartialEq)]
enum Seg {
    Key(String),
    Item(usize),
}

fn key(name: &str) -> Seg {
    Seg::Key(name.to_owned())
}

/// One `key:` of a mapping, by lines; `end` is exclusive and leaves out
/// blank lines and comments that follow the value.
#[derive(Debug, Clone)]
struct Entry {
    key: String,
    /// The byte column of the key in its line.
    column: usize,
    /// What follows the colon on the same line, trimmed.
    rest: String,
    line: usize,
    end: usize,
}

/// A text split into lines, with byte offsets.
struct Lines<'a> {
    source: &'a str,
    starts: Vec<usize>,
}

fn indent_of(line: &str) -> usize {
    line.len() - line.trim_start_matches(' ').len()
}

fn skipped(line: &str) -> bool {
    let text = line.trim();
    text.is_empty() || text.starts_with('#')
}

fn is_dash(text: &str) -> bool {
    text == "-" || text.starts_with("- ")
}

/// Splits `key: rest`; quoted keys are read without their quotes.
fn split_key(text: &str) -> Option<(String, &str)> {
    let first = text.chars().next()?;
    if first == '"' || first == '\'' {
        let close = text[1..].find(first)? + 1;
        let rest = text[close + 1..].trim_start().strip_prefix(':')?;
        return Some((text[1..close].to_owned(), rest));
    }
    let at = text
        .char_indices()
        .find(|(at, c)| {
            *c == ':'
                && text[at + 1..]
                    .chars()
                    .next()
                    .is_none_or(char::is_whitespace)
        })?
        .0;
    Some((text[..at].trim_end().to_owned(), &text[at + 1..]))
}

impl<'a> Lines<'a> {
    fn new(source: &'a str) -> Self {
        let mut starts = vec![0];
        starts.extend(source.match_indices('\n').map(|(at, _)| at + 1));
        if starts.last() == Some(&source.len()) {
            starts.pop();
        }
        Self { source, starts }
    }

    fn len(&self) -> usize {
        self.starts.len()
    }

    /// The byte offset where line `index` starts, or the end of the text.
    fn offset(&self, index: usize) -> usize {
        self.starts.get(index).copied().unwrap_or(self.source.len())
    }

    fn line(&self, index: usize) -> &'a str {
        self.source[self.offset(index)..self.offset(index + 1)].trim_end_matches(['\n', '\r'])
    }

    /// `end` without the blank lines and shallow comments before it.
    fn trimmed(&self, start: usize, mut end: usize, indent: usize) -> usize {
        while end > start + 1 {
            let line = self.line(end - 1);
            if line.trim().is_empty() || (skipped(line) && indent_of(line) <= indent) {
                end -= 1;
            } else {
                break;
            }
        }
        end
    }

    /// The keys of the mapping at column `indent` in `start..end`. With
    /// `dash`, the first key shares its line with the list item's dash.
    fn entries(&self, start: usize, end: usize, indent: usize, dash: bool) -> Option<Vec<Entry>> {
        let mut entries: Vec<Entry> = Vec::new();
        for index in start..end {
            let line = self.line(index);
            let own = dash && index == start;
            if !own && skipped(line) {
                continue;
            }
            if !own {
                let depth = indent_of(line);
                if depth > indent || (depth == indent && is_dash(&line[indent..])) {
                    entries.last()?;
                    continue;
                }
                if depth < indent {
                    return None;
                }
            }
            let (key, rest) = split_key(line.get(indent..)?)?;
            if let Some(last) = entries.last_mut() {
                last.end = self.trimmed(last.line, index, indent);
            }
            entries.push(Entry {
                key,
                column: indent,
                rest: rest.trim().to_owned(),
                line: index,
                end,
            });
        }
        if let Some(last) = entries.last_mut() {
            last.end = self.trimmed(last.line, end, indent);
        }
        Some(entries)
    }

    /// The items of the block list in `start..end`: first line, end line,
    /// and the column of the item's content.
    fn items(&self, start: usize, end: usize) -> Option<Vec<(usize, usize, usize)>> {
        let first = (start..end).find(|&index| !skipped(self.line(index)))?;
        let indent = indent_of(self.line(first));
        let mut found: Vec<(usize, usize, usize)> = Vec::new();
        for index in first..end {
            let line = self.line(index);
            if skipped(line) || indent_of(line) > indent {
                continue;
            }
            let text = line.get(indent..)?;
            if indent_of(line) < indent || !is_dash(text) {
                return None;
            }
            let content = text[1..].trim_start_matches(' ');
            if content.is_empty() {
                return None;
            }
            if let Some(last) = found.last_mut() {
                last.1 = index;
            }
            found.push((index, end, indent + text.len() - content.len()));
        }
        Some(found)
    }
}

fn parse(source: &str) -> Result<Node, String> {
    let documents = YamlLoader::load_from_str(source)
        .map_err(|error| format!("The base file is not valid: {error}"))?;
    documents.first().map_or(Ok(Node::Null), Node::from_yaml)
}

fn eol(source: &str) -> &'static str {
    if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}

/// Inserts whole lines at the start of line `at` (or at the end).
fn insert_lines(source: &str, at: usize, text: &str) -> String {
    let (before, after) = source.split_at(at);
    let gap = if before.is_empty() || before.ends_with('\n') {
        ""
    } else {
        eol(source)
    };
    format!("{before}{gap}{text}{after}")
}

/// Sets (or removes) the value at `path`, changing only its own lines.
fn set(source: &str, path: &[Seg], value: Option<&Node>) -> Result<String, String> {
    let old = parse(source)?;
    let mut wanted = old.clone();
    wanted.set(path, value);
    if wanted == old || (value.is_none() && matches!(old, Node::Null)) {
        return Ok(source.to_owned());
    }
    let lines = Lines::new(source);
    let edited = set_in(&lines, 0, lines.len(), 0, false, path, value, &wanted, 0)
        .ok_or_else(|| REFUSED.to_owned())?;
    // The check that makes this safe: the file must now hold the old content
    // with exactly this change.
    match parse(&edited) {
        Ok(now) if now == wanted => Ok(edited),
        _ => Err(REFUSED.into()),
    }
}

/// The value of `tree` at the first `depth` segments of `path`.
fn at_depth<'n>(tree: &'n Node, path: &[Seg], depth: usize) -> Option<&'n Node> {
    path[..depth]
        .iter()
        .try_fold(tree, |node, seg| match (seg, node) {
            (Seg::Key(key), Node::Map(entries)) => entries
                .iter()
                .find(|(name, _)| name == key)
                .map(|(_, value)| value),
            (Seg::Item(index), Node::List(items)) => items.get(*index),
            _ => None,
        })
}

#[allow(clippy::too_many_arguments)]
fn set_in(
    lines: &Lines,
    start: usize,
    end: usize,
    indent: usize,
    dash: bool,
    path: &[Seg],
    value: Option<&Node>,
    wanted: &Node,
    depth: usize,
) -> Option<String> {
    let source = lines.source;
    let newline = eol(source);
    let Seg::Key(name) = path.get(depth)? else {
        return None;
    };
    let entries = lines.entries(start, end, indent, dash)?;
    let last = depth + 1 == path.len();
    let Some(at) = entries.iter().position(|entry| &entry.key == name) else {
        // A new key goes after the mapping's last value.
        let node = at_depth(wanted, path, depth + 1)?;
        let mut text = " ".repeat(indent);
        entry(name, node, indent, newline, &mut text);
        let line = entries.last().map_or(end, |entry| entry.end);
        return Some(insert_lines(source, lines.offset(line), &text));
    };
    let found = &entries[at];
    let from = lines.offset(found.line) + found.column;
    let to = lines.offset(found.end);
    let replace = |node: &Node| {
        let mut text = String::new();
        entry(name, node, indent, newline, &mut text);
        if !source[from..to].ends_with('\n') {
            text.truncate(text.len() - newline.len());
        }
        // The comment after the old value stays, on the line of the key.
        if let Some(comment) = key_comment(source, &(from..to)) {
            let at = text.find(['\r', '\n']).unwrap_or(text.len());
            text.insert_str(at, comment);
        }
        format!("{}{text}{}", &source[..from], &source[to..])
    };
    if last {
        if let Some(value) = value {
            return Some(replace(value));
        }
        // The first key of a list item leaves its dash to the next key.
        return if dash && found.line == start {
            let next = entries.get(at + 1)?;
            let next = lines.offset(next.line) + next.column;
            Some(format!("{}{}", &source[..from], &source[next..]))
        } else {
            Some(format!(
                "{}{}",
                &source[..lines.offset(found.line)],
                &source[to..]
            ))
        };
    }
    // `key:` with its value on the following lines is followed into; a value
    // on the same line (`{a: b}`, `[]`, null) is written out again.
    let nested = found.rest.is_empty() || found.rest.starts_with('#');
    let body = found.line + 1;
    if nested && (body..found.end).any(|index| !skipped(lines.line(index))) {
        if let Seg::Item(index) = path[depth + 1] {
            let items = lines.items(body, found.end)?;
            let (first, stop, column) = *items.get(index)?;
            if !lines.line(first)[column..].starts_with(['{', '[', '&', '*', '!']) {
                return set_in(
                    lines,
                    first,
                    stop,
                    column,
                    true,
                    path,
                    value,
                    wanted,
                    depth + 2,
                );
            }
        } else {
            let first = (body..found.end).find(|&index| !skipped(lines.line(index)))?;
            let column = indent_of(lines.line(first));
            return set_in(
                lines,
                body,
                found.end,
                column,
                false,
                path,
                value,
                wanted,
                depth + 1,
            );
        }
    }
    Some(replace(at_depth(wanted, path, depth + 1)?))
}

/// Sets one key of a nested mapping. Removing its last key removes the
/// mapping too (and one that then becomes empty around it), so that no
/// `frostflake:` without a value remains.
fn set_nested(
    source: String,
    parent: &[Seg],
    name: &str,
    value: Option<&Node>,
) -> Result<String, String> {
    let mut path: Vec<Seg> = parent.iter().cloned().chain([key(name)]).collect();
    if value.is_none() {
        let tree = parse(&source)?;
        while let [head @ .., _, Seg::Key(last)] = path.as_slice() {
            // A view itself, or the base, never goes away.
            let up = head.len() + 1;
            let alone = matches!(path[up - 1], Seg::Key(_))
                && matches!(at_depth(&tree, &path, up), Some(Node::Map(entries))
                    if entries.len() == 1 && &entries[0].0 == last);
            if !alone {
                break;
            }
            path.pop();
        }
    }
    set(&source, &path, value)
}

/// The byte ranges of the views in a block list. Blank lines and comments
/// between two views belong to neither.
fn view_ranges(source: &str) -> Option<Vec<(usize, usize)>> {
    let lines = Lines::new(source);
    let entries = lines.entries(0, lines.len(), 0, false)?;
    let views = entries.iter().find(|entry| entry.key == "views")?;
    if !(views.rest.is_empty() || views.rest.starts_with('#')) {
        return None;
    }
    Some(
        lines
            .items(views.line + 1, views.end)?
            .into_iter()
            .map(|(start, end, _)| {
                let end = lines.trimmed(start, end, indent_of(lines.line(start)));
                (lines.offset(start), lines.offset(end))
            })
            .collect(),
    )
}

fn view_nodes(source: &str) -> Result<Vec<Node>, String> {
    let tree = parse(source)?;
    Ok(match at_depth(&tree, &[key("views")], 1) {
        Some(Node::List(items)) => items.clone(),
        _ => Vec::new(),
    })
}

/// Adds, copies, removes or moves a view as text, so its unknown keys and
/// comments go with it. Returns the text and the view the fields apply to.
fn view_op(source: &str, op: ViewOp, edit: &ViewEdit) -> Result<(String, usize), String> {
    let views = view_nodes(source)?;
    let newline = eol(source);
    if op == ViewOp::Add {
        let ranges = view_ranges(source).ok_or(REFUSED)?;
        let (_, end) = *ranges.last().ok_or(REFUSED)?;
        let lines = Lines::new(source);
        let first = lines.starts.partition_point(|&at| at <= ranges[0].0) - 1;
        let pad = " ".repeat(indent_of(lines.line(first)));
        let name = edit.name.clone().unwrap_or_else(|| "Table".into());
        let text = format!(
            "{pad}- type: table{newline}{pad}  name: {}{newline}",
            yaml_scalar(&name)
        );
        let edited = insert_lines(source, end, &text);
        let mut wanted = views;
        wanted.push(Node::Map(vec![
            ("type".into(), Node::Text("table".into())),
            ("name".into(), Node::Text(name)),
        ]));
        let index = wanted.len() - 1;
        return check_views(source, edited, wanted).map(|text| (text, index));
    }
    let index = edit.view;
    if index >= views.len() {
        return Err("this base has no such view".into());
    }
    let ranges = view_ranges(source).ok_or(REFUSED)?;
    if ranges.len() != views.len() {
        return Err(REFUSED.into());
    }
    // Every view as its own lines, ending in a line break.
    let mut texts: Vec<String> = ranges
        .iter()
        .map(|&(start, end)| {
            let text = &source[start..end];
            if text.ends_with('\n') {
                text.to_owned()
            } else {
                format!("{text}{newline}")
            }
        })
        .collect();
    let mut wanted = views;
    let target = match op {
        ViewOp::Duplicate => {
            texts[index] = texts[index].repeat(2);
            wanted.insert(index + 1, wanted[index].clone());
            index + 1
        }
        ViewOp::Delete => {
            if wanted.len() == 1 {
                return Err("A base keeps at least one view.".into());
            }
            texts[index].clear();
            wanted.remove(index);
            index.min(wanted.len() - 1)
        }
        _ => {
            let to = edit.to.unwrap_or(index).min(wanted.len() - 1);
            let text = texts.remove(index);
            texts.insert(to, text);
            let node = wanted.remove(index);
            wanted.insert(to, node);
            to
        }
    };
    // What stands between the views stays where it is.
    let mut edited = source[..ranges[0].0].to_owned();
    for (slot, &(_, end)) in ranges.iter().enumerate() {
        edited.push_str(&texts[slot]);
        let next = ranges.get(slot + 1).map_or(end, |next| next.0);
        edited.push_str(&source[end..next]);
    }
    edited.push_str(&source[ranges[ranges.len() - 1].1..]);
    check_views(source, edited, wanted).map(|text| (text, target))
}

fn check_views(source: &str, edited: String, views: Vec<Node>) -> Result<String, String> {
    let mut wanted = parse(source)?;
    wanted.set(&[key("views")], Some(&Node::List(views)));
    match parse(&edited) {
        Ok(now) if now == wanted => Ok(edited),
        _ => Err(REFUSED.into()),
    }
}

fn text_node(value: &Option<String>) -> Option<Node> {
    value.clone().map(Node::Text)
}

/// The whole text of the base after `edit`.
fn edited(source: &str, edit: &ViewEdit) -> Result<String, String> {
    let mut text = source.to_owned();
    if let Some(filters) = &edit.base_filters {
        let node = filters
            .as_ref()
            .filter(|f| !f.is_empty())
            .map(|f| f.node(true));
        text = set(&text, &[key("filters")], node.as_ref())?;
    }
    for (name, formula) in edit.formulas.iter().flatten() {
        if name.trim().is_empty() {
            return Err("A formula needs a name.".into());
        }
        text = set_nested(text, &[key("formulas")], name, text_node(formula).as_ref())?;
    }
    for (id, name) in edit.display_names.iter().flatten() {
        let parent = [key("properties"), Seg::Key(id.clone())];
        text = set_nested(text, &parent, "displayName", text_node(name).as_ref())?;
    }
    let fields = ViewEdit {
        view: edit.view,
        base_filters: None,
        formulas: None,
        display_names: None,
        ..edit.clone()
    };
    if fields
        == (ViewEdit {
            view: edit.view,
            ..ViewEdit::default()
        })
    {
        // An edit of the base alone still names a view that exists.
        let views = view_nodes(&text)?.len().max(1);
        return if edit.view < views {
            Ok(text)
        } else {
            Err("this base has no such view".into())
        };
    }
    if view_nodes(&text)?.is_empty() {
        // Without views a base shows one table: write it, so it can change.
        let table = Node::List(vec![Node::Map(vec![
            ("type".into(), Node::Text("table".into())),
            ("name".into(), Node::Text("Table".into())),
        ])]);
        text = set(&text, &[key("views")], Some(&table))?;
    }
    let mut view = edit.view;
    if let Some(op) = edit.op {
        (text, view) = view_op(&text, op, edit)?;
        if matches!(op, ViewOp::Delete | ViewOp::Move) {
            return Ok(text);
        }
    }
    let Some(current) = view_nodes(&text)?.into_iter().nth(view) else {
        return Err("this base has no such view".into());
    };
    let of = |name: &str| vec![key("views"), Seg::Item(view), key(name)];
    let hints = of("frostflake");
    if let Some(kind) = &edit.kind {
        // On disk a view keeps a type Obsidian knows: a board is its Kanban
        // view, a gallery its cards view. Calendar and timeline have no
        // Obsidian counterpart, so they are tables with a hint of our own.
        let (kind, render) = match kind.as_str() {
            "board" => ("kanban", None),
            "gallery" => ("cards", Some("gallery")),
            "calendar" | "timeline" => ("table", Some(kind.as_str())),
            other => (other, None),
        };
        // Another app's hint would win over the plain type; ours goes first.
        let foreign = match at_depth(&current, &[key("plainva"), key("render")], 2) {
            Some(Node::Text(hint)) => match kind {
                "table" => matches!(hint.as_str(), "board" | "calendar" | "timeline"),
                "cards" => hint == "gallery",
                _ => false,
            },
            _ => false,
        };
        let render = render.or(foreign.then_some(kind));
        text = set(&text, &of("type"), Some(&Node::Text(kind.into())))?;
        text = set_nested(
            text,
            &hints,
            "render",
            text_node(&render.map(Into::into)).as_ref(),
        )?;
    }
    if let Some(name) = &edit.name {
        text = set(&text, &of("name"), Some(&Node::Text(name.clone())))?;
    }
    if let Some(filters) = &edit.filters {
        let node = filters
            .as_ref()
            .filter(|f| !f.is_empty())
            .map(|f| f.node(true));
        text = set(&text, &of("filters"), node.as_ref())?;
    }
    if let Some(order) = &edit.order {
        let node = Node::List(order.iter().cloned().map(Node::Text).collect());
        text = set(&text, &of("order"), (!order.is_empty()).then_some(&node))?;
    }
    if let Some(group) = &edit.group_by {
        match group {
            None => text = set(&text, &of("groupBy"), None)?,
            Some(group) => {
                let (property, ascending) = match group {
                    // Without a direction the one in the file stays.
                    GroupEdit::Property(property) => {
                        let old = at_depth(&current, &[key("groupBy"), key("direction")], 2);
                        let descending = matches!(old, Some(Node::Text(text))
                            if text.eq_ignore_ascii_case("desc"));
                        (property, !descending)
                    }
                    GroupEdit::Directed {
                        property,
                        ascending,
                    } => (property, *ascending),
                };
                text = set_nested(
                    text,
                    &of("groupBy"),
                    "property",
                    Some(&Node::Text(property.clone())),
                )?;
                let direction = Node::Text(if ascending { "ASC" } else { "DESC" }.into());
                text = set_nested(text, &of("groupBy"), "direction", Some(&direction))?;
            }
        }
    }
    if let Some(groups) = &edit.group_order {
        // No group at all would hide every note; an empty list clears the key.
        let node = groups
            .as_ref()
            .filter(|groups| !groups.is_empty())
            .map(|groups| Node::List(groups.iter().map(Node::from_json).collect()));
        text = set(&text, &of("groupOrder"), node.as_ref())?;
    }
    if let Some(sort) = &edit.sort {
        let node = Node::List(
            sort.iter()
                .map(|(property, ascending)| {
                    Node::Map(vec![
                        ("property".into(), Node::Text(property.clone())),
                        (
                            "direction".into(),
                            Node::Text(if *ascending { "ASC" } else { "DESC" }.into()),
                        ),
                    ])
                })
                .collect(),
        );
        text = set(&text, &of("sort"), (!sort.is_empty()).then_some(&node))?;
    }
    if let Some(limit) = &edit.limit {
        text = set(&text, &of("limit"), limit.map(Node::number).as_ref())?;
    }
    for (name, value) in [
        ("dateField", &edit.date_field),
        ("endField", &edit.end_field),
    ] {
        if let Some(value) = value {
            text = set_nested(text, &hints, name, text_node(value).as_ref())?;
        }
    }
    if let Some(cover) = &edit.cover_image {
        text = set(&text, &of("image"), text_node(cover).as_ref())?;
        text = set_nested(text, &hints, "coverImage", None)?;
    }
    if let Some(fit) = &edit.image_fit {
        text = set(&text, &of("imageFit"), text_node(fit).as_ref())?;
    }
    for (column, summary) in edit.summaries.iter().flatten() {
        text = set_nested(text, &of("summaries"), column, text_node(summary).as_ref())?;
    }
    for (column, width) in edit.column_size.iter().flatten() {
        let width = width.map(Node::number);
        text = set_nested(text, &of("columnSize"), column, width.as_ref())?;
    }
    Ok(text)
}

/// Plans the byte patch that applies `edit` to a saved base: at most one,
/// covering only what changes.
pub fn plan_view_edit(source: &str, edit: &ViewEdit) -> Result<Vec<BasePatch>, String> {
    let body = source.trim_start_matches('\u{feff}');
    let mark = source.len() - body.len();
    let after = edited(body, edit)?;
    // The app must still read the result as a base.
    crate::bases::Base::parse(&after)?;
    if after == body {
        return Ok(Vec::new());
    }
    let mut start = body
        .bytes()
        .zip(after.bytes())
        .take_while(|(a, b)| a == b)
        .count();
    while !body.is_char_boundary(start) || !after.is_char_boundary(start) {
        start -= 1;
    }
    let mut tail = body[start..]
        .bytes()
        .rev()
        .zip(after[start..].bytes().rev())
        .take_while(|(a, b)| a == b)
        .count();
    while !body.is_char_boundary(body.len() - tail) || !after.is_char_boundary(after.len() - tail) {
        tail -= 1;
    }
    Ok(vec![BasePatch {
        start: mark + start,
        end: mark + body.len() - tail,
        replacement: after[start..after.len() - tail].to_owned(),
    }])
}
