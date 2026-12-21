//! Format and LZ-String tests. The fixtures in `tests/fixtures` are synthetic.
//! `Pump.excalidraw.md` is the fixture packed by LZ-String 1.5.0. The other
//! drawing fixtures and the LZ-String goldens were written with the real
//! lz-string 1.5.0 library, so they are what the plugin's writer produces.

use std::path::PathBuf;

use pkm_core::transaction::Patch;
use pkm_excalidraw::format::{self, Drawing, DrawingError, DrawingKind};
use pkm_excalidraw::lz;
use serde_json::{Value, json};

/// The plugin's frontmatter, byte for byte.
const FRONTMATTER: &str = "---\n\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n\n---\n==⚠  Switch to EXCALIDRAW VIEW in the MORE OPTIONS menu of this document. ⚠== You can decompress Drawing data with the command palette: 'Decompress current Excalidraw file'. For more info check in plugin settings under 'Saving'\n\n";

const ALL_FIXTURES: [&str; 6] = [
    "Compressed.excalidraw.md",
    "Plain.excalidraw.md",
    "Blank.excalidraw.md",
    "Commented.excalidraw.md",
    "Plain.excalidraw",
    "Pump.excalidraw.md",
];

/// LZ-String 1.5.0 `compressToBase64` of the golden inputs, from node.
const LZ_GOLDENS: [(&str, &str); 3] = [
    ("", "Q==="),
    ("a", "IZA="),
    ("hello hello hello", "BYUwNmD2AEoTcpA="),
];
const LZ_BIG: &str = "NobwRAlmBcAMA0YB2BDAtgUxmACoTUABbgGwkENAAAkD9AIgV0FNAAexsFhAAawF/zXB7QEAlAcwLwbgfB2wiBqxgAXAE40MAX3jgo0AIyJUmbPmJkqtRiw5c+gkWInQZcxcpgAmDeizRchEhWr0mbTj37ComDiUrIKSpAwAMxOWq46HvreRn6mgRahNhEqACyxLm66ngY+xv5mQSFWYbaR0ACs+druel6GviYB5sGW1uF20ABsTfEtxckd5ek9mf11AOwjhYltpaldlb012TAAHEsJrSUpnRUZ1VkDAJwHY0ntZWndVX21KqoIyM7NRfdrp9MXtsBqp1F84ssjhNHhtzq8dmpHOCCodxg91mcZhc5u8YsifitjpMnptZm8YKo8vjRr9Vicps8tpc6qpGtTIWj/gzSdjyWphuzUX96SS4cCWYtBXc6cTYVj4SD9lLaUSYZigcz3jdlYToRjAUycQ5PpoUdLVfrGWSEfYwaaCVD0QCrbybUj7TTdU7uWLNQ48R6OcLZerDXz7FTA0KZWqDdaBvY2VHzXrnTyFXV7ALkyrUz75eKVPZJTmvVzRQW/dB7ErS47y3KNUbq9q65yRY2wwioibvp76x3Q/G6lE7X2gzHLenC9F3ePoxa077m1EA/OU96K02+VFI+vc5vO8OVFEk/uy4O466BlFs+eByGrxmTyX7+3Hy7n9Fa2/g7HPzO0BRK2v6TkulbNjkvYQgueZbl2Aw5GOMEbg2Q7XnUORzihB5oU+gE5GuOEXh+05Vjke7EQ+/5kZBZ5Ue+NHLnyOR3gxf5TsxCI5K+7Fgfm27cT+fGLgJCGYSBIlwUeGEqPU0Fmrhl4AVW9TIYpJFMRBfL1NhGnUZx2kIvURH6YxhmCQM9SUWZHHgZZdT1PRtn8fBx4wPUbEuaJbmyR5vHedJ6Ffg0wmBYewWAfUknhXhKkKAAukAA==";

fn fixture(name: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("reading {}: {e}", path.display()))
}

