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
            return self.at(&joined);
        }
        let target = with_extension(&link.target);
        if link.target.contains('/') {
            // A path with its own extension (`Data/Parts.csv`, `folder/doc.docx`)
            // as written, either exact or as a suffix of a longer vault path.
            let raw = link.target.trim_start_matches('/');
            if let Some(path) = self.path_match(raw) {
                return Some(path);
            }
            let trimmed = target.trim_start_matches('/');
            if let Some(path) = self.path_match(trimmed) {
                return Some(path);
            }
            return None;
        }
        let candidates = self.by_stem.get(&stem(&target))?;
        let source_folder = folder(source);
        let pick = |fits: &dyn Fn(&str) -> bool| {
            let mut fitting = candidates.iter().filter(|candidate| fits(candidate));
            let first = fitting.next()?;
            if folder(first) == source_folder {
                return Some(first.clone());
            }
            fitting
                .find(|candidate| folder(candidate) == source_folder)
                .or(Some(first))
                .cloned()
        };
        // `photo.png` is that very file before it is the note `photo.png.md`
        // (a File object is named after its attachment).
        if link.target.contains('.') {
            let name = link.target.to_lowercase();
            let exact = pick(&|candidate: &str| {
                candidate
                    .rsplit('/')
                    .next()
                    .unwrap_or(candidate)
                    .to_lowercase()
                    == name
            });
            if exact.is_some() {
                return exact;
            }
        }
        pick(&|_| true)
    }

    /// The file at a path: as written before one that differs in case.
    fn at(&self, path: &str) -> Option<String> {
        self.by_stem
            .get(&stem(path))
            .and_then(|named| named.iter().find(|known| *known == path))
            .or_else(|| self.by_path.get(&path.to_lowercase()))
            .cloned()
    }

    /// An exact path or a path suffix such as `folder/doc.docx`, choosing the
    /// shortest match as Obsidian does.
    fn path_match(&self, target: &str) -> Option<String> {
        if let Some(path) = self.at(target) {
            return Some(path);
        }
        let lower = target.to_lowercase();
        // A path that ends in the target has its file name, and the notes of
        // one name are already in the order wanted.
        let suffix = format!("/{lower}");
        self.by_stem
            .get(&stem(&lower))?
            .iter()
            .find(|candidate| candidate.to_lowercase().ends_with(&suffix))
            .cloned()
    }
}

/// Where a wikilink leads: the file, and the heading or block in it.
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
pub struct Target {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub heading: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block: Option<String>,
}

/// Resolves the target of a wikilink as written (`Note`, `Folder/Note`,
/// `Note#Heading`, `Note#^block`, `#Heading` for the source itself, with or
/// without `|alias`) against `paths`, which may hold sheets, canvases, and
/// bases as well as notes.
pub fn resolve_wikilink(
    paths: impl IntoIterator<Item = String>,
    source: &str,
    raw: &str,
) -> Option<Target> {
    let raw = pkm_syntax::query::split_alias(raw).0.trim();
    let (name, anchor) = raw
        .split_once('#')
        .map_or((raw, None), |(name, anchor)| (name, Some(anchor)));
    let (heading, block) = match anchor.map(str::trim).filter(|anchor| !anchor.is_empty()) {
        Some(anchor) => match anchor.strip_prefix('^') {
            Some(block) => (None, Some(block.to_owned())),
            // `Note#Part#Sub` names a nested heading; the last part is the heading.
            None => (
                anchor.rsplit('#').next().map(|part| part.trim().to_owned()),
                None,
            ),
        },
        None => (None, None),
    };
    let link = Link {
        kind: metadata::LinkKind::Wikilink,
        target: name.trim().to_owned(),
        heading: None,
        block: None,
        alias: None,
        start_byte: 0,
        end_byte: 0,
    };
    let path = LinkResolver::new(paths).resolve(source, &link)?;
    Some(Target {
        path,
        heading,
        block,
    })
}

#[cfg(test)]
mod wikilink_tests {
    use super::*;

    #[test]
    fn a_path_as_written_wins_over_one_in_another_case() {
        for paths in [["B/Dune.md", "B/dune.md"], ["B/dune.md", "B/Dune.md"]] {
            for (raw, path) in [("B/Dune", "B/Dune.md"), ("B/dune", "B/dune.md")] {
                let found = resolve_wikilink(paths.map(str::to_owned), "A.md", raw);
                assert_eq!(found.unwrap().path, path);
            }
        }
    }

