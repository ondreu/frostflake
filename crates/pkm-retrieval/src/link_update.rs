//! Plans the link edits that keep every link pointing at the same file when
//! a note, sheet, canvas, or base moves, and the links a delete would
//! break. Pure: it takes paths and sources and returns edits. The desktop
//! host's move planning, the web host's move, and MCP deletes all share
//! this one planner, so every host rewrites links byte-identically.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::links::{LinkResolver, folder, join};
use crate::metadata::{self, Link, LinkKind};
use crate::property_links::{Properties, property_links};

/// The kinds of file a move may move, by extension: notes, sheets,
/// canvases, bases, and plain Excalidraw drawings. Links to each are kept
/// pointing at it.
pub const MOVABLE_EXTENSIONS: &[&str] = &["md", "csv", "canvas", "base", "excalidraw", "html"];

/// One planned replacement of a link target inside a note or canvas.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct LinkEdit {
    /// The note or canvas that holds the link, at its path after the move.
    pub path: String,
    /// The byte range of the file part of the target in the current
    /// source; in a canvas, the file card's `file` string literal, quotes
    /// included.
    pub start_byte: usize,
    pub end_byte: usize,
    /// The target as written in the current source.
    pub removed: String,
    pub inserted: String,
}

/// A link that cannot keep its meaning, so the move needs a decision.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct LinkProblem {
    pub path: String,
    pub start_byte: usize,
    pub end_byte: usize,
    /// `would_resolve_elsewhere`: a link or canvas file card that resolved
    /// nowhere would start resolving to the moved file; `unrepresentable`:
    /// no target text found, or a property that would not stay what it is but
    /// for the link; `unreadable_properties`: the properties holding the link
    /// are no YAML, so nothing is written in them; `outside_write_scope`: the note or canvas
    /// holding the link may not be changed by this client. The path is
    /// empty when the client may not read it.
    pub reason: String,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct LinkPlan {
    pub edits: Vec<LinkEdit>,
    pub problems: Vec<LinkProblem>,
    /// Links in properties that stay as they are, because YAML would read the
    /// new name otherwise. They stop leading to the file; the move goes on,
    /// and whoever asked for it hears of them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unwritten: Vec<LinkProblem>,
}

impl LinkPlan {
    /// A link in properties that led nowhere and now would lead somewhere
    /// loses nothing: whoever moves a file need not hear of it.
    fn keep_lost(&mut self) {
        self.unwritten
            .retain(|problem| problem.reason != "would_resolve_elsewhere");
    }
}

/// One inbound link a delete would break: the note holding it, the link as
/// written, and its byte range in that note.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct BrokenLink {
    /// The note that holds the link.
    pub path: String,
    /// The link as written (`[[Target#Head|alias]]`, `[md](Target.md)`).
    pub link: String,
    /// The file part of its target, without heading, block, or alias.
    pub target: String,
    pub start_byte: usize,
    pub end_byte: usize,
}

fn has_md_extension(target: &str) -> bool {
    Path::new(target)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
}

/// Where the title of a Markdown link target starts: a quote after a space.
fn title_start(target: &str) -> Option<usize> {
    target
        .char_indices()
        .zip(target.chars().skip(1))
        .find(|((_, space), next)| space.is_whitespace() && matches!(next, '"' | '\'' | '('))
        .map(|((at, _), _)| at)
}

/// The byte range of the note part of a link's target, relative to the
/// source: what follows `[[` up to `#`, `|`, or `]]`, or what lies inside
/// `(...)` (or `<...>`) up to `#`. Surrounding spaces stay outside the range.
fn target_span(source: &str, link: &Link) -> Option<(usize, usize, bool)> {
    let text = source.get(link.start_byte..link.end_byte)?;
    let (start, end, angle) = match link.kind {
        LinkKind::Wikilink | LinkKind::Embed => {
            let open = if link.kind == LinkKind::Embed { 3 } else { 2 };
            let inner = &text[open..text.len() - 2];
            let target = pkm_syntax::query::split_alias(inner).0;
            let end = target.find('#').unwrap_or(target.len());
            (open, open + end, false)
        }
        LinkKind::Markdown => {
            let open = text.rfind("](")? + 2;
            let inner = &text[open..text.len() - 1];
            let leading = inner.len() - inner.trim_start().len();
            let trimmed = inner.trim();
            if let Some(angled) = trimmed
                .strip_prefix('<')
                .and_then(|value| value.split_once('>'))
                .map(|(target, _)| target)
            {
                let end = angled.find('#').unwrap_or(angled.len());
                (open + leading + 1, open + leading + 1 + end, true)
            } else {
                // A title after the target (`(A.md "Title")`) is not part of it.
                let end = title_start(trimmed).unwrap_or(trimmed.len());
                let end = trimmed[..end].find('#').unwrap_or(end);
                (open + leading, open + leading + end, false)
            }
        }
    };
    let raw = &text[start..end];
    let lead = raw.len() - raw.trim_start().len();
    let trail = raw.len() - raw.trim_end().len();
    Some((
        link.start_byte + start + lead,
        link.start_byte + end - trail,
        angle,
    ))
}

fn encode_markdown(path: &str) -> String {
    let mut encoded = String::with_capacity(path.len());
    for character in path.chars() {
        match character {
            ' ' => encoded.push_str("%20"),
            '%' => encoded.push_str("%25"),
            '#' => encoded.push_str("%23"),
            '<' => encoded.push_str("%3C"),
            '>' => encoded.push_str("%3E"),
            other => encoded.push(other),
        }
    }
    encoded
}

/// `to` relative to the folder `from`.
pub fn relative_to(from: &str, to: &str) -> String {
    let from: Vec<&str> = from.split('/').filter(|part| !part.is_empty()).collect();
    let to: Vec<&str> = to.split('/').collect();
    let common = from
        .iter()
        .zip(&to)
        .take_while(|(a, b)| a == b)
        .count()
        .min(to.len() - 1);
    let mut parts: Vec<&str> = vec![".."; from.len() - common];
    parts.extend(&to[common..]);
    parts.join("/")
}

