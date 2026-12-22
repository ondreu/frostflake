//! Planning is pure with respect to the source: it reads a snapshot,
//! chooses exact destination paths, and names every change it will make.

use std::collections::{HashMap, HashSet};

use pkm_retrieval::link_update::{LinkEdit, TreeLinks, TreeMove, plan_tree_links};

use crate::{
    Counts, ImportError, ImportPlan, PlannedFile, Skip,
    objects::{self, Choices},
    source::{self, Snapshot, SourceEntry},
};

/// Bytes and destination for one planned write. Kept apart from the plan so
/// a plan can be shown and sent without carrying note content.
#[derive(Clone, Debug)]
pub struct Prepared {
    pub file: PlannedFile,
    pub bytes: Vec<u8>,
    /// The bytes were not read; the host copies the source file itself.
    pub copy: bool,
}

pub(crate) fn key(text: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    text.nfc().collect::<String>().to_lowercase()
}

pub(crate) fn split_ext(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(at) if at > 0 => (&name[..at], &name[at..]),
        _ => (name, ""),
    }
}

/// Strip a trailing Notion 32-hex id from one path component.
fn clean_component(component: &str) -> (String, Option<String>) {
    let (stem, ext) = split_ext(component);
    match source::notion_suffix(stem) {
        Some(clean) => (
            format!("{clean}{ext}"),
            Some(format!("Notion ID suffix stripped from {component}")),
        ),
        None => (component.to_owned(), None),
    }
}

/// The path without Notion ids, and what was cut.
pub(crate) fn clean_path(path: &str) -> (String, Vec<String>) {
    let mut changes = Vec::new();
    let parts: Vec<String> = path
        .split('/')
        .map(|part| {
            let (name, change) = clean_component(part);
            changes.extend(change);
            name
        })
        .collect();
    (parts.join("/"), changes)
}

pub(crate) fn is_markdown(path: &str) -> bool {
    path.to_ascii_lowercase().ends_with(".md")
}

pub(crate) fn is_canvas(path: &str) -> bool {
    path.to_ascii_lowercase().ends_with(".canvas")
}

/// Whether a file counts as a note rather than an attachment.
pub(crate) fn note_kind(entry: &SourceEntry) -> bool {
    let lower = entry.path.to_ascii_lowercase();
    (lower.ends_with(".md") || lower.ends_with(".csv")) && entry.text().is_some()
}

pub(crate) fn has_frontmatter(text: &str) -> bool {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    text.starts_with("---\n") || text.starts_with("---\r\n")
}

/// Applies edits to one file's text, last first.
pub(crate) fn edited(text: &str, edits: &[&LinkEdit], changes: &mut Vec<String>) -> String {
    let mut out = text.to_owned();
    let mut said = HashSet::new();
    for edit in edits.iter().rev() {
        out.replace_range(edit.start_byte..edit.end_byte, &edit.inserted);
    }
    for edit in edits {
        if said.insert((&edit.removed, &edit.inserted)) {
            changes.push(format!(
                "link {} rewritten to {}",
                edit.removed, edit.inserted
            ));
        }
    }
    out
}

/// The edits of a tree grouped by the path of the file after the move.
pub(crate) fn by_path(links: &TreeLinks) -> HashMap<&str, Vec<&LinkEdit>> {
    let mut grouped: HashMap<&str, Vec<&LinkEdit>> = HashMap::new();
    for edit in &links.plan.edits {
        grouped.entry(&edit.path).or_default().push(edit);
    }
    grouped
}

pub(crate) fn broken_targets(links: &TreeLinks) -> Vec<String> {
    let mut seen = HashSet::new();
    links
        .broken
        .iter()
        .filter(|(_, target)| seen.insert(target.as_str()))
        .map(|(_, target)| target.clone())
        .collect()
}

/// Build the plan and the exact bytes a run would write from one snapshot.
pub(crate) fn build(
    source: &str,
    target: &str,
    snapshot: &Snapshot,
    choices: Option<&Choices>,
) -> Result<(ImportPlan, Vec<Prepared>), ImportError> {
    if let Some(choices) = choices {
        return objects::convert(source, target, snapshot, choices);
    }
    Ok(keep(source, target, snapshot))
}

