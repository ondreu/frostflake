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

/// The label of a Markdown link or image: the source between the brackets,
/// with nested brackets and escapes respected.
fn markdown_label(raw: &str) -> Option<String> {
    let raw = raw.strip_prefix('!').unwrap_or(raw);
    if !raw.starts_with('[') {
        return None;
    }
    let mut depth = 0usize;
    let mut escaped = false;
    for (index, character) in raw.char_indices().skip(1) {
        if escaped {
            escaped = false;
            continue;
        }
        match character {
            '\\' => escaped = true,
            '[' => depth += 1,
            ']' if depth == 0 => {
                if raw[index + 1..].starts_with('(') {
                    let label = raw[1..index].trim();
                    return (!label.is_empty()).then(|| label.to_owned());
                }
            }
            ']' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    None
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
            })
        })
        .collect()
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