fn apply(source: &str, patch: &Patch) -> String {
    let mut out = String::with_capacity(source.len() + patch.replacement.len());
    out.push_str(&source[..patch.start_byte]);
    out.push_str(&patch.replacement);
    out.push_str(&source[patch.end_byte..]);
    out
}

fn parsed(path: &str, source: &str) -> Drawing {
    format::parse(path, source).unwrap_or_else(|e| panic!("{path} should parse: {e}"))
}

fn scene_of(path: &str, source: &str) -> Value {
    parsed(path, source).scene
}

fn element<'a>(scene: &'a mut Value, id: &str) -> &'a mut Value {
    scene["elements"]
        .as_array_mut()
        .expect("elements array")
        .iter_mut()
        .find(|element| element["id"] == id)
        .expect("element with that id")
}

fn element_count(scene: &Value) -> usize {
    scene["elements"].as_array().map_or(0, Vec::len)
}

/// The text between `open` and the next `close`.
fn fenced_body(source: &str, open: &str, close: &str) -> String {
    let start = source.find(open).expect("opening fence") + open.len();
    let end = start + source[start..].find(close).expect("closing fence");
    source[start..end].to_string()
}

fn big_input() -> String {
    let items: Vec<String> = (0..60)
        .map(|i| format!("{{\"i\":{i},\"name\":\"Příliš žluťoučký kůň 🐟\",\"ok\":true}}"))
        .collect();
    format!("[{}]", items.join(","))
}

fn move_ellipse(scene: &mut Value) {
    element(scene, "e1a2b3c4")["x"] = json!(500);
}

#[test]
fn format_parses_every_fixture() {
    let compressed = parsed(
        "Compressed.excalidraw.md",
        &fixture("Compressed.excalidraw.md"),
    );
    assert_eq!(compressed.kind, DrawingKind::Markdown);
    assert!(compressed.compressed);
    assert_eq!(element_count(&compressed.scene), 8);

    let plain = parsed("Plain.excalidraw.md", &fixture("Plain.excalidraw.md"));
    assert_eq!(plain.kind, DrawingKind::Markdown);
    assert!(!plain.compressed);
    assert_eq!(element_count(&plain.scene), 8);

    let commented = parsed(
        "Commented.excalidraw.md",
        &fixture("Commented.excalidraw.md"),
    );
    assert_eq!(commented.kind, DrawingKind::Markdown);
    assert!(commented.compressed);
    assert_eq!(element_count(&commented.scene), 8);

    let blank = parsed("Blank.excalidraw.md", &fixture("Blank.excalidraw.md"));
    assert_eq!(blank.kind, DrawingKind::Markdown);
    assert!(blank.compressed);
    assert_eq!(element_count(&blank.scene), 0);

    let json_file = parsed("Plain.excalidraw", &fixture("Plain.excalidraw"));
    assert_eq!(json_file.kind, DrawingKind::Json);
    assert!(!json_file.compressed);
    assert_eq!(element_count(&json_file.scene), 8);

    let pump = parsed("Pump.excalidraw.md", &fixture("Pump.excalidraw.md"));
    assert_eq!(pump.kind, DrawingKind::Markdown);
    assert!(pump.compressed);
    assert_eq!(element_count(&pump.scene), 7);
}

#[test]
fn format_saving_an_unchanged_drawing_is_a_no_op_for_every_fixture() {
    for name in ALL_FIXTURES {
        let source = fixture(name);
        let scene = scene_of(name, &source);
        assert_eq!(format::plan_save(name, &source, &scene), Ok(None), "{name}");
    }
}

