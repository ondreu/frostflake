//! Typed creates (`create_note` batch items) on a synthetic vault.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

use pkm_profile::Profile;
use pkm_vault_fs::{BatchRequest, Vault, VaultError};
use serde_json::{Value, json};

const KEPT: &str = "\u{feff}# Kept\r\n\r\nUntouched bytes.\r\n";

struct Fixture {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("Research")).unwrap();
    fs::write(root.path().join("Research/Kept.md"), KEPT).unwrap();
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    Fixture { root, state }
}

/// Meetings in dated folders, with a required list of attendees.
fn profile() -> Profile {
    serde_json::from_value(json!({
        "preset": "kepano",
        "nesting": 0,
        "structure": 0,
        "custom_types": [{
            "name": "Meeting",
            "folder": "Meetings/{{year}}/{{month}}",
            "file_name": "{{date}} {{title}}",
            "metadata": [["date", "{{date}}"], ["attendees", []]],
            "required": ["attendees"],
            "template": "## Notes\n",
        }],
    }))
    .unwrap()
}

fn open(fixture: &Fixture) -> Vault {
    let mut vault =
        Vault::open_with_batch_state(fixture.root.path(), fixture.state.path().join("batch"))
            .unwrap();
    vault.set_profile(profile());
    vault
}

fn snapshot(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut files = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let key = path.strip_prefix(root).unwrap().to_path_buf();
            if path.is_dir() {
                files.insert(key, Vec::new());
                stack.push(path);
            } else {
                files.insert(key, fs::read(&path).unwrap());
            }
        }
    }
    files
}

fn request(batch_id: &str, metadata: Value) -> BatchRequest {
    serde_json::from_value(json!({
        "batch_id": batch_id,
        "now": "2026-03-07T09:05:00+01:00[Europe/Prague]",
        "items": [{"item_id": "meeting", "operation": {
            "kind": "create_note", "note_type": "Meeting", "title": "Standup",
            "metadata": metadata,
        }}]
    }))
    .unwrap()
}

fn code(error: VaultError) -> &'static str {
    match error {
        VaultError::NoteType { code, .. } => code,
        other => panic!("expected a note type error, got {other}"),
    }
}

