//! Objects on a synthetic vault: creation through the batch path, the type's
//! base, collisions, read-only clients, and missing templates.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

use pkm_vault_fs::{BaseOutcome, FolderScope, Vault, VaultError};

const NOW: &str = "2026-03-07T09:05:00+01:00";
const NOW_MS: i64 = 20_794 * 86_400_000;

const TYPES: &str = r#"{
  "version": 1,
  "types": [
    {
      "name": "Person",
      "icon": "user",
      "folder": "People",
      "template": "Templates/Person.md",
      "properties": [
        { "key": "company", "kind": "text" },
        { "key": "active", "kind": "checkbox", "default": true },
        { "key": "project", "kind": "link", "target": "Project" }
      ],
      "view": { "kind": "table", "name": "People", "columns": ["company", "active"] }
    },
    { "name": "Project", "folder": "Projects", "template": "Templates/Project.md" }
  ]
}"#;

struct Fixture {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("Templates")).unwrap();
    fs::create_dir(root.path().join(".frostflake")).unwrap();
    fs::write(root.path().join(".frostflake/types.json"), TYPES).unwrap();
    fs::write(
        root.path().join("Templates/Person.md"),
        "---\ncompany: {{company}}\n---\n# {{title}}\n\nNotes.\n",
    )
    .unwrap();
    fs::write(
        root.path().join("Templates/Project.md"),
        "---\n---\n# {{title}}\n",
    )
    .unwrap();
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    Fixture { root, state }
}

fn open(fixture: &Fixture) -> Vault {
    Vault::open_with_batch_state(fixture.root.path(), fixture.state.path().join("batch")).unwrap()
}

fn vars(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs
        .iter()
        .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
        .collect()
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

fn code(error: VaultError) -> &'static str {
    error.code()
}

#[test]
fn an_object_is_created_through_the_batch_and_its_base_lists_it() {
    let fixture = fixture();
    let vault = open(&fixture);
    let created = vault
        .create_object(
            "objects-1",
            "Person",
            "Ada Lovelace",
            NOW,
            &vars(&[("company", "Acme")]),
        )
        .unwrap();
    assert_eq!(created.path, "People/Ada Lovelace.md");
    assert!(!created.revision.is_empty());
    let note = fs::read_to_string(fixture.root.path().join(&created.path)).unwrap();
    assert!(note.contains("type: Person\n"), "{note}");
    assert!(note.contains("company: Acme\n"), "{note}");
    assert!(note.contains("# Ada Lovelace\n"), "{note}");
    match &created.base {
        BaseOutcome::Created { path, revision } => {
            assert_eq!(path, "Person.base");
            assert!(!revision.is_empty());
        }
        other => panic!("expected a created base, got {other:?}"),
    }
    let base = fs::read_to_string(fixture.root.path().join("Person.base")).unwrap();
    assert!(base.contains("type == \"Person\""), "{base}");

    // The base is a real base: it parses and lists the object.
    let result = vault
        .query_base(Some("Person.base"), 0, NOW_MS, 60)
        .unwrap();
    assert_eq!(result.total, 1);
    assert_eq!(result.groups[0].rows[0].path, "People/Ada Lovelace.md");

    // A resend with the same batch ID writes nothing and reports the same
    // note; the base is unchanged.
    let before = snapshot(fixture.root.path());
    let again = vault
        .create_object(
            "objects-1",
            "Person",
            "Ada Lovelace",
            NOW,
            &vars(&[("company", "Acme")]),
        )
        .unwrap();
    assert_eq!(again.path, created.path);
    assert_eq!(again.revision, created.revision);
    assert_eq!(
        again.base,
        BaseOutcome::Unchanged {
            path: "Person.base".into()
        }
    );
    assert_eq!(
        snapshot(fixture.root.path()),
        before,
        "a resend writes no bytes"
    );
}

#[test]
fn a_taken_name_is_a_collision_and_writes_nothing() {
    let fixture = fixture();
    fs::create_dir(fixture.root.path().join("People")).unwrap();
    fs::write(
        fixture.root.path().join("People/Ada.md"),
        "Mine, not the app's.\n",
    )
    .unwrap();
    let vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    let error = vault
        .create_object("objects-2", "Person", "Ada", NOW, &BTreeMap::new())
        .unwrap_err();
    assert_eq!(code(error), "exists");
    assert_eq!(snapshot(fixture.root.path()), before, "nothing was written");
    assert!(!fixture.root.path().join("Person.base").exists());
}