#[test]
fn format_scroll_and_zoom_alone_do_not_save() {
    let name = "Compressed.excalidraw.md";
    let source = fixture(name);
    let mut scene = scene_of(name, &source);
    scene["appState"]["scrollX"] = json!(120);
    scene["appState"]["scrollY"] = json!(-40);
    scene["appState"]["zoom"] = json!({ "value": 1.5 });
    assert_eq!(format::plan_save(name, &source, &scene), Ok(None));

    scene["appState"]["viewBackgroundColor"] = json!("#000000");
    assert!(format::plan_save(name, &source, &scene).unwrap().is_some());
}

#[test]
fn format_moving_an_element_patches_only_the_drawing_block() {
    for name in [
        "Compressed.excalidraw.md",
        "Plain.excalidraw.md",
        "Commented.excalidraw.md",
    ] {
        let source = fixture(name);
        let compressed = parsed(name, &source).compressed;
        let mut scene = scene_of(name, &source);
        move_ellipse(&mut scene);
        let patch = format::plan_save(name, &source, &scene)
            .unwrap()
            .expect("a patch");
        let saved = apply(&source, &patch);

        let heading = source.find("# Excalidraw Data").expect("data heading");
        assert!(
            saved.starts_with(&source[..heading]),
            "{name}: header changed"
        );
        assert!(saved.ends_with("```\n%%"), "{name}: trailing bytes changed");
        assert!(
            saved.contains("## Embedded Files\nf1a2b3c4d5e6f7a8b9c0: [[Pump.png]]\n\n"),
            "{name}"
        );
        assert!(
            patch.start_byte >= heading,
            "{name}: the patch reaches above the data section"
        );

        let back = parsed(name, &saved);
        assert_eq!(back.scene, scene, "{name}");
        assert_eq!(back.compressed, compressed, "{name}: block form changed");
        if name == "Plain.excalidraw.md" {
            assert!(
                saved.contains("```json\n{"),
                "{name}: the json block lost its form"
            );
        }
    }
    let source = fixture("Commented.excalidraw.md");
    let mut scene = scene_of("Commented.excalidraw.md", &source);
    move_ellipse(&mut scene);
    let patch = format::plan_save("Commented.excalidraw.md", &source, &scene)
        .unwrap()
        .expect("a patch");
    assert!(apply(&source, &patch).starts_with(
        "---\n\nexcalidraw-plugin: parsed\ntags: [excalidraw]\naliases: [Pump sketch]\n\n---\n"
    ));
    assert!(apply(&source, &patch).contains("%%\n# Excalidraw Data\n\n## Text Elements\n"));
}

#[test]
fn format_editing_a_label_changes_only_its_entry() {
    let name = "Compressed.excalidraw.md";
    let source = fixture(name);
    let mut scene = scene_of(name, &source);
    let label = element(&mut scene, "t1a2b3c4");
    label["text"] = json!("Pump house");
    label["originalText"] = json!("Pump house");
    label["rawText"] = json!("Pump house");
    let patch = format::plan_save(name, &source, &scene)
        .unwrap()
        .expect("a patch");
    let saved = apply(&source, &patch);
    assert!(saved.contains("## Text Elements\nPump house ^t1a2b3c4\n\nFree note about the pump ^f1r2e3e4\n\n## Embedded Files\n"));
    assert!(!saved.contains("Pump ^t1a2b3c4"));
    assert_eq!(parsed(name, &saved).scene, scene);
}

#[test]
fn format_adding_a_text_element_adds_an_entry() {
    let name = "Compressed.excalidraw.md";
    let source = fixture(name);
    let mut scene = scene_of(name, &source);
    scene["elements"].as_array_mut().expect("elements").push(json!({
        "id": "n1e2w3t4", "type": "text", "x": 50, "y": 500, "width": 100, "height": 25,
        "text": "New label", "originalText": "New label", "rawText": "New label", "isDeleted": false,
        "fontSize": 20, "containerId": null, "version": 1, "versionNonce": 3, "boundElements": null
    }));
    let patch = format::plan_save(name, &source, &scene)
        .unwrap()
        .expect("a patch");
    let saved = apply(&source, &patch);
    assert!(saved.contains(
        "Pump ^t1a2b3c4\n\nFree note about the pump ^f1r2e3e4\n\nNew label ^n1e2w3t4\n\n"
    ));
    assert_eq!(parsed(name, &saved).scene, scene);
}