/// Candidate target texts for a link to `destination`, shortest style first,
/// keeping the original style where possible. A path-styled wikilink stays
/// path-styled with its full path, never shortened (A2, December 12): only
/// a bare wikilink that no longer resolves uniquely gains a path, and then
/// the shortest suffix of the destination path that resolves to it — the
/// full path is the last resort. The caller checks each candidate by
/// re-parsing and resolving it.
fn candidates(link: &Link, raw: &str, angle: bool, source: &str, destination: &str) -> Vec<String> {
    let keep_md = has_md_extension(&link.target);
    let without_md = destination
        .strip_suffix(".md")
        .unwrap_or(destination)
        .to_owned();
    match link.kind {
        LinkKind::Wikilink | LinkKind::Embed => {
            let full = if keep_md {
                destination.to_owned()
            } else {
                without_md.clone()
            };
            if link.target.contains('/') {
                vec![full]
            } else {
                // Suffixes of the destination, shortest first: the bare
                // name, then `Folder/Name`, …, and the full path last.
                let parts: Vec<&str> = full.split('/').collect();
                let mut out: Vec<String> = Vec::with_capacity(parts.len());
                for start in (0..parts.len()).rev() {
                    out.push(parts[start..].join("/"));
                }
                out.dedup();
                // A note at the top has no folder to name; the slash does.
                if parts.len() == 1 {
                    out.push(format!("/{full}"));
                }
                out
            }
        }
        LinkKind::Markdown => {
            let path = if raw.starts_with('/') {
                format!("/{destination}")
            } else {
                relative_to(folder(source), destination)
            };
            let percent = raw.contains('%') || (!angle && path.contains(' '));
            vec![if angle || !percent {
                path
            } else {
                encode_markdown(&path)
            }]
        }
    }
}

/// Plans the edits that keep links meaning the same file after `from` moves
/// to `to`. `notes` are the vault's notes (path, source) before the move;
/// `files` are the paths of its sheets, canvases, and bases, which links
/// name with their extension (`[[Parts.csv]]`, `[x](Data/Parts.csv)`).
/// Edits refer to each note's path after the move and its current source.
pub fn plan_link_updates(
    notes: &[(String, String)],
    files: &[String],
    from: &str,
    to: &str,
) -> LinkPlan {
    let owned: Vec<(String, String, Vec<Link>)> = notes
        .iter()
        .map(|(path, source)| {
            (
                path.clone(),
                source.clone(),
                metadata::links_to(source, MOVABLE_EXTENSIONS),
            )
        })
        .collect();
    plan_link_updates_with_links(&owned, files, from, to)
}

/// Like [`plan_link_updates`], but each note carries the movable links
/// already extracted for its current source (`metadata::links_to(source,
/// MOVABLE_EXTENSIONS)`), so a caller that caches parsed notes — the
/// stamp-keyed parse cache on the desktop host — reuses them instead of
/// re-parsing every note on every plan. The links must be exactly what
/// `links_to` returns for `source`; the plan is otherwise identical,
/// byte for byte, to [`plan_link_updates`] over the same notes.
pub fn plan_link_updates_cached(
    notes: &[(String, String, Vec<Link>)],
    files: &[String],
    from: &str,
    to: &str,
) -> LinkPlan {
    plan_link_updates_with_links(notes, files, from, to)
}

/// Like [`plan_link_updates_cached`], but borrows each note's path, source,
/// and extracted movable links instead of taking owned copies, so a caller
/// holding cached parsed notes (the stamp-keyed parse cache on the desktop
/// host) plans without cloning every source into an owned `String` first.
/// The plan is identical, byte for byte, to [`plan_link_updates_cached`]
/// over the same notes.
pub fn plan_link_updates_borrowed(
    notes: &[(&str, &str, &[Link])],
    files: &[String],
    from: &str,
    to: &str,
) -> LinkPlan {
    plan_link_updates_with_links_borrowed(notes, files, from, to)
}

fn plan_link_updates_with_links(
    notes: &[(String, String, Vec<Link>)],
    files: &[String],
    from: &str,
    to: &str,
) -> LinkPlan {
    let borrowed: Vec<(&str, &str, &[Link])> = notes
        .iter()
        .map(|(path, source, links)| (path.as_str(), source.as_str(), links.as_slice()))
        .collect();
    plan_link_updates_with_links_borrowed(&borrowed, files, from, to)
}

fn plan_link_updates_with_links_borrowed(
    notes: &[(&str, &str, &[Link])],
    files: &[String],
    from: &str,
    to: &str,
) -> LinkPlan {
    let moved = |path: &str| moved_file(path, from, to);
    let mut plan = plan_mapped_links(notes, files, moved, &[]);
    // A link to a note that did not exist yet leads to the one that now has
    // its name: nothing changes hands.
    plan.problems
        .retain(|problem| problem.reason != "would_resolve_elsewhere");
    plan.keep_lost();
    plan
}

/// Where `path` is once the file `from` is `to`: the hidden note with its
/// properties goes along.
fn moved_file(path: &str, from: &str, to: &str) -> String {
    use pkm_core::companion::companion_path;
    if path == from {
        return to.to_owned();
    }
    if path.ends_with(".properties.md") && companion_path(from).as_deref() == Some(path) {
        return companion_path(to).unwrap_or_else(|| path.to_owned());
    }
    path.to_owned()
}

