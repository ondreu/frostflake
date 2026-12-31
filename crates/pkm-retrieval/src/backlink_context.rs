//! Surrounding context for a backlink (ui-review item #11, section D): the
//! plain text of the block that holds a link, trimmed to about 280
//! characters around the link, and the link's place inside that text.
//!
//! The block is the edit unit the editor already renders (`pkm_core::blocks`):
//! a paragraph, one list item, a heading line, or one table row. The
//! context is that unit's raw source text between its content start and end,
//! so a wikilink stays written as `[[Target]]` and a Markdown link as
//! `[text](Target.md)` — the highlight range then cuts the exact source
//! slice out of `context`. Block and link offsets are UTF-8 bytes in the
//! source note, BOM included; `highlight` also carries the same span in
//! UTF-16 code units of `context` for JavaScript hosts.

use std::ops::Range;

use pkm_syntax::Kind;
use serde::Serialize;

/// One link's span inside [`BacklinkContext::context`], in UTF-16 code units
/// (what JavaScript string indexes count) and in UTF-8 bytes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Highlight {
    /// Start/end in UTF-16 code units of `context`.
    pub utf16_start: usize,
    pub utf16_end: usize,
    /// Start/end in UTF-8 bytes of `context`.
    pub byte_start: usize,
    pub byte_end: usize,
}

/// The block around one backlink, trimmed for display.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct BacklinkContext {
    /// The block's plain text around the link (see the module docs), trimmed
    /// to at most about 280 characters around the link with an ellipsis
    /// marker (`…`) where text was cut. The link itself is never cut.
    pub context: String,
    /// Where the link sits inside `context`.
    pub highlight: Highlight,
    /// The block's byte range in the source note (the whole edit unit,
    /// line ending included, so `source[block_start_byte..block_end_byte]`
    /// is the unit exactly as written).
    pub block_start_byte: usize,
    pub block_end_byte: usize,
}

/// The maximum display length of [`BacklinkContext::context`], in characters,
/// marker included. Longer blocks are trimmed around the link.
pub const MAX_CONTEXT_CHARS: usize = 280;

const ELLIPSIS: char = '…'; // U+2026, one char and one UTF-16 unit.

/// Context for the link spanning `link_start..link_end` bytes in `source`.
/// The caller passes a link from [`crate::metadata::links`], so links inside
/// code, comments, and frontmatter never reach here.
/// For every link of a note use one [`Contexts`]: this one splits the whole
/// note into blocks each time.
pub fn for_link_range(source: &str, link_start: usize, link_end: usize) -> BacklinkContext {
    Contexts::new(source).link(link_start, link_end)
}

/// The contexts of one note's links; the note is split into blocks once, when
/// the first is asked for.
pub struct Contexts<'a> {
    source: &'a str,
    blocks: std::cell::OnceCell<Vec<pkm_core::blocks::Block>>,
}

impl<'a> Contexts<'a> {
    pub fn new(source: &'a str) -> Self {
        Self {
            source,
            blocks: std::cell::OnceCell::new(),
        }
    }

    /// The same as [`for_link_range`].
    pub fn link(&self, link_start: usize, link_end: usize) -> BacklinkContext {
        let blocks = self
            .blocks
            .get_or_init(|| pkm_core::blocks::blocks(self.source));
        // The blocks tile the note, so only the one the link starts in can hold it.
        let at = blocks.partition_point(|b| b.start <= link_start);
        let block = blocks[..at]
            .last()
            .filter(|b| link_end <= b.end)
            .unwrap_or_else(|| blocks.last().expect("a note is at least a blank unit"));
        let (link, unit) = (link_start..link_end, block.start..block.content_end);
        if block.kind == pkm_core::blocks::BlockKind::Table
            && let Some((row, link)) = self.row(&link)
        {
            return build(&row, 0..row.len(), link, unit);
        }
        build(
            self.source,
            block.content_start..block.content_end,
            link,
            unit,
        )
    }

    /// The table row a link is in, as text of its own: a dot between the
    /// cells, and the link's place in it. What a table writes as `\|` is a
    /// plain `|` outside of one.
    fn row(&self, link: &Range<usize>) -> Option<(String, Range<usize>)> {
        pkm_syntax::parsed::with_parsed(self.source, |parsed| {
            let tree = parsed.tree();
            let row = tree.nodes().find(|&id| {
                let range = tree.range(id);
                tree.kind(id) == Kind::TableRow
                    && range.start <= link.start
                    && link.end <= range.end
            })?;
            let plain = |range: Range<usize>| self.source[range].replace("\\|", "|");
            let (mut text, mut place) = (String::new(), None);
            for cell in tree.children(row) {
                let range = tree.range(cell);
                if tree.kind(cell) != Kind::TableCell
                    || self.source[range.clone()].trim().is_empty()
                {
                    continue;
                }
                if !text.is_empty() {
                    text.push_str(" · ");
                }
                if range.start <= link.start && link.end <= range.end {
                    text.push_str(plain(range.start..link.start).trim_start());
                    let start = text.len();
                    text.push_str(&plain(link.clone()));
                    place = Some(start..text.len());
                    text.push_str(plain(link.end..range.end).trim_end());
                } else {
                    text.push_str(plain(range).trim());
                }
            }
            Some((text, place?))
        })
    }
}

