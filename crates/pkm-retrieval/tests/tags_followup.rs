//! The Obsidian tag rules that cross the inline parser, metadata, and rename.

use pkm_retrieval::metadata::tags;
use pkm_retrieval::tags::{TagRename, apply, plan_rename};

#[test]
fn numeric_nested_tags_follow_obsidian_without_numeric_leaf_tags() {
    assert_eq!(
        tags("#2026/12 #2026 #12/a #a/2026\n"),
        ["12/a", "2026/12", "a/2026"]
    );
}

#[test]
fn nfd_and_nfc_spellings_are_the_same_inline_tag() {
    assert_eq!(tags("#cafe\u{301} #café\n"), ["café"]);
}

#[test]
fn a_rename_keeps_nfd_bytes_outside_the_tag() {
    let source = "Before cafe\u{301} and #cafe\u{301} after cafe\u{301}.\n";
    let rename = TagRename::new("café", "tea").unwrap();
    let edits = plan_rename(source, &rename).unwrap();
    assert_eq!(
        apply(source, &edits),
        "Before cafe\u{301} and #tea after cafe\u{301}.\n"
    );
}

#[test]
fn tags_inside_a_mid_line_math_block_are_not_tags() {
    assert_eq!(tags("text $$\na #x\n$$\n\nAfter #y\n"), ["y"]);
}

#[test]
fn tags_inside_a_mid_line_math_block_in_a_list_are_not_tags() {
    assert_eq!(tags("- item $$\n  a #x\n  $$\n\nAfter #y\n"), ["y"]);
}