/// Plans the edits that keep every link leading to the file it leads to now
/// when a new file of any kind is made at `to`: a bare name that would lead
/// to the new one gets the folder of the old one. `files` are the paths of all
/// files that are neither a note nor a canvas.
pub fn plan_new_file_links(
    notes: &[(&str, &str)],
    canvases: &[(&str, &str)],
    files: &[String],
    to: &str,
) -> LinkPlan {
    let mut plan = plan_links(
        &TreeMove {
            notes,
            canvases,
            files,
            added: &[to.to_owned()],
            moved: &str::to_owned,
        },
        Some(("", to)),
    )
    .plan;
    // The new file can be made elsewhere, so a link it would take is a problem
    // here, in properties too, and not one that is left.
    plan.problems.append(&mut plan.unwritten);
    plan
}

/// Whether a new file at `to` may change where a link leads: only then are
/// the links of the vault worth reading.
pub fn has_namesake<'a>(paths: impl IntoIterator<Item = &'a str>, to: &str) -> bool {
    let wanted = crate::links::stem(to);
    paths
        .into_iter()
        .any(|path| path != to && crate::links::stem(path) == wanted)
}

/// Every link of a note once: those of its properties, then those of its
/// text. All plans start from this.
fn note_links(source: &str, text: &[Link]) -> Vec<Link> {
    let mut links = property_links(source);
    let end = pkm_syntax::front::block(source).map_or(0, |block| block.body.end);
    links.extend(text.iter().filter(|link| link.start_byte >= end).cloned());
    links
}

/// `notes` with the links of their text.
fn plan_mapped_links(
    notes: &[(&str, &str, &[Link])],
    files: &[String],
    moved: impl Fn(&str) -> String,
    added: &[String],
) -> LinkPlan {
    let links: Vec<Vec<Link>> = notes
        .iter()
        .map(|(_, source, links)| note_links(source, links))
        .collect();
    let notes: Vec<(&str, &str, &[Link])> = notes
        .iter()
        .zip(&links)
        .map(|((path, source, _), links)| (*path, *source, links.as_slice()))
        .collect();
    plan_given_links(&notes, files, moved, added)
}

/// The same for exactly the links given.
fn plan_given_links(
    notes: &[(&str, &str, &[Link])],
    files: &[String],
    moved: impl Fn(&str) -> String,
    added: &[String],
) -> LinkPlan {
    let paths = || {
        notes
            .iter()
            .map(|(path, _, _)| *path)
            .chain(files.iter().map(String::as_str))
    };
    let before = LinkResolver::new(paths().map(str::to_owned));
    // Two notes merged into one share the path afterwards.
    let after = LinkResolver::new(
        paths()
            .map(&moved)
            .chain(added.iter().cloned())
            .collect::<std::collections::BTreeSet<_>>(),
    );
    mapped_links(
        notes,
        MOVABLE_EXTENSIONS,
        &|path, link| before.resolve(path, link),
        &after,
        &moved,
        added,
    )
}

/// Everything that changes where links lead goes through here. A link that led
/// nowhere may lead to a file that is `added`.
fn mapped_links(
    notes: &[(&str, &str, &[Link])],
    extensions: &[&str],
    before: &dyn Fn(&str, &Link) -> Option<String>,
    after: &LinkResolver,
    moved: &dyn Fn(&str) -> String,
    added: &[String],
) -> LinkPlan {
    let mut plan = LinkPlan::default();
    for &(path, source, links) in notes {
        let new_path = moved(path);
        let block = pkm_syntax::front::block(source);
        // What is written in the properties, and the names that means.
        let mut named: Vec<(LinkEdit, String)> = Vec::new();
        for link in links {
            let old_target = before(path, link);
            let expected = old_target.as_deref().map(moved);
            let actual = after.resolve(&new_path, link);
            if actual == expected
                || expected.is_none() && actual.as_ref().is_some_and(|to| added.contains(to))
            {
                continue;
            }
            let problem = |reason: &str| LinkProblem {
                path: new_path.clone(),
                start_byte: link.start_byte,
                end_byte: link.end_byte,
                reason: reason.to_owned(),
            };
            let span = target_span(source, link);
            let mut properties = None;
            let in_properties = block
                .as_ref()
                .is_some_and(|block| block.body.contains(&link.start_byte));
            if let Some(block) = block
                .as_ref()
                .filter(|block| block.body.contains(&link.start_byte))
            {
                let Some(found) = Properties::around(source, block, link.start_byte) else {
                    plan.unwritten.push(problem("unreadable_properties"));
                    continue;
                };
                // A comment or a key holds no link.
                if span.is_some_and(|(start, end, _)| found.holds(&(start..end)) == Some(false)) {
                    continue;
                }
                properties = Some(found);
            }
            let refused = if in_properties {
                &mut plan.unwritten
            } else {
                &mut plan.problems
            };
            let Some(expected) = expected else {
                refused.push(problem("would_resolve_elsewhere"));
                continue;
            };
            let Some((start, end, angle)) = span else {
                refused.push(problem("unrepresentable"));
                continue;
            };
            let raw = &source[start..end];
            let chosen = candidates(link, raw, angle, &new_path, &expected)
                .into_iter()
                .filter(|candidate| {
                    let tail = &source[end..link.end_byte];
                    let text = format!("{}{candidate}{tail}", &source[link.start_byte..start]);
                    // YAML reads the end of a line as a space.
                    let text = if properties.is_some() {
                        text.replace(['\r', '\n'], " ")
                    } else {
                        text
                    };
                    metadata::links_to(&text, extensions)
                        .first()
                        .is_some_and(|parsed| {
                            parsed.end_byte == text.len()
                                && after.resolve(&new_path, parsed).as_deref() == Some(&expected)
                        })
                })
                .find_map(|name| match &properties {
                    Some(properties) => Some((properties.written(&(start..end), &name)?, name)),
                    None => Some((name.clone(), name)),
                });
            let Some((inserted, name)) = chosen else {
                refused.push(problem("unrepresentable"));
                continue;
            };
            let edit = LinkEdit {
                path: new_path.clone(),
                start_byte: start,
                end_byte: end,
                removed: raw.to_owned(),
                inserted,
            };
            if properties.is_some() {
                named.push((edit, name));
            } else {
                plan.edits.push(edit);
            }
        }
        if let Some(block) = &block {
            settle_properties(source, block, named, &mut plan);
        }
    }
    plan
}

