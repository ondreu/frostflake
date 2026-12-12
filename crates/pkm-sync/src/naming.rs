//! Names that every device computes the same way: path identity across
//! platforms and the winner of a path collision. Conflict copies are no
//! longer written (pending-conflict records replaced them in step 2); the
//! reader for names older sync versions wrote stays so legacy copies in a
//! vault still name their note.

use std::collections::{BTreeMap, BTreeSet};

use crate::ids::FileId;

pub use crate::excludes::syncable;
pub use pkm_core::paths::path_key;

/// `Folder/Name (n).ext` for `Folder/Name.ext`.
fn numbered(path: &str, suffix: &str) -> String {
    let (folder, name) = match path.rfind('/') {
        Some(slash) => path.split_at(slash + 1),
        None => ("", path),
    };
    let (stem, extension) = match name.rfind('.') {
        Some(dot) if dot > 0 => name.split_at(dot),
        _ => (name, ""),
    };
    format!("{folder}{stem} ({suffix}){extension}")
}

/// The first `Name (n).ext`, from n = 2, whose key is not taken.
pub fn free_numbered(path: &str, taken: &BTreeSet<String>) -> String {
    (2..)
        .map(|number| numbered(path, &number.to_string()))
        .find(|candidate| !taken.contains(&path_key(candidate)))
        .expect("some number is free")
}

/// The file a legacy conflict copy belongs to:
/// `Note (conflict, X13 2026-12-06 14.03).md` gives `Note.md`.
/// `None` for other names.
pub fn conflict_origin(path: &str) -> Option<String> {
    let (folder, name) = match path.rfind('/') {
        Some(slash) => path.split_at(slash + 1),
        None => ("", path),
    };
    let start = name.rfind(" (conflict, ")?;
    // The last `)`: a device label may hold one (`X13)`).
    let end = start + name[start..].rfind(')')?;
    let (stem, rest) = (&name[..start], &name[end + 1..]);
    if stem.is_empty() || !(rest.is_empty() || rest.starts_with('.')) {
        return None;
    }
    Some(format!("{folder}{stem}{rest}"))
}

/// A live file as the change feed describes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Placed {
    pub file: FileId,
    pub path: String,
    /// The sequence of the file's first version.
    pub created: u64,
}

/// Where every live file goes when some claim the same path: the file
/// created first keeps it, and the others get the first free
/// `Name (n).ext`, in creation order. Every device computes the same
/// result. Returns only the files that move.
pub fn resolve_collisions(files: &[Placed]) -> BTreeMap<FileId, String> {
    let mut order: Vec<&Placed> = files.iter().collect();
    order.sort_by_key(|placed| (placed.created, placed.file));
    let mut taken: BTreeSet<String> = BTreeSet::new();
    let mut claimed: BTreeSet<String> = BTreeSet::new();
    let mut losers = Vec::new();
    for placed in &order {
        if claimed.insert(path_key(&placed.path)) {
            taken.insert(path_key(&placed.path));
        } else {
            losers.push(*placed);
        }
    }
    let mut moved = BTreeMap::new();
    for placed in losers {
        let name = free_numbered(&placed.path, &taken);
        taken.insert(path_key(&name));
        moved.insert(placed.file, name);
    }
    moved
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_conflict_copy_names_its_origin() {
        // Legacy names older sync versions wrote; no new copies are made.
        for (copy, path) in [
            (
                "Notes/Valves (conflict, X13 2026-12-06 14.03).md",
                "Notes/Valves.md",
            ),
            ("Plan (conflict, X13 2026-12-06 14.03)", "Plan"),
            (
                "a.b/Photo.tar (conflict, X13 2026-12-06 14.03).gz",
                "a.b/Photo.tar.gz",
            ),
            (".hidden (conflict, X13 2026-12-06 14.03)", ".hidden"),
            // A device name with a parenthesis still names its note.
            (
                "Daily/Plan (conflict, X13) 2026-12-06 14.03).md",
                "Daily/Plan.md",
            ),
        ] {
            assert_eq!(conflict_origin(copy).as_deref(), Some(path), "{copy}");
            assert_eq!(
                pkm_core::paths::conflict_note(copy).as_deref(),
                Some(path),
                "{copy}"
            );
        }
        for path in [
            "Note.md",
            "Note (2).md",
            "Folder (conflict, x)/Note.md",
            "(conflict, x).md",
        ] {
            assert_eq!(conflict_origin(path), None, "{path}");
        }
    }

    use super::*;

    fn file(byte: u8) -> FileId {
        FileId::from_bytes([byte; 16])
    }

    #[test]
    fn keys_fold_case_and_normalization() {
        assert_eq!(
            path_key("Notes/Résumé.md"),
            path_key("notes/re\u{301}sume\u{301}.MD")
        );
        assert_ne!(path_key("Notes/Resume.md"), path_key("Notes/Résumé.md"));
    }

    #[test]
    fn names_are_numbered_for_free_slots() {
        let taken: BTreeSet<_> = ["Daily/2026-12-06.md", "daily/2026-12-06 (2).md"]
            .iter()
            .map(|path| path_key(path))
            .collect();
        assert_eq!(
            free_numbered("Daily/2026-12-06.md", &taken),
            "Daily/2026-12-06 (3).md"
        );
        assert_eq!(free_numbered("README", &taken), "README (2)");
        assert_eq!(free_numbered(".hidden", &taken), ".hidden (2)");
        assert_eq!(free_numbered("v1.2/notes.md", &taken), "v1.2/notes (2).md");


    }

    #[test]
    fn collisions_resolve_the_same_way_in_any_order() {
        let files = vec![
            Placed {
                file: file(3),
                path: "Daily/2026-12-06.md".into(),
                created: 9,
            },
            Placed {
                file: file(1),
                path: "daily/2026-12-06.md".into(),
                created: 4,
            },
            Placed {
                file: file(2),
                path: "Daily/2026-12-06 (2).md".into(),
                created: 7,
            },
            Placed {
                file: file(4),
                path: "Daily/2026-12-07.md".into(),
                created: 1,
            },
        ];
        let expected = BTreeMap::from([(file(3), "Daily/2026-12-06 (3).md".to_owned())]);
        assert_eq!(resolve_collisions(&files), expected);
        let mut reversed = files.clone();
        reversed.reverse();
        assert_eq!(resolve_collisions(&reversed), expected);
        assert!(resolve_collisions(&files[1..]).is_empty());
    }
}
