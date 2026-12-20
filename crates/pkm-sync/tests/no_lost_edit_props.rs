//! Property: the three-way merge the sync engine calls never silently loses
//! an edit, and gives the same result whichever device is "local".
//!
//! `pkm-sync::engine::merge_into` passes local bytes as `ours` and pulled
//! bytes as `theirs`. Two devices that saved the same two edits can therefore
//! call the merge with the sides swapped; a clean merge must be canonical or
//! the devices disagree byte for byte after they settle. A refused merge must
//! name both sides so the pending record can keep them.

use pkm_core::merge::{Merge, conflict_info, merge3};
use proptest::prelude::*;

const N_LINES: usize = 8;

fn base_text() -> String {
    (0..N_LINES).map(|i| format!("line-{i} common\n")).collect()
}

/// Replaces one line with a uniquely tagged edit.
fn edit(base: &str, index: usize, tag: &str) -> String {
    let replacement = format!("line-{index} {tag}\n");
    base.lines()
        .enumerate()
        .map(|(i, line)| {
            if i == index {
                replacement.clone()
            } else {
                format!("{line}\n")
            }
        })
        .collect()
}

fn assert_sides_kept(
    base: &str,
    ours: &str,
    theirs: &str,
    a_tag: &str,
    b_tag: &str,
) -> Result<(), TestCaseError> {
    let forward = merge3(base, ours, theirs);
    let swapped = merge3(base, theirs, ours);
    match (&forward, &swapped) {
        (Merge::Clean(left), Merge::Clean(right)) => {
            prop_assert_eq!(left, right, "clean merge depends on which side is local");
            prop_assert!(
                left.contains(a_tag) && left.contains(b_tag),
                "clean merge dropped an edit: {left:?}"
            );
            Ok(())
        }
        (Merge::Conflict, Merge::Conflict) => {
            let info = conflict_info(base, ours, theirs)
                .expect("a conflict must be explainable to the user");
            prop_assert_eq!(&info.ours, ours);
            prop_assert_eq!(&info.theirs, theirs);
            let info_swapped = conflict_info(base, theirs, ours)
                .expect("a conflict must be explainable from either side");
            prop_assert_eq!(&info_swapped.ours, theirs);
            prop_assert_eq!(&info_swapped.theirs, ours);
            Ok(())
        }
        _ => {
            prop_assert!(
                false,
                "one side merged clean and the other conflicted: asymmetric merge"
            );
            Ok(())
        }
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(128))]

    #[test]
    fn disjoint_edits_keep_both_sides_and_are_canonical(
        i in 0usize..N_LINES,
        j in 0usize..N_LINES,
        a in 0u32..1000,
        b in 0u32..1000,
    ) {
        prop_assume!(i != j);
        let base = base_text();
        let a_tag = format!("A-{a}");
        let b_tag = format!("B-{b}");
        assert_sides_kept(&base, &edit(&base, i, &a_tag), &edit(&base, j, &b_tag), &a_tag, &b_tag)?;
    }

    #[test]
    fn same_line_inline_edits_keep_both_sides_and_are_canonical(
        a in "[a-z]{2,8}",
        b in "[a-z]{2,8}",
        syntax in 0..3,
    ) {
        let render = |label: &str, when: &str| match syntax {
            0 => format!("See [the {label}](/docs) again {when}.\n"),
            1 => format!("See [[Docs|the {label}]] again {when}.\n"),
            _ => format!("See `the {label}` again {when}.\n"),
        };
        let base = render("original", "today");
        let ours = render(&a, "today");
        let theirs = render("original", &b);
        let expected = Merge::Clean(render(&a, &b));
        prop_assert_eq!(merge3(&base, &ours, &theirs), expected.clone());
        prop_assert_eq!(merge3(&base, &theirs, &ours), expected);
        prop_assert_eq!(merge3(&base, &ours, &ours), Merge::Clean(ours));
        prop_assert_eq!(merge3(&base, &base, &theirs), Merge::Clean(theirs));
    }

    #[test]
    fn one_side_edits_and_the_other_appends_keep_both(
        i in 0usize..N_LINES,
        a in 0u32..1000,
        b in 0u32..1000,
    ) {
        let base = base_text();
        let a_tag = format!("A-{a}");
        let b_tag = format!("appended-{b}");
        let ours = edit(&base, i, &a_tag);
        let theirs = format!("{base}{b_tag}\n");
        assert_sides_kept(&base, &ours, &theirs, &a_tag, &b_tag)?;
    }

    #[test]
    fn frontmatter_edits_keep_both_sides(
        a in 0u32..1000,
        b in 0u32..1000,
        body in 0usize..N_LINES,
    ) {
        let base = format!("---\ntitle: base\ntags: [a]\n---\n{}", base_text_body(body));
        let ours = base.replace("title: base", &format!("title: A-{a}"));
        let theirs = base.replace("tags: [a]", &format!("tags: [B-{b}]"));
        assert_sides_kept(&base, &ours, &theirs, &format!("A-{a}"), &format!("B-{b}"))?;
    }
}

fn base_text_body(n: usize) -> String {
    (0..n).map(|i| format!("line-{i} common\n")).collect()
}

/// Longer seed sweep behind an ignored test for nightly / local heavy runs.
#[test]
#[ignore = "long sweep: run with PKM_SYNC_PROP_SEEDS on a heavy host"]
fn long_no_lost_edit_sweep() {
    let cases: u32 = std::env::var("PKM_SYNC_PROP_SEEDS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(3000);
    let config = ProptestConfig::with_cases(cases);
    for (i, j) in (0..N_LINES).flat_map(|i| (0..N_LINES).map(move |j| (i, j))) {
        if i == j {
            continue;
        }
        let base = base_text();
        let a_tag = "A-long".to_string();
        let b_tag = "B-long".to_string();
        let result = proptest::test_runner::TestRunner::new(config.clone()).run(
            &(0u32..cases, 0u32..cases),
            |(a, b)| {
                assert_sides_kept(
                    &base,
                    &edit(&base, i, &format!("{a_tag}-{a}")),
                    &edit(&base, j, &format!("{b_tag}-{b}")),
                    &a_tag,
                    &b_tag,
                )?;
                Ok(())
            },
        );
        result.unwrap_or_else(|e| panic!("pair ({i},{j}): {e}"));
    }
}
