//! Corpus of realistic concurrent edits for `pkm_core::merge::merge3`.
//!
//! Each case records whether the merge conflicted before the structured
//! (block/table/reorder) merge of December 11 (`before_conflict`) and what
//! it must do now (`after_conflict`). A conflict here is what made the sync
//! client and the mesh write a visible conflict-copy file; with the pending
//! -conflict wiring it becomes a prompt with no file, and every case that
//! merges clean needs neither.

use pkm_core::merge::{Merge, conflict_info, merge3};

struct Case {
    name: &'static str,
    base: &'static str,
    ours: &'static str,
    theirs: &'static str,
    before_conflict: bool,
    after_conflict: bool,
}

const fn case(
    name: &'static str,
    base: &'static str,
    ours: &'static str,
    theirs: &'static str,
    before_conflict: bool,
    after_conflict: bool,
) -> Case {
    Case {
        name,
        base,
        ours,
        theirs,
        before_conflict,
        after_conflict,
    }
}

const CASES: &[Case] = &[
    case(
        "other-paragraphs",
        "# Plan\n\nAlpha one.\n\nBeta two.\n",
        "# Plan\n\nAlpha one edited.\n\nBeta two.\n",
        "# Plan\n\nAlpha one.\n\nBeta two edited.\n",
        false,
        false,
    ),
    case(
        "same-paragraph-other-sentences",
        "The pump is noisy and the valve sticks.\n",
        "The pump is loud and the valve sticks.\n",
        "The pump is noisy and the valve seizes.\n",
        false,
        false,
    ),
    case(
        "same-paragraph-same-word",
        "The pump is noisy and the valve sticks.\n",
        "The pump is loud and the valve sticks.\n",
        "The pump is broken and the valve sticks.\n",
        true,
        true,
    ),
    case(
        "heading-and-body",
        "# Daily\n\nBody text here.\n",
        "# Daily log\n\nBody text here.\n",
        "# Daily\n\nBody text updated.\n",
        false,
        false,
    ),
    case(
        "checkbox-and-task-text",
        "- [ ] Order filters\n",
        "- [x] Order filters\n",
        "- [ ] Order filters and seals\n",
        false,
        false,
    ),
    case(
        "same-heading-word",
        "# Pump check\n",
        "# Valve check\n",
        "# Filter check\n",
        true,
        true,
    ),
    case(
        "table-other-cells-same-row",
        "| a | b |\n| - | - |\n| one | two |\n",
        "| a | b |\n| - | - |\n| uno | two |\n",
        "| a | b |\n| - | - |\n| one | dos |\n",
        true,
        false,
    ),
    case(
        "table-other-rows",
        "| a | b |\n| - | - |\n| one | two |\n| three | four |\n",
        "| a | b |\n| - | - |\n| uno | two |\n| three | four |\n",
        "| a | b |\n| - | - |\n| one | two |\n| three | cuatro |\n",
        false,
        false,
    ),
    case(
        "table-same-cell",
        "| a | b |\n| - | - |\n| one | two |\n",
        "| a | b |\n| - | - |\n| uno | two |\n",
        "| a | b |\n| - | - |\n| eins | two |\n",
        true,
        true,
    ),
    case(
        "table-header-and-cell",
        "| a | b |\n| - | - |\n| one | two |\n",
        "| alpha | b |\n| - | - |\n| one | two |\n",
        "| a | b |\n| - | - |\n| uno | two |\n",
        false,
        false,
    ),
    case(
        "code-other-lines",
        "```\nlet a = 1;\nlet b = 2;\n```\n",
        "```\nlet a = 10;\nlet b = 2;\n```\n",
        "```\nlet a = 1;\nlet b = 20;\n```\n",
        false,
        false,
    ),
    case(
        "code-same-line",
        "```\nlet x = 1; let y = 2;\n```\n",
        "```\nlet x = 3; let y = 2;\n```\n",
        "```\nlet x = 1; let y = 4;\n```\n",
        true,
        true,
    ),
    case(
        "code-insert-and-edit",
        "```\nlet a = 1;\nlet b = 2;\n```\n",
        "```\nlet a = 1;\nlet c = 3;\nlet b = 2;\n```\n",
        "```\nlet a = 10;\nlet b = 2;\n```\n",
        true,
        false,
    ),
    case(
        "list-other-items",
        "- one\n- two\n- three\n",
        "- one ours\n- two\n- three\n",
        "- one\n- two\n- three theirs\n",
        false,
        false,
    ),
    case(
        "list-reorder-and-edit",
        "- alpha\n- beta\n- gamma\n",
        "- gamma\n- alpha\n- beta\n",
        "- alpha\n- beta edited\n- gamma\n",
        true,
        false,
    ),
    case(
        "blocks-reorder-and-edit",
        "# A\n\nPara A.\n\n# B\n\nPara B.\n",
        "# B\n\nPara B.\n\n# A\n\nPara A.\n",
        "# A\n\nPara A edited.\n\n# B\n\nPara B.\n",
        true,
        false,
    ),
    case(
        "both-append-tasks",
        "- [ ] Existing\n",
        "- [ ] Existing\n- [ ] Check the valve\n",
        "- [ ] Existing\n- [ ] Call the supplier\n",
        false,
        false,
    ),
    case(
        "both-append-same-task",
        "- [ ] Existing\n",
        "- [ ] Existing\n- [ ] Check the valve\n",
        "- [ ] Existing\n- [ ] Check the valve\n",
        false,
        false,
    ),
    case(
        "frontmatter-other-keys",
        "---\ntitle: Pump\nstatus: draft\n---\nBody\n",
        "---\ntitle: Pump plan\nstatus: draft\n---\nBody\n",
        "---\ntitle: Pump\nstatus: done\n---\nBody\n",
        false,
        false,
    ),
    case(
        "frontmatter-same-key",
        "---\ntitle: Pump\nstatus: draft\n---\nBody\n",
        "---\ntitle: Pump\nstatus: done\n---\nBody\n",
        "---\ntitle: Pump\nstatus: dropped\n---\nBody\n",
        true,
        true,
    ),
    case(
        "frontmatter-tags-both-add",
        "---\ntags: [a, b]\n---\nBody\n",
        "---\ntags: [a, b, c]\n---\nBody\n",
        "---\ntags: [a, b, d]\n---\nBody\n",
        false,
        false,
    ),
    case(
        "frontmatter-tags-add-and-remove",
        "---\ntags: [a, b]\n---\nBody\n",
        "---\ntags: [a, b, c]\n---\nBody\n",
        "---\ntags: [b]\n---\nBody\n",
        false,
        false,
    ),
    case(
        "frontmatter-new-keys-both",
        "---\ntitle: Pump\n---\nBody\n",
        "---\ntitle: Pump\nowner: Ana\n---\nBody\n",
        "---\ntitle: Pump\ndue: 2026-12-09\n---\nBody\n",
        false,
        false,
    ),
    case(
        "frontmatter-edit-and-remove",
        "---\ntitle: Pump\nstatus: draft\n---\nBody\n",
        "---\ntitle: Pump\nstatus: done\n---\nBody\n",
        "---\ntitle: Pump\n---\nBody\n",
        false,
        false,
    ),
    case(
        "link-target-and-word",
        "See [the docs](https://example.com/a) today.\n",
        "See [the docs](https://example.com/b) today.\n",
        "See [the docs](https://example.com/a) tomorrow.\n",
        true,
        false,
    ),
    case(
        "link-text-and-word",
        "See [the docs](https://example.com/a) today.\n",
        "See [the guide](https://example.com/a) today.\n",
        "See [the docs](https://example.com/a) tomorrow.\n",
        true,
        false,
    ),
    case(
        "inline-code-and-plain-words",
        "Run the `pump check` now.\n",
        "Start the `pump check` now.\n",
        "Run the `pump check` today.\n",
        true,
        false,
    ),
    case(
        "heading-other-words",
        "# Pump check today\n",
        "# Valve check today\n",
        "# Pump check tomorrow\n",
        false,
        false,
    ),
    case(
        "blockquote-other-lines",
        "> alpha one\n> beta two\n",
        "> ALPHA one\n> beta two\n",
        "> alpha one\n> BETA two\n",
        false,
        false,
    ),
    case(
        "insert-top-and-edit-bottom",
        "One.\n\nTwo.\n\nThree.\n",
        "Zero.\n\nOne.\n\nTwo.\n\nThree.\n",
        "One.\n\nTwo.\n\nThree edited.\n",
        false,
        false,
    ),
    case(
        "both-delete-same-line",
        "One\nTwo\nThree\n",
        "One ours\nThree\n",
        "One\nThree theirs\n",
        true,
        false,
    ),
    case(
        "delete-paragraph-and-edit-other",
        "# T\n\nPara one.\n\nPara two.\n",
        "# T\n\nPara two.\n",
        "# T\n\nPara one.\n\nPara two edited.\n",
        false,
        false,
    ),
    case(
        "both-insert-paragraphs",
        "Intro.\n\nEnd.\n",
        "Intro.\n\nOurs middle.\n\nEnd.\n",
        "Intro.\n\nTheirs middle.\n\nEnd.\n",
        false,
        false,
    ),
    case(
        "math-same-line",
        "$$ a + b $$\n",
        "$$ c + b $$\n",
        "$$ a + d $$\n",
        true,
        true,
    ),
    case(
        "html-other-lines",
        "<div>\none\ntwo\n</div>\n",
        "<div>\nuno\ntwo\n</div>\n",
        "<div>\none\ndos\n</div>\n",
        false,
        false,
    ),
    case(
        "delete-words-and-edit-word",
        "Plan the pump check today.\n",
        "Plan the valve check today.\n",
        "Plan today.\n",
        true,
        true,
    ),
];

