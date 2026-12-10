//! JSON results for the hosts. The web build (WASM ABI in `pkm-web`) and the
//! desktop (Tauri commands) both call these, so they return identical text.
//!
//! Every function returns a JSON string:
//! - success: the documented shape of the function;
//! - failure: `{"error": code, "message": text}`, with `code` from
//!   [`DrawingError::code`] (`not_a_drawing`, `missing_drawing`,
//!   `decompress_failed`, `invalid_json`, `invalid_scene`).
//!
//! Nothing here touches the file system: the host passes the file text in and
//! writes the returned patch or text through its shared write path.

use serde_json::{Value, json};

use crate::format::{self, DrawingError, DrawingKind};

/// Reads a drawing: `{"kind": "markdown" | "json", "compressed": bool,
/// "scene": {...}}`. `compressed` is false for plain `.excalidraw` files.
pub fn read_json(path: &str, source: &str) -> String {
    match format::parse(path, source) {
        Ok(drawing) => json!({
            "kind": kind_name(drawing.kind),
            "compressed": drawing.compressed,
            "scene": drawing.scene,
        })
        .to_string(),
        Err(error) => error_json(&error),
    }
}

/// Plans the save of `scene_json` into the drawing at `source`: the byte
/// patch (`{"startByte", "endByte", "replacement"}`, the serialized
/// `pkm_core::transaction::Patch`, which the desktop's `edit_note` accepts as
/// is), `null` when the saved drawing already equals the scene, or an error.
pub fn save_json(path: &str, source: &str, scene_json: &str) -> String {
    let scene = match parse_scene(scene_json) {
        Ok(scene) => scene,
        Err(error) => return error_json(&error),
    };
    match format::plan_save(path, source, &scene) {
        Ok(Some(patch)) => json!({
            "startByte": patch.start_byte,
            "endByte": patch.end_byte,
            "replacement": patch.replacement,
        })
        .to_string(),
        Ok(None) => "null".to_owned(),
        Err(error) => error_json(&error),
    }
}

/// The text of a new drawing at `path` holding `scene_json`, as
/// `{"text": file text}`. An empty `scene_json` makes the blank scene. The
/// path must end in `.excalidraw.md` or `.excalidraw` (any case), else
/// `not_a_drawing`.
pub fn new_json(path: &str, scene_json: &str) -> String {
    if !is_drawing_path(path) {
        return error_json(&DrawingError::NotADrawing);
    }
    let scene = if scene_json.trim().is_empty() {
        format::blank_scene()
    } else {
        match parse_scene(scene_json) {
            Ok(scene) => scene,
            Err(error) => return error_json(&error),
        }
    };
    match format::new_file(path, &scene) {
        Ok(text) => json!({ "text": text }).to_string(),
        Err(error) => error_json(&error),
    }
}

fn parse_scene(scene_json: &str) -> Result<Value, DrawingError> {
    serde_json::from_str(scene_json).map_err(|error| DrawingError::InvalidJson(error.to_string()))
}

/// Whether `path` is a drawing's name: `.excalidraw.md` or `.excalidraw`, in
/// any case. A plain `.md` note is not one.
pub fn is_drawing_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".excalidraw.md") || lower.ends_with(".excalidraw")
}

fn kind_name(kind: DrawingKind) -> &'static str {
    match kind {
        DrawingKind::Markdown => "markdown",
        DrawingKind::Json => "json",
    }
}

fn error_json(error: &DrawingError) -> String {
    json!({ "error": error.code(), "message": error.to_string() }).to_string()
}
