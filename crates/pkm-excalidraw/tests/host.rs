//! The host JSON (`pkm_excalidraw::host`) on the synthetic fixtures: read,
//! plan a save (a patch that applies, or `null`), and create a new file. The
//! shapes here are the contract the web ABI and the desktop commands return.

use std::path::PathBuf;

use pkm_excalidraw::format;
use pkm_excalidraw::host;
use serde_json::{Value, json};

fn fixture(name: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("reading {}: {e}", path.display()))
}

fn parse(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or_else(|e| panic!("not JSON: {e}: {text}"))
}

fn error_code(text: &str) -> String {
    let value = parse(text);
    assert!(value["message"].is_string(), "{text}");
    value["error"].as_str().expect("error code").to_owned()
}

/// Applies a host patch (`{"start_byte", "end_byte", "replacement"}`) to `source`.
fn apply(source: &str, patch: &Value) -> String {
    let start = patch["start_byte"].as_u64().expect("start_byte") as usize;
    let end = patch["end_byte"].as_u64().expect("end_byte") as usize;
    let replacement = patch["replacement"].as_str().expect("replacement");
    let mut bytes = source.as_bytes()[..start].to_vec();
    bytes.extend_from_slice(replacement.as_bytes());
    bytes.extend_from_slice(&source.as_bytes()[end..]);
    String::from_utf8(bytes).expect("patched text is UTF-8")
}

fn first_element_moved(scene: &mut Value) {
    let x = scene["elements"][0]["x"].as_f64().expect("x");
    scene["elements"][0]["x"] = json!(x + 100.0);
}

#[test]
fn host_read_reports_the_form_and_the_scene() {
    let plain = parse(&host::read_json(
        "Plain.excalidraw.md",
        &fixture("Plain.excalidraw.md"),
    ));
    assert_eq!(plain["kind"], "markdown");
    assert_eq!(plain["compressed"], false);
    assert_eq!(plain["scene"]["type"], "excalidraw");
    assert!(
        plain["scene"]["elements"]
            .as_array()
            .is_some_and(|e| !e.is_empty())
    );

    let compressed = parse(&host::read_json(
        "Compressed.excalidraw.md",
        &fixture("Compressed.excalidraw.md"),
    ));
    assert_eq!(compressed["kind"], "markdown");
    assert_eq!(compressed["compressed"], true);
    assert_eq!(
        compressed["scene"], plain["scene"],
        "same drawing in both forms"
    );

    let json_file = parse(&host::read_json(
        "Plain.excalidraw",
        &fixture("Plain.excalidraw"),
    ));
    assert_eq!(json_file["kind"], "json");
    assert_eq!(json_file["compressed"], false);
    assert_eq!(json_file["scene"]["elements"], plain["scene"]["elements"]);
}

