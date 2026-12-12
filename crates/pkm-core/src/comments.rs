//! Obsidian `%%…%%` comments and the rules that anchor them to the text
//! they annotate (user decision, December 10; `docs/ui-review-2026-12-10.md`
//! section I):
//!
//! - an empty comment `%%>%%` marks where a commented range starts, and the
//!   comment follows the range: `Second and %%>%%third word%%this is
//!   comment%% of this sentence` annotates "third word";
//! - a comment with no `%%>%%` before it in the same block applies to the
//!   preceding word;
//! - a comment spanning lines is a block comment without a range: a
//!   whole-block note.
//!
//! Comments are read from the lossless syntax tree, so a `%%` inside a code
//! span or a fenced code block is never a comment, and an unclosed `%%` is
//! plain text. All ranges are UTF-8 bytes. The write helpers produce one
//! minimal byte edit each, for [`crate::Note::apply_edit`] and the vault's
//! revision-checked write path: bytes outside the edit never change.

use std::ops::Range;

use serde::{Deserialize, Serialize};

/// One Obsidian comment: its text, where it sits, what it annotates, and the
/// block that holds it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Comment {
    /// The text between the markers, kept as written (line breaks included
    /// for a block comment).
    pub text: String,
    /// The comment's own bytes, from its opening `%%` to just past its
    /// closing `%%`.
    pub range: Range<usize>,
    /// The `%%>%%` marker that starts this comment's range, when it has one.
    pub marker: Option<Range<usize>>,
    /// The annotated bytes: the range after a marker, or the preceding word.
    /// `None` for a block comment.
    pub anchor: Option<Range<usize>>,
    /// How the comment anchors.
    pub kind: CommentKind,
    /// The containing block's byte range, as [`crate::blocks::blocks`]
    /// reports it (blank lines are units of their own, so a block's range
    /// holds no blank line around it).
    pub block: Range<usize>,
}

/// How a comment attaches to the text around it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CommentKind {
    /// Follows a `%%>%%` marker: the anchor is the text between the marker
    /// and this comment.
    Range,
    /// No marker in its block: the anchor is the preceding word.
    Word,
    /// Spans lines: a whole-block note without an anchor.
    Block,
}

impl CommentKind {
    /// The kind's name in JSON.
    pub fn name(self) -> &'static str {
        match self {
            CommentKind::Range => "range",
            CommentKind::Word => "word",
            CommentKind::Block => "block",
        }
    }
}

/// One byte edit: replace `range` with `replacement`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CommentEdit {
    pub range: Range<usize>,
    pub replacement: String,
}

/// Why a comment edit was refused. The codes are stable for hosts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CommentError {
    /// The range is empty, inverted, past the end of the note, or splits a
    /// character.
    InvalidRange,
    /// The range crosses a block boundary, covers or touches an existing
    /// comment, or sits in code.
    InvalidTarget(&'static str),
    /// The comment text holds `%%` (or is empty where a comment is needed).
    InvalidText(&'static str),
}

impl CommentError {
    /// The stable code hosts report.
    pub fn code(&self) -> &'static str {
        match self {
            CommentError::InvalidRange => "comment_invalid_range",
            CommentError::InvalidTarget(_) => "comment_invalid_target",
            CommentError::InvalidText(_) => "comment_invalid_text",
        }
    }
}

