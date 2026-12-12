//! How the apps open a vault file. Desktop, MCP and the web share this
//! classification, so the same bytes open the same way everywhere.

/// How the apps open a vault file.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FileKind {
    /// A Markdown note (`.md`, including `.excalidraw.md`).
    Note,
    /// A base (`.base`).
    Base,
    /// A table (`.csv`, `.tsv`).
    Sheet,
    /// A canvas (`.canvas`).
    Canvas,
    /// An image, with its MIME type.
    Image { mime: String },
    /// Text in a language; the hint is a short name such as `json` or `plain`.
    Text { language: String },
    /// A PDF document.
    Pdf,
    /// Audio or video, with its MIME type.
    Media { mime: String },
    /// Anything else, including office files and unknown types.
    Other { mime: String },
}

/// The number of leading bytes [`classify`] looks at.
pub const SNIFF_LEN: usize = 512;

const OCTET_STREAM: &str = "application/octet-stream";

/// Classifies a file by its path alone: the extension, case-insensitively.
///
/// A missing or unknown extension is `Other { application/octet-stream }`:
/// without the bytes nothing says the file is text. Listings use this; opening
/// a file uses [`classify`], which reads the head.
pub fn classify_name(path: &str) -> FileKind {
    extension(path)
        .and_then(|ext| kind_of_extension(&ext))
        .unwrap_or_else(|| other(OCTET_STREAM))
}

/// Classifies a file from its path and its first bytes (`head`; at most
/// [`SNIFF_LEN`] of them are used).
///
/// The rules, in order:
///
/// 1. Magic bytes in `head` decide when they match a known format. They win
///    over the extension, even when the two disagree (a PNG named `.jpg` is
///    an image of type `image/png`). The one exception: a generic ZIP whose
///    head does not tell an office format apart keeps the extension's MIME
///    when that extension names an office or archive type.
/// 2. Without a magic match, the extension decides. A text, note, table,
///    canvas or base file whose head contains a NUL byte is
///    `Other { application/octet-stream }`. Images, PDFs and media stay as
///    their extension says, even when the bytes are not what it claims: the
///    viewer reports the broken file.
/// 3. With no extension, or an unknown one, the head decides. An SVG
///    document (after an optional BOM, whitespace, XML declaration, comments
///    and doctype, its root is `<svg`) is `Image { image/svg+xml }`. A head
///    that is empty or valid UTF-8 without NUL is `Text { plain }`; any other
///    head is `Other { application/octet-stream }`.
///
/// A head that ends inside a multi-byte UTF-8 sequence still counts as text
/// when it is a full [`SNIFF_LEN`] bytes long.
pub fn classify(path: &str, head: &[u8]) -> FileKind {
    let head = &head[..head.len().min(SNIFF_LEN)];
    let by_name = extension(path).and_then(|ext| kind_of_extension(&ext));
    match sniff(head) {
        Some(Magic::Kind(kind)) => kind,
        Some(Magic::GenericZip) => match by_name {
            Some(kind @ FileKind::Other { .. }) => kind,
            _ => other("application/zip"),
        },
        None => match by_name {
            Some(kind) if is_textual(&kind) && head.contains(&0) => other(OCTET_STREAM),
            Some(kind) => kind,
            None => unnamed(head),
        },
    }
}

/// What the magic bytes of a head say.
enum Magic {
    Kind(FileKind),
    /// A ZIP archive whose entries do not reveal a document format.
    GenericZip,
}

fn image(mime: &str) -> FileKind {
    FileKind::Image {
        mime: mime.to_owned(),
    }
}

fn media(mime: &str) -> FileKind {
    FileKind::Media {
        mime: mime.to_owned(),
    }
}

fn other(mime: &str) -> FileKind {
    FileKind::Other {
        mime: mime.to_owned(),
    }
}

fn text(language: &str) -> FileKind {
    FileKind::Text {
        language: language.to_owned(),
    }
}

/// The lowercase extension of the last path segment. A leading dot
/// (`.gitignore`) or a trailing one does not start an extension.
fn extension(path: &str) -> Option<String> {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let (stem, ext) = name.rsplit_once('.')?;
    if stem.is_empty() || ext.is_empty() {
        return None;
    }
    Some(ext.to_ascii_lowercase())
}

