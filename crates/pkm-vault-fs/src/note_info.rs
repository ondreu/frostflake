//! Structured views of a note: frontmatter, tags, resolved links, backlinks,
//! and line-aligned byte ranges. Everything is read-only and derived.

use serde::Serialize;
use std::ops::Range;

use pkm_retrieval::backlink_context::BacklinkContext;
use pkm_retrieval::file_backlinks::{BrokenLinks, BrokenTarget};
use pkm_retrieval::metadata::{self, Frontmatter, Link};

use crate::search::visit_notes;
use crate::{Vault, VaultError};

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
    /// The block around the link, for showing the sentence it sits in.
    pub link_context: BacklinkContext,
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

pub(crate) use pkm_retrieval::links::LinkResolver;

impl Vault {
    /// Frontmatter, tags, and outgoing links of a note, with each link
    /// resolved against the current vault.
    pub fn note_metadata(&self, path: &str) -> Result<NoteMetadata, VaultError> {
        let note = self.read_note(path)?;
        let resolver = LinkResolver::new(self.list_files()?);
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
        let mut sources: Vec<(String, std::sync::Arc<crate::note_cache::ParsedNote>)> = Vec::new();
        let mut visited: Vec<String> = Vec::new();
        self.read_ahead("links", |_, _| ())?;
        visit_notes(
            &self.root,
            "",
            &self.access,
            &mut |directory, name, source_path| {
                if let Some(parsed) = self.cached_note(directory, name.as_ref(), source_path)? {
                    sources.push((source_path.to_owned(), parsed));
                }
                visited.push(source_path.to_owned());
                Ok(())
            },
        )?;
        self.evict_note_cache(&visited)?;
        let resolver = LinkResolver::new(sources.iter().map(|(path, _)| path.clone()));
        let mut found = Vec::new();
        for (source_path, parsed) in &sources {
            let contexts = pkm_retrieval::backlink_context::Contexts::new(&parsed.source);
            for link in parsed.links.iter() {
                if resolver.resolve(source_path, link).as_deref() == Some(path) {
                    let link_context = contexts.link(link.start_byte, link.end_byte);
                    found.push(Backlink {
                        path: source_path.clone(),
                        revision: parsed.revision.to_string(),
                        link: link.clone(),
                        link_context,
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

    /// Notes that link to or embed the vault file `path`, of any extension
    /// (an image, a PDF, a text file, or a note), each with the block around
    /// the link; see [`pkm_retrieval::file_backlinks`]. Link names resolve
    /// against every file this client may read; notes outside the read
    /// scope are never searched. At most `limit` links come back.
    pub fn file_backlinks(
        &self,
        path: &str,
        limit: usize,
    ) -> Result<pkm_retrieval::file_backlinks::FileBacklinks, VaultError> {
        // Fail like read_attachment for a missing, hidden or out-of-scope file.
        self.file_info(path)?;
        let paths = self.list_files()?;
        let mut sources: Vec<(String, std::sync::Arc<crate::note_cache::ParsedNote>)> = Vec::new();
        let mut visited: Vec<String> = Vec::new();
        self.read_ahead("links", |_, _| ())?;
        visit_notes(
            &self.root,
            "",
            &self.access,
            &mut |directory, name, source_path| {
                if let Some(parsed) =
                    self.cached_note_links(directory, name.as_ref(), source_path)?
                {
                    sources.push((source_path.to_owned(), parsed));
                }
                visited.push(source_path.to_owned());
                Ok(())
            },
        )?;
        self.evict_note_cache(&visited)?;
        Ok(pkm_retrieval::file_backlinks::file_backlinks(
            path,
            paths,
            sources
                .iter()
                .map(|(source_path, parsed)| (source_path.as_str(), &*parsed.source)),
            limit,
        ))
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
        let lines = line_range(source, start, end, context_lines);
        let range = NoteRange {
            start_byte: lines.start,
            end_byte: lines.end,
            text: source[lines].to_owned(),
        };
        Ok((note, range))
    }
}

/// One page of the broken links of the vault or a folder of it.
#[derive(Debug, Serialize)]
pub struct BrokenLinkPage {
    pub links: Vec<BrokenTarget>,
    /// Every broken link found under the folder, on all pages.
    pub total: usize,
    /// Pass back to get the next page; absent on the last.
    pub next_cursor: Option<String>,
}

impl Vault {
    /// Refuses a folder that holds nothing because it is not there or may
    /// not be read.
    pub(crate) fn require_folder(&self, folder: &str) -> Result<(), VaultError> {
        // Hidden folders are no part of the vault's notes.
        if folder.split('/').any(|part| part.starts_with('.')) {
            return Err(VaultError::InvalidNotePath);
        }
        if !self.can_read_path(folder) {
            return Err(VaultError::OutOfScope);
        }
        if !self
            .root
            .symlink_metadata(folder)
            .is_ok_and(|metadata| metadata.is_dir())
        {
            return Err(VaultError::Attachment {
                code: "folder_not_found",
                message: format!("the folder {folder:?} does not exist"),
            });
        }
        Ok(())
    }

    /// The links and canvas cards under `folder` (the whole vault without
    /// one) that name no file this client can read, by note path and
    /// position, `limit` to a page. Targets resolve as Obsidian resolves
    /// them, against every readable file.
    pub fn broken_links(
        &self,
        folder: Option<&str>,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<BrokenLinkPage, VaultError> {
        let after = cursor
            .map(|cursor| {
                let (byte, path) = cursor.split_once(':').ok_or(VaultError::InvalidCursor)?;
                let byte: usize = byte.parse().map_err(|_| VaultError::InvalidCursor)?;
                Ok::<_, VaultError>((path.to_owned(), byte))
            })
            .transpose()?;
        let files = self.list_files()?;
        let folder = folder.unwrap_or("").trim_matches('/');
        let prefix = if folder.is_empty() {
            String::new()
        } else {
            format!("{folder}/")
        };
        if !prefix.is_empty() && !files.iter().any(|path| path.starts_with(&prefix)) {
            self.require_folder(folder)?;
        }
        let finder = BrokenLinks::new(&files);
        let mut links = Vec::new();
        let mut total = 0;
        let mut more = false;
        for path in files.iter().filter(|path| path.starts_with(&prefix)) {
            let extension = std::path::Path::new(path)
                .extension()
                .and_then(|extension| extension.to_str())
                .map(str::to_ascii_lowercase);
            let canvas = match extension.as_deref() {
                Some("md") => false,
                Some("canvas") => true,
                _ => continue,
            };
            let (directory, name) = self.movable_location(std::path::Path::new(path))?;
            let Some(parsed) = self.cached_note_links(&directory, name, path)? else {
                continue;
            };
            let found = if canvas {
                finder.in_canvas(path, &parsed.source)
            } else {
                finder.in_note(path, &parsed.source)
            };
            total += found.len();
            for link in found {
                // Pages are cut by position, so a later change to another
                // note does not shift them.
                let seen = after.as_ref().is_some_and(|(at, byte)| {
                    (link.path.as_str(), link.start_byte) <= (at.as_str(), *byte)
                });
                if seen {
                    continue;
                }
                if links.len() < limit {
                    links.push(link);
                } else {
                    more = true;
                }
            }
        }
        let next_cursor = more
            .then(|| {
                links
                    .last()
                    .map(|link: &BrokenTarget| format!("{}:{}", link.start_byte, link.path))
            })
            .flatten();
        Ok(BrokenLinkPage {
            links,
            total,
            next_cursor,
        })
    }
}

/// The whole lines that overlap `start..end`, with `context_lines` more on
/// each side. Offsets past the end are clamped.
fn line_range(source: &str, start: usize, end: usize, context_lines: usize) -> Range<usize> {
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
        .partition_point(|line| *line < end.max(start.saturating_add(1)))
        .saturating_sub(1);
    let first = first.saturating_sub(context_lines);
    let last = last
        .saturating_add(context_lines)
        .min(line_starts.len() - 1);
    line_starts[first]..line_starts.get(last + 1).copied().unwrap_or(source.len())
}

/// The part of `source` one read of at most `limit` bytes returns.
///
/// `start..end` gives the whole lines that overlap it, with `context_lines`
/// on each side, when those fit. With no `end`, or when they do not fit, the
/// read goes on from the line of `start` for as many whole lines as fit; only
/// a line longer than the limit is cut, on a character boundary. A part that
/// does not reach the end of what was asked always ends after `start`, so
/// reading on from its end makes progress. A `limit` under 4 counts as 4,
/// the longest character.
pub fn read_window(
    source: &str,
    start: usize,
    end: Option<usize>,
    context_lines: usize,
    limit: usize,
) -> Range<usize> {
    let limit = limit.max(4);
    let start = start.min(source.len());
    let asked = end.map(|end| line_range(source, start, end, context_lines));
    if let Some(asked) = &asked
        && asked.len() <= limit
    {
        return asked.clone();
    }
    let floor = |mut at: usize| {
        while !source.is_char_boundary(at) {
            at -= 1;
        }
        at
    };
    let cut = |from: usize| {
        let most = from.saturating_add(limit);
        if most >= source.len() {
            return source.len();
        }
        let most = floor(most);
        source[from..most]
            .rfind('\n')
            .map_or(most, |newline| from + newline + 1)
    };
    // Lines before `start` are context only while reading on stays possible.
    let context = if asked.is_some() { 0 } else { context_lines };
    let mut from = if start == source.len() {
        start
    } else {
        line_range(source, start, start, context).start
    };
    if cut(from) <= start {
        from = floor(start);
    }
    from..cut(from)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn links_resolve_and_backlinks_find_every_kind() {
        let root = tempfile::tempdir().unwrap();
        for folder in ["Research", "Procedures", "Daily", "Attachments"] {
            fs::create_dir(root.path().join(folder)).unwrap();
        }
        fs::write(root.path().join("Research/Spills.md"), "# Spills\n").unwrap();
        fs::write(
            root.path().join("Attachments/doc.docx"),
            "synthetic docx bytes\n",
        )
        .unwrap();
        fs::write(root.path().join("Procedures/Spills.md"), "# Other spills\n").unwrap();
        fs::write(root.path().join("Procedures/Kit.md"), "Use [[Spills]].\n").unwrap();
        fs::write(
            root.path().join("Daily/2026-12-06.md"),
            "---\ntags: [daily]\n---\n- [ ] Read [[Research/Spills#Steps|spills]] and \
             [kit](../Procedures/Kit.md) ![[Spills]] [[doc.docx]] [[Missing note]] [[#Top]]\n",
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
                Some("Attachments/doc.docx"),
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
        // A context count at the top of the range saturates to the whole
        // note instead of overflowing.
        let (_, range) = vault.read_range("a.md", two, two, usize::MAX).unwrap();
        assert_eq!(range.text, source);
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
