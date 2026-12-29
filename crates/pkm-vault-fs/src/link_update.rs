//! Plans the link edits that keep every link pointing at the same file when
//! a note, sheet, canvas, or base moves: links in notes, and file cards on
//! canvases. The pure planner lives in `pkm_retrieval::link_update` so the
//! desktop, web, and MCP hosts share one implementation; this module keeps
//! the disk walk, the folder-scope rules, canvas file cards, and the
//! attachment repairs of the moved note itself.

use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::Arc,
};

use pkm_core::{Note, canvas, companion::companion_path};
use pkm_retrieval::{
    links::LinkResolver,
    metadata::{Link, LinkKind},
};

use crate::{
    Vault, VaultError,
    access::Access,
    moves::LinkUpdate,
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

/// A text as one read gave it: its edits and its revision belong together.
struct LinkedText {
    path: String,
    source: Arc<str>,
    links: Arc<[Link]>,
    revision: String,
}

/// What a link plan reads of the vault.
#[derive(Default)]
struct Linked {
    notes: Vec<LinkedText>,
    canvases: Vec<LinkedText>,
    /// Sheets, canvases, and bases, which links name with their extension.
    files: Vec<String>,
    /// Every file, for which file a canvas card shows.
    paths: Vec<String>,
}

impl Linked {
    /// The planned edits as the updates of a batch, at the revision of the
    /// very text they were planned in. `before` gives the path a text was read
    /// at. `None` when an edit does not replace the link it was planned for.
    fn updates(&self, plan: &LinkPlan, before: impl Fn(&str) -> String) -> Option<Vec<LinkUpdate>> {
        let texts: HashMap<&str, &LinkedText> = self
            .notes
            .iter()
            .chain(&self.canvases)
            .map(|text| (text.path.as_str(), text))
            .collect();
        let mut updates = plan
            .edits
            .iter()
            .map(|edit| {
                let text = texts.get(before(&edit.path).as_str())?;
                let there = text.source.get(edit.start_byte..edit.end_byte)?;
                (there == edit.removed).then(|| LinkUpdate {
                    path: edit.path.clone(),
                    expected_revision: text.revision.clone(),
                    start_byte: edit.start_byte,
                    end_byte: edit.end_byte,
                    replacement: edit.inserted.clone(),
                })
            })
            .collect::<Option<Vec<_>>>()?;
        updates.sort();
        Some(updates)
    }
}

#[cfg(test)]
thread_local! {
    /// Runs once the texts of a plan are read, as a change by someone else.
    pub(crate) static AFTER_READ: std::cell::Cell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::Cell::new(None) };
}

impl Vault {
    /// Reads every note and canvas, and the hidden notes with the properties
    /// of canvases, drawings and tables, and lists every other file, whatever this
    /// client may see: a link in a place it may not see still has to keep its
    /// note. What it may not see is withheld from the plan
    /// ([`Vault::within_scope`]).
    ///
    /// Notes and canvases come through the stamp-keyed parse cache, which on a
    /// miss fills only the links: an unchanged file serves its cached source,
    /// a changed one has a new stamp and is read again, and a file changed
    /// while being read is never served stale (option A of
    /// `docs/perf/2026-12-12-rename-apply.md`).
    fn linked(&self) -> Result<Linked, VaultError> {
        let mut linked = Linked::default();
        let mut visited: Vec<String> = Vec::new();
        visit_files_and_companions(
            &self.root,
            &Access::default(),
            &mut |directory, name, path| {
                // Properties may link to a file; no link leads to them.
                if !name.starts_with('.') {
                    linked.paths.push(path.to_owned());
                }
                let extension = Path::new(name)
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .map(str::to_ascii_lowercase);
                let texts = match extension.as_deref() {
                    Some("md") => &mut linked.notes,
                    Some("canvas") => {
                        linked.files.push(path.to_owned());
                        &mut linked.canvases
                    }
                    Some(kind) if crate::MOVABLE_EXTENSIONS.contains(&kind) => {
                        linked.files.push(path.to_owned());
                        return Ok(());
                    }
                    _ => return Ok(()),
                };
                if let Some(parsed) = self.cached_note(directory, name.as_ref(), path)? {
                    texts.push(LinkedText {
                        path: path.to_owned(),
                        source: parsed.source().clone(),
                        links: parsed.movable_links.clone(),
                        revision: parsed.revision.to_string(),
                    });
                    visited.push(path.to_owned());
                }
                Ok(())
            },
        )?;
        self.evict_note_cache(&visited)?;
        #[cfg(test)]
        if let Some(change) = AFTER_READ.take() {
            change();
        }
        Ok(linked)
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
        Ok(self.read_move_links(from, to)?.0)
    }