impl std::fmt::Display for CommentError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CommentError::InvalidRange => {
                formatter.write_str("comment range is empty, inverted, or outside the note")
            }
            CommentError::InvalidTarget(message) => formatter.write_str(message),
            CommentError::InvalidText(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for CommentError {}

/// One comment as the syntax tree reported it, before anchoring.
struct RawComment {
    range: Range<usize>,
}

fn raw_comments(source: &str) -> Vec<RawComment> {
    let tree = pkm_syntax::parse(source);
    let mut found = Vec::new();
    for id in tree.nodes() {
        if tree.kind(id) != pkm_syntax::Kind::Comment {
            continue;
        }
        let range = tree.range(id);
        // The tree is lossless; a comment node always carries both markers.
        if source
            .get(range.clone())
            .is_some_and(|raw| raw.len() >= 4 && raw.starts_with("%%") && raw.ends_with("%%"))
        {
            found.push(RawComment { range });
        }
    }
    found
}

fn block_of(blocks: &[crate::blocks::Block], at: usize) -> Option<crate::blocks::Block> {
    blocks
        .iter()
        .find(|block| block.start <= at && at < block.end)
        .cloned()
        .or_else(|| blocks.iter().rev().find(|block| block.start <= at).cloned())
}

/// The word ending at `end` within `within`: the run of word characters
/// (letters, numbers, underscore) immediately before `end`, stopping at
/// punctuation or whitespace. At most one word plus its trailing punctuation
/// run, so `really?yes%%…%%` anchors "yes", not "?yes".
fn preceding_word(source: &str, end: usize, within: usize) -> Option<Range<usize>> {
    let is_word = |ch: char| ch.is_alphanumeric() || ch == '_';
    let slice = &source[within..end];
    let mut last: Option<(usize, usize)> = None;
    for (at, ch) in slice.char_indices() {
        if is_word(ch) {
            last = Some((within + at, within + at + ch.len_utf8()));
        }
    }
    let (word_start0, word_end) = last?;
    let mut word_start = word_start0;
    while word_start > within {
        let prev = source[within..word_start]
            .char_indices()
            .next_back()
            .map(|(at, _)| within + at)?;
        if !is_word(source[prev..word_start].chars().next()?) {
            break;
        }
        word_start = prev;
    }
    Some(word_start..word_end)
}

/// Every comment of `source`, in order, with its anchor decided by the
/// rules in the module documentation. A `%%>%%` marker with no following
/// comment in its block annotates nothing and is not reported; a comment
/// after an unused marker still anchors by the preceding-word rule.
pub fn comments(source: &str) -> Vec<Comment> {
    let blocks = crate::blocks::blocks(source);
    let raws = raw_comments(source);
    let mut out: Vec<Comment> = Vec::with_capacity(raws.len());
    // The pending range marker of the current block, if any.
    let mut pending: Option<(Range<usize>, usize)> = None;
    for raw in raws {
        let text = &source[raw.range.start + 2..raw.range.end - 2];
        let block = block_of(&blocks, raw.range.start).unwrap_or(crate::blocks::Block {
            kind: crate::blocks::BlockKind::Paragraph,
            start: raw.range.start,
            end: raw.range.end,
            content_start: raw.range.start,
            content_end: raw.range.end,
            level: 0,
            ordered: false,
            task: None,
        });
        let block_range = block.start..block.end;
        if text == ">" || text == "> " || text == " >" {
            // A range-start marker: the next real comment of this block
            // adopts it. A second marker replaces an unused one.
            pending = Some((raw.range.clone(), block_range.end));
            continue;
        }
        if text.is_empty() {
            // `%%%%`: not a comment, and not a range marker either.
            continue;
        }
        match pending
            .take()
            .filter(|(marker, _)| marker.start >= block_range.start)
        {
            Some((marker, _)) => {
                let anchor = marker.end..raw.range.start;
                out.push(Comment {
                    text: text.to_owned(),
                    range: raw.range,
                    marker: Some(marker),
                    anchor: Some(anchor),
                    kind: CommentKind::Range,
                    block: block_range,
                });
            }
            _ => {
                if text.contains('\n') {
                    out.push(Comment {
                        text: text.to_owned(),
                        range: raw.range,
                        marker: None,
                        anchor: None,
                        kind: CommentKind::Block,
                        block: block_range,
                    });
                } else {
                    let anchor = preceding_word(source, raw.range.start, block_range.start);
                    out.push(Comment {
                        text: text.to_owned(),
                        range: raw.range,
                        marker: None,
                        anchor,
                        kind: CommentKind::Word,
                        block: block_range,
                    });
                }
            }
        }
    }
    out
}

fn code_ranges(source: &str) -> Vec<Range<usize>> {
    let tree = pkm_syntax::parse(source);
    let mut ranges = Vec::new();
    for id in tree.nodes() {
        if matches!(
            tree.kind(id),
            pkm_syntax::Kind::CodeSpan | pkm_syntax::Kind::Fence | pkm_syntax::Kind::IndentedCode
        ) {
            ranges.push(tree.range(id));
        }
    }
    ranges.sort_by_key(|range| range.start);
    ranges
}

fn check_text(text: &str) -> Result<(), CommentError> {
    if text.contains("%%") {
        return Err(CommentError::InvalidText(
            "comment text must not contain %%",
        ));
    }
    if text.trim().is_empty() {
        // An empty comment is the range marker; a comment of nothing has no
        // meaning and would read back as one.
        return Err(CommentError::InvalidText("comment text must not be empty"));
    }
    Ok(())
}

fn overlaps(a: &Range<usize>, b: &Range<usize>) -> bool {
    a.start < b.end && b.start < a.end
}

/// Plans the comment on `range`: `%%>%%` before the range and `%%text%%`
/// right after it, as one minimal edit covering the range, so applying it
/// keeps every byte outside the range (and the range's own bytes) as they
/// are. Refuses a range that crosses a block boundary, overlaps or touches
/// an existing comment, sits in code, or text that holds `%%`.
pub fn add_comment(
    source: &str,
    range_start: usize,
    range_end: usize,
    text: &str,
) -> Result<CommentEdit, CommentError> {
    check_text(text)?;
    if range_start >= range_end || range_end > source.len() {
        return Err(CommentError::InvalidRange);
    }
    if source.get(range_start..range_end).is_none() {
        return Err(CommentError::InvalidRange);
    }
    let range = range_start..range_end;
    let blocks = crate::blocks::blocks(source);
    let block = block_of(&blocks, range_start).ok_or(CommentError::InvalidRange)?;
    if range_end > block.end {
        return Err(CommentError::InvalidTarget(
            "the commented range crosses a block boundary",
        ));
    }
    for code in code_ranges(source) {
        if overlaps(&range, &code) {
            return Err(CommentError::InvalidTarget(
                "the commented range sits in code",
            ));
        }
    }
    for comment in comments(source) {
        let mut spans = vec![comment.range.clone()];
        if let Some(marker) = &comment.marker {
            spans.push(marker.clone());
        }
        for span in &spans {
            if overlaps(&range, span) || range.start == span.end || range.end == span.start {
                return Err(CommentError::InvalidTarget(
                    "the commented range overlaps an existing comment",
                ));
            }
        }
    }
    let mut replacement = String::with_capacity(range.len() + text.len() + 9);
    replacement.push_str("%%>%%");
    replacement.push_str(&source[range.clone()]);
    replacement.push_str("%%");
    replacement.push_str(text);
    replacement.push_str("%%");
    Ok(CommentEdit { range, replacement })
}

/// Plans removing `comment`: its marker (for a range comment) and the
/// comment itself go; the annotated text stays byte for byte.
pub fn remove_comment(source: &str, comment: &Comment) -> Result<CommentEdit, CommentError> {
    if source.get(comment.range.clone()).is_none() {
        return Err(CommentError::InvalidRange);
    }
    // The comment comes from host JSON (web/desktop), so its marker and
    // anchor are untrusted offsets too: validate them before slicing.
    if let Some(marker) = &comment.marker
        && source.get(marker.clone()).is_none()
    {
        return Err(CommentError::InvalidRange);
    }
    let start = comment
        .marker
        .as_ref()
        .map_or(comment.range.start, |marker| marker.start);
    if start > comment.range.end {
        return Err(CommentError::InvalidRange);
    }
    let kept = match (&comment.marker, &comment.anchor) {
        (Some(_), Some(anchor)) => source
            .get(anchor.clone())
            .ok_or(CommentError::InvalidRange)?
            .to_owned(),
        _ => String::new(),
    };
    Ok(CommentEdit {
        range: start..comment.range.end,
        replacement: kept,
    })
}

/// Plans replacing `comment`'s text with `text`; the marker, the anchor,
/// and every other byte stay. Refuses text that holds `%%`.
pub fn edit_comment_text(
    source: &str,
    comment: &Comment,
    text: &str,
) -> Result<CommentEdit, CommentError> {
    check_text(text)?;
    if source.get(comment.range.clone()).is_none() {
        return Err(CommentError::InvalidRange);
    }
    let mut replacement = String::with_capacity(text.len() + 4);
    replacement.push_str("%%");
    replacement.push_str(text);
    replacement.push_str("%%");
    Ok(CommentEdit {
        range: comment.range.clone(),
        replacement,
    })
}

/// The comments as JSON, the same for every client (native and WASM):
/// `[{"text", "start", "end", "marker_start", "marker_end", "anchor_start_byte",
/// "anchor_end_byte", "kind", "block_start", "block_end"}]`, offsets in UTF-8
/// bytes; a missing marker or anchor is `null`.
pub fn comments_json(source: &str) -> String {
    let null_or = |value: Option<usize>| match value {
        Some(value) => value.to_string(),
        None => "null".to_owned(),
    };
    let mut out = String::from("[");
    for (index, comment) in comments(source).iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        let text = serde_json::to_string(&comment.text).unwrap_or_else(|_| "\"\"".into());
        out.push_str(&format!(
            "{{\"text\":{},\"start_byte\":{},\"end_byte\":{},\"marker_start_byte\":{},\"marker_end_byte\":{},\"anchor_start_byte\":{},\"anchor_end_byte\":{},\"kind\":\"{}\",\"block_start_byte\":{},\"block_end_byte\":{}}}",
            text,
            comment.range.start,
            comment.range.end,
            null_or(comment.marker.as_ref().map(|range| range.start)),
            null_or(comment.marker.as_ref().map(|range| range.end)),
            null_or(comment.anchor.as_ref().map(|range| range.start)),
            null_or(comment.anchor.as_ref().map(|range| range.end)),
            comment.kind.name(),
            comment.block.start,
            comment.block.end,
        ));
    }
    out.push(']');
    out
}

