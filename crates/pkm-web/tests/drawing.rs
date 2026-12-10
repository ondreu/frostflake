//! Drawings over the web boundary: read, plan a save, and create, with the
//! same JSON as the desktop (`pkm_excalidraw::host`), through both the safe
//! functions and the exported ABI.

use pkm_web::{
    drawing_new, drawing_read, drawing_save, pkm_drawing_new, pkm_drawing_read, pkm_drawing_save,
    pkm_result_len, pkm_result_ptr, status,
};
use serde_json::{Value, json};

const MARKDOWN: &str = include_str!("../../pkm-excalidraw/tests/fixtures/Plain.excalidraw.md");
const JSON_FILE: &str = include_str!("../../pkm-excalidraw/tests/fixtures/Plain.excalidraw");

fn parse(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or_else(|e| panic!("not JSON: {e}: {text}"))
}

/// Applies a patch (`start_byte`, `end_byte`, `replacement`) to `source`.
fn patched(source: &str, patch: &Value) -> String {
    let start = patch["start_byte"].as_u64().unwrap() as usize;
    let end = patch["end_byte"].as_u64().unwrap() as usize;
    format!(
        "{}{}{}",
        &source[..start],
        patch["replacement"].as_str().unwrap(),
        &source[end..]
    )
}

fn moved_scene(source_scene: &Value) -> String {
    let mut scene = source_scene.clone();
    let x = scene["elements"][0]["x"].as_f64().unwrap();
    scene["elements"][0]["x"] = json!(x + 25.0);
    scene.to_string()
}

#[test]
fn drawing_read_is_the_host_json() {
    let (code, text) = drawing_read(b"Plain.excalidraw.md", MARKDOWN.as_bytes());
    assert_eq!(code, status::OK);
    assert_eq!(
        text,
        pkm_excalidraw::host::read_json("Plain.excalidraw.md", MARKDOWN)
    );
    let read = parse(&text);
    assert_eq!(read["kind"], "markdown");
    assert_eq!(read["compressed"], false);

    let (_, plain) = drawing_read(b"Plain.excalidraw", JSON_FILE.as_bytes());
    assert_eq!(parse(&plain)["kind"], "json");
}

#[test]
fn drawing_save_plans_one_patch_or_nothing() {
    let scene =
        parse(&drawing_read(b"Plain.excalidraw.md", MARKDOWN.as_bytes()).1)["scene"].clone();
    let (code, unchanged) = drawing_save(
        b"Plain.excalidraw.md",
        MARKDOWN.as_bytes(),
        scene.to_string().as_bytes(),
    );
    assert_eq!(code, status::OK);
    assert_eq!(unchanged, "null");

    let (code, planned) = drawing_save(
        b"Plain.excalidraw.md",
        MARKDOWN.as_bytes(),
        moved_scene(&scene).as_bytes(),
    );
    assert_eq!(code, status::OK);
    let patch = parse(&planned);
    assert!(
        patch["start_byte"].is_u64() && patch["end_byte"].is_u64(),
        "{planned}"
    );
    let saved = patched(MARKDOWN, &patch);
    let reread = parse(&drawing_read(b"Plain.excalidraw.md", saved.as_bytes()).1);
    assert_eq!(
        reread["scene"]["elements"][0]["x"].as_f64().unwrap(),
        scene["elements"][0]["x"].as_f64().unwrap() + 25.0
    );
}

#[test]
fn drawing_errors_carry_the_host_codes() {
    let (code, text) = drawing_read(b"Note.md", b"# Note\n");
    assert_eq!(code, status::OK);
    assert_eq!(parse(&text)["error"], "not_a_drawing");

    let (_, text) = drawing_save(b"Plain.excalidraw", JSON_FILE.as_bytes(), b"{nope");
    assert_eq!(parse(&text)["error"], "invalid_json");

    let (_, text) = drawing_save(
        b"Plain.excalidraw",
        JSON_FILE.as_bytes(),
        br#"{"type":"excalidraw","elements":[{"type":"rectangle"}]}"#,
    );
    assert_eq!(parse(&text)["error"], "invalid_scene");

    let (_, text) = drawing_new(b"Notes.md", b"");
    assert_eq!(parse(&text)["error"], "not_a_drawing");
}

#[test]
fn drawing_new_makes_a_file_that_reads_back() {
    let (code, created) = drawing_new(b"Excalidraw/Drawing.excalidraw.md", b"");
    assert_eq!(code, status::OK);
    let text = parse(&created)["text"].as_str().unwrap().to_owned();
    let read = parse(&drawing_read(b"Excalidraw/Drawing.excalidraw.md", text.as_bytes()).1);
    assert_eq!(read["kind"], "markdown");
    assert_eq!(read["scene"]["elements"], json!([]));

    let (_, created) = drawing_new(b"Drawing.excalidraw", b"");
    let text = parse(&created)["text"].as_str().unwrap().to_owned();
    assert_eq!(
        parse(&drawing_read(b"Drawing.excalidraw", text.as_bytes()).1)["kind"],
        "json"
    );
}

#[test]
fn non_utf8_input_is_refused_by_every_drawing_call() {
    let bad = [0xff_u8, 0xfe];
    assert_eq!(drawing_read(&bad, b"{}").0, status::INVALID_UTF8);
    assert_eq!(drawing_read(b"a.excalidraw", &bad).0, status::INVALID_UTF8);
    assert_eq!(
        drawing_save(b"a.excalidraw", b"{}", &bad).0,
        status::INVALID_UTF8
    );
    assert_eq!(drawing_new(b"a.excalidraw", &bad).0, status::INVALID_UTF8);
}

#[test]
fn exported_drawing_calls_store_their_result_for_the_host() {
    let path = b"Plain.excalidraw";
    let source = JSON_FILE.as_bytes();
    // SAFETY: each slice lives for the call.
    let code =
        unsafe { pkm_drawing_read(path.as_ptr(), path.len(), source.as_ptr(), source.len()) };
    // SAFETY: the result buffer belongs to this thread and is copied at once.
    let result = unsafe { std::slice::from_raw_parts(pkm_result_ptr(), pkm_result_len()) }.to_vec();
    assert_eq!(code, status::OK);
    assert_eq!(
        result,
        drawing_read(path, source).1.into_bytes(),
        "the export answers as the safe function does"
    );

    let scene = parse(&drawing_read(path, source).1)["scene"].clone();
    let moved = moved_scene(&scene);
    // SAFETY: each slice lives for the call.
    let code = unsafe {
        pkm_drawing_save(
            path.as_ptr(),
            path.len(),
            source.as_ptr(),
            source.len(),
            moved.as_ptr(),
            moved.len(),
        )
    };
    // SAFETY: as above.
    let result = unsafe { std::slice::from_raw_parts(pkm_result_ptr(), pkm_result_len()) }.to_vec();
    assert_eq!(code, status::OK);
    assert_eq!(
        patched(JSON_FILE, &parse(&String::from_utf8(result).unwrap())),
        patched(
            JSON_FILE,
            &parse(&drawing_save(path, source, moved.as_bytes()).1)
        )
    );

    let blank: &[u8] = b"";
    // SAFETY: an empty scene is a zero-length input.
    let code = unsafe { pkm_drawing_new(path.as_ptr(), path.len(), blank.as_ptr(), 0) };
    // SAFETY: as above.
    let result = unsafe { std::slice::from_raw_parts(pkm_result_ptr(), pkm_result_len()) }.to_vec();
    assert_eq!(code, status::OK);
    assert!(parse(&String::from_utf8(result).unwrap())["text"].is_string());
}
