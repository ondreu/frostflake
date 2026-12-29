//! The hidden note that holds the properties of a file whose own format has
//! no place for them: `Plans/.Map.canvas.properties.md` for
//! `Plans/Map.canvas`. Its place always follows from the file's, in the Trash
//! too, so nothing else has to say which file it belongs to. The browser has
//! the same rule in `companion.ts`.

const ENDING: &str = ".properties.md";
/// A drawing kept as a note (`.excalidraw.md`) has its own frontmatter.
const KINDS: &[&str] = &["canvas", "csv", "excalidraw"];

fn split(path: &str) -> (&str, &str) {
    path.rsplit_once('/').unwrap_or(("", path))
}

/// Where the properties of the file at `path` are; None for a file that keeps
/// its own, or has none.
pub fn companion_path(path: &str) -> Option<String> {
    let (folder, name) = split(path);
    let (stem, kind) = name.rsplit_once('.')?;
    if stem.is_empty()
        || name.starts_with('.')
        || !KINDS.iter().any(|known| kind.eq_ignore_ascii_case(known))
    {
        return None;
    }
    let slash = if folder.is_empty() { "" } else { "/" };
    Some(format!("{folder}{slash}.{name}{ENDING}"))
}

/// The file whose properties the note at `path` holds.
pub fn companion_owner(path: &str) -> Option<String> {
    let (folder, name) = split(path);
    let owner = name.strip_prefix('.')?.strip_suffix(ENDING)?;
    let slash = if folder.is_empty() { "" } else { "/" };
    let owner = format!("{folder}{slash}{owner}");
    companion_path(&owner).is_some().then_some(owner)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_companion_and_its_file_name_each_other() {
        for (file, companion) in [
            ("Map.canvas", ".Map.canvas.properties.md"),
            ("A/B/Parts.CSV", "A/B/.Parts.CSV.properties.md"),
            (
                ".trash/A/Pump (2).excalidraw",
                ".trash/A/.Pump (2).excalidraw.properties.md",
            ),
        ] {
            assert_eq!(companion_path(file).as_deref(), Some(companion));
            assert_eq!(companion_owner(companion).as_deref(), Some(file));
        }
        for path in [
            "Note.md",
            "Pump.excalidraw.md",
            "All.base",
            "photo.png",
            ".canvas",
            ".Map.canvas",
            ".Map.canvas.properties.md",
        ] {
            assert_eq!(companion_path(path), None, "{path}");
        }
        for path in [
            ".secret.md",
            ".Note.md.properties.md",
            "Map.canvas.properties.md",
            "..canvas.properties.md",
            ".properties.md",
        ] {
            assert_eq!(companion_owner(path), None, "{path}");
        }
    }
}
