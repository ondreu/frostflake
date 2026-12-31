//! Objects on a synthetic vault: definitions in template frontmatter,
//! creation through the batch path, the type's base, collisions, renames,
//! and the vault-wide property-type registry.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

use pkm_vault_fs::{BaseOutcome, FolderScope, Vault, VaultError};

const NOW: &str = "2026-03-07T09:05:00+01:00";
const NOW_MS: i64 = 20_794 * 86_400_000;

const PERSON_TEMPLATE: &str = "---\ntype: Person\nfrostflake:\n  plural: People\n  icon: user\n  links:\n    project: Project\ncompany:\nactive: true\n---\n# {{title}}\n\nNotes about {{title}}.\n";

const PROJECT_TEMPLATE: &str = "---\ntype: Project\nfrostflake:\n  plural: Projects\n  icon: folder\nstatus: Todo\n---\n# {{title}}\n";

struct Fixture {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("Templates")).unwrap();
    fs::write(root.path().join("Templates/Person.md"), PERSON_TEMPLATE).unwrap();
    fs::write(root.path().join("Templates/Project.md"), PROJECT_TEMPLATE).unwrap();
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

/// The indented lines of the tiny `frostflake:` block in a template.
fn namespaced_block(template: &str) -> String {
    let mut out = String::new();
    let mut inside = false;
    for line in template.lines() {
        if line == "frostflake:" {
            inside = true;
            continue;
        }
        if inside {
            if line.starts_with(' ') {
                out.push_str(line);
                out.push('\n');
            } else {
                break;
            }
        }
    }
    out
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
    let note = fs::read_to_string(fixture.root.path().join(&created.path)).unwrap();
    assert!(note.contains("type: Person\n"), "{note}");
    assert!(note.contains("company: Acme\n"), "{note}");
    assert!(note.contains("# Ada Lovelace\n"), "{note}");
    assert!(
        !note.contains("frostflake"),
        "definition keys never leak: {note}"
    );
    match &created.base {
        BaseOutcome::Created { path, revision } => {
            assert_eq!(path, "People/Person.base");
            assert!(!revision.is_empty());
        }
        other => panic!("expected a created base, got {other:?}"),
    }
    let result = vault
        .query_base(Some("People/Person.base"), 0, NOW_MS, 60)
        .unwrap();
    assert!(
        result
            .groups
            .iter()
            .flat_map(|group| &group.rows)
            .any(|row| row.path == "People/Ada Lovelace.md"),
        "{result:?}"
    );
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
            path: "People/Person.base".into()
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
    assert!(!fixture.root.path().join("People/Person.base").exists());
}

#[test]
fn the_same_name_in_another_folder_is_a_second_object_and_links_keep_theirs() {
    let fixture = fixture();
    fs::create_dir(fixture.root.path().join("Research")).unwrap();
    let root = fixture.root.path();
    fs::write(root.join("Research/ada.md"), "Earlier.\n").unwrap();
    fs::write(
        root.join("Links.md"),
        "---\nwho: \"[[ada]]\"\n---\n[[Ada|her]] and [[Ada#Top]]\n",
    )
    .unwrap();
    let vault = open(&fixture);
    let made = vault
        .create_object("objects-3", "Person", "Ada", NOW, &BTreeMap::new())
        .unwrap();
    assert_eq!(made.path, "People/Ada.md");
    // `People/Ada.md` is shorter, so the bare name would now lead there.
    assert_eq!(
        fs::read_to_string(root.join("Links.md")).unwrap(),
        "---\nwho: \"[[Research/ada]]\"\n---\n[[Research/ada|her]] and [[Research/ada#Top]]\n"
    );
    // The same name in the same folder is refused, in any case.
    for (id, title) in [("objects-4", "Ada"), ("objects-5", "ADA")] {
        let error = vault
            .create_object(id, "Person", title, NOW, &BTreeMap::new())
            .unwrap_err();
        assert_eq!(code(error), "exists", "{title}");
    }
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
    fs::remove_file(fixture.root.path().join("Templates/Person.md")).unwrap();
    let vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    let error = vault
        .create_object("objects-5", "Person", "Ada", NOW, &BTreeMap::new())
        .unwrap_err();
    assert_eq!(code(error), "unknown_type");
    assert_eq!(snapshot(fixture.root.path()), before, "nothing was written");
}

