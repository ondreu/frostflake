//! Object types and profiles stay in the main web module. The typed-create
//! parity tests moved to `pkm-template-web/tests/typed.rs` with the planners.

use pkm_web::{note_types, status};
use serde_json::{Value, json};

fn profile() -> Value {
    json!({"preset": "para", "nesting": 2, "structure": 2})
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
    let presets: Value = serde_json::from_str(&pkm_web::profile_presets()).unwrap();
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
