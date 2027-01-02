//! Consumer queries over a parsed tree: links, tags, tasks, headings, and the
//! prose spans a merge may touch. These are the phase B entry points; no
//! existing consumer uses them yet.

use std::ops::Range;

use crate::{Kind, NodeId, Tree};

/// A link or embed in the note body.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LinkKind {
    /// `[[target]]`
    Wiki,
    /// `![[target]]`
    Embed,
    /// `[text](target)`
    Markdown,
    /// `![alt](target)`
    Image,
}

/// A link found in the note, with its target, alias, subpath, and byte range.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LinkQuery {
    pub kind: LinkKind,
    /// The target without the alias or subpath, as written (Markdown targets
    /// keep their escapes; the `\` of a table's `\|` is not part of it).
    pub target: String,
    /// The `|alias` of a wikilink/embed, or the label of a Markdown link.
    pub alias: Option<String>,
    /// The subpath after `#`, without the `#`; a block subpath keeps `^`.
    pub subpath: Option<String>,
    /// The whole link, brackets included.
    pub range: Range<usize>,
}

/// An inline `#tag`; the range includes the `#` and the name excludes it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TagQuery {
    pub name: String,
    pub range: Range<usize>,
}

/// A `[state]` marker at the start of a list item; the range covers the
/// marker, brackets included.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TaskQuery {
    pub state: char,
    pub range: Range<usize>,
}

/// A heading: its level, plain text, and full byte range (setext headings
/// include the underline line).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HeadingQuery {
    pub level: u8,
    pub text: String,
    pub range: Range<usize>,
    /// It stands in a quote or callout, so nothing below it is its section.
    pub quoted: bool,
}

/// What stands between `[[` and `]]`, cut at its first `|`. In a table that
/// `|` is written `\|`: the backslash belongs to the table, not to the target.
pub fn split_alias(inner: &str) -> (&str, Option<&str>) {
    match inner.split_once('|') {
        Some((target, alias)) => (target.strip_suffix('\\').unwrap_or(target), Some(alias)),
        None => (inner, None),
    }
}

/// Links in source order: wikilinks, embeds, and Markdown links and images.
/// Links inside code, comments, math, and frontmatter are not in the tree as
/// links, so they never appear here.
pub fn links(source: &str, tree: &Tree) -> Vec<LinkQuery> {
    let mut found = Vec::new();
    for id in tree.nodes() {
        let range = tree.range(id);
        match tree.kind(id) {
            Kind::Wikilink | Kind::Embed => {
                let raw = &source[range.clone()];
                let embed = raw.starts_with("![[");
                let Some(inner) = raw
                    .strip_prefix("![[")
                    .or_else(|| raw.strip_prefix("[["))
                    .and_then(|inner| inner.strip_suffix("]]"))
                else {
                    continue;
                };
                let (target, alias) = split_alias(inner);
                let alias = alias.map(|alias| alias.trim().to_owned());
                let (target, subpath) = match target.split_once('#') {
                    Some((note, rest)) => (note.trim().to_owned(), Some(rest.trim().to_owned())),
                    None => (target.trim().to_owned(), None),
                };
                found.push(LinkQuery {
                    kind: if embed {
                        LinkKind::Embed
                    } else {
                        LinkKind::Wiki
                    },
                    target,
                    alias,
                    subpath,
                    range,
                });
            }
            Kind::Link | Kind::Image => {
                let Some(raw_target) = tree.detail(id).map(str::to_owned) else {
                    continue;
                };
                let (target, subpath) = match raw_target.split_once('#') {
                    Some((note, rest)) => (note.to_owned(), Some(rest.to_owned())),
                    None => (raw_target, None),
                };
                found.push(LinkQuery {
                    kind: if tree.kind(id) == Kind::Image {
                        LinkKind::Image
                    } else {
                        LinkKind::Markdown
                    },
                    target,
                    alias: markdown_label(&source[range.clone()]),
                    subpath,
                    range,
                });
            }
            _ => {}
        }
    }
    found
}

