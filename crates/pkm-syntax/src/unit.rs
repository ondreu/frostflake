//! Range-scoped preview data: the inline spans and table cells of one unit,
//! as byte ranges into the source. The preview asks per unit; no tree or
//! whole-note payload crosses the host boundary.

use serde::Serialize;

use std::ops::Range;

use crate::{Kind, NodeId, Tree};

/// One rendered inline span, shaped like the preview's `Inline` type.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum Inline {
    Text {
        text: String,
        start: usize,
        end: usize,
    },
    Code {
        text: String,
        start: usize,
        end: usize,
    },
    Strong {
        children: Vec<Inline>,
        start: usize,
        end: usize,
    },
    Em {
        children: Vec<Inline>,
        start: usize,
        end: usize,
    },
    Del {
        children: Vec<Inline>,
        start: usize,
        end: usize,
    },
    Mark {
        children: Vec<Inline>,
        start: usize,
        end: usize,
    },
    Link {
        href: String,
        children: Vec<Inline>,
        start: usize,
        end: usize,
    },
    Wikilink {
        target: String,
        label: String,
        start: usize,
        end: usize,
    },
    /// `![[target]]`, `![[target|label]]`, `![[target|300]]`, `![[target|300x200]]`,
    /// `![[target|alt|300]]`. `start` is the `!`.
    Embed {
        target: String,
        label: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        width: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        height: Option<u32>,
        start: usize,
        end: usize,
    },
    /// `![alt](src "title")`: `src` is the node's link detail, `alt` the plain
    /// text of its children.
    Image {
        src: String,
        alt: String,
        start: usize,
        end: usize,
    },
    Tag {
        tag: String,
        start: usize,
        end: usize,
    },
    Field {
        key: String,
        value: String,
        start: usize,
        end: usize,
    },
    Comment {
        text: String,
        start: usize,
        end: usize,
    },
    /// `[^id]`: `id` is the note identifier as comrak exposes it, `label`
    /// the visible label (usually the same). Byte-exact like every span.
    Footnote {
        id: String,
        label: String,
        start: usize,
        end: usize,
    },
    /// `$tex$` (`display: false`) or `$$tex$$` (`display: true`); `tex` is
    /// the content between the delimiters. Byte-exact like every span.
    Math {
        tex: String,
        display: bool,
        start: usize,
        end: usize,
    },
    Br {
        start: usize,
        end: usize,
    },
}

/// The preview data for one unit: its inline spans and, for a table, its
/// rows of cells. Everything is derived from the tree and sliced from the
/// source; the ranges are absolute byte offsets.
/// One table cell: its trimmed byte range and rendered inline spans.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Cell {
    pub start: usize,
    pub end: usize,
    pub inline: Vec<Inline>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct UnitData {
    pub inline: Vec<Inline>,
    pub cells: Vec<Vec<Cell>>,
    /// Column alignment for a table unit; empty otherwise.
    pub aligns: Vec<Option<String>>,
}

/// The inline spans and table cells of `range`. For every unit of a note use
/// one [`UnitReader`]: this one reads the whole tree each time.
pub fn unit_data(source: &str, tree: &Tree, range: Range<usize>) -> UnitData {
    UnitReader::new(source, tree).data(range)
}

/// Reads the units of one note, each from its own nodes only: a note of many
/// units would otherwise walk its whole tree for every one of them.
pub struct UnitReader<'a> {
    source: &'a str,
    tree: &'a Tree,
    /// Every node by where it starts, then in the tree's order.
    order: Vec<NodeId>,
}

impl<'a> UnitReader<'a> {
    pub fn new(source: &'a str, tree: &'a Tree) -> Self {
        let mut order: Vec<NodeId> = tree.nodes().collect();
        order.sort_by_key(|id| tree.range(*id).start);
        Self {
            source,
            tree,
            order,
        }
    }

    pub fn data(&self, range: Range<usize>) -> UnitData {
        UnitData {
            inline: render(self, range.clone()),
            cells: table_cells(self, range.clone()),
            aligns: table_aligns(self, range),
        }
    }

    /// The nodes that start in `range`, its end included.
    fn within(&self, range: &Range<usize>) -> &[NodeId] {
        let start = |id: &NodeId| self.tree.range(*id).start;
        let first = self.order.partition_point(|id| start(id) < range.start);
        let count = self.order[first..].partition_point(|id| start(id) <= range.end);
        &self.order[first..first + count]
    }
}

