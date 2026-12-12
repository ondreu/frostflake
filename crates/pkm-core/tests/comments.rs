//! Obsidian `%%…%%` comments: the user's range rule (an empty `%%>%%` marks
//! where the commented range starts and the comment follows the range), the
//! preceding-word rule, block comments, and the byte edits that add, edit,
//! and remove them. Ranges are UTF-8 bytes.

use pkm_core::comments::{
    Comment, CommentKind, add_comment, comments, edit_comment_text, remove_comment,
};

fn one(source: &str) -> Comment {
    let found = comments(source);
    assert_eq!(found.len(), 1, "{source:?}: {found:?}");
    found.into_iter().next().unwrap()
}

#[test]
fn user_example_range_comment() {
    let source = "Second and %%>%%third word%%this is comment%% of this sentence";
    let comment = one(source);
    assert_eq!(comment.kind, CommentKind::Range);
    assert_eq!(comment.text, "this is comment");
    let range = comment.anchor.expect("range-anchored");
    assert_eq!(&source[range.clone()], "third word");
    assert_eq!(range, 16..26);
    assert_eq!(
        &source[comment.range.clone()],
        "%%this is comment%%",
        "the comment range covers the text comment only"
    );
    assert_eq!(comment.marker, Some(11..16));
    assert_eq!(comment.block, 0..source.len());
}

#[test]
fn word_anchored_comment_applies_to_the_preceding_word() {
    let source = "A sentence with plain%%a word note%% here.";
    let comment = one(source);
    assert_eq!(comment.kind, CommentKind::Word);
    assert_eq!(comment.text, "a word note");
    assert_eq!(&source[comment.anchor.clone().unwrap()], "plain");
    assert_eq!(comment.marker, None);
    assert_eq!(comment.block, 0..source.len());
}

#[test]
fn block_comment_spanning_lines_has_no_anchor() {
    let source = "First paragraph.\n\n%%\na whole-block note\nspanning lines\n%%\n\nLast.\n";
    let comment = one(source);
    assert_eq!(comment.kind, CommentKind::Block);
    assert_eq!(comment.anchor, None);
    assert_eq!(
        comment.text, "\na whole-block note\nspanning lines\n",
        "comment text keeps its line breaks"
    );
    assert_eq!(comment.block, 18..58);
    assert_eq!(
        &source[comment.block.clone()],
        "%%\na whole-block note\nspanning lines\n%%\n"
    );
}

#[test]
fn comment_markers_inside_code_are_ignored() {
    let source =
        "A `code %% not a comment %% span` keeps %%a real one%%.\n\n```\n%% fenced %%\n```\n";
    let found = comments(source);
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0].text, "a real one");
}

#[test]
fn an_unclosed_marker_is_plain_text() {
    assert!(comments("Only %% unclosed\n").is_empty());
    assert!(comments("").is_empty(), "empty source");
    assert_eq!(comments("no markers at all\n").len(), 0);
    assert!(
        comments("%%%%\n").is_empty(),
        "an empty comment alone is not a comment"
    );
}

#[test]
fn crlf_and_bom_are_preserved_and_offset_correctly() {
    let source = "\u{feff}First word%%note%% rest.\r\n\r\nSecond %%>%%range here%%why%% end.\r\n";
    let found = comments(source);
    assert_eq!(found.len(), 2, "{found:?}");
    assert_eq!(found[0].kind, CommentKind::Word);
    let word = found[0].anchor.clone().unwrap();
    assert_eq!(&source[word], "word");
    assert_eq!(found[1].kind, CommentKind::Range);
    assert_eq!(&source[found[1].anchor.clone().unwrap()], "range here");
}

#[test]
fn non_ascii_anchors_use_byte_offsets() {
    let source = "P\u{159}\u{ed}li\u{161} \u{17e}lu\u{17e}ouk\u{fd} je %%pozn\u{e1}mka%% zde.\n";
    let comment = one(source);
    assert_eq!(comment.kind, CommentKind::Word);
    assert_eq!(&source[comment.anchor.clone().unwrap()], "je");
    assert_eq!(comment.text, "pozn\u{e1}mka");
}

#[test]
fn adjacent_and_nested_cases_are_defined() {
    // Two comments on one line: the marker binds to the next real comment.
    let source = "%%>%%one%%first%% and %%>%%two%%second%%.\n";
    let found = comments(source);
    assert_eq!(found.len(), 2, "{found:?}");
    assert_eq!(&source[found[0].anchor.clone().unwrap()], "one");
    assert_eq!(&source[found[1].anchor.clone().unwrap()], "two");
    // Adjacent comments: no nesting; each marker pair is separate.
    let source = "word%%a%%%%b%%\n";
    let found = comments(source);
    assert_eq!(found.len(), 2, "{found:?}");
    assert_eq!(found[0].text, "a");
    assert_eq!(found[1].text, "b");
    // A marker with no following comment in its block stays a marker: the
    // next block's comment does not adopt it.
    let source = "%%>%%orphan marker\n\nword%%note%%\n";
    let found = comments(source);
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0].kind, CommentKind::Word);
    assert_eq!(found[0].marker, None);
}

