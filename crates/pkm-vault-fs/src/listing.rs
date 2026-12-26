//! Paginated listing of one folder's direct children, for building a vault tree.

use std::io;

use cap_fs_ext::DirExt;
use cap_std::fs::Dir;
use serde::Serialize;

use pkm_core::file_kind::{FileKind, classify_name};
use pkm_retrieval::metadata::{TagMatch, tags_pass};
use pkm_retrieval::parse_note;

use crate::{Vault, VaultError, load_note};

/// Entries per page at most.
pub const MAX_LIST_LIMIT: usize = 100;

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ListEntry {
    Folder {
        path: String,
        name: String,
    },
    Note {
        path: String,
        name: String,
        /// The first level-one heading, or the file name without `.md`.
        title: String,
        revision: String,
        size: u64,
        /// `updated` from the frontmatter.
        updated: Option<String>,
        archived: bool,
    },
    /// A saved base (`.base` file); evaluate it with `query_base`.
    Base {
        path: String,
        name: String,
    },
    /// A sheet (`.csv` file), read and edited as text like a note.
    Sheet {
        path: String,
        name: String,
    },
    /// A JSON Canvas (`.canvas` file), read as text.
    Canvas {
        path: String,
        name: String,
    },
    /// Any other regular file (an image, PDF, media file, or other
    /// attachment), classified by its name alone; listing reads no bytes.
    File {
        path: String,
        name: String,
        file_kind: FileKind,
    },
}

#[derive(Debug, Serialize)]
pub struct ListPage {
    /// The listed folder, `""` for the vault root.
    pub folder: String,
    pub entries: Vec<ListEntry>,
    /// Pass back to continue after the last entry. The cursor names a position,
    /// so entries added or removed meanwhile do not invalidate it.
    pub next_cursor: Option<String>,
}

/// Which children to list.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ListKind {
    /// Folders, notes, bases, sheets, canvases, and other files.
    #[default]
    All,
    Folders,
    Notes,
}

pub(crate) fn is_markdown(name: &str) -> bool {
    std::path::Path::new(name)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
}

pub(crate) fn is_base(name: &str) -> bool {
    std::path::Path::new(name)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("base"))
}

pub(crate) fn is_canvas(name: &str) -> bool {
    std::path::Path::new(name)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("canvas"))
}

pub(crate) fn is_excalidraw(name: &str) -> bool {
    std::path::Path::new(name)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("excalidraw"))
}

/// An artifact kept as a file of its own (`Name.artifact.html`).
pub(crate) fn is_artifact(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".artifact.html")
}

pub(crate) fn is_sheet(name: &str) -> bool {
    std::path::Path::new(name)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("csv"))
}

/// Whether [`Vault::list_paths`] gives a file of this name.
pub(crate) fn is_listed(name: &str) -> bool {
    is_markdown(name)
        || is_base(name)
        || is_sheet(name)
        || is_canvas(name)
        || is_excalidraw(name)
        || is_artifact(name)
}

/// Sort key: folders before notes, then by name. Other files sort with the
/// notes.
fn key(is_folder: bool, name: &str) -> String {
    format!("{}/{name}", if is_folder { "folder" } else { "note" })
}

impl Vault {
    /// Every note, base, sheet, canvas, and artifact this client may read, outside hidden
    /// folders, as vault-relative paths sorted by path: what a quick
    /// switcher offers.
    pub fn list_paths(&self) -> Result<Vec<String>, VaultError> {
        let mut paths = Vec::new();
        crate::search::visit_files(&self.root, "", &self.access, false, &mut |_, name, path| {
            if is_listed(name) {
                paths.push(path.to_owned());
            }
            Ok(())
        })?;
        paths.sort();
        Ok(paths)
    }