fn render(units: &UnitReader, range: Range<usize>) -> Vec<Inline> {
    let UnitReader { source, tree, .. } = *units;
    let mut spans: Vec<(usize, usize, NodeId)> = units
        .within(&range)
        .iter()
        .copied()
        .filter(|id| {
            let node = tree.range(*id);
            node.start >= range.start
                && node.end <= range.end
                && node.start < node.end
                && is_token(tree.kind(*id))
        })
        .map(|id| (tree.range(id).start, tree.range(id).end, id))
        .collect();
    spans.sort_by_key(|(start, end, _)| (*start, std::cmp::Reverse(*end)));
    // Keep the outermost tokens; nested ones render through their parent.
    let mut top: Vec<(usize, usize, NodeId)> = Vec::new();
    for (start, end, id) in spans {
        if top.last().is_some_and(|(_, last_end, _)| start < *last_end) {
            continue;
        }
        top.push((start, end, id));
    }
    let mut out = Vec::new();
    let mut at = range.start;
    for (start, end, id) in top {
        if start > at {
            push_text(&mut out, source, &source[at..start], at, start);
        }
        render_node(source, tree, id, &mut out);
        at = end;
    }
    if at < range.end {
        push_text(&mut out, source, &source[at..range.end], at, range.end);
    }
    out
}

fn is_token(kind: Kind) -> bool {
    matches!(
        kind,
        Kind::Text
            | Kind::Escape
            | Kind::Entity
            | Kind::CodeSpan
            | Kind::Emphasis
            | Kind::Strong
            | Kind::Strikethrough
            | Kind::Highlight
            | Kind::Link
            | Kind::Image
            | Kind::Wikilink
            | Kind::Embed
            | Kind::Tag
            | Kind::InlineField
            | Kind::FootnoteReference
            | Kind::InlineMath
            | Kind::Comment
            | Kind::HtmlInline
            | Kind::SoftBreak
            | Kind::HardBreak
    )
}

fn render_node(source: &str, tree: &Tree, id: NodeId, out: &mut Vec<Inline>) {
    let range = tree.range(id);
    let raw = &source[range.clone()];
    let (start, end) = (range.start, range.end);
    match tree.kind(id) {
        Kind::Text => push_text(out, source, raw, start, end),
        Kind::Escape => push_text(
            out,
            source,
            raw.strip_prefix('\\').unwrap_or(raw),
            start,
            end,
        ),
        Kind::Entity => push_text(out, source, raw, start, end),
        Kind::SoftBreak => push_text(out, source, " ", start, end),
        Kind::HardBreak => out.push(Inline::Br { start, end }),
        Kind::CodeSpan => {
            let ticks = raw.chars().take_while(|c| *c == '`').count();
            let text = &raw[ticks..raw.len().saturating_sub(ticks)];
            out.push(Inline::Code {
                text: text.replace('\n', " "),
                start,
                end,
            });
        }
        Kind::Emphasis => out.push(Inline::Em {
            children: children(source, tree, id),
            start,
            end,
        }),
        Kind::Strong => out.push(Inline::Strong {
            children: children(source, tree, id),
            start,
            end,
        }),
        Kind::Strikethrough => out.push(Inline::Del {
            children: children(source, tree, id),
            start,
            end,
        }),
        Kind::Highlight => out.push(Inline::Mark {
            children: children(source, tree, id),
            start,
            end,
        }),
        Kind::Link => out.push(Inline::Link {
            href: tree.detail(id).unwrap_or_default().to_owned(),
            children: children(source, tree, id),
            start,
            end,
        }),
        Kind::Embed => {
            let inner = raw
                .strip_prefix("![[")
                .and_then(|inner| inner.strip_suffix("]]"))
                .unwrap_or(raw);
            let embed = parse_embed(inner);
            out.push(Inline::Embed {
                target: embed.target,
                label: embed.label,
                width: embed.width,
                height: embed.height,
                start,
                end,
            });
        }
        Kind::Wikilink => {
            let inner = raw
                .strip_prefix("[[")
                .and_then(|inner| inner.strip_suffix("]]"))
                .unwrap_or(raw);
            let (target, label) = crate::query::split_alias(inner);
            let (target, label) = (target.trim(), label.unwrap_or(target).trim());
            out.push(Inline::Wikilink {
                target: target.to_owned(),
                label: label.to_owned(),
                start,
                end,
            });
        }
        Kind::Image => out.push(Inline::Image {
            src: tree.detail(id).unwrap_or_default().to_owned(),
            alt: plain_text(source, tree, id),
            start,
            end,
        }),
        Kind::Tag => out.push(Inline::Tag {
            tag: raw.trim_start_matches('#').to_owned(),
            start,
            end,
        }),
        Kind::InlineField => {
            let inner = raw
                .trim_start_matches(['[', '('])
                .trim_end_matches([']', ')']);
            let (key, value) = inner.split_once("::").unwrap_or((inner, ""));
            out.push(Inline::Field {
                key: key.trim().to_owned(),
                value: value.trim().to_owned(),
                start,
                end,
            });
        }
        Kind::Comment => out.push(Inline::Comment {
            text: raw
                .strip_prefix("%%")
                .and_then(|raw| raw.strip_suffix("%%"))
                .unwrap_or(raw)
                .trim()
                .to_owned(),
            start,
            end,
        }),
        Kind::FootnoteReference => match tree.detail(id) {
            // Without a usable id there is nothing to link; keep the raw text.
            Some(name) if !name.is_empty() => out.push(Inline::Footnote {
                id: name.to_owned(),
                label: footnote_label(raw, name),
                start,
                end,
            }),
            _ => push_text(out, source, raw, start, end),
        },
        Kind::InlineMath => match split_math(raw) {
            Some((tex, display)) => out.push(Inline::Math {
                tex,
                display,
                start,
                end,
            }),
            None => push_text(out, source, raw, start, end),
        },
        Kind::HtmlInline => push_text(out, source, raw, start, end),
        _ => push_text(out, source, raw, start, end),
    }
}