#[test]
fn host_read_errors_carry_the_stable_codes() {
    let note = "# Just a note\n";
    assert_eq!(
        error_code(&host::read_json("Note.md", note)),
        "not_a_drawing"
    );
    assert_eq!(
        error_code(&host::read_json("Note.txt", note)),
        "not_a_drawing"
    );

    let no_block = "---\n\nexcalidraw-plugin: parsed\n\n---\n# Excalidraw Data\n";
    assert_eq!(
        error_code(&host::read_json("Broken.excalidraw.md", no_block)),
        "missing_drawing"
    );
    assert_eq!(
        error_code(&host::read_json("Bad.excalidraw", "{not json")),
        "invalid_json"
    );
    assert_eq!(
        error_code(&host::read_json("Bad.excalidraw", r#"{"elements": 3}"#)),
        "invalid_scene"
    );
}

#[test]
fn host_save_of_the_unchanged_scene_is_null() {
    for (path, name) in [
        ("Plain.excalidraw.md", "Plain.excalidraw.md"),
        ("Compressed.excalidraw.md", "Compressed.excalidraw.md"),
        ("Plain.excalidraw", "Plain.excalidraw"),
    ] {
        let source = fixture(name);
        let read = parse(&host::read_json(path, &source));
        let scene = read["scene"].to_string();
        assert_eq!(host::save_json(path, &source, &scene), "null", "{name}");
    }
}

#[test]
fn host_save_of_a_moved_element_is_a_patch_that_applies() {
    for name in [
        "Plain.excalidraw.md",
        "Compressed.excalidraw.md",
        "Plain.excalidraw",
    ] {
        let source = fixture(name);
        let mut read = parse(&host::read_json(name, &source));
        let before = read["scene"]["elements"][0]["x"].as_f64().expect("x");
        first_element_moved(&mut read["scene"]);

        let patch_text = host::save_json(name, &source, &read["scene"].to_string());
        let patch = parse(&patch_text);
        assert!(patch["start_byte"].is_u64(), "{name}: {patch_text}");
        assert!(patch["end_byte"].is_u64(), "{name}: {patch_text}");
        assert!(patch["replacement"].is_string(), "{name}: {patch_text}");
        assert!(
            patch.get("startByte").is_none(),
            "snake_case keys as the TypeScript hosts read them: {patch_text}"
        );

        let saved = apply(&source, &patch);
        let reread = parse(&host::read_json(name, &saved));
        assert_eq!(
            reread["scene"]["elements"][0]["x"].as_f64().expect("x"),
            before + 100.0,
            "{name}"
        );
        if name.ends_with(".md") {
            // Only the drawing part changes: the frontmatter and the text above
            // the Excalidraw data stay byte for byte.
            let head = source.find("# Excalidraw Data").expect("data heading");
            assert_eq!(&saved[..head], &source[..head], "{name}");
        }
    }
}

#[test]
fn host_save_refuses_bad_scenes_and_paths() {
    let source = fixture("Plain.excalidraw");
    assert_eq!(
        error_code(&host::save_json("Plain.excalidraw", &source, "{nope")),
        "invalid_json"
    );
    assert_eq!(
        error_code(&host::save_json(
            "Plain.excalidraw",
            &source,
            r#"{"type":"excalidraw"}"#
        )),
        "invalid_scene"
    );
    assert_eq!(
        error_code(&host::save_json(
            "Note.md",
            "# Note\n",
            r#"{"elements":[]}"#
        )),
        "not_a_drawing"
    );
}

#[test]
fn host_new_file_is_the_blank_scene_when_none_is_given() {
    let created = parse(&host::new_json("Excalidraw/Blank.excalidraw.md", ""));
    let text = created["text"].as_str().expect("text").to_owned();
    let read = parse(&host::read_json("Excalidraw/Blank.excalidraw.md", &text));
    assert_eq!(read["kind"], "markdown");
    assert_eq!(read["scene"], format::blank_scene());
}

#[test]
fn host_new_json_file_parses_back_and_keeps_its_scene() {
    let mut scene = format::blank_scene();
    scene["elements"] = json!([{
        "id": "r1", "type": "rectangle", "x": 10, "y": 20, "width": 30, "height": 40
    }]);
    let created = parse(&host::new_json("Drawing.excalidraw", &scene.to_string()));
    let text = created["text"].as_str().expect("text");
    assert!(text.starts_with("{\n  \""), "two-space indent: {text}");
    let read = parse(&host::read_json("Drawing.excalidraw", text));
    assert_eq!(read["kind"], "json");
    assert_eq!(read["scene"], scene);
}

#[test]
fn host_new_file_refuses_other_names_and_bad_scenes() {
    assert_eq!(error_code(&host::new_json("Notes.md", "")), "not_a_drawing");
    assert_eq!(
        error_code(&host::new_json("Drawing.canvas", "")),
        "not_a_drawing"
    );
    assert_eq!(
        error_code(&host::new_json("Drawing.excalidraw", "[]")),
        "invalid_scene"
    );
    assert_eq!(
        error_code(&host::new_json("Drawing.excalidraw", "{x")),
        "invalid_json"
    );
    // Case-insensitive, like the other extension checks.
    assert!(host::new_json("DRAWING.EXCALIDRAW", "").contains("\"text\""));
}
