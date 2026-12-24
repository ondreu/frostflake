use std::ops::Range;

use pkm_core::blocks::{Block, BlockKind, blocks};
use pkm_syntax::{Kind, NodeId, Tree};

pub fn compare(source: &str) -> serde_json::Value {
    let tree = pkm_syntax::parse(source);
    let mut projector = Projector {
        source,
        tree: &tree,
        cursor: 0,
        units: Vec::new(),
    };
    for node in tree.children(tree.root()) {
        projector.project(node, false);
    }
    projector.gap(source.len());
    let tuple = |kind, unit: Range<usize>, content: Range<usize>| {
        serde_json::json!([kind, unit.start, unit.end, content.start, content.end])
    };
    let old: Vec<_> = blocks(source)
        .into_iter()
        .map(|block: Block| {
            tuple(
                block.kind.name(),
                block.start..block.end,
                block.content_start..block.content_end,
            )
        })
        .collect();
    let projected: Vec<_> = projector
        .units
        .into_iter()
        .map(|(kind, unit, content)| tuple(kind, unit, content))
        .collect();
    serde_json::json!({ "legacy": old, "projected": projected })
}

struct Projector<'a> {
    source: &'a str,
    tree: &'a Tree,
    cursor: usize,
    units: Vec<(&'static str, Range<usize>, Range<usize>)>,
}

