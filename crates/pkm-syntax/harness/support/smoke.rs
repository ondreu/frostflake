use pkm_syntax_harness::{Candidate, Dialect, Snapshot};
use std::ops::Range;

/// Synthetic partitioner for exercising the harness while a parser is selected.
pub struct FixtureAdapter;

impl Candidate for FixtureAdapter {
    type Tree = Vec<Range<usize>>;

    fn parse(&self, source: &str, _: Dialect) -> Self::Tree {
        source
            .char_indices()
            .map(|(start, ch)| start..start + ch.len_utf8())
            .collect()
    }

    fn snapshot(&self, tree: &Self::Tree) -> Snapshot {
        Snapshot {
            leaves: tree.clone(),
            ..Snapshot::default()
        }
    }

    fn render_html(&self, _: &str, _: &Self::Tree, _: Dialect) -> String {
        "<p>Example</p>\n".to_owned()
    }
}
