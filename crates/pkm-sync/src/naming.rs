//! Names that every device computes the same way: path identity across
//! platforms, the winner of a path collision, and conflict copy names.

use std::collections::{BTreeMap, BTreeSet};

use crate::ids::FileId;

pub use pkm_core::paths::path_key;

/// Whether sync carries a path: no part of it is hidden (starts with a
/// dot), so `.obsidian/`, `.trash/`, and `.git/` stay on each device. Every
/// replica applies the same rule, so a browser and a native device agree.
pub fn syncable(path: &str) -> bool {
    !path.is_empty()
        && path
            .split('/')
            .all(|part| !part.is_empty() && !part.starts_with('.'))
}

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

/// A name for a conflict copy, such as
/// `Note (conflict, X13, 2026-12-06 14.03).md`, or with ` 2` after the label
/// when that is taken. `label` is the device name and local time, which the
/// caller formats; characters that are not allowed in file names on some
/// platform are replaced.
pub fn conflict_copy(path: &str, label: &str, taken: &BTreeSet<String>) -> String {
    let label: String = label
        .chars()
        .map(|character| {
            if character.is_control() || r#"/\:*?"<>|"#.contains(character) {
                '_'
            } else {
                character
            }
        })
        .collect();
    let base = format!("conflict, {}", label.trim());
    std::iter::once(numbered(path, &base))
        .chain((2..).map(|number| numbered(path, &format!("{base} {number}"))))
        .find(|candidate| !taken.contains(&path_key(candidate)))
        .expect("some number is free")
}

/// The file a conflict copy belongs to, for a name that
/// [`conflict_copy`] made: `Note (conflict, X13 2026-12-06 14.03).md`
/// gives `Note.md`. `None` for other names.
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
        let taken = BTreeSet::new();
        for path in ["Notes/Valves.md", "Plan", "a.b/Photo.tar.gz", ".hidden"] {
            let copy = conflict_copy(path, "X13 2026-12-06 14.03", &taken);
            assert_eq!(conflict_origin(&copy).as_deref(), Some(path), "{copy}");
            assert_eq!(
                pkm_core::paths::conflict_note(&copy).as_deref(),
                Some(path),
                "{copy}"
            );
        }
        let mut taken = BTreeSet::new();
        // A device name with a parenthesis still names its note.
        let odd = conflict_copy("Daily/Plan.md", "X13) 2026-12-06 14.03", &BTreeSet::new());
        assert_eq!(
            conflict_origin(&odd).as_deref(),
            Some("Daily/Plan.md"),
            "{odd}"
        );
        assert_eq!(
            pkm_core::paths::conflict_note(&odd).as_deref(),
            Some("Daily/Plan.md")
        );
        taken.insert(path_key(&conflict_copy("Note.md", "X13", &taken)));
        let second = conflict_copy("Note.md", "X13", &taken);
        assert_eq!(conflict_origin(&second).as_deref(), Some("Note.md"));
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
    fn names_numbered_and_conflict_copies() {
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

        let label = "X13: work/2026-12-06 14.03";
        let first = conflict_copy("Daily/Plan.md", label, &BTreeSet::new());
        assert_eq!(
            first,
            "Daily/Plan (conflict, X13_ work_2026-12-06 14.03).md"
        );
        let taken = BTreeSet::from([path_key(&first)]);
        assert_eq!(
            conflict_copy("Daily/Plan.md", label, &taken),
            "Daily/Plan (conflict, X13_ work_2026-12-06 14.03 2).md"
        );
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
