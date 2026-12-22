//! The file formats: `.excalidraw.md` (Obsidian Excalidraw plugin) and plain
//! `.excalidraw` JSON. See `docs/excalidraw.md` for the layout and rules.

use std::collections::{HashMap, HashSet};

use pkm_core::transaction::Patch;
use serde_json::{Map, Value, json};

use crate::lz;

/// Which of the two file forms a drawing is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DrawingKind {
    /// `Name.excalidraw.md`, or any `.md` note whose frontmatter has
    /// `excalidraw-plugin`.
    Markdown,
    /// A plain `Name.excalidraw` JSON file.
    Json,
}

/// A parsed drawing: its form and its scene.
#[derive(Clone, Debug, PartialEq)]
pub struct Drawing {
    pub kind: DrawingKind,
    /// The scene as Excalidraw keeps it: `type`, `version`, `source`,
    /// `elements`, `appState`, `files`, and any other keys, values unchanged.
    pub scene: Value,
    /// Markdown only: whether the `## Drawing` block is `compressed-json`
    /// (false: `json`). Always false for plain `.excalidraw` files.
    pub compressed: bool,
}

/// Why a drawing could not be read, saved, or created. `code()` is stable.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DrawingError {
    /// The path is neither `.excalidraw` nor `.md`, or a `.md` note has no
    /// `excalidraw-plugin` frontmatter.
    NotADrawing,
    /// A Markdown drawing without a `## Drawing` block.
    MissingDrawing,
    /// The `compressed-json` block is not valid LZ-String Base64.
    Decompress,
    /// The scene text is not valid JSON.
    InvalidJson(String),
    /// The scene does not have Excalidraw's shape (message says what).
    InvalidScene(String),
}

impl DrawingError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotADrawing => "not_a_drawing",
            Self::MissingDrawing => "missing_drawing",
            Self::Decompress => "decompress_failed",
            Self::InvalidJson(_) => "invalid_json",
            Self::InvalidScene(_) => "invalid_scene",
        }
    }
}

impl std::fmt::Display for DrawingError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotADrawing => f.write_str("This file is not an Excalidraw drawing."),
            Self::MissingDrawing => f.write_str("The drawing has no ## Drawing block."),
            Self::Decompress => f.write_str("The compressed drawing data could not be unpacked."),
            Self::InvalidJson(message) => {
                write!(f, "The drawing data is not valid JSON: {message}")
            }
            Self::InvalidScene(message) => {
                write!(f, "The drawing data is not an Excalidraw scene: {message}")
            }
        }
    }
}

impl std::error::Error for DrawingError {}

/// The plugin's default drawing folder (`folder` in its settings).
pub const DEFAULT_FOLDER: &str = "Excalidraw";

/// The frontmatter the plugin writes at the top of every drawing note.
const FRONTMATTER: &str = "---\n\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n\n---\n==⚠  Switch to EXCALIDRAW VIEW in the MORE OPTIONS menu of this document. ⚠== You can decompress Drawing data with the command palette: 'Decompress current Excalidraw file'. For more info check in plugin settings under 'Saving'\n\n";

/// The `source` the plugin stamps on the scenes it writes.
const PLUGIN_SOURCE: &str =
    "https://github.com/zsviczian/obsidian-excalidraw-plugin/releases/tag/2.30.0";

const NULL: &Value = &Value::Null;

/// The form a path names: `.md` (which includes `.excalidraw.md`) is
/// Markdown (a `.md` note still needs the frontmatter, see [`is_drawing`]),
/// `.excalidraw` is JSON, anything else `None`. Case-insensitive.
pub fn kind_for_path(path: &str) -> Option<DrawingKind> {
    let lower = path.to_lowercase();
    if lower.ends_with(".md") {
        Some(DrawingKind::Markdown)
    } else if lower.ends_with(".excalidraw") {
        Some(DrawingKind::Json)
    } else {
        None
    }
}

