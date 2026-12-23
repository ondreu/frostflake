//! Byte-preserving syntax for Markdown notes.
use std::ops::Range;

use comrak::nodes::{AstNode, NodeValue, Sourcepos};
use comrak::{Arena, Options, parse_document};
use serde::Serialize;

mod frontmatter;
mod projection;
mod references;

/// Consumer queries over a parsed tree.
pub mod query;

/// A cached parse per note revision.
pub mod parsed;

/// Range-scoped preview data: inline spans and table cells of one unit.
pub mod unit;

/// UTF-16 editor offsets and UTF-8 byte offsets.
pub mod offset;

/// Frontmatter block and top-level entry splitting by byte range.
pub mod front;

pub mod reparse;

pub use front::instant;
pub use parsed::{Parsed, SyntaxCache};

pub const SYNTAX_TREE_VERSION: u32 = 1;
pub const MAX_DEPTH: usize = 128;
pub const MAX_NODES: usize = 1_000_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Dialect {
    CommonMark,
    Gfm,
    Note,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub enum Kind {
    Document,
    Unknown,
    Bom,
    Frontmatter,
    FrontmatterEntry,
    FrontmatterKey,
    FrontmatterValue,
    FrontmatterComment,
    Heading,
    Paragraph,
    List,
    ListItem,
    TaskMarker,
    Quote,
    Callout,
    CalloutTitle,
    Table,
    TableRow,
    TableCell,
    TableDelimiter,
    Fence,
    FenceInfo,
    IndentedCode,
    HtmlBlock,
    HtmlInline,
    MathBlock,
    InlineMath,
    Comment,
    FootnoteDefinition,
    FootnoteReference,
    ReferenceDefinition,
    ThematicBreak,
    CodeSpan,
    Emphasis,
    Strong,
    Strikethrough,
    Highlight,
    Link,
    LinkTail,
    Image,
    Wikilink,
    Embed,
    BlockId,
    InlineField,
    Tag,
    SoftBreak,
    HardBreak,
    Text,
    Marker,
    Whitespace,
    LineEnding,
    Escape,
    Entity,
    Content,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub struct NodeId(pub u32);

#[derive(Clone, Debug, Serialize)]
struct Node {
    kind: Kind,
    start: u32,
    end: u32,
    parent: Option<NodeId>,
    #[serde(skip)]
    subtree_end: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}

#[derive(Debug)]
pub struct Tree {
    nodes: Vec<Node>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TooLarge;

impl Tree {
    pub fn root(&self) -> NodeId {
        NodeId(0)
    }

    pub fn kind(&self, id: NodeId) -> Kind {
        self.nodes[id.0 as usize].kind
    }

    pub fn range(&self, id: NodeId) -> Range<usize> {
        let node = &self.nodes[id.0 as usize];
        node.start as usize..node.end as usize
    }

    pub fn parent(&self, id: NodeId) -> Option<NodeId> {
        self.nodes[id.0 as usize].parent
    }

    pub fn detail(&self, id: NodeId) -> Option<&str> {
        self.nodes[id.0 as usize].detail.as_deref()
    }

    /// Replaces the top-level blocks covering `window` with the fragment's
    /// blocks, remapping their parent ids. Node ids outside the window are
    /// preserved; ids inside it are new.
    pub(crate) fn splice(&self, fragment: &Tree, window: &Range<usize>, tail_shift: isize) -> Tree {
        let mut first = None;
        let mut after = self.nodes.len();
        for id in self.children(self.root()) {
            let range = self.range(id);
            if range.start >= window.start && range.end <= window.end {
                first.get_or_insert(id.0 as usize);
            } else if range.end > window.end {
                after = id.0 as usize;
                break;
            }
        }
        let start = first.expect("the window must start at a top-level block");
        let fragment_start = fragment
            .children(fragment.root())
            .next()
            .map_or(fragment.nodes.len(), |id| id.0 as usize);
        let fragment_end = fragment.nodes.len();
        let count = fragment_end - fragment_start;
        let delta = count as isize - (after - start) as isize;
        let new_len = self.nodes.len() - (after - start) + count;

        let mut nodes = self.nodes[..start].to_vec();
        for node in &mut nodes {
            if node.kind == Kind::Document {
                node.subtree_end = new_len as u32;
            }
        }
        for node in &fragment.nodes[fragment_start..fragment_end] {
            let mut node = node.clone();
            node.parent = node.parent.map(|parent| {
                if parent.0 == 0 {
                    NodeId(0)
                } else {
                    NodeId((start + (parent.0 as usize - fragment_start)) as u32)
                }
            });
            node.subtree_end = if node.subtree_end as usize == fragment_end {
                (start + count) as u32
            } else {
                (start + (node.subtree_end as usize - fragment_start)) as u32
            };
            nodes.push(node);
        }
        for node in &self.nodes[after..] {
            let mut node = node.clone();
            node.start = (node.start as isize + tail_shift) as u32;
            node.end = (node.end as isize + tail_shift) as u32;
            node.subtree_end = (node.subtree_end as isize + delta) as u32;
            node.parent = node.parent.map(|parent| {
                let parent = parent.0 as usize;
                if parent < start {
                    NodeId(parent as u32)
                } else {
                    NodeId((parent as isize + delta) as u32)
                }
            });
            nodes.push(node);
        }
        Tree { nodes }
    }

    /// A copy with every node's range moved through an edit. Nodes before
    /// the edit are kept, nodes after it move by `shift`, and a node that
    /// spans the edit keeps its start and moves its end. Nodes wholly inside
    /// the edit are replaced by the window's fragment.
    pub(crate) fn with_edit(&self, edit: Range<usize>, shift: isize) -> Tree {
        let mut nodes = self.nodes.clone();
        if shift != 0 {
            for node in &mut nodes {
                let start = node.start as usize;
                let end = node.end as usize;
                if end <= edit.start {
                    continue;
                }
                if start >= edit.end {
                    node.start = (start as isize + shift) as u32;
                    node.end = (end as isize + shift) as u32;
                } else if end > edit.end {
                    node.end = (end as isize + shift) as u32;
                }
            }
        }
        Tree { nodes }
    }

    /// Adds `offset` to every node's byte range; used when a fragment parsed
    /// from a slice is placed back into the whole document.
    pub(crate) fn shift_ranges(&mut self, offset: usize) {
        if offset == 0 {
            return;
        }
        for node in &mut self.nodes {
            node.start += offset as u32;
            node.end += offset as u32;
        }
    }

    pub fn nodes(&self) -> impl Iterator<Item = NodeId> + '_ {
        (0..self.nodes.len() as u32).map(NodeId)
    }

    pub fn children(&self, id: NodeId) -> impl Iterator<Item = NodeId> + '_ {
        let mut next = id.0 + 1;
        let end = self.nodes[id.0 as usize].subtree_end;
        std::iter::from_fn(move || {
            if next >= end {
                return None;
            }
            let child = NodeId(next);
            next = self.nodes[next as usize].subtree_end;
            Some(child)
        })
    }

    pub fn tokens(&self) -> impl Iterator<Item = NodeId> + '_ {
        self.nodes().filter(|id| {
            self.nodes[id.0 as usize].subtree_end == id.0 + 1 && !self.range(*id).is_empty()
        })
    }

    pub fn path_at(&self, offset: usize) -> Vec<NodeId> {
        let mut path = Vec::new();
        let mut current = self.root();
        while self.range(current).contains(&offset) {
            path.push(current);
            let Some(child) = self
                .children(current)
                .find(|id| self.range(*id).contains(&offset))
            else {
                break;
            };
            current = child;
        }
        path.reverse();
        path
    }

    pub fn frontmatter(&self) -> Option<NodeId> {
        self.children(self.root())
            .find(|id| self.kind(*id) == Kind::Frontmatter)
    }

    pub fn to_json(&self, range: Range<usize>, max_bytes: usize) -> Result<String, TooLarge> {
        struct Bounded {
            bytes: Vec<u8>,
            limit: usize,
        }
        impl std::io::Write for Bounded {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                if bytes.len() > self.limit - self.bytes.len() {
                    return Err(std::io::ErrorKind::FileTooLarge.into());
                }
                self.bytes.extend_from_slice(bytes);
                Ok(bytes.len())
            }

            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }

        use std::io::Write as _;
        let mut result = Bounded {
            bytes: Vec::new(),
            limit: max_bytes,
        };
        write!(result, "{{\"version\":{SYNTAX_TREE_VERSION},\"nodes\":[").map_err(|_| TooLarge)?;
        let mut separator = "";
        for (index, node) in self.nodes.iter().enumerate() {
            if index != 0 && (range.start >= node.end as usize || range.end <= node.start as usize)
            {
                continue;
            }
            write!(result, "{separator}{{\"id\":{index},\"node\":").map_err(|_| TooLarge)?;
            serde_json::to_writer(&mut result, node).map_err(|_| TooLarge)?;
            write!(result, "}}").map_err(|_| TooLarge)?;
            separator = ",";
        }
        write!(result, "]}}").map_err(|_| TooLarge)?;
        String::from_utf8(result.bytes).map_err(|_| TooLarge)
    }
}

