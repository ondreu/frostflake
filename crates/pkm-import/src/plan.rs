//! Planning is pure with respect to the source: it reads a snapshot,
//! chooses exact destination paths, and names every change it will make.

use std::collections::{HashMap, HashSet};

use pkm_core::companion::{companion_owner, companion_path};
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

/// Names every link that cannot follow its file: where it is after the move
/// and the link as written. `texts` maps a path before the move to its text.
pub(crate) fn named_problems(
    links: &TreeLinks,
    texts: &[(&str, &str)],
    moved: &dyn Fn(&str) -> String,
) -> Vec<String> {
    if links.plan.problems.is_empty() && links.plan.unwritten.is_empty() {
        return Vec::new();
    }
    let texts: HashMap<String, &str> = texts
        .iter()
        .map(|(path, text)| (moved(path), *text))
        .collect();
    let mut named = Vec::new();
    let mut seen = HashSet::new();
    for problem in links.plan.problems.iter().chain(&links.plan.unwritten) {
        let link = texts
            .get(&problem.path)
            .and_then(|text| text.get(problem.start_byte..problem.end_byte));
        let line = match link {
            Some(link) if !link.is_empty() => format!("{}: {link}", problem.path),
            _ => problem.path.clone(),
        };
        if seen.insert(line.clone()) {
            named.push(line);
        }
    }
    named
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

/// Where the properties of each canvas, drawing and table go: beside the file,
/// wherever `placed` says it went and whatever it is called there.
pub(crate) fn place_companions<'a>(
    snapshot: &'a Snapshot,
    placed: &dyn Fn(&str) -> Option<String>,
) -> Vec<(&'a SourceEntry, String)> {
    snapshot
        .companions
        .iter()
        .filter_map(|entry| {
            let file = placed(&companion_owner(&entry.path)?)?;
            Some((entry, companion_path(&file)?))
        })
        .collect()
}

