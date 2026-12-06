//! Plans the link edits that keep every link pointing at the same note when
//! a note moves. Pure: it takes note paths and sources and returns edits.

use pkm_retrieval::metadata::{self, Link, LinkKind};
use serde::Serialize;

use crate::{Vault, VaultError, load_note, note_info::LinkResolver, search::visit_notes};

/// One planned replacement of a link target inside a note.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LinkEdit {
    /// The note that holds the link, at its path after the move.
    pub path: String,
    /// The byte range of the note part of the target in the current source.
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
    /// `would_resolve_elsewhere`: a link that resolved nowhere would start
    /// resolving to the moved note; `unrepresentable`: no target text found;
    /// `outside_write_scope`: the note holding the link may not be changed by
    /// this client. The path is empty when the client may not read it.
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

/// Plans the edits that keep links meaning the same note after `from` moves
/// to `to`. `notes` are the vault's notes (path, source) before the move.
/// Edits refer to each note's path after the move and its current source.
pub fn plan_link_updates(notes: &[(String, String)], from: &str, to: &str) -> LinkPlan {
    let moved = |path: &str| -> String {
        if path == from {
            to.to_owned()
        } else {
            path.to_owned()
        }
    };
    let before = LinkResolver::new(notes.iter().map(|(path, _)| path.clone()));
    let after = LinkResolver::new(notes.iter().map(|(path, _)| moved(path)));
    let mut plan = LinkPlan::default();
    for (path, source) in notes {
        let new_path = moved(path);
        for link in metadata::links(source) {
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
                    metadata::links(&text).first().is_some_and(|parsed| {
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
    /// Plans the link edits a move of `from` to `to` needs, without writing.
    /// Every note in the vault is read, because a note outside this client's
    /// scope may link to the moved note; edits it would need become problems
    /// (`outside_write_scope`), and their paths are withheld when the client
    /// may not read them.
    pub fn plan_move_links(&self, from: &str, to: &str) -> Result<LinkPlan, VaultError> {
        let mut notes = Vec::new();
        visit_notes(
            &self.root,
            "",
            &crate::access::Access::default(),
            &mut |directory, name, path| {
                match load_note(directory, name.as_ref()) {
                    Ok((note, _)) => notes.push((path.to_owned(), note.source().to_owned())),
                    // Not UTF-8 Markdown or not a regular file: it has no links.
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
        let mut plan = plan_link_updates(&notes, from, to);
        if let Some((_, source)) = notes.iter().find(|(path, _)| path == from) {
            let exists = |path: &str| {
                self.access.can_read(path)
                    && self
                        .root
                        .symlink_metadata(path)
                        .is_ok_and(|metadata| metadata.is_file())
            };
            plan.edits
                .extend(plan_attachment_updates(source, from, to, &exists));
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
        let plan = plan_link_updates(&vault, "Research/Spills.md", "Research/Spill kit.md");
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
        let plan = plan_link_updates(&vault, "Inbox/Plan.md", "Projects/Plan.md");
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
        let plan = plan_link_updates(&vault, "A.md", "New name.md");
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
    fn relative_paths() {
        assert_eq!(relative("Daily", "Research/A.md"), "../Research/A.md");
        assert_eq!(relative("", "Research/A.md"), "Research/A.md");
        assert_eq!(relative("Research", "Research/A.md"), "A.md");
        assert_eq!(relative("A/B", "A/C/D.md"), "../C/D.md");
        assert_eq!(relative("A/B", "A.md"), "../../A.md");
    }
}
