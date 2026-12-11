use pkm_syntax_harness::{
    Candidate, Dialect, Node, Snapshot, check_ranges, fixtures, fuzz_input, generated, spec,
};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

#[path = "../support/smoke.rs"]
mod smoke;

fn catalog(directory: &str) -> Vec<fixtures::Case> {
    fixtures::read_cases(&Path::new(env!("CARGO_MANIFEST_DIR")).join(directory)).unwrap()
}

#[test]
fn fixture_and_agreement_catalogs_are_usable() {
    let matrix = catalog("fixtures");
    let agreement = catalog("agreement");
    let mut ids = BTreeSet::new();
    let mut counts = BTreeMap::<&str, usize>::new();
    for case in matrix.iter().chain(&agreement) {
        assert!(ids.insert(&case.id), "duplicate {}", case.id);
        assert!(!case.origin.is_empty(), "missing origin for {}", case.id);
        for expected in &case.expect {
            assert!(
                !expected.text.is_empty() && !expected.anchors(&case.source).is_empty(),
                "{}: no anchor {:?}",
                case.id,
                expected.text
            );
        }
        for label in &case.covers {
            *counts.entry(label).or_default() += 1;
        }
    }
    for label in [
        "frontmatter",
        "fences-in-quotes",
        "fences-in-lists",
        "tables-escaped-pipes-code",
        "wikilinks-in-tables",
        "tags-in-callouts",
        "comment-first",
        "fence-first",
        "math-in-lists",
        "math-in-callouts",
        "block-ids",
        "fields",
        "custom-task-states",
        "footnotes",
        "crlf",
        "bom",
        "highlights",
        "embeds",
        "wikilinks",
        "tags",
        "tasks",
        "fence",
        "comments",
        "math",
        "math-inline",
        "comments-inline",
        "callouts",
    ] {
        assert!(
            counts.get(label).is_some_and(|count| *count >= 5),
            "insufficient {label}"
        );
    }
    println!(
        "{} matrix cases, {} fixed agreement cases",
        matrix.len(),
        agreement.len()
    );
}

#[test]
fn ranges_reject_gaps_overlaps_utf8_splits_and_disorder() {
    let source = "aé";
    for leaves in [
        vec![0..1, 2..3],
        vec![0..1, 0..3],
        vec![0..2, 2..3],
        vec![1..3, 0..1],
        vec![0..1, 1..1, 1..3],
        vec![0..1, 1..4],
    ] {
        assert!(
            check_ranges(
                source,
                &Snapshot {
                    leaves,
                    nodes: vec![]
                }
            )
            .is_err()
        );
    }
    let node = |start, end, parent| Node {
        kind: "Test".into(),
        range: start..end,
        parent,
        detail: None,
    };
    for nodes in [
        vec![node(1, 3, None), node(0, 1, None)],
        vec![node(0, 1, None), node(1, 3, Some(0))],
        vec![node(0, 3, Some(0))],
    ] {
        assert!(
            check_ranges(
                source,
                &Snapshot {
                    leaves: vec![0..1, 1..3],
                    nodes
                }
            )
            .is_err()
        );
    }
    let good = smoke::FixtureAdapter.parse(source, Dialect::Note);
    assert!(check_ranges(source, &smoke::FixtureAdapter.snapshot(&good)).is_ok());
}

#[test]
fn fuzz_smoke_visits_corpus_and_generated_inputs() {
    for case in catalog("fixtures").into_iter().chain(catalog("agreement")) {
        let bytes = case.source.as_bytes();
        fuzz_input(&smoke::FixtureAdapter, bytes);
        fuzz_input(&smoke::FixtureAdapter, &bytes[..bytes.len() / 2]);
    }
    let mut total = 0;
    generated::blocks_cases(|_, input| {
        fuzz_input(&smoke::FixtureAdapter, input.as_bytes());
        total += 1;
    });
    generated::merge_cases(|_, variants| {
        for input in variants {
            fuzz_input(&smoke::FixtureAdapter, input.as_bytes());
            total += 1;
        }
    });
    assert_eq!(total, 5000);
}

