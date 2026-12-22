//! The pure wasm-boundary contract, tested on the host: JSON shapes match the
//! native fixtures, the length-prefixed buffer is exact, and every refusal
//! writes nothing (there is nothing to write - planning is read-only).

use pkm_import_web::{prepare_request, preview_request, report_request, suggest_request};

fn folder_manifest(entries: &[(&str, &[u8])], destination: &str) -> (Vec<u8>, Vec<u8>) {
    let mut blob = Vec::new();
    let mut manifest_entries = Vec::new();
    for (path, bytes) in entries {
        let offset = blob.len();
        blob.extend_from_slice(bytes);
        manifest_entries.push(serde_json::json!({
            "path": path, "size": bytes.len(), "offset": offset, "len": bytes.len(),
        }));
    }
    let manifest = serde_json::json!({
        "source": "Picked folder", "kind": "folder", "destination": destination,
        "entries": manifest_entries,
    });
    (serde_json::to_vec(&manifest).unwrap(), blob)
}

fn json_of(result: &[u8]) -> serde_json::Value {
    let len = u32::from_le_bytes(result[0..4].try_into().unwrap()) as usize;
    assert_eq!(result.len(), 4 + len);
    serde_json::from_slice(&result[4..4 + len]).unwrap()
}

#[test]
fn preview_returns_native_probe_and_plan_shapes() {
    let (manifest, blob) = folder_manifest(
        &[
            ("Docs/Same.md", b"First\n"),
            ("Notes/Same.md", b"Second\n"),
            ("a.png", b"img"),
        ],
        "New vault",
    );
    let (status, result) = preview_request(&manifest, &blob);
    assert_eq!(status, 0);
    let value = json_of(&result);
    let probe = &value["probe"];
    assert_eq!(probe["source"], "Picked folder");
    assert_eq!(probe["kind"], "plain_markdown");
    assert_eq!(probe["counts"]["notes"], 2);
    assert_eq!(probe["counts"]["attachments"], 1);
    let plan = &value["plan"];
    assert_eq!(plan["destination"], "New vault");
    assert_eq!(plan["report_path"], "_Import report.md");
    assert_eq!(plan["files"].as_array().unwrap().len(), 3);
    assert!(plan["files"].to_string().contains("Notes/Same.md"));
}

#[test]
fn prepare_returns_plan_and_prepared_byte_map() {
    let (manifest, blob) = folder_manifest(&[("Note.md", b"# Note\r\n")], "New vault");
    let (status, preview) = preview_request(&manifest, &blob);
    assert_eq!(status, 0);
    let plan = json_of(&preview)["plan"].clone();
    let (status, result) = prepare_request(&manifest, &blob, &serde_json::to_vec(&plan).unwrap());
    assert_eq!(status, 0);
    let len = u32::from_le_bytes(result[0..4].try_into().unwrap()) as usize;
    let value: serde_json::Value = serde_json::from_slice(&result[4..4 + len]).unwrap();
    let files = value["files"].as_array().unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0]["destination"], "Note.md");
    assert_eq!(files[0]["bytes_offset"], 0);
    assert_eq!(files[0]["bytes_len"], 8);
    assert_eq!(&result[4 + len..], b"# Note\r\n");
}

#[test]
fn a_stale_expected_plan_is_refused_with_status_five() {
    let (manifest, blob) = folder_manifest(&[("Note.md", b"# One\n")], "New vault");
    let (_, preview) = preview_request(&manifest, &blob);
    let expected = json_of(&preview)["plan"].clone();
    let (fresh_manifest, fresh_blob) = folder_manifest(
        &[("Note.md", b"# Two\n"), ("Extra.md", b"# Extra\n")],
        "New vault",
    );
    let (status, result) = prepare_request(
        &fresh_manifest,
        &fresh_blob,
        &serde_json::to_vec(&expected).unwrap(),
    );
    assert_eq!(status, 5);
    let value = json_of(&result);
    assert_eq!(value["error"], "refused");
    assert!(
        value["message"].as_str().unwrap().contains("stale"),
        "{value}"
    );
}

#[test]
fn malformed_and_unsafe_manifests_are_refused() {
    let (status, result) = preview_request(b"not json", b"");
    assert_eq!(status, 5);
    assert_eq!(json_of(&result)["error"], "refused");

    let manifest = serde_json::json!({
        "source": "Picked", "kind": "folder", "destination": "New vault",
        "entries": [{"path": "../escape.md", "size": 1, "offset": 0, "len": 1}],
    });
    let (status, result) = preview_request(&serde_json::to_vec(&manifest).unwrap(), b"x");
    assert_eq!(status, 5);
    assert!(
        json_of(&result)["message"]
            .as_str()
            .unwrap()
            .contains("unsafe"),
        "{}",
        String::from_utf8_lossy(&result)
    );
}

