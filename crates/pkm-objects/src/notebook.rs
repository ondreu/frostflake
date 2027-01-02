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

/// Where templates are, those of the kinds of files too.
const TEMPLATES: &str = "Templates/";

/// A canvas, a drawing, a table or an artifact.
fn is_kind_file(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    [
        ".canvas",
        ".csv",
        ".tsv",
        ".excalidraw",
        ".excalidraw.md",
        ".artifact.html",
    ]
    .iter()
    .any(|ending| name.ends_with(ending))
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
        } = serde_json::from_str(std::str::from_utf8(bytes).map_err(serde::de::Error::custom)?)?;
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
        // The template of a kind of file lies with the templates of the types.
        if path.strip_prefix(TEMPLATES) == Some(name) && is_kind_file(name) {
            return path.to_owned();
        }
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

/// The plain File object of a file anywhere in the vault: the name it would
/// like to have, and its text, the same on every device. `None` for a path a
/// link cannot hold.
pub fn object_of_file(file: &str) -> Option<(String, String)> {
    if file.contains(['\\', '[', ']', '|', '#', '\r', '\n']) {
        return None;
    }
    let name = file.rsplit('/').next().filter(|name| !name.is_empty())?;
    let path = NotebookKind::Objects.file_path(&format!("{name}.md"), Some("Files"));
    let link = serde_json::Value::String(format!("[[{file}]]"));
    Some((path, format!("---\ntype: File\nfile: {link}\n---\n")))
}

/// Whether a note is the File object of the attachment.
pub fn is_object_of(source: &str, attachment: &str) -> bool {
    let fields = crate::frontmatter_block(source)
        .and_then(|(_, _, inner)| yaml_rust2::YamlLoader::load_from_str(inner).ok())
        .and_then(|documents| documents.into_iter().next());
    fields.is_some_and(|fields| {
        fields["type"].as_str() == Some("File")
            && fields["file"].as_str() == Some(&format!("[[{attachment}]]"))
    })
}

/// The File object of an attachment as the type's template has it: its presets
/// and its text. Whatever is wrong with the template, the file gets its object.
pub fn file_object(
    attachment: &str,
    template: crate::ObjectTemplate<'_>,
    now: crate::LocalTime,
) -> Option<(String, String)> {
    let (path, plain) = file_wrapper(attachment)?;
    let name = attachment.rsplit('/').next()?;
    let link = std::collections::BTreeMap::from([("file".to_owned(), format!("[[{attachment}]]"))]);
    let written = crate::frontmatter_block(template.source)
        .map_or(template.source, |(_, end, _)| &template.source[end..])
        .trim();
    // A heading alone would only repeat the file's name.
    let bare = matches!(written, "" | "# {{title}}");
    let made = crate::plan_object(template, name, now, &link)
        .ok()
        .map(|mut object| {
            if bare && let Some((_, end, _)) = crate::frontmatter_block(&object.source) {
                object.source.truncate(end);
            }
            object.source
        })
        .filter(|source| is_object_of(source, attachment));
    Some((path, made.unwrap_or(plain)))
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
    let Some(block) = pkm_syntax::front::block(source) else {
        let start = source.len() - source.trim_start_matches('\u{feff}').len();
        let (mark, text) = source.split_at(start);
        return format!("{mark}---\ntype: Daily\n---\n{text}");
    };
    let typed = pkm_syntax::front::entries(source, block.body.clone())
        .into_iter()
        .filter_map(|entry| entry.key)
        .any(|key| source[key].trim().trim_matches(['"', '\'']) == "type");
    if typed {
        return source.to_owned();
    }
    let (open, rest) = source.split_at(block.body.start);
    let end = if open.ends_with("\r\n") { "\r\n" } else { "\n" };
    format!("{open}type: Daily{end}{rest}")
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
            // The properties end at `...` too, and a line that opens none is a rule.
            (
                "---\na: 1\n...\ntype: x\n",
                "---\ntype: Daily\na: 1\n...\ntype: x\n",
            ),
            ("---\n\nText\n", "---\ntype: Daily\n---\n---\n\nText\n"),
            (
                "---\n\"type\": Journal\n---\n",
                "---\n\"type\": Journal\n---\n",
            ),
            (
                "---\na: |\n  x\ntypes: 1\n---\n",
                "---\ntype: Daily\na: |\n  x\ntypes: 1\n---\n",
            ),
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

    #[test]
    fn templates_of_files_stay_with_the_templates() {
        let place = |path| NotebookKind::Objects.file_path(path, None);
        for path in [
            "Templates/Canvas.canvas",
            "Templates/Table.csv",
            "Templates/Drawing.excalidraw.md",
        ] {
            assert_eq!(place(path), path);
        }
        assert_eq!(place("Templates/Plans/Map.canvas"), "Canvases/Map.canvas");
        assert_eq!(place("Templates/photo.png"), "Attachments/photo.png");
    }

    #[test]
    fn a_file_object_has_what_its_template_gives() {
        let set = crate::object_notebook_types();
        let kind = set.get("File").unwrap();
        let now = crate::LocalTime {
            year: 2026,
            month: 3,
            day: 7,
            hour: 9,
            minute: 5,
        };
        let made = |source: &str| {
            file_object(
                "Attachments/Plan.pdf",
                crate::ObjectTemplate { kind, source },
                now,
            )
            .unwrap()
        };
        let (path, source) = made(&crate::generated_template(kind));
        assert_eq!(path, "Files/Plan.pdf.md");
        assert!(
            source.contains("file: \"[[Attachments/Plan.pdf]]\"\n"),
            "{source}"
        );
        assert!(!source.contains('#'), "no heading of its own: {source}");
        let (_, source) =
            made("---\ntype: File\nfile:\nseen: {{date}}\n---\n# {{title}}\n\n## What for\n");
        assert!(source.contains("seen: 2026-03-07\n"), "{source}");
        assert!(source.ends_with("# Plan.pdf\n\n## What for\n"), "{source}");
        // A template that would hide the file from its object is not used.
        for broken in [
            "---\ntype: File\n---\n{{nothing}}\n",
            "---\ntype: Book\n---\n",
            "",
        ] {
            let (_, source) = made(broken);
            assert!(source.starts_with("---\ntype: File\n"), "{source}");
            assert!(source.contains("[[Attachments/Plan.pdf]]"), "{source}");
        }
    }
}