/// Properties as they are written: only links that follow a moved file change.
/// Neither a note nor an attachment, so no count and no type has them.
pub(crate) fn prepare_companion(
    entry: &SourceEntry,
    destination: String,
    edits: &HashMap<&str, Vec<&LinkEdit>>,
) -> Prepared {
    let mut changes = Vec::new();
    let bytes = match (edits.get(destination.as_str()), entry.text()) {
        (Some(edits), Some(text)) => edited(text, edits, &mut changes).into_bytes(),
        _ => entry.bytes.clone(),
    };
    Prepared {
        file: PlannedFile {
            source: entry.path.clone(),
            changed: !changes.is_empty(),
            destination,
            kind: "properties".to_owned(),
            changes,
            object_type: None,
        },
        bytes,
        copy: !entry.loaded(),
    }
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
    let companions = place_companions(snapshot, &|path| {
        Some(moved.get(path).cloned().unwrap_or_else(|| path.to_owned()))
    });
    for (entry, destination) in &companions {
        if *destination != entry.path {
            moved.insert(&entry.path, destination.clone());
        }
    }
    let texts = |wanted: fn(&str) -> bool| -> Vec<(&str, &str)> {
        entries
            .iter()
            .copied()
            .chain(companions.iter().map(|(entry, _)| *entry))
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
    // Nothing moved, nothing is touched, as above.
    let none = HashMap::new();
    let edits = if moved.is_empty() { &none } else { &edits };
    for (entry, destination) in companions.iter().cloned() {
        prepared.push(prepare_companion(entry, destination, edits));
    }
    let mut report_path = "_Import report.md".to_owned();
    let mut counter = 0;
    while used.contains(&key(&report_path)) {
        counter += 1;
        report_path = format!("_Import report {counter}.md");
    }
    let moved_texts: Vec<(&str, &str)> = notes.iter().chain(&canvases).copied().collect();
    let link_problems = named_problems(&links, &moved_texts, &|path| {
        moved.get(path).cloned().unwrap_or_else(|| path.to_owned())
    });
    let plan = ImportPlan {
        source: source.to_owned(),
        destination: target.to_owned(),
        kind: snapshot.kind,
        counts,
        skipped: snapshot.skipped.clone(),
        limits: source::limits(),
        files: prepared.iter().map(|item| item.file.clone()).collect(),
        broken_links: broken_targets(&links),
        link_problems,
        report_path,
        choices: None,
        objects: None,
        resume: false,
    };
    (plan, prepared)
}

/// Splits `folder/name.ext` before the extension of its last component.
fn split_path_ext(path: &str) -> (&str, &str) {
    let name = path.rfind('/').map_or(0, |at| at + 1);
    let (stem, ext) = split_ext(&path[name..]);
    (&path[..name + stem.len()], ext)
}

/// A destination with `.` or `..` parts hides where it really lands.
#[cfg(feature = "native")]
fn has_dot_parts(target: &std::path::Path) -> bool {
    let raw = target.as_os_str().to_string_lossy();
    raw.split(['/', '\\'])
        .any(|part| part == "." || part == "..")
}

/// The real target and every existing parent must stay outside the source,
/// symlinks included.
#[cfg(feature = "native")]
fn check_real_paths(source: &std::path::Path, target: &std::path::Path) -> Result<(), ImportError> {
    let Ok(canonical_source) = source.canonicalize() else {
        return Ok(());
    };
    let inside = || ImportError("destination is inside the source".to_owned());
    let mut existing = target.to_path_buf();
    let mut rest: Vec<std::ffi::OsString> = Vec::new();
    loop {
        if let Ok(real) = existing.canonicalize() {
            let mut real_target = real;
            for part in rest.iter().rev() {
                real_target.push(part);
            }
            if real_target.starts_with(&canonical_source) {
                return Err(inside());
            }
            break;
        }
        let Some(name) = existing.file_name().map(std::ffi::OsStr::to_os_string) else {
            break;
        };
        rest.push(name);
        let Some(parent) = existing.parent() else {
            break;
        };
        existing = if parent.as_os_str().is_empty() {
            std::path::PathBuf::from(".")
        } else {
            parent.to_path_buf()
        };
    }
    let mut parent = target.parent();
    while let Some(folder) = parent {
        let folder = if folder.as_os_str().is_empty() {
            std::path::Path::new(".")
        } else {
            folder
        };
        if let Ok(real) = folder.canonicalize()
            && real.starts_with(&canonical_source)
        {
            return Err(inside());
        }
        parent = folder.parent();
    }
    Ok(())
}

/// Check where a destination points without refusing an existing folder.
#[cfg(feature = "native")]
pub fn check_destination_path(
    source: &std::path::Path,
    target: &std::path::Path,
) -> Result<(), ImportError> {
    if has_dot_parts(target) {
        return Err(ImportError(
            "destination must not contain . or ..".to_owned(),
        ));
    }
    check_real_paths(source, target)
}

/// Check the destination rules before any source is read or any write is
/// attempted. The undo of an import is deleting this one new folder, so an
/// existing folder is always a refusal, never a merge.
#[cfg(feature = "native")]
pub fn check_destination(
    source: &std::path::Path,
    target: &std::path::Path,
) -> Result<(), ImportError> {
    check_destination_path(source, target)?;
    if target.symlink_metadata().is_ok() {
        return Err(ImportError(format!(
            "destination already exists: {}",
            target.display()
        )));
    }
    Ok(())
}

#[cfg(feature = "native")]
fn bytes_match(planned: &Prepared, source: &std::path::Path, at: &std::path::Path) -> bool {
    if planned.copy {
        let from = source.join(&planned.file.source);
        match (std::fs::File::open(from), std::fs::File::open(at)) {
            (Ok(mut from), Ok(mut at)) => {
                use std::io::Read;
                let mut left = [0u8; 64 * 1024];
                let mut right = [0u8; 64 * 1024];
                loop {
                    match (from.read(&mut left), at.read(&mut right)) {
                        (Ok(0), Ok(0)) => return true,
                        (Ok(a), Ok(b)) if a == b && left[..a] == right[..b] => {}
                        _ => return false,
                    }
                }
            }
            _ => false,
        }
    } else {
        std::fs::read(at).is_ok_and(|bytes| bytes == planned.bytes)
    }
}

/// Whether `target` holds exactly the start of this plan and nothing else:
/// some planned files with the same bytes, their folders, and no report.
#[cfg(feature = "native")]
pub(crate) fn stopped_at(
    prepared: &[Prepared],
    source: &std::path::Path,
    target: &std::path::Path,
) -> Result<bool, ImportError> {
    let planned: HashMap<&str, &Prepared> = prepared
        .iter()
        .map(|item| (item.file.destination.as_str(), item))
        .collect();
    let mut seen_file = false;
    let mut stack: Vec<(std::path::PathBuf, String)> = vec![(target.to_path_buf(), String::new())];
    while let Some((folder, prefix)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&folder) else {
            return Ok(false);
        };
        for entry in entries {
            let Ok(entry) = entry else {
                return Ok(false);
            };
            let Ok(kind) = entry.file_type() else {
                return Ok(false);
            };
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                return Ok(false);
            };
            let relative = if prefix.is_empty() {
                name.to_owned()
            } else {
                format!("{prefix}/{name}")
            };
            let path = entry.path();
            if kind.is_dir() {
                let prefix_match = format!("{relative}/");
                if !prepared
                    .iter()
                    .any(|item| item.file.destination.starts_with(&prefix_match))
                {
                    return Ok(false);
                }
                stack.push((path, relative));
            } else if kind.is_file() && relative == crate::run::PART {
                // The file it stopped in; it is written again from the start.
                seen_file = true;
            } else if kind.is_file() {
                let Some(item) = planned.get(relative.as_str()) else {
                    return Ok(false);
                };
                if !bytes_match(item, source, &path) {
                    return Ok(false);
                }
                seen_file = true;
            } else {
                return Ok(false);
            }
        }
    }
    Ok(seen_file)
}

/// Build a read-only import plan. Nothing is written. An existing folder is
/// refused unless it is the start of an import of this same source that
/// stopped before its report; that plan is marked to be finished.
#[cfg(feature = "native")]
pub fn plan_import(
    source: &std::path::Path,
    target: &std::path::Path,
    choices: Option<&Choices>,
) -> Result<(ImportPlan, Vec<Prepared>), ImportError> {
    check_destination_path(source, target)?;
    let snapshot = source::read_source(source)?;
    let (mut plan, prepared) = build(
        &source.to_string_lossy(),
        &target.to_string_lossy(),
        &snapshot,
        choices,
    )?;
    match target.symlink_metadata() {
        Ok(metadata) if metadata.file_type().is_dir() => {
            if !stopped_at(&prepared, source, target)? {
                return Err(ImportError(format!(
                    "destination already exists: {}",
                    target.display()
                )));
            }
            plan.resume = true;
        }
        Ok(_) => {
            return Err(ImportError(format!(
                "destination already exists: {}",
                target.display()
            )));
        }
        Err(_) => {}
    }
    Ok((plan, prepared))
}

/// Skips of a run beside those of its plan.
pub(crate) fn failed(path: &str, reason: &str) -> Skip {
    Skip {
        path: path.to_owned(),
        reason: format!("write failed: {reason}"),
    }
}
