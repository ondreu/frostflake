//! Path identity shared by every sync path (server and mesh).

use unicode_normalization::UnicodeNormalization;

/// The identity of a path on every platform: Unicode NFC and case folded,
/// so `Note.md` and `note.md`, or a precomposed and a decomposed accent,
/// are one file, as Windows, Android shared storage, and macOS treat them.
pub fn path_key(path: &str) -> String {
    path.nfc().flat_map(char::to_lowercase).nfc().collect()
}

/// The config folder inside a vault. Only files here are written by the
/// settings UI, so a host write can never reach a note or an app state file.
pub const CONFIG_FOLDER: &str = ".frostflake";

/// Whether a vault-relative path names a config file under `.frostflake/`.
/// Nested folders are allowed, but `.` and `..` components are refused.
pub fn is_config_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix(&format!("{CONFIG_FOLDER}/")) else {
        return false;
    };
    !path.contains('\\')
        && !path.contains('\0')
        && rest
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

/// Where a reviewed conflict's losing version goes: a visible folder that
/// syncs like any other, so the text stays in the vault, in backups, and
/// readable by agents. Copies there are not counted as changes to review.
pub const RESOLVED_FOLDER: &str = "Conflicts/Resolved";

/// Whether `path` is in [`RESOLVED_FOLDER`] (case and Unicode form ignored).
pub fn is_resolved(path: &str) -> bool {
    path_key(path).starts_with(&format!("{}/", path_key(RESOLVED_FOLDER)))
}

/// The file a conflict copy belongs to, read from the copy's name: server
/// sync names copies `Note (conflict, X13 2026-12-06 14.03).md` and the
/// mesh `Note (conflict 3f9edc47).md`; both give `Note.md`. `None` for
/// any other name, so an ordinary note is never taken for a copy, and for
/// copies already resolved (in [`RESOLVED_FOLDER`]).
pub fn conflict_note(path: &str) -> Option<String> {
    if is_resolved(path) {
        return None;
    }
    let (folder, name) = match path.rfind('/') {
        Some(slash) => path.split_at(slash + 1),
        None => ("", path),
    };
    let start = name.rfind(" (conflict")?;
    let inner_start = start + " (conflict".len();
    // The last `)`: a device label may hold one (`X13)`).
    let end = inner_start + name[inner_start..].rfind(')')?;
    let (stem, inner, rest) = (&name[..start], &name[inner_start..end], &name[end + 1..]);
    if stem.is_empty() || !(rest.is_empty() || rest.starts_with('.')) {
        return None;
    }
    let server = inner
        .strip_prefix(", ")
        .is_some_and(|label| !label.trim().is_empty());
    let mesh = inner.strip_prefix(' ').is_some_and(|tag| {
        tag.len() >= 8
            && tag
                .chars()
                .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
    });
    (server || mesh).then(|| format!("{folder}{stem}{rest}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conflict_copies_of_both_kinds_name_their_note() {
        for (copy, note) in [
            (
                "Daily/Plan (conflict, X13 2026-12-06 14.03).md",
                "Daily/Plan.md",
            ),
            (
                "Daily/Plan (conflict, X13 2026-12-06 14.03 2).md",
                "Daily/Plan.md",
            ),
            ("Plan (conflict 3f9edc47).md", "Plan.md"),
            ("Data/Parts (conflict 3f9edc47aa).csv", "Data/Parts.csv"),
            ("README (conflict, Phone 2026-12-06 09.00)", "README"),
            ("Plan (conflict, X13) 2026-12-06 14.03).md", "Plan.md"),
        ] {
            assert_eq!(conflict_note(copy).as_deref(), Some(note), "{copy}");
        }
        for path in [
            "Plan.md",
            "Meeting (conflict resolution).md",
            "Plan (conflict XYZ).md",
            "(conflict, X13).md",
            "Folder (conflict, X13)/Plan.md",
            "Plan (conflict, ).md",
            "Plan (conflict 3f9e).md",
            "Plan (conflict, X13) notes.md",
            "Conflicts/Resolved/Plan (conflict, X13 2026-12-06 14.03).md",
            "conflicts/resolved/Plan (conflict 3f9edc47).md",
        ] {
            assert_eq!(conflict_note(path), None, "{path}");
        }
    }
}