/// Whether the file at `path` with `source` is a drawing: a `.excalidraw`
/// file, or a `.md` note whose frontmatter has an `excalidraw-plugin` key.
pub fn is_drawing(path: &str, source: &str) -> bool {
    match kind_for_path(path) {
        Some(DrawingKind::Json) => true,
        Some(DrawingKind::Markdown) => has_plugin_frontmatter(source),
        None => false,
    }
}

/// Reads a drawing. Markdown: the `## Drawing` block (`compressed-json` or
/// `json`), found the way the plugin finds it. JSON: the whole file.
pub fn parse(path: &str, source: &str) -> Result<Drawing, DrawingError> {
    match kind_for_path(path).ok_or(DrawingError::NotADrawing)? {
        DrawingKind::Json => Ok(Drawing {
            kind: DrawingKind::Json,
            scene: read_json(source)?,
            compressed: false,
        }),
        DrawingKind::Markdown => {
            if !is_drawing(path, source) {
                return Err(DrawingError::NotADrawing);
            }
            let layout = markdown_layout(source)?;
            Ok(Drawing {
                kind: DrawingKind::Markdown,
                scene: layout.scene,
                compressed: layout.compressed,
            })
        }
    }
}

/// Checks that `scene` has Excalidraw's shape: an object with an `elements`
/// array of objects, each with a string `id` (unique) and a string `type`,
/// and finite numbers for `x`, `y`, `width`, `height` when present.
pub fn validate(scene: &Value) -> Result<(), DrawingError> {
    let object = scene
        .as_object()
        .ok_or_else(|| invalid("the scene is not a JSON object"))?;
    let elements = object
        .get("elements")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("the scene has no elements array"))?;
    let mut ids = HashSet::new();
    for (index, element) in elements.iter().enumerate() {
        let fields = element
            .as_object()
            .ok_or_else(|| invalid(format!("element {index} is not an object")))?;
        let id = fields
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| invalid(format!("element {index} has no string id")))?;
        if !ids.insert(id) {
            return Err(invalid(format!(
                "the id {id} is used by more than one element"
            )));
        }
        if fields.get("type").and_then(Value::as_str).is_none() {
            return Err(invalid(format!("element {id} has no string type")));
        }
        for key in ["x", "y", "width", "height"] {
            if let Some(number) = fields.get(key)
                && !number.as_f64().is_some_and(f64::is_finite)
            {
                return Err(invalid(format!(
                    "element {id} has a {key} that is not a finite number"
                )));
            }
        }
    }
    Ok(())
}

/// The one byte patch that saves `scene` into the drawing at `source`, or
/// `None` when the saved drawing already equals it (same elements, files,
/// and persisted appState). Markdown: only the `## Text Elements` entries
/// and the `## Drawing` block change; the frontmatter, the text above
/// `# Excalidraw Data`, `## Element Links`, `## Embedded Files`, and
/// anything after the closing `%%` stay byte for byte. The block keeps its
/// form (compressed or not). JSON: the file is rewritten in its own
/// indentation. The patch is the smallest single span covering the changes.
///
/// A rewritten scene is serialized by serde_json, which sorts object keys;
/// the plugin reads keys in any order, so only the order changes.
pub fn plan_save(path: &str, source: &str, scene: &Value) -> Result<Option<Patch>, DrawingError> {
    match kind_for_path(path).ok_or(DrawingError::NotADrawing)? {
        DrawingKind::Json => plan_json(source, scene),
        DrawingKind::Markdown => {
            if !is_drawing(path, source) {
                return Err(DrawingError::NotADrawing);
            }
            plan_markdown(source, scene)
        }
    }
}

/// The text of a new drawing file at `path` holding `scene`, as the plugin
/// writes one by default: Markdown with its frontmatter, the
/// `# Excalidraw Data` / `## Text Elements` section, and a
/// `compressed-json` `## Drawing` block; or, for `.excalidraw`, the scene
/// as JSON with two-space indentation.
pub fn new_file(path: &str, scene: &Value) -> Result<String, DrawingError> {
    match kind_for_path(path).ok_or(DrawingError::NotADrawing)? {
        DrawingKind::Json => {
            validate(scene)?;
            to_pretty(scene, b"  ")
        }
        DrawingKind::Markdown => {
            validate(scene)?;
            new_markdown(scene)
        }
    }
}