/// The parts of an embed's inner text (between `![[` and `]]`).
struct EmbedParts {
    target: String,
    label: String,
    width: Option<u32>,
    height: Option<u32>,
}

/// Splits `target|label|300x200` as Obsidian reads it. A trailing size part
/// is removed from the label; the parts between target and size, joined by
/// `|`, are the label. With no label, the target is the label.
fn parse_embed(inner: &str) -> EmbedParts {
    // In a table every `|` of an embed is written `\|`.
    let inner = inner.replace("\\|", "|");
    let parts: Vec<&str> = inner.split('|').collect();
    let target = parts[0].trim();
    let (size, tail) = match parts.last() {
        Some(last) if parts.len() >= 2 => match parse_size(last.trim()) {
            Some(size) => (size, &parts[1..parts.len() - 1]),
            None => ((None, None), &parts[1..]),
        },
        _ => ((None, None), &parts[1..]),
    };
    let label = if tail.is_empty() {
        target.to_owned()
    } else {
        tail.iter()
            .map(|part| part.trim())
            .collect::<Vec<_>>()
            .join("|")
    };
    EmbedParts {
        target: target.to_owned(),
        label,
        width: size.0,
        height: size.1,
    }
}

/// `300` gives a width, `300x200` a width and a height. Zero and values above
/// 100000 are not sizes; a part that is not a size returns `None`.
fn parse_size(part: &str) -> Option<(Option<u32>, Option<u32>)> {
    fn number(text: &str) -> Option<u32> {
        if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        let value: u32 = text.parse().ok()?;
        (1..=100_000).contains(&value).then_some(value)
    }
    match part.split_once('x') {
        Some((width, height)) => Some((Some(number(width)?), Some(number(height)?))),
        None => number(part).map(|width| (Some(width), None)),
    }
}

/// The plain text of a node's children: text, code text, and the text inside
/// emphasis and other nested spans. Breaks become spaces.
fn plain_text(source: &str, tree: &Tree, id: NodeId) -> String {
    let mut nodes: Vec<NodeId> = tree.children(id).collect();
    nodes.sort_by_key(|child| tree.range(*child).start);
    let mut out = String::new();
    let mut at = None;
    for child in nodes {
        let range = tree.range(child);
        // Source between sibling nodes is not a node of its own; keep it.
        if let Some(previous) = at.filter(|previous| *previous < range.start) {
            out.push_str(&source[previous..range.start]);
        }
        at = Some(range.end);
        let raw = &source[range.clone()];
        match tree.kind(child) {
            Kind::Text | Kind::Entity | Kind::Whitespace => out.push_str(raw),
            Kind::Escape => out.push_str(raw.strip_prefix('\\').unwrap_or(raw)),
            // The `![` and `](src)` delimiters are not alt text.
            Kind::LinkTail => {}
            Kind::CodeSpan => {
                let ticks = raw.chars().take_while(|c| *c == '`').count();
                out.push_str(&raw[ticks..raw.len().saturating_sub(ticks)]);
            }
            Kind::SoftBreak | Kind::HardBreak => out.push(' '),
            _ => out.push_str(&plain_text(source, tree, child)),
        }
    }
    out.replace('\n', " ").trim().to_owned()
}

fn children(source: &str, tree: &Tree, id: NodeId) -> Vec<Inline> {
    let mut spans: Vec<(usize, usize, NodeId)> = tree
        .children(id)
        .filter(|child| is_token(tree.kind(*child)))
        .map(|child| (tree.range(child).start, tree.range(child).end, child))
        .collect();
    if spans.is_empty() {
        return Vec::new();
    }
    spans.sort_by_key(|(start, end, _)| (*start, std::cmp::Reverse(*end)));
    let range = spans[0].0..spans[spans.len() - 1].1;
    render_children(source, tree, id, range)
}