/// The kind an extension (lowercase) names, or `None` when the table has no
/// entry for it.
fn kind_of_extension(ext: &str) -> Option<FileKind> {
    Some(match ext {
        "md" => FileKind::Note,
        "base" => FileKind::Base,
        "csv" | "tsv" => FileKind::Sheet,
        "canvas" => FileKind::Canvas,
        "png" => image("image/png"),
        "jpg" | "jpeg" | "jfif" => image("image/jpeg"),
        "gif" => image("image/gif"),
        "webp" => image("image/webp"),
        "avif" => image("image/avif"),
        "bmp" => image("image/bmp"),
        "ico" => image("image/x-icon"),
        "tif" | "tiff" => image("image/tiff"),
        "heic" => image("image/heic"),
        "heif" => image("image/heif"),
        "svg" => image("image/svg+xml"),
        "pdf" => FileKind::Pdf,
        "mp3" => media("audio/mpeg"),
        "wav" => media("audio/wav"),
        "ogg" | "oga" | "opus" => media("audio/ogg"),
        "flac" => media("audio/flac"),
        "m4a" => media("audio/mp4"),
        "aac" => media("audio/aac"),
        "mp4" | "m4v" => media("video/mp4"),
        "webm" => media("video/webm"),
        "mov" => media("video/quicktime"),
        "mkv" => media("video/x-matroska"),
        "ogv" => media("video/ogg"),
        // A plain Excalidraw drawing is JSON text; `.excalidraw.md` is a note.
        "json" | "jsonc" | "excalidraw" => text("json"),
        "yaml" | "yml" => text("yaml"),
        "toml" => text("toml"),
        "xml" => text("xml"),
        "js" | "mjs" | "cjs" | "jsx" => text("javascript"),
        "ts" | "mts" | "cts" | "tsx" => text("typescript"),
        "py" => text("python"),
        "rs" => text("rust"),
        "sh" | "bash" | "zsh" => text("shell"),
        "ps1" => text("powershell"),
        "bat" | "cmd" => text("batch"),
        "txt" | "text" | "env" => text("plain"),
        "log" => text("log"),
        "ini" | "cfg" | "conf" => text("ini"),
        "css" => text("css"),
        "scss" => text("scss"),
        "html" | "htm" => text("html"),
        "sql" => text("sql"),
        "c" | "h" => text("c"),
        "cpp" | "cc" | "hpp" => text("cpp"),
        "java" => text("java"),
        "kt" => text("kotlin"),
        "go" => text("go"),
        "rb" => text("ruby"),
        "php" => text("php"),
        "lua" => text("lua"),
        "swift" => text("swift"),
        "cs" => text("csharp"),
        "r" => text("r"),
        "tex" => text("latex"),
        "diff" | "patch" => text("diff"),
        "docx" => other("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        "xlsx" => other("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        "pptx" => {
            other("application/vnd.openxmlformats-officedocument.presentationml.presentation")
        }
        "odt" => other("application/vnd.oasis.opendocument.text"),
        "ods" => other("application/vnd.oasis.opendocument.spreadsheet"),
        "odp" => other("application/vnd.oasis.opendocument.presentation"),
        "doc" => other("application/msword"),
        "xls" => other("application/vnd.ms-excel"),
        "ppt" => other("application/vnd.ms-powerpoint"),
        "rtf" => other("application/rtf"),
        "epub" => other("application/epub+zip"),
        "zip" => other("application/zip"),
        "7z" => other("application/x-7z-compressed"),
        "gz" => other("application/gzip"),
        "tar" => other("application/x-tar"),
        _ => return None,
    })
}

/// Whether a file is text a three-way merge may combine: valid UTF-8
/// without NUL (a head cut inside its last character still counts when it
/// fills [`SNIFF_LEN`]) classified by this crate as a note, base, sheet,
/// canvas, or text file. Magic bytes win over the extension, exactly as in
/// [`classify`], so valid-UTF-8 toy bytes in a `.png` are binary here just
/// as a NUL in a `.md` is, and an SVG (image magic) is binary even though
/// its bytes are text. Sync uses this one rule for both what may merge and
/// what a pending-conflict record calls `binary`.
pub fn is_binary_content(path: &str, bytes: &[u8]) -> bool {
    !is_textual(&classify(path, &bytes[..bytes.len().min(SNIFF_LEN)]))
}

/// The kind of a file with no extension in the table, from its head alone.
fn unnamed(head: &[u8]) -> FileKind {
    if is_svg(head) {
        image("image/svg+xml")
    } else if head.is_empty() || is_text(head) {
        text("plain")
    } else {
        other(OCTET_STREAM)
    }
}

fn is_textual(kind: &FileKind) -> bool {
    matches!(
        kind,
        FileKind::Note
            | FileKind::Base
            | FileKind::Sheet
            | FileKind::Canvas
            | FileKind::Text { .. }
    )
}

/// Valid UTF-8 without NUL. A head cut inside its last character still counts
/// when it is a full [`SNIFF_LEN`] bytes.
fn is_text(head: &[u8]) -> bool {
    if head.contains(&0) {
        return false;
    }
    match std::str::from_utf8(head) {
        Ok(_) => true,
        Err(error) => error.error_len().is_none() && head.len() == SNIFF_LEN,
    }
}

/// Whether the head is an SVG document: after a BOM, whitespace, processing
/// instructions, comments and a doctype, the root element is `<svg`.
fn is_svg(head: &[u8]) -> bool {
    if !is_text(head) {
        return false;
    }
    let valid = match std::str::from_utf8(head) {
        Ok(text) => text,
        Err(error) => std::str::from_utf8(&head[..error.valid_up_to()]).unwrap_or(""),
    };
    let mut rest = valid.strip_prefix('\u{feff}').unwrap_or(valid);
    loop {
        rest = rest.trim_start();
        if let Some(after) = rest.strip_prefix("<?") {
            match after.find("?>") {
                Some(end) => rest = &after[end + 2..],
                None => return false,
            }
        } else if let Some(after) = rest.strip_prefix("<!--") {
            match after.find("-->") {
                Some(end) => rest = &after[end + 3..],
                None => return false,
            }
        } else if rest
            .get(..9)
            .is_some_and(|start| start.eq_ignore_ascii_case("<!doctype"))
        {
            match rest.find('>') {
                Some(end) => rest = &rest[end + 1..],
                None => return false,
            }
        } else {
            break;
        }
    }
    rest.starts_with("<svg")
}

fn has_bytes(head: &[u8], needle: &[u8]) -> bool {
    head.windows(needle.len()).any(|window| window == needle)
}

/// The kind the magic bytes name, if any.
fn sniff(head: &[u8]) -> Option<Magic> {
    if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some(Magic::Kind(image("image/png")));
    }
    if head.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some(Magic::Kind(image("image/jpeg")));
    }
    if head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a") {
        return Some(Magic::Kind(image("image/gif")));
    }
    if head.len() >= 12 && &head[..4] == b"RIFF" && &head[8..12] == b"WEBP" {
        return Some(Magic::Kind(image("image/webp")));
    }
    if head.len() >= 14 && head.starts_with(b"BM") {
        return Some(Magic::Kind(image("image/bmp")));
    }
    if head.starts_with(&[0, 0, 1, 0]) {
        return Some(Magic::Kind(image("image/x-icon")));
    }
    if head.starts_with(b"II*\0") || head.starts_with(b"MM\0*") {
        return Some(Magic::Kind(image("image/tiff")));
    }
    if head.len() >= 12
        && &head[4..8] == b"ftyp"
        && let Some(kind) = iso_bmff_brand(&head[8..12])
    {
        return Some(Magic::Kind(kind));
    }
    if head.starts_with(b"%PDF-") {
        return Some(Magic::Kind(FileKind::Pdf));
    }
    if head.starts_with(b"PK\x03\x04") {
        return Some(zip(head));
    }
    None
}