/// Several links of one note's properties are written together, so they are
/// read together before they are planned.
fn settle_properties(
    source: &str,
    block: &pkm_syntax::front::Block,
    named: Vec<(LinkEdit, String)>,
    plan: &mut LinkPlan,
) {
    if named.len() > 1 {
        let whole = Properties::around(source, block, block.body.start);
        let edits: Vec<_> = named
            .iter()
            .map(|(edit, name)| {
                (
                    edit.start_byte..edit.end_byte,
                    edit.inserted.as_str(),
                    name.as_str(),
                )
            })
            .collect();
        // Where only single properties can be read, each was read alone.
        if whole.is_some_and(|whole| whole.is_all_of(block) && !whole.takes(&edits)) {
            plan.unwritten
                .extend(named.into_iter().map(|(edit, _)| LinkProblem {
                    path: edit.path,
                    start_byte: edit.start_byte,
                    end_byte: edit.end_byte,
                    reason: "unrepresentable".into(),
                }));
            return;
        }
    }
    plan.edits.extend(named.into_iter().map(|(edit, _)| edit));
}

/// A whole tree being rearranged at once, as an import does.
pub struct TreeMove<'a> {
    /// Notes and their text at their paths before the move.
    pub notes: &'a [(&'a str, &'a str)],
    /// Canvases and their JSON.
    pub canvases: &'a [(&'a str, &'a str)],
    /// Every other file.
    pub files: &'a [String],
    /// Files that only exist afterwards (templates, views, File notes).
    pub added: &'a [String],
    pub moved: &'a dyn Fn(&str) -> String,
}

/// The edits of a [`TreeMove`], and the links that lead nowhere in it.
#[derive(Debug, Default)]
pub struct TreeLinks {
    pub plan: LinkPlan,
    /// Links that resolve once the edits are made.
    pub resolved: usize,
    /// Each link that led nowhere before and is left as written:
    /// (path of the note before the move, target).
    pub broken: Vec<(String, String)>,
}

/// Every `[[...]]` in `text`, wherever it stands: frontmatter values, canvas
/// cards and drawings hold links that prose rules do not see.
fn raw_wikilinks(text: &str, offset: usize) -> Vec<Link> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(open) = text[at..].find("[[").map(|open| at + open) {
        let Some(close) = text[open..].find("]]").map(|close| open + close) else {
            break;
        };
        let inner = &text[open + 2..close];
        if inner.contains(['\n', '[']) || inner.trim().is_empty() {
            at = open + 1;
            while !text.is_char_boundary(at) {
                at += 1;
            }
            continue;
        }
        let target = pkm_syntax::query::split_alias(inner).0;
        let target = target.split('#').next().unwrap_or(target).trim();
        found.push(Link {
            kind: LinkKind::Wikilink,
            target: target.to_owned(),
            heading: None,
            block: None,
            alias: None,
            start_byte: offset + open,
            end_byte: offset + close + 2,
        });
        at = close + 2;
    }
    found
}

/// Relative targets of HTML tags and of link reference definitions, as
/// (start, end) byte ranges in prose.
fn other_targets(source: &str) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    for (start, line) in metadata::prose_lines(source) {
        let mut at = 0;
        while let Some(next) = ["src=", "href="]
            .iter()
            .filter_map(|name| line[at..].find(name).map(|found| at + found + name.len()))
            .min()
        {
            at = next;
            if let Some(quote) = line[at..]
                .chars()
                .next()
                .filter(|c| matches!(c, '"' | '\''))
                && let Some(end) = line[at + 1..].find(quote)
            {
                found.push((start + at + 1, start + at + 1 + end));
                at += end + 2;
            }
        }
        let trimmed = line.trim_start();
        if trimmed.starts_with('[')
            && !trimmed.starts_with("[^")
            && let Some(colon) = trimmed.find("]:")
        {
            let after = &trimmed[colon + 2..];
            let lead = after.len() - after.trim_start().len();
            let target = after.trim_start();
            let from = start + (line.len() - trimmed.len()) + colon + 2 + lead;
            let (skip, end) = match target.strip_prefix('<') {
                Some(angled) => (1, angled.find('>').unwrap_or(0)),
                None => (0, target.find(char::is_whitespace).unwrap_or(target.len())),
            };
            found.push((from + skip, from + skip + end));
        }
    }
    if !found.is_empty() {
        let tree = pkm_syntax::parse(source);
        found.retain(|(start, _)| !is_code_or_comment(&tree, source, *start));
    }
    found
}

/// Code of every form (fenced in a quote or a list, indented, in a line) and
/// comments, over one line or more: what looks like a link there is none.
fn is_code_or_comment(tree: &pkm_syntax::Tree, source: &str, at: usize) -> bool {
    use pkm_syntax::Kind;
    tree.path_at(at)
        .into_iter()
        .any(|node| match tree.kind(node) {
            Kind::Fence | Kind::FenceInfo | Kind::IndentedCode | Kind::CodeSpan | Kind::Comment => {
                true
            }
            Kind::HtmlBlock | Kind::HtmlInline => {
                let before = &source[tree.range(node).start..at];
                before
                    .rfind("<!--")
                    .is_some_and(|open| !before[open..].contains("-->"))
            }
            _ => false,
        })
}

/// Plans every link of a tree that is rearranged at once: links in prose and
/// frontmatter, embeds, Markdown links and images to any file, HTML targets,
/// and the cards of canvases. Links are read as Obsidian reads them, so a
/// Markdown link that names a note without its folder also counts.
pub fn plan_tree_links(tree: &TreeMove<'_>) -> TreeLinks {
    plan_links(tree, None)
}