#[test]
fn add_comment_round_trips_and_preserves_bytes_outside() {
    let source = "First para with a target here.\n\nSecond block stays.\n";
    let (start, end) = (18, 24);
    assert_eq!(&source[start..end], "target");
    let edit = add_comment(source, start, end, "check this").expect("add");
    let after = format!(
        "{}{}{}",
        &source[..edit.range.start],
        edit.replacement,
        &source[edit.range.end..]
    );
    assert_eq!(
        after,
        "First para with a %%>%%target%%check this%% here.\n\nSecond block stays.\n"
    );
    let found = comments(&after);
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0].kind, CommentKind::Range);
    assert_eq!(found[0].text, "check this");
    assert_eq!(&after[found[0].anchor.clone().unwrap()], "target");
}

#[test]
fn add_comment_refusals() {
    let source = "First `code` word%%existing%% here.\n\nNext block.\n";
    let word = |needle: &str| {
        let at = source.find(needle).unwrap();
        (at, at + needle.len())
    };
    // Inside a code span.
    let (s, e) = word("code");
    assert!(add_comment(source, s, e, "x").is_err(), "in code");
    // Overlapping an existing comment.
    let (s, e) = word("existing%%");
    assert!(add_comment(source, s, e, "x").is_err(), "overlaps comment");
    // Crossing the block boundary (blank line between the words).
    let s = source.find("here.").unwrap();
    let e = source.find("Next").unwrap() + 4;
    assert!(add_comment(source, s, e, "x").is_err(), "crosses blocks");
    // Comment text holding the marker itself.
    let (s, e) = word("First");
    assert!(
        add_comment(source, s, e, "bad %% text").is_err(),
        "marker in text"
    );
    // Empty and inverted ranges, and splits inside a character.
    assert!(add_comment(source, 5, 5, "x").is_err(), "empty range");
    assert!(add_comment(source, 9, 3, "x").is_err(), "inverted range");
    assert!(
        add_comment(source, 0, source.len() + 1, "x").is_err(),
        "past the end"
    );
    let uni = "p\u{159}ek";
    assert!(
        add_comment(uni, 0, 2, "x").is_err(),
        "splits a character at the end"
    );
    assert!(
        add_comment(uni, 2, 4, "x").is_err(),
        "starts inside a character"
    );
}

#[test]
fn edit_and_remove_comment_text() {
    let source = "Second and %%>%%third word%%this is comment%% of this sentence.\n";
    let comment = one(source);
    let edit = edit_comment_text(source, &comment, "new words").expect("edit");
    let after = format!(
        "{}{}{}",
        &source[..edit.range.start],
        edit.replacement,
        &source[edit.range.end..]
    );
    assert_eq!(
        after,
        "Second and %%>%%third word%%new words%% of this sentence.\n"
    );
    assert_eq!(one(&after).text, "new words");

    // Removing a range comment takes its marker and the anchored text stays.
    let removed = remove_comment(source, &comment).expect("remove");
    assert_eq!(removed.range, 11..source.find(" of").unwrap());
    let after = format!(
        "{}{}{}",
        &source[..removed.range.start],
        removed.replacement,
        &source[removed.range.end..]
    );
    assert_eq!(after, "Second and third word of this sentence.\n");
    assert!(comments(&after).is_empty());

    // Removing a word comment removes only the comment itself.
    let word_source = "word%%note%% rest\n";
    let word_comment = one(word_source);
    let edit = remove_comment(word_source, &word_comment).expect("remove word");
    let after = format!(
        "{}{}{}",
        &word_source[..edit.range.start],
        edit.replacement,
        &word_source[edit.range.end..]
    );
    assert_eq!(after, "word rest\n");

    // Text edits refuse the marker inside the new text.
    assert!(edit_comment_text(source, &comment, "bad %% text").is_err());
}

#[test]
fn remove_comment_refuses_forged_anchor_and_marker_offsets() {
    let source = "Second and %%>%%third word%%this is comment%% of this sentence.\n";
    let comment = one(source);
    // A forged anchor past the end of the note (host JSON can carry any
    // offsets) must be refused, not sliced.
    let mut forged = comment.clone();
    forged.anchor = Some(source.len() + 100..source.len() + 200);
    assert_eq!(
        remove_comment(source, &forged),
        Err(pkm_core::comments::CommentError::InvalidRange)
    );
    // An anchor that splits a character is refused too.
    let uni = "café %%>%%mot%%note%% fin\n";
    let uni_comment = one(uni);
    let split = uni.find('é').unwrap();
    let mut forged = uni_comment.clone();
    forged.anchor = Some(split + 1..split + 2);
    assert_eq!(
        remove_comment(uni, &forged),
        Err(pkm_core::comments::CommentError::InvalidRange)
    );
    // A marker past the comment (inverted removal range) is refused.
    let mut forged = comment.clone();
    forged.marker = Some(source.len()..source.len() + 1);
    assert_eq!(
        remove_comment(source, &forged),
        Err(pkm_core::comments::CommentError::InvalidRange)
    );
}

#[test]
fn anchored_words_split_on_punctuation() {
    let source = "Wait, really?yes%%second%% no\u{2026}done%%third%% end\n";
    let found = comments(source);
    assert_eq!(found.len(), 2, "{found:?}");
    assert_eq!(&source[found[0].anchor.clone().unwrap()], "yes");
    assert_eq!(&source[found[1].anchor.clone().unwrap()], "done");
    assert!(comments("plain text, no marks\n").is_empty());
}
