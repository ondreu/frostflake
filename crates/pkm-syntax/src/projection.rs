use super::*;
use unicode_normalization::char::is_combining_mark;
use unicode_properties::UnicodeEmoji;
use unicode_properties::emoji::{
    is_emoji_presentation_selector, is_regional_indicator,
    is_tag_character as is_unicode_tag_character, is_text_presentation_selector, is_zwj,
};

/// A character that may continue an inline tag. Emoji components are kept
/// together, including ZWJ sequences, selectors, skin tones, and keycaps.
fn is_tag_character(ch: char) -> bool {
    ch.is_alphanumeric()
        || is_combining_mark(ch)
        || matches!(ch, '/' | '_' | '-')
        || ch.is_emoji_char_or_emoji_component()
        || is_emoji_presentation_selector(ch)
        || is_text_presentation_selector(ch)
        || is_zwj(ch)
        || is_regional_indicator(ch)
        || is_unicode_tag_character(ch)
        || ch == '\u{20E3}'
}

/// Whether what follows a `#`, a `*` or a digit makes a keycap of it.
fn is_keycap(rest: &str) -> bool {
    rest.starts_with("\u{FE0F}\u{20E3}") || rest.starts_with('\u{20E3}')
}

/// Whether a tag name has an emoji that stands on its own. A keycap sequence
/// (`1️⃣`, `#️⃣`, `*️⃣`) counts as a whole; a bare keycap base does not.
fn tag_has_emoji(tag: &str) -> bool {
    let mut chars = tag.chars().peekable();
    while let Some(ch) = chars.next() {
        // Digits, `#`, and `*` are emoji components for keycaps, not
        // standalone pictographs; only a complete keycap sequence counts.
        if matches!(ch, '#' | '*' | '0'..='9') {
            let rest: String = chars.clone().take(2).collect();
            if is_keycap(&rest) {
                return true;
            }
            continue;
        }
        if (ch.is_emoji_char() && !ch.is_emoji_component())
            || is_regional_indicator(ch)
            || is_unicode_tag_character(ch)
        {
            return true;
        }
    }
    false
}

pub(crate) struct Lines {
    starts: Vec<usize>,
    ends: Vec<usize>,
}

impl Lines {
    fn new(source: &str, input_start: usize) -> Self {
        let mut starts = vec![input_start];
        let mut ends = Vec::new();
        let bytes = source.as_bytes();
        let mut index = input_start;
        while index < bytes.len() {
            if matches!(bytes[index], b'\r' | b'\n') {
                ends.push(index);
                if bytes[index..].starts_with(b"\r\n") {
                    index += 1;
                }
                starts.push(index + 1);
            }
            index += 1;
        }
        ends.push(bytes.len());
        Self { starts, ends }
    }

    pub(crate) fn range(&self, pos: Sourcepos) -> Option<Range<usize>> {
        let first = pos.start.line.checked_sub(1)?;
        let last = pos.end.line.checked_sub(1)?;
        let start = self
            .starts
            .get(first)?
            .saturating_add(pos.start.column.checked_sub(1)?)
            .min(*self.ends.get(first)?);
        let end = self
            .starts
            .get(last)?
            .saturating_add(pos.end.column)
            .min(*self.ends.get(last)?);
        Some(start..end.max(start))
    }
}

struct Projection<'s> {
    source: &'s str,
    options: Options<'static>,
    overflow: bool,
    lines: Lines,
    tree: Tree,
    dialect: Dialect,
    max_depth: usize,
    max_nodes: usize,
}

pub(crate) fn project<'a>(
    source: &str,
    input_start: usize,
    root: &'a AstNode<'a>,
    frontmatter: Option<Range<usize>>,
    dialect: Dialect,
    max_depth: usize,
    max_nodes: usize,
) -> Tree {
    let mut p = Projection {
        source,
        options: options(dialect),
        overflow: false,
        lines: Lines::new(source, input_start),
        tree: Tree { nodes: Vec::new() },
        dialect,
        max_depth: max_depth.clamp(1, MAX_DEPTH),
        max_nodes: max_nodes.clamp(1, MAX_NODES),
    };
    if source.len() > u32::MAX as usize {
        p.push(Kind::Unknown, 0..u32::MAX as usize, None, None);
        return p.tree;
    }
    let full = 0..source.len();
    let id = p.push(Kind::Document, full.clone(), None, None);
    let mut cursor = 0;
    if source.starts_with('\u{feff}') {
        p.emit(Kind::Bom, 0..3, id);
        cursor = 3;
    }
    if let Some(range) = frontmatter {
        cursor = range.end;
        p.frontmatter(range, id, 2);
    }
    p.children(root, cursor..full.end, id, Kind::Document, 1, None);
    p.finish(id);
    if p.overflow {
        p.tree.nodes.clear();
        p.push(Kind::Unknown, full, None, None);
    }
    p.tree
}

