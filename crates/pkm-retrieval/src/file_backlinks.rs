//! Backlinks to any vault file: the notes that link to or embed a path of
//! any extension (an image, a PDF, a text file, a sheet, or a note), each
//! with the block around the link as [`crate::backlink_context`] gives it.
//!
//! The note graph holds notes only and its Markdown links name notes only,
//! so an attachment needs its own query: every Markdown link or image whose
//! target carries the file's extension counts here, and wikilinks and embeds
//! resolve against every vault file, not just notes. Resolution is
//! Obsidian's: a written path matches that path (relative to the source
//! folder for a Markdown link, then as a vault path or path suffix), and a
//! bare name matches the file of that name, preferring the source note's
//! folder, then the shortest path. No I/O: the caller passes the vault's
//! file paths and the notes it may read.

use serde::{Deserialize, Serialize};

use crate::backlink_context::{self, BacklinkContext};
use crate::links::LinkResolver;
use crate::metadata::{self, Link, LinkKind};

/// One link from a note to the file.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct FileBacklink {
    /// The note that links here.
    pub path: String,
    /// The link as written: kind, target, alias and byte range.
    #[serde(flatten)]
    pub link: Link,
    /// `![[…]]` or `![…](…)`: the file is shown inside the note.
    pub embed: bool,
    /// The block around the link.
    pub context: BacklinkContext,
}

/// The links to one file, sorted by source path and position.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct FileBacklinks {
    /// At most the requested limit.
    pub links: Vec<FileBacklink>,
    /// Every link found, before the limit.
    pub total: usize,
}

/// The most links [`file_backlinks_json`] returns when the request names no limit.
pub const DEFAULT_LIMIT: usize = 200;

fn is_note(path: &str) -> bool {
    std::path::Path::new(path)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
}

/// The cheap test before a note is parsed: a note that can link to `name`
/// holds the name (any case), its `%20` form, or, for a name with other
/// characters a Markdown link would percent-encode, at least one `%`.
struct Prefilter {
    name: String,
    encoded: String,
    needs_percent: bool,
}

impl Prefilter {
    fn new(target: &str) -> Self {
        let name = target.rsplit('/').next().unwrap_or(target).to_lowercase();
        // A note is linked by its name without `.md`.
        let name = match name.strip_suffix(".md") {
            Some(stem) => stem.to_owned(),
            None => name,
        };
        let encoded = name.replace(' ', "%20");
        let needs_percent = name
            .chars()
            .any(|ch| !(ch.is_ascii_alphanumeric() || " -_.~".contains(ch)));
        Self {
            name,
            encoded,
            needs_percent,
        }
    }

    fn may_link(&self, text: &str) -> bool {
        if self.needs_percent && text.contains('%') {
            return true;
        }
        let lower = text.to_lowercase();
        lower.contains(&self.name) || lower.contains(&self.encoded)
    }
}

/// Resolves one link to a vault file. A Markdown link is first read
/// relative to the source folder; when that names no file it is read like
/// a wikilink path (vault path, then path suffix, then name), as Obsidian
/// does for links written in its "shortest path" style.
fn resolve(resolver: &LinkResolver, source: &str, link: &Link) -> Option<String> {
    if link.target.is_empty() {
        return None;
    }
    if let Some(path) = resolver.resolve(source, link) {
        return Some(path);
    }
    if link.kind == LinkKind::Markdown {
        let as_wikilink = Link {
            kind: LinkKind::Wikilink,
            ..link.clone()
        };
        return resolver.resolve(source, &as_wikilink);
    }
    None
}

/// What a Markdown link's target may end in to count as a link to a vault
/// file, besides the extensions the vault itself holds.
const LINKED_EXTENSIONS: [&str; 24] = [
    "md",
    "csv",
    "tsv",
    "canvas",
    "base",
    "excalidraw",
    "html",
    "txt",
    "json",
    "png",
    "jpg",
    "jpeg",
    "gif",
    "svg",
    "webp",
    "pdf",
    "mp3",
    "mp4",
    "m4a",
    "wav",
    "webm",
    "docx",
    "xlsx",
    "zip",
];

