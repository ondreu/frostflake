//! Read a source into a bounded snapshot. This is the only part of the
//! crate that touches the source, and all of its file opens are reads.

use std::{
    fs,
    path::{Path, PathBuf},
};

use crate::{Counts, ImportError, Skip, SourceKind, zip};

/// Per-file ceiling. A file above it is skipped, never truncated.
pub const MAX_FILE_BYTES: usize = 10 * 1024 * 1024;
/// Files per import, including the report note.
pub const MAX_FILES: usize = 2_000;
/// Total bytes per import.
pub const MAX_TOTAL_BYTES: usize = 200 * 1024 * 1024;
/// Folder depth below the source root; deeper entries are skipped.
pub const MAX_DEPTH: usize = 32;

pub fn limits() -> Vec<String> {
    vec![
        "Only .md and .csv files become notes; every other file is copied byte for byte as an attachment.".to_owned(),
        format!("Files larger than {} MiB are skipped, never truncated.", MAX_FILE_BYTES / 1024 / 1024),
        format!("At most {MAX_FILES} files and {} MiB are imported.", MAX_TOTAL_BYTES / 1024 / 1024),
        format!("Folders deeper than {MAX_DEPTH} levels and hidden files are skipped."),
        "The source is never modified or deleted; the destination must not exist and is never overwritten.".to_owned(),
        "Links that do not resolve are left as written and named in the report.".to_owned(),
        "Notion ID suffixes and duplicate names are changed only when needed; the report names each change.".to_owned(),
    ]
}

/// One source file, with its vault-relative path and exact bytes.
#[derive(Clone, Debug)]
pub struct SourceEntry {
    pub path: String,
    pub bytes: Vec<u8>,
}

#[derive(Clone, Debug)]
pub struct Snapshot {
    pub kind: SourceKind,
    pub entries: Vec<SourceEntry>,
    pub skipped: Vec<Skip>,
}

fn skip(path: &str, reason: &str, skipped: &mut Vec<Skip>) {
    skipped.push(Skip {
        path: path.to_owned(),
        reason: reason.to_owned(),
    });
}

fn system_file(name: &str) -> bool {
    matches!(name, ".DS_Store" | "Thumbs.db" | "desktop.ini")
}

/// A 32-hex Notion page id after a space, e.g. `Page 0123456789abcdef...`.
pub fn notion_suffix(stem: &str) -> Option<&str> {
    let (before, last) = stem.rsplit_once(' ')?;
    if before.is_empty() || last.len() != 32 || !last.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(before)
}

fn collect_dir(
    root: &Path,
    at: &Path,
    depth: usize,
    out: &mut Vec<SourceEntry>,
    skipped: &mut Vec<Skip>,
    total: &mut usize,
) {
    let Ok(read) = fs::read_dir(at) else {
        skip(&relative(root, at), "unreadable", skipped);
        return;
    };
    let mut paths: Vec<PathBuf> = read.filter_map(Result::ok).map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let rel = relative(root, &path);
        if name.starts_with('.') || system_file(&name) {
            skip(&rel, "hidden_or_system", skipped);
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            skip(&rel, "unreadable", skipped);
            continue;
        };
        if meta.file_type().is_symlink() {
            skip(&rel, "symlink", skipped);
            continue;
        }
        if meta.is_dir() {
            if depth >= MAX_DEPTH {
                skip(&rel, "too_deep", skipped);
            } else {
                collect_dir(root, &path, depth + 1, out, skipped, total);
            }
            continue;
        }
        if !meta.is_file() {
            skip(&rel, "not_a_file", skipped);
            continue;
        }
        if out.len() >= MAX_FILES {
            skip(&rel, "file_limit", skipped);
            continue;
        }
        if meta.len() as usize > MAX_FILE_BYTES {
            skip(&rel, "too_large", skipped);
            continue;
        }
        if total.saturating_add(meta.len() as usize) > MAX_TOTAL_BYTES {
            skip(&rel, "size_limit", skipped);
            continue;
        }
        match fs::read(&path) {
            Ok(bytes) => {
                *total += bytes.len();
                out.push(SourceEntry { path: rel, bytes });
            }
            Err(_) => skip(&rel, "unreadable", skipped),
        }
    }
}

fn relative(root: &Path, at: &Path) -> String {
    at.strip_prefix(root)
        .unwrap_or(at)
        .to_string_lossy()
        .replace('\\', "/")
}