/// An empty scene as the plugin's blank drawing has it.
pub fn blank_scene() -> Value {
    json!({
        "type": "excalidraw",
        "version": 2,
        "source": PLUGIN_SOURCE,
        "elements": [],
        "appState": { "gridSize": null, "viewBackgroundColor": "#ffffff" }
    })
}

fn invalid(message: impl Into<String>) -> DrawingError {
    DrawingError::InvalidScene(message.into())
}

/// Whether `source` starts with a `---` frontmatter block that has an
/// `excalidraw-plugin` key (an optional BOM and CRLF line ends are allowed).
fn has_plugin_frontmatter(source: &str) -> bool {
    let text = source.strip_prefix('\u{feff}').unwrap_or(source);
    let mut lines = text
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line));
    if lines.next() != Some("---") {
        return false;
    }
    for line in lines {
        if line == "---" {
            return false;
        }
        if line
            .strip_prefix("excalidraw-plugin")
            .is_some_and(|rest| rest.trim_start().starts_with(':'))
        {
            return true;
        }
    }
    false
}

/// A line of a source text: its content without the line break, and the
/// byte offset where the next line starts.
#[derive(Clone, Copy)]
struct Line {
    start: usize,
    end: usize,
    next: usize,
}

fn lines_of(source: &str) -> Vec<Line> {
    let bytes = source.as_bytes();
    let mut lines = Vec::new();
    let mut start = 0;
    while start < bytes.len() {
        let (newline, next) = match bytes[start..].iter().position(|&b| b == b'\n') {
            Some(offset) => (start + offset, start + offset + 1),
            None => (bytes.len(), bytes.len()),
        };
        let end = if newline > start && bytes[newline - 1] == b'\r' {
            newline - 1
        } else {
            newline
        };
        lines.push(Line { start, end, next });
        start = next;
    }
    lines
}

/// One `## Text Elements` entry of the file as it is now.
struct OldEntry {
    /// The entry's raw text with `\n` line breaks.
    raw: String,
    /// The entry's bytes exactly as written, including its blank line.
    bytes: String,
}

/// A Markdown drawing, located the way the plugin locates it.
struct MarkdownLayout {
    /// Where the data region starts: the `%%` line that comments the text
    /// elements out, else the `# Excalidraw Data` heading, else `## Drawing`.
    region_start: usize,
    /// Where the data region ends: after the closing `%%` when present.
    region_end: usize,
    /// The text elements are commented out (`%%` before the heading).
    commented: bool,
    /// The `## Drawing` block is `compressed-json`.
    compressed: bool,
    /// The closing `%%` follows the `## Drawing` block.
    has_close: bool,
    /// The current text entries, by element id.
    entries: HashMap<String, OldEntry>,
    /// Everything from the first `## ` heading after `## Text Elements`
    /// (such as `## Embedded Files`) up to the `%%` before `## Drawing`.
    tail: String,
    scene: Value,
}