pub fn parse(source: &str) -> Tree {
    parse_with(source, Dialect::Note)
}

/// Parses only `range` of `source`, with absolute byte ranges. The range
/// must lie on UTF-8 boundaries and start at a block boundary; the caller
/// (the windowed reparse) guarantees both.
pub fn parse_range(source: &str, range: Range<usize>) -> Tree {
    assert!(
        source.is_char_boundary(range.start) && source.is_char_boundary(range.end),
        "parse_range needs UTF-8 boundaries"
    );
    assert!(range.start <= range.end && range.end <= source.len());
    let mut tree = build(
        &source[range.clone()],
        Dialect::Note,
        MAX_DEPTH,
        MAX_NODES,
        |_, _| (),
    )
    .0;
    tree.shift_ranges(range.start);
    tree
}

pub fn parse_with(source: &str, dialect: Dialect) -> Tree {
    build(source, dialect, MAX_DEPTH, MAX_NODES, |_, _| ()).0
}

#[cfg(feature = "test-support")]
pub fn parse_with_limits(
    source: &str,
    dialect: Dialect,
    max_depth: usize,
    max_nodes: usize,
) -> Tree {
    build(source, dialect, max_depth, max_nodes, |_, _| ()).0
}

#[cfg(feature = "test-support")]
pub use comrak;

