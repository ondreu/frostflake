//! Properties every consumer query must hold on arbitrary input: all ranges
//! are slices of the source (so on UTF-8 boundaries and inside it), and the
//! prose spans are sorted, disjoint, and merged.

use proptest::prelude::*;
use pkm_syntax::{parse, query};

fn source_strategy() -> impl Strategy<Value = String> {
    proptest::collection::vec(any::<char>(), 0..160)
        .prop_map(|characters| characters.into_iter().collect())
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 256, ..ProptestConfig::default() })]

    #[test]
    fn every_query_range_is_a_utf8_slice(source in source_strategy()) {
        let tree = parse(&source);
        for link in query::links(&source, &tree) {
            prop_assert!(source.get(link.range.clone()).is_some(), "{:?}", link.range);
            let raw = &source[link.range.clone()];
            prop_assert!(
                raw.starts_with("[[") || raw.starts_with("![[") || raw.starts_with('[') || raw.starts_with("![")
                    // Autolinks (`<scheme:...>`, `<a@b.c>`) are Markdown links too.
                    || raw.starts_with('<'),
                "{raw:?}"
            );
        }
        for tag in query::tags(&source, &tree) {
            prop_assert!(source.get(tag.range.clone()).is_some(), "{:?}", tag.range);
            prop_assert!(source[tag.range.clone()].starts_with('#'));
        }
        for task in query::tasks(&source, &tree) {
            prop_assert!(source.get(task.range.clone()).is_some(), "{:?}", task.range);
            prop_assert_eq!(&source[task.range.clone()], format!("[{}]", task.state));
        }
        for heading in query::headings(&source, &tree) {
            prop_assert!(source.get(heading.range.clone()).is_some(), "{:?}", heading.range);
            prop_assert!((1..=6).contains(&heading.level), "{}", heading.level);
        }
    }

    #[test]
    fn prose_spans_are_sorted_disjoint_and_merged(source in source_strategy()) {
        let tree = parse(&source);
        let spans = query::prose_ranges(&source, &tree);
        for span in &spans {
            prop_assert!(source.get(span.clone()).is_some(), "{span:?}");
        }
        for pair in spans.windows(2) {
            prop_assert!(pair[0].end < pair[1].start, "{:?}", pair);
        }
    }
}

/// Found by the property above in CI (December 12): `<aA:>` is a URI
/// autolink, so its link range starts with `<`, not `[`.
#[test]
fn autolink_ranges_are_slices_starting_with_an_angle_bracket() {
    let source = "<aA:>";
    let tree = parse(source);
    let links = query::links(source, &tree);
    assert_eq!(links.len(), 1);
    assert_eq!(&source[links[0].range.clone()], "<aA:>");
}