#[test]
fn runner_checks_html_and_reports_exclusions() {
    let mut examples = spec::commonmark(
        r#"[{"example": 1, "section": "Paragraph", "markdown": "Example", "html": "<p>Example</p>\n"}]"#,
    ).unwrap();
    let mut report = spec::run(&smoke::FixtureAdapter, &examples);
    assert_eq!(report.passed, 1);
    examples[0].html = "<p>Other</p>\n".into();
    report = spec::run(&smoke::FixtureAdapter, &examples);
    assert_eq!(report.failed.len(), 1);
    assert!(report.failed[0].contains("CommonMark 1"));
    examples[0].exclusion = Some("Example exclusion");
    assert_eq!(
        spec::run(&smoke::FixtureAdapter, &examples).excluded.len(),
        1
    );
}

#[test]
fn official_suite_counts() {
    let Some(directory) = std::env::var_os("PKM_SPEC_DIR") else {
        return;
    };
    let directory = Path::new(&directory);
    let cm =
        spec::commonmark(&fs::read_to_string(directory.join("commonmark.json")).unwrap()).unwrap();
    let gfm = spec::gfm(&fs::read_to_string(directory.join("gfm.txt")).unwrap()).unwrap();
    assert_eq!(cm.len(), 652);
    assert_eq!(gfm.len(), 24);
    assert_eq!(
        gfm.iter().filter(|case| case.exclusion.is_none()).count(),
        13
    );
    assert!(
        gfm.iter()
            .all(|case| case.exclusion.is_some() == (case.section == "Autolinks (extension)"))
    );
    assert!(
        gfm.iter()
            .any(|case| case.section == "Disallowed Raw HTML (extension)")
    );
}

#[test]
fn syntax_expectations_inspect_parent_and_range() {
    struct Nodes;

    impl Candidate for Nodes {
        type Tree = Snapshot;

        fn parse(&self, source: &str, _: Dialect) -> Snapshot {
            Snapshot {
                leaves: vec![0..1, 1..4, 4..5],
                nodes: vec![
                    Node {
                        kind: "Paragraph".into(),
                        range: 0..source.len(),
                        parent: None,
                        detail: None,
                    },
                    Node {
                        kind: "CodeSpan".into(),
                        range: 1..4,
                        parent: Some(0),
                        detail: Some("b".into()),
                    },
                ],
            }
        }

        fn snapshot(&self, tree: &Snapshot) -> Snapshot {
            tree.clone()
        }

        fn render_html(&self, _: &str, _: &Snapshot, _: Dialect) -> String {
            String::new()
        }
    }

    let mut case: fixtures::Case = serde_json::from_str(
        r#"{
        "id":"code", "origin":"synthetic harness self-test", "source":"a`b`c",
        "expect":[{"kind":"CodeSpan","text":"`b`","within":"Paragraph","mode":"exact","detail":"b"}]
    }"#,
    )
    .unwrap();
    assert!(fixtures::check(&Nodes, &case).is_ok());
    case.expect[0].within = Some("Quote".into());
    assert!(fixtures::check(&Nodes, &case).is_err());
    case.expect[0].within = None;
    case.expect[0].mode = fixtures::Mode::Absent;
    case.expect[0].text = "a`b`".into();
    assert!(fixtures::check(&Nodes, &case).is_err());
}

#[test]
fn parser_panics_escape_the_fuzz_entry_point() {
    struct Panics;

    impl Candidate for Panics {
        type Tree = ();

        fn parse(&self, _: &str, _: Dialect) {
            panic!("parser panic");
        }

        fn snapshot(&self, _: &()) -> Snapshot {
            unreachable!()
        }

        fn render_html(&self, _: &str, _: &(), _: Dialect) -> String {
            unreachable!()
        }
    }

    fuzz_input(&Panics, &[0xff]);
    assert!(std::panic::catch_unwind(|| fuzz_input(&Panics, b"example")).is_err());
}