fn render_children(source: &str, tree: &Tree, id: NodeId, range: Range<usize>) -> Vec<Inline> {
    let mut nodes: Vec<(usize, usize, NodeId)> = tree
        .children(id)
        .filter(|child| is_token(tree.kind(*child)))
        .map(|child| (tree.range(child).start, tree.range(child).end, child))
        .collect();
    nodes.sort_by_key(|(start, end, _)| (*start, std::cmp::Reverse(*end)));
    let mut out = Vec::new();
    let mut at = range.start;
    for (start, end, child) in nodes {
        if start < at {
            continue;
        }
        if start > at {
            push_text(&mut out, source, &source[at..start], at, start);
        }
        render_node(source, tree, child, &mut out);
        at = end;
    }
    if at < range.end {
        push_text(&mut out, source, &source[at..range.end], at, range.end);
    }
    out
}

/// The visible label of a footnote reference (`[^label]`), usually the same
/// as the note identifier comrak exposes; falls back to it.
fn footnote_label(raw: &str, id: &str) -> String {
    raw.strip_prefix("[^")
        .and_then(|rest| rest.strip_suffix(']'))
        .map(str::trim)
        .filter(|label| !label.is_empty())
        .unwrap_or(id)
        .to_owned()
}

/// The tex between the `$` delimiters: `$$tex$$` is display math, `$tex$`
/// is inline. `None` when `raw` has no usable delimiters.
fn split_math(raw: &str) -> Option<(String, bool)> {
    if let Some(inner) = raw
        .strip_prefix("$$")
        .and_then(|rest| rest.strip_suffix("$$"))
    {
        let tex = inner.trim();
        (!tex.is_empty()).then(|| (tex.to_owned(), true))
    } else if raw.starts_with('$') && raw.ends_with('$') && raw.len() >= 2 {
        let tex = raw[1..raw.len() - 1].trim();
        (!tex.is_empty()).then(|| (tex.to_owned(), false))
    } else {
        None
    }
}

/** True when the next content byte after a gap already starts with whitespace
 * (allowing a quote marker in between), so no extra separator is needed. */
fn next_is_space(source: &str, at: usize) -> bool {
    let bytes = source.as_bytes();
    let mut cursor = at;
    while cursor < bytes.len() && bytes[cursor] == b'>' {
        cursor += 1;
    }
    cursor < bytes.len() && bytes[cursor].is_ascii_whitespace()
}

fn push_text(out: &mut Vec<Inline>, source: &str, text: &str, start: usize, end: usize) {
    let mut cleaned = String::new();
    // The bytes of the first line break in this gap: a separator space may
    // cover the break itself, but never the container prefix after it.
    let break_end = text.find('\n').map(|at| start + at + 1);
    let mut indentation_only = false;
    let mut line_start = start;
    for (index, segment) in text.split_inclusive('\n').enumerate() {
        // The text may be transformed (an escape has lost its backslash, a
        // soft break is a space), so clean the segment itself, not a re-slice
        // of the source. `line_start` is only for the whitespace lookahead.
        let line = segment
            .strip_suffix('\n')
            .unwrap_or(segment)
            .trim_end_matches('\r');
        // A break is a word separator only when neither side already ends in
        // whitespace: trailing spaces before a newline are the author's own
        // spacing (and a hard break), not another space to add.
        let after_space = cleaned.ends_with(char::is_whitespace);
        let before_space = cleaned.is_empty()
            && out.last().is_some_and(|node| match node {
                Inline::Text { text, .. } => text.ends_with(char::is_whitespace),
                _ => false,
            });
        let next_indented = line.starts_with([' ', '\t']);
        let marked_space = line
            .trim_start_matches([' ', '\t'])
            .strip_prefix('>')
            .is_some_and(|after| after.is_empty() || after.starts_with(char::is_whitespace));
        let next_space = next_is_space(source, line_start);
        if index > 0
            && !after_space
            && !before_space
            && !next_indented
            && !marked_space
            && !next_space
        {
            cleaned.push(' ');
        }
        let spaces = line.len() - line.trim_start_matches(' ').len();
        let (indent, rest) = line.split_at(spaces.min(3));
        if let Some(after) = rest.strip_prefix("> ") {
            cleaned.push_str(indent);
            cleaned.push_str(after);
        } else if rest == ">" {
            cleaned.push_str(indent);
        } else {
            cleaned.push_str(line);
        }
        // Indentation on a continuation line is layout, not several visible
        // spaces; one separating space is enough.
        if index > 0 && next_indented && cleaned.chars().all(|c| c == ' ') {
            indentation_only = true;
        }
        line_start += segment.len();
    }
    // `split_inclusive` has no trailing empty item, but a final line break is
    // still a word separator when nothing follows it in this gap.
    if text.ends_with('\n') {
        let after_space = cleaned.ends_with(char::is_whitespace);
        let before_space = cleaned.is_empty()
            && out.last().is_some_and(|node| match node {
                Inline::Text { text, .. } => text.ends_with(char::is_whitespace),
                _ => false,
            });
        if !after_space && !before_space && !next_is_space(source, end) {
            cleaned.push(' ');
        }
    }
    if cleaned.is_empty() {
        return;
    }
    // One separator is enough, and it ends at the line break, not at the
    // container prefix that follows it.
    let only_space = cleaned == " " || (indentation_only && cleaned.chars().all(|c| c == ' '));
    let (text, end) = if only_space {
        (" ".to_owned(), break_end.unwrap_or(end))
    } else {
        (cleaned, end)
    };
    match out.last_mut() {
        Some(Inline::Text {
            text: last,
            end: last_end,
            ..
        }) if *last_end == start => {
            last.push_str(&text);
            *last_end = end;
        }
        _ => out.push(Inline::Text { text, start, end }),
    }
}