/// Plans the move of one file of any kind, such as a picture or a PDF: every
/// link, embed, property, HTML target and canvas card that leads to `from`
/// follows it, also one that names the file without its folder. Nothing else
/// is touched. `files` are the paths of all files that are neither a note nor
/// a canvas.
pub fn plan_file_links(
    notes: &[(&str, &str)],
    canvases: &[(&str, &str)],
    files: &[String],
    from: &str,
    to: &str,
) -> LinkPlan {
    plan_links(
        &TreeMove {
            notes,
            canvases,
            files,
            added: &[],
            moved: &|path| moved_file(path, from, to),
        },
        Some((from, to)),
    )
    .plan
}

/// `only` limits the plan to what the move of that one file changes.
fn plan_links(tree: &TreeMove<'_>, only: Option<(&str, &str)>) -> TreeLinks {
    let moved = tree.moved;
    let before_paths: Vec<&str> = tree
        .notes
        .iter()
        .chain(tree.canvases)
        .map(|(path, _)| *path)
        .chain(tree.files.iter().map(String::as_str))
        .collect();
    let before = LinkResolver::new(before_paths.iter().map(|path| (*path).to_owned()));
    let after = LinkResolver::new(
        before_paths
            .iter()
            .map(|path| moved(path))
            .chain(tree.added.iter().cloned()),
    );
    // The file as written wins over one that differs only in case.
    let exact: std::collections::HashSet<&str> = before_paths.iter().copied().collect();
    let folded: std::collections::HashMap<String, &str> = before_paths
        .iter()
        .map(|path| (path.to_lowercase(), *path))
        .collect();
    let known = |path: &str| {
        exact
            .get(path)
            .or_else(|| folded.get(&path.to_lowercase()))
            .copied()
    };
    let extensions: std::collections::BTreeSet<String> = before_paths
        .iter()
        .filter_map(|path| Path::new(path).extension()?.to_str())
        .map(str::to_lowercase)
        .chain(["md".to_owned()])
        .collect();
    let extensions: Vec<&str> = extensions.iter().map(String::as_str).collect();
    let find = |path: &str, link: &Link| -> Option<String> {
        before.resolve(path, link).or_else(|| {
            let beside = join(folder(path), &link.target)?;
            [beside.clone(), format!("{beside}.md")]
                .iter()
                .find_map(|path| known(path))
                .map(str::to_owned)
                .or_else(|| {
                    let mut wiki = link.clone();
                    wiki.kind = LinkKind::Wikilink;
                    before.resolve(path, &wiki)
                })
        })
    };

    let mut result = TreeLinks::default();
    let mut found: Vec<(&str, &str, Vec<Link>)> = Vec::new();
    for &(path, source) in tree.notes {
        let links = if path.to_ascii_lowercase().ends_with(".excalidraw.md") {
            note_links(source, &raw_wikilinks(source, 0))
        } else {
            note_links(source, &metadata::links_to(source, &extensions))
        };
        found.push((path, source, links));
    }
    for &(path, source) in tree.canvases {
        found.push((path, source, raw_wikilinks(source, 0)));
    }
    if let Some((from, to)) = only {
        for (path, _, links) in &mut found {
            links.retain(|link| {
                find(path, link).as_deref() == Some(from)
                    || after.resolve(path, link).as_deref() == Some(to)
            });
        }
    }
    for (path, _, links) in &found {
        for link in links {
            if link.target.is_empty() || find(path, link).is_some() {
                result.resolved += 1;
            } else {
                result
                    .broken
                    .push(((*path).to_owned(), link.target.clone()));
            }
        }
    }
    let borrowed: Vec<(&str, &str, &[Link])> = found
        .iter()
        .map(|(path, source, links)| (*path, *source, links.as_slice()))
        .collect();
    // Links may start to lead to a new file somebody makes. Those that start to
    // lead to what an import adds by itself are named.
    let wanted = if only.is_some() { tree.added } else { &[] };
    result.plan = mapped_links(&borrowed, &extensions, &find, &after, moved, wanted);
    if only.is_some() {
        result.plan.keep_lost();
    }

    let mut push = |path: &str, start: usize, end: usize, removed: &str, inserted: String| {
        if removed != inserted {
            result.plan.edits.push(LinkEdit {
                path: moved(path),
                start_byte: start,
                end_byte: end,
                removed: removed.to_owned(),
                inserted,
            });
        }
    };
    for &(path, source) in tree.notes {
        for (start, end) in other_targets(source) {
            let raw = &source[start..end];
            let raw = &raw[..raw.find('#').unwrap_or(raw.len())];
            if raw.is_empty() || raw.contains("://") || raw.starts_with("mailto:") {
                continue;
            }
            let Some(old) =
                join(folder(path), &metadata::percent_decode(raw)).and_then(|file| known(&file))
            else {
                continue;
            };
            if only.is_some_and(|(from, _)| old != from) {
                continue;
            }
            let to = moved(old);
            let new_path = moved(path);
            let new_folder = folder(&new_path);
            if join(new_folder, &metadata::percent_decode(raw)).as_deref() == Some(&to) {
                continue;
            }
            let inserted = encode_markdown(&relative_to(new_folder, &to));
            push(path, start, start + raw.len(), raw, inserted);
        }
    }
    let mut arriving = Vec::new();
    for &(path, source) in tree.canvases {
        for card in pkm_core::canvas::file_references(source).unwrap_or_default() {
            let old = known(&card.file);
            if let Some((from, to)) = only
                && old != Some(from)
            {
                if old.is_none()
                    && tree.added.is_empty()
                    && card.file.to_lowercase() == to.to_lowercase()
                {
                    arriving.push(LinkProblem {
                        path: path.to_owned(),
                        start_byte: card.start,
                        end_byte: card.end,
                        reason: "would_resolve_elsewhere".into(),
                    });
                }
                continue;
            }
            if let Some(old) = old {
                let to = moved(old);
                if to != card.file {
                    push(
                        path,
                        card.start,
                        card.end,
                        &source[card.start..card.end],
                        pkm_core::canvas::file_value(&to),
                    );
                }
            }
        }
    }
    result.plan.problems.extend(arriving);
    result
        .plan
        .edits
        .sort_by(|a, b| (&a.path, a.start_byte).cmp(&(&b.path, b.start_byte)));
    result
}

