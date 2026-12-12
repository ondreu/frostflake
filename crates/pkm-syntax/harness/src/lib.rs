use std::ops::Range;

pub mod comrak;
pub mod fixtures;
pub mod generated;
pub mod spec;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Dialect {
    CommonMark,
    Gfm,
    Note,
}

#[derive(Clone, Debug)]
pub struct Node {
    pub kind: String,
    pub range: Range<usize>,
    /// Index in the syntax snapshot, in source/preorder order.
    pub parent: Option<usize>,
    /// Decoded value where useful, for example a resolved link destination.
    pub detail: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct Snapshot {
    /// Nonempty UTF-8 byte ranges of leaves in traversal order.
    pub leaves: Vec<Range<usize>>,
    pub nodes: Vec<Node>,
}

pub trait Candidate {
    type Tree;

    fn parse(&self, source: &str, dialect: Dialect) -> Self::Tree;
    fn parse_for_html(&self, source: &str, dialect: Dialect) -> Self::Tree {
        self.parse(source, dialect)
    }
    fn snapshot(&self, tree: &Self::Tree) -> Snapshot;
    /// Test-only HTML from the returned tree.
    fn render_html(&self, source: &str, tree: &Self::Tree, dialect: Dialect) -> String;
}

pub fn check_ranges(source: &str, snapshot: &Snapshot) -> Result<(), String> {
    let mut cursor = 0;
    for (index, range) in snapshot.leaves.iter().enumerate() {
        if range.start != cursor || range.is_empty() || source.get(range.clone()).is_none() {
            return Err(format!(
                "leaf {index}: expected a nonempty UTF-8 range at {cursor}, got {range:?}"
            ));
        }
        cursor = range.end;
    }
    if cursor != source.len() {
        return Err(format!(
            "leaves ended at {cursor}, expected {}",
            source.len()
        ));
    }

    let mut previous_start = 0;
    for (index, node) in snapshot.nodes.iter().enumerate() {
        if node.range.start < previous_start || source.get(node.range.clone()).is_none() {
            return Err(format!(
                "node {index}: invalid or out-of-order range {:?}",
                node.range
            ));
        }
        if let Some(parent) = node.parent {
            if parent >= index {
                return Err(format!(
                    "node {index}: parent {parent} must precede its child"
                ));
            }
            let parent_range = &snapshot.nodes[parent].range;
            if parent_range.start > node.range.start || node.range.end > parent_range.end {
                return Err(format!(
                    "node {index}: {:?} crosses parent {parent_range:?}",
                    node.range
                ));
            }
        }
        previous_start = node.range.start;
    }
    Ok(())
}

/// Lets parser panics propagate to the fuzz engine. The parser accepts UTF-8.
pub fn fuzz_input<C: Candidate>(candidate: &C, bytes: &[u8]) {
    if let Ok(source) = std::str::from_utf8(bytes) {
        for dialect in [Dialect::Note, Dialect::CommonMark, Dialect::Gfm] {
            let tree = candidate.parse(source, dialect);
            check_ranges(source, &candidate.snapshot(&tree))
                .unwrap_or_else(|error| panic!("{dialect:?}: {error}"));
        }
    }
}