#[test]
fn a_name_that_differs_only_by_case_elsewhere_is_a_collision() {
    let fixture = fixture();
    fs::create_dir(fixture.root.path().join("Research")).unwrap();
    fs::write(fixture.root.path().join("Research/ada.md"), "Earlier.\n").unwrap();
    let vault = open(&fixture);
    let error = vault
        .create_object("objects-3", "Person", "Ada", NOW, &BTreeMap::new())
        .unwrap_err();
    assert_eq!(code(error), "equivalent_exists");
    assert!(!fixture.root.path().join("People").exists());
}

#[test]
fn a_read_only_client_cannot_create_an_object() {
    let fixture = fixture();
    let mut vault = open(&fixture);
    vault
        .set_scopes(
            Some(FolderScope::new(&[""]).unwrap()),
            Some(FolderScope::new(&["Archive"]).unwrap()),
        )
        .unwrap();
    let before = snapshot(fixture.root.path());
    let error = vault
        .create_object("objects-4", "Person", "Ada", NOW, &BTreeMap::new())
        .unwrap_err();
    assert_eq!(code(error), "out_of_scope");
    assert_eq!(snapshot(fixture.root.path()), before, "nothing was written");
}

#[test]
fn a_missing_template_is_refused_before_anything_is_written() {
    let fixture = fixture();
    fs::write(
        fixture.root.path().join(".frostflake/types.json"),
        r#"{"version": 1, "types": [{"name": "Person", "folder": "People", "template": "Templates/Missing.md"}]}"#,
    )
    .unwrap();
    let vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    let error = vault
        .create_object("objects-5", "Person", "Ada", NOW, &BTreeMap::new())
        .unwrap_err();
    assert_eq!(code(error), "missing_template");
    assert_eq!(snapshot(fixture.root.path()), before, "nothing was written");
}

#[test]
fn a_hand_edited_base_is_reported_not_overwritten() {
    let fixture = fixture();
    let custom = "filters: 'type == \"Person\"'\nviews:\n  - type: list\n    name: My own view\n";
    fs::write(fixture.root.path().join("Person.base"), custom).unwrap();
    let vault = open(&fixture);
    let created = vault
        .create_object("objects-6", "Person", "Ada", NOW, &BTreeMap::new())
        .unwrap();
    assert_eq!(
        created.base,
        BaseOutcome::Modified {
            path: "Person.base".into()
        }
    );
    assert_eq!(
        fs::read_to_string(fixture.root.path().join("Person.base")).unwrap(),
        custom,
        "a hand-edited base is the user's file"
    );
    assert!(fixture.root.path().join("People/Ada.md").exists());
}

#[test]
fn a_vault_without_type_definitions_has_no_objects() {
    let fixture = fixture();
    fs::remove_file(fixture.root.path().join(".frostflake/types.json")).unwrap();
    let vault = open(&fixture);
    let error = vault
        .create_object("objects-7", "Person", "Ada", NOW, &BTreeMap::new())
        .unwrap_err();
    assert_eq!(code(error), "unknown_type");
}

#[test]
fn broken_type_definitions_are_a_typed_error() {
    let fixture = fixture();
    fs::write(fixture.root.path().join(".frostflake/types.json"), "{oops").unwrap();
    let vault = open(&fixture);
    let error = vault
        .create_object("objects-8", "Person", "Ada", NOW, &BTreeMap::new())
        .unwrap_err();
    assert_eq!(code(error), "invalid_json");
}