/// Context for a link in the property `key`, which is no block: the name and
/// the link. It names no bytes of the note.
pub fn in_property(key: &str, link: &crate::metadata::Link) -> BacklinkContext {
    let written = match &link.alias {
        Some(alias) => format!("[[{}|{alias}]]", link.target),
        None => format!("[[{}]]", link.target),
    };
    let context = format!("{key}: {written}");
    let start = context.len() - written.len();
    BacklinkContext {
        highlight: Highlight {
            utf16_start: context[..start].encode_utf16().count(),
            utf16_end: context.encode_utf16().count(),
            byte_start: start,
            byte_end: context.len(),
        },
        context,
        block_start_byte: 0,
        block_end_byte: 0,
    }
}

/// Context for a link range inside an already chosen block content range.
/// Used by the graph builder, which walks the parsed tree once per note.
pub fn in_block(
    source: &str,
    content: Range<usize>,
    block: Range<usize>,
    link: Range<usize>,
) -> BacklinkContext {
    build(source, content, link, block)
}

fn build(
    source: &str,
    content: Range<usize>,
    link: Range<usize>,
    block: Range<usize>,
) -> BacklinkContext {
    let raw = &source[content.clone()];
    // Char-indexed view of the block text: (byte offset in raw, char).
    let chars: Vec<(usize, char)> = raw.char_indices().collect();
    let total = chars.len();
    let link_char_start = chars.partition_point(|(at, _)| *at < link.start - content.start);
    let link_char_end = link_char_start + source[link.clone()].chars().count();

    let (win_start, win_end, cut_left, cut_right) = window(total, link_char_start, link_char_end);
    let _ = (link_char_start, link_char_end);
    let mut context = String::new();
    if cut_left {
        context.push(ELLIPSIS);
    }
    for &(_, ch) in &chars[win_start..win_end] {
        // Newlines inside a multi-line block read as spaces; a carriage
        // return is never display text on its own (CRLF endings).
        match ch {
            '\n' | '\r' => context.push(' '),
            other => context.push(other),
        }
    }
    if cut_right {
        context.push(ELLIPSIS);
    }

    let lead = usize::from(cut_left);
    let byte_start = context[..byte_of(&context, lead + (link_char_start - win_start))].len();
    let byte_end = byte_start + source[link.clone()].len();
    let utf16_start = context[..byte_start].encode_utf16().count();
    let utf16_end = utf16_start + source[link.clone()].encode_utf16().count();

    BacklinkContext {
        context,
        highlight: Highlight {
            utf16_start,
            utf16_end,
            byte_start,
            byte_end,
        },
        block_start_byte: block.start,
        block_end_byte: block.end,
    }
}

/// Byte offset of the `char_index`-th character of `text`.
fn byte_of(text: &str, char_index: usize) -> usize {
    text.char_indices()
        .nth(char_index)
        .map_or(text.len(), |(at, _)| at)
}

fn window(total: usize, link_start: usize, link_end: usize) -> (usize, usize, bool, bool) {
    let link_len = link_end - link_start;
    if total <= MAX_CONTEXT_CHARS || link_len >= MAX_CONTEXT_CHARS {
        return (0, total, false, false);
    }
    // Room for text around the link; the two markers share the budget too.
    let budget = MAX_CONTEXT_CHARS - link_len - 2;
    let mut left = budget / 2;
    let mut right = budget - left;
    if link_start < left {
        right += left - link_start;
        left = link_start;
    }
    if total - link_end < right {
        left += right - (total - link_end);
        right = total - link_end;
    }
    let start = link_start - left;
    let end = link_end + right;
    // A marker replaces at least one cut character, or the text itself fits.
    let cut_left = start > 0;
    let cut_right = end < total;
    let markers = usize::from(cut_left) + usize::from(cut_right);
    if total - link_len + markers <= MAX_CONTEXT_CHARS {
        // Everything but a marker's worth fits without cutting.
        return (0, total, false, false);
    }
    (start, end, cut_left, cut_right)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utf16_len(text: &str) -> usize {
        text.encode_utf16().count()
    }

    #[test]
    fn window_never_cuts_the_link_or_a_char() {
        for (total, start, end) in [
            (10usize, 3usize, 5usize),
            (100, 40, 60),
            (1000, 500, 510),
            (1000, 0, 5),
            (1000, 995, 1000),
            (300, 150, 160),
        ] {
            let (win_start, win_end, cut_left, cut_right) = window(total, start, end);
            assert!(
                win_start <= start && end <= win_end,
                "{total} {start} {end}"
            );
            let shown = (win_end - win_start) + usize::from(cut_left) + usize::from(cut_right);
            assert!(
                shown <= MAX_CONTEXT_CHARS
                    || win_start == 0 && win_end == total && !cut_left && !cut_right,
                "{total} {start} {end} -> {win_start}..{win_end} ({shown})"
            );
            assert_eq!(utf16_len("…"), 1);
        }
    }
}