fn looks_notion(name: &str) -> bool {
    let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
    notion_suffix(stem).is_some() || name.to_ascii_lowercase().ends_with(".csv")
}

fn detect(entries: &[SourceEntry], names: &[String], zip_source: bool) -> SourceKind {
    if zip_source {
        return if names.iter().any(|name| looks_notion(name)) {
            SourceKind::NotionZip
        } else if entries
            .iter()
            .any(|entry| entry.path.ends_with(".md") || entry.path.ends_with(".csv"))
        {
            SourceKind::PlainMarkdown
        } else {
            SourceKind::Empty
        };
    }
    if names.iter().any(|name| name.starts_with(".obsidian/")) {
        return SourceKind::ObsidianVault;
    }
    if names.iter().any(|name| name.starts_with("_resources/")) {
        return SourceKind::BearMarkdown;
    }
    if names.iter().any(|name| looks_notion(name)) {
        return SourceKind::NotionFolder;
    }
    if entries
        .iter()
        .any(|entry| entry.path.ends_with(".md") || entry.path.ends_with(".csv"))
    {
        SourceKind::PlainMarkdown
    } else {
        SourceKind::Empty
    }
}

/// Read a folder or a ZIP file. The source is opened read-only; no lock,
/// journal or sidecar is created beside it.
pub fn read_source(path: &Path) -> Result<Snapshot, ImportError> {
    if !path.exists() {
        return Err(ImportError("source does not exist".to_owned()));
    }
    let (mut entries, mut skipped) = (Vec::new(), Vec::new());
    let zip_source = path.is_file()
        && path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"));
    let mut names = Vec::new();
    if zip_source {
        for (name, bytes) in zip::read_zip(path)? {
            names.push(name.clone());
            if bytes.len() > MAX_FILE_BYTES {
                skip(&name, "too_large", &mut skipped);
            } else {
                entries.push(SourceEntry { path: name, bytes });
            }
        }
    } else {
        if !path.is_dir() {
            return Err(ImportError(
                "source must be a folder or a .zip file".to_owned(),
            ));
        }
        if path.join(".obsidian").is_dir() {
            names.push(".obsidian/config".to_owned());
        }
        collect_dir(path, path, 0, &mut entries, &mut skipped, &mut 0);
        names.extend(entries.iter().map(|entry| entry.path.clone()));
    }
    Ok(Snapshot {
        kind: detect(&entries, &names, zip_source),
        entries,
        skipped,
    })
}

/// Counts frontmatter and links as they will appear in the destination.
pub fn count_note(
    source: &str,
    resolved: &mut usize,
    broken: &mut usize,
    known: &dyn Fn(&str) -> bool,
) -> usize {
    let frontmatter = source.starts_with("---\n") || source.starts_with("---\r\n");
    for target in links(source) {
        if known(&target) {
            *resolved += 1
        } else {
            *broken += 1
        }
    }
    usize::from(frontmatter)
}

/// Wiki links and relative Markdown links to a note, without their `.md`.
pub fn links(source: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = source.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'[' && bytes.get(at + 1) == Some(&b'[') {
            if let Some(end) = source[at + 2..].find("]]") {
                let raw = &source[at + 2..at + 2 + end];
                let target = raw
                    .split('|')
                    .next()
                    .unwrap_or(raw)
                    .split('#')
                    .next()
                    .unwrap_or(raw)
                    .trim();
                if !target.is_empty() && !target.starts_with("http") {
                    out.push(stem_of(target));
                }
                at += end + 4;
                continue;
            }
        }
        if bytes[at] == b']' && bytes.get(at + 1) == Some(&b'(') {
            if let Some(end) = source[at + 2..].find(')') {
                let raw = &source[at + 2..at + 2 + end];
                let target = raw.split_whitespace().next().unwrap_or(raw);
                if target.to_ascii_lowercase().ends_with(".md") && !target.starts_with("http") {
                    out.push(stem_of(&target[..target.len() - 3]));
                }
                at += end + 3;
                continue;
            }
        }
        at += 1;
    }
    out
}

fn stem_of(target: &str) -> String {
    let clean = target.rsplit('/').next().unwrap_or(target);
    clean.strip_prefix("./").unwrap_or(clean).to_owned()
}

pub fn counts_empty() -> Counts {
    Counts::default()
}