    /// [`Vault::plan_move_links`] with its edits as the updates of a batch;
    /// a change between the two is a conflict.
    pub(crate) fn plan_move_updates(
        &self,
        from: &str,
        to: &str,
    ) -> Result<(LinkPlan, Vec<LinkUpdate>), VaultError> {
        let (plan, linked) = self.read_move_links(from, to)?;
        let before = |path: &str| if path == to { from } else { path }.to_owned();
        let updates = linked.updates(&plan, before).ok_or_else(changed)?;
        Ok((plan, updates))
    }

    /// The links in the properties of the file now at `to` that lead to it,
    /// planned against the vault as it was with the file at `from`.
    pub(crate) fn plan_own_properties(
        &self,
        from: &str,
        to: &str,
        properties: &Note,
    ) -> Result<LinkPlan, VaultError> {
        let mut notes: Vec<String> = Vec::new();
        let mut files = Vec::new();
        visit_files(
            &self.root,
            "",
            &Access::default(),
            false,
            &mut |_, name, path| {
                // A file made at the old path since is not the one that moved.
                if path == from && from != to {
                    return Ok(());
                }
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
        let own = companion_path(from).ok_or(VaultError::InvalidNotePath)?;
        let links = pkm_retrieval::metadata::links_to(properties.source(), MOVABLE_EXTENSIONS);
        let mut texts: Vec<(&str, &str, &[Link])> = notes
            .iter()
            .map(|path| (path.as_str(), "", [].as_slice()))
            .collect();
        texts.push((&own, properties.source(), &links));
        Ok(pkm_retrieval::link_update::plan_link_updates_borrowed(
            &texts, &files, from, to,
        ))
    }

    fn read_move_links(&self, from: &str, to: &str) -> Result<(LinkPlan, Linked), VaultError> {
        let mut linked = self.linked()?;
        if from != to {
            linked.notes.retain(|text| text.path != to);
            linked.canvases.retain(|text| text.path != to);
            linked.files.retain(|path| path != to);
            linked.paths.retain(|path| path != to);
        }
        // Its own properties follow once they are beside it again (see
        // `follow_own_properties`), and what an earlier file left at `to` goes
        // to the Trash: neither is written by this plan.
        let beside = [companion_path(from), companion_path(to)];
        linked
            .notes
            .retain(|text| !beside.iter().flatten().any(|own| *own == text.path));
        // Borrowed: copies of every source and link cost ~300 ms of a cold
        // preview of 10,000 notes.
        let notes: Vec<(&str, &str, &[Link])> = linked
            .notes
            .iter()
            .map(|text| {
                (
                    text.path.as_str(),
                    text.source.as_ref(),
                    text.links.as_ref(),
                )
            })
            .collect();
        let canvases = borrowed(&linked.canvases);
        let mut plan =
            pkm_retrieval::link_update::plan_link_updates_borrowed(&notes, &linked.files, from, to);
        let cards = plan_canvas_updates(&canvases, &linked.paths, from, to);
        plan.edits.extend(cards.edits);
        plan.problems.extend(cards.problems);
        if let Some((_, source, _)) = notes.iter().find(|(path, _, _)| *path == from) {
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
                        .chain(&plan.unwritten)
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
        let plan = self.within_scope(plan, &linked.paths, |path| {
            if path == from { to } else { path }.to_owned()
        });
        Ok((plan, linked))
    }

    /// The link updates a new file of any kind at `to` needs, so that every
    /// link leads where it leads now, or the links that cannot be kept. Most
    /// new files have a name of their own, and then nothing is read.
    /// `planned` are texts that are to be written before it.
    pub(crate) fn plan_new_links(
        &self,
        to: &str,
        planned: &HashMap<String, Note>,
    ) -> Result<(Vec<LinkProblem>, Vec<LinkUpdate>), VaultError> {
        use pkm_retrieval::link_update::has_namesake;
        let mut namesake = has_namesake(planned.keys().map(String::as_str), to);
        // Also one this client may not see: a link to it must not change hands.
        let everything = Access::default();
        visit_files(&self.root, "", &everything, false, &mut |_, _, path| {
            namesake |= has_namesake([path], to);
            Ok(())
        })?;
        if !namesake {
            return Ok(Default::default());
        }
        let mut linked = self.linked()?;
        // Properties an earlier file left there go to the Trash.
        let left = companion_path(to);
        linked
            .notes
            .retain(|text| Some(&text.path) != left.as_ref());
        for (path, note) in planned {
            let extension = path.rsplit('.').next().unwrap_or_default();
            let texts = match extension.to_ascii_lowercase().as_str() {
                "md" => Some(&mut linked.notes),
                "canvas" => Some(&mut linked.canvases),
                _ => None,
            };
            if let Some(texts) = texts {
                texts.retain(|text| text.path != *path);
                texts.push(LinkedText {
                    path: path.clone(),
                    source: note.source().into(),
                    links: Arc::default(),
                    revision: note.revision().to_string(),
                });
            }
            let hidden = pkm_core::companion::companion_owner(path).is_some();
            if !hidden && !linked.paths.contains(path) {
                linked.paths.push(path.clone());
            }
        }
        let texts: HashSet<&str> = linked
            .notes
            .iter()
            .chain(&linked.canvases)
            .map(|text| text.path.as_str())
            .collect();
        let files: Vec<String> = linked
            .paths
            .iter()
            .filter(|path| !texts.contains(path.as_str()))
            .cloned()
            .collect();
        let plan = pkm_retrieval::link_update::plan_new_file_links(
            &borrowed(&linked.notes),
            &borrowed(&linked.canvases),
            &files,
            to,
        );
        let plan = self.within_scope(plan, &linked.paths, str::to_owned);
        let updates = linked.updates(&plan, str::to_owned).ok_or_else(changed)?;
        Ok((plan.problems, updates))
    }

    /// Before a new file is made at `path` outside a batch: links by name that
    /// would then lead to it get the folder of the file they lead to now.
    /// Written first, so whatever stops this in between, no link has changed
    /// where it leads. The caller holds the save lock.
    pub(crate) fn keep_links_locked(&self, path: &str) -> Result<(), VaultError> {
        if is_hidden(path) {
            return Ok(());
        }
        let (problems, updates) = self.plan_new_links(path, &HashMap::new())?;
        if let Some(problem) = problems.first() {
            let owner = pkm_core::companion::companion_owner(&problem.path);
            let place = match owner.as_ref().unwrap_or(&problem.path).as_str() {
                "" => "a link in a place this client may not change",
                path => &format!("a link in {path}"),
            };
            return Err(VaultError::Attachment {
                code: "link_problems",
                message: format!(
                    "{path} was not made: {place} could not keep the file it leads to"
                ),
            });
        }
        self.apply_create_links(&updates, None, Some("links keep their file"))
    }

    pub(crate) fn keep_links(&self, path: &str) -> Result<(), VaultError> {
        // No link leads to a hidden file, and whoever writes one may hold the
        // lock already.
        if is_hidden(path) {
            return Ok(());
        }
        let _guard = crate::SAVE_LOCK
            .lock()
            .map_err(|_| std::io::Error::other("vault save lock is poisoned"))?;
        let _journal = self
            .batch_store
            .as_ref()
            .map(crate::batch::BatchStore::lock)
            .transpose()?;
        self.keep_links_locked(path)
    }

    /// The plan as this client may know and apply it. An edit in a note it may
    /// not change, or one that would write the folder of a file it may not see
    /// into a note it does see, is a problem; and a problem names no note it
    /// may not see.
    fn within_scope(
        &self,
        mut plan: LinkPlan,
        paths: &[String],
        moved: impl Fn(&str) -> String,
    ) -> LinkPlan {
        let hidden = |edit: &LinkEdit| {
            let link = Link {
                kind: LinkKind::Wikilink,
                target: edit.inserted.clone(),
                heading: None,
                block: None,
                alias: None,
                start_byte: 0,
                end_byte: 0,
            };
            // The folder of another file only ever comes with a namesake.
            edit.inserted.contains('/')
                && LinkResolver::new(paths.iter().map(|path| moved(path)))
                    .resolve(&edit.path, &link)
                    .is_some_and(|target| !self.access.can_read(&target))
        };
        let mut outside = Vec::new();
        plan.edits.retain(|edit| {
            let writable = self.access.can_write(&edit.path);
            let tells = writable && self.access.read.is_some() && hidden(edit);
            if !writable || tells {
                outside.push(LinkProblem {
                    // Nor which of its links leads to a file it may not see.
                    path: if tells {
                        String::new()
                    } else {
                        edit.path.clone()
                    },
                    start_byte: if tells { 0 } else { edit.start_byte },
                    end_byte: if tells { 0 } else { edit.end_byte },
                    reason: "outside_write_scope".into(),
                });
            }
            writable && !tells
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
        plan
    }
}

fn borrowed(texts: &[LinkedText]) -> Vec<(&str, &str)> {
    texts
        .iter()
        .map(|text| (text.path.as_str(), text.source.as_ref()))
        .collect()
}

fn is_hidden(path: &str) -> bool {
    path.split('/').any(|part| part.starts_with('.'))
}

/// A note is not what the plan was made for.
fn changed() -> VaultError {
    std::io::Error::other("a note changed while its links were planned").into()
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::batch::{BatchItem, BatchOperation, BatchOutcome};

    fn vault(files: &[(&str, &str)]) -> (tempfile::TempDir, Vault) {
        let directory = tempfile::tempdir().unwrap();
        for (path, text) in files {
            let file = directory.path().join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }
        let vault = Vault::open(directory.path()).unwrap();
        (directory, vault)
    }

    /// Someone else changes `path` as soon as the plan has read it.
    fn change_after_read(directory: &tempfile::TempDir, path: &str, text: &'static str) {
        let file = directory.path().join(path);
        AFTER_READ.set(Some(Box::new(move || fs::write(file, text).unwrap())));
    }

    const LINKED: &str = "See [[Dune]].\n";
    const CHANGED: &str = "Words before, then [[Dune]].\n";

    #[test]
    fn a_note_changed_while_a_new_one_is_planned_is_not_written_at_the_old_place() {
        let (directory, vault) = vault(&[("Shelf/Dune.md", ""), ("Links.md", LINKED)]);
        change_after_read(&directory, "Links.md", CHANGED);
        let (problems, updates) = vault.plan_new_links("Dune.md", &HashMap::new()).unwrap();
        assert!(problems.is_empty());
        assert_eq!(updates.len(), 1);
        // The place and the revision are of the text that was read.
        assert_eq!(
            updates[0].expected_revision,
            pkm_core::Revision::of(LINKED.as_bytes()).to_string()
        );
        let error = vault.apply_create_links(&updates, None, None).unwrap_err();
        assert_eq!(error.code(), "conflict");
        let text = fs::read_to_string(directory.path().join("Links.md")).unwrap();
        assert_eq!(text, CHANGED);
    }

    #[test]
    fn a_note_changed_while_a_move_is_planned_is_a_conflict() {
        let (directory, vault) = vault(&[("Dune.md", ""), ("Links.md", LINKED)]);
        let revision = pkm_core::Revision::of(b"").to_string();
        let item = BatchItem {
            item_id: "move".into(),
            path: "Dune.md".into(),
            operation: BatchOperation::Move {
                expected_revision: revision.clone(),
                new_path: "Sand.md".into(),
                link_updates: Vec::new(),
            },
        };
        change_after_read(&directory, "Links.md", CHANGED);
        let read = |path: &Path| vault.read_note(path);
        let Err(outcome) = vault.plan_move(&item, &revision, "Sand.md", &read) else {
            panic!("planned over a change");
        };
        assert!(matches!(&outcome, BatchOutcome::Rejected { reason, .. } if reason == "conflict"));
    }

    #[test]
    fn only_the_link_a_plan_saw_is_replaced() {
        let (_directory, vault) = vault(&[("Links.md", LINKED)]);
        let linked = vault.linked().unwrap();
        let edit = |start: usize| LinkPlan {
            edits: vec![LinkEdit {
                path: "Links.md".into(),
                start_byte: start,
                end_byte: start + 4,
                removed: "Dune".into(),
                inserted: "Shelf/Dune".into(),
            }],
            ..LinkPlan::default()
        };
        assert!(linked.updates(&edit(6), str::to_owned).is_some());
        assert!(linked.updates(&edit(5), str::to_owned).is_none());
    }
}
