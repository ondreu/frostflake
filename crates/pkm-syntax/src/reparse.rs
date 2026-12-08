//! Windowed reparsing after a byte-range edit.
//!
//! The window is chosen at top-level block boundaries and grown over the
//! blocks within two lines of the edit. It is parsed on its own with absolute
//! byte ranges and spliced into the previous arena: node ids outside the
//! window keep their identity, nodes inside are replaced. Consumers use byte
//! ranges only, so the splice is invisible to them.
//!
//! A full parse is used whenever a windowed parse cannot be proven
//! equivalent: an edit touching a fence, frontmatter, table delimiter row or
//! Unknown block; an edit of the BOM; a document whose reference or footnote
//! definitions fall outside the window (their meaning crosses blocks); or a
//! document with no blocks.

use std::ops::Range;

use crate::{Kind, Parsed, Tree, parse_range};

/// An edit in the raw source: replace the bytes `start..end` with
/// `replacement`. Both offsets must be UTF-8 boundaries.
#[derive(Clone, Copy, Debug)]
pub struct Edit<'a> {
    pub start: usize,
    pub end: usize,
    pub replacement: &'a str,
}

/// The result of a windowed reparse.
pub struct Reparsed {
    pub parsed: Parsed,
    /// The byte range reparsed, in the new source.
    pub window: Range<usize>,
    /// Whether the whole document was parsed.
    pub full: bool,
}

/// Applies `edit` to `prev` and reparses the affected window.
pub fn reparse(prev: &Parsed, edit: Edit<'_>) -> Reparsed {
    let source = prev.source();
    let start = edit.start.min(source.len());
    let end = edit.end.min(source.len()).max(start);
    assert!(
        source.is_char_boundary(start) && source.is_char_boundary(end),
        "edit offsets must be UTF-8 boundaries"
    );
    let mut next = String::with_capacity(source.len() + edit.replacement.len());
    next.push_str(&source[..start]);
    next.push_str(edit.replacement);
    next.push_str(&source[end..]);

    let full = |next: String| Reparsed {
        window: 0..next.len(),
        parsed: Parsed::new(&next),
        full: true,
    };
    if source.is_empty() || touches_atomic_construct(source, prev.tree(), start..end) {
        return full(next);
    }
    let Some(previous_window) = window(prev.tree(), source, start..end) else {
        return full(next);
    };
    if !simple_edit(
        source,
        prev.tree(),
        &previous_window,
        start..end,
        edit.replacement,
    ) {
        return full(next);
    }
    if has_context_construct(prev.tree(), &previous_window) {
        return full(next);
    }
    if previous_window.start > 0 && source[previous_window.start..].starts_with("---") {
        return full(next);
    }
    let shift = edit.replacement.len() as isize - (end - start) as isize;
    // Selection uses the previous tree's coordinates; the fragment is parsed
    // from the new source, so its window end moves with the edit.
    let next_window = previous_window.start..(previous_window.end as isize + shift) as usize;
    let fragment = parse_range(&next, next_window.clone());
    let shifted = prev.tree().with_edit(start..end, shift);
    let tree = shifted.splice(&fragment, &next_window, 0);
    if !boundaries_ok(&next, &tree) {
        return full(next);
    }
    Reparsed {
        window: next_window,
        parsed: Parsed::from_parts(next, tree),
        full: false,
    }
}

/// Constructs whose meaning is not confined to the blocks they lie in.
fn touches_atomic_construct(source: &str, tree: &Tree, edit: Range<usize>) -> bool {
    let bom = '\u{feff}'.len_utf8();
    if source.starts_with('\u{feff}') && edit.start <= bom {
        return true;
    }
    let touches =
        |range: &Range<usize>| range.start < edit.end.max(edit.start + 1) && range.end > edit.start;
    for id in tree.nodes() {
        if !touches(&tree.range(id)) {
            continue;
        }
        if matches!(
            tree.kind(id),
            Kind::Fence
                | Kind::FenceInfo
                | Kind::Frontmatter
                | Kind::FrontmatterEntry
                | Kind::FrontmatterKey
                | Kind::FrontmatterValue
                | Kind::FrontmatterComment
                | Kind::TableDelimiter
                | Kind::Unknown
        ) {
            return true;
        }
    }
    false
}