#[test]
fn format_blank_drawing_becomes_the_saved_shape_when_it_gets_an_element() {
    let name = "Blank.excalidraw.md";
    let source = fixture(name);
    let mut scene = scene_of(name, &source);
    scene["elements"]
        .as_array_mut()
        .expect("elements")
        .push(json!({
            "id": "b1l2a3n4", "type": "rectangle", "x": 10, "y": 10, "width": 100, "height": 50,
            "isDeleted": false, "version": 1, "versionNonce": 1, "boundElements": null
        }));
    let patch = format::plan_save(name, &source, &scene)
        .unwrap()
        .expect("a patch");
    let saved = apply(&source, &patch);
    let drawing = source.find("## Drawing").expect("drawing heading");
    assert!(saved.starts_with(&source[..drawing]));
    assert!(saved.contains("# Excalidraw Data\n\n## Text Elements\n"));
    assert!(saved.contains("%%\n## Drawing\n```compressed-json\n"));
    assert!(saved.ends_with("```\n%%"));
    let back = parsed(name, &saved);
    assert_eq!(back.scene, scene);
    assert!(back.compressed);
}

#[test]
fn format_new_markdown_file_has_the_plugin_shape() {
    let scene = scene_of(
        "Compressed.excalidraw.md",
        &fixture("Compressed.excalidraw.md"),
    );
    let text = format::new_file("Sketch.excalidraw.md", &scene).expect("creates");
    assert!(text.starts_with(FRONTMATTER));
    assert!(text.contains("# Excalidraw Data\n\n## Text Elements\nPump ^t1a2b3c4\n\n"));
    assert!(text.ends_with("\n```\n%%"));
    let back = parsed("Sketch.excalidraw.md", &text);
    assert_eq!(back.scene, scene);
    assert!(back.compressed);
    assert_eq!(
        format::plan_save("Sketch.excalidraw.md", &text, &scene),
        Ok(None)
    );
}

#[test]
fn format_new_json_file_uses_two_space_indent() {
    let scene = scene_of("Plain.excalidraw", &fixture("Plain.excalidraw"));
    let text = format::new_file("Board.excalidraw", &scene).expect("creates");
    assert_eq!(
        text,
        serde_json::to_string_pretty(&scene).expect("serializes")
    );
    assert_eq!(parsed("Board.excalidraw", &text).scene, scene);
}

#[test]
fn format_blank_scene_is_the_plugin_blank_drawing() {
    let blank = format::blank_scene();
    assert_eq!(blank["type"], "excalidraw");
    assert_eq!(blank["version"], 2);
    assert_eq!(blank["elements"], json!([]));
    assert_eq!(blank["appState"]["viewBackgroundColor"], "#ffffff");
    assert!(format::validate(&blank).is_ok());
}

#[test]
fn format_validate_rejects_bad_scenes() {
    let invalid = |scene: Value| match format::validate(&scene) {
        Err(DrawingError::InvalidScene(message)) => message,
        other => panic!("expected invalid_scene, got {other:?}"),
    };
    assert!(invalid(json!({ "type": "excalidraw" })).contains("elements"));
    assert!(
        invalid(
            json!({ "elements": [{ "id": "a", "type": "text" }, { "id": "a", "type": "text" }] })
        )
        .contains("more than one")
    );
    assert!(invalid(json!({ "elements": [{ "id": 5, "type": "text" }] })).contains("string id"));
    assert!(
        invalid(json!({ "elements": [{ "id": "a", "type": "text", "x": "12" }] })).contains("x")
    );
    assert!(
        format::validate(&json!({ "elements": [{ "id": "a", "type": "text", "x": 1.5 }] })).is_ok()
    );
    assert_eq!(DrawingError::MissingDrawing.code(), "missing_drawing");
}

