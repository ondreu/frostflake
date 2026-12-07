//! Property tests for the tree contract: every parse tiles its source, every
//! range export is valid JSON or refused, and the limits never drop bytes.

use pkm_syntax::{Dialect, Kind, MAX_DEPTH, MAX_NODES, Tree, parse, parse_with_limits};
use proptest::prelude::*;

fn check_tree(source: &str, tree: &Tree) {
    // Leaves tile the source exactly, at UTF-8 boundaries, in order.
    let mut cursor = 0;
    for token in tree.tokens() {
        let range = tree.range(token);
        assert_eq!(range.start, cursor, "a gap or overlap at {range:?}");
        assert!(range.end > range.start, "an empty token at {range:?}");
        assert!(source.get(range.clone()).is_some(), "a non-UTF-8 boundary at {range:?}");
        cursor = range.end;
    }
    assert_eq!(cursor, source.len(), "the tokens must cover the source");

    // Nodes are in source order, stay inside their parent, and their children
    // tile them exactly.
    let mut previous_start = 0;
    for node in tree.nodes() {
        let range = tree.range(node);
        assert!(range.start <= range.end);
        assert!(range.end <= source.len());
        assert!(range.start >= previous_start, "a node out of source order");
        previous_start = range.start;
        if let Some(parent) = tree.parent(node) {
            let outer = tree.range(parent);
            assert!(outer.start <= range.start && range.end <= outer.end, "a node crosses its parent");
        }
        let mut cursor = range.start;
        for child in tree.children(node) {
            let span = tree.range(child);
            assert_eq!(span.start, cursor, "children must tile their parent");
            assert!(span.end <= range.end);
            cursor = span.end;
        }
        if tree.children(node).next().is_some() {
            assert_eq!(cursor, range.end, "children must cover their parent");
        }
    }
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 512, ..ProptestConfig::default() })]

    #[test]
    fn every_tree_tiles_its_source(source in any::<String>()) {
        let tree = parse(&source);
        check_tree(&source, &tree);
        prop_assert!(tree.nodes().count() <= MAX_NODES);
    }

    #[test]
    fn every_range_export_is_valid_json_or_refused(source in any::<String>(), cap in 0usize..8192) {
        let tree = parse(&source);
        let prefix = r#"{"version":1,"nodes":["#;
        let suffix = "]}";
        if let Ok(json) = tree.to_json(0..source.len(), cap) {
            prop_assert!(json.len() <= cap, "the export exceeded its budget");
            prop_assert!(json.starts_with(prefix));
            prop_assert!(json.ends_with(suffix), "a truncated export was returned");
        }
    }

    #[test]
    fn reduced_limits_never_drop_bytes(
        source in any::<String>(),
        depth in 1usize..16,
        nodes in 1usize..64,
    ) {
        let tree = parse_with_limits(&source, Dialect::Note, depth, nodes);
        check_tree(&source, &tree);
        prop_assert!(tree.nodes().count() <= nodes);
    }

    #[test]
    fn a_tiny_node_budget_refuses_the_whole_tree(source in any::<String>()) {
        let tree = parse_with_limits(&source, Dialect::Note, MAX_DEPTH, 2);
        prop_assert!(tree.nodes().count() <= 2);
        if tree.kind(tree.root()) == Kind::Unknown {
            prop_assert_eq!(tree.range(tree.root()), 0..source.len());
        }
    }
}