/// A visible, portable folder path, shared with the browser host.
pub fn valid_folder_path(path: &str) -> bool {
    pkm_core::portable::check_relative_path(path).is_ok()
        && !path.split('/').any(|part| part.starts_with('.'))
}

/// Maps the folder itself and its descendants, comparing whole path segments.
pub fn folder_destination(path: &str, from: &str, to: &str) -> String {
    if path == from {
        to.to_owned()
    } else if let Some(suffix) = path
        .strip_prefix(from)
        .filter(|suffix| suffix.starts_with('/'))
    {
        format!("{to}{suffix}")
    } else {
        path.to_owned()
    }
}

/// Plans the links of a folder that moves with everything in it, or of one
/// file that is no note (`from` is then one of `paths`). Resolves all links
/// against one before and one after tree. Sequential single-file plans would
/// resolve links against intermediate trees.
pub fn plan_folder_links(
    notes: &[(String, String)],
    canvases: &[(String, String)],
    paths: &[String],
    from: &str,
    to: &str,
) -> LinkPlan {
    // A note that moves also takes the links in it along, as a folder does.
    if paths.iter().any(|path| path == from) && !from.to_ascii_lowercase().ends_with(".md") {
        let notes: Vec<_> = notes
            .iter()
            .map(|(p, s)| (p.as_str(), s.as_str()))
            .collect();
        let canvases: Vec<_> = canvases
            .iter()
            .map(|(p, s)| (p.as_str(), s.as_str()))
            .collect();
        let texts: std::collections::HashSet<&str> = notes
            .iter()
            .chain(&canvases)
            .map(|(path, _)| *path)
            .collect();
        let files: Vec<_> = paths
            .iter()
            .filter(|path| !texts.contains(path.as_str()))
            .cloned()
            .collect();
        return plan_file_links(&notes, &canvases, &files, from, to);
    }
    let moved = |path: &str| folder_destination(path, from, to);
    let mut plan = plan_moved_links(notes, paths, &moved, &[]);
    plan.keep_lost();
    let moves = paths
        .iter()
        .map(|path| (path.clone(), moved(path)))
        .filter(|(before, after)| before != after)
        .collect();
    let cards = plan_moved_cards(canvases, paths, &moves);
    plan.edits
        .extend(cards.edits.into_iter().map(|edit| LinkEdit {
            path: moved(&edit.path),
            ..edit
        }));
    plan.problems
        .extend(cards.problems.into_iter().map(|problem| LinkProblem {
            path: moved(&problem.path),
            ..problem
        }));
    plan
}

/// The same for any set of files that move at once: `moved` gives each path
/// after the move. Edits carry the path after it. `added` are files that are
/// made at the same time.
pub fn plan_moved_links(
    notes: &[(String, String)],
    paths: &[String],
    moved: &dyn Fn(&str) -> String,
    added: &[String],
) -> LinkPlan {
    let links: Vec<_> = notes
        .iter()
        .map(|(path, source)| {
            (
                path.as_str(),
                source.as_str(),
                metadata::links_to(source, MOVABLE_EXTENSIONS),
            )
        })
        .collect();
    let borrowed: Vec<_> = links
        .iter()
        .map(|(p, s, l)| (*p, *s, l.as_slice()))
        .collect();
    let files: Vec<_> = paths
        .iter()
        .filter(|path| {
            Path::new(path)
                .extension()
                .and_then(|extension| extension.to_str())
                .is_some_and(|extension| {
                    !extension.eq_ignore_ascii_case("md")
                        && MOVABLE_EXTENSIONS
                            .iter()
                            .any(|kind| extension.eq_ignore_ascii_case(kind))
                })
        })
        .cloned()
        .collect();
    let mut plan = plan_mapped_links(&borrowed, &files, moved, added);
    let present: std::collections::HashSet<&str> = paths.iter().map(String::as_str).collect();
    let mut occupied = std::collections::HashMap::<&str, Vec<(usize, usize)>>::new();
    for edit in &plan.edits {
        occupied
            .entry(&edit.path)
            .or_default()
            .push((edit.start_byte, edit.end_byte));
    }
    for problem in plan.problems.iter().chain(&plan.unwritten) {
        occupied
            .entry(&problem.path)
            .or_default()
            .push((problem.start_byte, problem.end_byte));
    }
    let mut attachments = Vec::new();
    for (path, source) in notes {
        let new_path = moved(path);
        attachments.extend(
            mapped_attachment_updates(
                source,
                path,
                &new_path,
                &|p| present.contains(p),
                Some(moved),
            )
            .into_iter()
            .filter(|edit| {
                !occupied.get(new_path.as_str()).is_some_and(|ranges| {
                    ranges
                        .iter()
                        .any(|(start, end)| edit.start_byte < *end && *start < edit.end_byte)
                })
            }),
        );
    }
    plan.edits.extend(attachments);
    plan.edits
        .sort_by(|a, b| (&a.path, a.start_byte).cmp(&(&b.path, b.start_byte)));
    plan.problems
        .sort_by(|a, b| (&a.path, a.start_byte).cmp(&(&b.path, b.start_byte)));
    plan
}