fn table_aligns(units: &UnitReader, range: Range<usize>) -> Vec<Option<String>> {
    let UnitReader { source, tree, .. } = *units;
    // The delimiter row is not a table row in the tree; it is the line after
    // the header row, inside the table's range.
    let header = units
        .within(&range)
        .iter()
        .find(|id| tree.kind(**id) == Kind::TableRow && tree.range(**id).end <= range.end);
    let Some(&header) = header else {
        return Vec::new();
    };
    let after = &source[tree.range(header).end..range.end];
    let Some(delimiter) = after
        .split_once('\n')
        .map(|(_, rest)| rest)
        .and_then(|rest| rest.lines().next())
    else {
        return Vec::new();
    };
    delimiter
        .trim()
        .trim_matches('|')
        .split('|')
        .map(|cell| {
            let cell = cell.trim();
            match (cell.starts_with(':'), cell.ends_with(':')) {
                (true, true) => Some("center".to_owned()),
                (true, false) => Some("left".to_owned()),
                (false, true) => Some("right".to_owned()),
                _ => None,
            }
        })
        .collect()
}

fn table_cells(units: &UnitReader, range: Range<usize>) -> Vec<Vec<Cell>> {
    let UnitReader { source, tree, .. } = *units;
    let mut rows = Vec::new();
    for &id in units.within(&range) {
        if tree.kind(id) != Kind::TableRow || tree.range(id).end > range.end {
            continue;
        }
        let mut cells = Vec::new();
        for cell in tree
            .children(id)
            .filter(|cell| tree.kind(*cell) == Kind::TableCell)
        {
            let cell = tree.range(cell);
            let begin = source[cell.clone()]
                .find(|character: char| !character.is_whitespace())
                .map_or(cell.start, |index| cell.start + index);
            let end = source[cell.clone()]
                .char_indices()
                .rev()
                .find(|(_, character)| !character.is_whitespace())
                .map_or(cell.start, |(index, character)| {
                    cell.start + index + character.len_utf8()
                });
            cells.push(Cell {
                start: begin,
                end: end.max(begin),
                inline: render(units, begin..end.max(begin)),
            });
        }
        rows.push(cells);
    }
    rows
}

#[cfg(test)]
mod unit_tests {
    use super::*;
    use crate::parse;

    #[test]
    fn a_paragraph_keeps_text_and_marks() {
        let source = "A **bold** and `code` and [[Note|label]] and #tag.\n";
        let tree = parse(source);
        let data = unit_data(source, &tree, 0..source.len());
        assert_eq!(data.cells.len(), 0);
        let kinds: Vec<&str> = data
            .inline
            .iter()
            .map(|node| match node {
                Inline::Text { .. } => "text",
                Inline::Strong { .. } => "strong",
                Inline::Code { .. } => "code",
                Inline::Wikilink { .. } => "wikilink",
                Inline::Tag { .. } => "tag",
                _ => "other",
            })
            .collect();
        assert_eq!(
            kinds,
            [
                "text", "strong", "text", "code", "text", "wikilink", "text", "tag", "text"
            ]
        );
    }