/// The one-edit JSON the hosts return for a planned comment change:
/// `{"start_byte", "end_byte", "replacement"}`, or `{"error", "message"}`.
pub fn comment_edit_json(edit: &Result<CommentEdit, CommentError>) -> String {
    match edit {
        Ok(edit) => {
            let replacement =
                serde_json::to_string(&edit.replacement).unwrap_or_else(|_| "\"\"".into());
            format!(
                "{{\"start_byte\":{},\"end_byte\":{},\"replacement\":{}}}",
                edit.range.start, edit.range.end, replacement
            )
        }
        Err(error) => {
            let message = serde_json::to_string(&error.to_string())
                .unwrap_or_else(|_| "\"invalid comment edit\"".into());
            format!("{{\"error\":\"{}\",\"message\":{}}}", error.code(), message)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comments_json_reports_ranges_and_nulls() {
        let source = "word%%note%% and %%>%%two words%%why%%\n";
        let json = comments_json(source);
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        let items = value.as_array().unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["kind"], "word");
        assert_eq!(items[0]["text"], "note");
        assert_eq!(items[0]["anchor_start_byte"], 0);
        assert_eq!(items[0]["anchor_end_byte"], 4);
        assert!(items[0]["marker_start"].is_null());
        assert_eq!(items[1]["kind"], "range");
        assert_eq!(items[1]["text"], "why");
        assert_eq!(
            &source[items[1]["anchor_start_byte"].as_u64().unwrap() as usize
                ..items[1]["anchor_end_byte"].as_u64().unwrap() as usize],
            "two words"
        );
    }
}