impl Projection<'_> {
    fn push(
        &mut self,
        kind: Kind,
        range: Range<usize>,
        parent: Option<NodeId>,
        detail: Option<String>,
    ) -> NodeId {
        if self.tree.nodes.len() >= self.max_nodes {
            self.overflow = true;
            return NodeId(0);
        }
        let index = self.tree.nodes.len() as u32;
        self.tree.nodes.push(Node {
            kind,
            start: range.start as u32,
            end: range.end as u32,
            parent,
            subtree_end: index + 1,
            detail,
        });
        NodeId(index)
    }

    fn emit(&mut self, kind: Kind, range: Range<usize>, parent: NodeId) {
        if range.is_empty() {
            return;
        }
        self.push(kind, range, Some(parent), None);
    }

    fn finish(&mut self, id: NodeId) {
        self.tree.nodes[id.0 as usize].subtree_end = self.tree.nodes.len() as u32;
    }

    fn frontmatter(&mut self, range: Range<usize>, parent: NodeId, depth: usize) {
        let id = self.push(Kind::Frontmatter, range.clone(), Some(parent), None);
        if depth >= self.max_depth {
            // Past the depth cap the whole body is one opaque child: no key,
            // value, or comment tokens may appear below the boundary.
            self.emit(Kind::Unknown, range, id);
            self.finish(id);
            return;
        }
        if let Some(body) = frontmatter::malformed_body(self.source, range.clone()) {
            self.gap(range.start..body.start, id, Kind::Frontmatter);
            self.emit(Kind::Unknown, body.clone(), id);
            self.gap(body.end..range.end, id, Kind::Frontmatter);
            self.finish(id);
            return;
        }
        let mut cursor = range.start;
        for entry in frontmatter::entries(self.source, range.clone()) {
            self.gap(cursor..entry.range.start, id, Kind::Frontmatter);
            cursor = entry.range.end;
            let child = self.push(Kind::FrontmatterEntry, entry.range.clone(), Some(id), None);
            if depth + 1 >= self.max_depth {
                self.emit(Kind::Unknown, entry.range.clone(), child);
                self.finish(child);
                continue;
            }
            let mut pieces = vec![(entry.key, Kind::FrontmatterKey)];
            pieces.extend(
                entry
                    .value
                    .into_iter()
                    .map(|range| (range, Kind::FrontmatterValue)),
            );
            pieces.extend(
                entry
                    .comments
                    .into_iter()
                    .map(|range| (range, Kind::FrontmatterComment)),
            );
            pieces.sort_by_key(|(range, _)| range.start);
            let mut start = entry.range.start;
            for (piece, kind) in pieces {
                if piece.start < start {
                    continue;
                }
                self.gap(start..piece.start, child, Kind::FrontmatterEntry);
                start = piece.end;
                self.emit(kind, piece, child);
            }
            self.gap(start..cursor, child, Kind::FrontmatterEntry);
            self.finish(child);
        }
        self.gap(cursor..range.end, id, Kind::Frontmatter);
        self.finish(id);
    }

    fn children<'a>(
        &mut self,
        ast: &'a AstNode<'a>,
        range: Range<usize>,
        parent: NodeId,
        kind: Kind,
        depth: usize,
        task: Option<(Range<usize>, String)>,
    ) {
        if depth >= self.max_depth {
            // At the depth boundary the entire remaining range is one opaque
            // child of the enclosing node; no markers or text may be pushed
            // below it.
            self.emit(Kind::Unknown, range, parent);
            return;
        }
        let mut cursor = range.start;
        if let Some((task_range, state)) = task {
            self.gap(cursor..task_range.start, parent, kind);
            cursor = task_range.end;
            self.push(Kind::TaskMarker, task_range, Some(parent), Some(state));
        }
        for child in ast.children() {
            let data = child.data();
            let Some(mut span) = self.lines.range(data.sourcepos) else {
                continue;
            };
            let value = &data.value;
            if matches!(value, NodeValue::SoftBreak) {
                continue;
            }
            if matches!(value, NodeValue::LineBreak) {
                let remainder = &self.source[span.end..];
                if remainder.starts_with("\r\n") {
                    span.end += 2;
                } else if remainder.starts_with(['\r', '\n']) {
                    span.end += 1;
                }
            }
            if matches!(value, NodeValue::WikiLink(_))
                && self.source.as_bytes().get(span.start.wrapping_sub(1)) == Some(&b'!')
                && span.start > cursor
            {
                span.start -= 1;
            }
            // In a table cell the parser takes the backslash of `\|` away first,
            // so in `\\\|` it lands in the escaped backslash before it.
            let bytes = self.source.as_bytes();
            if matches!(value, NodeValue::Escaped)
                && self.source.get(span.clone()) == Some("\\\\\\")
                && bytes.get(span.end) == Some(&b'|')
            {
                span.end -= 1;
            }
            if matches!(value, NodeValue::Text(_))
                && span.start > cursor
                && bytes.get(span.start) == Some(&b'|')
                && bytes[span.start - 1] == b'\\'
            {
                span.start -= 1;
            }
            if span.start < cursor
                || span.end > range.end
                || self.source.get(span.clone()).is_none()
            {
                continue;
            }
            if span.is_empty() && !matches!(value, NodeValue::TableCell) {
                continue;
            }
            if self.overflow {
                return;
            }
            self.gap(cursor..span.start, parent, kind);
            cursor = span.end;
            if let NodeValue::Text(_) = value {
                self.text(span, parent);
                continue;
            }
            let (child_kind, detail) = match value {
                NodeValue::Math(math)
                    if math.display_math && kind == Kind::Paragraph && span == range =>
                {
                    (Kind::MathBlock, None)
                }
                _ => classify(value, &self.source[span.clone()]),
            };
            let id = self.push(child_kind, span.clone(), Some(parent), detail);
            match value {
                NodeValue::TaskItem(task) => {
                    let marker = self
                        .lines
                        .range(task.symbol_sourcepos)
                        .map(|symbol| symbol.start.saturating_sub(1)..symbol.end.saturating_add(1))
                        .filter(|marker| {
                            span.start <= marker.start
                                && marker.end <= span.end
                                && self.source.get(marker.clone()).is_some()
                        });
                    let task =
                        marker.map(|marker| (marker, task.symbol.unwrap_or(' ').to_string()));
                    self.children(child, span, id, child_kind, depth + 1, task);
                }
                NodeValue::CodeBlock(code) if code.fenced && child_kind == Kind::Fence => {
                    let open = span.start + code.fence_length.min(span.len());
                    let end = self.source[open..span.end]
                        .find(['\r', '\n'])
                        .map_or(span.end, |offset| open + offset);
                    let info = self.source[open..end].trim();
                    self.emit(Kind::Marker, span.start..open, id);
                    if !info.is_empty() {
                        let start = open + self.source[open..end].len()
                            - self.source[open..end].trim_start().len();
                        self.gap(open..start, id, Kind::Fence);
                        self.emit(Kind::FenceInfo, start..start + info.len(), id);
                        self.gap(start + info.len()..span.end, id, Kind::Fence);
                    } else {
                        self.gap(open..span.end, id, Kind::Fence);
                    }
                }
                _ => self.children(child, span, id, child_kind, depth + 1, None),
            }
            self.finish(id);
        }
        self.gap(cursor..range.end, parent, kind);
    }

    fn gap(&mut self, range: Range<usize>, parent: NodeId, context: Kind) {
        if matches!(
            context,
            Kind::Document
                | Kind::Quote
                | Kind::ListItem
                | Kind::Callout
                | Kind::FootnoteDefinition
        ) && !self.overflow
        {
            let definitions = crate::references::scan(self.source, range.clone(), &self.options);
            let mut cursor = range.start;
            for definition in definitions {
                self.gap_tokens(cursor..definition.start, parent, context);
                cursor = definition.end;
                let id = self.push(
                    Kind::ReferenceDefinition,
                    definition.clone(),
                    Some(parent),
                    None,
                );
                self.gap_tokens(definition, id, Kind::ReferenceDefinition);
                self.finish(id);
            }
            self.gap_tokens(cursor..range.end, parent, context);
        } else {
            self.gap_tokens(range, parent, context);
        }
    }

    fn gap_tokens(&mut self, range: Range<usize>, parent: NodeId, context: Kind) {
        let mut start = range.start;
        while start < range.end && !self.overflow {
            let rest = &self.source[start..range.end];
            let first = rest.chars().next().expect("nonempty gap");
            let (kind, width) = if rest.starts_with("\r\n") {
                (Kind::LineEnding, 2)
            } else if matches!(first, '\r' | '\n') {
                (Kind::LineEnding, 1)
            } else if matches!(first, ' ' | '\t') {
                (
                    Kind::Whitespace,
                    rest.bytes()
                        .take_while(|byte| matches!(byte, b' ' | b'\t'))
                        .count(),
                )
            } else if context == Kind::Frontmatter
                && let Some(comment) =
                    frontmatter::comment_range(rest.split(['\r', '\n']).next().unwrap_or_default())
            {
                (Kind::FrontmatterComment, comment.end)
            } else {
                let kind = match context {
                    Kind::Table => Kind::TableDelimiter,
                    Kind::Link | Kind::Image | Kind::Wikilink => Kind::LinkTail,
                    Kind::Unknown => Kind::Content,
                    Kind::Fence
                    | Kind::IndentedCode
                    | Kind::HtmlBlock
                    | Kind::HtmlInline
                    | Kind::Comment
                    | Kind::InlineMath
                    | Kind::MathBlock
                    | Kind::CodeSpan => Kind::Content,
                    Kind::Document | Kind::Paragraph => Kind::Text,
                    _ => Kind::Marker,
                };
                (
                    kind,
                    rest.find(['\r', '\n', ' ', '\t']).unwrap_or(rest.len()),
                )
            };
            self.emit(kind, start..start + width, parent);
            start += width;
        }
    }

    fn text(&mut self, range: Range<usize>, parent: NodeId) {
        let mut from = range.start;
        let mut field_ends = [0; 2];
        for (offset, ch) in self.source[range.clone()].char_indices() {
            let start = range.start + offset;
            if start < from {
                continue;
            }
            let rest = &self.source[start..range.end];
            let found = match ch {
                '\\' => rest
                    .as_bytes()
                    .get(1)
                    .filter(|byte| byte.is_ascii_punctuation())
                    .map(|_| (Kind::Escape, 2)),
                '&' => rest.as_bytes()[..rest.len().min(33)]
                    .iter()
                    .position(|&byte| byte == b';')
                    .filter(|end| {
                        *end <= 32
                            && rest[1..*end]
                                .bytes()
                                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'#')
                    })
                    .map(|end| (Kind::Entity, end + 1)),
                '#' if self.dialect == Dialect::Note => {
                    let previous = self.source[..start].chars().next_back();
                    let tag = &rest[1..];
                    let width = tag
                        .char_indices()
                        .find(|&(at, ch)| {
                            !is_tag_character(ch)
                                // These two belong to a tag as a keycap only: `#36/#37` names two issues.
                                || (matches!(ch, '#' | '*') && !is_keycap(&tag[at + 1..]))
                        })
                        .map_or(tag.len(), |(at, _)| at);
                    let tag = tag[..width].trim_end_matches('/');
                    // A slash makes a numeric nested tag such as 2026/12
                    // valid, as Obsidian does; a bare number, including a
                    // hyphenated date, is not a tag. An emoji or emoji-only
                    // tag is valid, including a complete keycap sequence.
                    (previous.is_none_or(|ch| {
                        !ch.is_alphanumeric() && !matches!(ch, '_' | '#' | '\\' | '/')
                    }) && (tag
                        .chars()
                        .any(|ch| ch.is_alphabetic() || matches!(ch, '_' | '/'))
                        || tag_has_emoji(tag)))
                    .then_some((Kind::Tag, tag.len() + 1))
                }
                '$' if self.dialect == Dialect::Note => {
                    // Preserve the whitespace-padded form protected by the
                    // legacy merge, within one exact, unescaped Text range.
                    let body = &rest[1..];
                    body.starts_with([' ', '\t'])
                        .then(|| body.find(['$', '\r', '\n']))
                        .flatten()
                        .filter(|&end| {
                            body.as_bytes()[end] == b'$'
                                && body[..end].ends_with([' ', '\t'])
                                && !body[..end].trim().is_empty()
                        })
                        .map(|end| (Kind::InlineMath, end + 2))
                }
                '[' | '(' if self.dialect == Dialect::Note => {
                    let (close, index) = if ch == '[' { (']', 0) } else { (')', 1) };
                    let end = &mut field_ends[index];
                    if *end <= start {
                        *end = rest[1..]
                            .find([close, '\n', '\r'])
                            .map_or(range.end, |offset| start + offset + 1);
                    }
                    if self.source.as_bytes().get(*end) == Some(&(close as u8)) && *end < range.end
                    {
                        let contents = &self.source[start + 1..*end];
                        field_key(contents).then_some((Kind::InlineField, *end - start + 1))
                    } else {
                        None
                    }
                }
                _ => None,
            };
            if let Some((kind, width)) = found {
                self.gap(from..start, parent, Kind::Paragraph);
                self.emit(kind, start..start + width, parent);
                from = start + width;
            }
        }
        self.gap(from..range.end, parent, Kind::Paragraph);
    }
}