    #[test]
    fn an_escaped_backslash_before_an_escaped_bar_in_a_cell_is_one_backslash() {
        for (raw, shown) in [
            (r"a\\\|b", r"a\|b"),
            (r"\\\|", r"\|"),
            (r"a\|\*b", "a|*b"),
            (r"a\\\\\|b", r"a\\|b"),
            (r"x\\\| y", r"x\| y"),
        ] {
            let source = format!("| h |\n| - |\n| {raw} |\n");
            let tree = parse(&source);
            let data = unit_data(&source, &tree, 0..source.len());
            assert_eq!(data.cells[1].len(), 1);
            let text: String = data.cells[1][0]
                .inline
                .iter()
                .map(|node| match node {
                    Inline::Text { text, .. } => text.as_str(),
                    _ => "?",
                })
                .collect();
            assert_eq!(text, shown, "{raw}");
        }
    }

    #[test]
    fn every_inline_node_slices_its_source() {
        let source = "A **bold *and* nested** and `code` with [[Note|label]] and [link](x.md).\n\n| a | `b|c` |\n| --- | --- |\n| d | e |\n";
        let tree = parse(source);
        let data = unit_data(source, &tree, 0..source.len());
        fn walk(source: &str, nodes: &[Inline]) {
            for node in nodes {
                let (start, end) = match node {
                    Inline::Text { start, end, .. }
                    | Inline::Code { start, end, .. }
                    | Inline::Strong { start, end, .. }
                    | Inline::Em { start, end, .. }
                    | Inline::Del { start, end, .. }
                    | Inline::Mark { start, end, .. }
                    | Inline::Link { start, end, .. }
                    | Inline::Wikilink { start, end, .. }
                    | Inline::Embed { start, end, .. }
                    | Inline::Image { start, end, .. }
                    | Inline::Tag { start, end, .. }
                    | Inline::Field { start, end, .. }
                    | Inline::Comment { start, end, .. }
                    | Inline::Footnote { start, end, .. }
                    | Inline::Math { start, end, .. }
                    | Inline::Br { start, end } => (*start, *end),
                };
                assert!(start < end && end <= source.len(), "{node:?}");
                assert!(source.is_char_boundary(start) && source.is_char_boundary(end));
                match node {
                    Inline::Strong { children, .. } => {
                        assert!(source[start..end].starts_with("**"));
                        walk(source, children);
                    }
                    Inline::Em { children, .. } => {
                        assert!(source[start..end].starts_with('*'));
                        walk(source, children);
                    }
                    Inline::Link { children, .. } => walk(source, children),
                    Inline::Code { .. } => assert!(source[start..end].starts_with('`')),
                    Inline::Wikilink { .. } => assert!(source[start..end].starts_with("[[")),
                    Inline::Embed { .. } => assert!(source[start..end].starts_with("![[")),
                    Inline::Image { .. } => assert!(source[start..end].starts_with("![")),
                    _ => {}
                }
            }
        }
        walk(source, &data.inline);
        for row in &data.cells {
            for cell in row {
                walk(source, &cell.inline);
            }
        }
    }

    #[test]
    fn table_cells_are_sliced_per_row() {
        let source = "| a | b \\| c |\n| --- | --- |\n| d | e |\n";
        let tree = parse(source);
        let data = unit_data(source, &tree, 0..source.len());
        // The header and the body row; the delimiter row is alignment, not a row.
        assert_eq!(data.cells.len(), 2);
        assert_eq!(data.aligns, [None, None]);
        assert!(data.cells[0][1].inline.iter().any(|node| matches!(node, Inline::Text { text, .. } if text.contains("b | c") || text.contains("b \\| c"))));
    }

    /// The only inline span of a paragraph that is one span long.
    fn only(source: &str) -> Inline {
        let tree = parse(source);
        let mut spans = unit_data(source, &tree, 0..source.len()).inline;
        assert_eq!(spans.len(), 1, "{source}: {spans:?}");
        spans.remove(0)
    }

    #[test]
    fn embeds_split_target_label_and_size() {
        // (source, target, label, width, height)
        type Case = (
            &'static str,
            &'static str,
            &'static str,
            Option<u32>,
            Option<u32>,
        );
        let cases: [Case; 6] = [
            ("![[x.png]]", "x.png", "x.png", None, None),
            ("![[x.png|300]]", "x.png", "x.png", Some(300), None),
            ("![[x.png|300x200]]", "x.png", "x.png", Some(300), Some(200)),
            ("![[x.png|A cat]]", "x.png", "A cat", None, None),
            (
                "![[Note#Heading]]",
                "Note#Heading",
                "Note#Heading",
                None,
                None,
            ),
            // Zero is not a size, so the part is the label.
            ("![[x.png|0]]", "x.png", "0", None, None),
        ];
        for (source, target, label, width, height) in cases {
            match only(source) {
                Inline::Embed {
                    target: t,
                    label: l,
                    width: w,
                    height: h,
                    start,
                    end,
                } => {
                    assert_eq!(
                        (t.as_str(), l.as_str(), w, h),
                        (target, label, width, height),
                        "{source}"
                    );
                    assert_eq!((start, end), (0, source.len()), "{source}");
                }
                other => panic!("{source}: {other:?}"),
            }
        }
    }