#[test]
fn report_returns_the_native_run_result_shape() {
    let (manifest, blob) =
        folder_manifest(&[("Note.md", b"# Note\n"), ("a.png", b"img")], "New vault");
    let (_, preview) = preview_request(&manifest, &blob);
    let plan = json_of(&preview)["plan"].clone();
    let (status, result) = report_request(&serde_json::to_vec(&plan).unwrap(), b"[]");
    assert_eq!(status, 0);
    let value = json_of(&result);
    assert_eq!(value["destination"], "New vault");
    assert_eq!(value["notes_written"], 2);
    assert_eq!(value["attachments_written"], 1);
    assert_eq!(value["report_path"], "_Import report.md");
    let text = value["report_text"].as_str().unwrap();
    assert!(text.contains("# Import report"));
    assert!(text.contains("Note.md"));
    assert!(text.contains("a.png"));
}

/// A manifest names every file; only the text the planner reads is sent.
/// The rest is copied by the browser itself, however large it is.
#[test]
fn files_that_are_not_sent_are_copied_by_the_browser() {
    const MIB: usize = 1024 * 1024;
    let entries = serde_json::json!([
        { "path": ".obsidian/app.json", "size": 4 },
        { "path": ".obsidian/config.json", "size": 4, "skip": "unreadable" },
        { "path": ".git/HEAD", "size": 8 },
        { "path": "Thumbs.db", "size": 8 },
        { "path": "Note.md", "size": 5, "offset": 0, "len": 5 },
        { "path": "oversized.md", "size": 11 * MIB },
        { "path": "film.mp4", "size": 900 * MIB },
    ]);
    let manifest = |choices: bool| {
        let mut manifest = serde_json::json!({
            "source": "Picked", "kind": "folder", "destination": "New vault",
            "entries": entries,
        });
        if choices {
            manifest["choices"] = serde_json::json!({ "types": [] });
        }
        serde_json::to_vec(&manifest).unwrap()
    };
    for choices in [false, true] {
        let manifest = manifest(choices);
        let (status, raw) = preview_request(&manifest, b"Hello");
        assert_eq!(status, 0);
        let value = json_of(&raw);
        assert_eq!(value["probe"]["kind"], "obsidian_vault");
        assert_eq!(value["probe"]["skipped"].as_array().unwrap().len(), 4);
        let plan = serde_json::to_vec(&value["plan"]).unwrap();
        let (status, raw) = prepare_request(&manifest, b"Hello", &plan);
        assert_eq!(status, 0);
        let len = u32::from_le_bytes(raw[0..4].try_into().unwrap()) as usize;
        let value: serde_json::Value = serde_json::from_slice(&raw[4..4 + len]).unwrap();
        let copied: Vec<&str> = value["files"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|file| file["bytes_offset"].is_null())
            .map(|file| file["source"].as_str().unwrap())
            .collect();
        assert_eq!(copied.len(), 2, "{copied:?}");
        assert!(copied.contains(&"oversized.md") && copied.contains(&"film.mp4"));
    }
}

/// The browser's suggestion, answer, preview, run and report in one line.
#[test]
fn suggestions_become_a_plan_and_a_report() {
    let (manifest, blob) = folder_manifest(
        &[
            (".obsidian/daily-notes.json", b"{\"folder\":\"Log\"}"),
            ("Log/2026-03-07.md", b"Met [[Ada]]\n"),
            ("People/Ada.md", b""),
        ],
        "New vault",
    );
    let (status, raw) = suggest_request(&manifest, &blob);
    assert_eq!(status, 0);
    let value = json_of(&raw);
    assert_eq!(value["probe"]["counts"]["notes"], 2);
    let types = value["suggestions"]["types"].as_array().unwrap();
    let names: Vec<&str> = types
        .iter()
        .map(|kind| kind["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Daily", "Person"]);
    let mut manifest: serde_json::Value = serde_json::from_slice(&manifest).unwrap();
    manifest["choices"] = serde_json::json!({ "types": [
        { "name": "Friend", "from": [{ "suggestion": "person" }] },
    ]});
    let manifest = serde_json::to_vec(&manifest).unwrap();
    let (status, raw) = preview_request(&manifest, &blob);
    assert_eq!(status, 0);
    let plan = serde_json::to_vec(&json_of(&raw)["plan"]).unwrap();
    let (status, _) = prepare_request(&manifest, &blob, &plan);
    assert_eq!(status, 0);
    let failures = br#"[{"path":"Friends/Ada.md","reason":"write failed: full"}]"#;
    let (status, raw) = report_request(&plan, failures);
    assert_eq!(status, 0);
    let run = json_of(&raw);
    let table = run["changes_text"].as_str().unwrap();
    assert!(
        table.contains("People/Ada.md,Friends/Ada.md,Friend,write failed: full"),
        "{table}"
    );
    assert_eq!(run["notes_written"], 2);
}

/// A path on a host-prefilled `skip` entry is still validated: an unsafe
/// manifest is refused before planning, never silently skipped.
#[test]
fn unsafe_prefilled_skip_path_is_refused() {
    let manifest = serde_json::to_vec(&serde_json::json!({
        "source": "Picked", "kind": "folder", "destination": "New vault",
        "entries": [{ "path": "../escape.md", "size": 1, "skip": "unreadable" }],
    }))
    .unwrap();
    let (status, raw) = preview_request(&manifest, &[]);
    assert_eq!(status, 5);
    assert!(
        json_of(&raw)["message"]
            .as_str()
            .unwrap()
            .contains("unsafe")
    );
}