/// The kind of an ISO base media file by its major brand.
fn iso_bmff_brand(brand: &[u8]) -> Option<FileKind> {
    Some(match brand {
        b"avif" | b"avis" => image("image/avif"),
        b"heic" | b"heix" | b"hevc" | b"heim" | b"heis" => image("image/heic"),
        b"mif1" | b"msf1" => image("image/heif"),
        b"mp41" | b"mp42" | b"isom" | b"M4V " => media("video/mp4"),
        b"M4A " => media("audio/mp4"),
        b"qt  " => media("video/quicktime"),
        _ => return None,
    })
}

/// A ZIP archive: an OpenDocument file when its first entry is the
/// `mimetype` member, an OOXML file when its entries name `word/`, `xl/` or
/// `ppt/`, and otherwise a generic ZIP.
fn zip(head: &[u8]) -> Magic {
    if head.len() >= 30 {
        let name_len = u16::from_le_bytes([head[26], head[27]]) as usize;
        let name_end = 30 + name_len;
        if head.len() >= name_end && &head[30..name_end] == b"mimetype" {
            let mime: String = head[name_end..]
                .iter()
                .take_while(|byte| byte.is_ascii_graphic())
                .map(|&byte| char::from(byte))
                .collect();
            if mime.starts_with("application/vnd.oasis.opendocument.") {
                return Magic::Kind(other(&mime));
            }
        }
    }
    if has_bytes(head, b"word/") {
        Magic::Kind(other(
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ))
    } else if has_bytes(head, b"xl/") {
        Magic::Kind(other(
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ))
    } else if has_bytes(head, b"ppt/") {
        Magic::Kind(other(
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        ))
    } else {
        Magic::GenericZip
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
    const JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 0, 16, b'J', b'F'];
    const PDF: &[u8] = b"%PDF-1.7\n%....";

    /// A ZIP local file header for the first entry `name`, followed by `data`.
    fn zip_head(name: &[u8], data: &[u8]) -> Vec<u8> {
        let mut head = b"PK\x03\x04".to_vec();
        head.extend_from_slice(&[0; 18]); // version through compressed size
        head.extend_from_slice(&[0; 4]); // uncompressed size
        head.extend_from_slice(&(name.len() as u16).to_le_bytes());
        head.extend_from_slice(&[0, 0]); // extra field length
        head.extend_from_slice(name);
        head.extend_from_slice(data);
        head
    }

    #[test]
    fn classify_name_gives_each_kind_by_extension() {
        assert_eq!(classify_name("a.md"), FileKind::Note);
        assert_eq!(classify_name("a.base"), FileKind::Base);
        assert_eq!(classify_name("a.csv"), FileKind::Sheet);
        assert_eq!(classify_name("a.canvas"), FileKind::Canvas);
        assert_eq!(classify_name("a.png"), image("image/png"));
        assert_eq!(classify_name("a.txt"), text("plain"));
        assert_eq!(classify_name("a.pdf"), FileKind::Pdf);
        assert_eq!(classify_name("a.mp3"), media("audio/mpeg"));
        assert_eq!(classify_name("a.7z"), other("application/x-7z-compressed"));
    }

    #[test]
    fn extensions_are_case_insensitive() {
        assert_eq!(classify_name("PHOTO.PNG"), image("image/png"));
        assert_eq!(classify_name("Notes.Md"), FileKind::Note);
        assert_eq!(classify_name("Clip.MOV"), media("video/quicktime"));
    }

    #[test]
    fn each_magic_is_recognised() {
        assert_eq!(classify("x", PNG), image("image/png"));
        assert_eq!(classify("x", JPEG), image("image/jpeg"));
        assert_eq!(classify("x", b"GIF89a....."), image("image/gif"));
        assert_eq!(classify("x", b"RIFF\0\0\0\0WEBPVP8 "), image("image/webp"));
        let mut bmp = b"BM".to_vec();
        bmp.extend_from_slice(&[0; 12]);
        assert_eq!(classify("x", &bmp), image("image/bmp"));
        assert_eq!(classify("x", &[0, 0, 1, 0, 1, 0]), image("image/x-icon"));
        assert_eq!(classify("x", b"II*\0\x08"), image("image/tiff"));
        assert_eq!(classify("x", b"MM\0*\0\x08"), image("image/tiff"));
        assert_eq!(classify("x", b"\0\0\0\x1cftypavif"), image("image/avif"));
        assert_eq!(classify("x", b"\0\0\0\x18ftypheic"), image("image/heic"));
        assert_eq!(classify("x", b"\0\0\0\x18ftypmif1"), image("image/heif"));
        assert_eq!(classify("x", b"\0\0\0\x18ftypisom"), media("video/mp4"));
        assert_eq!(classify("x", b"\0\0\0\x18ftypM4A "), media("audio/mp4"));
        assert_eq!(
            classify("x", b"\0\0\0\x14ftypqt  "),
            media("video/quicktime")
        );
        assert_eq!(classify("x", PDF), FileKind::Pdf);
    }

    #[test]
    fn zip_documents_are_told_apart_by_their_entries() {
        let docx = zip_head(b"[Content_Types].xml", b"word/document.xml");
        assert_eq!(
            classify("x", &docx),
            other("application/vnd.openxmlformats-officedocument.wordprocessingml.document")
        );
        let xlsx = zip_head(b"[Content_Types].xml", b"xl/workbook.xml");
        assert_eq!(
            classify("x", &xlsx),
            other("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        );
        let pptx = zip_head(b"[Content_Types].xml", b"ppt/presentation.xml");
        assert_eq!(
            classify("x", &pptx),
            other("application/vnd.openxmlformats-officedocument.presentationml.presentation")
        );
        assert_eq!(
            classify("x", &zip_head(b"a.txt", b"hello")),
            other("application/zip")
        );
    }

    #[test]
    fn odf_mimetype_entry_gives_its_mime() {
        let odt = zip_head(b"mimetype", b"application/vnd.oasis.opendocument.text");
        assert_eq!(
            classify("x", &odt),
            other("application/vnd.oasis.opendocument.text")
        );
        let ods = zip_head(
            b"mimetype",
            b"application/vnd.oasis.opendocument.spreadsheet",
        );
        assert_eq!(
            classify("x", &ods),
            other("application/vnd.oasis.opendocument.spreadsheet")
        );
    }

    #[test]
    fn magic_wins_over_a_wrong_extension() {
        assert_eq!(classify("photo.png", JPEG), image("image/jpeg"));
        assert_eq!(classify("photo.jpg", PNG), image("image/png"));
        assert_eq!(classify("notes.txt", PDF), FileKind::Pdf);
        assert_eq!(classify("notes.md", PNG), image("image/png"));
        let xlsx = zip_head(b"[Content_Types].xml", b"xl/workbook.xml");
        assert_eq!(
            classify("a.docx", &xlsx),
            other("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        );
        assert_eq!(
            classify("a.png", &zip_head(b"a.txt", b"")),
            other("application/zip")
        );
    }

    #[test]
    fn generic_zip_keeps_an_office_extension() {
        let generic = zip_head(b"a.bin", b"");
        assert_eq!(
            classify("report.docx", &generic),
            other("application/vnd.openxmlformats-officedocument.wordprocessingml.document")
        );
        assert_eq!(
            classify("book.epub", &generic),
            other("application/epub+zip")
        );
    }

    #[test]
    fn empty_image_stays_an_image() {
        assert_eq!(classify("a.png", &[]), image("image/png"));
        assert_eq!(
            classify("a.png", b"not really a picture"),
            image("image/png")
        );
    }

    #[test]
    fn no_extension_empty_is_plain_text() {
        assert_eq!(classify("Makefile", &[]), text("plain"));
        assert_eq!(classify_name("LICENSE"), other(OCTET_STREAM));
        assert_eq!(classify_name("tool.exe"), other(OCTET_STREAM));
    }

    #[test]
    fn no_extension_binary_is_octet_stream() {
        assert_eq!(classify("blob", &[0, 1, 2, 0xFF]), other(OCTET_STREAM));
        assert_eq!(classify("blob", &[0xFF, 0xFE, 0x41]), other(OCTET_STREAM));
    }

    #[test]
    fn no_extension_text_is_plain_text() {
        assert_eq!(
            classify("Makefile", "all:\n\techo é\n".as_bytes()),
            text("plain")
        );
    }

    #[test]
    fn unknown_extension_follows_the_content() {
        assert_eq!(classify("data.zzz", b"hello"), text("plain"));
        assert_eq!(classify("data.zzz", &[0, 1, 2]), other(OCTET_STREAM));
    }

    #[test]
    fn svg_without_extension_is_an_image() {
        let svg = "\u{feff}<?xml version=\"1.0\"?>\n<!-- drawn -->\n<svg xmlns=\"http://www.w3.org/2000/svg\"/>";
        assert_eq!(classify("drawing", svg.as_bytes()), image("image/svg+xml"));
        assert_eq!(
            classify("drawing.zzz", svg.as_bytes()),
            image("image/svg+xml")
        );
        assert_eq!(classify("page", b"<html><svg></svg></html>"), text("plain"));
    }

    #[test]
    fn excalidraw_markdown_is_a_note() {
        assert_eq!(classify_name("Board.excalidraw.md"), FileKind::Note);
        assert_eq!(
            classify_name("Drawings/board.excalidraw.md"),
            FileKind::Note
        );
    }

    #[test]
    fn plain_excalidraw_files_are_json_text() {
        assert_eq!(classify_name("Drawings/board.excalidraw"), text("json"));
        assert_eq!(
            classify("Board.EXCALIDRAW", b"{\"elements\":[]}"),
            text("json")
        );
        // A drawing with a NUL byte is binary, as any other text file is.
        assert_eq!(classify("Board.excalidraw", b"{\0}"), other(OCTET_STREAM));
    }

    #[test]
    fn dots_in_folders_are_not_extensions() {
        assert_eq!(classify_name("a.b/c"), other(OCTET_STREAM));
        assert_eq!(classify("a.b/c", b"text"), text("plain"));
        assert_eq!(classify_name("a.b/c.md"), FileKind::Note);
        assert_eq!(classify_name("a.b\\c"), other(OCTET_STREAM));
    }

    #[test]
    fn text_with_nul_is_octet_stream() {
        assert_eq!(classify("data.json", b"{\0}"), other(OCTET_STREAM));
        assert_eq!(classify("notes.md", b"# A\0"), other(OCTET_STREAM));
    }

    #[test]
    fn binary_content_follows_classification_not_utf8_alone() {
        // Valid UTF-8 toy bytes in an image stay binary; text notes merge.
        assert!(is_binary_content("photo.png", &[1, 2, 3]));
        assert!(is_binary_content("photo.png", &[1, 2, 4]));
        assert!(!is_binary_content("Plan.md", b"budget: 12\n"));
        assert!(!is_binary_content("data.json", b"{\"a\":1}"));
        // A NUL in a note and invalid UTF-8 anywhere are binary.
        assert!(is_binary_content("notes.md", b"# A\0"));
        assert!(is_binary_content("blob", &[0xFF, 0xFE, 0x41]));
        // Real image magic wins over a text-looking name.
        let svg = "\u{feff}<?xml version=\"1.0\"?>\n<!-- drawn -->\n<svg xmlns=\"http://www.w3.org/2000/svg\"/>";
        assert!(is_binary_content("drawing", svg.as_bytes()));
    }

    #[test]
    fn media_and_images_with_text_keep_their_extension() {
        assert_eq!(classify("a.png", b"hello"), image("image/png"));
        assert_eq!(classify("a.mp3", b"hello"), media("audio/mpeg"));
        assert_eq!(classify("a.pdf", b"hello"), FileKind::Pdf);
    }

    #[test]
    fn a_head_cut_inside_a_character_is_still_text() {
        let mut head = vec![b'a'; SNIFF_LEN - 1];
        head.push(0xC3); // the first byte of "é", cut off by the sniff length
        assert_eq!(classify("blob", &head), text("plain"));
        // The same cut in a shorter head is not a truncated read: it is binary.
        let mut short = vec![b'a'; SNIFF_LEN - 2];
        short.push(0xC3);
        assert_eq!(classify("blob", &short), other(OCTET_STREAM));
    }

    #[test]
    fn the_json_shapes_are_stable() {
        let json = |kind: FileKind| serde_json::to_value(kind).unwrap();
        assert_eq!(json(FileKind::Note), serde_json::json!({"kind": "note"}));
        assert_eq!(
            json(image("image/png")),
            serde_json::json!({"kind": "image", "mime": "image/png"})
        );
        assert_eq!(
            json(text("json")),
            serde_json::json!({"kind": "text", "language": "json"})
        );
        assert_eq!(json(FileKind::Pdf), serde_json::json!({"kind": "pdf"}));
        assert_eq!(
            json(media("audio/mpeg")),
            serde_json::json!({"kind": "media", "mime": "audio/mpeg"})
        );
        assert_eq!(
            json(other(OCTET_STREAM)),
            serde_json::json!({"kind": "other", "mime": "application/octet-stream"})
        );
    }
}