fn markdown_layout(source: &str) -> Result<MarkdownLayout, DrawingError> {
    let lines = lines_of(source);
    let line_text = |i: usize| &source[lines[i].start..lines[i].end];

    let drawing = (0..lines.len())
        .find(|&i| matches!(line_text(i).trim_end(), "## Drawing" | "# Drawing"))
        .ok_or(DrawingError::MissingDrawing)?;
    let heading = (0..drawing).find(|&i| line_text(i).trim_end() == "# Excalidraw Data");

    // `%%` directly before the heading (blank lines allowed) comments the
    // text elements out, and then no `%%` line precedes `## Drawing`.
    let mut commented = false;
    let mut region_line = heading.unwrap_or(drawing);
    if let Some(heading) = heading {
        let mut j = heading;
        while j > 0 && line_text(j - 1).is_empty() {
            j -= 1;
        }
        if j > 0 && line_text(j - 1) == "%%" {
            commented = true;
            region_line = j - 1;
        }
    }

    let body_start = heading.map_or(drawing, |heading| heading + 1);
    let separator = (!commented && drawing > body_start && line_text(drawing - 1) == "%%")
        .then_some(drawing - 1);
    let body_end = separator.unwrap_or(drawing);
    let tail_line = (body_start..body_end)
        .find(|&i| {
            let text = line_text(i).trim_end();
            text.starts_with("## ") && text != "## Text Elements"
        })
        .unwrap_or(body_end);
    let entries = parse_entries(source, &lines, body_start, tail_line);
    let tail = if tail_line < body_end {
        source[lines[tail_line].start..lines[body_end].start].to_string()
    } else {
        String::new()
    };

    let fence = (drawing + 1..lines.len())
        .find(|&i| line_text(i).starts_with("```"))
        .ok_or(DrawingError::MissingDrawing)?;
    let compressed = match line_text(fence)[3..].trim() {
        "compressed-json" => true,
        "json" => false,
        _ => return Err(DrawingError::MissingDrawing),
    };
    let close = (fence + 1..lines.len())
        .find(|&i| line_text(i).starts_with("```"))
        .ok_or(DrawingError::MissingDrawing)?;
    let body = (fence + 1..close)
        .map(&line_text)
        .collect::<Vec<_>>()
        .join("\n");
    let has_close = close + 1 < lines.len() && line_text(close + 1).trim_end() == "%%";
    let region_end = if has_close {
        lines[close + 1].end
    } else {
        lines[close].end
    };

    let scene: Value = if compressed {
        let json_text = lz::decompress_from_base64(&body).ok_or(DrawingError::Decompress)?;
        serde_json::from_str(&json_text).map_err(|e| DrawingError::InvalidJson(e.to_string()))?
    } else {
        serde_json::from_str(&body).map_err(|e| DrawingError::InvalidJson(e.to_string()))?
    };
    validate(&scene)?;

    Ok(MarkdownLayout {
        region_start: lines[region_line].start,
        region_end,
        commented,
        compressed,
        has_close,
        entries,
        tail,
        scene,
    })
}

/// The `## Text Elements` entries between `from` and `to` (line indices),
/// keyed by element id. An entry is its raw text lines, then `raw ^id`.
fn parse_entries(
    source: &str,
    lines: &[Line],
    from: usize,
    to: usize,
) -> HashMap<String, OldEntry> {
    let line_text = |i: usize| &source[lines[i].start..lines[i].end];
    let mut entries = HashMap::new();
    let mut raw_lines: Vec<&str> = Vec::new();
    let mut first_line = from;
    let mut i = from;
    while i < to {
        let current = line_text(i);
        if current.trim_end() == "## Text Elements" {
            // The heading belongs to no entry: an entry's kept bytes start after it.
            i += 1;
            first_line = i;
            continue;
        }
        if let Some((raw_last, id)) = split_block_id(current) {
            let raw = if raw_lines.is_empty() {
                raw_last.to_string()
            } else {
                format!("{}\n{raw_last}", raw_lines.join("\n"))
            };
            let mut last = i;
            if i + 1 < to && line_text(i + 1).is_empty() {
                last = i + 1;
            }
            let bytes = source[lines[first_line].start..lines[last].next].to_string();
            entries
                .entry(id.to_string())
                .or_insert(OldEntry { raw, bytes });
            raw_lines.clear();
            i = last + 1;
            first_line = i;
            continue;
        }
        if raw_lines.is_empty() {
            if current.is_empty() {
                i += 1;
                first_line = i;
                continue;
            }
            first_line = i;
        }
        raw_lines.push(current);
        i += 1;
    }
    entries
}

/// Splits `raw ^id` at the last ` ^`, when the id is a block id.
fn split_block_id(line: &str) -> Option<(&str, &str)> {
    let at = line.rfind(" ^")?;
    let id = &line[at + 2..];
    let valid = !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    valid.then_some((&line[..at], id))
}