/// A link, embed, or canvas file card that names no file of the vault.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct BrokenTarget {
    /// The note or canvas that holds it.
    pub path: String,
    /// The link as written; for a canvas card, its `file` value.
    pub link: String,
    pub target: String,
    /// The line it is on, from 1.
    pub line: usize,
    pub start_byte: usize,
    pub end_byte: usize,
}

/// Finds broken links in notes and canvases against one set of vault files.
pub struct BrokenLinks {
    resolver: LinkResolver,
    files: std::collections::HashSet<String>,
    extensions: Vec<String>,
}

impl BrokenLinks {
    /// `paths` is every vault file the caller may read, attachments included.
    pub fn new(paths: &[String]) -> Self {
        let mut extensions: Vec<String> = LINKED_EXTENSIONS.map(str::to_owned).to_vec();
        extensions.extend(paths.iter().filter_map(|path| {
            std::path::Path::new(path)
                .extension()
                .and_then(|extension| extension.to_str())
                .map(str::to_lowercase)
        }));
        extensions.sort();
        extensions.dedup();
        Self {
            resolver: LinkResolver::new(paths.iter().cloned()),
            files: paths.iter().map(|path| path.to_lowercase()).collect(),
            extensions,
        }
    }

    /// The links of the note `path` that resolve to no file, in order. A
    /// link within the note and a template placeholder are not broken.
    pub fn in_note(&self, path: &str, source: &str) -> Vec<BrokenTarget> {
        let extensions: Vec<&str> = self.extensions.iter().map(String::as_str).collect();
        metadata::links_to(source, &extensions)
            .into_iter()
            .filter(|link| !link.target.is_empty() && !link.target.contains("{{"))
            .filter(|link| resolve(&self.resolver, path, link).is_none())
            .map(|link| broken(path, source, link.target, link.start_byte, link.end_byte))
            .collect()
    }

    /// The file cards of the canvas `path` whose file is not there, by the
    /// exact path or one differing only in case. A file that is no canvas
    /// has none.
    pub fn in_canvas(&self, path: &str, source: &str) -> Vec<BrokenTarget> {
        pkm_core::canvas::file_references(source)
            .unwrap_or_default()
            .into_iter()
            .filter(|card| !self.files.contains(&card.file.to_lowercase()))
            .map(|card| broken(path, source, card.file, card.start, card.end))
            .collect()
    }
}

fn broken(path: &str, source: &str, target: String, start: usize, end: usize) -> BrokenTarget {
    BrokenTarget {
        path: path.to_owned(),
        link: source[start..end].to_owned(),
        target,
        line: 1 + source[..start].matches('\n').count(),
        start_byte: start,
        end_byte: end,
    }
}

/// Finds the links to one vault file, in one note after another.
pub struct FileBacklinkFinder {
    target: String,
    resolver: LinkResolver,
    filter: Prefilter,
    extension: Option<String>,
    links: Vec<FileBacklink>,
}

impl FileBacklinks {
    /// `paths` is every vault file the caller may read, attachments included:
    /// link names resolve against them.
    pub fn finder(target: &str, paths: impl IntoIterator<Item = String>) -> FileBacklinkFinder {
        FileBacklinkFinder {
            target: target.to_owned(),
            resolver: LinkResolver::new(paths),
            filter: Prefilter::new(target),
            extension: std::path::Path::new(target)
                .extension()
                .and_then(|extension| extension.to_str())
                .map(str::to_owned),
            links: Vec::new(),
        }
    }
}

impl FileBacklinkFinder {
    /// Looks at the text of the file `path`. One that is no `.md` note is
    /// skipped, and a note's links to itself are dropped.
    pub fn look(&mut self, path: &str, text: &str) {
        if path == self.target || !is_note(path) || !self.filter.may_link(text) {
            return;
        }
        let extensions: Vec<&str> = self.extension.as_deref().into_iter().collect();
        let contexts = backlink_context::Contexts::new(text);
        for link in metadata::links_to(text, &extensions) {
            if resolve(&self.resolver, path, &link).as_deref() != Some(self.target.as_str()) {
                continue;
            }
            let embed =
                link.kind == LinkKind::Embed || text.as_bytes().get(link.start_byte) == Some(&b'!');
            let context = contexts.link(link.start_byte, link.end_byte);
            self.links.push(FileBacklink {
                path: path.to_owned(),
                link,
                embed,
                context,
            });
        }
    }