/// The file cards on canvases that show a file `moved` puts elsewhere, with
/// the rule of [`plan_broken_links`] for which file a card shows. A card that
/// shows nothing now and would show a moved file is a problem, as in the move
/// of one file.
pub fn plan_moved_cards(
    canvases: &[(String, String)],
    paths: &[String],
    moved: &std::collections::BTreeMap<String, String>,
) -> LinkPlan {
    let mut by_lower: std::collections::HashMap<String, &str> = std::collections::HashMap::new();
    for path in paths {
        let kept = by_lower.entry(path.to_lowercase()).or_insert(path);
        if path.as_str() < *kept {
            *kept = path;
        }
    }
    let exact: std::collections::HashSet<&str> = paths.iter().map(String::as_str).collect();
    let arriving: std::collections::HashSet<String> =
        moved.values().map(|to| to.to_lowercase()).collect();
    let mut plan = LinkPlan::default();
    for (path, source) in canvases {
        for reference in pkm_core::canvas::file_references(source).unwrap_or_default() {
            let file = reference.file.as_str();
            let shown = exact
                .get(file)
                .or_else(|| by_lower.get(&file.to_lowercase()));
            let Some(shown) = shown else {
                if arriving.contains(&file.to_lowercase()) {
                    plan.problems.push(LinkProblem {
                        path: path.clone(),
                        start_byte: reference.start,
                        end_byte: reference.end,
                        reason: "would_resolve_elsewhere".into(),
                    });
                }
                continue;
            };
            if let Some(to) = moved.get(*shown) {
                plan.edits.push(LinkEdit {
                    path: path.clone(),
                    start_byte: reference.start,
                    end_byte: reference.end,
                    removed: source[reference.start..reference.end].to_owned(),
                    inserted: serde_json::Value::String(to.clone()).to_string(),
                });
            }
        }
    }
    plan
}

/// What merging the note `from` into the note `to` changes: the edits of
/// every other note and canvas (and of `to` itself), and those of the text of
/// `from`, planned as it stands in `to`. Edits of `from` carry its own path.
pub fn plan_merge_links(
    notes: &[(String, String)],
    paths: &[String],
    canvases: &[(String, String)],
    from: &str,
    to: &str,
) -> LinkPlan {
    let links: Vec<Vec<Link>> = notes
        .iter()
        .map(|(_, source)| note_links(source, &metadata::links_to(source, MOVABLE_EXTENSIONS)))
        .collect();
    let files: Vec<String> = paths
        .iter()
        .filter(|path| {
            Path::new(path)
                .extension()
                .and_then(|extension| extension.to_str())
                .is_some_and(|extension| {
                    !extension.eq_ignore_ascii_case("md")
                        && MOVABLE_EXTENSIONS
                            .iter()
                            .any(|kind| extension.eq_ignore_ascii_case(kind))
                })
        })
        .cloned()
        .collect();
    let moved = |path: &str| if path == from { to } else { path }.to_owned();
    let side = |own: bool| {
        let shown: Vec<(&str, &str, &[Link])> = notes
            .iter()
            .zip(&links)
            .map(|((path, source), links)| {
                let links: &[Link] = if (path == from) == own { links } else { &[] };
                (path.as_str(), source.as_str(), links)
            })
            .collect();
        plan_given_links(&shown, &files, moved, &[])
    };
    let mut plan = side(false);
    let mut own = side(true);
    if let Some((_, source)) = notes.iter().find(|(path, _)| path == from) {
        let present: std::collections::HashSet<&str> = paths.iter().map(String::as_str).collect();
        let taken: Vec<(usize, usize)> = own
            .edits
            .iter()
            .map(|edit| (edit.start_byte, edit.end_byte))
            .collect();
        own.edits.extend(
            plan_attachment_updates(source, from, to, &|path| present.contains(path))
                .into_iter()
                .filter(|edit| {
                    taken
                        .iter()
                        .all(|(start, end)| edit.end_byte <= *start || *end <= edit.start_byte)
                }),
        );
    }
    for edit in &mut own.edits {
        from.clone_into(&mut edit.path);
    }
    for problem in own.problems.iter_mut().chain(&mut own.unwritten) {
        from.clone_into(&mut problem.path);
    }
    plan.edits.append(&mut own.edits);
    plan.problems.append(&mut own.problems);
    plan.unwritten.append(&mut own.unwritten);
    plan.keep_lost();
    for card in plan_broken_links(&[], &[], canvases, paths, from) {
        plan.edits.push(LinkEdit {
            path: card.path,
            start_byte: card.start_byte,
            end_byte: card.end_byte,
            removed: card.link,
            inserted: serde_json::Value::String(to.to_owned()).to_string(),
        });
    }
    plan.edits
        .sort_by(|a, b| (&a.path, a.start_byte).cmp(&(&b.path, b.start_byte)));
    plan
}

/// Plans edits for relative Markdown links to non-note files (attachments)
/// in the moved note, which point elsewhere once its folder changes.
/// `exists` tells whether a vault-relative file exists.
pub fn plan_attachment_updates(
    source: &str,
    from: &str,
    to: &str,
    exists: &dyn Fn(&str) -> bool,
) -> Vec<LinkEdit> {
    if folder(from) == folder(to) {
        return Vec::new();
    }
    mapped_attachment_updates(source, from, to, exists, None)
}