#[test]
fn format_rejects_a_normal_note() {
    let note = "# Shopping\n\n- milk\n";
    assert_eq!(
        format::parse("Shopping.md", note),
        Err(DrawingError::NotADrawing)
    );
    assert!(!format::is_drawing("Shopping.md", note));
    assert_eq!(DrawingError::NotADrawing.code(), "not_a_drawing");
}

#[test]
fn format_reports_a_missing_drawing_block() {
    let note = format!("{FRONTMATTER}# Excalidraw Data\n\n## Text Elements\n");
    assert_eq!(
        format::parse("Lost.excalidraw.md", &note),
        Err(DrawingError::MissingDrawing)
    );
}

#[test]
fn format_reports_undecodable_compressed_data() {
    let note = format!("{FRONTMATTER}## Drawing\n```compressed-json\n!!!!\n```\n%%");
    let error = format::parse("Broken.excalidraw.md", &note).unwrap_err();
    assert_eq!(error, DrawingError::Decompress);
    assert_eq!(error.code(), "decompress_failed");
}

#[test]
fn format_reports_invalid_json() {
    let note = format!("{FRONTMATTER}## Drawing\n```json\n{{ nope\n```\n%%");
    let error = format::parse("Broken.excalidraw.md", &note).unwrap_err();
    assert!(matches!(error, DrawingError::InvalidJson(_)), "{error:?}");
    assert_eq!(error.code(), "invalid_json");
}

#[test]
fn format_crlf_file_parses_and_saves() {
    let name = "Compressed.excalidraw.md";
    let lf = fixture(name);
    let source = lf.replace('\n', "\r\n");
    let scene = scene_of(name, &lf);
    assert_eq!(scene_of(name, &source), scene);
    assert_eq!(format::plan_save(name, &source, &scene), Ok(None));

    let mut moved = scene.clone();
    move_ellipse(&mut moved);
    let patch = format::plan_save(name, &source, &moved)
        .unwrap()
        .expect("a patch");
    assert!(
        !patch.replacement.replace("\r\n", "").contains('\n'),
        "lines must keep CRLF"
    );
    let saved = apply(&source, &patch);
    assert_eq!(parsed(name, &saved).scene, moved);
}

#[test]
fn format_plain_json_save_keeps_indent_and_trailing_newline() {
    let name = "Plain.excalidraw";
    let source = fixture(name);
    let mut scene = scene_of(name, &source);
    move_ellipse(&mut scene);
    let patch = format::plan_save(name, &source, &scene)
        .unwrap()
        .expect("a patch");
    let saved = apply(&source, &patch);
    assert_eq!(
        saved,
        format!(
            "{}\n",
            serde_json::to_string_pretty(&scene).expect("serializes")
        )
    );
    assert_eq!(parsed(name, &saved).scene, scene);
}

#[test]
fn format_non_drawing_paths_are_refused() {
    let scene = blank_scene_for_tests();
    assert_eq!(
        format::plan_save("Note.md", "# Note\n", &scene),
        Err(DrawingError::NotADrawing)
    );
    assert_eq!(
        format::new_file("image.png", &scene),
        Err(DrawingError::NotADrawing)
    );
    assert_eq!(
        format::kind_for_path("Sketch.EXCALIDRAW.MD"),
        Some(DrawingKind::Markdown)
    );
    assert_eq!(
        format::kind_for_path("Sketch.excalidraw"),
        Some(DrawingKind::Json)
    );
    assert_eq!(format::kind_for_path("Sketch.png"), None);
}

fn blank_scene_for_tests() -> Value {
    format::blank_scene()
}

