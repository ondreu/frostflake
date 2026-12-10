//! Emoji tags: exact sequences, emoji-only names, and byte-preserving rename.

use pkm_retrieval::metadata::tags;
use pkm_retrieval::tags::{TagRename, apply, plan_rename};

#[test]
fn emoji_sequences_are_exact_inline_tags() {
    let found = tags("#🎉 #👩‍👩‍👧 #☀️ #👍🏽 #1️⃣ #party/🎉\n");
    assert_eq!(found, ["1️⃣", "party/🎉", "☀️", "🎉", "👍🏽", "👩‍👩‍👧"]);
}

#[test]
fn an_emoji_only_tag_is_a_tag() {
    assert_eq!(tags("#🎉\n"), ["🎉"]);
    assert_eq!(tags("#1️⃣\n"), ["1️⃣"]);
}

#[test]
fn renaming_an_emoji_tag_keeps_bytes_outside_the_tag() {
    let source = "Outside 🎉 and inside #🎉.\n";
    let rename = TagRename::new("🎉", "🎊").unwrap();
    let edits = plan_rename(source, &rename).unwrap();
    assert_eq!(apply(source, &edits), "Outside 🎉 and inside #🎊.\n");
}
