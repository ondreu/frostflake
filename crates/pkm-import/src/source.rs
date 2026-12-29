//! Read a source into a bounded snapshot. This is the only part of the
//! crate that touches the source, and all of its file opens are reads.

#[cfg(feature = "native")]
use std::{
    fs,
    path::{Path, PathBuf},
};

#[cfg(feature = "native")]
use crate::{ImportError, zip};
use crate::{Skip, SourceKind};

/// The largest file read as a note. A larger one is copied as it is.
pub const MAX_NOTE_BYTES: usize = 10 * 1024 * 1024;
/// Files per import, not counting the ones an import adds.
pub const MAX_FILES: usize = 50_000;
/// Bytes held in memory: notes, and everything in a ZIP. Other files of a
/// folder are copied one by one and have no limit here.
pub const MAX_READ_BYTES: usize = 512 * 1024 * 1024;
/// The largest file taken out of a ZIP.
pub const MAX_ZIP_FILE_BYTES: usize = 100 * 1024 * 1024;
/// Folder depth below the source root; deeper entries are skipped.
pub const MAX_DEPTH: usize = 32;

pub fn limits() -> Vec<String> {
    vec![
        format!("At most {MAX_FILES} files, in folders up to {MAX_DEPTH} levels deep."),
        format!(
            "A note larger than {} MiB is copied as it is, without following its links.",
            MAX_NOTE_BYTES / 1024 / 1024
        ),
        format!(
            "A file larger than {} MiB inside a ZIP is left out.",
            MAX_ZIP_FILE_BYTES / 1024 / 1024
        ),
        "Hidden files, settings of other apps and shortcuts to other folders are left out."
            .to_owned(),
    ]
}

/// One source file, with its vault-relative path and exact bytes.
/// `size` is the declared size from the source (a browser `File.size`, a ZIP
/// entry size or the size on disk). When `bytes` is shorter, the file was
/// not read: the host copies it from the source itself.
#[derive(Clone, Debug)]
pub struct SourceEntry {
    pub path: String,
    pub bytes: Vec<u8>,
    pub size: usize,
}

impl SourceEntry {
    /// Whether the bytes are here rather than left at the source.
    pub fn loaded(&self) -> bool {
        self.bytes.len() == self.size
    }

    /// The text of a file that was read and is text.
    pub fn text(&self) -> Option<&str> {
        self.loaded()
            .then(|| std::str::from_utf8(&self.bytes).ok())
            .flatten()
    }
}

/// Files whose text the planner reads; the rest are only copied.
pub fn is_read(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    [".md", ".csv", ".canvas", ".base"]
        .iter()
        .any(|end| lower.ends_with(end))
}

/// The settings that say how the person set up their notes. They are read,
/// never imported.
pub fn is_config(path: &str) -> bool {
    use pkm_core::conventions::{DAILY_NOTES, PERIODIC_NOTES, TEMPLATER, TEMPLATES};
    [
        DAILY_NOTES,
        PERIODIC_NOTES,
        TEMPLATES,
        TEMPLATER,
        crate::objects::TYPES,
    ]
    .contains(&path)
}

#[derive(Clone, Debug)]
pub struct Snapshot {
    pub kind: SourceKind,
    pub entries: Vec<SourceEntry>,
    /// The hidden notes with the properties of the canvases, drawings and
    /// tables in `entries` (see [`pkm_core::companion`]). They are never
    /// notes themselves: each goes where its file goes.
    pub companions: Vec<SourceEntry>,
    pub skipped: Vec<Skip>,
    /// The settings files of [`is_config`], as text.
    pub configs: Vec<(String, String)>,
}

impl Snapshot {
    pub fn config(&self, path: &str) -> Option<&str> {
        self.configs
            .iter()
            .find(|(name, _)| name == path)
            .map(|(_, text)| text.as_str())
    }
}

#[cfg(feature = "native")]
fn skip(path: &str, reason: &str, skipped: &mut Vec<Skip>) {
    skipped.push(Skip {
        path: path.to_owned(),
        reason: reason.to_owned(),
    });
}

pub fn system_file(name: &str) -> bool {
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

#[cfg(feature = "native")]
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
        let companion = pkm_core::companion::companion_owner(&name).is_some();
        if name.starts_with('.') && !companion || system_file(&name) {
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
        // Properties stay with their file, also with the last one taken.
        if out.len() >= MAX_FILES && !companion {
            skip(&rel, "file_limit", skipped);
            continue;
        }
        let size = usize::try_from(meta.len()).unwrap_or(usize::MAX);
        if !is_read(&rel) || size > MAX_NOTE_BYTES || total.saturating_add(size) > MAX_READ_BYTES {
            // Opened once, so a file that cannot be read is named now.
            if fs::File::open(&path).is_err() {
                skip(&rel, "unreadable", skipped);
                continue;
            }
            out.push(SourceEntry {
                path: rel,
                size,
                bytes: Vec::new(),
            });
            continue;
        }
        match fs::read(&path) {
            Ok(bytes) => {
                let size = bytes.len();
                *total += size;
                out.push(SourceEntry {
                    path: rel,
                    size,
                    bytes,
                });
            }
            Err(_) => skip(&rel, "unreadable", skipped),
        }
    }
}

#[cfg(feature = "native")]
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

pub fn detect(entries: &[SourceEntry], names: &[String], zip_source: bool) -> SourceKind {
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
#[cfg(feature = "native")]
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
        let archive = zip::read_zip(path)?;
        names = archive.names;
        skipped.extend(archive.skipped);
        for (name, bytes) in archive.entries {
            entries.push(SourceEntry {
                path: name,
                size: bytes.len(),
                bytes,
            });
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
        use pkm_core::conventions::{DAILY_NOTES, PERIODIC_NOTES, TEMPLATER, TEMPLATES};
        for name in [
            DAILY_NOTES,
            PERIODIC_NOTES,
            TEMPLATES,
            TEMPLATER,
            crate::objects::TYPES,
        ] {
            let file = path.join(name);
            let small = fs::symlink_metadata(&file).is_ok_and(|meta| {
                meta.is_file() && meta.len() <= pkm_core::conventions::MAX_CONFIG_BYTES
            });
            if small && let Ok(bytes) = fs::read(&file) {
                entries.push(SourceEntry {
                    path: name.to_owned(),
                    size: bytes.len(),
                    bytes,
                });
            }
        }
        collect_dir(path, path, 0, &mut entries, &mut skipped, &mut 0);
        // The walk names `.obsidian` as a whole; its files need no line each.
        let configs = entries
            .extract_if(.., |entry| is_config(&entry.path))
            .filter_map(|entry| Some((entry.path.clone(), entry.text()?.to_owned())))
            .collect();
        let mut snapshot = crate::snapshot::build_snapshot(entries, skipped, names, false)?;
        snapshot.configs = configs;
        return Ok(snapshot);
    }
    crate::snapshot::build_snapshot(entries, skipped, names, zip_source)
}
