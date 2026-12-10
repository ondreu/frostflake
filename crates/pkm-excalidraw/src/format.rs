//! The file formats: `.excalidraw.md` (Obsidian Excalidraw plugin) and plain
//! `.excalidraw` JSON. See `docs/excalidraw.md` for the layout and rules.

use pkm_core::transaction::Patch;
use serde_json::Value;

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
            Self::InvalidJson(message) => write!(f, "The drawing data is not valid JSON: {message}"),
            Self::InvalidScene(message) => write!(f, "The drawing data is not an Excalidraw scene: {message}"),
        }
    }
}

impl std::error::Error for DrawingError {}

/// The plugin's default drawing folder (`folder` in its settings).
pub const DEFAULT_FOLDER: &str = "Excalidraw";

/// The form a path names: `.excalidraw.md` and `.md` are Markdown (a `.md`
/// note still needs the frontmatter, see [`is_drawing`]), `.excalidraw` is
/// JSON, anything else `None`. Case-insensitive.
pub fn kind_for_path(path: &str) -> Option<DrawingKind> {
    let _ = path;
    todo!("A1")
}

/// Whether the file at `path` with `source` is a drawing: a `.excalidraw`
/// file, or a `.md` note whose frontmatter has an `excalidraw-plugin` key.
pub fn is_drawing(path: &str, source: &str) -> bool {
    let _ = (path, source);
    todo!("A1")
}

/// Reads a drawing. Markdown: the `## Drawing` block (`compressed-json` or
/// `json`), found the way the plugin finds it. JSON: the whole file.
pub fn parse(path: &str, source: &str) -> Result<Drawing, DrawingError> {
    let _ = (path, source);
    todo!("A1")
}

/// Checks that `scene` has Excalidraw's shape: an object with an `elements`
/// array of objects, each with a string `id` (unique) and a string `type`,
/// and finite numbers for `x`, `y`, `width`, `height` when present.
pub fn validate(scene: &Value) -> Result<(), DrawingError> {
    let _ = scene;
    todo!("A1")
}

/// The one byte patch that saves `scene` into the drawing at `source`, or
/// `None` when the saved drawing already equals it (same elements, files,
/// and persisted appState). Markdown: only the `## Text Elements` entries
/// and the `## Drawing` block change; the frontmatter, the text above
/// `# Excalidraw Data`, `## Element Links`, `## Embedded Files`, and
/// anything after the closing `%%` stay byte for byte. The block keeps its
/// form (compressed or not). JSON: the file is rewritten in its own
/// indentation. The patch is the smallest single span covering the changes.
pub fn plan_save(path: &str, source: &str, scene: &Value) -> Result<Option<Patch>, DrawingError> {
    let _ = (path, source, scene);
    todo!("A1")
}

/// The text of a new drawing file at `path` holding `scene`, as the plugin
/// writes one by default: Markdown with its frontmatter, the
/// `# Excalidraw Data` / `## Text Elements` section, and a
/// `compressed-json` `## Drawing` block; or, for `.excalidraw`, the scene
/// as JSON with two-space indentation.
pub fn new_file(path: &str, scene: &Value) -> Result<String, DrawingError> {
    let _ = (path, scene);
    todo!("A1")
}

/// An empty scene as the plugin's blank drawing has it.
pub fn blank_scene() -> Value {
    todo!("A1")
}
