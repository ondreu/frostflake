//! Plans the link edits that keep every link pointing at the same file when
//! a note, sheet, canvas, or base moves: links in notes, and file cards on
//! canvases. Pure: it takes paths and sources and returns edits.

use std::path::Path;

use pkm_core::canvas;
use pkm_retrieval::metadata::{self, Link, LinkKind};
use serde::Serialize;

use crate::{Vault, VaultError, load_note, note_info::LinkResolver, search::visit_files};

/// One planned replacement of a link target inside a note or canvas.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LinkEdit {
    /// The note or canvas that holds the link, at its path after the move.
    pub path: String,
    /// The byte range of the file part of the target in the current
    /// source; in a canvas, the file card's `file` string literal, quotes
    /// included.
    pub start_byte: usize,
    pub end_byte: usize,
    pub removed: String,
    pub inserted: String,
}

/// A link that cannot keep its meaning, so the move needs a decision.
#[derive(Clone, Debug, serde::Deserialize, PartialEq, Eq, Serialize)]
pub struct LinkProblem {
    pub path: String,
    pub start_byte: usize,
    pub end_byte: usize,
    /// `would_resolve_elsewhere`: a link or canvas file card that resolved
    /// nowhere would start resolving to the moved file; `unrepresentable`:
    /// no target text found; `outside_write_scope`: the note or canvas
    /// holding the link may not be changed by this client. The path is
    /// empty when the client may not read it.
    pub reason: String,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct LinkPlan {
    pub edits: Vec<LinkEdit>,
    pub problems: Vec<LinkProblem>,
}

fn folder(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

fn has_md_extension(target: &str) -> bool {
    std::path::Path::new(target)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
}

/// The byte range of the note part of a link's target, relative to the
/// source: what follows `[[` up to `#`, `|`, or `]]`, or what lies inside
/// `(…)` (or `<…>`) up to `#`. Surrounding spaces stay outside the range.
fn target_span(source: &str, link: &Link) -> Option<(usize, usize, bool)> {
    let text = source.get(link.start_byte..link.end_byte)?;
    let (start, end, angle) = match link.kind {
        LinkKind::Wikilink | LinkKind::Embed => {
            let open = if link.kind == LinkKind::Embed { 3 } else { 2 };
            let inner = &text[open..text.len() - 2];
            let end = inner.find(['#', '|']).unwrap_or(inner.len());
            (open, open + end, false)
        }
        LinkKind::Markdown => {
            let open = text.rfind("](")? + 2;
            let inner = &text[open..text.len() - 1];
            let leading = inner.len() - inner.trim_start().len();
            let trimmed = inner.trim();
            if let Some(angled) = trimmed
                .strip_prefix('<')
                .and_then(|value| value.strip_suffix('>'))
            {
                let end = angled.find('#').unwrap_or(angled.len());
                (open + leading + 1, open + leading + 1 + end, true)
            } else {
                let end = trimmed.find('#').unwrap_or(trimmed.len());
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
            '(' => encoded.push_str("%28"),
            ')' => encoded.push_str("%29"),
            '#' => encoded.push_str("%23"),
            '<' => encoded.push_str("%3C"),
            '>' => encoded.push_str("%3E"),
            other => encoded.push(other),
        }
    }
    encoded
}

/// `to` relative to the folder `from`.
fn relative(from: &str, to: &str) -> String {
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
/// keeping the original style where possible.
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
            let name = full.rsplit('/').next().unwrap_or(&full).to_owned();
            if link.target.contains('/') {
                vec![full]
            } else {
                vec![name, full]
            }
        }
        LinkKind::Markdown => {
            let path = if raw.starts_with('/') {
                format!("/{destination}")
            } else {
                relative(folder(source), destination)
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
    let moved = |path: &str| -> String {
        if path == from {
            to.to_owned()
        } else {
            path.to_owned()
        }
    };
    let paths = || notes.iter().map(|(path, _)| path).chain(files);
    let before = LinkResolver::new(paths().cloned());
    let after = LinkResolver::new(paths().map(|path| moved(path)));
    let mut plan = LinkPlan::default();
    for (path, source) in notes {
        let new_path = moved(path);
        for link in metadata::links_to(source, crate::MOVABLE_EXTENSIONS) {
            let old_target = before.resolve(path, &link);
            let expected = old_target.as_deref().map(moved);
            let actual = after.resolve(&new_path, &link);
            if actual == expected {
                continue;
            }
            let Some(expected) = expected else {
                plan.problems.push(LinkProblem {
                    path: new_path.clone(),
                    start_byte: link.start_byte,
                    end_byte: link.end_byte,
                    reason: "would_resolve_elsewhere".into(),
                });
                continue;
            };
            let Some((start, end, angle)) = target_span(source, &link) else {
                plan.problems.push(LinkProblem {
                    path: new_path.clone(),
                    start_byte: link.start_byte,
                    end_byte: link.end_byte,
                    reason: "unrepresentable".into(),
                });
                continue;
            };
            let raw = &source[start..end];
            let chosen = candidates(&link, raw, angle, &new_path, &expected)
                .into_iter()
                .find(|candidate| {
                    let text = format!(
                        "{}{candidate}{}",
                        &source[link.start_byte..start],
                        &source[end..link.end_byte]
                    );
                    metadata::links_to(&text, crate::MOVABLE_EXTENSIONS)
                        .first()
                        .is_some_and(|parsed| {
                            parsed.end_byte == text.len()
                                && after.resolve(&new_path, parsed).as_deref() == Some(&expected)
                        })
                });
            match chosen {
                Some(inserted) => plan.edits.push(LinkEdit {
                    path: new_path.clone(),
                    start_byte: start,
                    end_byte: end,
                    removed: raw.to_owned(),
                    inserted,
                }),
                None => plan.problems.push(LinkProblem {
                    path: new_path.clone(),
                    start_byte: link.start_byte,
                    end_byte: link.end_byte,
                    reason: "unrepresentable".into(),
                }),
            }
        }
    }
    plan
}

/// Plans the edits that keep canvas file cards showing the same file after
/// `from` (a note, sheet, canvas, or base) moves to `to`. `canvases` are the
/// vault's canvases (path, source) and `paths` every file's path, both
/// before the move.
///
/// A card's `file` is a vault-relative path: it shows the file at exactly
/// that path, or else the file whose path differs only in case, as links
/// resolve. Each edit replaces the whole JSON string literal of the value,
/// quotes included, with the new path written as a JSON string; the card's
/// `subpath` and every other byte stay. A card that showed no file and
/// would show the moved file at `to` is a problem
/// (`would_resolve_elsewhere`), as for links.
///
/// A canvas that is not valid JSON Canvas has no cards Obsidian or the apps
/// can show, so it is skipped without a problem, as a note that is not
/// UTF-8 has no links.
pub(crate) fn plan_canvas_updates(
    canvases: &[(String, String)],
    paths: &[String],
    from: &str,
    to: &str,
) -> LinkPlan {
    let moved = |path: &str| -> String {
        if path == from {
            to.to_owned()
        } else {
            path.to_owned()
        }
    };
    let before = CardResolver::new(paths.iter().cloned());
    let after = CardResolver::new(paths.iter().map(|path| moved(path)));
    let mut plan = LinkPlan::default();
    for (path, source) in canvases {
        let Ok(references) = canvas::file_references(source) else {
            continue;
        };
        let new_path = moved(path);
        for reference in references {
            let shown = before.resolve(&reference.file);
            if shown == Some(from) {
                let inserted = canvas::file_value(to);
                let removed = &source[reference.start..reference.end];
                if inserted != removed {
                    plan.edits.push(LinkEdit {
                        path: new_path.clone(),
                        start_byte: reference.start,
                        end_byte: reference.end,
                        removed: removed.to_owned(),
                        inserted,
                    });
                }
            } else if shown.is_none() && after.resolve(&reference.file) == Some(to) {
                plan.problems.push(LinkProblem {
                    path: new_path.clone(),
                    start_byte: reference.start,
                    end_byte: reference.end,
                    reason: "would_resolve_elsewhere".into(),
                });
            }
        }
    }
    plan
}

/// Which file a canvas file card shows: the file at exactly its path, or
/// else the one whose path differs only in case (the first in sort order
/// when several do).
struct CardResolver {
    exact: std::collections::HashSet<String>,
    by_lower: std::collections::HashMap<String, String>,
}

impl CardResolver {
    fn new(paths: impl IntoIterator<Item = String>) -> Self {
        let mut exact = std::collections::HashSet::new();
        let mut by_lower: std::collections::HashMap<String, String> =
            std::collections::HashMap::new();
        for path in paths {
            let lower = path.to_lowercase();
            match by_lower.get(&lower) {
                Some(kept) if kept.as_str() <= path.as_str() => {}
                _ => {
                    by_lower.insert(lower, path.clone());
                }
            }
            exact.insert(path);
        }
        Self { exact, by_lower }
    }

    fn resolve(&self, file: &str) -> Option<&str> {
        self.exact
            .get(file)
            .or_else(|| self.by_lower.get(&file.to_lowercase()))
            .map(String::as_str)
    }
}

/// Plans edits for relative Markdown links to non-note files (attachments)
/// in the moved note, which point elsewhere once its folder changes.
/// `exists` tells whether a vault-relative file exists.
pub(crate) fn plan_attachment_updates(
    source: &str,
    from: &str,
    to: &str,
    exists: &dyn Fn(&str) -> bool,
) -> Vec<LinkEdit> {
    if folder(from) == folder(to) {
        return Vec::new();
    }
    let mut edits = Vec::new();
    for target in metadata::relative_targets(source) {
        if has_md_extension(&target.path) {
            continue;
        }
        let Some(file) = crate::note_info::join(folder(from), &target.path) else {
            continue;
        };
        if !exists(&file) {
            continue;
        }
        let raw = &source[target.start_byte..target.end_byte];
        let path = relative(folder(to), &file);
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
    edits
}

/// Applies planned edits to one source, last edit first.
#[cfg(test)]
fn apply_link_edits(source: &str, edits: &[&LinkEdit]) -> String {
    let mut ordered: Vec<&&LinkEdit> = edits.iter().collect();
    ordered.sort_by_key(|edit| std::cmp::Reverse(edit.start_byte));
    let mut text = source.to_owned();
    for edit in ordered {
        text.replace_range(edit.start_byte..edit.end_byte, &edit.inserted);
    }
    text
}

/// Groups edits by note path.
#[cfg(test)]
fn edits_by_path(plan: &LinkPlan) -> std::collections::HashMap<&str, Vec<&LinkEdit>> {
    let mut grouped: std::collections::HashMap<&str, Vec<&LinkEdit>> =
        std::collections::HashMap::new();
    for edit in &plan.edits {
        grouped.entry(edit.path.as_str()).or_default().push(edit);
    }
    grouped
}

impl Vault {
    /// Plans the link edits a move of `from` (a note, sheet, canvas, or
    /// base) to `to` needs, without writing: links in notes, and file cards
    /// on canvases. Every note and canvas in the vault is read, because one
    /// outside this client's scope may link to the moved file; edits it
    /// would need become problems (`outside_write_scope`), and their paths
    /// are withheld when the client may not read them.
    ///
    /// Bases are not rewritten: a base's filters may name paths (for
    /// example `file.inFolder("Data")` or `file.path == "Data/Parts.csv"`),
    /// but they are YAML expressions this plan does not edit, so a base
    /// that names the moved file by path keeps naming its old path.
    pub fn plan_move_links(&self, from: &str, to: &str) -> Result<LinkPlan, VaultError> {
        let mut notes = Vec::new();
        let mut canvases = Vec::new();
        // Sheets, canvases, and bases, which links name with their extension.
        let mut files = Vec::new();
        // Every file, for which file a canvas card shows.
        let mut paths = Vec::new();
        visit_files(
            &self.root,
            "",
            &crate::access::Access::default(),
            false,
            &mut |directory, name, path| {
                paths.push(path.to_owned());
                let extension = Path::new(name)
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .map(str::to_ascii_lowercase);
                let into = match extension.as_deref() {
                    Some("md") => &mut notes,
                    Some("canvas") => {
                        files.push(path.to_owned());
                        &mut canvases
                    }
                    Some(kind) if crate::MOVABLE_EXTENSIONS.contains(&kind) => {
                        files.push(path.to_owned());
                        return Ok(());
                    }
                    _ => return Ok(()),
                };
                match load_note(directory, name.as_ref()) {
                    Ok((note, _)) => into.push((path.to_owned(), note.source().to_owned())),
                    // Not UTF-8 or not a regular file: it has no links.
                    Err(VaultError::NotRegularFile) => {}
                    Err(VaultError::Io(error))
                        if matches!(
                            error.kind(),
                            std::io::ErrorKind::NotFound | std::io::ErrorKind::InvalidData
                        ) => {}
                    Err(error) => return Err(error),
                }
                Ok(())
            },
        )?;
        let mut plan = plan_link_updates(&notes, &files, from, to);
        let cards = plan_canvas_updates(&canvases, &paths, from, to);
        plan.edits.extend(cards.edits);
        plan.problems.extend(cards.problems);
        if let Some((_, source)) = notes.iter().find(|(path, _)| path == from) {
            let exists = |path: &str| {
                self.access.can_read(path)
                    && self
                        .root
                        .symlink_metadata(path)
                        .is_ok_and(|metadata| metadata.is_file())
            };
            // A relative link to a sheet, canvas, or base is planned above
            // as a link; the same span is not planned twice.
            let planned: Vec<(usize, usize)> = plan
                .edits
                .iter()
                .filter(|edit| edit.path == to)
                .map(|edit| (edit.start_byte, edit.end_byte))
                .chain(
                    plan.problems
                        .iter()
                        .filter(|problem| problem.path == to)
                        .map(|problem| (problem.start_byte, problem.end_byte)),
                )
                .collect();
            let attachments = plan_attachment_updates(source, from, to, &exists);
            plan.edits.extend(attachments.into_iter().filter(|edit| {
                !planned
                    .iter()
                    .any(|(start, end)| edit.start_byte < *end && *start < edit.end_byte)
            }));
        }
        let mut outside = Vec::new();
        plan.edits.retain(|edit| {
            let writable = self.access.can_write(&edit.path);
            if !writable {
                outside.push(LinkProblem {
                    path: edit.path.clone(),
                    start_byte: edit.start_byte,
                    end_byte: edit.end_byte,
                    reason: "outside_write_scope".into(),
                });
            }
            writable
        });
        plan.problems.extend(outside);
        // Notes are visited in directory order; report in path order.
        plan.edits
            .sort_by(|a, b| (&a.path, a.start_byte).cmp(&(&b.path, b.start_byte)));
        plan.problems
            .sort_by(|a, b| (&a.path, a.start_byte).cmp(&(&b.path, b.start_byte)));
        for problem in &mut plan.problems {
            if !self.access.can_read(&problem.path) {
                problem.path = String::new();
                problem.start_byte = 0;
                problem.end_byte = 0;
            }
        }
        Ok(plan)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn notes(items: &[(&str, &str)]) -> Vec<(String, String)> {
        items
            .iter()
            .map(|(path, source)| ((*path).to_owned(), (*source).to_owned()))
            .collect()
    }

    fn rewritten(notes: &[(String, String)], plan: &LinkPlan, path: &str, from: &str) -> String {
        let source = &notes.iter().find(|(p, _)| p == from).unwrap().1;
        let grouped = edits_by_path(plan);
        apply_link_edits(source, grouped.get(path).map_or(&[][..], Vec::as_slice))
    }

    #[test]
    fn rename_keeps_every_link_style() {
        let vault = notes(&[
            ("Research/Spills.md", "# Spills\n"),
            (
                "Daily/2026-12-06.md",
                "See [[Spills]], [[Spills#Steps|the steps]], ![[Spills]], \
                 [[Research/Spills.md]], [kit](../Research/Spills.md#Steps), \
                 [abs](/Research/Spills.md), `[[Spills]]`, [[Other]].\r\n",
            ),
        ]);
        let plan = plan_link_updates(&vault, &[], "Research/Spills.md", "Research/Spill kit.md");
        assert!(plan.problems.is_empty(), "{plan:?}");
        assert_eq!(
            rewritten(&vault, &plan, "Daily/2026-12-06.md", "Daily/2026-12-06.md"),
            "See [[Spill kit]], [[Spill kit#Steps|the steps]], ![[Spill kit]], \
             [[Research/Spill kit.md]], [kit](../Research/Spill%20kit.md#Steps), \
             [abs](/Research/Spill%20kit.md), `[[Spills]]`, [[Other]].\r\n"
        );
    }

    #[test]
    fn moving_a_note_fixes_its_own_relative_links_and_ambiguous_names() {
        let vault = notes(&[
            ("Inbox/Plan.md", "Steps in [kit](Kit.md) and [[Kit]].\n"),
            ("Inbox/Kit.md", "# Inbox kit\n"),
            ("Projects/Kit.md", "# Project kit\n"),
            (
                "Projects/Index.md",
                "Read [[Plan]] and [<p>](<../Inbox/Plan.md>).\n",
            ),
        ]);
        let plan = plan_link_updates(&vault, &[], "Inbox/Plan.md", "Projects/Plan.md");
        assert!(plan.problems.is_empty(), "{plan:?}");
        // The moved note's links must still mean the Inbox kit, although a
        // bare [[Kit]] would now prefer Projects/Kit.md.
        assert_eq!(
            rewritten(&vault, &plan, "Projects/Plan.md", "Inbox/Plan.md"),
            "Steps in [kit](../Inbox/Kit.md) and [[Inbox/Kit]].\n"
        );
        assert_eq!(
            rewritten(&vault, &plan, "Projects/Index.md", "Projects/Index.md"),
            "Read [[Plan]] and [<p>](<Plan.md>).\n"
        );
    }

    #[test]
    fn a_ghost_link_that_would_start_resolving_is_reported() {
        let vault = notes(&[("A.md", "# A\n"), ("B.md", "Waiting for [[New name]].\n")]);
        let plan = plan_link_updates(&vault, &[], "A.md", "New name.md");
        assert!(plan.edits.is_empty());
        assert_eq!(plan.problems.len(), 1);
        assert_eq!(plan.problems[0].reason, "would_resolve_elsewhere");
    }

    #[test]
    fn attachments_of_the_moved_note_follow_it() {
        let source = "![chart](../assets/Q4%20chart.png) [pdf](<files/a b.pdf>) \
                      [web](https://example.com/x.png) [[img.png]] [note](Other.md)\n";
        let existing = ["assets/Q4 chart.png", "Research/files/a b.pdf"];
        let exists = |path: &str| existing.contains(&path);
        let edits =
            plan_attachment_updates(source, "Research/Note.md", "Archive/2026/Note.md", &exists);
        let rewritten: Vec<_> = edits.iter().map(|edit| edit.inserted.as_str()).collect();
        assert_eq!(
            rewritten,
            [
                "../../assets/Q4%20chart.png",
                "../../Research/files/a b.pdf"
            ]
        );
        assert!(
            plan_attachment_updates(source, "Research/Note.md", "Research/New.md", &exists)
                .is_empty()
        );
    }

    #[test]
    fn links_to_a_moved_sheet_keep_their_style_and_extension() {
        let vault = notes(&[
            (
                "Daily/2026-12-07.md",
                "See [[Parts.csv]], [[parts.CSV|the parts]], ![[Parts.csv]], \
                 [[Data/Parts.csv|by path]], [rel](../Data/Parts.csv), \
                 [abs](/Data/Parts.csv), [angle](<../Data/Parts.csv>), \
                 `[[Parts.csv]]`, [[Parts]], [[Data/Parts]].\r\n",
            ),
            ("Data/Index.md", "[parts](Parts.csv) and [[Parts.csv]]\n"),
        ]);
        let files = ["Data/Parts.csv".to_owned(), "Maps/Plant.canvas".to_owned()];
        let plan = plan_link_updates(&vault, &files, "Data/Parts.csv", "Archive/Spare parts.csv");
        assert!(plan.problems.is_empty(), "{plan:?}");
        assert_eq!(
            rewritten(&vault, &plan, "Daily/2026-12-07.md", "Daily/2026-12-07.md"),
            "See [[Spare parts.csv]], [[Spare parts.csv|the parts]], ![[Spare parts.csv]], \
             [[Archive/Spare parts.csv|by path]], [rel](../Archive/Spare%20parts.csv), \
             [abs](/Archive/Spare%20parts.csv), [angle](<../Archive/Spare parts.csv>), \
             `[[Parts.csv]]`, [[Parts]], [[Data/Parts]].\r\n"
        );
        assert_eq!(
            rewritten(&vault, &plan, "Data/Index.md", "Data/Index.md"),
            "[parts](../Archive/Spare%20parts.csv) and [[Spare parts.csv]]\n"
        );
        // Without the sheet among the vault's files the links resolve to
        // nothing, so nothing would be planned: the resolver must know it.
        assert!(
            plan_link_updates(&vault, &[], "Data/Parts.csv", "Archive/P.csv")
                .edits
                .is_empty()
        );
    }

    #[test]
    fn canvas_cards_follow_the_file_they_show() {
        let canvases = notes(&[
            (
                "Maps/Plant.canvas",
                r##"{"nodes":[{"id":"a","type":"file","file":"Research/Spills.md","subpath":"#Steps","x":0,"y":0,"width":1,"height":1},{"id":"b","type":"file","file":"research/OTHER.md","x":0,"y":0,"width":1,"height":1},{"id":"c","type":"file","file":"Archive/Spills.md","x":0,"y":0,"width":1,"height":1},{"id":"d","type":"text","text":"Research/Spills.md","x":0,"y":0,"width":1,"height":1}]}"##,
            ),
            (
                "Maps/Broken.canvas",
                "{\"nodes\":[{\"file\":\"Research/Spills.md\"",
            ),
        ]);
        let paths: Vec<String> = [
            "Research/Spills.md",
            "Research/Other.md",
            "Maps/Plant.canvas",
            "Maps/Broken.canvas",
        ]
        .map(str::to_owned)
        .to_vec();
        let plan = plan_canvas_updates(&canvases, &paths, "Research/Spills.md", "Archive/S.md");
        assert!(plan.problems.is_empty(), "{plan:?}");
        assert_eq!(plan.edits.len(), 1, "{plan:?}");
        let edit = &plan.edits[0];
        assert_eq!(edit.path, "Maps/Plant.canvas");
        assert_eq!(
            (edit.removed.as_str(), edit.inserted.as_str()),
            ("\"Research/Spills.md\"", "\"Archive/S.md\"")
        );
        assert_eq!(&canvases[0].1[edit.start_byte..edit.end_byte], edit.removed);

        // A card names a file by a path that differs in case; a card that
        // showed nothing and would show the moved file is a problem.
        let plan = plan_canvas_updates(&canvases, &paths, "Research/Other.md", "Archive/Spills.md");
        let removed: Vec<_> = plan
            .edits
            .iter()
            .map(|edit| edit.removed.as_str())
            .collect();
        assert_eq!(removed, ["\"research/OTHER.md\""]);
        assert_eq!(plan.problems.len(), 1, "{plan:?}");
        assert_eq!(plan.problems[0].reason, "would_resolve_elsewhere");

        // An exact path wins over one that differs only in case.
        let both = [
            "Research/Spills.md".to_owned(),
            "research/spills.md".to_owned(),
        ];
        let canvas = notes(&[(
            "Plant.canvas",
            r#"{"nodes":[{"id":"a","type":"file","file":"research/spills.md"}]}"#,
        )]);
        assert!(
            plan_canvas_updates(&canvas, &both, "Research/Spills.md", "S.md")
                .edits
                .is_empty()
        );
        // A canvas that moves keeps its own cards, unless one shows itself.
        let own = notes(&[(
            "Plant.canvas",
            r#"{"nodes":[{"id":"a","type":"file","file":"Plant.canvas"}]}"#,
        )]);
        let plan = plan_canvas_updates(
            &own,
            &["Plant.canvas".to_owned()],
            "Plant.canvas",
            "Maps/Plant.canvas",
        );
        assert_eq!(plan.edits[0].path, "Maps/Plant.canvas");
        assert_eq!(plan.edits[0].inserted, "\"Maps/Plant.canvas\"");
    }

    #[test]
    fn relative_paths() {
        assert_eq!(relative("Daily", "Research/A.md"), "../Research/A.md");
        assert_eq!(relative("", "Research/A.md"), "Research/A.md");
        assert_eq!(relative("Research", "Research/A.md"), "A.md");
        assert_eq!(relative("A/B", "A/C/D.md"), "../C/D.md");
        assert_eq!(relative("A/B", "A.md"), "../../A.md");
    }
}