    type Case = (
        &'static str,
        &'static str,
        &'static str,
        Option<u32>,
        Option<u32>,
    );

    /// The three-part rule, applied to the inner text directly. The vendored
    /// parser only matches one `|`, so these never reach a tree today.
    #[test]
    fn embed_parts_with_a_label_and_a_size() {
        let cases: [Case; 4] = [
            ("x.png|A cat|300", "x.png", "A cat", Some(300), None),
            (
                "x.png|A cat|300x200",
                "x.png",
                "A cat",
                Some(300),
                Some(200),
            ),
            ("x.png|A|B|300", "x.png", "A|B", Some(300), None),
            ("x.png|A cat|0", "x.png", "A cat|0", None, None),
        ];
        for (inner, target, label, width, height) in cases {
            let parts = parse_embed(inner);
            assert_eq!(
                (
                    parts.target.as_str(),
                    parts.label.as_str(),
                    parts.width,
                    parts.height
                ),
                (target, label, width, height),
                "{inner}"
            );
        }
        // Sizes above 100000 are not sizes.
        let parts = parse_embed("x.png|100001");
        assert_eq!((parts.label.as_str(), parts.width), ("100001", None));
    }

    #[test]
    fn embed_starts_at_its_bang_and_drops_the_bang_text() {
        let source = "see ![[x.png|300]] now";
        let tree = parse(source);
        let spans = unit_data(source, &tree, 0..source.len()).inline;
        assert_eq!(spans.len(), 3, "{spans:?}");
        assert!(matches!(&spans[0], Inline::Text { text, .. } if text == "see "));
        match &spans[1] {
            Inline::Embed { start, end, .. } => assert_eq!(&source[*start..*end], "![[x.png|300]]"),
            other => panic!("{other:?}"),
        }
        assert!(matches!(&spans[2], Inline::Text { text, .. } if text == " now"));
    }

    #[test]
    fn embed_size_serializes_only_when_present() {
        let with_size = serde_json::to_value(only("![[x.png|300x200]]")).unwrap();
        assert_eq!(with_size["t"], "embed");
        assert_eq!(
            (with_size["width"].clone(), with_size["height"].clone()),
            (300.into(), 200.into())
        );
        let without = serde_json::to_value(only("![[x.png]]")).unwrap();
        assert!(
            without.get("width").is_none() && without.get("height").is_none(),
            "{without}"
        );
    }

