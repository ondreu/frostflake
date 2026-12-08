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
    Text { text: String },
    Code { text: String },
    Strong { children: Vec<Inline> },
    Em { children: Vec<Inline> },
    Del { children: Vec<Inline> },
    Mark { children: Vec<Inline> },
    Link { href: String, children: Vec<Inline> },
    Wikilink { target: String, label: String },
    Tag { tag: String },
    Field { key: String, value: String },
    Comment { text: String },
    Br,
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

/// The inline spans and table cells of `range`.
pub fn unit_data(source: &str, tree: &Tree, range: Range<usize>) -> UnitData {
    let inline = render(source, tree, range.clone());
    let cells = table_cells(source, tree, range.clone());
    let aligns = table_aligns(source, tree, range);
    UnitData {
        inline,
        cells,
        aligns,
    }
}

fn render(source: &str, tree: &Tree, range: Range<usize>) -> Vec<Inline> {
    let mut spans: Vec<(usize, usize, NodeId)> = tree
        .nodes()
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
            push_text(&mut out, &source[at..start]);
        }
        render_node(source, tree, id, &mut out);
        at = end;
    }
    if at < range.end {
        push_text(&mut out, &source[at..range.end]);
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
            | Kind::Wikilink
            | Kind::Embed
            | Kind::Tag
            | Kind::InlineField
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
    match tree.kind(id) {
        Kind::Text => push_text(out, raw),
        Kind::Escape => push_text(out, raw.strip_prefix('\\').unwrap_or(raw)),
        Kind::Entity => push_text(out, raw),
        Kind::SoftBreak => push_text(out, " "),
        Kind::HardBreak => out.push(Inline::Br),
        Kind::CodeSpan => {
            let ticks = raw.chars().take_while(|c| *c == '`').count();
            let text = &raw[ticks..raw.len().saturating_sub(ticks)];
            out.push(Inline::Code {
                text: text.replace('\n', " "),
            });
        }
        Kind::Emphasis => out.push(Inline::Em {
            children: children(source, tree, id),
        }),
        Kind::Strong => out.push(Inline::Strong {
            children: children(source, tree, id),
        }),
        Kind::Strikethrough => out.push(Inline::Del {
            children: children(source, tree, id),
        }),
        Kind::Highlight => out.push(Inline::Mark {
            children: children(source, tree, id),
        }),
        Kind::Link => out.push(Inline::Link {
            href: tree.detail(id).unwrap_or_default().to_owned(),
            children: children(source, tree, id),
        }),
        Kind::Wikilink | Kind::Embed => {
            if tree.kind(id) == Kind::Embed {
                push_text(out, "!");
            }
            let inner = raw
                .strip_prefix("![[")
                .or_else(|| raw.strip_prefix("[["))
                .and_then(|inner| inner.strip_suffix("]]"))
                .unwrap_or(raw);
            let (target, label) = match inner.split_once('|') {
                Some((target, label)) => (target.trim(), label.trim()),
                None => (inner.trim(), inner.trim()),
            };
            out.push(Inline::Wikilink {
                target: target.to_owned(),
                label: label.to_owned(),
            });
        }
        Kind::Tag => out.push(Inline::Tag {
            tag: raw.trim_start_matches('#').to_owned(),
        }),
        Kind::InlineField => {
            let inner = raw
                .trim_start_matches(['[', '('])
                .trim_end_matches([']', ')']);
            let (key, value) = inner.split_once("::").unwrap_or((inner, ""));
            out.push(Inline::Field {
                key: key.trim().to_owned(),
                value: value.trim().to_owned(),
            });
        }
        Kind::Comment => out.push(Inline::Comment {
            text: raw
                .strip_prefix("%%")
                .and_then(|raw| raw.strip_suffix("%%"))
                .unwrap_or(raw)
                .trim()
                .to_owned(),
        }),
        Kind::InlineMath | Kind::HtmlInline => push_text(out, raw),
        _ => push_text(out, raw),
    }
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
            push_text(&mut out, &source[at..start]);
        }
        render_node(source, tree, child, &mut out);
        at = end;
    }
    if at < range.end {
        push_text(&mut out, &source[at..range.end]);
    }
    out
}

fn push_text(out: &mut Vec<Inline>, text: &str) {
    let mut cleaned = String::new();
    for (index, line) in text.replace("\r\n", "\n").split('\n').enumerate() {
        let line = line.trim_end_matches('\r');
        if index > 0 && !cleaned.is_empty() {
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
    }
    let text = cleaned;
    if text.is_empty() {
        return;
    }
    match out.last_mut() {
        Some(Inline::Text { text: last }) => last.push_str(&text),
        _ => out.push(Inline::Text { text }),
    }
}

fn table_aligns(source: &str, tree: &Tree, range: Range<usize>) -> Vec<Option<String>> {
    // The delimiter row is not a table row in the tree; it is the line after
    // the header row, inside the table's range.
    let header = tree
        .nodes()
        .filter(|id| {
            tree.kind(*id) == Kind::TableRow
                && tree.range(*id).start >= range.start
                && tree.range(*id).end <= range.end
        })
        .min_by_key(|id| tree.range(*id).start);
    let Some(header) = header else {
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

fn table_cells(source: &str, tree: &Tree, range: Range<usize>) -> Vec<Vec<Cell>> {
    let mut rows = Vec::new();
    for id in tree.nodes() {
        let row = tree.range(id);
        if tree.kind(id) != Kind::TableRow || row.start < range.start || row.end > range.end {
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
                .rfind(|character: char| !character.is_whitespace())
                .map_or(cell.start, |index| cell.start + index + 1);
            cells.push(Cell {
                start: begin,
                end: end.max(begin),
                inline: render(source, tree, begin..end.max(begin)),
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
    fn table_cells_are_sliced_per_row() {
        let source = "| a | b \\| c |\n| --- | --- |\n| d | e |\n";
        let tree = parse(source);
        let data = unit_data(source, &tree, 0..source.len());
        // The header and the body row; the delimiter row is alignment, not a row.
        assert_eq!(data.cells.len(), 2);
        assert_eq!(data.aligns, [None, None]);
        assert!(data.cells[0][1].inline.iter().any(|node| matches!(node, Inline::Text { text } if text.contains("b | c") || text.contains("b \\| c"))));
    }
}