/// Two minutes apart is long enough for a caller that defaulted `now` to
/// produce a different request; the first attempt's time must win.
#[test]
fn a_late_resend_of_an_object_replays_the_first_result() {
    let fixture = fixture();
    let vault = open(&fixture);
    let created = vault
        .create_object(
            "objects-replay",
            "Person",
            "Ada Lovelace",
            NOW,
            &vars(&[("company", "Acme")]),
        )
        .unwrap();
    let before = snapshot(fixture.root.path());
    let note_before = fs::read(fixture.root.path().join(&created.path)).unwrap();

    let again = vault
        .create_object(
            "objects-replay",
            "Person",
            "Ada Lovelace",
            "2026-03-07T09:07:00+01:00",
            &vars(&[("company", "Acme")]),
        )
        .unwrap();

    assert_eq!(again.path, created.path);
    assert_eq!(again.revision, created.revision);
    assert_eq!(
        again.base,
        BaseOutcome::Unchanged {
            path: "Person.base".into()
        }
    );
    assert_eq!(
        fs::read(fixture.root.path().join(&created.path)).unwrap(),
        note_before,
        "the note's bytes do not change"
    );
    assert_eq!(
        snapshot(fixture.root.path()),
        before,
        "a late resend writes no bytes"
    );
}

#[test]
fn a_resend_of_an_object_with_a_different_title_is_refused() {
    let fixture = fixture();
    let vault = open(&fixture);
    vault
        .create_object(
            "objects-different",
            "Person",
            "Ada Lovelace",
            NOW,
            &vars(&[("company", "Acme")]),
        )
        .unwrap();
    let before = snapshot(fixture.root.path());

    let error = vault
        .create_object(
            "objects-different",
            "Person",
            "Grace Hopper",
            NOW,
            &vars(&[("company", "Acme")]),
        )
        .unwrap_err();

    assert_eq!(code(error), "idempotency_key_reuse");
    assert_eq!(snapshot(fixture.root.path()), before, "nothing was written");
}

const TYPES_PATH: &str = ".frostflake/types.json";

const SMALL: &str = "{\n  \"version\": 1,\n  \"types\": [\n    { \"name\": \"Book\", \"folder\": \"Books\", \"template\": \"Templates/Book.md\" }\n  ]\n}\n";

fn types_bytes(fixture: &Fixture) -> Vec<u8> {
    fs::read(fixture.root.path().join(TYPES_PATH)).unwrap()
}

#[test]
fn the_types_file_is_read_raw_with_its_revision() {
    let fixture = fixture();
    let vault = open(&fixture);
    let (source, revision) = vault.object_types_file().unwrap();
    assert_eq!(source.as_deref(), Some(TYPES));
    let revision = revision.unwrap();
    assert_eq!(revision.len(), 64);
    // A hand-broken file is still shown, not refused.
    fs::write(fixture.root.path().join(TYPES_PATH), "{ nope").unwrap();
    assert_eq!(
        vault.object_types_file().unwrap().0.as_deref(),
        Some("{ nope")
    );
    // No file: both none.
    fs::remove_dir_all(fixture.root.path().join(".frostflake")).unwrap();
    assert_eq!(vault.object_types_file().unwrap(), (None, None));
}

/// Child of [`a_failed_vault_folder_sync_refuses_to_create_the_types_file`].
/// It runs only when the parent names its vault, so it is a no-op alone.
#[test]
#[ignore]
fn child_saves_types() -> Result<(), Box<dyn std::error::Error>> {
    let Some(root) = std::env::var_os("PKM_OC_TYPES_CHILD_ROOT") else {
        return Ok(());
    };
    let vault = Vault::open(root)?;
    let _ = vault.save_object_types(SMALL, None, true);
    Ok(())
}

/// Saving `types.json` into a vault with no `.frostflake` folder creates
/// the folder in the vault root; that creation must be synced before the
/// file goes in, or a crash can drop the folder (and the file with it)
/// after the save reported success. With the sync failed at the
/// `types_folder` point, the save is refused and no file appears.
#[cfg(debug_assertions)]
#[test]
fn a_failed_vault_folder_sync_refuses_to_create_the_types_file()
-> Result<(), Box<dyn std::error::Error>> {
    let root = tempfile::tempdir()?;
    let vault_path = root.path();
    let output = std::process::Command::new(std::env::current_exe()?)
        .args([
            "--ignored",
            "--exact",
            "child_saves_types",
            "--nocapture",
            "--test-threads=1",
        ])
        .env("PKM_OC_TYPES_CHILD_ROOT", vault_path)
        .env("PKM_TEST_FAIL_SYNC", "types_folder")
        .output()?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("failing sync point types_folder"),
        "the child must fail the folder sync, not fail elsewhere: {stderr}"
    );
    assert!(
        !vault_path.join(".frostflake/types.json").exists(),
        "no types file may appear when the folder sync failed"
    );
    Ok(())
}