#[test]
fn lz_compress_matches_javascript_lz_string() {
    for (input, expected) in LZ_GOLDENS {
        assert_eq!(lz::compress_to_base64(input), expected, "input {input:?}");
    }
    assert_eq!(lz::compress_to_base64(&big_input()), LZ_BIG);
}

#[test]
fn lz_compress_matches_the_plugin_fixture_block() {
    let json = fenced_body(&fixture("Plain.excalidraw.md"), "```json\n", "\n```");
    let packed = fenced_body(
        &fixture("Compressed.excalidraw.md"),
        "```compressed-json\n",
        "\n```",
    );
    assert_eq!(lz::compress_to_base64(&json), packed.replace('\n', ""));
}

#[test]
fn lz_decompress_round_trips_the_samples() {
    let big = big_input();
    for input in [
        "",
        "a",
        "hello hello hello",
        "Příliš žluťoučký kůň 🐟",
        big.as_str(),
    ] {
        assert_eq!(
            lz::decompress_from_base64(&lz::compress_to_base64(input)).as_deref(),
            Some(input),
            "input {input:?}"
        );
    }
}

#[test]
fn lz_decompress_ignores_line_breaks() {
    let spaced: String = LZ_BIG
        .as_bytes()
        .chunks(256)
        .map(|chunk| String::from_utf8_lossy(chunk).into_owned())
        .collect::<Vec<_>>()
        .join("\r\n\n");
    assert_eq!(lz::decompress_from_base64(&spaced), Some(big_input()));
}

#[test]
fn lz_decompresses_the_pump_fixture_written_by_lz_string() {
    let packed = fenced_body(
        &fixture("Pump.excalidraw.md"),
        "```compressed-json\n",
        "\n```",
    );
    let json = lz::decompress_from_base64(&packed).expect("decompresses");
    let scene: Value = serde_json::from_str(&json).expect("json");
    assert!(scene["elements"].is_array());
}

#[test]
fn lz_garbage_is_none_without_panicking() {
    for input in [
        "",
        " \n ",
        "!!!!",
        "@@",
        "A",
        "=",
        "%%%%%%%%",
        "Příliš",
        "ab=cd",
    ] {
        assert_eq!(lz::decompress_from_base64(input), None, "input {input:?}");
    }
    assert_eq!(lz::decompress_from_base64(&LZ_BIG[..40]), None);

    // Pseudo-random Base64 text must never panic.
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut seed: u64 = 0x9e37_79b9_7f4a_7c15;
    for length in 0..300 {
        let text: String = (0..length)
            .map(|_| {
                seed = seed
                    .wrapping_mul(6_364_136_223_846_793_005)
                    .wrapping_add(1_442_695_040_888_963_407);
                char::from(alphabet[(seed >> 33) as usize % alphabet.len()])
            })
            .collect();
        let _ = lz::decompress_from_base64(&text);
    }
}

#[test]
fn saving_again_does_not_repeat_the_text_elements_heading() {
    // The first entry stands directly under the heading, on one line.
    let name = "Pump.excalidraw.md";
    let mut source = format::new_file(name, &format::blank_scene()).unwrap();
    for round in 0..4 {
        let mut scene = scene_of(name, &source);
        let mut elements = scene["elements"].as_array().unwrap().clone();
        if round == 0 {
            elements
                .push(json!({ "id": "motor", "type": "text", "text": "Motor", "x": 0, "y": 0 }));
        } else {
            elements.push(
                json!({ "id": format!("box{round}"), "type": "rectangle", "x": round, "y": 0 }),
            );
        }
        scene["elements"] = json!(elements);
        let patch = format::plan_save(name, &source, &scene)
            .unwrap()
            .expect("a patch");
        source = apply(&source, &patch);
        assert_eq!(source.matches("## Text Elements").count(), 1, "{source}");
        assert!(
            source.contains(
                "# Excalidraw Data\n\n## Text Elements\nMotor ^motor\n\n%%\n## Drawing\n"
            ),
            "{source}"
        );
    }
}