#[test]
fn a_hand_edited_base_is_reported_not_overwritten() {
    let fixture = fixture();
    fs::create_dir(fixture.root.path().join("People")).unwrap();
    let custom = "filters: 'type == \"Person\"'\nviews:\n  - type: list\n    name: My own view\n";
    fs::write(fixture.root.path().join("People/Person.base"), custom).unwrap();
    let vault = open(&fixture);
    let created = vault
        .create_object("objects-6", "Person", "Ada", NOW, &BTreeMap::new())
        .unwrap();
    assert_eq!(
        created.base,
        BaseOutcome::Modified {
            path: "People/Person.base".into()
        }
    );
    assert_eq!(
        fs::read_to_string(fixture.root.path().join("People/Person.base")).unwrap(),
        custom
    );
    assert!(fixture.root.path().join("People/Ada.md").exists());
}

#[test]
fn a_vault_without_type_definitions_has_no_objects() {
    let fixture = fixture();
    fs::remove_file(fixture.root.path().join("Templates/Person.md")).unwrap();
    fs::remove_file(fixture.root.path().join("Templates/Project.md")).unwrap();
    let vault = open(&fixture);
    let error = vault
        .create_object("objects-7", "Person", "Ada", NOW, &BTreeMap::new())
        .unwrap_err();
    assert_eq!(code(error), "unknown_type");
}

