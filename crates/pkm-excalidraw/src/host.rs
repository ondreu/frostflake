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
/// patch (`{"start_byte", "end_byte", "replacement"}`, the shape every
/// planner's JSON has, such as the canvas's), `null` when the saved drawing already equals the scene, or an error.
pub fn save_json(path: &str, source: &str, scene_json: &str) -> String {
    let scene = match parse_scene(scene_json) {
        Ok(scene) => scene,
        Err(error) => return error_json(&error),
    };
    match format::plan_save(path, source, &scene) {
        Ok(Some(patch)) => json!({
            "start_byte": patch.start_byte,
            "end_byte": patch.end_byte,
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

/// Reads or changes a drawing's elements in the compact form agents use (the
/// same one MCP's drawing tools take): the request is `{"scene"?, "ops"?,
/// "seed"?, "now_ms"?}`, and the result `{"scene", "elements"}`. Without a
/// scene the ops start from a blank one; without ops nothing changes. The
/// ops apply in order, all or none.
pub fn elements_json(request: &str) -> String {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Request {
        scene: Option<Value>,
        #[serde(default)]
        ops: Vec<crate::agent::EditOp>,
        #[serde(default)]
        seed: String,
        #[serde(default)]
        now_ms: i64,
    }
    let failed =
        |code: &str, message: String| json!({ "error": code, "message": message }).to_string();
    let request: Request = match serde_json::from_str(request) {
        Ok(request) => request,
        Err(error) => return failed("invalid_request", error.to_string()),
    };
    let mut scene = request.scene.unwrap_or_else(format::blank_scene);
    let context = crate::agent::Context {
        seed: request.seed,
        now_ms: request.now_ms,
    };
    if !request.ops.is_empty()
        && let Err(error) = crate::agent::apply(&mut scene, &request.ops, &context)
    {
        return failed(error.code(), error.to_string());
    }
    match crate::agent::list(&scene) {
        Ok(elements) => json!({ "scene": scene, "elements": elements }).to_string(),
        Err(error) => failed(error.code(), error.to_string()),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn elements_are_added_changed_and_listed_all_or_none() {
        let made: Value = serde_json::from_str(&elements_json(
            r#"{"seed":"a","now_ms":1,"ops":[
                {"op":"add","element":{"id":"one","type":"rectangle","x":0,"y":0,"text":"Start"}},
                {"op":"add","element":{"id":"two","type":"ellipse","x":300,"y":0}},
                {"op":"add","element":{"id":"arrow","type":"arrow","start":"one","end":"two"}}]}"#,
        ))
        .unwrap();
        let elements = made["elements"].as_array().unwrap();
        assert!(
            elements
                .iter()
                .any(|e| e["id"] == "one" && e["text"] == "Start")
        );
        assert!(
            elements
                .iter()
                .any(|e| e["id"] == "arrow" && e["end"] == "two")
        );

        let read = json!({ "scene": made["scene"] }).to_string();
        let same: Value = serde_json::from_str(&elements_json(&read)).unwrap();
        assert_eq!(same["scene"], made["scene"]);

        let bad = json!({ "scene": made["scene"], "ops": [
            { "op": "delete", "id": "one" }, { "op": "delete", "id": "gone" }] });
        let failed: Value = serde_json::from_str(&elements_json(&bad.to_string())).unwrap();
        assert_eq!(failed["error"], "element_not_found");
        assert!(failed.get("scene").is_none());
    }
}
