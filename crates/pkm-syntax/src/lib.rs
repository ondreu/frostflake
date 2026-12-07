//! Byte-preserving syntax for Markdown notes.
use std::ops::Range;

use comrak::nodes::{AstNode, NodeValue, Sourcepos};
use comrak::{Arena, Options, parse_document};
use serde::Serialize;

mod comments;
mod frontmatter;
mod projection;
mod references;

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

#[derive(Debug, Serialize)]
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
    let mut input = std::borrow::Cow::Borrowed(source);
    if let Some(range) = &frontmatter {
        let mut masked = source.as_bytes().to_vec();
        for byte in &mut masked[range.clone()] {
            if !matches!(*byte, b'\r' | b'\n') {
                *byte = b' ';
            }
        }
        input = String::from_utf8(masked)
            .expect("mask replaces complete characters")
            .into();
    }

    let repaired = if dialect == Dialect::Note && input.contains("%%") {
        comments::repair(&input, &options)
    } else {
        None
    };
    let input = repaired.as_deref().unwrap_or(&input);
    let arena = Arena::new();
    let root = parse_document(&arena, input, &options);
    let tree = projection::project(
        source,
        input,
        root,
        frontmatter,
        dialect,
        max_depth,
        max_nodes,
    );
    (tree, visit(root, &options))
}
