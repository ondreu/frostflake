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