#[test]
fn broken_type_definitions_are_a_typed_error() {
    let fixture = fixture();
    fs::write(fixture.root.path().join("Templates/Person.md"), "---\ntype: Person\nfrostflake:\n  plural: People\n  icon: \"bad icon\"\n---\n# {{title}}\n").unwrap();
    let vault = open(&fixture);
    let error = vault
        .create_object("objects-8", "Person", "Ada", NOW, &BTreeMap::new())
        .unwrap_err();
    assert_eq!(code(error), "invalid_type");
}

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
            path: "People/Person.base".into()
        }
    );
    assert_eq!(
        fs::read(fixture.root.path().join(&created.path)).unwrap(),
        note_before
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

#[test]
fn ensure_object_base_creates_only_a_missing_base_and_never_overwrites() {
    let fixture = fixture();
    let vault = open(&fixture);
    let created = vault.ensure_object_base("Person").unwrap();
    match &created {
        BaseOutcome::Created { path, .. } => assert_eq!(path, "People/Person.base"),
        other => panic!("expected a created base, got {other:?}"),
    }
    let base_path = fixture.root.path().join("People/Person.base");
    let generated = fs::read_to_string(&base_path).unwrap();
    assert!(generated.contains("type == \"Person\""), "{generated}");
    let before = snapshot(fixture.root.path());
    match vault.ensure_object_base("Person").unwrap() {
        BaseOutcome::Unchanged { path } => assert_eq!(path, "People/Person.base"),
        other => panic!("expected an unchanged base, got {other:?}"),
    }
    assert_eq!(snapshot(fixture.root.path()), before);
    fs::write(&base_path, format!("{generated}# mine\n")).unwrap();
    let edited_before = snapshot(fixture.root.path());
    match vault.ensure_object_base("Person").unwrap() {
        BaseOutcome::Modified { path } => assert_eq!(path, "People/Person.base"),
        other => panic!("expected a modified base, got {other:?}"),
    }
    assert_eq!(snapshot(fixture.root.path()), edited_before);
    let error = vault.ensure_object_base("Nobody").unwrap_err();
    assert_eq!(code(error), "unknown_type");
    assert_eq!(snapshot(fixture.root.path()), edited_before);
}

fn book_kind() -> pkm_objects::ObjectType {
    use pkm_objects::{ObjectType, Property, PropertyKind};
    ObjectType {
        name: "Book".into(),
        icon: "book".into(),
        plural: "Books".into(),
        folder: String::new(),
        file_name: "{{title}}".into(),
        template: String::new(),
        base: String::new(),
        properties: vec![
            Property {
                key: "author".into(),
                kind: PropertyKind::Text,
                target: None,
                default: None,
                ..Default::default()
            },
            Property {
                key: "status".into(),
                kind: PropertyKind::Text,
                target: None,
                default: Some(serde_json::json!("to-read")),
                ..Default::default()
            },
            Property {
                key: "rating".into(),
                kind: PropertyKind::Number,
                target: None,
                default: None,
                ..Default::default()
            },
        ],
        view: Default::default(),
        template_body: Some("# {{title}}\n\n## Summary\n".into()),
        ..Default::default()
    }
}

#[test]
fn creating_a_type_writes_the_folder_template_and_base() {
    let fixture = fixture();
    let vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    let preview = vault.create_type(book_kind(), true).unwrap();
    assert_eq!(preview.template_path, "Templates/Book.md");
    assert_eq!(preview.base, "Books/Book.base");
    assert_eq!(snapshot(fixture.root.path()), before);
    let receipt = vault.create_type(book_kind(), false).unwrap();
    assert_eq!(receipt.template, "created");
    let template = fs::read_to_string(fixture.root.path().join("Templates/Book.md")).unwrap();
    assert!(
        template.starts_with("---\ntype: Book\nfrostflake:\n"),
        "{template}"
    );
    assert!(namespaced_block(&template).contains("  plural: Books\n"));
    assert!(template.contains("status: to-read\n"), "{template}");
    assert!(template.contains("## Summary\n"), "{template}");
    let base = fs::read_to_string(fixture.root.path().join("Books/Book.base")).unwrap();
    assert!(base.contains("type == \"Book\""), "{base}");
    assert!(base.contains("- author\n"), "{base}");
    assert!(base.contains("- status\n"), "{base}");
    let created = vault
        .create_object(
            "book-1",
            "Book",
            "Dune",
            NOW,
            &vars(&[("author", "Frank Herbert")]),
        )
        .unwrap();
    assert_eq!(created.path, "Books/Dune.md");
    let note = fs::read_to_string(fixture.root.path().join("Books/Dune.md")).unwrap();
    assert!(note.contains("type: Book\n"), "{note}");
    assert!(note.contains("author: Frank Herbert\n"), "{note}");
    assert!(note.contains("status: to-read\n"), "{note}");
    assert!(note.contains("## Summary\n"), "{note}");
    assert!(!note.contains("frostflake"), "{note}");
    assert_eq!(
        created.base,
        BaseOutcome::Unchanged {
            path: "Books/Book.base".into()
        }
    );
    let result = vault
        .query_base(Some("Books/Book.base"), 0, NOW_MS, 60)
        .unwrap();
    assert!(
        result
            .groups
            .iter()
            .flat_map(|group| &group.rows)
            .any(|row| row.path == "Books/Dune.md"),
        "{result:?}"
    );
}

#[test]
fn updating_a_type_keeps_a_hand_edited_template_in_step() {
    let fixture = fixture();
    let vault = open(&fixture);
    vault.create_type(book_kind(), false).unwrap();
    let path = fixture.root.path().join("Templates/Book.md");
    let hand = fs::read_to_string(&path)
        .unwrap()
        .replace("## Summary\n", "## Summary\n\nMy own words.\n")
        .replace("rating:\n", "rating: 5\n");
    fs::write(&path, &hand).unwrap();
    let (_, revision) = vault.type_template_file("Templates/Book.md").unwrap();
    let mut next = book_kind();
    next.properties.push(pkm_objects::Property {
        key: "pages".into(),
        kind: pkm_objects::PropertyKind::Number,
        target: None,
        default: None,
        ..Default::default()
    });
    next.properties[0].key = "writer".into();
    let receipt = vault.update_type("Book", next, &revision, false).unwrap();
    assert_eq!(receipt.template, "updated");
    let synced = fs::read_to_string(&path).unwrap();
    assert!(synced.contains("rating: 5\n"), "{synced}");
    assert!(synced.contains("## Summary\n\nMy own words.\n"), "{synced}");
    assert!(synced.contains("pages:\n"), "{synced}");
    assert!(!synced.contains("\nauthor:"), "{synced}");
    let base = fs::read_to_string(fixture.root.path().join("Books/Book.base")).unwrap();
    assert!(base.contains("- pages\n"), "{base}");
}

#[test]
fn renaming_a_type_updates_notes_folder_and_base_filter() {
    let fixture = fixture();
    let vault = open(&fixture);
    vault.create_type(book_kind(), false).unwrap();
    vault
        .create_object(
            "book-2",
            "Book",
            "Dune",
            NOW,
            &vars(&[("author", "Frank Herbert")]),
        )
        .unwrap();
    let untouched = fixture.root.path().join("Templates/Person.md");
    let untouched_before = fs::read(&untouched).unwrap();
    let (_, revision) = vault.type_template_file("Templates/Book.md").unwrap();
    let preview = vault.preview_rename_type("Book", "Volume").unwrap();
    assert_eq!(preview.note_count, 1);
    assert_eq!(preview.base_path, "Volumes/Volume.base");
    let receipt = vault
        .rename_type("Book", "Volume", &revision, "rename-book", false)
        .unwrap();
    assert_eq!(receipt.notes_updated, 1);
    assert!(
        receipt.notes_skipped.is_empty(),
        "{:?}",
        receipt.notes_skipped
    );
    let note = fs::read_to_string(fixture.root.path().join("Volumes/Dune.md")).unwrap();
    assert!(note.contains("type: Volume\n"), "{note}");
    assert!(note.contains("author: Frank Herbert\n"), "{note}");
    assert!(!fixture.root.path().join("Books/Dune.md").exists());
    assert!(fixture.root.path().join("Templates/Volume.md").exists());
    assert!(fixture.root.path().join("Templates/Book.md").exists());
    let base = fs::read_to_string(fixture.root.path().join("Volumes/Volume.base")).unwrap();
    assert!(base.contains("type == \"Volume\""), "{base}");
    assert_eq!(
        fs::read(&untouched).unwrap(),
        untouched_before,
        "untouched files stay"
    );
}

#[test]
fn a_type_with_more_objects_than_one_batch_holds_is_renamed() {
    let fixture = fixture();
    let vault = open(&fixture);
    vault.create_type(book_kind(), false).unwrap();
    for number in 0..15 {
        vault
            .create_object(
                &format!("book-{number}"),
                "Book",
                &format!("Dune {number}"),
                NOW,
                &vars(&[]),
            )
            .unwrap();
    }
    let (_, revision) = vault.type_template_file("Templates/Book.md").unwrap();
    let receipt = vault
        .rename_type("Book", "Volume", &revision, "rename-many", false)
        .unwrap();
    assert_eq!(receipt.notes_updated, 15);
    assert!(
        receipt.notes_skipped.is_empty(),
        "{:?}",
        receipt.notes_skipped
    );
    for number in 0..15 {
        let path = format!("Volumes/Dune {number}.md");
        let note = fs::read_to_string(fixture.root.path().join(path)).unwrap();
        assert!(note.contains("type: Volume\n"), "{note}");
    }
}

#[test]
fn renaming_a_type_takes_the_links_of_its_notes_along_and_names_what_stays() {
    let fixture = fixture();
    let vault = open(&fixture);
    vault.create_type(book_kind(), false).unwrap();
    vault
        .create_object("dune", "Book", "Dune, one", NOW, &vars(&[]))
        .unwrap();
    let root = fixture.root.path();
    let dune = root.join("Books/Dune, one.md");
    let mut text = fs::read_to_string(&dune).unwrap();
    text.push_str("\nMe: [[Books/Dune, one]]\n");
    fs::write(&dune, text).unwrap();
    fs::write(root.join("Plan.canvas"), r#"{"nodes":[],"edges":[]}"#).unwrap();
    let hidden = "---\nreads: [[Books/Dune, one]]\n---\n";
    fs::write(root.join(".Plan.canvas.properties.md"), hidden).unwrap();
    let (_, revision) = vault.type_template_file("Templates/Book.md").unwrap();
    let receipt = vault
        .rename_type("Book", "Volume", &revision, "rename-own", false)
        .unwrap();
    let note = fs::read_to_string(root.join("Volumes/Dune, one.md")).unwrap();
    assert!(note.contains("\nMe: [[Volumes/Dune, one]]\n"), "{note}");
    // A comma in a bare link would make two entries of it.
    assert_eq!(
        fs::read_to_string(root.join(".Plan.canvas.properties.md")).unwrap(),
        hidden
    );
    assert_eq!(
        receipt.warnings,
        ["a link to Volumes/Dune, one.md in Plan.canvas could not be updated"]
    );
    assert!(receipt.notes_skipped.is_empty(), "{receipt:?}");
}

#[test]
fn renaming_a_type_moves_the_folder_without_batch_state() {
    // The desktop opens a vault without batch state when the harness sets
    // only recovery state; the rename must still move the notes.
    let fixture = fixture();
    let vault =
        Vault::open_with_batch_state(fixture.root.path(), fixture.state.path().join("batch"))
            .unwrap();
    vault.create_type(book_kind(), false).unwrap();
    vault
        .create_object(
            "book-nosession",
            "Book",
            "Dune",
            NOW,
            &vars(&[("author", "Frank Herbert")]),
        )
        .unwrap();
    let (_, revision) = vault.type_template_file("Templates/Book.md").unwrap();
    drop(vault);
    let recovery_state = fixture.state.path().join("recovery");
    fs::create_dir(&recovery_state).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&recovery_state, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let plain = Vault::open_with_recovery(fixture.root.path(), &recovery_state).unwrap();
    let receipt = plain
        .rename_type("Book", "Volume", &revision, "rename-nosession", false)
        .unwrap();
    assert_eq!(receipt.notes_updated, 1);
    assert!(
        receipt.notes_skipped.is_empty(),
        "{:?}",
        receipt.notes_skipped
    );
    let note = fs::read_to_string(fixture.root.path().join("Volumes/Dune.md")).unwrap();
    assert!(
        note.contains(
            "type: Volume
"
        ),
        "{note}"
    );
    assert!(!fixture.root.path().join("Books/Dune.md").exists());
}

#[test]
fn removing_a_type_reports_its_notes_and_keeps_them() {
    let fixture = fixture();
    let vault = open(&fixture);
    vault.create_type(book_kind(), false).unwrap();
    vault
        .create_object("book-3", "Book", "Dune", NOW, &BTreeMap::new())
        .unwrap();
    let (_, revision) = vault.type_template_file("Templates/Book.md").unwrap();
    let receipt = vault.remove_type("Book", &revision, false).unwrap();
    assert_eq!(receipt.notes_updated, 1);
    assert_eq!(receipt.template, "removed");
    assert!(!fixture.root.path().join("Templates/Book.md").exists());
    assert!(fixture.root.path().join("Books/Dune.md").exists());
    assert!(fixture.root.path().join("Books/Book.base").exists());
    let error = vault.ensure_object_base("Book").unwrap_err();
    assert_eq!(code(error), "unknown_type");
}

#[test]
fn adopting_a_detected_candidate_creates_its_type() {
    let root = tempfile::tempdir().unwrap();
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    fs::create_dir_all(root.path().join("Reading")).unwrap();
    for title in ["One", "Two", "Three"] {
        fs::write(
            root.path().join(format!("Reading/{title}.md")),
            format!("---\ntype: Source\nauthor: A. Writer\npages: 12\n---\n# {title}\n"),
        )
        .unwrap();
    }
    let vault = Vault::open_with_batch_state(root.path(), state.path().join("batch")).unwrap();
    let preview = vault.adopt_candidate("Source", "Reading", true).unwrap();
    assert_eq!(preview.template_path, "Templates/Source.md");
    assert!(!root.path().join("Templates/Source.md").exists());
    let receipt = vault.adopt_candidate("Source", "Reading", false).unwrap();
    assert_eq!(receipt.template, "created");
    let template = fs::read_to_string(root.path().join("Templates/Source.md")).unwrap();
    assert!(template.contains("author:\n"), "{template}");
    assert!(template.contains("pages:\n"), "{template}");
    assert!(!template.contains("preset:"), "{template}");
    assert!(
        vault
            .property_types()
            .unwrap()
            .get("pages")
            .and_then(serde_json::Value::as_str)
            == Some("number")
    );
    let created = vault
        .create_object("source-1", "Source", "Four", NOW, &BTreeMap::new())
        .unwrap();
    assert_eq!(created.path, "Reading/Four.md");
}

#[test]
fn property_types_round_trip_and_preserve_other_keys() {
    let fixture = fixture();
    fs::create_dir(fixture.root.path().join(".obsidian")).unwrap();
    fs::write(
        fixture.root.path().join(".obsidian/types.json"),
        "{\n  \"due\": \"date\",\n  \"custom-thing\": \"number\"\n}\n",
    )
    .unwrap();
    let vault = open(&fixture);
    let types = vault.property_types().unwrap();
    assert_eq!(
        types.get("due").and_then(serde_json::Value::as_str),
        Some("date")
    );
    let revision = pkm_core::Note::from_source(
        fs::read_to_string(fixture.root.path().join(".obsidian/types.json")).unwrap(),
    )
    .revision()
    .to_string();
    let new_revision = vault
        .set_property_type("rating", Some("number"), Some(&revision))
        .unwrap();
    let text = fs::read_to_string(fixture.root.path().join(".obsidian/types.json")).unwrap();
    assert!(text.contains("\"custom-thing\""), "{text}");
    assert!(text.contains("\"rating\": \"number\""), "{text}");
    assert_eq!(
        new_revision,
        pkm_core::Note::from_source(text).revision().to_string()
    );
    let before = fs::read(fixture.root.path().join(".obsidian/types.json")).unwrap();
    let error = vault
        .set_property_type("rating", Some("text"), Some(&revision))
        .unwrap_err();
    assert_eq!(code(error), "conflict");
    assert_eq!(
        fs::read(fixture.root.path().join(".obsidian/types.json")).unwrap(),
        before
    );
    let current = pkm_core::Note::from_source(
        fs::read_to_string(fixture.root.path().join(".obsidian/types.json")).unwrap(),
    )
    .revision()
    .to_string();
    vault
        .set_property_type("rating", None, Some(&current))
        .unwrap();
    let text = fs::read_to_string(fixture.root.path().join(".obsidian/types.json")).unwrap();
    assert!(!text.contains("rating"), "{text}");
    assert!(text.contains("custom-thing"), "{text}");
}

#[test]
fn a_mismatched_property_value_is_left_untouched_and_named() {
    let fixture = fixture();
    fs::create_dir(fixture.root.path().join("Notes")).unwrap();
    let bad = "---\ntitle: Bad\nrating: soon\n---\n# Bad\n";
    let good = "---\ntitle: Good\nrating: 5\n---\n# Good\n";
    fs::write(fixture.root.path().join("Notes/Bad.md"), bad).unwrap();
    fs::write(fixture.root.path().join("Notes/Good.md"), good).unwrap();
    let vault = open(&fixture);
    let mismatches = vault.property_type_mismatches("rating", "number");
    assert_eq!(mismatches, ["Notes/Bad.md"]);
    assert_eq!(
        fs::read_to_string(fixture.root.path().join("Notes/Bad.md")).unwrap(),
        bad
    );
    assert_eq!(
        fs::read_to_string(fixture.root.path().join("Notes/Good.md")).unwrap(),
        good
    );
}

#[test]
fn property_types_from_the_registry_win_without_a_conflict() {
    let fixture = fixture();
    fs::create_dir(fixture.root.path().join(".obsidian")).unwrap();
    fs::write(
        fixture.root.path().join(".obsidian/types.json"),
        "{\"company\": \"number\"}\n",
    )
    .unwrap();
    let vault = open(&fixture);
    let conflicts = vault.property_type_conflicts();
    assert!(conflicts.is_empty(), "{conflicts:?}");
    let types = vault.object_types().unwrap();
    let person = types.get("Person").unwrap();
    assert_eq!(
        person
            .properties
            .iter()
            .find(|property| property.key == "company")
            .unwrap()
            .kind,
        pkm_objects::PropertyKind::Number
    );
}

#[test]
fn a_created_type_has_a_tiny_template_a_plural_folder_and_a_real_base() {
    let fixture = fixture();
    let vault = open(&fixture);
    vault.create_type(book_kind(), false).unwrap();
    assert!(
        fixture.root.path().join("Books").is_dir(),
        "the plural folder is created with the type"
    );
    let base = fs::read_to_string(fixture.root.path().join("Books/Book.base")).unwrap();
    assert!(base.contains(r#"type == "Book""#), "{base}");
    assert!(base.contains("      - file.name\n"), "{base}");
    assert!(base.contains("      - author\n"), "{base}");

    let template = fs::read_to_string(fixture.root.path().join("Templates/Book.md")).unwrap();
    assert!(
        template.starts_with("---\ntype: Book\nfrostflake:\n"),
        "{template}"
    );
    let block = namespaced_block(&template);
    assert!(block.contains("  plural: Books\n"), "{block}");
    assert!(block.contains("  icon: book\n"), "{block}");
    assert!(block.lines().count() <= 3, "the block stays tiny: {block}");
    for legacy in [
        "name:",
        "properties:",
        "preset:",
        "folder:",
        "base:",
        "file_name:",
        "kind:",
    ] {
        assert!(!block.contains(legacy), "{legacy} leaked into {block}");
    }
    assert!(template.contains("\nauthor:\n"), "{template}");
    assert!(template.contains("\nstatus: to-read\n"), "{template}");

    let created = vault
        .create_object(
            "tiny-1",
            "Book",
            "Dune",
            NOW,
            &vars(&[("author", "Frank Herbert")]),
        )
        .unwrap();
    assert_eq!(created.path, "Books/Dune.md");
    let note = fs::read_to_string(fixture.root.path().join(&created.path)).unwrap();
    assert!(note.starts_with("---\ntype: Book\n"), "{note}");
    assert!(note.contains("author: Frank Herbert\n"), "{note}");
    assert!(note.contains("status: to-read\n"), "{note}");
    assert!(!note.contains("frostflake"), "no definition block: {note}");
    assert_eq!(
        created.base,
        BaseOutcome::Unchanged {
            path: "Books/Book.base".into()
        }
    );
}

#[test]
fn compact_definitions_take_registry_kinds() {
    let root = tempfile::tempdir().unwrap();
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    fs::create_dir(root.path().join("Templates")).unwrap();
    fs::create_dir(root.path().join(".obsidian")).unwrap();
    fs::write(
        root.path().join("Templates/Project.md"),
        "---\ntype: Project\nfrostflake:\n  plural: Projects\n  icon: folder\nstatus: Todo\n---\n# {{title}}\n",
    )
    .unwrap();
    fs::write(
        root.path().join("Templates/Person.md"),
        "---\ntype: Person\nfrostflake:\n  plural: People\n  icon: user\n  links:\n    lead: Project\ncompany:\nactive: false\nlead:\n---\n# {{title}}\n",
    )
    .unwrap();
    fs::write(
        root.path().join(".obsidian/types.json"),
        "{\"company\": \"text\", \"active\": \"checkbox\"}\n",
    )
    .unwrap();
    let vault = Vault::open_with_batch_state(root.path(), state.path().join("batch")).unwrap();
    let set = vault.object_types().unwrap();
    let person = set.get("Person").unwrap();
    assert_eq!(person.name, "Person");
    assert_eq!(person.plural, "People");
    assert_eq!(person.folder, "People");
    assert_eq!(person.base, "People/Person.base");
    assert_eq!(person.file_name, "{{title}}");
    let lead = person
        .properties
        .iter()
        .find(|property| property.key == "lead")
        .unwrap();
    assert_eq!(lead.kind, pkm_objects::PropertyKind::Link);
    assert_eq!(lead.target.as_deref(), Some("Project"));
    let company = person
        .properties
        .iter()
        .find(|property| property.key == "company")
        .unwrap();
    assert_eq!(company.kind, pkm_objects::PropertyKind::Text);
    let active = person
        .properties
        .iter()
        .find(|property| property.key == "active")
        .unwrap();
    assert_eq!(active.kind, pkm_objects::PropertyKind::Checkbox);
    assert_eq!(active.default, Some(serde_json::json!(false)));
}

#[test]
fn property_types_are_inferred_from_notes_and_recorded_on_first_define() {
    let fixture = fixture();
    fs::create_dir(fixture.root.path().join("Reading")).unwrap();
    fs::write(
        fixture.root.path().join("Reading/One.md"),
        "---\ntype: Old\npages: 12\nrating: 4\ndone: true\nlabels: [a]\n---\n# One\n",
    )
    .unwrap();
    fs::write(
        fixture.root.path().join("Reading/Two.md"),
        "---\ntype: Old\npages: 20\n---\n# Two\n",
    )
    .unwrap();
    let vault = open(&fixture);
    assert_eq!(vault.infer_property_type("pages"), Some("number"));
    assert_eq!(vault.infer_property_type("rating"), Some("number"));
    assert_eq!(vault.infer_property_type("done"), Some("checkbox"));
    assert_eq!(vault.infer_property_type("labels"), Some("list"));
    assert_eq!(vault.infer_property_type("nobody"), None);
    assert_eq!(
        vault.property_types().unwrap().get("pages"),
        None,
        "reading a type never writes it"
    );
    assert!(
        vault
            .record_inferred_property_type("pages")
            .unwrap()
            .is_some()
    );
    assert_eq!(
        vault
            .property_types()
            .unwrap()
            .get("pages")
            .and_then(serde_json::Value::as_str),
        Some("number")
    );
    assert_eq!(
        vault.record_inferred_property_type("pages").unwrap(),
        None,
        "an existing entry is never rewritten by inference"
    );

    // Defining a type records the registry entries its properties lack.
    let mut kind = book_kind();
    kind.properties.push(pkm_objects::Property {
        key: "pages".into(),
        kind: pkm_objects::PropertyKind::Number,
        target: None,
        default: None,
        ..Default::default()
    });
    vault.create_type(kind, false).unwrap();
    let registry = vault.property_types().unwrap();
    for (key, expected) in [
        ("author", "text"),
        ("status", "text"),
        ("rating", "number"),
        ("pages", "number"),
    ] {
        assert_eq!(
            registry.get(key).and_then(serde_json::Value::as_str),
            Some(expected),
            "{key}"
        );
    }
    assert!(
        !fs::read_to_string(fixture.root.path().join("Templates/Book.md"))
            .unwrap()
            .contains("kind:"),
        "nothing about types goes into the template"
    );
}

#[test]
fn types_json_edits_preserve_unknown_keys_byte_for_byte() {
    let fixture = fixture();
    fs::create_dir(fixture.root.path().join(".obsidian")).unwrap();
    let original = "{\r\n  \"due\"  :  \"date\",\r\n  \"odd\": {\"nested\": [1, 2], \"flag\": true},  \r\n\r\n  \"custom-thing\" : \"number\"\r\n}\r\n";
    let path = fixture.root.path().join(".obsidian/types.json");
    fs::write(&path, original).unwrap();
    let vault = open(&fixture);
    let revision = pkm_core::Note::from_source(original.to_owned())
        .revision()
        .to_string();
    vault
        .set_property_type("due", Some("datetime"), Some(&revision))
        .unwrap();
    let changed = fs::read_to_string(&path).unwrap();
    assert_eq!(changed, original.replace("\"date\"", "\"datetime\""));

    let revision = pkm_core::Note::from_source(changed.clone())
        .revision()
        .to_string();
    vault
        .set_property_type("fresh", Some("text"), Some(&revision))
        .unwrap();
    let added = fs::read_to_string(&path).unwrap();
    for preserved in [
        "  \"due\"  :  \"datetime\",\r\n",
        "  \"odd\": {\"nested\": [1, 2], \"flag\": true},  \r\n",
        "\r\n\r\n  \"custom-thing\" : \"number\"\r\n",
    ] {
        assert!(
            added.contains(preserved),
            "{preserved:?} changed in {added:?}"
        );
    }
    assert!(added.contains("  \"fresh\": \"text\",\r\n"), "{added:?}");

    let revision = pkm_core::Note::from_source(added.clone())
        .revision()
        .to_string();
    vault
        .set_property_type("due", None, Some(&revision))
        .unwrap();
    let removed = fs::read_to_string(&path).unwrap();
    assert!(!removed.contains("\"due\""));
    for preserved in [
        "  \"odd\": {\"nested\": [1, 2], \"flag\": true},  \r\n",
        "  \"custom-thing\" : \"number\"\r\n",
        "  \"fresh\": \"text\",\r\n",
    ] {
        assert!(
            removed.contains(preserved),
            "{preserved:?} changed in {removed:?}"
        );
    }
    assert_eq!(
        vault
            .property_types()
            .unwrap()
            .get("fresh")
            .and_then(serde_json::Value::as_str),
        Some("text")
    );
}

#[test]
fn a_type_takes_the_kind_the_vault_already_uses() {
    for (note, registry) in [
        ("status: [a, b]", None),
        ("status: true", None),
        ("rating: good", None),
        (
            "other: 1",
            Some(r#"{"types":{"status":"multitext","rating":"text"}}"#),
        ),
    ] {
        let fixture = fixture();
        let old = format!("---\n{note}\n---\nText\n");
        fs::write(fixture.root.path().join("Old.md"), &old).unwrap();
        if let Some(registry) = registry {
            fs::create_dir(fixture.root.path().join(".obsidian")).unwrap();
            fs::write(fixture.root.path().join(".obsidian/types.json"), registry).unwrap();
        }
        let vault = open(&fixture);
        let gift = serde_json::from_value(serde_json::json!({
            "name": "Gift", "plural": "Gifts", "icon": "heart", "template": "Templates/Gift.md",
            "properties": [
                { "key": "status", "kind": "text", "choices": ["Idea", "Bought"], "default": "Idea" },
                { "key": "rating", "kind": "number", "stars": 5 },
            ],
        }))
        .unwrap();
        vault
            .create_type(gift, false)
            .unwrap_or_else(|error| panic!("{note} {registry:?}: {error}"));
        let types = vault.object_types().unwrap();
        assert!(types.get("Gift").is_some(), "{note} {registry:?}");
        let read = fs::read_to_string(fixture.root.path().join("Old.md")).unwrap();
        assert_eq!(read, old, "the note stays as it was");
    }
}