    fn paths() -> Vec<String> {
        [
            "Research/Spills.md",
            "Archive/Spills.md",
            "Daily/2026-12-07.md",
            "Data/Parts.csv",
            "Maps/Plant.canvas",
            "Attachments/doc.docx",
            "Attachments/folder/doc.docx",
            "Attachments/photo.png",
            "Docs/report.pdf",
            "Notes/Note.md",
        ]
        .map(str::to_owned)
        .to_vec()
    }

    #[test]
    fn an_escaped_pipe_of_a_table_is_not_part_of_the_name() {
        let found = resolve_wikilink(paths(), "Notes/Note.md", "photo.png\\|200").unwrap();
        assert_eq!(found.path, "Attachments/photo.png");
    }

    #[test]
    fn wikilinks_resolve_by_name_path_and_anchor() {
        let target = |source: &str, raw: &str| resolve_wikilink(paths(), source, raw);
        assert_eq!(
            target("Daily/2026-12-07.md", "Spills#Steps|the steps"),
            Some(Target {
                path: "Archive/Spills.md".into(),
                heading: Some("Steps".into()),
                block: None
            })
        );
        // The source's own folder first.
        assert_eq!(
            target("Research/Other.md", "spills").unwrap().path,
            "Research/Spills.md"
        );
        assert_eq!(
            target("Daily/2026-12-07.md", "Research/Spills#^abc")
                .unwrap()
                .block
                .as_deref(),
            Some("abc")
        );
        assert_eq!(
            target("Daily/2026-12-07.md", "#Morning").unwrap().path,
            "Daily/2026-12-07.md"
        );
        assert_eq!(
            target("Daily/2026-12-07.md", "Spills#Top#Steps")
                .unwrap()
                .heading
                .as_deref(),
            Some("Steps")
        );
        assert_eq!(
            target("Daily/2026-12-07.md", "Parts.csv").unwrap().path,
            "Data/Parts.csv"
        );
        assert_eq!(
            target("Daily/2026-12-07.md", "Data/Parts.csv")
                .unwrap()
                .path,
            "Data/Parts.csv"
        );
        assert_eq!(
            target("Daily/2026-12-07.md", "Maps/Plant.canvas")
                .unwrap()
                .path,
            "Maps/Plant.canvas"
        );
        assert_eq!(target("Daily/2026-12-07.md", "Missing"), None);
    }

    #[test]
    fn a_file_name_is_the_file_before_the_note_named_after_it() {
        let paths = ["Files/photo.png.md", "Attachments/photo.png"].map(str::to_owned);
        let target = |raw: &str| {
            resolve_wikilink(paths.clone(), "Notes/Note.md", raw)
                .unwrap()
                .path
        };
        assert_eq!(target("photo.png"), "Attachments/photo.png");
        assert_eq!(target("photo.png.md"), "Files/photo.png.md");
    }

    #[test]
    fn a_file_note_still_opens_from_its_name_and_its_file_link() {
        let paths = ["Files/photo.png.md", "Attachments/photo.png"].map(str::to_owned);
        let target =
            |source: &str, raw: &str| resolve_wikilink(paths.clone(), source, raw).unwrap().path;
        assert_eq!(
            target("Notes/Note.md", "photo.png"),
            "Attachments/photo.png"
        );
        assert_eq!(
            target("Notes/Note.md", "photo.png.md"),
            "Files/photo.png.md"
        );
        assert_eq!(
            target("Notes/Note.md", "Files/photo.png.md"),
            "Files/photo.png.md"
        );
        assert_eq!(
            target("Files/photo.png.md", "Attachments/photo.png"),
            "Attachments/photo.png"
        );
    }

    #[test]
    fn wikilinks_to_other_files_resolve_to_the_existing_path() {
        let target = |source: &str, raw: &str| resolve_wikilink(paths(), source, raw);
        assert_eq!(
            target("Daily/2026-12-07.md", "doc.docx").unwrap().path,
            "Attachments/doc.docx"
        );
        assert_eq!(
            target("Daily/2026-12-07.md", "folder/doc.docx")
                .unwrap()
                .path,
            "Attachments/folder/doc.docx"
        );
        assert_eq!(
            target("Daily/2026-12-07.md", "photo.png").unwrap().path,
            "Attachments/photo.png"
        );
        assert_eq!(
            target("Daily/2026-12-07.md", "report.pdf").unwrap().path,
            "Docs/report.pdf"
        );
        assert_eq!(
            target("Daily/2026-12-07.md", "Parts.csv").unwrap().path,
            "Data/Parts.csv"
        );
        assert_eq!(
            target("Daily/2026-12-07.md", "Note").unwrap().path,
            "Notes/Note.md"
        );
        assert_eq!(target("Daily/2026-12-07.md", "Missing.docx"), None);
    }
}