impl Projector<'_> {
    fn project(&mut self, node: NodeId, in_item: bool) {
        use BlockKind as B;
        let kind = self.tree.kind(node);
        let range = self.tree.range(node);
        let unit = match kind {
            Kind::Bom => B::Bom,
            Kind::Frontmatter => B::Frontmatter,
            Kind::Heading => B::Heading,
            Kind::Paragraph if in_item => B::ListParagraph,
            Kind::Paragraph => B::Paragraph,
            Kind::List => {
                for item in self
                    .tree
                    .children(node)
                    .filter(|id| self.tree.kind(*id) == Kind::ListItem)
                {
                    self.project(item, in_item);
                }
                return;
            }
            Kind::ListItem => {
                self.item(node, range);
                return;
            }
            Kind::Quote | Kind::Callout => B::Quote,
            Kind::Table => B::Table,
            Kind::Fence => B::Fence,
            Kind::IndentedCode => B::IndentedCode,
            Kind::HtmlBlock => B::Html,
            Kind::ThematicBreak => B::Rule,
            Kind::ReferenceDefinition => B::Reference,
            Kind::Comment | Kind::MathBlock | Kind::FootnoteDefinition | Kind::Unknown => {
                let name = match kind {
                    Kind::Comment => "comment",
                    Kind::MathBlock => "math_block",
                    Kind::FootnoteDefinition => "footnote_definition",
                    _ => "unknown",
                };
                self.push(name, range, None);
                return;
            }
            _ => return,
        };
        let start = range.start;
        let end = range.end;
        let content = match kind {
            Kind::Bom => Some(range.clone()),
            Kind::Frontmatter => {
                let snippet = self.source[range.clone()].trim_end_matches(['\r', '\n']);
                let (first_end, after_first) = line_end(self.source, start);
                let last_start = start + snippet.rfind(['\r', '\n']).map_or(0, |at| at + 1);
                Some(after_first.min(last_start)..last_start.max(first_end))
            }
            Kind::Heading => {
                let (first_end, _) = line_end(self.source, start);
                let first = &self.source[start..first_end];
                let marker_len = first.bytes().take_while(|byte| *byte == b'#').count();
                if marker_len > 0 && first[marker_len..].starts_with([' ', '\t'])
                    || first.len() == marker_len
                {
                    Some(
                        first_end - first[marker_len..].trim_start_matches([' ', '\t']).len()
                            ..first_end,
                    )
                } else {
                    let underline = line_start(self.source, end);
                    let body =
                        self.source[start..underline.max(start)].trim_end_matches(['\r', '\n']);
                    Some(start..start + body.len())
                }
            }
            Kind::Paragraph | Kind::Quote | Kind::Callout => {
                Some(start..line_end(self.source, end).0)
            }
            _ => None,
        };
        self.push(unit.name(), range, content);
    }

    fn item(&mut self, node: NodeId, range: Range<usize>) {
        let start = range.start;
        let first = &self.source[start..line_end(self.source, start).0];
        let marker_len = first.bytes().take_while(u8::is_ascii_digit).count() + 1;
        let content = first.get(marker_len..).unwrap_or_default();
        let leading = content.len() - content.trim_start_matches([' ', '\t']).len();
        let mut content_start =
            start + marker_len.min(first.len()) + if leading > 4 { 1 } else { leading };
        let mut nested = Vec::new();
        let mut first_block = true;
        for child in self.tree.children(node) {
            let at = self.tree.range(child);
            let kind = self.tree.kind(child);
            match kind {
                Kind::TaskMarker => {
                    let after = &self.source[at.end..line_end(self.source, at.end).0];
                    content_start = at.end + usize::from(after.starts_with([' ', '\t']));
                }
                Kind::List => nested.push(child),
                Kind::Paragraph
                | Kind::IndentedCode
                | Kind::Quote
                | Kind::Callout
                | Kind::Fence
                | Kind::Heading
                | Kind::Comment
                | Kind::MathBlock
                | Kind::HtmlBlock => {
                    if !first_block && line_start(self.source, at.start) > start {
                        nested.push(child);
                    }
                    first_block = false;
                }
                _ => {}
            }
        }
        let end = match nested.first() {
            None => range.end,
            Some(&child) => {
                let at = line_start(self.source, self.tree.range(child).start);
                start
                    + self.source[start..at.max(start)]
                        .trim_end_matches(['\r', '\n', ' ', '\t'])
                        .len()
            }
        };
        let content_end = line_end(self.source, end).0.max(content_start);
        self.push(
            BlockKind::ListItem.name(),
            start..end,
            Some(content_start..content_end),
        );
        for child in nested {
            self.project(child, true);
        }
    }

    fn gap(&mut self, next: usize) {
        if self.cursor >= next {
            return;
        }
        let start = self.cursor;
        self.cursor = next;
        let is_blank = self.source[start..next]
            .bytes()
            .all(|byte| byte.is_ascii_whitespace());
        let (kind, content) = if is_blank {
            (BlockKind::Blank.name(), start..start)
        } else {
            ("unclassified", start..next)
        };
        self.units.push((kind, start..next, content));
    }

    fn push(&mut self, kind: &'static str, range: Range<usize>, content: Option<Range<usize>>) {
        if range.is_empty() {
            return;
        }
        let line = line_start(self.source, range.start).max(self.cursor);
        let start = if line <= range.start
            && self.source[line..range.start]
                .bytes()
                .all(|byte| matches!(byte, b' ' | b'\t'))
        {
            line
        } else {
            range.start
        };
        self.gap(start);
        let (text_end, end) = if kind == BlockKind::Bom.name() {
            (range.end, range.end)
        } else if self
            .source
            .as_bytes()
            .get(range.end.wrapping_sub(1))
            .is_some_and(|byte| matches!(byte, b'\r' | b'\n'))
        {
            (
                start
                    + self.source[start..range.end]
                        .trim_end_matches(['\r', '\n'])
                        .len(),
                range.end,
            )
        } else {
            let (line_text_end, line_end) = line_end(self.source, range.end);
            if self.source[range.end..line_text_end]
                .bytes()
                .all(|byte| matches!(byte, b' ' | b'\t'))
            {
                (line_text_end, line_end)
            } else {
                (range.end, range.end)
            }
        };
        assert!(self.cursor <= start && start <= end);
        let content = content.unwrap_or(start..text_end);
        let content = content.start.clamp(start, end)..content.end.clamp(start, end);
        self.units.push((kind, start..end, content));
        self.cursor = end;
    }
}

fn line_start(source: &str, at: usize) -> usize {
    source[..at]
        .rfind(['\r', '\n'])
        .map_or(0, |index| index + 1)
}

fn line_end(source: &str, at: usize) -> (usize, usize) {
    let Some(offset) = source[at..].find(['\r', '\n']) else {
        return (source.len(), source.len());
    };
    let text_end = at + offset;
    let newline_len = if source[text_end..].starts_with("\r\n") {
        2
    } else {
        1
    };
    (text_end, text_end + newline_len)
}
