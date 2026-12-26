//! Trash planning (pure): where a deleted file goes, where a trashed
//! file comes back from, and what unique names look like. One rule for
//! every host: deleting moves a note to `.trash/<its vault-relative
//! path>` (the folder Obsidian uses for "move to Obsidian trash"), never
//! overwriting — repeats get a numbered name. Restoring derives the
//! original path back out of the trash path; a taken original path gets
//! a numbered name too. Nothing here touches the file system.

use serde::{Deserialize, Serialize};

/// The vault folder deleted notes move into.
pub const TRASH_FOLDER: &str = ".trash";

/// Where a file deleted from `path` goes when `taken` (vault-relative
/// paths, folded) is already in the trash: the same relative path under
/// `.trash`, numbered (`Name (2).md`, `Name (3).md`, …) until free.
/// A name whose stem already ends in a number keeps it and gains the
/// next free counter after it (`Name (2) (2).md` when `Name (2).md` is
/// the deleted file and itself taken) — the counter is a suffix, never
/// a rewrite of the user's name.
pub fn trash_path_for(path: &str, taken: &[String]) -> String {
    free_trash_path(path, |candidate| in_list(taken, candidate))
}

/// [`trash_path_for`] for a caller that looks up what is taken itself.
pub fn free_trash_path(path: &str, taken: impl FnMut(&str) -> bool) -> String {
    numbered(&format!("{TRASH_FOLDER}/{path}"), taken)
}

fn in_list(taken: &[String], candidate: &str) -> bool {
    let key = crate::paths::path_key(candidate);
    taken.iter().any(|path| crate::paths::path_key(path) == key)
}

/// `path`, or it with the first counter that is free.
fn numbered(path: &str, mut taken: impl FnMut(&str) -> bool) -> String {
    if !taken(path) {
        return path.to_owned();
    }
    let (stem, ext) = split_extension(path);
    (2..)
        .map(|n: u32| format!("{stem} ({n}){ext}"))
        .find(|candidate| !taken(candidate))
        .unwrap_or_else(|| unreachable!("the counter always finds a free name"))
}

/// Splits a vault-relative path into its stem (folder + name without the
/// final extension) and the extension including the dot.
fn split_extension(path: &str) -> (String, String) {
    match path.rfind('.') {
        Some(dot) if dot > path.rfind('/').map(|s| s + 1).unwrap_or(0) => {
            (path[..dot].to_owned(), path[dot..].to_owned())
        }
        _ => (path.to_owned(), String::new()),
    }
}

/// The original vault path of a trashed file, derived from its trash
/// path: `.trash/Research/Note (2).md` restores to `Research/Note.md`
/// (the counter is ours, not the user's), and `.trash/Note (2) (2).md`
/// to `Note (2).md`. A counter-shaped stem on the first delete
/// (`Research/Note (2).md` deleted while free) restores to
/// `Research/Note.md` — the price of one reversible naming rule, and
/// the sidecar below removes it where we wrote the entry.
/// `None` when `trash_path` is not under `.trash/` or names nothing.
pub fn original_path_for(trash_path: &str) -> Option<String> {
    let rest = strip_trash_prefix(trash_path)?;
    if rest.is_empty() {
        return None;
    }
    Some(unstrip_counter(rest))
}

/// Whether `path` is a file inside the trash folder. `.trash/../Note.md`
/// is not: it names a file outside, which a permanent delete would remove.
pub fn is_trash_path(path: &str) -> bool {
    strip_trash_prefix(path).is_some_and(|rest| !rest.is_empty())
}

/// Whether every part of a relative path is a plain name, so that joining
/// it to a folder stays inside that folder.
pub fn stays_inside(path: &str) -> bool {
    path.split('/')
        .all(|part| !matches!(part, "" | "." | "..")
            // Windows drops these, so that `.. ` is the folder above.
            && !(cfg!(windows) && part.ends_with(['.', ' '])))
        && !path.contains('\0')
        // Separators and drives of Windows; elsewhere they are part of a name.
        && !(cfg!(windows) && path.contains(['\\', ':']))
}

fn strip_trash_prefix(path: &str) -> Option<&str> {
    let (first, rest) = path.split_once('/')?;
    if stays_inside(rest) && crate::paths::path_key(first) == crate::paths::path_key(TRASH_FOLDER) {
        Some(rest)
    } else {
        None
    }
}

