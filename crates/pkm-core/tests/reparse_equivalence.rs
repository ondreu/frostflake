//! Windowed reparsing must be indistinguishable from a fresh parse: the
//! blocks JSON and every unit payload are compared byte for byte.

use pkm_core::blocks::{blocks, blocks_json, blocks_json_with};
use pkm_syntax::parsed::Parsed;
use pkm_syntax::reparse::{Edit, reparse};
use pkm_syntax::unit::unit_data;
use proptest::prelude::*;

fn piece() -> impl Strategy<Value = &'static str> {
    prop::sample::select(vec![
        "# Heading\n\n",
        "A paragraph with **bold**, *emphasis* and `code`.\n\n",
        "A [[Wiki|label]] link and #tag/one here.\n\n",
        "- item one\n- [ ] task two\n  - nested three\n\n",
        "| a | b |\n| --- | :-: |\n| 1 | `x|y` |\n\n",
        "```rust\nfn main() {}\n```\n\n",
        "---\ntitle: Note\ntags: [a, b]\n---\n",
        "Text with [ref][one] and a footnote[^a].\n\n[one]: https://example.com\n",
        "> quoted line\n> second **bold**\n\n",
        "Czech: Příliš žluťoučký kůň.\n\n",
        "Emoji: 👩‍🚀 and 👨‍👩‍👧.\n\n",
        "***\n\n",
        "",
        "\n",
        "<!-- hidden -->\n\n",
    ])
}

fn document() -> impl Strategy<Value = String> {
    proptest::collection::vec(piece(), 0..10).prop_map(|pieces| pieces.concat())
}

fn insertion() -> impl Strategy<Value = &'static str> {
    prop::sample::select(vec![
        "x", " ", "\n", "\r\n", "|", "- ", "**", "`", "😀", "ř", "---\n", "```\n", "[[N]]", "#tag",
        ":--", "\u{feff}",
    ])
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 2000, max_shrink_iters: 64, ..ProptestConfig::default() })]

    #[test]
    fn windowed_reparse_matches_a_fresh_parse(
        source in document(),
        from in 0usize..4096,
        to in 0usize..4096,
        text in insertion(),
        delete in any::<bool>(),
    ) {
        let start = floor_boundary(&source, from);
        let end = floor_boundary(&source, to.max(from)).max(start);
        let (start, end, replacement) = if delete && end > start {
            (start, end, "")
        } else {
            (start, start, text)
        };
        let parsed = Parsed::new(&source);
        let result = reparse(&parsed, Edit { start, end, replacement });
        let next = result.parsed.source();
        let fresh_tree = pkm_syntax::parse(next);
        for (index, block) in blocks(next).iter().enumerate() {
            let fresh = unit_data(next, &fresh_tree, block.content_start..block.content_end);
            let spliced = unit_data(next, result.parsed.tree(), block.content_start..block.content_end);
            prop_assert_eq!(
                spliced, fresh,
                "unit {} {}..{} differs for edit {}..{} {:?} in {:?} (full {})",
                index, block.start, block.end, start, end, replacement, source, result.full
            );
        }
        let expected = blocks_json(next);
        let actual = blocks_json_with(next, result.parsed.tree());
        prop_assert_eq!(&actual, &expected, "blocks differ for edit {}..{} {:?} in {:?}", start, end, replacement, source);
    }
}

#[test]
fn a_plain_paragraph_uses_a_window_that_matches_a_fresh_parse() {
    let source = "# Title\n\nFirst paragraph with ordinary words.\n\nSecond paragraph.\n";
    let parsed = Parsed::new(source);
    let at = source.find("ordinary").unwrap() + 3;
    let result = reparse(
        &parsed,
        Edit {
            start: at,
            end: at,
            replacement: "x",
        },
    );
    assert!(
        !result.full,
        "a plain paragraph insertion should stay windowed"
    );
    assert!(result.window.len() < source.len());
    assert_eq!(
        blocks_json_with(result.parsed.source(), result.parsed.tree()),
        blocks_json(result.parsed.source())
    );
}