#[cfg(feature = "test-support")]
pub fn parse_with_ast<T>(
    source: &str,
    dialect: Dialect,
    visit: impl for<'a> FnOnce(&'a AstNode<'a>, &Options<'_>) -> T,
) -> (Tree, T) {
    build(source, dialect, MAX_DEPTH, MAX_NODES, visit)
}

fn options(dialect: Dialect) -> Options<'static> {
    let mut options = Options::default();
    options.render.r#unsafe = true;
    if dialect != Dialect::CommonMark {
        options.extension.table = true;
        options.extension.tasklist = true;
        options.extension.strikethrough = true;
        options.render.gfm_quirks = true;
    }
    if dialect == Dialect::Note {
        options.extension.ofm_comments = true;
        options.extension.ofm_callouts = true;
        options.extension.ofm_block_ids = true;
        options.extension.math_dollars = true;
        options.extension.math_dollars_block = true;
        options.extension.wikilinks_title_after_pipe = true;
        options.extension.highlight = true;
        options.extension.footnotes = true;
        options.parse.leave_footnote_definitions = true;
        options.parse.relaxed_tasklist_matching = true;
        options.parse.tasklist_status_only = true;
        options.parse.escaped_char_spans = true;
    }
    options
}

fn build<T>(
    source: &str,
    dialect: Dialect,
    max_depth: usize,
    max_nodes: usize,
    visit: impl for<'a> FnOnce(&'a AstNode<'a>, &Options<'_>) -> T,
) -> (Tree, T) {
    let options = options(dialect);
    let frontmatter = (dialect == Dialect::Note)
        .then(|| frontmatter::range(source))
        .flatten();
    let input_start = frontmatter.as_ref().map_or(0, |range| range.end);
    let arena = Arena::new();
    let root = parse_document(&arena, &source[input_start..], &options);
    let tree = projection::project(
        source,
        input_start,
        root,
        frontmatter,
        dialect,
        max_depth,
        max_nodes,
    );
    (tree, visit(root, &options))
}

#[cfg(test)]
mod range_tests {
    use super::*;

    #[test]
    fn parse_range_whole_document_matches_parse() {
        let source = "| a | b |\n| --- | :-: |\n| 1 | `x|y` |\n\n# Heading\n\n";
        let whole = parse(source).to_json(0..source.len(), usize::MAX).unwrap();
        let ranged = parse_range(source, 0..source.len())
            .to_json(0..source.len(), usize::MAX)
            .unwrap();
        assert_eq!(ranged, whole);
    }

    fn kinds_at(source: &str) -> Vec<(Kind, std::ops::Range<usize>)> {
        let tree = parse(source);
        tree.nodes()
            .map(|id| (tree.kind(id), tree.range(id)))
            .collect()
    }

    #[test]
    fn a_math_block_opening_mid_line_starts_at_the_dollars() {
        let found = kinds_at("text $$\na\n$$\n");
        assert!(found.contains(&(Kind::Paragraph, 0..5)), "{found:?}");
        assert!(found.contains(&(Kind::MathBlock, 5..12)), "{found:?}");
    }

    #[test]
    fn a_math_block_opening_mid_line_ends_the_open_paragraph() {
        let found = kinds_at("Para one\nmore $$\na\n$$\n");
        assert!(
            found.contains(&(Kind::Paragraph, 0..14)),
            "the paragraph must end before the opener: {found:?}"
        );
        assert!(found.contains(&(Kind::MathBlock, 14..21)), "{found:?}");
    }

    #[test]
    fn a_mid_line_dollars_pair_without_a_later_fence_stays_prose() {
        let found = kinds_at("text $$\na\n");
        assert!(
            !found.iter().any(|(kind, _)| *kind == Kind::MathBlock),
            "{found:?}"
        );
        assert!(found.contains(&(Kind::Paragraph, 0..9)), "{found:?}");
    }
}