#[test]
fn saving_creates_the_types_file_and_its_folder_when_missing() {
    let fixture = fixture();
    fs::remove_dir_all(fixture.root.path().join(".frostflake")).unwrap();
    let vault = open(&fixture);
    let revision = vault.save_object_types(SMALL, None, true).unwrap();
    assert_eq!(types_bytes(&fixture), SMALL.as_bytes());
    let (source, read) = vault.object_types_file().unwrap();
    assert_eq!(source.as_deref(), Some(SMALL));
    assert_eq!(read.as_deref(), Some(revision.as_str()));
    assert_eq!(vault.object_types().unwrap().types[0].name, "Book");
    // Creating again, with no revision, is a conflict.
    let error = vault.save_object_types(TYPES, None, true).unwrap_err();
    assert_eq!(code(error), "conflict");
    assert_eq!(types_bytes(&fixture), SMALL.as_bytes());
}

#[test]
fn saving_replaces_the_file_at_the_right_revision_with_exact_bytes() {
    let fixture = fixture();
    let vault = open(&fixture);
    let (_, revision) = vault.object_types_file().unwrap();
    let other_note = fixture.root.path().join("Templates/Person.md");
    let note_before = fs::read(&other_note).unwrap();
    let new = vault
        .save_object_types(SMALL, revision.as_deref(), true)
        .unwrap();
    assert_eq!(types_bytes(&fixture), SMALL.as_bytes());
    assert_ne!(Some(new.clone()), revision);
    assert_eq!(vault.object_types_file().unwrap().1, Some(new));
    assert_eq!(fs::read(&other_note).unwrap(), note_before);
    // No staging leftovers.
    let names: Vec<_> = fs::read_dir(fixture.root.path().join(".frostflake"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(names, ["types.json"]);
}

#[test]
fn a_stale_revision_is_a_conflict_and_leaves_the_file_alone() {
    let fixture = fixture();
    let vault = open(&fixture);
    let (_, revision) = vault.object_types_file().unwrap();
    fs::write(fixture.root.path().join(TYPES_PATH), SMALL).unwrap();
    let error = vault
        .save_object_types(TYPES, revision.as_deref(), true)
        .unwrap_err();
    match error {
        VaultError::Edit(pkm_core::EditError::StaleRevision { actual }) => {
            assert_eq!(
                Some(actual.to_string()),
                vault.object_types_file().unwrap().1
            );
        }
        other => panic!("expected a conflict, got {other:?}"),
    }
    assert_eq!(types_bytes(&fixture), SMALL.as_bytes());
    // An unparsable revision is stale too.
    let error = vault
        .save_object_types(TYPES, Some("abc"), true)
        .unwrap_err();
    assert_eq!(code(error), "conflict");
    assert_eq!(types_bytes(&fixture), SMALL.as_bytes());
}

#[test]
fn invalid_type_files_are_refused_with_stable_codes_and_write_nothing() {
    let fixture = fixture();
    let vault = open(&fixture);
    let (_, revision) = vault.object_types_file().unwrap();
    let before = snapshot(fixture.root.path());
    for (source, expected) in [
        ("{ not json", "invalid_json"),
        ("{\"version\": 2, \"types\": []}", "unsupported_version"),
        (
            "{\"version\": 1, \"types\": [{\"name\": \"a/b\", \"folder\": \"X\", \"template\": \"T.md\"}]}",
            "invalid_type",
        ),
    ] {
        let error = vault
            .save_object_types(source, revision.as_deref(), true)
            .unwrap_err();
        assert_eq!(code(error), expected, "{source}");
        assert_eq!(snapshot(fixture.root.path()), before, "{source}");
    }
}

#[test]
fn a_read_only_or_out_of_scope_client_cannot_save_the_types_file() {
    let fixture = fixture();
    let mut vault = open(&fixture);
    let (_, revision) = vault.object_types_file().unwrap();
    let before = snapshot(fixture.root.path());
    let error = vault
        .save_object_types(SMALL, revision.as_deref(), false)
        .unwrap_err();
    assert_eq!(code(error), "read_only");
    vault
        .set_scopes(
            Some(FolderScope::new(&[""]).unwrap()),
            Some(FolderScope::new(&["Archive"]).unwrap()),
        )
        .unwrap();
    let error = vault
        .save_object_types(SMALL, revision.as_deref(), true)
        .unwrap_err();
    assert_eq!(code(error), "out_of_scope");
    assert_eq!(snapshot(fixture.root.path()), before);
}

#[test]
fn the_normalized_form_the_ui_gets_round_trips_through_save() {
    let fixture = fixture();
    let vault = open(&fixture);
    let set = vault.object_types().unwrap();
    let normalized = serde_json::to_string_pretty(&set).unwrap();
    let (_, revision) = vault.object_types_file().unwrap();
    vault
        .save_object_types(&normalized, revision.as_deref(), true)
        .unwrap();
    assert_eq!(vault.object_types().unwrap(), set);
}

/// The editor's planner is called before the host writes a patch. With a
/// wrong declared kind there is no patch, so every file in the vault stays
/// byte for byte as it was.
#[test]
fn a_property_edit_with_a_wrong_declared_kind_writes_no_vault_file() {
    let fixture = fixture();
    let _vault = open(&fixture);
    let types = r#"{
  "version": 1,
  "types": [
    {
      "name": "Person",
      "folder": "People",
      "template": "Templates/Person.md",
      "properties": [{ "key": "age", "kind": "number" }]
    }
  ]
}"#;
    fs::write(fixture.root.path().join(".frostflake/types.json"), types).unwrap();
    let note = "\u{feff}---\r\ntype: Person\r\nage: 41\r\n---\r\nBody\r\n";
    let path = fixture.root.path().join("Ada.md");
    fs::write(&path, note.as_bytes()).unwrap();
    let before = snapshot(fixture.root.path());

    let request = serde_json::json!({"set": {"age": "soon"}, "types": types}).to_string();
    let error = pkm_retrieval::metadata::frontmatter_edit_json(note, &request).unwrap_err();
    assert_eq!(error, "property_kind_mismatch");
    assert_eq!(snapshot(fixture.root.path()), before);
    assert_eq!(fs::read(&path).unwrap(), note.as_bytes());
}

#[cfg(unix)]
#[test]
fn a_symlinked_settings_folder_is_not_followed() {
    let fixture = fixture();
    let outside = tempfile::tempdir().unwrap();
    fs::remove_dir_all(fixture.root.path().join(".frostflake")).unwrap();
    std::os::unix::fs::symlink(outside.path(), fixture.root.path().join(".frostflake")).unwrap();
    let vault = open(&fixture);
    assert!(vault.save_object_types(SMALL, None, true).is_err());
    assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
}

#[test]
fn ensure_object_base_creates_only_a_missing_base_and_never_overwrites() {
    let fixture = fixture();
    let vault = open(&fixture);
    // No base yet (no object was ever created): the browse action creates it.
    let created = vault.ensure_object_base("Person").unwrap();
    match &created {
        BaseOutcome::Created { path, .. } => assert_eq!(path, "Person.base"),
        other => panic!("expected a created base, got {other:?}"),
    }
    let base_path = fixture.root.path().join("Person.base");
    let generated = fs::read_to_string(&base_path).unwrap();
    assert!(generated.contains("type == \"Person\""), "{generated}");
    // A second call is unchanged and writes nothing.
    let before = snapshot(fixture.root.path());
    match vault.ensure_object_base("Person").unwrap() {
        BaseOutcome::Unchanged { path } => assert_eq!(path, "Person.base"),
        other => panic!("expected an unchanged base, got {other:?}"),
    }
    assert_eq!(snapshot(fixture.root.path()), before);
    // A hand-edited base is reported, never overwritten.
    fs::write(&base_path, format!("{generated}# mine\n")).unwrap();
    let edited_before = snapshot(fixture.root.path());
    match vault.ensure_object_base("Person").unwrap() {
        BaseOutcome::Modified { path } => assert_eq!(path, "Person.base"),
        other => panic!("expected a modified base, got {other:?}"),
    }
    assert_eq!(snapshot(fixture.root.path()), edited_before);
    // An unknown type is refused in words, with nothing written.
    let error = vault.ensure_object_base("Nobody").unwrap_err();
    assert_eq!(code(error), "unknown_type");
    assert_eq!(snapshot(fixture.root.path()), edited_before);
}