/// Where the `](` of a Markdown link or image is, nested brackets, code and
/// escapes respected; `None` for a link of another form.
fn label_end(raw: &str) -> Option<usize> {
    let from = if raw.starts_with('!') { 1 } else { 0 };
    if !raw[from..].starts_with('[') {
        return None;
    }
    let mut depth = 0usize;
    let mut escaped = false;
    for (index, character) in raw.char_indices().skip(from + 1) {
        if escaped {
            escaped = false;
            continue;
        }
        match character {
            '\\' => escaped = true,
            '[' => depth += 1,
            ']' if depth == 0 => {
                if raw[index + 1..].starts_with('(') {
                    return Some(index);
                }
            }
            ']' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    None
}

/// The label of a Markdown link or image: the source between the brackets.
fn markdown_label(raw: &str) -> Option<String> {
    let from = if raw.starts_with('!') { 2 } else { 1 };
    let label = raw[from..label_end(raw)?].trim();
    (!label.is_empty()).then(|| label.to_owned())
}

/// Where the file part of a link's target stands in `raw`, the whole link as
/// written: without heading, alias, title and the spaces around it. The flag
/// says that it is written as `<…>`. `None` when the link names its target
/// elsewhere (`[a][b]`, `<https://…>`). The one rule for whoever rewrites a
/// link.
pub fn target_range(raw: &str) -> Option<(Range<usize>, bool)> {
    let (from, target, angle) = if let Some(open) = ["![[", "[["]
        .into_iter()
        .find(|open| raw.starts_with(open))
        .map(str::len)
    {
        let inner = raw[open..].strip_suffix("]]")?;
        (open, split_alias(inner).0, false)
    } else {
        let open = label_end(raw)? + 2;
        let inner = raw[open..].strip_suffix(')')?;
        let open = open + inner.len() - inner.trim_start().len();
        let inner = inner.trim();
        match inner
            .strip_prefix('<')
            .and_then(|rest| rest.split_once('>'))
        {
            Some((target, _)) => (open + 1, target, true),
            None => {
                // A title after the target (`(A.md "Title")`) is not part of it.
                let title = inner
                    .char_indices()
                    .zip(inner.chars().skip(1))
                    .find(|((_, space), next)| {
                        space.is_whitespace() && matches!(next, '"' | '\'' | '(')
                    })
                    .map_or(inner.len(), |((at, _), _)| at);
                (open, &inner[..title], false)
            }
        }
    };
    let file = &target[..target.find('#').unwrap_or(target.len())];
    let from = from + file.len() - file.trim_start().len();
    Some((from..from + file.trim().len(), angle))
}

/// Inline tags in source order, without frontmatter (YAML values are not
/// tags in the tree; the metadata consumer reads those separately).
pub fn tags(source: &str, tree: &Tree) -> Vec<TagQuery> {
    // `[[#Heading]]` is a link to a heading in the same note, not a tag;
    // nothing inside a wikilink or embed is a tag.
    let links: Vec<Range<usize>> = tree
        .nodes()
        .filter(|id| matches!(tree.kind(*id), Kind::Wikilink | Kind::Embed))
        .map(|id| tree.range(id))
        .collect();
    tree.nodes()
        .filter(|id| tree.kind(*id) == Kind::Tag)
        .filter(|id| {
            let range = tree.range(*id);
            !links
                .iter()
                .any(|link| link.start <= range.start && range.end <= link.end)
        })
        .map(|id| {
            let range = tree.range(id);
            TagQuery {
                name: source[range.clone()].trim_start_matches('#').to_owned(),
                range,
            }
        })
        .collect()
}

/// Task markers at the start of list items, in source order.
pub fn tasks(_source: &str, tree: &Tree) -> Vec<TaskQuery> {
    tree.nodes()
        .filter(|id| tree.kind(*id) == Kind::TaskMarker)
        .map(|id| TaskQuery {
            state: tree
                .detail(id)
                .and_then(|detail| detail.chars().next())
                .unwrap_or(' '),
            range: tree.range(id),
        })
        .collect()
}

/// Headings in source order, with their level and plain text.
pub fn headings(source: &str, tree: &Tree) -> Vec<HeadingQuery> {
    tree.nodes()
        .filter(|id| tree.kind(*id) == Kind::Heading)
        .filter_map(|id| {
            let range = tree.range(id);
            let raw = source.get(range.clone())?;
            Some(HeadingQuery {
                level: tree.detail(id)?.parse().ok()?,
                text: heading_text(raw),
                range,
                quoted: above(tree, id, is_quote) > 0,
            })
        })
        .collect()
}

/// Where the heading of the first level that opens a note stands, right after
/// its properties: the note's title.
pub fn opening_heading(source: &str, tree: &Tree) -> Option<Range<usize>> {
    let start = crate::front::block(source).map_or_else(
        || source.len() - source.trim_start_matches('\u{feff}').len(),
        |block| block.end(),
    );
    let first = tree.children(tree.root()).find(|id| {
        let end = tree.range(*id).end;
        end > start && !source[start..end].trim().is_empty()
    })?;
    (tree.kind(first) == Kind::Heading && tree.detail(first) == Some("1"))
        .then(|| tree.range(first))
}

/// Whether a note opens with its own title.
pub fn opens_with_title(source: &str) -> bool {
    opening_heading(source, &crate::parse(source)).is_some()
}

/// The plain text of a heading: the first line without the ATX marker or the
/// closing hashes, or the first line of a setext heading.
fn heading_text(raw: &str) -> String {
    let line = raw.lines().next().unwrap_or(raw).trim_end_matches('\r');
    let line = line.trim_start();
    let text = if let Some(rest) = line.strip_prefix('#') {
        let rest = rest.trim_start_matches('#').trim_start();
        let trimmed = rest.trim_end();
        // A closing sequence only counts when a space separates it from the
        // text; `C#` keeps its hash.
        let without_hashes = trimmed.trim_end_matches('#');
        if without_hashes.len() != trimmed.len() && without_hashes.ends_with([' ', '\t']) {
            without_hashes.trim_end()
        } else {
            trimmed
        }
    } else {
        line.trim_end()
    };
    text.to_owned()
}

/// What a reader sees of `range`: the words without the Markdown around them.
/// A link reads as its label, or as the note and heading it names; code and
/// math keep their text; comments, fields, footnote marks, HTML tags and block
/// names say nothing; the cells of a table's row are set apart by a dot. One
/// space stands for every gap.
pub fn words(source: &str, tree: &Tree, range: Range<usize>) -> String {
    words_in(source, tree, range, false)
}

/// `in_cell`: the range is a table's cell. A row of one cell and no `|` takes the
/// same place as its cell, and would be read inside it again without end.
fn words_in(source: &str, tree: &Tree, range: Range<usize>, in_cell: bool) -> String {
    let mut out = String::new();
    let mut from = range.start;
    for id in tree.nodes() {
        let node = tree.range(id);
        if node.start < from || node.end > range.end {
            continue;
        }
        let raw = &source[node.clone()];
        match tree.kind(id) {
            Kind::Wikilink | Kind::Embed => push_link_words(&mut out, raw),
            Kind::CodeSpan => {
                // Code in a table has every `|` written as `\|`.
                let cell = above(tree, id, |kind| kind == Kind::TableCell) > 0;
                let code = raw.trim_matches('`');
                for (at, part) in code.split('|').enumerate() {
                    if at > 0 {
                        out.push('|');
                    }
                    let last = cell && at < code.matches('|').count();
                    out.push_str(part.strip_suffix('\\').filter(|_| last).unwrap_or(part));
                }
            }
            Kind::InlineMath => out.push_str(raw.trim_matches('$')),
            Kind::Escape => out.push_str(&raw[1..]),
            Kind::Content => out.push_str(&raw[quote_marks(source, tree, id)..]),
            Kind::Text | Kind::Tag | Kind::Entity => out.push_str(raw),
            Kind::TableRow if !in_cell => {
                let mut first = true;
                for cell in tree.children(id) {
                    if tree.kind(cell) != Kind::TableCell {
                        continue;
                    }
                    let said = words_in(source, tree, tree.range(cell), true);
                    if !said.is_empty() {
                        if !first {
                            out.push_str(" \u{b7} ");
                        }
                        first = false;
                        out.push_str(&said);
                    }
                }
            }
            Kind::Whitespace | Kind::LineEnding | Kind::SoftBreak | Kind::HardBreak => {
                out.push(' ');
            }
            Kind::Marker
            | Kind::LinkTail
            | Kind::TaskMarker
            | Kind::Comment
            | Kind::InlineField
            | Kind::FootnoteReference
            | Kind::HtmlInline
            | Kind::HtmlBlock
            | Kind::BlockId
            | Kind::TableDelimiter
            | Kind::Frontmatter
            | Kind::FenceInfo => {}
            // The words are in the nodes inside it.
            _ => continue,
        }
        from = node.end;
    }
    one_spaced(&out)
}

fn one_spaced(text: &str) -> String {
    let mut out = String::new();
    for word in text.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    out
}

/// The words of one line of Markdown that stands on its own, such as a task's
/// text: a `#` or `1.` it begins with is part of what it says.
pub fn line_words(line: &str) -> String {
    // Without any mark there is nothing to read.
    if !line.bytes().any(|byte| byte.is_ascii_punctuation()) {
        return one_spaced(line);
    }
    let source = format!("a {line}");
    words(&source, &crate::parse(&source), 2..source.len())
}

/// How many of the nodes around `id` are of a kind.
fn above(tree: &Tree, id: NodeId, wanted: fn(Kind) -> bool) -> usize {
    let mut count = 0;
    let mut node = tree.parent(id);
    while let Some(id) = node {
        count += usize::from(wanted(tree.kind(id)));
        node = tree.parent(id);
    }
    count
}

fn is_quote(kind: Kind) -> bool {
    matches!(kind, Kind::Quote | Kind::Callout)
}

/// How many of the first bytes of a piece of code are the `>` of the quotes it
/// stands in: the tree keeps the lines of a block of code whole.
fn quote_marks(source: &str, tree: &Tree, id: NodeId) -> usize {
    let start = tree.range(id).start;
    if !source[start..].starts_with('>') {
        return 0;
    }
    // Those already read on this line, when nothing else stands before.
    let mut read = 0;
    for byte in source[..start]
        .bytes()
        .rev()
        .take_while(|byte| *byte != b'\n')
    {
        match byte {
            b'>' => read += 1,
            b' ' | b'\t' => {}
            _ => return 0,
        }
    }
    let marks = source[start..tree.range(id).end]
        .bytes()
        .take_while(|byte| *byte == b'>')
        .count();
    marks.min(above(tree, id, is_quote).saturating_sub(read))
}

/// Where the lines start that open or close a block of code: they are no text.
pub fn fence_lines(source: &str, tree: &Tree) -> Vec<usize> {
    let line_start = |at: usize| source[..at].rfind('\n').map_or(0, |at| at + 1);
    let mut lines = Vec::new();
    for id in tree.nodes() {
        let range = tree.range(id);
        let raw = source[range.clone()].trim_end();
        // One that is never closed is no block the tree knows by its name.
        let open =
            tree.kind(id) == Kind::Unknown && (raw.starts_with("```") || raw.starts_with("~~~"));
        if tree.kind(id) != Kind::Fence && !open {
            continue;
        }
        let Some(mark) = raw.chars().next() else {
            continue;
        };
        let length = raw.chars().take_while(|next| *next == mark).count();
        lines.push(line_start(range.start));
        if let Some(last) = raw.rfind('\n') {
            let text = raw[last + 1..].trim_start_matches([' ', '\t', '>']);
            if text.len() >= length && text.chars().all(|next| next == mark) {
                lines.push(range.start + last + 1);
            }
        }
    }
    lines
}

/// What a wikilink or embed says: its label, or the note and heading it names.
fn push_link_words(out: &mut String, raw: &str) {
    let inner = raw
        .trim_start_matches('!')
        .trim_matches(|mark| mark == '[' || mark == ']');
    let (target, label) = split_alias(inner);
    let size = |part: &str| {
        part.split('x')
            .all(|side| !side.is_empty() && side.bytes().all(|byte| byte.is_ascii_digit()))
    };
    if let Some(label) = label.map(str::trim) {
        let label = match label.rfind('|') {
            Some(at) if size(label[at + 1..].trim()) => label[..at].trim_end_matches('\\'),
            _ => label,
        };
        if !label.is_empty() && !(raw.starts_with('!') && size(label)) {
            return out.push_str(label);
        }
    }
    let from = out.len();
    for (at, place) in target.split('#').map(str::trim).enumerate() {
        let place = if at == 0 {
            let name = place.rfind('/').map_or(place, |slash| &place[slash + 1..]);
            name.strip_suffix(".md").unwrap_or(name)
        } else if place.starts_with('^') {
            continue;
        } else {
            place
        };
        if !place.is_empty() {
            if out.len() > from {
                out.push_str(" \u{203a} ");
            }
            out.push_str(place);
        }
    }
}

/// The byte spans a word-level merge may touch: prose text in paragraphs,
/// headings, and list items, excluding code, math, comments, frontmatter,
/// HTML, tables, and unknown input. The spans are sorted, non-overlapping,
/// and merged when adjacent.
pub fn prose_ranges(_source: &str, tree: &Tree) -> Vec<Range<usize>> {
    let mut spans: Vec<Range<usize>> = Vec::new();
    for token in tree.tokens() {
        if !matches!(
            tree.kind(token),
            Kind::Text | Kind::Whitespace | Kind::LineEnding
        ) {
            continue;
        }
        if !is_prose(tree, token) {
            continue;
        }
        let range = tree.range(token);
        match spans.last_mut() {
            Some(last) if last.end == range.start => last.end = range.end,
            _ => spans.push(range),
        }
    }
    spans
}

/// A token belongs to prose when it sits inside a paragraph, heading, or
/// callout title and no excluded construct encloses it.
fn is_prose(tree: &Tree, token: NodeId) -> bool {
    let mut in_prose_block = false;
    let mut current = tree.parent(token);
    while let Some(id) = current {
        match tree.kind(id) {
            Kind::Paragraph | Kind::Heading | Kind::CalloutTitle | Kind::ListItem => {
                in_prose_block = true;
            }
            Kind::Fence
            | Kind::IndentedCode
            | Kind::CodeSpan
            | Kind::MathBlock
            | Kind::InlineMath
            | Kind::Comment
            | Kind::Frontmatter
            | Kind::HtmlBlock
            | Kind::HtmlInline
            | Kind::Table
            | Kind::TableRow
            | Kind::TableCell
            | Kind::Unknown => return false,
            _ => {}
        }
        current = tree.parent(id);
    }
    in_prose_block
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse;

    const NOTE: &str = concat!(
        "---\n",
        "title: Plan\n",
        "---\n",
        "# Heading\n",
        "\n",
        "A [[Note|alias]] and [[Other#Part]] and ![img](pic.png) and [link](target.md). #tag\n",
        "\n",
        "- [x] Done #done\n",
        "\n",
        "```\n",
        "#code [[No]]\n",
        "```\n",
        "\n",
        "$$\n",
        "#math\n",
        "$$\n",
        "\n",
        "%% #hidden %%\n",
    );

    /// It read such a row inside its own cell without end, until the stack was
    /// full and the app was gone.
    #[test]
    fn a_row_that_is_one_cell_is_read_once() {
        for note in [
            "a | b\n--- | ---\nalone\n| x |\n",
            "| a |\n| - |\nalone\n",
            "| a |\n| - |\n alone **word** \n> text\n",
            "- | a |\n  | - |\n  alone\n",
        ] {
            let tree = parse(note);
            let read = words(note, &tree, 0..note.len());
            assert!(read.contains("alone"), "{note:?}: {read}");
            let at = note.find("alone").unwrap();
            assert_eq!(words(note, &tree, at..at + 5), "alone", "{note:?}");
        }
    }

    #[test]
    fn links_keep_their_target_alias_subpath_and_range() {
        let tree = parse(NOTE);
        let found = links(NOTE, &tree);
        assert_eq!(found.len(), 4, "{found:?}");
        assert_eq!(found[0].kind, LinkKind::Wiki);
        assert_eq!(found[0].target, "Note");
        assert_eq!(found[0].alias.as_deref(), Some("alias"));
        assert_eq!(found[0].subpath, None);
        assert_eq!(&NOTE[found[0].range.clone()], "[[Note|alias]]");
        assert_eq!(found[1].target, "Other");
        assert_eq!(found[1].subpath.as_deref(), Some("Part"));
        assert_eq!(&NOTE[found[1].range.clone()], "[[Other#Part]]");
        assert_eq!(found[2].kind, LinkKind::Image);
        assert_eq!(found[2].target, "pic.png");
        assert_eq!(found[2].alias.as_deref(), Some("img"));
        assert_eq!(found[3].kind, LinkKind::Markdown);
        assert_eq!(found[3].target, "target.md");
        assert_eq!(found[3].subpath, None);
        assert_eq!(found[3].alias.as_deref(), Some("link"));
        let with_fragment = "See [steps](Procedures/Spill%20kit.md#Steps).\n";
        let tree = parse(with_fragment);
        let found = links(with_fragment, &tree);
        assert_eq!(found[0].target, "Procedures/Spill%20kit.md");
        assert_eq!(found[0].subpath.as_deref(), Some("Steps"));
    }

    #[test]
    fn tags_are_inline_only_and_tasks_keep_their_state() {
        let tree = parse(NOTE);
        let tags = tags(NOTE, &tree);
        assert_eq!(
            tags.iter().map(|tag| tag.name.as_str()).collect::<Vec<_>>(),
            ["tag", "done"]
        );
        for tag in &tags {
            assert!(NOTE[tag.range.clone()].starts_with('#'));
        }
        assert_eq!(
            super::tags(
                "A [[#Top]] link and [[Note#Part]] plus #real.\n",
                &parse("A [[#Top]] link and [[Note#Part]] plus #real.\n")
            )
            .iter()
            .map(|tag| tag.name.as_str())
            .collect::<Vec<_>>(),
            ["real"]
        );
        let tasks = tasks(NOTE, &tree);
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].state, 'x');
        assert_eq!(&NOTE[tasks[0].range.clone()], "[x]");
    }

    #[test]
    fn headings_carry_level_text_and_range() {
        let tree = parse(NOTE);
        let found = headings(NOTE, &tree);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0].level, 1);
        assert_eq!(found[0].text, "Heading");
        assert!(NOTE[found[0].range.clone()].starts_with("# Heading"));

        let setext = "Title\n-----\n\nBody.\n";
        let tree = parse(setext);
        let found = headings(setext, &tree);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].level, 2);
        assert_eq!(found[0].text, "Title");
        assert!(setext[found[0].range.clone()].contains("-----"));
    }

    #[test]
    fn prose_skips_code_math_comments_and_frontmatter() {
        let tree = parse(NOTE);
        let spans = prose_ranges(NOTE, &tree);
        let text: String = spans.iter().map(|range| &NOTE[range.clone()]).collect();
        assert!(text.contains("A "), "{text:?}");
        assert!(text.contains("Done"), "{text:?}");
        // List item text (including a task line's text) is prose too.
        let list = "A list:\n\n- [ ] Order filters\n";
        assert!(
            !super::prose_ranges(list, &parse(list)).is_empty(),
            "list text must be prose"
        );
        for excluded in ["title:", "```", "#code", "#math", "#hidden", "[x]"] {
            assert!(!text.contains(excluded), "{excluded} leaked into {text:?}");
        }
        for pair in spans.windows(2) {
            assert!(
                pair[0].end < pair[1].start,
                "spans must not touch or overlap"
            );
        }
    }
}
