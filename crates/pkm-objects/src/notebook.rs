use serde::{Deserialize, Serialize};

pub const NOTEBOOK_PATH: &str = ".frostflake/notebook.json";
pub const OBJECT_NOTEBOOK_MARKER: &str = "{\"version\":1,\"kind\":\"objects\"}\n";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NotebookKind {
    #[default]
    Folders,
    Objects,
}

impl NotebookKind {
    /// An absent marker identifies a folder notebook. A present marker must
    /// be valid, so a damaged object notebook cannot silently change kind.
    pub fn from_marker(marker: Option<&[u8]>) -> Result<Self, serde_json::Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Marker {
            version: u32,
            kind: MarkerKind,
        }

        #[derive(Deserialize)]
        #[serde(rename_all = "snake_case")]
        enum MarkerKind {
            Objects,
        }

        let Some(bytes) = marker else {
            return Ok(Self::Folders);
        };
        let Marker {
            version,
            kind: MarkerKind::Objects,
        } = serde_json::from_slice(bytes)?;
        if version != 1 {
            return Err(serde::de::Error::custom(
                "unsupported notebook marker version",
            ));
        }
        Ok(Self::Objects)
    }

    /// The placement of a new file, using its vault-relative legacy path
    /// for folder notebooks and the declared type plural for typed notes.
    pub fn file_path(self, path: &str, plural: Option<&str>) -> String {
        if self == Self::Folders {
            return path.to_owned();
        }
        let name = path.rsplit('/').next().unwrap_or(path);
        let lower = name.to_ascii_lowercase();
        let folder = if lower.ends_with(".excalidraw.md") || lower.ends_with(".excalidraw") {
            "Drawings"
        } else if lower.ends_with(".artifact.html") {
            "Artifacts"
        } else {
            match lower.rsplit_once('.').map(|(_, ext)| ext) {
                Some("md") => plural.unwrap_or("Notes"),
                Some("csv" | "tsv") => "Tables",
                Some("canvas") => "Canvases",
                Some("base") => "Views",
                _ => "Attachments",
            }
        };
        format!("{folder}/{name}")
    }

    pub fn type_base(self, object_type: &crate::ObjectType) -> String {
        match self {
            Self::Folders => crate::derived_base(object_type),
            Self::Objects => self.file_path(&format!("{}.base", object_type.plural), None),
        }
    }
}

/// Plans the note for a File object's attachment.
pub fn file_wrapper(attachment: &str) -> Option<(String, String)> {
    let name = attachment.strip_prefix("Attachments/")?;
    if name.is_empty() || name.contains(['/', '\\', '[', ']', '|', '#', '\r', '\n']) {
        return None;
    }
    let path = NotebookKind::Objects.file_path(&format!("{name}.md"), Some("Files"));
    let link = serde_json::Value::String(format!("[[{attachment}]]"));
    Some((path, format!("---\ntype: File\nfile: {link}\n---\n")))
}

/// The same Inbox fields for native and browser quick capture.
pub fn object_capture(source: &str) -> String {
    if let Some((head, body)) = source.split_once("\ninbox:")
        && let Some((origin, rest)) = body.split_once('\n')
    {
        return format!(
            "{head}\ntype: Inbox item\nprocessed: false\nprocessed_to:\nsource:{origin}\n{rest}"
        );
    }
    source.to_owned()
}

/// A new day's note as an object of the type Daily, which gives it the dates
/// the app keeps. A template that names a type of its own keeps it.
pub fn object_daily(source: &str) -> String {
    let (mark, text) = match source.strip_prefix('\u{feff}') {
        Some(text) => ("\u{feff}", text),
        None => ("", source),
    };
    let Some((fence, rest)) = text
        .split_once('\n')
        .filter(|(fence, _)| fence.trim_end() == "---")
    else {
        return format!("{mark}---\ntype: Daily\n---\n{text}");
    };
    let typed = rest
        .lines()
        .take_while(|line| line.trim_end() != "---")
        .any(|line| line.starts_with("type:"));
    if typed {
        return source.to_owned();
    }
    let end = if fence.ends_with('\r') { "\r\n" } else { "\n" };
    format!("{mark}{fence}\ntype: Daily{end}{rest}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_day_is_a_daily() {
        for (source, wanted) in [
            ("", "---\ntype: Daily\n---\n"),
            ("# Day\n", "---\ntype: Daily\n---\n# Day\n"),
            (
                "---\ndate: 2026-03-04\n---\ntype: x\n",
                "---\ntype: Daily\ndate: 2026-03-04\n---\ntype: x\n",
            ),
            (
                "\u{feff}---\r\na: 1\r\n---\r\n",
                "\u{feff}---\r\ntype: Daily\r\na: 1\r\n---\r\n",
            ),
            ("---\ntype: Journal\n---\n", "---\ntype: Journal\n---\n"),
        ] {
            assert_eq!(object_daily(source), wanted);
        }
    }

    #[test]
    fn notebook_marker_and_placement() {
        assert_eq!(
            NotebookKind::from_marker(None).unwrap(),
            NotebookKind::Folders
        );
        assert_eq!(
            NotebookKind::from_marker(Some(OBJECT_NOTEBOOK_MARKER.as_bytes())).unwrap(),
            NotebookKind::Objects
        );
        assert!(NotebookKind::from_marker(Some(br#"{"version":2,"kind":"objects"}"#)).is_err());

        for (name, folder) in [
            ("note.MD", "People"),
            ("table.csv", "Tables"),
            ("table.tsv", "Tables"),
            ("sketch.excalidraw.md", "Drawings"),
            ("sketch.EXCALIDRAW", "Drawings"),
            ("map.canvas", "Canvases"),
            ("view.base", "Views"),
            ("game.artifact.html", "Artifacts"),
            ("page.html", "Attachments"),
            ("book.pdf", "Attachments"),
            ("LICENSE", "Attachments"),
        ] {
            let path = format!("Existing/{name}");
            assert_eq!(
                NotebookKind::Objects.file_path(&path, Some("People")),
                format!("{folder}/{name}")
            );
            assert_eq!(NotebookKind::Folders.file_path(&path, Some("People")), path);
        }
    }
}