/// The windowed path is used for the common typing case only: an insertion or
/// deletion inside one paragraph, heading or list item, with no character
/// that can start another block. Anything else is parsed in full, which is
/// always equivalent by construction.
fn simple_edit(
    source: &str,
    tree: &Tree,
    window: &Range<usize>,
    edit: Range<usize>,
    replacement: &str,
) -> bool {
    if replacement.chars().any(|c| {
        matches!(
            c,
            '\n' | '\r' | '|' | '`' | '#' | '-' | '>' | '*' | '[' | ']' | ':' | '~' | '<'
        )
    }) {
        return false;
    }
    if source[edit.clone()].contains(['\n', '\r']) && edit.start != edit.end {
        return false;
    }
    let mut blocks = tree
        .children(tree.root())
        .filter(|id| tree.range(*id).start >= window.start && tree.range(*id).end <= window.end);
    let Some(block) = blocks.next() else {
        return false;
    };
    if blocks.next().is_some() {
        return false;
    }
    matches!(
        tree.kind(block),
        Kind::Paragraph | Kind::Heading | Kind::ListItem
    )
}

fn boundaries_ok(source: &str, tree: &Tree) -> bool {
    tree.nodes().all(|id| {
        let range = tree.range(id);
        source.is_char_boundary(range.start) && source.is_char_boundary(range.end)
    })
}

/// Constructs whose parse depends on text outside their own block, or that
/// can reinterpret a neighbouring line. A note with any of them is parsed in
/// full: tables claim a header line from above, fences can stay open to the
/// end, and reference or footnote definitions change how text before them
/// resolves. Frontmatter is fine as long as the window does not touch it.
fn has_context_construct(tree: &Tree, window: &Range<usize>) -> bool {
    tree.nodes().any(|id| {
        let range = tree.range(id);
        let outside = !(range.start >= window.start && range.end <= window.end);
        match tree.kind(id) {
            Kind::Table | Kind::ReferenceDefinition | Kind::FootnoteDefinition => true,
            Kind::Fence | Kind::FenceInfo => true,
            Kind::Unknown => true,
            Kind::Frontmatter
            | Kind::FrontmatterEntry
            | Kind::FrontmatterKey
            | Kind::FrontmatterValue
            | Kind::FrontmatterComment => outside,
            _ => false,
        }
    })
}

/// The top-level byte window to reparse, or `None` for the whole document.
fn window(tree: &Tree, source: &str, edit: Range<usize>) -> Option<Range<usize>> {
    let blocks: Vec<(Range<usize>, Kind)> = tree
        .children(tree.root())
        .map(|id| (tree.range(id), tree.kind(id)))
        .collect();
    if blocks.is_empty() {
        return None;
    }
    let mut first = None;
    let mut last = None;
    for (index, (range, _)) in blocks.iter().enumerate() {
        if range.end < edit.start || range.start > edit.end.max(edit.start) {
            continue;
        }
        first.get_or_insert(index);
        last = Some(index);
    }
    let mut first = first?;
    let mut last = last?;
    // A list or quote can continue in a following block; grow over those, but
    // never over an unrelated paragraph. The window is otherwise exactly the
    // block(s) the edit touches.
    loop {
        let grew_last = last + 1 < blocks.len()
            && continues(blocks[last].1, blocks[last + 1].1)
            && blocks[last + 1].0.start <= line_end_forward(source, line_end(source, edit.end), 2);
        let grew_first = first > 0
            && continues(blocks[first - 1].1, blocks[first].1)
            && blocks[first - 1].0.end
                >= line_start_back(source, line_start(source, edit.start), 2);
        if !grew_first && !grew_last {
            break;
        }
        if grew_first {
            first -= 1;
        }
        if grew_last {
            last += 1;
        }
    }
    let start = blocks[first].0.start;
    let end = blocks[last].0.end;
    if start == 0 && end >= source.len() {
        return None;
    }
    if end <= start {
        return None;
    }
    Some(start..end)
}

fn continues(left: Kind, right: Kind) -> bool {
    matches!(left, Kind::List | Kind::ListItem | Kind::Quote)
        || matches!(right, Kind::List | Kind::ListItem | Kind::Quote)
}

fn line_start(source: &str, offset: usize) -> usize {
    let offset = offset.min(source.len());
    source[..offset]
        .rfind('\n')
        .map_or(0, |newline| newline + 1)
}

fn line_end(source: &str, offset: usize) -> usize {
    let offset = offset.min(source.len());
    source[offset..]
        .find('\n')
        .map_or(source.len(), |newline| offset + newline)
}

fn line_start_back(source: &str, mut at: usize, lines: usize) -> usize {
    for _ in 0..lines {
        if at == 0 {
            return 0;
        }
        at = line_start(source, at.saturating_sub(1));
    }
    at
}

fn line_end_forward(source: &str, mut at: usize, lines: usize) -> usize {
    for _ in 0..lines {
        if at >= source.len() {
            return source.len();
        }
        let end = line_end(source, at);
        if end >= source.len() {
            return source.len();
        }
        at = end + 1;
    }
    at
}