    /// What was found, by path and position: at most `limit` links, while
    /// `total` counts them all.
    pub fn finish(self, limit: usize) -> FileBacklinks {
        let mut links = self.links;
        links.sort_by(|a, b| {
            a.path
                .cmp(&b.path)
                .then(a.link.start_byte.cmp(&b.link.start_byte))
        });
        let total = links.len();
        links.truncate(limit);
        FileBacklinks { links, total }
    }
}

/// The links from `notes` (`(path, text)`) to the vault file `target`; see
/// [`FileBacklinks::finder`].
pub fn file_backlinks<'a>(
    target: &str,
    paths: impl IntoIterator<Item = String>,
    notes: impl IntoIterator<Item = (&'a str, &'a str)>,
    limit: usize,
) -> FileBacklinks {
    let mut finder = FileBacklinks::finder(target, paths);
    for (path, text) in notes {
        finder.look(path, text);
    }
    finder.finish(limit)
}

/// A note as [`file_backlinks_json`] reads it.
#[derive(Debug, Deserialize)]
pub struct FileBacklinkNote {
    pub path: String,
    pub text: String,
}

/// The request [`file_backlinks_json`] reads.
#[derive(Debug, Deserialize)]
pub struct FileBacklinksRequest {
    /// The vault file whose backlinks are wanted.
    pub target: String,
    /// Every vault file the caller may read (attachments included).
    pub paths: Vec<String>,
    /// The notes to search.
    pub notes: Vec<FileBacklinkNote>,
    #[serde(default)]
    pub limit: Option<usize>,
}

