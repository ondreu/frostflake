//! Markdown parse + syntax-tree round-trip: the leaf tokens of the
//! tree must tile the source exactly (concatenating their byte
//! ranges reproduces the input), node ranges must be valid,
//! ordered, and nested inside their parents, and the JSON export
//! must fit its byte budget or refuse -- never truncate. Input is
//! arbitrary bytes; non-UTF-8 is refused before parsing, as every
//! host refuses it.
#![no_main]
use libfuzzer_sys::fuzz_target;
use pkm_syntax::{Dialect, parse_with};

fuzz_target!(|data: &[u8]| {
    if data.is_empty() || data.len() > (1 << 16) {
        return;
    }
    let Ok(source) = std::str::from_utf8(data) else {
        return;
    };
    for dialect in [Dialect::Note, Dialect::Gfm, Dialect::CommonMark] {
        let tree = parse_with(source, dialect);
        // Round-trip: leaf token ranges tile the source byte for byte.
        let mut rebuilt = String::with_capacity(source.len());
        let mut cursor = 0usize;
        for token in tree.tokens() {
            let range = tree.range(token);
            assert_eq!(range.start, cursor, "token gap or overlap in {source:?}");
            assert!(!range.is_empty(), "empty token in {source:?}");
            rebuilt.push_str(&source[range.clone()]);
            cursor = range.end;
        }
        assert_eq!(cursor, source.len(), "tokens did not cover the source");
        assert_eq!(rebuilt, source, "round-trip changed the bytes");
        // Every node range is valid UTF-8 and stays inside its parent.
        assert_eq!(tree.range(tree.root()), 0..source.len());
        let mut previous_start = 0usize;
        for id in tree.nodes() {
            let range = tree.range(id);
            assert!(
                range.start >= previous_start && source.get(range.clone()).is_some(),
                "node {id:?} out of order or invalid in {source:?}"
            );
            if let Some(parent) = tree.parent(id) {
                let parent_range = tree.range(parent);
                assert!(
                    parent_range.start <= range.start && range.end <= parent_range.end,
                    "node {id:?} crosses parent in {source:?}"
                );
            }
            previous_start = range.start;
        }
        // The JSON export is bounded or refused, never truncated.
        match tree.to_json(0..source.len(), 4096) {
            Ok(json) => {
                assert!(json.len() <= 4096, "JSON export exceeded its budget");
                assert!(
                    json.starts_with("{\"version\":1,\"nodes\":["),
                    "bad JSON prefix"
                );
                assert!(json.ends_with("]}"), "truncated JSON export");
            }
            Err(_) => {}
        }
    }
});
