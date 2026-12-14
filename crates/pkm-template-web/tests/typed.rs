//! Typed creates through the lazy template boundary give exactly what
//! desktop and MCP give for the same profile and time.

use pkm_template_web::{new_note, note_types, profile_presets, status};
use serde_json::{Value, json};

fn profile() -> Value {
    json!({"preset": "para", "nesting": 2, "structure": 2})
}

fn request(note_type: &str, title: &str, metadata: Value) -> Vec<u8> {
    json!({
        "profile": profile(),
        "type": note_type,
        "title": title,
        "now": {"year": 2026, "month": 3, "day": 7, "hour": 9, "minute": 5},
        "metadata": metadata,
    })
    .to_string()
    .into_bytes()
}

#[test]
fn the_web_makes_the_same_note_as_desktop_and_mcp() {
    let folder = tempfile::tempdir().unwrap();
    let mut vault = pkm_vault_fs::Vault::open(folder.path()).unwrap();
    vault.set_profile(serde_json::from_value(profile()).unwrap());
    for (note_type, title, metadata) in [
        ("Note", "Café plans: Q1?", json!({})),
        ("Meeting", "Kickoff", json!({"attendees": ["Ana", "Bo"]})),
        ("Project", "Pump test", json!({"status": "active"})),
    ] {
        let (code, web) = new_note(&request(note_type, title, metadata.clone()));
        assert_eq!(code, status::OK, "{web}");
        let web: Value = serde_json::from_str(&web).unwrap();
        let native = vault
            .plan_note(
                "1",
                note_type,
                title,
                metadata.as_object().unwrap(),
                None,
                "2026-03-07T09:05:00+01:00",
            )
            .unwrap();
        assert_eq!(web, serde_json::to_value(&native).unwrap(), "{note_type}");
    }
}

#[test]
fn errors_carry_the_same_codes_as_mcp() {
    for (request, code) in [
        (request("Recipe", "Soup", json!({})), "unknown_type"),
        (request("Note", "???", json!({})), "invalid_title"),
        (
            request("Note", "Plan", json!({"title": "x"})),
            "invalid_metadata",
        ),
        (
            request("Note", "Plan", json!({"nested": {"a": 1}})),
            "invalid_metadata",
        ),
    ] {
        let (status_code, json) = new_note(&request);
        assert_eq!(status_code, status::PROFILE_ERROR, "{json}");
        let json: Value = serde_json::from_str(&json).unwrap();
        assert_eq!(json["code"], code, "{json}");
    }
    let (status_code, json) = new_note(b"{\"type\": 1}");
    assert_eq!(status_code, status::INVALID_REQUEST, "{json}");
}

#[test]
fn the_plain_default() {
    let (code, json) = new_note(
        json!({
            "profile": null,
            "type": "Note",
            "title": "Inbox",
            "now": {"year": 2026, "month": 12, "day": 6, "hour": 23, "minute": 59}
        })
        .to_string()
        .as_bytes(),
    );
    assert_eq!(code, status::OK, "{json}");
    let note: Value = serde_json::from_str(&json).unwrap();
    assert_eq!(note["path"], "Inbox.md");
}

#[test]
fn the_type_list() {
    let (code, json) = note_types(profile().to_string().as_bytes());
    assert_eq!(code, status::OK, "{json}");
    let types: Value = serde_json::from_str(&json).unwrap();
    let names: Vec<&str> = types["types"]
        .as_array()
        .unwrap()
        .iter()
        .map(|kind| kind["name"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"Meeting"), "{names:?}");
    let (code, _) = note_types(b"null");
    assert_eq!(code, status::OK, "the plain default has types");
    let (code, _) = note_types(
        json!({"preset": "para", "nesting": 9, "structure": 0})
            .to_string()
            .as_bytes(),
    );
    assert_eq!(code, status::PROFILE_ERROR);
}

#[test]
fn the_web_offers_the_desktops_presets() {
    let presets: Value = serde_json::from_str(&profile_presets()).unwrap();
    let names: Vec<&str> = presets["presets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|preset| preset["preset"].as_str().unwrap())
        .collect();
    let expected: Vec<String> = pkm_profile::Preset::ALL
        .iter()
        .map(|preset| {
            serde_json::to_value(preset)
                .unwrap()
                .as_str()
                .unwrap()
                .to_owned()
        })
        .collect();
    assert_eq!(names, expected);
    assert_eq!(presets["max"], pkm_profile::MAX_LEVEL);
    for (preset, value) in pkm_profile::Preset::ALL
        .iter()
        .zip(presets["presets"].as_array().unwrap())
    {
        let profile = preset.profile();
        assert_eq!(value["label"], preset.label());
        assert_eq!(value["nesting"], profile.nesting);
        assert_eq!(value["structure"], profile.structure);
    }
}