/// Removes one trailing ` (n)` counter (n >= 2) a repeat delete added.
fn unstrip_counter(path: &str) -> String {
    let (stem, ext) = split_extension(path);
    if let Some(inner) = stem.strip_suffix(')')
        && let Some(open) = inner.rfind(" (")
    {
        let digits = &inner[open + 2..];
        if !digits.is_empty()
            && digits.bytes().all(|b| b.is_ascii_digit())
            && let Ok(n) = digits.parse::<u32>()
            && n >= 2
        {
            return format!("{}{}", &stem[..open], ext);
        }
    }
    path.to_owned()
}

/// The name a restore takes when the original path is taken: the
/// original stem numbered (`Note (2).md`, …) until free. `taken` holds
/// vault-relative paths (folded here), never the trashed entry itself.
pub fn restore_target_for(original: &str, taken: &[String]) -> String {
    free_restore_target(original, |candidate| in_list(taken, candidate))
}

/// [`restore_target_for`] for a caller that looks up what is taken itself.
pub fn free_restore_target(original: &str, taken: impl FnMut(&str) -> bool) -> String {
    numbered(original, taken)
}

/// One trashed file as the Trash view and the MCP list show it. The
/// sidecar (`.trash-meta/<trash rel path>.json`, written beside the
/// entry by the deleting host) carries the original path and the
/// deletion time; entries without one (Obsidian's own trash) derive
/// both from the path and the file's own modification time.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct TrashEntry {
    /// The trashed file's vault-relative path, e.g. `.trash/Research/Note.md`.
    pub trash_path: String,
    /// Where the file returns to on restore.
    pub original_path: String,
    /// The file name shown in the Trash view.
    pub name: String,
    /// The folder the file came from, or `""` for the vault root.
    pub original_folder: String,
    /// When the file was deleted, ms since the Unix epoch.
    pub deleted_at_ms: i64,
}

/// The sidecar a delete writes next to its entry. It syncs like any
/// other file under `.trash-meta/`, so another device restores to the
/// same original path and shows the same deletion time.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct TrashMeta {
    pub original_path: String,
    pub deleted_at_ms: i64,
}

/// The sidecar path for a trashed file: `.trash-meta/<rel path>.json`
/// where `<rel path>` is the entry's path below `.trash/`.
pub fn trash_meta_path(trash_path: &str) -> Option<String> {
    let rest = strip_trash_prefix(trash_path)?;
    if rest.is_empty() {
        None
    } else {
        Some(format!(".trash-meta/{rest}.json"))
    }
}

/// The trash behaviour an external vault declares in
/// `.obsidian/app.json`: `"local"` (move to `.trash`) or `"system"`
/// (the OS trash). Frostflake always uses `.trash` — for `"system"`
/// too, because a note in the OS trash is invisible to sync and to
/// every other device — so this only answers whether the vault
/// declared anything at all; the folder is the same either way.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ObsidianTrashOption {
    /// `"trashOption": "local"` — move to the vault's `.trash`.
    Local,
    /// `"trashOption": "system"` — Obsidian would use the OS trash;
    /// Frostflake still uses `.trash`.
    System,
    /// No usable declaration (missing file, invalid JSON, other value).
    Undeclared,
}

