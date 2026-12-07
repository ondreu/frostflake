use pkm_syntax::{Dialect, Kind, MAX_DEPTH, MAX_NODES, NodeId, parse_with, parse_with_limits};
use pkm_syntax_harness::{
    comrak::{ComrakCandidate, assert_limits, fuzz_projection},
    fixtures, generated, spec,
};
use std::{fs, path::Path};

fn catalog(directory: &str) -> Vec<fixtures::Case> {
    fixtures::read_cases(&Path::new(env!("CARGO_MANIFEST_DIR")).join(directory)).unwrap()
}

#[test]
fn fixture_matrix() {
    check_catalog("fixtures");
}

#[test]
fn legacy_agreement() {
    check_catalog("agreement");
}

fn check_catalog(directory: &str) {
    let cases = catalog(directory);
    let failures = cases
        .iter()
        .filter_map(|case| fixtures::check(&ComrakCandidate, case).err())
        .collect::<Vec<_>>();
    println!(
        "{directory}: {}/{}",
        cases.len() - failures.len(),
        cases.len()
    );
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn official_specs() {
    let Some(directory) = std::env::var_os("PKM_SPEC_DIR") else {
        return;
    };
    let directory = Path::new(&directory);
    let cm =
        spec::commonmark(&fs::read_to_string(directory.join("commonmark.json")).unwrap()).unwrap();
    let gfm = spec::gfm(&fs::read_to_string(directory.join("gfm.txt")).unwrap()).unwrap();

    let mut failures = Vec::new();
    for (name, examples) in [("CommonMark", cm), ("GFM", gfm)] {
        let report = spec::run(&ComrakCandidate, &examples);
        println!(
            "{name}: {}/{} passed, {} excluded",
            report.passed,
            examples.len(),
            report.excluded.len()
        );
        failures.extend(report.failed);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn projection_fuzz_smoke() {
    for case in catalog("fixtures").into_iter().chain(catalog("agreement")) {
        let bytes = case.source.as_bytes();
        fuzz_projection(bytes);
        fuzz_projection(&bytes[..bytes.len() / 2]);
    }
    generated::blocks_cases(|_, input| fuzz_projection(input.as_bytes()));
    generated::merge_cases(|_, variants| {
        for input in variants {
            fuzz_projection(input.as_bytes());
        }
    });
}

#[test]
fn depth_cap_preserves_deep_input() {
    let source = format!("{}Prose.\n\n# Later heading\n", "> ".repeat(MAX_DEPTH + 32));
    let tree = parse_with(&source, Dialect::Note);
    assert_limits(&source, &tree, MAX_DEPTH, MAX_NODES);
    assert!(
        tree.nodes()
            .any(|id| tree.kind(id) == Kind::Heading && source[tree.range(id)].contains("Later"))
    );
}

#[test]
fn node_cap_preserves_unprojected_input() {
    let source = "# First heading\n\nA paragraph.\n\nAnother paragraph.\n".repeat(12);
    let tree = parse_with_limits(&source, Dialect::Note, MAX_DEPTH, 24);
    assert_limits(&source, &tree, MAX_DEPTH, 24);
    assert!(
        tree.tokens().any(|id| {
            matches!(tree.kind(id), Kind::Unknown | Kind::Text)
                && source[tree.range(id)].contains("Another paragraph")
        }),
        "expected the reduced budget to leave text or unknown content"
    );
}

#[test]
fn gap_tokens_cover_sourcepos_omissions() {
    let source = concat!(
        "---\nname: Template # example\n---\n\n",
        "- Item\n\n",
        "> Quote\n\n",
        "| A | B |\n| --- | --- |\n| Only one |\n\n",
        "A [label](/path) and a footnote[^note].\n\n",
        "[^note]: Footnote text.\n\n",
        "> [!note] Title\n",
        "> Callout body.\n",
    );
    let tree = parse_with(source, Dialect::Note);
    assert_limits(source, &tree, MAX_DEPTH, MAX_NODES);
    let ancestors_contain = |id: NodeId, kind| {
        std::iter::successors(tree.parent(id), |parent| tree.parent(*parent))
            .any(|parent| tree.kind(parent) == kind)
    };
    for (kind, raw, owner) in [
        (Kind::Marker, "-", Kind::ListItem),
        (Kind::Marker, ">", Kind::Quote),
        (Kind::TableDelimiter, "---", Kind::Table),
        (Kind::LinkTail, "](/path)", Kind::Link),
        (Kind::FrontmatterKey, "name", Kind::FrontmatterEntry),
        (
            Kind::FrontmatterComment,
            "# example",
            Kind::FrontmatterEntry,
        ),
        (Kind::Marker, "[^note]:", Kind::FootnoteDefinition),
        (Kind::Marker, "[!note]", Kind::Callout),
    ] {
        assert!(
            tree.tokens().any(|id| {
                tree.kind(id) == kind
                    && &source[tree.range(id)] == raw
                    && ancestors_contain(id, owner)
            }),
            "expected {kind:?} for {raw:?} inside {owner:?}"
        );
    }
    assert!(
        tree.nodes()
            .any(|id| tree.kind(id) == Kind::TableCell && tree.range(id).is_empty()),
        "expected the padded table cell to have a zero-width range"
    );
    let final_token = tree.tokens().last().unwrap();
    assert_eq!(tree.kind(final_token), Kind::LineEnding);
    assert_eq!(tree.range(final_token), source.len() - 1..source.len());
}

#[test]
fn node_cap_refuses_the_whole_tree_instead_of_truncating_it() {
    let source = "# One\n\nTwo.\n\n# Three\n\nFour.\n";
    let tree = parse_with_limits(&source, Dialect::Note, MAX_DEPTH, 3);
    assert_eq!(tree.nodes().count(), 1, "an overflow must return one opaque node");
    assert_eq!(tree.kind(tree.root()), Kind::Unknown);
    assert_eq!(tree.range(tree.root()), 0..source.len());
    let json = tree.to_json(0..source.len(), 1_000_000).unwrap();
    assert_eq!(json.matches("\"kind\":\"Unknown\"").count(), 1, "{json}");
    assert!(!json.contains("\"kind\":\"Heading\""), "{json}");
}

#[test]
fn the_depth_cap_keeps_the_fuzz_regression_input_opaque() {
    // Found by the long fuzz run: with a depth cap of 2, a block-quote line
    // pushed marker tokens one level below the boundary.
    let bytes: &[u8] = &[
        49, 10, 49, 10, 62, 91, 5, 30, 37, 37, 49, 61, 38, 93, 58, 35, 48, 62, 35, 103, 35, 49,
    ];
    fuzz_projection(bytes);
}