#[test]
fn a_context_construct_forces_a_full_parse() {
    let source = "# Notes\n\nA sentence before the table.\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n";
    let parsed = Parsed::new(source);
    let at = source.find("sentence").unwrap() + 2;
    let result = reparse(
        &parsed,
        Edit {
            start: at,
            end: at,
            replacement: "x",
        },
    );
    assert!(
        result.full,
        "a table outside the edit window must force a full parse"
    );
    assert_eq!(
        blocks_json_with(result.parsed.source(), result.parsed.tree()),
        blocks_json(result.parsed.source())
    );
}

#[test]
fn a_block_starting_replacement_forces_a_full_parse() {
    let source = "# Notes\n\nA sentence.\n\nAnother paragraph.\n";
    let parsed = Parsed::new(source);
    let at = source.find("sentence").unwrap();
    let result = reparse(
        &parsed,
        Edit {
            start: at,
            end: at,
            replacement: "|",
        },
    );
    assert!(result.full);
    assert_eq!(
        blocks_json_with(result.parsed.source(), result.parsed.tree()),
        blocks_json(result.parsed.source())
    );
}

fn floor_boundary(source: &str, offset: usize) -> usize {
    let mut offset = offset.min(source.len());
    while offset > 0 && !source.is_char_boundary(offset) {
        offset -= 1;
    }
    offset
}

#[test]
fn edits_at_the_edges_of_a_document_stay_equivalent() {
    let cases = [
        ("", 0, 0, "# New\n"),
        ("# One\n", 0, 0, "\u{feff}"),
        ("# One\n", 0, 3, ""),
        ("# One\n", 6, 6, "\nTail"),
        ("a\r\nb\r\n", 2, 3, "\n"),
        ("| a | b |\n|---|---|\n| 1 | 2 |\n", 8, 9, "x"),
    ];
    for (source, start, end, replacement) in cases {
        let parsed = Parsed::new(source);
        let result = reparse(
            &parsed,
            Edit {
                start,
                end,
                replacement,
            },
        );
        let next = result.parsed.source();
        assert_eq!(
            blocks_json_with(next, result.parsed.tree()),
            blocks_json(next),
            "edit {start}..{end} {replacement:?} in {source:?}"
        );
    }
}

#[test]
fn a_fresh_parse_of_an_astral_insert_near_a_table() {
    let base = "***\n\nA paragraph with **bold**, *emphasis* and `code`.\n\nA [[Wiki|label]] link and #tag/one here.\n\nText with [ref][one] and a footnote[^a].\n\n[one]: https://example.com\n| a | b |\n| --- | :-: |\n| 1 | `x|y` |\n\n";
    let mut source = base.to_owned();
    source.insert(170, '😀');
    let json = blocks_json(&source);
    assert!(!json.is_empty());
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 50_000, max_shrink_iters: 64, ..ProptestConfig::default() })]

    /// The long run: same property, fifty thousand cases. Ignored in CI.
    #[test]
    #[ignore]
    fn windowed_reparse_matches_a_fresh_parse_long(
        source in document(),
        from in 0usize..4096,
        to in 0usize..4096,
        text in insertion(),
        delete in any::<bool>(),
    ) {
        let start = floor_boundary(&source, from);
        let end = floor_boundary(&source, to.max(from)).max(start);
        let (start, end, replacement) = if delete && end > start {
            (start, end, "")
        } else {
            (start, start, text)
        };
        let parsed = Parsed::new(&source);
        let result = reparse(&parsed, Edit { start, end, replacement });
        let next = result.parsed.source();
        let fresh_tree = pkm_syntax::parse(next);
        for block in blocks(next) {
            let fresh = unit_data(next, &fresh_tree, block.content_start..block.content_end);
            let spliced = unit_data(next, result.parsed.tree(), block.content_start..block.content_end);
            prop_assert_eq!(spliced, fresh);
        }
    }
}
