//! Link resolution as Obsidian does it, shared by the vault (metadata,
//! backlinks, moves) and the note graph, natively and in WebAssembly.

use std::collections::HashMap;

use crate::metadata::{self, Link};

/// Lowercased file name without `.md`.
fn stem(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    let lower = name.to_lowercase();
    lower
        .strip_suffix(".md")
        .map_or(lower.clone(), str::to_owned)
}

pub fn folder(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

/// Joins a relative target to a folder, resolving `.` and `..`. Returns
/// `None` when the target leaves the vault.
pub fn join(base: &str, target: &str) -> Option<String> {
    let mut parts: Vec<&str> = if target.starts_with('/') {
        Vec::new()
    } else {
        base.split('/').filter(|part| !part.is_empty()).collect()
    };
    for part in target.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    Some(parts.join("/"))
}

/// Resolves links against the vault's note paths, as Obsidian does: a path
/// target matches that path (relative to the source folder for Markdown
/// links), and a bare name matches the note with that file name, preferring
/// the source note's folder, then the shortest path.
pub struct LinkResolver {
    by_path: HashMap<String, String>,
    by_stem: HashMap<String, Vec<String>>,
}

impl LinkResolver {
    pub fn new(paths: impl IntoIterator<Item = String>) -> Self {
        let mut by_path = HashMap::new();
        let mut by_stem: HashMap<String, Vec<String>> = HashMap::new();
        for path in paths {
            by_path.insert(path.to_lowercase(), path.clone());
            by_stem.entry(stem(&path)).or_default().push(path);
        }
        for candidates in by_stem.values_mut() {
            candidates.sort_by(|a, b| a.len().cmp(&b.len()).then_with(|| a.cmp(b)));
        }
        Self { by_path, by_stem }
    }

    pub fn resolve(&self, source: &str, link: &Link) -> Option<String> {
        if link.target.is_empty() {
            return Some(source.to_owned());
        }
        let with_extension = |target: &str| {
            if std::path::Path::new(target)
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
            {
                target.to_owned()
            } else {
                format!("{target}.md")
            }
        };
        if link.kind == metadata::LinkKind::Markdown {
            let joined = join(folder(source), &link.target)?;
            return self.by_path.get(&joined.to_lowercase()).cloned();
        }
        let target = with_extension(&link.target);
        if link.target.contains('/') {
            let trimmed = target.trim_start_matches('/');
            if let Some(path) = self.by_path.get(&trimmed.to_lowercase()) {
                return Some(path.clone());
            }
            // Obsidian also accepts a path suffix such as `Folder/Note`.
            let suffix = format!("/{}", trimmed.to_lowercase());
            return self
                .by_path
                .iter()
                .filter(|(lower, _)| lower.ends_with(&suffix))
                .map(|(_, path)| path)
                .min_by(|a, b| a.len().cmp(&b.len()).then_with(|| a.cmp(b)))
                .cloned();
        }
        let candidates = self.by_stem.get(&stem(&target))?;
        let source_folder = folder(source);
        candidates
            .iter()
            .find(|candidate| folder(candidate) == source_folder)
            .or_else(|| candidates.first())
            .cloned()
    }
}