fn mapped_attachment_updates(
    source: &str,
    from: &str,
    to: &str,
    exists: &dyn Fn(&str) -> bool,
    moved: Option<&dyn Fn(&str) -> String>,
) -> Vec<LinkEdit> {
    let mut edits = Vec::new();
    for target in metadata::relative_targets(source) {
        if has_md_extension(&target.path) {
            continue;
        }
        let Some(file) = join(folder(from), &target.path) else {
            continue;
        };
        if !exists(&file) {
            continue;
        }
        let raw = &source[target.start_byte..target.end_byte];
        let destination = moved.map_or_else(|| file.clone(), |map| map(&file));
        if moved.is_some() && join(folder(to), &target.path).as_deref() == Some(&destination) {
            continue;
        }
        let path = relative_to(folder(to), &destination);
        let percent = raw.contains('%') || (!target.angle && path.contains(' '));
        let inserted = if percent && !target.angle {
            encode_markdown(&path)
        } else {
            path
        };
        if inserted != raw {
            edits.push(LinkEdit {
                path: to.to_owned(),
                start_byte: target.start_byte,
                end_byte: target.end_byte,
                removed: raw.to_owned(),
                inserted,
            });
        }
    }
    // Relative wikilink embeds of non-note files (`![[img.png]]`,
    // `[[doc.pdf|200]]`): a `./` attachment folder keeps them beside the
    // note, so they point elsewhere once the note moves, exactly like the
    // Markdown forms above. Only an embed exists here (`[[...]]` names a
    // note and is the move planner's own work), only when the target as
    // written is relative — vault-absolute (`/…`) and bare-name targets
    // that do not resolve beside the note stay untouched — and only the
    // path part changes: any `#…`/`|…` tail stays byte for byte.
    for link in metadata::links_to(source, &[]) {
        if link.kind != LinkKind::Embed || has_md_extension(&link.target) {
            continue;
        }
        let Some((start, end, _)) = target_span(source, &link) else {
            continue;
        };
        let raw = &source[start..end];
        if raw.starts_with('/') {
            continue;
        }
        let Some(file) = join(folder(from), &link.target) else {
            continue;
        };
        if !exists(&file) {
            continue;
        }
        let destination = moved.map_or_else(|| file.clone(), |map| map(&file));
        if moved.is_some() && join(folder(to), &link.target).as_deref() == Some(&destination) {
            continue;
        }
        let inserted = relative_to(folder(to), &destination);
        if inserted != raw {
            edits.push(LinkEdit {
                path: to.to_owned(),
                start_byte: start,
                end_byte: end,
                removed: raw.to_owned(),
                inserted,
            });
        }
    }
    edits.sort_by_key(|edit| edit.start_byte);
    edits
}

/// The inbound links that would stop resolving to `deleted` when it is
/// removed: links in other notes, and canvas file cards that showed it,
/// that resolve to `deleted` before the removal. Links inside the
/// deleted file, or in its properties, die with it and are not broken
/// inbound links. `notes`
/// are the vault's notes (path, source) before the deletion; `files` are
/// the paths of its sheets, canvases, and bases, which links name with
/// their extension; `canvases` are the vault's canvases (path, source),
/// and `all_paths` every file's path, for which file a card shows — the
/// same exact-then-case-insensitive rule as a move's canvas planning.
pub fn plan_broken_links(
    notes: &[(String, String)],
    files: &[String],
    canvases: &[(String, String)],
    all_paths: &[String],
    deleted: &str,
) -> Vec<BrokenLink> {
    let paths = || notes.iter().map(|(path, _)| path).chain(files);
    let before = LinkResolver::new(paths().cloned());
    let mut broken = Vec::new();
    let own = pkm_core::companion::companion_path(deleted);
    for (path, source) in notes {
        if path == deleted || own.as_ref() == Some(path) {
            continue;
        }
        let mut links = metadata::links_to(source, MOVABLE_EXTENSIONS);
        links = note_links(source, &links);
        for link in links {
            if before.resolve(path, &link).as_deref() == Some(deleted) {
                broken.push(BrokenLink {
                    path: path.clone(),
                    link: source[link.start_byte..link.end_byte].to_owned(),
                    target: link.target.clone(),
                    start_byte: link.start_byte,
                    end_byte: link.end_byte,
                });
            }
        }
    }
    // Canvas file cards (A3): a card shows the file at exactly its path,
    // or else the one differing only in case — the first in sort order
    // when several do, as `plan_canvas_updates` resolves them. A canvas
    // that is not valid JSON Canvas has no cards to break.
    let query: Vec<String> = if all_paths.is_empty() {
        paths().cloned().collect()
    } else {
        all_paths.to_vec()
    };
    let mut exact: std::collections::HashSet<&str> = std::collections::HashSet::new();
    let mut by_lower: std::collections::HashMap<String, &str> = std::collections::HashMap::new();
    for path in &query {
        exact.insert(path.as_str());
        let lower = path.to_lowercase();
        match by_lower.get(&lower) {
            Some(kept) if *kept <= path.as_str() => {}
            _ => {
                by_lower.insert(lower, path.as_str());
            }
        }
    }
    let card_shows = |file: &str| -> Option<&str> {
        exact
            .get(file)
            .copied()
            .or_else(|| by_lower.get(&file.to_lowercase()).copied())
    };
    for (path, source) in canvases {
        if path == deleted {
            continue;
        }
        let Ok(references) = pkm_core::canvas::file_references(source) else {
            continue;
        };
        for reference in references {
            if card_shows(&reference.file) == Some(deleted) {
                broken.push(BrokenLink {
                    path: path.clone(),
                    link: source[reference.start..reference.end].to_owned(),
                    target: reference.file.clone(),
                    start_byte: reference.start,
                    end_byte: reference.end,
                });
            }
        }
    }
    broken.sort_by(|a, b| (&a.path, a.start_byte).cmp(&(&b.path, b.start_byte)));
    broken
}

/// Applies planned edits to one source, last edit first.
pub fn apply_link_edits(source: &str, edits: &[&LinkEdit]) -> String {
    let mut ordered: Vec<&&LinkEdit> = edits.iter().collect();
    ordered.sort_by_key(|edit| std::cmp::Reverse(edit.start_byte));
    let mut text = source.to_owned();
    for edit in ordered {
        text.replace_range(edit.start_byte..edit.end_byte, &edit.inserted);
    }
    text
}
