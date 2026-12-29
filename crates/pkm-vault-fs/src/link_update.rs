//! Plans the link edits that keep every link pointing at the same file when
//! a note, sheet, canvas, or base moves: links in notes, and file cards on
//! canvases. The pure planner lives in `pkm_retrieval::link_update` so the
//! desktop, web, and MCP hosts share one implementation; this module keeps
//! the disk walk, the folder-scope rules, canvas file cards, and the
//! attachment repairs of the moved note itself.

use std::path::Path;

use pkm_core::canvas;

use crate::{
    Vault, VaultError,
    access::Access,
    search::{visit_files, visit_files_and_companions},
};

pub use pkm_retrieval::link_update::{
    BrokenLink, LinkEdit, LinkPlan, LinkProblem, MOVABLE_EXTENSIONS, plan_attachment_updates,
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
    canvases: &[(&str, &str)],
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
    for &(path, source) in canvases {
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
    /// The links in the properties of the file now at `to` that lead to it,
    /// planned against the vault as it was with the file at `from`.
    pub(crate) fn plan_own_properties(
        &self,
        from: &str,
        to: &str,
        properties: &pkm_core::Note,
    ) -> Result<LinkPlan, VaultError> {
        let mut notes: Vec<String> = Vec::new();
        let mut files = Vec::new();
        visit_files(
            &self.root,
            "",
            &Access::default(),
            false,
            &mut |_, name, path| {
                let extension = Path::new(name)
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .map(str::to_ascii_lowercase);
                let path = if path == to { from } else { path }.to_owned();
                match extension.as_deref() {
                    Some("md") => notes.push(path),
                    Some(kind) if MOVABLE_EXTENSIONS.contains(&kind) => files.push(path),
                    _ => {}
                }
                Ok(())
            },
        )?;
        let own = pkm_core::companion::companion_path(from).ok_or(VaultError::InvalidNotePath)?;
        let links = pkm_retrieval::metadata::links_to(properties.source(), MOVABLE_EXTENSIONS);
        let mut texts: Vec<(&str, &str, &[pkm_retrieval::metadata::Link])> = notes
            .iter()
            .map(|path| (path.as_str(), "", [].as_slice()))
            .collect();
        texts.push((&own, properties.source(), &links));
        Ok(pkm_retrieval::link_update::plan_link_updates_borrowed(
            &texts, &files, from, to,
        ))
    }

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
    ///
    /// A note already at `to` (one made from the note at `from`) is what the
    /// links should lead to: it is planned as if `from` became it.
    pub fn plan_move_links(&self, from: &str, to: &str) -> Result<LinkPlan, VaultError> {
        // Notes and canvases read through the stamp-keyed parse cache
        // (`cached_note`), which on a cache miss fills only the link
        // fields the planner reads (the tags/properties/tasks/headings
        // derivations stay lazy for a later scan), exactly like
        // backlinks/tasks/Bases read through the same cache: an
        // unchanged file serves its cached source, an externally edited
        // file has a new stamp and is re-read, and a file changed while
        // being read is stored under `Stamp::NEVER` and never served
        // stale. The planner below still sees every note's current
        // source and the full file list, and the `links_changed`
        // re-plan equality check in apply is untouched, so a note
        // edited between preview and apply is still detected. No
        // fsync, journal, or write-ordering change: durability is
        // exactly as before (option A of
        // `docs/perf/2026-12-12-rename-apply.md`).
        let mut notes: Vec<(
            String,
            std::sync::Arc<str>,
            std::sync::Arc<[pkm_retrieval::metadata::Link]>,
        )> = Vec::new();
        let mut canvases: Vec<(String, std::sync::Arc<str>)> = Vec::new();
        // Sheets, canvases, and bases, which links name with their extension.
        let mut files = Vec::new();
        // Every file, for which file a canvas card shows.
        let mut paths = Vec::new();
        let mut visited: Vec<String> = Vec::new();
        let own = pkm_core::companion::companion_path(from);
        visit_files_and_companions(
            &self.root,
            &Access::default(),
            &mut |directory, name, path| {
                // Properties may link to what moves; no link leads to them.
                if !name.starts_with('.') {
                    paths.push(path.to_owned());
                } else if own.as_deref() == Some(path) {
                    // Its own properties follow once they are beside it again:
                    // see `follow_own_properties`.
                    return Ok(());
                }
                let extension = Path::new(name)
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .map(str::to_ascii_lowercase);
                match extension.as_deref() {
                    Some("md") => {
                        if let Some(parsed) = self.cached_note(directory, name.as_ref(), path)? {
                            notes.push((
                                path.to_owned(),
                                parsed.source().clone(),
                                parsed.movable_links.clone(),
                            ));
                            visited.push(path.to_owned());
                        }
                    }
                    Some("canvas") => {
                        files.push(path.to_owned());
                        if let Some(parsed) = self.cached_note(directory, name.as_ref(), path)? {
                            canvases.push((path.to_owned(), parsed.source().clone()));
                            visited.push(path.to_owned());
                        }
                    }
                    Some(kind) if crate::MOVABLE_EXTENSIONS.contains(&kind) => {
                        files.push(path.to_owned());
                    }
                    _ => {}
                }
                Ok(())
            },
        )?;
        self.evict_note_cache(&visited)?;
        if from != to {
            notes.retain(|(path, _, _)| path != to);
            canvases.retain(|(path, _)| path != to);
            files.retain(|path| path != to);
            paths.retain(|path| path != to);
        }
        // The planner borrows the cached sources and link slices directly:
        // cloning every note's source and links into owned copies here
        // cost ~300 ms of the cold preview on the 10,000-note vault on top
        // of the read itself. Same plan, byte for byte, as the owned form.
        let borrowed: Vec<(&str, &str, &[pkm_retrieval::metadata::Link])> = notes
            .iter()
            .map(|(path, source, links)| (path.as_str(), source.as_ref(), links.as_ref()))
            .collect();
        let canvases_borrowed: Vec<(&str, &str)> = canvases
            .iter()
            .map(|(path, source)| (path.as_str(), source.as_ref()))
            .collect();
        let mut plan =
            pkm_retrieval::link_update::plan_link_updates_borrowed(&borrowed, &files, from, to);
        let cards = plan_canvas_updates(&canvases_borrowed, &paths, from, to);
        plan.edits.extend(cards.edits);
        plan.problems.extend(cards.problems);
        if let Some((_, source, _)) = notes.iter().find(|(path, _, _)| path == from) {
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
        for problem in plan.problems.iter_mut().chain(&mut plan.unwritten) {
            if !self.access.can_read(&problem.path) {
                problem.path = String::new();
                problem.start_byte = 0;
                problem.end_byte = 0;
            }
        }
        Ok(plan)
    }
}