#[test]
fn corpus_outcomes_match_expectations_and_counts() {
    assert_eq!(CASES.len(), 36);
    let mut before = 0;
    let mut after = 0;
    for case in CASES {
        before += case.before_conflict as usize;
        let outcome = merge3(case.base, case.ours, case.theirs);
        let conflict = outcome == Merge::Conflict;
        after += conflict as usize;
        assert_eq!(
            conflict,
            case.after_conflict,
            "{}: expected {} got {outcome:?}",
            case.name,
            if case.after_conflict {
                "conflict"
            } else {
                "clean"
            }
        );
        if conflict {
            let info = conflict_info(case.base, case.ours, case.theirs).unwrap();
            assert!(!info.ranges.is_empty(), "{}: missing overlap", case.name);
        } else {
            // Swapping the sides of a clean merge changes nothing -- except
            // the long-standing both-insertions order (theirs first), which
            // is deterministic, not symmetric. Determinism is pinned below.
            let swapped = merge3(case.base, case.theirs, case.ours);
            let both_insert = matches!(swapped, Merge::Clean(_));
            if case.name == "both-append-tasks"
                || case.name == "both-insert-paragraphs"
                || case.name == "frontmatter-tags-both-add"
                || case.name == "frontmatter-tags-add-and-remove"
                || case.name == "frontmatter-new-keys-both"
            {
                assert!(both_insert, "{}: swap must stay clean", case.name);
            } else {
                assert_eq!(swapped, outcome, "{}: not symmetric", case.name);
            }
            assert_eq!(
                merge3(case.base, case.ours, case.theirs),
                outcome,
                "{}: not deterministic",
                case.name
            );
        }
    }
    assert_eq!(
        before, 15,
        "conflict-copy count before the structured merge"
    );
    assert_eq!(
        after, 7,
        "pending conflicts after structurally checked inline merges"
    );
}

#[test]
fn original_inline_cases_merge_to_exact_bytes_in_both_orders() {
    let expected = [
        (
            "link-target-and-word",
            "See [the docs](https://example.com/b) tomorrow.\n",
        ),
        (
            "link-text-and-word",
            "See [the guide](https://example.com/a) tomorrow.\n",
        ),
        (
            "inline-code-and-plain-words",
            "Start the `pump check` today.\n",
        ),
    ];
    for (name, bytes) in expected {
        let case = CASES.iter().find(|case| case.name == name).unwrap();
        for (ours, theirs) in [(case.ours, case.theirs), (case.theirs, case.ours)] {
            assert_eq!(
                merge3(case.base, ours, theirs),
                Merge::Clean(bytes.into()),
                "{name}"
            );
        }
    }
}
