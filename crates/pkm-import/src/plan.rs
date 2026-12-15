//! Planning is pure with respect to the source: it reads a snapshot,
//! chooses exact destination paths, and names every byte it will change.

use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

use pkm_vault_fs::{BatchItem, BatchOperation, BatchRequest, Vault};

use crate::{
    Counts, ImportError, ImportPlan, PlannedFile, Skip, SourceKind,
    source::{self, Snapshot},
};

/// Bytes and destination for one planned write. Kept private so a plan can
/// be serialized to MCP without carrying note content.
#[derive(Clone, Debug)]
pub struct Prepared {
    pub file: PlannedFile,
    pub bytes: Vec<u8>,
}

fn key(text: &str) -> String {
    text.to_lowercase()
}

fn split_ext(name: &str) -> (&str, &str) {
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

fn note_kind(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".md") || lower.ends_with(".csv")
}

/// Choose one destination per source file, with byte-exact writes by
/// default. Duplicate note names are made unique across the whole vault,
/// not just inside one folder, because Frostflake notes are name-unique.
fn prepare(snapshot: &Snapshot) -> (ImportPlanBase, Vec<Prepared>, HashMap<String, String>) {
    let mut entries = snapshot.entries.clone();
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    let mut used_paths = HashSet::new();
    let mut used_notes = HashSet::new();
    let mut rename = HashMap::new();
    let mut prepared = Vec::new();
    let mut skipped = snapshot.skipped.clone();
    let mut folders = HashSet::new();

    for entry in &entries {
        let parts: Vec<String> = entry.path.split('/').map(str::to_owned).collect();
        let mut changes = Vec::new();
        let mut cleaned = Vec::new();
        for part in &parts {
            let (name, change) = clean_component(part);
            if let Some(change) = change {
                changes.push(change);
            }
            cleaned.push(name);
        }
        let (stem, ext) = split_ext(cleaned.last().map_or("", String::as_str));
        let is_note = note_kind(&entry.path);
        let mut final_name = cleaned.last().cloned().unwrap_or_default();
        let mut counter = 0;
        loop {
            let path_key = key(&cleaned[..cleaned.len() - 1]
                .iter()
                .map(String::as_str)
                .chain(std::iter::once(final_name.as_str()))
                .collect::<Vec<_>>()
                .join("/"));
            let name_key = key(&final_name);
            let taken = if is_note {
                used_notes.contains(&name_key)
            } else {
                false
            };
            if !used_paths.contains(&path_key) && !taken {
                break;
            }
            counter += 1;
            final_name = format!("{stem} {counter}{ext}");
        }
        if let Some(last) = cleaned.last_mut() {
            *last = final_name.clone();
        }
        let destination = cleaned.join("/");
        used_paths.insert(key(&destination));
        if is_note {
            used_notes.insert(key(&final_name));
        }
        if let Some(parent) = destination.rfind('/') {
            folders.insert(destination[..parent].to_owned());
        }
        rename.insert(key(&entry.path), strip_ext(&destination));
        rename.insert(key(&strip_ext(&entry.path)), strip_ext(&destination));

        if is_note && std::str::from_utf8(&entry.bytes).is_err() {
            skipped.push(Skip {
                path: entry.path.clone(),
                reason: "not_utf8".to_owned(),
            });
            continue;
        }
        prepared.push(Prepared {
            file: PlannedFile {
                source: entry.path.clone(),
                destination,
                kind: if is_note {
                    "note".to_owned()
                } else {
                    "attachment".to_owned()
                },
                changed: !changes.is_empty(),
                changes,
            },
            bytes: entry.bytes.clone(),
        });
    }

    let mut report_name = "_Import report.md".to_owned();
    let mut counter = 0;
    while used_notes.contains(&key(&report_name)) {
        counter += 1;
        report_name = format!("_Import report {counter}.md");
    }
    (
        ImportPlanBase {
            folders: folders.len(),
            skipped,
            report_name,
        },
        prepared,
        rename,
    )
}

fn strip_ext(path: &str) -> String {
    let (_, ext) = split_ext(path);
    if ext.is_empty() {
        path.to_owned()
    } else {
        path[..path.len() - ext.len()].to_owned()
    }
}

struct ImportPlanBase {
    folders: usize,
    skipped: Vec<Skip>,
    report_name: String,
}

/// Rewrite a link only when its target was renamed by this import. The
/// replacement touches the link text alone, so CRLF bytes stay byte-exact.
fn rewrite_links(
    text: &str,
    rename: &HashMap<String, String>,
    changes: &mut Vec<String>,
) -> String {
    let mut out = String::with_capacity(text.len());
    let bytes = text.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'[' && bytes.get(at + 1) == Some(&b'[') {
            if let Some(end) = text[at + 2..].find("]]") {
                let raw = &text[at + 2..at + 2 + end];
                let (target, tail) = raw.split_once('|').unwrap_or((raw, ""));
                let plain = target.split('#').next().unwrap_or(target).trim();
                let replaced = rename.get(&key(plain)).cloned();
                out.push_str("[[");
                if let Some(new) = replaced {
                    if new != plain {
                        changes.push(format!("link target rewritten from {plain} to {new}"));
                        out.push_str(&new);
                        let anchor = target.find('#').map(|h| &target[h..]).unwrap_or("");
                        out.push_str(anchor);
                    } else {
                        out.push_str(target);
                    }
                } else {
                    out.push_str(target);
                }
                if !tail.is_empty() {
                    out.push('|');
                    out.push_str(tail);
                }
                out.push_str("]]");
                at += end + 4;
                continue;
            }
        }
        if bytes[at] == b']' && bytes.get(at + 1) == Some(&b'(') {
            if let Some(end) = text[at + 2..].find(')') {
                let raw = &text[at + 2..at + 2 + end];
                let (target, rest) = raw.split_once(' ').unwrap_or((raw, ""));
                if target.to_ascii_lowercase().ends_with(".md") {
                    let stem = strip_ext(target);
                    if let Some(new) = rename.get(&key(&stem)) {
                        if new.as_str() != stem {
                            changes.push(format!("link target rewritten from {stem} to {new}"));
                            out.push_str("](");
                            out.push_str(new);
                            out.push_str(".md");
                            if !rest.is_empty() {
                                out.push(' ');
                                out.push_str(rest);
                            }
                            out.push(')');
                            at += end + 3;
                            continue;
                        }
                    }
                }
                out.push_str("](");
                out.push_str(raw);
                out.push(')');
                at += end + 3;
                continue;
            }
        }
        let ch = text[at..].chars().next().unwrap_or('\0');
        out.push(ch);
        at += ch.len_utf8();
    }
    out
}

