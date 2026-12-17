//! The pure wasm-boundary contract, tested on the host: JSON shapes match the
//! native fixtures, the length-prefixed buffer is exact, and every refusal
//! writes nothing (there is nothing to write - planning is read-only).

use pkm_import_web::{prepare_request, preview_request, report_request};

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
    assert!(plan["files"].to_string().contains("Same 1.md"));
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
    let skipped = serde_json::json!([]);
    let written = serde_json::json!(["Note.md", "a.png"]);
    let (status, result) = report_request(
        &serde_json::to_vec(&plan).unwrap(),
        &serde_json::to_vec(&skipped).unwrap(),
        &serde_json::to_vec(&written).unwrap(),
    );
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

/// A size-only manifest exercises the pure declared-size rules with no real
/// bytes: hidden paths are skipped but still detected, >10 MiB is
/// `too_large`, and the 21st 10 MiB item is `size_limit`.
#[test]
fn hidden_and_declared_size_entries_are_skipped_in_preview_and_prepare() {
    const MIB: usize = 1024 * 1024;
    let mut entries = vec![
        serde_json::json!({ "path": ".obsidian/app.json", "size": 4 }),
        serde_json::json!({ "path": ".obsidian/config.json", "size": 4, "skip": "unreadable" }),
        serde_json::json!({ "path": ".git/HEAD", "size": 8 }),
        serde_json::json!({ "path": ".hidden/note.md", "size": 8 }),
        serde_json::json!({ "path": "Thumbs.db", "size": 8 }),
        serde_json::json!({ "path": "Note.md", "size": 10 * MIB }),
        serde_json::json!({ "path": "oversized.md", "size": 10 * MIB + 1 }),
        serde_json::json!({ "path": "oversized.png", "size": 10 * MIB + 1 }),
    ];
    for at in 0..20 {
        entries.push(serde_json::json!({
            "path": format!("att-{at:02}.png"), "size": 10 * MIB,
        }));
    }
    let manifest = serde_json::to_vec(&serde_json::json!({
        "source": "Picked", "kind": "folder", "destination": "New vault",
        "entries": entries,
    }))
    .unwrap();

    let (status, raw) = preview_request(&manifest, &[]);
    assert_eq!(status, 0);
    let value = json_of(&raw);
    assert_eq!(value["probe"]["kind"], "obsidian_vault");
    let plan = &value["plan"];
    let files = plan["files"].as_array().unwrap();
    assert_eq!(files.len(), 20, "{plan}");
    assert!(!files.iter().any(|file| file["source"] == "oversized.md"
        || file["source"] == "oversized.png"
        || file["source"] == "att-19.png"));
    let reasons = |values: &serde_json::Value| {
        values
            .as_array()
            .unwrap()
            .iter()
            .map(|skip| {
                (
                    skip["path"].as_str().unwrap().to_owned(),
                    skip["reason"].as_str().unwrap().to_owned(),
                )
            })
            .collect::<Vec<(String, String)>>()
    };
    let probe_skips = reasons(&value["probe"]["skipped"]);
    let has_skip = |path: &str, reason: &str| {
        probe_skips
            .iter()
            .any(|(found_path, found_reason)| found_path == path && found_reason == reason)
    };
    assert!(has_skip(".obsidian/app.json", "hidden_or_system"));
    assert!(has_skip(".git/HEAD", "hidden_or_system"));
    assert!(has_skip(".hidden/note.md", "hidden_or_system"));
    assert!(has_skip("Thumbs.db", "hidden_or_system"));
    assert!(has_skip(".obsidian/config.json", "unreadable"));
    assert!(has_skip("oversized.md", "too_large"));
    assert!(has_skip("oversized.png", "too_large"));
    assert!(has_skip("att-19.png", "size_limit"));

    let (status, raw) = prepare_request(&manifest, &[], &serde_json::to_vec(plan).unwrap());
    assert_eq!(status, 0);
    let value = json_of(&raw);
    let files = value["files"].as_array().unwrap();
    assert_eq!(files.len(), 20);
    assert!(
        files
            .iter()
            .all(|file| file["kind"] != "attachment" || file["bytes_offset"].is_null()),
        "attachment bytes must stay in the browser"
    );
    assert_eq!(value["plan"]["skipped"].as_array().unwrap().len(), 8);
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
