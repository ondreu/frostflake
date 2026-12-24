//! Setting up serverless sync from an app; pairing is in `pair.rs`.

use std::fs;

use pkm_mesh_native::{
    config::MeshConfig,
    setup::{KitDraft, suggested_device_name},
    state::MeshState,
};
use tempfile::TempDir;

#[test]
fn the_recovery_kit_is_shown_challenged_and_saved_privately() {
    let draft = KitDraft::new();
    assert_eq!(draft.words().len(), 24);
    let positions = draft.challenge();
    assert_eq!(positions.len(), 3);
    assert!(positions[0] < positions[1] && positions[1] < positions[2]);
    let words = draft.words();
    let answers: Vec<String> = positions
        .iter()
        .map(|position| format!("  {} ", words[*position].to_uppercase()))
        .collect();
    assert!(draft.confirms(&answers));
    let mut wrong = answers.clone();
    wrong[0] = "not-a-recovery-word".into();
    assert!(!draft.confirms(&wrong));

    let root = TempDir::new().unwrap();
    let file = root.path().join("recovery.txt");
    draft.save(&file).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        assert_eq!(fs::metadata(&file).unwrap().mode() & 0o777, 0o600);
    }
    let text = fs::read_to_string(&file).unwrap();
    assert!(text.contains("recovery kit"));
    assert!(text.contains(&words.join(" ")));
    assert!(draft.save(&file).is_err());

    let state_dir = root.path().join("state");
    let state = draft.create_group(&state_dir, "Member").unwrap();
    drop(state);
    assert!(MeshState::exists(&state_dir));
}

#[test]
fn the_app_settings_round_trip_with_a_private_file_and_relative_state() {
    let root = TempDir::new().unwrap();
    let file = root.path().join("config").join("mesh.json");
    let config = MeshConfig::for_app();
    config.save(&file).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        assert_eq!(fs::metadata(&file).unwrap().mode() & 0o777, 0o600);
        assert_eq!(
            fs::metadata(file.parent().unwrap()).unwrap().mode() & 0o777,
            0o700
        );
    }
    let raw = fs::read_to_string(&file).unwrap();
    assert!(raw.contains("\"state\":\"mesh\""), "{raw}");
    assert!(!raw.contains("peers"));
    let loaded = MeshConfig::load(&file).unwrap();
    assert_eq!(loaded.state, file.parent().unwrap().join("mesh"));
    assert_eq!(loaded.listen, "0.0.0.0:0");
    assert_eq!(loaded.discover, Some(7421));
    assert_eq!(loaded.interval, 30);
    assert!(loaded.peers.is_empty());
    loaded.save(&file).unwrap();
    assert!(
        fs::read_to_string(&file)
            .unwrap()
            .contains("\"state\":\"mesh\"")
    );
}

#[test]
fn a_device_name_is_short_and_safe_to_show() {
    let name = suggested_device_name();
    assert!(!name.is_empty());
    assert!(name.len() <= pkm_mesh::handshake::MAX_NAME);
    assert!(!name.chars().any(char::is_control));
}