/// Reads `trashOption` from `.obsidian/app.json` text. Anything
/// unusable is [`ObsidianTrashOption::Undeclared`], never an error:
/// the trash folder is `.trash` regardless.
pub fn obsidian_trash_option(app_json: &str) -> ObsidianTrashOption {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(app_json) else {
        return ObsidianTrashOption::Undeclared;
    };
    match value.get("trashOption").and_then(|v| v.as_str()) {
        Some("local") => ObsidianTrashOption::Local,
        Some("system") => ObsidianTrashOption::System,
        _ => ObsidianTrashOption::Undeclared,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn taken(paths: &[&str]) -> Vec<String> {
        paths.iter().map(|p| p.to_string()).collect()
    }

    #[test]
    fn first_delete_keeps_the_relative_path() {
        assert_eq!(
            trash_path_for("Research/Note.md", &[]),
            ".trash/Research/Note.md"
        );
        assert_eq!(trash_path_for("Note.md", &[]), ".trash/Note.md");
        assert_eq!(trash_path_for("A/B/C.canvas", &[]), ".trash/A/B/C.canvas");
    }

    #[test]
    fn a_path_that_leaves_the_trash_is_not_in_it() {
        assert!(is_trash_path(".trash/Research/Note.md"));
        assert!(is_trash_path(".trash/a..b/..c.md"));
        for path in [
            ".trash",
            ".trash/",
            ".trash/../Notes/Plan.md",
            ".trash/../../outside.md",
            ".trash/a/../../Notes/Plan.md",
            ".trash/./Note.md",
            ".trash//etc/passwd",
            ".trash/a/",
        ] {
            assert!(!is_trash_path(path), "{path}");
            assert_eq!(original_path_for(path), None, "{path}");
            assert_eq!(trash_meta_path(path), None, "{path}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_spellings_of_the_folder_above_are_refused() {
        for path in [
            ".trash/.. /Notes/Plan.md",
            ".trash/.. ./Notes/Plan.md",
            ".trash/.../Notes/Plan.md",
            ".trash/..\\Notes\\Plan.md",
            ".trash/C:/Plan.md",
        ] {
            assert!(!is_trash_path(path), "{path}");
        }
        assert!(is_trash_path(".trash/a..b/Note (2).md"));
    }

    #[test]
    fn a_repeat_delete_is_numbered_never_overwritten() {
        let once = taken(&[".trash/Research/Note.md"]);
        assert_eq!(
            trash_path_for("Research/Note.md", &once),
            ".trash/Research/Note (2).md"
        );
        let twice = taken(&[".trash/Research/Note.md", ".trash/Research/Note (2).md"]);
        assert_eq!(
            trash_path_for("Research/Note.md", &twice),
            ".trash/Research/Note (3).md"
        );
    }

    #[test]
    fn numbered_names_compare_case_folded() {
        let t = taken(&[".TRASH/research/note.md"]);
        assert_eq!(
            trash_path_for("Research/Note.md", &t),
            ".trash/Research/Note (2).md"
        );
    }

    #[test]
    fn original_path_strips_the_counter() {
        assert_eq!(
            original_path_for(".trash/Research/Note.md").as_deref(),
            Some("Research/Note.md")
        );
        assert_eq!(
            original_path_for(".trash/Research/Note (2).md").as_deref(),
            Some("Research/Note.md")
        );
        assert_eq!(
            original_path_for(".trash/Note (2) (2).md").as_deref(),
            Some("Note (2).md")
        );
        assert_eq!(
            original_path_for(".trash/Note (1).md").as_deref(),
            Some("Note (1).md")
        );
        assert_eq!(original_path_for("Research/Note.md"), None);
        assert_eq!(original_path_for(".trash"), None);
        assert_eq!(original_path_for(".trash/"), None);
    }

    #[test]
    fn restore_target_numbers_only_when_taken() {
        assert_eq!(
            restore_target_for("Research/Note.md", &[]),
            "Research/Note.md"
        );
        let t = taken(&["Research/Note.md"]);
        assert_eq!(
            restore_target_for("Research/Note.md", &t),
            "Research/Note (2).md"
        );
        let t = taken(&["Research/Note.md", "Research/Note (2).md"]);
        assert_eq!(
            restore_target_for("Research/Note.md", &t),
            "Research/Note (3).md"
        );
    }

    #[test]
    fn meta_path_mirrors_the_relative_path() {
        assert_eq!(
            trash_meta_path(".trash/Research/Note (2).md").as_deref(),
            Some(".trash-meta/Research/Note (2).md.json")
        );
        assert_eq!(trash_meta_path("Research/Note.md"), None);
    }

    #[test]
    fn trash_option_reads_the_obsidian_declaration() {
        assert_eq!(
            obsidian_trash_option(r#"{"trashOption":"local"}"#),
            ObsidianTrashOption::Local
        );
        assert_eq!(
            obsidian_trash_option(r#"{"trashOption":"system"}"#),
            ObsidianTrashOption::System
        );
        assert_eq!(
            obsidian_trash_option(r#"{"trashOption":"none"}"#),
            ObsidianTrashOption::Undeclared
        );
        assert_eq!(
            obsidian_trash_option(r#"{}"#),
            ObsidianTrashOption::Undeclared
        );
        assert_eq!(
            obsidian_trash_option("{oops"),
            ObsidianTrashOption::Undeclared
        );
    }
}