#[test]
fn a_meeting_lands_in_new_dated_folders_and_nothing_else_changes() {
    let fixture = fixture();
    let vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    let request = request("m1", json!({"attendees": ["Ada", "Lin"]}));
    let path = "Meetings/2026/03/2026-03-07 Standup.md";

    let preview = serde_json::to_value(vault.preview_batch(&request).unwrap()).unwrap();
    assert_eq!(preview["items"][0]["status"], "would_apply", "{preview}");
    assert_eq!(preview["items"][0]["path"], path, "{preview}");
    assert_eq!(
        snapshot(fixture.root.path()),
        before,
        "a preview writes nothing"
    );

    let result = serde_json::to_value(vault.apply_batch(request).unwrap()).unwrap();
    assert_eq!(result["items"][0]["status"], "applied", "{result}");
    assert_eq!(result["items"][0]["path"], path, "{result}");
    let written = fs::read_to_string(fixture.root.path().join(path)).unwrap();
    assert!(written.starts_with("---\n"), "{written}");
    assert!(written.contains("date: 2026-03-07\n"), "{written}");
    assert!(
        written.contains("attendees:\n  - Ada\n  - Lin\n"),
        "{written}"
    );
    assert!(written.contains("## Notes\n"), "{written}");

    let mut after = snapshot(fixture.root.path());
    for folder in ["Meetings", "Meetings/2026", "Meetings/2026/03"] {
        assert_eq!(
            after.remove(Path::new(folder)),
            Some(Vec::new()),
            "{folder}"
        );
    }
    assert!(after.remove(Path::new(path)).is_some());
    assert_eq!(after, before, "every other byte stays");

    // A resend reports the same outcome and writes nothing more.
    let again = serde_json::to_value(
        vault
            .apply_batch(self::request("m1", json!({"attendees": ["Ada", "Lin"]})))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(again["items"][0]["path"], path, "{again}");
    assert_eq!(
        fs::read_to_string(fixture.root.path().join(path)).unwrap(),
        written
    );
}

#[test]
fn a_missing_required_property_rejects_the_batch_before_any_folder_exists() {
    let fixture = fixture();
    let vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    let error = vault.apply_batch(request("m2", json!({}))).err().unwrap();
    assert_eq!(code(error), "missing_required");
    let error = vault
        .apply_batch(request("m3", json!({"attendees": ["Ada"], "room": "4"})))
        .err()
        .unwrap();
    assert_eq!(code(error), "invalid_metadata");
    let error = vault
        .apply_batch(request(
            "m4",
            json!({"attendees": ["Ada"], "title": "Other"}),
        ))
        .err()
        .unwrap();
    assert_eq!(code(error), "invalid_metadata");
    assert_eq!(snapshot(fixture.root.path()), before);
}

#[test]
fn a_note_of_the_same_name_in_the_same_folder_is_never_duplicated() {
    let fixture = fixture();
    fs::create_dir_all(fixture.root.path().join("Meetings/2026/03")).unwrap();
    fs::write(
        fixture
            .root
            .path()
            .join("Meetings/2026/03/2026-03-07 standup.md"),
        "Earlier.\n",
    )
    .unwrap();
    let vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    let result = serde_json::to_value(
        vault
            .apply_batch(request("m5", json!({"attendees": ["Ada"]})))
            .unwrap(),
    )
    .unwrap();
    let item = &result["items"][0];
    assert_eq!(item["status"], "rejected", "{result}");
    assert_eq!(item["reason"], "case_collision", "{result}");
    assert_eq!(
        item["related_path"],
        "Meetings/2026/03/2026-03-07 standup.md"
    );
    assert_eq!(snapshot(fixture.root.path()), before, "no folder or note");
}

#[test]
fn a_folder_named_like_a_missing_one_is_not_duplicated() {
    let fixture = fixture();
    fs::create_dir(fixture.root.path().join("meetings")).unwrap();
    let vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    let result = serde_json::to_value(
        vault
            .apply_batch(request("m6", json!({"attendees": ["Ada"]})))
            .unwrap(),
    )
    .unwrap();
    let item = &result["items"][0];
    assert_eq!(item["status"], "rejected", "{result}");
    assert_eq!(item["reason"], "equivalent_folder_exists", "{result}");
    assert_eq!(item["related_path"], "meetings", "{result}");
    assert_eq!(snapshot(fixture.root.path()), before);
}

#[cfg(unix)]
#[test]
fn a_typed_create_does_not_follow_a_symlinked_folder() {
    let fixture = fixture();
    let outside = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(outside.path(), fixture.root.path().join("Meetings")).unwrap();
    let vault = open(&fixture);
    let result = vault.apply_batch(request("m7", json!({"attendees": ["Ada"]})));
    let rejected = match result {
        Ok(result) => serde_json::to_value(result).unwrap()["items"][0]["status"] == "rejected",
        Err(_) => true,
    };
    assert!(rejected);
    assert_eq!(
        fs::read_dir(outside.path()).unwrap().count(),
        0,
        "nothing outside"
    );
}

#[test]
fn an_unknown_type_or_bad_time_is_refused() {
    let fixture = fixture();
    let vault = open(&fixture);
    let mut unknown = request("m8", json!({}));
    unknown.items[0].operation = serde_json::from_value(
        json!({"kind": "create_note", "note_type": "Recipe", "title": "Soup"}),
    )
    .unwrap();
    assert_eq!(
        code(vault.apply_batch(unknown).err().unwrap()),
        "unknown_type"
    );
    let mut no_offset = request("m9", json!({"attendees": ["Ada"]}));
    no_offset.now = Some("2026-03-07T09:05:00".into());
    assert_eq!(
        code(vault.apply_batch(no_offset).err().unwrap()),
        "invalid_now"
    );
    let mut wrong_path = request("m10", json!({"attendees": ["Ada"]}));
    wrong_path.items[0].path = "Research/Standup.md".into();
    assert_eq!(
        code(vault.apply_batch(wrong_path).err().unwrap()),
        "path_mismatch"
    );
}