/// Every file where it was, byte for byte. Only Notion's ids go, and the
/// links that named them follow.
fn keep(source: &str, target: &str, snapshot: &Snapshot) -> (ImportPlan, Vec<Prepared>) {
    let mut entries: Vec<&SourceEntry> = snapshot.entries.iter().collect();
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    let mut used = HashSet::new();
    let mut moved: HashMap<&str, String> = HashMap::new();
    let mut files = Vec::with_capacity(entries.len());
    let mut folders = HashSet::new();
    for entry in &entries {
        let (clean, mut changes) = clean_path(&entry.path);
        let mut destination = clean.clone();
        let mut counter = 0;
        while !used.insert(key(&destination)) {
            counter += 1;
            let (stem, ext) = split_path_ext(&clean);
            destination = format!("{stem} {counter}{ext}");
        }
        if counter > 0 {
            changes.push(format!(
                "renamed: {clean} was taken, or differs only in case"
            ));
        }
        if let Some((parent, _)) = destination.rsplit_once('/') {
            folders.insert(parent.to_owned());
        }
        if destination != entry.path {
            moved.insert(&entry.path, destination.clone());
        }
        files.push(PlannedFile {
            source: entry.path.clone(),
            destination,
            kind: if note_kind(entry) {
                "note"
            } else {
                "attachment"
            }
            .to_owned(),
            changed: false,
            changes,
            object_type: None,
        });
    }
    let texts = |wanted: fn(&str) -> bool| -> Vec<(&str, &str)> {
        entries
            .iter()
            .filter(|entry| wanted(&entry.path))
            .filter_map(|entry| Some((entry.path.as_str(), entry.text()?)))
            .collect()
    };
    let notes = texts(is_markdown);
    let canvases = texts(is_canvas);
    let read: HashSet<&str> = notes
        .iter()
        .chain(&canvases)
        .map(|(path, _)| *path)
        .collect();
    let others: Vec<String> = entries
        .iter()
        .filter(|entry| !read.contains(entry.path.as_str()))
        .map(|entry| entry.path.clone())
        .collect();
    let links = plan_tree_links(&TreeMove {
        notes: &notes,
        canvases: &canvases,
        files: &others,
        added: &[],
        moved: &|path| moved.get(path).cloned().unwrap_or_else(|| path.to_owned()),
    });
    let edits = by_path(&links);
    let mut counts = Counts {
        folders: folders.len(),
        skipped: snapshot.skipped.len(),
        links_resolved: links.resolved,
        links_broken: links.broken.len(),
        ..Counts::default()
    };
    let mut prepared = Vec::with_capacity(files.len());
    for (entry, mut file) in entries.iter().zip(files) {
        if file.kind == "note" {
            counts.notes += 1;
        } else {
            counts.attachments += 1;
        }
        if is_markdown(&file.source) && entry.text().is_some_and(has_frontmatter) {
            counts.frontmatter += 1;
        }
        let bytes = match (edits.get(file.destination.as_str()), entry.text()) {
            // Nothing moved, nothing is touched: a link that only another
            // app follows stays as it was written.
            (Some(edits), Some(text)) if !moved.is_empty() => {
                edited(text, edits, &mut file.changes).into_bytes()
            }
            _ => entry.bytes.clone(),
        };
        file.changed = !file.changes.is_empty();
        prepared.push(Prepared {
            file,
            bytes,
            copy: !entry.loaded(),
        });
    }
    let mut report_path = "_Import report.md".to_owned();
    let mut counter = 0;
    while used.contains(&key(&report_path)) {
        counter += 1;
        report_path = format!("_Import report {counter}.md");
    }
    let plan = ImportPlan {
        source: source.to_owned(),
        destination: target.to_owned(),
        kind: snapshot.kind,
        counts,
        skipped: snapshot.skipped.clone(),
        limits: source::limits(),
        files: prepared.iter().map(|item| item.file.clone()).collect(),
        broken_links: broken_targets(&links),
        report_path,
        choices: None,
        objects: None,
    };
    (plan, prepared)
}

/// Splits `folder/name.ext` before the extension of its last component.
fn split_path_ext(path: &str) -> (&str, &str) {
    let name = path.rfind('/').map_or(0, |at| at + 1);
    let (stem, ext) = split_ext(&path[name..]);
    (&path[..name + stem.len()], ext)
}

/// Check the destination rules before any source is read or any write is
/// attempted. The undo of an import is deleting this one new folder, so an
/// existing folder is always a refusal, never a merge.
#[cfg(feature = "native")]
pub fn check_destination(
    source: &std::path::Path,
    target: &std::path::Path,
) -> Result<(), ImportError> {
    if target.symlink_metadata().is_ok() {
        return Err(ImportError(format!(
            "destination already exists: {}",
            target.display()
        )));
    }
    if let Ok(canonical_source) = source.canonicalize() {
        // The nearest folder that exists decides, so a missing parent inside
        // the source is refused as well.
        let mut parent = target.parent();
        while let Some(folder) = parent {
            let folder = if folder.as_os_str().is_empty() {
                std::path::Path::new(".")
            } else {
                folder
            };
            if let Ok(canonical) = folder.canonicalize() {
                if canonical.starts_with(&canonical_source) {
                    return Err(ImportError("destination is inside the source".to_owned()));
                }
                break;
            }
            parent = folder.parent();
        }
    }
    Ok(())
}

/// Build a read-only import plan. Nothing is written.
#[cfg(feature = "native")]
pub fn plan_import(
    source: &std::path::Path,
    target: &std::path::Path,
    choices: Option<&Choices>,
) -> Result<(ImportPlan, Vec<Prepared>), ImportError> {
    check_destination(source, target)?;
    let snapshot = source::read_source(source)?;
    build(
        &source.to_string_lossy(),
        &target.to_string_lossy(),
        &snapshot,
        choices,
    )
}

/// Skips of a run beside those of its plan.
pub(crate) fn failed(path: &str, reason: &str) -> Skip {
    Skip {
        path: path.to_owned(),
        reason: format!("write failed: {reason}"),
    }
}