    #[test]
    fn markdown_image_keeps_src_as_the_link_gives_it_and_plain_alt() {
        let source = "![alt *text*](img/a%20b.png \"t\")";
        let link = only("[alt](img/a%20b.png \"t\")");
        let Inline::Link { href, .. } = link else {
            panic!("expected a link");
        };
        match only(source) {
            Inline::Image {
                src,
                alt,
                start,
                end,
            } => {
                assert_eq!(src, href);
                assert_eq!(alt, "alt text");
                assert_eq!((start, end), (0, source.len()));
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn markdown_image_without_alt_or_with_remote_src() {
        let source = "![](https://example.com/a.png)";
        match only(source) {
            Inline::Image {
                src,
                alt,
                start,
                end,
            } => {
                assert_eq!(src, "https://example.com/a.png");
                assert_eq!(alt, "");
                assert_eq!(&source[start..end], source);
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn image_inside_a_link_nests_in_its_children() {
        let source = "[![a](b.png)](https://x)";
        match only(source) {
            Inline::Link {
                href,
                children,
                start,
                end,
            } => {
                assert_eq!(href, "https://x");
                assert_eq!((start, end), (0, source.len()));
                match children.as_slice() {
                    [
                        Inline::Image {
                            src,
                            alt,
                            start,
                            end,
                        },
                    ] => {
                        assert_eq!((src.as_str(), alt.as_str()), ("b.png", "a"));
                        assert_eq!(&source[*start..*end], "![a](b.png)");
                    }
                    other => panic!("{other:?}"),
                }
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_soft_break_between_words_becomes_a_space() {
        // A line break inside one paragraph is a word separator in the
        // preview, not a glue for the words on either side.
        let source = "You can edit or\ndelete.";
        let tree = parse(source);
        let data = unit_data(source, &tree, 0..source.len());
        let text: String = data
            .inline
            .iter()
            .map(|node| match node {
                Inline::Text { text, .. } | Inline::Code { text, .. } => text.as_str(),
                _ => "",
            })
            .collect();
        assert_eq!(text, "You can edit or delete.", "{:?}", data.inline);
    }

    #[test]
    fn a_comma_before_a_soft_break_keeps_its_space() {
        let source = "New objects start from the templates in `Templates/`: Note, Person,\nProject, Meeting, Book, Idea, and Task.";
        let tree = parse(source);
        let data = unit_data(source, &tree, 0..source.len());
        let text: String = data
            .inline
            .iter()
            .map(|node| match node {
                Inline::Text { text, .. } | Inline::Code { text, .. } => text.as_str(),
                _ => "",
            })
            .collect();
        assert_eq!(
            text,
            "New objects start from the templates in Templates/: Note, Person, Project, Meeting, Book, Idea, and Task.",
            "{:?}",
            data.inline
        );
    }

    #[test]
    fn soft_break_spans_never_cover_container_prefixes() {
        // A break between words adds a space. That space may cover the line
        // ending, but never the '>' or indentation that starts the next line;
        // an edit to the space must not rewrite a container marker.
        for (source, expected) in [
            ("> quoted\n> more", "quoted more"),
            ("- item\n  continued", "- item continued"),
            ("- item\ncontinued", "- item continued"),
        ] {
            let tree = parse(source);
            let data = unit_data(source, &tree, 0..source.len());
            let mut shown = String::new();
            let mut spans = Vec::new();
            for node in &data.inline {
                match node {
                    Inline::Text { text, start, end } | Inline::Code { text, start, end } => {
                        shown.push_str(text);
                        spans.push((*start, *end));
                    }
                    other => panic!("unexpected inline node: {other:?}"),
                }
            }
            assert_eq!(shown, expected, "{source:?}");

            let bytes = source.as_bytes();
            let quote_markers: Vec<usize> = bytes
                .iter()
                .enumerate()
                .filter_map(|(at, byte)| (*byte == b'>').then_some(at))
                .collect();
            let mut indent = Vec::new();
            for (at, byte) in bytes.iter().enumerate() {
                if *byte == b'\n' {
                    indent.extend(
                        bytes[at + 1..]
                            .iter()
                            .take_while(|next| **next == b' ')
                            .enumerate()
                            .map(|(offset, _)| at + 1 + offset),
                    );
                }
            }
            for (start, end) in spans {
                for marker in quote_markers.iter().chain(indent.iter()) {
                    assert!(
                        start >= *marker || end <= *marker,
                        "{source:?}: span {start}..{end} covers container byte {marker}",
                    );
                }
            }
        }
    }

    #[test]
    fn footnote_reference_and_inline_math_emit_display_variants() {
        let source = "See ref[^1] and math $x^2$ here.\n\n[^1]: The note text.\n";
        let tree = parse(source);
        let data = unit_data(source, &tree, 0..source.len());
        let footnote = data
            .inline
            .iter()
            .find_map(|node| match node {
                Inline::Footnote {
                    id,
                    label,
                    start,
                    end,
                } => Some((id.clone(), label.clone(), *start, *end)),
                _ => None,
            })
            .expect("a footnote variant for [^1]");
        assert_eq!((footnote.0.as_str(), footnote.1.as_str()), ("1", "1"));
        assert_eq!(&source[footnote.2..footnote.3], "[^1]");
        let math = data
            .inline
            .iter()
            .find_map(|node| match node {
                Inline::Math {
                    tex,
                    display,
                    start,
                    end,
                } => Some((tex.clone(), *display, *start, *end)),
                _ => None,
            })
            .expect("a math variant for $x^2$");
        assert_eq!((math.0.as_str(), math.1), ("x^2", false));
        assert_eq!(&source[math.2..math.3], "$x^2$");
        assert_eq!(
            serde_json::to_value(Inline::Footnote {
                id: "1".to_owned(),
                label: "1".to_owned(),
                start: 0,
                end: 4,
            })
            .unwrap(),
            serde_json::json!({"t": "footnote", "id": "1", "label": "1", "start": 0, "end": 4}),
        );
        assert_eq!(
            serde_json::to_value(Inline::Math {
                tex: "x^2".to_owned(),
                display: false,
                start: 0,
                end: 5,
            })
            .unwrap(),
            serde_json::json!({"t": "math", "tex": "x^2", "display": false, "start": 0, "end": 5}),
        );
    }

    #[test]
    fn plain_wikilink_is_still_a_wikilink() {
        match only("[[Note]]") {
            Inline::Wikilink {
                target,
                label,
                start,
                end,
            } => {
                assert_eq!((target.as_str(), label.as_str()), ("Note", "Note"));
                assert_eq!((start, end), (0, 8));
            }
            other => panic!("{other:?}"),
        }
    }
}