// An embedded opener or bracket before the separator invalidates the key.
fn field_key(contents: &str) -> bool {
    for (index, byte) in contents.bytes().enumerate() {
        match byte {
            b'[' | b'(' | b']' => return false,
            b':' if contents.as_bytes().get(index + 1) == Some(&b':') => {
                return !contents[..index].trim().is_empty();
            }
            _ => {}
        }
    }
    false
}

fn classify(value: &NodeValue, raw: &str) -> (Kind, Option<String>) {
    use NodeValue as N;
    match value {
        N::Heading(heading) => (Kind::Heading, Some(heading.level.to_string())),
        N::Paragraph => (Kind::Paragraph, None),
        N::List(_) => (Kind::List, None),
        N::Item(_) | N::TaskItem(_) => (Kind::ListItem, None),
        N::BlockQuote => (Kind::Quote, None),
        N::Callout(callout) => (Kind::Callout, Some(callout.callout_type.clone())),
        N::CalloutTitle => (Kind::CalloutTitle, None),
        N::Table(_) => (Kind::Table, None),
        N::TableRow(_) => (Kind::TableRow, None),
        N::TableCell => (Kind::TableCell, None),
        N::CodeBlock(code) if code.fenced && code.closed => (Kind::Fence, Some(code.info.clone())),
        N::CodeBlock(code) if code.fenced => (Kind::Unknown, None),
        N::CodeBlock(_) => (Kind::IndentedCode, None),
        N::HtmlBlock(_) => (Kind::HtmlBlock, None),
        N::HtmlInline(_) => (Kind::HtmlInline, None),
        N::MathBlock(math) if math.closed => (Kind::MathBlock, None),
        N::MathBlock(_) => (Kind::Unknown, None),
        N::Math(_) => (Kind::InlineMath, None),
        N::LineBreak => (Kind::HardBreak, None),
        N::MultilineComment(comment) if !comment.closed => (Kind::Unknown, None),
        N::CommentInline(comment) if !comment.closed => (Kind::Unknown, None),
        N::MultilineComment(_) | N::CommentInline(_) => (Kind::Comment, None),
        N::FootnoteDefinition(note) => (Kind::FootnoteDefinition, Some(note.name.clone())),
        N::FootnoteReference(note) => (Kind::FootnoteReference, Some(note.name.clone())),
        N::ThematicBreak(_) => (Kind::ThematicBreak, None),
        N::Code(_) => (Kind::CodeSpan, None),
        N::Emph(_) => (Kind::Emphasis, None),
        N::Strong(_) => (Kind::Strong, None),
        N::Strikethrough(_) => (Kind::Strikethrough, None),
        N::Highlight => (Kind::Highlight, None),
        N::Link(link) => (Kind::Link, Some(link.url.clone())),
        N::Image(link) => (Kind::Image, Some(link.url.clone())),
        N::WikiLink(link) if raw.starts_with('!') => (Kind::Embed, Some(link.url.clone())),
        N::WikiLink(link) => (Kind::Wikilink, Some(link.url.clone())),
        N::BlockId(block) => (Kind::BlockId, Some(block.name.clone())),
        N::Escaped => (Kind::Escape, None),
        _ => (Kind::Unknown, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inline_fields_keep_the_first_closer_and_require_a_valid_key() {
        let source = "[broken [outer:: [value] suffix] (name:: value) (broken]:: value)\n\n[without a closer\nfield:: value]\n";
        let tree = parse(source);
        let fields: Vec<_> = tree
            .tokens()
            .filter(|&id| tree.kind(id) == Kind::InlineField)
            .map(|id| &source[tree.range(id)])
            .collect();
        assert_eq!(fields, ["[outer:: [value]", "(name:: value)"]);
    }

    #[test]
    fn same_line_comments_preserve_every_closer() {
        let source = "Visible %% hidden %% ".repeat(2048) + "Visible end.\n";
        let tree = parse(&source);
        let comments: Vec<_> = tree
            .nodes()
            .filter(|&id| tree.kind(id) == Kind::Comment)
            .map(|id| &source[tree.range(id)])
            .collect();
        assert_eq!(comments, vec!["%% hidden %%"; 2048]);
    }
}
