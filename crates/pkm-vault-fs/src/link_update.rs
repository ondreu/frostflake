//! Plans the link edits that keep every link pointing at the same file when
//! a note, sheet, canvas, or base moves: links in notes, and file cards on
//! canvases. The pure planner lives in `pkm_retrieval::link_update` so the
//! desktop, web, and MCP hosts share one implementation; this module keeps
//! the disk walk, the folder-scope rules, canvas file cards, and the
//! attachment repairs of the moved note itself.

use std::path::Path;

use pkm_core::canvas;

use crate::{Vault, VaultError, load_note, search::visit_files};

pub use pkm_retrieval::link_update::{
    BrokenLink, LinkEdit, LinkPlan, LinkProblem, MOVABLE_EXTENSIONS, plan_attachment_updates,
    plan_link_updates,
};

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
