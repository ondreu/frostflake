//! Structured views of a note: frontmatter, tags, resolved links, backlinks,
//! and line-aligned byte ranges. Everything is read-only and derived.

use std::collections::HashMap;
use std::io;

use serde::Serialize;

use pkm_retrieval::metadata::{self, Frontmatter, Link};

use crate::search::visit_notes;
use crate::{Vault, VaultError, load_note};

#[derive(Debug, Serialize)]
pub struct ResolvedLink {
    #[serde(flatten)]
    pub link: Link,
    /// The vault note the link points to, or `None` when no note matches
    /// (a ghost note or an attachment).
    pub resolved_path: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Backlink {
    /// The note that links here.
    pub path: String,
    pub revision: String,
    #[serde(flatten)]
    pub link: Link,
}

#[derive(Debug, Serialize)]
pub struct NoteMetadata {
    pub frontmatter: Option<Frontmatter>,
    pub tags: Vec<String>,
    pub links: Vec<ResolvedLink>,
}

/// A line-aligned part of a note.
#[derive(Debug, Serialize)]
pub struct NoteRange {
    /// Start of the first line that overlaps the request, minus context.
    pub start_byte: usize,
    /// End of the last line that overlaps the request, plus context.
    pub end_byte: usize,
    pub text: String,
}

/// Lowercased file name without `.md`.
fn stem(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    let lower = name.to_lowercase();
    lower
        .strip_suffix(".md")
        .map_or(lower.clone(), str::to_owned)
}

fn folder(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

/// Joins a relative target to a folder, resolving `.` and `..`. Returns
/// `None` when the target leaves the vault.
pub(crate) fn join(base: &str, target: &str) -> Option<String> {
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
pub(crate) struct LinkResolver {
    by_path: HashMap<String, String>,
    by_stem: HashMap<String, Vec<String>>,
}

impl LinkResolver {
    pub(crate) fn new(paths: impl IntoIterator<Item = String>) -> Self {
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

    pub(crate) fn resolve(&self, source: &str, link: &Link) -> Option<String> {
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

impl Vault {
    fn note_paths(&self) -> Result<Vec<String>, VaultError> {
        let mut paths = Vec::new();
        visit_notes(&self.root, "", &self.access, &mut |_, _, path| {
            paths.push(path.to_owned());
            Ok(())
        })?;
        Ok(paths)
    }

    /// Frontmatter, tags, and outgoing links of a note, with each link
    /// resolved against the current vault.
    pub fn note_metadata(&self, path: &str) -> Result<NoteMetadata, VaultError> {
        let note = self.read_note(path)?;
        let resolver = LinkResolver::new(self.note_paths()?);
        let links = metadata::links(note.source())
            .into_iter()
            .map(|link| ResolvedLink {
                resolved_path: resolver.resolve(path, &link),
                link,
            })
            .collect();
        Ok(NoteMetadata {
            frontmatter: metadata::frontmatter(note.source()),
            tags: metadata::tags(note.source()),
            links,
        })
    }

    /// Links from other notes (and the note itself) that resolve to `path`,
    /// sorted by source path and position, at most `limit`.
    pub fn backlinks(&self, path: &str, limit: usize) -> Result<Vec<Backlink>, VaultError> {
        // Fail like read_note for a missing or invalid target.
        self.read_note(path)?;
        let mut sources = Vec::new();
        visit_notes(
            &self.root,
            "",
            &self.access,
            &mut |directory, name, source_path| {
                match load_note(directory, name.as_ref()) {
                    Ok((note, _)) => sources.push((source_path.to_owned(), note)),
                    Err(VaultError::NotRegularFile) => {}
                    Err(VaultError::Io(error))
                        if matches!(
                            error.kind(),
                            io::ErrorKind::NotFound | io::ErrorKind::InvalidData
                        ) => {}
                    Err(error) => return Err(error),
                }
                Ok(())
            },
        )?;
        let resolver = LinkResolver::new(sources.iter().map(|(path, _)| path.clone()));
        let mut found = Vec::new();
        for (source_path, note) in &sources {
            for link in metadata::links(note.source()) {
                if resolver.resolve(source_path, &link).as_deref() == Some(path) {
                    found.push(Backlink {
                        path: source_path.clone(),
                        revision: note.revision().to_string(),
                        link,
                    });
                }
            }
        }
        found.sort_by(|a, b| {
            a.path
                .cmp(&b.path)
                .then(a.link.start_byte.cmp(&b.link.start_byte))
        });
        found.truncate(limit);
        Ok(found)
    }

    /// The whole lines of `path` that overlap `start..end`, plus
    /// `context_lines` lines on each side. Offsets past the end are clamped.
    pub fn read_range(
        &self,
        path: &str,
        start: usize,
        end: usize,
        context_lines: usize,
    ) -> Result<(pkm_core::Note, NoteRange), VaultError> {
        let note = self.read_note(path)?;
        let source = note.source();
        let end = end.min(source.len()).max(start.min(source.len()));
        let start = start.min(end);
        let mut line_starts = vec![0];
        line_starts.extend(
            source
                .match_indices('\n')
                .map(|(index, _)| index + 1)
                .filter(|index| *index < source.len()),
        );
        let first = line_starts
            .partition_point(|line| *line <= start)
            .saturating_sub(1);
        let last = line_starts
            .partition_point(|line| *line < end.max(start + 1))
            .saturating_sub(1);
        let first = first.saturating_sub(context_lines);
        let last = (last + context_lines).min(line_starts.len() - 1);
        let range_start = line_starts[first];
        let range_end = line_starts.get(last + 1).copied().unwrap_or(source.len());
        let range = NoteRange {
            start_byte: range_start,
            end_byte: range_end,
            text: source[range_start..range_end].to_owned(),
        };
        Ok((note, range))
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn links_resolve_and_backlinks_find_every_kind() {
        let root = tempfile::tempdir().unwrap();
        for folder in ["Research", "Procedures", "Daily"] {
            fs::create_dir(root.path().join(folder)).unwrap();
        }
        fs::write(root.path().join("Research/Spills.md"), "# Spills\n").unwrap();
        fs::write(root.path().join("Procedures/Spills.md"), "# Other spills\n").unwrap();
        fs::write(root.path().join("Procedures/Kit.md"), "Use [[Spills]].\n").unwrap();
        fs::write(
            root.path().join("Daily/2026-12-06.md"),
            "---\ntags: [daily]\n---\n- [ ] Read [[Research/Spills#Steps|spills]] and \
             [kit](../Procedures/Kit.md) ![[Spills]] [[Missing note]] [[#Top]]\n",
        )
        .unwrap();
        let before: Vec<_> = walk(root.path());
        let vault = Vault::open(root.path()).unwrap();

        let meta = vault.note_metadata("Daily/2026-12-06.md").unwrap();
        assert_eq!(meta.tags, ["daily"]);
        let resolved: Vec<_> = meta
            .links
            .iter()
            .map(|link| link.resolved_path.as_deref())
            .collect();
        assert_eq!(
            resolved,
            [
                Some("Research/Spills.md"),
                Some("Procedures/Kit.md"),
                Some("Research/Spills.md"),
                None,
                Some("Daily/2026-12-06.md"),
            ]
        );
        // A bare name prefers the source folder.
        let kit = vault.note_metadata("Procedures/Kit.md").unwrap();
        assert_eq!(
            kit.links[0].resolved_path.as_deref(),
            Some("Procedures/Spills.md")
        );

        let back = vault.backlinks("Research/Spills.md", 10).unwrap();
        let sources: Vec<_> = back
            .iter()
            .map(|link| (link.path.as_str(), link.link.kind))
            .collect();
        assert_eq!(
            sources,
            [
                ("Daily/2026-12-06.md", metadata::LinkKind::Wikilink),
                ("Daily/2026-12-06.md", metadata::LinkKind::Embed),
            ]
        );
        assert_eq!(
            vault.backlinks("Procedures/Spills.md", 10).unwrap().len(),
            1
        );
        assert_eq!(
            vault.backlinks("Procedures/Kit.md", 10).unwrap()[0]
                .link
                .kind,
            metadata::LinkKind::Markdown
        );
        assert_eq!(
            walk(root.path()),
            before,
            "reading metadata changed the vault"
        );
    }

    #[test]
    fn ranges_are_line_aligned_with_context() {
        let root = tempfile::tempdir().unwrap();
        let source = "\u{feff}one\r\ntwo\r\nthree\r\nfour\r\n";
        fs::write(root.path().join("a.md"), source).unwrap();
        let vault = Vault::open(root.path()).unwrap();
        let two = source.find("two").unwrap();
        let (note, range) = vault.read_range("a.md", two + 1, two + 2, 0).unwrap();
        assert_eq!(range.text, "two\r\n");
        assert_eq!(&source[range.start_byte..range.end_byte], range.text);
        assert_eq!(note.source(), source);
        let (_, range) = vault.read_range("a.md", two, two, 1).unwrap();
        assert_eq!(range.text, "\u{feff}one\r\ntwo\r\nthree\r\n");
        let (_, range) = vault.read_range("a.md", 999, 2000, 0).unwrap();
        assert_eq!(range.text, "four\r\n");
    }

    fn walk(root: &std::path::Path) -> Vec<(String, Vec<u8>)> {
        let mut files = Vec::new();
        for entry in fs::read_dir(root).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                files.extend(walk(&path));
            } else {
                files.push((path.display().to_string(), fs::read(&path).unwrap()));
            }
        }
        files.sort();
        files
    }
}