/// The text elements of `scene` in order: `(raw text, id)`. Deleted elements
/// are skipped; the raw text is `rawText`, else `originalText`, else `text`.
fn text_entries(scene: &Value) -> Vec<(String, String)> {
    scene
        .get("elements")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|element| {
            element.get("type").and_then(Value::as_str) == Some("text")
                && element.get("isDeleted").and_then(Value::as_bool) != Some(true)
        })
        .filter_map(|element| {
            let id = element.get("id")?.as_str()?;
            let raw = ["rawText", "originalText", "text"]
                .iter()
                .find_map(|key| element.get(*key).and_then(Value::as_str))
                .unwrap_or("");
            Some((raw.replace("\r\n", "\n"), id.to_string()))
        })
        .collect()
}

/// The `## Text Elements` lines for `scene`. An entry whose id and raw text
/// are unchanged keeps its old bytes.
fn render_entries(scene: &Value, old: &HashMap<String, OldEntry>, eol: &str) -> String {
    let mut out = String::new();
    for (raw, id) in text_entries(scene) {
        match old.get(&id) {
            Some(entry) if entry.raw == raw => out.push_str(&entry.bytes),
            _ => {
                out.push_str(&raw.replace('\n', eol));
                out.push_str(" ^");
                out.push_str(&id);
                out.push_str(eol);
                out.push_str(eol);
            }
        }
    }
    out
}

/// Base64 in 256-character lines separated by blank lines, as the plugin
/// writes compressed data.
fn chunk_base64(base64: &str, eol: &str) -> String {
    let mut out = String::new();
    for (index, piece) in base64.as_bytes().chunks(256).enumerate() {
        if index > 0 {
            out.push_str(eol);
            out.push_str(eol);
        }
        out.push_str(std::str::from_utf8(piece).unwrap_or_default());
    }
    out
}

/// The scene as JSON with the given indentation (serde_json, sorted keys).
fn to_pretty(value: &Value, indent: &[u8]) -> Result<String, DrawingError> {
    let mut buffer = Vec::new();
    {
        let formatter = serde_json::ser::PrettyFormatter::with_indent(indent);
        let mut serializer = serde_json::Serializer::with_formatter(&mut buffer, formatter);
        serde::Serialize::serialize(value, &mut serializer).map_err(|e| invalid(e.to_string()))?;
    }
    String::from_utf8(buffer).map_err(|e| invalid(e.to_string()))
}

fn read_json(source: &str) -> Result<Value, DrawingError> {
    let text = source.strip_prefix('\u{feff}').unwrap_or(source);
    let scene: Value =
        serde_json::from_str(text).map_err(|e| DrawingError::InvalidJson(e.to_string()))?;
    validate(&scene)?;
    Ok(scene)
}

/// Equal in what a save persists: elements, files (missing means `{}`), and
/// the appState keys `viewBackgroundColor`, `gridSize`, `theme` (missing
/// means null). Other appState keys never make a save on their own.
fn same_persisted(old: &Value, new: &Value) -> bool {
    let empty_files = Value::Object(Map::new());
    old.get("elements") == new.get("elements")
        && old.get("files").unwrap_or(&empty_files) == new.get("files").unwrap_or(&empty_files)
        && ["viewBackgroundColor", "gridSize", "theme"]
            .iter()
            .all(|key| app_state(old, key) == app_state(new, key))
}

fn app_state<'a>(scene: &'a Value, key: &str) -> &'a Value {
    scene
        .get("appState")
        .and_then(|state| state.get(key))
        .unwrap_or(NULL)
}

fn line_ending(source: &str) -> &'static str {
    if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}

/// The indentation the file uses: a tab when its second line starts with a
/// tab, else the number of leading spaces there, else two spaces.
fn indent_of(source: &str) -> Vec<u8> {
    match source.lines().nth(1) {
        Some(line) if line.starts_with('\t') => b"\t".to_vec(),
        Some(line) => {
            let spaces = line.bytes().take_while(|&b| b == b' ').count();
            if spaces > 0 {
                vec![b' '; spaces]
            } else {
                b"  ".to_vec()
            }
        }
        None => b"  ".to_vec(),
    }
}