    /// Lists the visible direct children of `folder` (vault-relative, `""` for
    /// the root): folders first, then Markdown notes, saved bases (`.base`
    /// files), sheets, canvases, and other files (only with
    /// [`ListKind::All`]), each sorted by name.
    /// Hidden entries and symbolic links are skipped. Opening never writes.
    pub fn list_notes(
        &self,
        folder: &str,
        kind: ListKind,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<ListPage, VaultError> {
        self.list_notes_tagged(folder, kind, &[], TagMatch::Descendants, cursor, limit)
    }

    /// Like [`Vault::list_notes`], keeping only notes that match every tag in
    /// `tags` (normalized) under `tag_match`: with [`TagMatch::Descendants`] a
    /// filter also matches tags below it (`project` matches `project/alpha`).
    /// Folders stay listed so a tree can still expand.
    /// The filter applies before pagination.
    pub fn list_notes_tagged(
        &self,
        folder: &str,
        kind: ListKind,
        tags: &[&str],
        tag_match: TagMatch,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<ListPage, VaultError> {
        let required: Vec<String> = tags
            .iter()
            .map(|tag| pkm_retrieval::metadata::normalize_tag(tag))
            .filter(|tag| !tag.is_empty())
            .collect();
        let limit = limit.clamp(1, MAX_LIST_LIMIT);
        let folder = folder.trim_matches('/');
        if let Some(cursor) = cursor
            && !(cursor.starts_with("folder/") || cursor.starts_with("note/"))
        {
            return Err(VaultError::InvalidCursor);
        }
        if !self.access.may_enter(folder) {
            return Err(VaultError::OutOfScope);
        }
        let mut directory: Dir = self.root.try_clone()?;
        if !folder.is_empty() {
            for part in folder.split('/') {
                if part.is_empty() || part == "." || part == ".." || part.starts_with('.') {
                    return Err(VaultError::InvalidNotePath);
                }
                directory = directory.open_dir_nofollow(part)?;
            }
        }
        let mut children: Vec<(String, bool, String)> = Vec::new();
        for entry in directory.entries()? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(name) = name.to_str().filter(|name| !name.starts_with('.')) else {
                continue;
            };
            let file_type = entry.file_type()?;
            let is_folder = file_type.is_dir();
            let wanted = match kind {
                ListKind::All => is_folder || file_type.is_file(),
                ListKind::Folders => is_folder,
                ListKind::Notes => file_type.is_file() && is_markdown(name),
            };
            let child = if folder.is_empty() {
                name.to_owned()
            } else {
                format!("{folder}/{name}")
            };
            // Show only folders that lead into the scope and notes inside it.
            let visible = if is_folder {
                self.access.may_enter(&child)
            } else {
                self.access.can_read(&child)
            };
            let sort = key(is_folder, name);
            if wanted && visible && cursor.is_none_or(|cursor| sort.as_str() > cursor) {
                children.push((sort, is_folder, name.to_owned()));
            }
        }
        children.sort();
        if !required.is_empty() {
            children.retain(|(_, is_folder, name)| {
                *is_folder
                    || is_markdown(name)
                        && load_note(&directory, name.as_ref()).is_ok_and(|(note, _)| {
                            let tags = pkm_retrieval::metadata::tags(note.source());
                            tags_pass(&tags, &required, tag_match)
                        })
            });
        }
        let more = children.len() > limit;
        children.truncate(limit);
        let path_of = |name: &str| {
            if folder.is_empty() {
                name.to_owned()
            } else {
                format!("{folder}/{name}")
            }
        };
        let mut entries = Vec::with_capacity(children.len());
        for (_, is_folder, name) in &children {
            let path = path_of(name);
            if *is_folder {
                entries.push(ListEntry::Folder {
                    path,
                    name: name.clone(),
                });
                continue;
            }
            if is_base(name) {
                entries.push(ListEntry::Base {
                    path,
                    name: name.clone(),
                });
                continue;
            }
            if is_sheet(name) {
                entries.push(ListEntry::Sheet {
                    path,
                    name: name.clone(),
                });
                continue;
            }
            if is_canvas(name) {
                entries.push(ListEntry::Canvas {
                    path,
                    name: name.clone(),
                });
                continue;
            }
            if !is_markdown(name) {
                entries.push(ListEntry::File {
                    file_kind: classify_name(&path),
                    path,
                    name: name.clone(),
                });
                continue;
            }
            let (note, file) = match load_note(&directory, name.as_ref()) {
                Ok(loaded) => loaded,
                // Removed meanwhile, not UTF-8, or not a regular file: skip it.
                Err(VaultError::NotRegularFile) => continue,
                Err(VaultError::Io(error))
                    if matches!(
                        error.kind(),
                        io::ErrorKind::NotFound | io::ErrorKind::InvalidData
                    ) =>
                {
                    continue;
                }
                Err(error) => return Err(error),
            };
            let meta = parse_note(&path, note.source()).meta;
            entries.push(ListEntry::Note {
                size: file.metadata()?.len(),
                revision: note.revision().to_string(),
                path,
                name: name.clone(),
                title: meta.title,
                updated: meta.updated,
                archived: meta.archived,
            });
        }
        let next_cursor = more
            .then(|| children.last().map(|(sort, _, _)| sort.clone()))
            .flatten();
        Ok(ListPage {
            folder: folder.to_owned(),
            entries,
            next_cursor,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn lists_direct_children_in_pages_without_touching_the_vault() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("Research/Deep")).unwrap();
        fs::create_dir(root.path().join(".obsidian")).unwrap();
        fs::create_dir(root.path().join("Archive")).unwrap();
        fs::write(root.path().join("Research/a.md"), "# Alpha\n\nText.\n").unwrap();
        fs::write(
            root.path().join("Research/b.MD"),
            "---\nupdated: 2026-11-30\nstatus: archived\n---\nNo heading.\n",
        )
        .unwrap();
        fs::write(root.path().join("Research/c.txt"), "skip").unwrap();
        // Other files are listed too, after the notes (see the test below).
        fs::write(root.path().join("Research/.hidden.md"), "skip").unwrap();
        fs::write(root.path().join("Research/Deep/d.md"), "deep").unwrap();
        fs::write(root.path().join("top.md"), "Résumé\n").unwrap();
        let vault = Vault::open(root.path()).unwrap();

        let page = vault.list_notes("", ListKind::All, None, 10).unwrap();
        let paths: Vec<_> = page
            .entries
            .iter()
            .map(|entry| match entry {
                ListEntry::Folder { path, .. }
                | ListEntry::Note { path, .. }
                | ListEntry::Base { path, .. }
                | ListEntry::Sheet { path, .. }
                | ListEntry::Canvas { path, .. }
                | ListEntry::File { path, .. } => path.as_str(),
            })
            .collect();
        assert_eq!(paths, ["Archive", "Research", "top.md"]);

        let first = vault
            .list_notes("Research/", ListKind::All, None, 2)
            .unwrap();
        assert_eq!(first.folder, "Research");
        assert_eq!(first.entries.len(), 2);
        let cursor = first.next_cursor.clone().expect("a second page");
        // A note added before the cursor does not shift the next page.
        fs::write(root.path().join("Research/0.md"), "zero").unwrap();
        let second = vault
            .list_notes("Research", ListKind::All, Some(&cursor), 2)
            .unwrap();
        assert!(second.next_cursor.is_none());
        match &second.entries[..] {
            [
                ListEntry::Note {
                    path,
                    title,
                    updated,
                    archived,
                    revision,
                    size,
                    ..
                },
                ListEntry::File {
                    path: file_path,
                    file_kind,
                    ..
                },
            ] => {
                assert_eq!(path, "Research/b.MD");
                assert_eq!(title, "b");
                assert_eq!(updated.as_deref(), Some("2026-11-30"));
                assert!(*archived);
                assert_eq!(revision.len(), 64);
                assert_eq!(*size, 57);
                assert_eq!(file_path, "Research/c.txt");
                assert_eq!(
                    *file_kind,
                    FileKind::Text {
                        language: "plain".to_owned(),
                    }
                );
            }
            other => panic!("unexpected page {other:?}"),
        }
        let notes = vault
            .list_notes("Research", ListKind::Notes, None, 10)
            .unwrap();
        assert_eq!(notes.entries.len(), 3);
        let folders = vault
            .list_notes("Research", ListKind::Folders, None, 10)
            .unwrap();
        assert_eq!(folders.entries.len(), 1);
        fs::write(
            root.path().join("Research/tagged.md"),
            "Has #Lab and #safety\n",
        )
        .unwrap();
        let tagged = vault
            .list_notes_tagged(
                "Research",
                ListKind::All,
                &["#lab", "Safety"],
                TagMatch::Exact,
                None,
                10,
            )
            .unwrap();
        let names: Vec<_> = tagged
            .entries
            .iter()
            .map(|entry| match entry {
                ListEntry::Folder { name, .. }
                | ListEntry::Note { name, .. }
                | ListEntry::Base { name, .. }
                | ListEntry::Sheet { name, .. }
                | ListEntry::Canvas { name, .. }
                | ListEntry::File { name, .. } => name.as_str(),
            })
            .collect();
        assert_eq!(names, ["Deep", "tagged.md"]);
        assert!(matches!(
            vault.list_notes("../x", ListKind::All, None, 10),
            Err(VaultError::InvalidNotePath)
        ));
        assert!(matches!(
            vault.list_notes("", ListKind::All, Some("bogus"), 10),
            Err(VaultError::InvalidCursor)
        ));
    }

    #[test]
    fn lists_other_files_with_their_kinds_by_name() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("photo.PNG"), [0x89, b'P', b'N', b'G']).unwrap();
        fs::write(root.path().join("data.json"), "{}").unwrap();
        fs::write(root.path().join("report.docx"), [0x00, 0xFF]).unwrap();
        fs::write(root.path().join("a.md"), "# A\n").unwrap();
        fs::write(root.path().join(".secret.pdf"), "hidden").unwrap();
        let vault = Vault::open(root.path()).unwrap();

        let page = vault.list_notes("", ListKind::All, None, 10).unwrap();
        let files: Vec<_> = page
            .entries
            .iter()
            .map(|entry| match entry {
                ListEntry::File {
                    name, file_kind, ..
                } => (name.as_str(), file_kind.clone()),
                ListEntry::Note { name, .. } => (name.as_str(), FileKind::Note),
                other => panic!("unexpected entry {other:?}"),
            })
            .collect();
        assert_eq!(
            files,
            [
                ("a.md", FileKind::Note),
                (
                    "data.json",
                    FileKind::Text {
                        language: "json".to_owned(),
                    }
                ),
                (
                    "photo.PNG",
                    FileKind::Image {
                        mime: "image/png".to_owned(),
                    }
                ),
                (
                    "report.docx",
                    FileKind::Other {
                        mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                            .to_owned(),
                    }
                ),
            ]
        );
        // Notes-only listings and the quick switcher keep the old set.
        let notes = vault.list_notes("", ListKind::Notes, None, 10).unwrap();
        assert_eq!(notes.entries.len(), 1);
        assert_eq!(vault.list_paths().unwrap(), ["a.md"]);
    }
}