/// Build the plan and the exact bytes a run would write from one snapshot.
pub(crate) fn build(
    source: &Path,
    target: &Path,
    snapshot: &Snapshot,
) -> Result<(ImportPlan, Vec<Prepared>), ImportError> {
    let (base, mut prepared, rename) = prepare(snapshot);
    let known: HashSet<String> = prepared
        .iter()
        .filter(|item| item.file.kind == "note")
        .map(|item| key(&strip_ext(&item.file.destination)))
        .collect();
    let mut counts = Counts {
        folders: base.folders,
        skipped: base.skipped.len(),
        ..Counts::default()
    };
    let mut broken_links = Vec::new();
    for item in &mut prepared {
        if item.file.kind != "note" {
            counts.attachments += 1;
            continue;
        }
        counts.notes += 1;
        let original = String::from_utf8_lossy(&item.bytes).into_owned();
        let mut changes = item.file.changes.clone();
        let rewritten = rewrite_links(&original, &rename, &mut changes);
        counts.frontmatter += source::count_note(
            &rewritten,
            &mut counts.links_resolved,
            &mut counts.links_broken,
            &|name| known.contains(&key(name)),
        );
        for target in source::links(&rewritten) {
            if !known.contains(&key(&target)) && !broken_links.contains(&target) {
                broken_links.push(target);
            }
        }
        if rewritten != original {
            item.bytes = rewritten.into_bytes();
            item.file.changed = true;
            item.file.changes = changes;
        }
    }
    let plan = ImportPlan {
        source: source.to_string_lossy().into_owned(),
        destination: target.to_string_lossy().into_owned(),
        kind: snapshot.kind,
        counts,
        skipped: base.skipped,
        limits: source::limits(),
        files: prepared.iter().map(|item| item.file.clone()).collect(),
        broken_links,
        report_path: base.report_name,
    };
    Ok((plan, prepared))
}

/// Check the destination rules before any source is read or any write is
/// attempted. The undo of an import is deleting this one new folder, so an
/// existing folder is always a refusal, never a merge.
fn check_destination(source: &Path, target: &Path) -> Result<(), ImportError> {
    if target.exists() {
        return Err(ImportError(format!(
            "destination already exists: {}",
            target.display()
        )));
    }
    if let Ok(canonical_source) = source.canonicalize() {
        let parent = target.parent().unwrap_or_else(|| Path::new("."));
        if let Ok(canonical_parent) = parent.canonicalize() {
            if canonical_parent.starts_with(&canonical_source) {
                return Err(ImportError("destination is inside the source".to_owned()));
            }
        }
    }
    Ok(())
}

/// Build a read-only import plan. Nothing is written.
pub fn plan_import(
    source: &Path,
    target: &Path,
) -> Result<(ImportPlan, Vec<Prepared>), ImportError> {
    check_destination(source, target)?;
    let snapshot = source::read_source(source)?;
    build(source, target, &snapshot)
}

/// A `BatchRequest` of `Create` items for the markdown notes of a plan.
/// Each note is its own batch so one refused file cannot stop the rest.
pub fn create_note_batch(
    batch_id: &str,
    path: &str,
    bytes: &[u8],
) -> Result<BatchRequest, ImportError> {
    let text =
        std::str::from_utf8(bytes).map_err(|_| ImportError("note is not UTF-8".to_owned()))?;
    Ok(BatchRequest {
        batch_id: batch_id.to_owned(),
        items: vec![BatchItem {
            item_id: format!("{batch_id}-item"),
            path: path.to_owned(),
            operation: BatchOperation::Create {
                source: text.to_owned(),
                create_folders: true,
            },
        }],
        reason: Some("Import into a new destination".to_owned()),
        now: None,
        time_zone: None,
    })
}

/// Open the destination without writing to it; used by the runner after
/// the destination directory has been created.
pub fn open_destination(target: &Path) -> Result<Vault, ImportError> {
    Vault::open(target)
        .map_err(|error| ImportError(format!("could not open the destination: {error}")))
}

/// The source kind of a snapshot, for tests and callers that only probe.
pub fn probe_kind(snapshot: &Snapshot) -> SourceKind {
    snapshot.kind
}

/// Re-read the source at run time and refuse a stale plan.
pub fn rebuild(source: &Path, target: &Path) -> Result<(ImportPlan, Vec<Prepared>), ImportError> {
    check_destination(source, target)?;
    let snapshot = source::read_source(source)?;
    build(source, target, &snapshot)
}