/// [`file_backlinks`] over JSON (for WebAssembly): [`FileBacklinksRequest`]
/// in, [`FileBacklinks`] out. Errors are in words.
pub fn file_backlinks_json(request: &str) -> Result<String, String> {
    let request: FileBacklinksRequest = serde_json::from_str(request)
        .map_err(|error| format!("The backlinks request is invalid: {error}"))?;
    let found = file_backlinks(
        &request.target,
        request.paths,
        request
            .notes
            .iter()
            .map(|note| (note.path.as_str(), note.text.as_str())),
        request.limit.unwrap_or(DEFAULT_LIMIT),
    );
    serde_json::to_string(&found).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vault() -> Vec<String> {
        [
            "Assets/Chart.png",
            "Assets/My Chart.png",
            "Assets/Report.pdf",
            "Archive/Old/Chart.png",
            "Chart.md",
            "Loose.txt",
            "Notes/A.md",
            "Notes/B.md",
            "Notes/Deep/C.md",
            "D.md",
        ]
        .iter()
        .map(|path| (*path).to_owned())
        .collect()
    }

    fn found(target: &str, notes: &[(&str, &str)]) -> Vec<(String, String)> {
        file_backlinks(target, vault(), notes.iter().copied(), 100)
            .links
            .into_iter()
            .map(|link| {
                let start = link.context.highlight.utf16_start;
                let end = link.context.highlight.utf16_end;
                let units: Vec<u16> = link.context.context.encode_utf16().collect();
                (link.path, String::from_utf16(&units[start..end]).unwrap())
            })
            .collect()
    }

    #[test]
    fn finds_wikilinks_embeds_markdown_links_and_images() {
        let notes = [
            ("Notes/A.md", "The figure ![[Chart.png|300]] shows it.\n"),
            (
                "Notes/B.md",
                "See [[Assets/Chart.png]] and ![chart](../Assets/Chart.png).\n",
            ),
            (
                "Notes/Deep/C.md",
                "Inline ![alt](../../Assets/Chart.png \"title\") here.\n",
            ),
            ("D.md", "[[Chart]] is the note, not the picture.\n"),
        ];
        assert_eq!(
            found("Assets/Chart.png", &notes),
            vec![
                ("Notes/A.md".into(), "![[Chart.png|300]]".into()),
                ("Notes/B.md".into(), "[[Assets/Chart.png]]".into()),
                ("Notes/B.md".into(), "![chart](../Assets/Chart.png)".into()),
                (
                    "Notes/Deep/C.md".into(),
                    "![alt](../../Assets/Chart.png \"title\")".into()
                ),
            ]
        );
        assert_eq!(
            found("Chart.md", &notes),
            vec![("D.md".into(), "[[Chart]]".into())]
        );
    }

    #[test]
    fn url_encoded_spaces_and_angle_targets_resolve() {
        let notes = [
            ("Notes/A.md", "![](../Assets/My%20Chart.png)\n"),
            ("Notes/B.md", "[open](<../Assets/My Chart.png>)\n"),
            ("D.md", "![[My Chart.png]]\n"),
        ];
        assert_eq!(found("Assets/My Chart.png", &notes).len(), 3);
    }

    #[test]
    fn a_bare_name_takes_the_shortest_path_and_the_source_folder_first() {
        // `Assets/Chart.png` is the shortest `Chart.png`, but a note in
        // `Archive/Old/` gets its own folder's file.
        let notes = [
            ("Archive/Old/N.md", "![[Chart.png]]\n"),
            ("D.md", "![[Chart.png]]\n"),
        ];
        let mut paths = vault();
        paths.push("Archive/Old/N.md".into());
        let sources = |target: &str| -> Vec<String> {
            file_backlinks(target, paths.clone(), notes.iter().copied(), 10)
                .links
                .into_iter()
                .map(|link| link.path)
                .collect()
        };
        assert_eq!(sources("Archive/Old/Chart.png"), ["Archive/Old/N.md"]);
        assert_eq!(sources("Assets/Chart.png"), ["D.md"]);
    }

    #[test]
    fn a_shortest_path_markdown_link_falls_back_to_the_name() {
        // Obsidian writes `![](Chart.png)` for a unique name in its
        // shortest-path style even when the file sits in another folder.
        let notes = [("Notes/A.md", "![](Report.pdf) and [txt](Loose.txt)\n")];
        assert_eq!(found("Assets/Report.pdf", &notes).len(), 1);
        assert_eq!(found("Loose.txt", &notes).len(), 1);
    }

    #[test]
    fn code_external_urls_and_other_files_do_not_count() {
        let notes = [
            (
                "Notes/A.md",
                "`![[Chart.png]]` and https://example.com/Chart.png\n\n```\n![[Chart.png]]\n```\n",
            ),
            (
                "Notes/B.md",
                "![](https://example.com/Assets/Chart.png) [[Report.pdf]]\n",
            ),
            ("Loose.txt", "![[Chart.png]]\n"),
        ];
        assert!(found("Assets/Chart.png", &notes).is_empty());
    }

    #[test]
    fn embed_flag_limit_and_total() {
        let notes = [(
            "Notes/A.md",
            "![[Loose.txt]] then [[Loose.txt]] then [x](../Loose.txt)\n",
        )];
        let result = file_backlinks("Loose.txt", vault(), notes.iter().copied(), 2);
        assert_eq!(result.total, 3);
        assert_eq!(result.links.len(), 2);
        assert!(result.links[0].embed);
        assert!(!result.links[1].embed);
    }

    #[test]
    fn the_context_is_the_block_around_the_link() {
        let long = "word ".repeat(100);
        let text = format!("# Title\n\n{long}![[Chart.png]] {long}\n\nOther paragraph.\n");
        let result = file_backlinks(
            "Assets/Chart.png",
            vault(),
            [("Notes/A.md", text.as_str())],
            10,
        );
        let context = &result.links[0].context;
        assert!(context.context.chars().count() <= backlink_context::MAX_CONTEXT_CHARS);
        assert!(context.context.starts_with('…') && context.context.ends_with('…'));
        assert!(!context.context.contains("Title"));
    }

    #[test]
    fn json_round_trip_and_bad_request() {
        let request = serde_json::json!({
            "target": "Loose.txt",
            "paths": ["Loose.txt", "A.md"],
            "notes": [{ "path": "A.md", "text": "[[Loose.txt]]" }],
        });
        let json = file_backlinks_json(&request.to_string()).unwrap();
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["total"], 1);
        assert_eq!(value["links"][0]["path"], "A.md");
        assert_eq!(value["links"][0]["kind"], "wikilink");
        assert_eq!(value["links"][0]["context"]["context"], "[[Loose.txt]]");
        assert!(file_backlinks_json("{").is_err());
    }
}