/// The smallest single patch that turns `old` (text at byte `base` of the
/// file) into `new`; `None` when they are equal.
fn minimal_patch(base: usize, old: &str, new: &str) -> Option<Patch> {
    if old == new {
        return None;
    }
    let (old_bytes, new_bytes) = (old.as_bytes(), new.as_bytes());
    let shortest = old_bytes.len().min(new_bytes.len());
    let mut prefix = (0..shortest)
        .take_while(|&i| old_bytes[i] == new_bytes[i])
        .count();
    while !(old.is_char_boundary(prefix) && new.is_char_boundary(prefix)) {
        prefix -= 1;
    }
    let max_suffix = shortest - prefix;
    let mut suffix = (0..max_suffix)
        .take_while(|&i| old_bytes[old_bytes.len() - 1 - i] == new_bytes[new_bytes.len() - 1 - i])
        .count();
    while suffix > 0
        && !(old.is_char_boundary(old.len() - suffix) && new.is_char_boundary(new.len() - suffix))
    {
        suffix -= 1;
    }
    Some(Patch {
        start_byte: base + prefix,
        end_byte: base + old.len() - suffix,
        replacement: new[prefix..new.len() - suffix].to_string(),
    })
}

fn plan_json(source: &str, scene: &Value) -> Result<Option<Patch>, DrawingError> {
    validate(scene)?;
    let old = read_json(source)?;
    if same_persisted(&old, scene) {
        return Ok(None);
    }
    let eol = line_ending(source);
    let mut text = to_pretty(scene, &indent_of(source))?;
    if eol == "\r\n" {
        text = text.replace('\n', eol);
    }
    if source.ends_with('\n') {
        text.push_str(eol);
    }
    let base = if source.starts_with('\u{feff}') {
        '\u{feff}'.len_utf8()
    } else {
        0
    };
    Ok(minimal_patch(base, &source[base..], &text))
}

fn plan_markdown(source: &str, scene: &Value) -> Result<Option<Patch>, DrawingError> {
    validate(scene)?;
    let layout = markdown_layout(source)?;
    if same_persisted(&layout.scene, scene) {
        return Ok(None);
    }
    let eol = line_ending(source);
    let region = render_markdown(&layout, scene, eol)?;
    Ok(minimal_patch(
        layout.region_start,
        &source[layout.region_start..layout.region_end],
        &region,
    ))
}

/// The data region for `scene`: the `# Excalidraw Data` section with its
/// text entries, the kept tail, and the `## Drawing` block in the form the
/// file already uses. A file without the section (the blank shape) gets one.
fn render_markdown(
    layout: &MarkdownLayout,
    scene: &Value,
    eol: &str,
) -> Result<String, DrawingError> {
    let entries = render_entries(scene, &layout.entries, eol);
    let opener = if layout.commented {
        format!("%%{eol}")
    } else {
        String::new()
    };
    let separator = if layout.commented {
        String::new()
    } else {
        format!("%%{eol}")
    };
    let close = if layout.has_close {
        format!("{eol}%%")
    } else {
        String::new()
    };
    let json = to_pretty(scene, b"\t")?;
    let block = if layout.compressed {
        let chunks = chunk_base64(&lz::compress_to_base64(&json), eol);
        format!("```compressed-json{eol}{chunks}{eol}```")
    } else {
        format!("```json{eol}{json}{eol}```")
    };
    let tail = &layout.tail;
    Ok(format!(
        "{opener}# Excalidraw Data{eol}{eol}## Text Elements{eol}{entries}{tail}{separator}## Drawing{eol}{block}{close}"
    ))
}

/// A new `.excalidraw.md` note in the saved shape, with a compressed block.
fn new_markdown(scene: &Value) -> Result<String, DrawingError> {
    let entries = render_entries(scene, &HashMap::new(), "\n");
    let json = to_pretty(scene, b"\t")?;
    let chunks = chunk_base64(&lz::compress_to_base64(&json), "\n");
    Ok(format!(
        "{FRONTMATTER}\n# Excalidraw Data\n\n## Text Elements\n{entries}%%\n## Drawing\n```compressed-json\n{chunks}\n```\n%%"
    ))
}
