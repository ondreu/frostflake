use std::{fs, path::Path, time::Instant};

use pkm_objects::{PropertyKind, notebook::NotebookKind, schema::SchemaChange};
use pkm_vault_fs::Vault;
use serde_json::json;

fn fixture() -> (tempfile::TempDir, tempfile::TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    let state = tempfile::tempdir().unwrap();
    let vault = Vault::open_with_batch_state(dir.path(), state.path()).unwrap();
    let seed = pkm_objects::seed::object_seed_plan("2026-12-20", false);
    vault.seed_with("2026-12-20", &seed).unwrap();
    (dir, state, vault)
}

fn note(root: &Path, path: &str, bytes: &[u8]) {
    let file = root.join(path);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, bytes).unwrap();
}

fn add() -> SchemaChange {
    SchemaChange::Add {
        key: "weight".into(),
        kind: PropertyKind::Number,
        preset: Some(json!(3)),
    }
}

#[test]
fn seed_declares_object_types_and_uses_views() {
    let folder = tempfile::tempdir().unwrap();
    assert_eq!(
        Vault::open(folder.path()).unwrap().notebook_kind().unwrap(),
        NotebookKind::Folders
    );
    let (_dir, _state, vault) = fixture();
    assert_eq!(vault.notebook_kind().unwrap(), NotebookKind::Objects);
    let types = vault.object_types().unwrap();
    assert_eq!(types.get("File").unwrap().folder, "Files");
    assert_eq!(types.get("Inbox item").unwrap().folder, "Inbox");
    assert_eq!(types.get("Person").unwrap().base, "Views/People.base");
}

#[test]
fn schema_change_preserves_bytes_and_checks_every_revision() {
    let (dir, _state, vault) = fixture();
    let root = dir.path();
    let examples: [(&str, &[u8]); 4] = [
        ("Templates/Note.md", b"\xef\xbb\xbf---\r\ntype: Note # definition\r\nstatus: active # keep\r\n---\r\nhand-edited\r\n"),
        ("Notes/A.md", b"---\r\ntype: Note\r\n---\r\nhello\r\n"),
        ("Notes/B.md", b"---\ntype: Note\n# property comment\n---\nhello\n"),
        ("Elsewhere/C.md", b"\xef\xbb\xbf---\ntype: Note\n---\nbody"),
    ];
    for (path, source) in examples {
        note(root, path, source);
    }
    let add = add();
    let preview = vault.preview_schema_change("Note", &add).unwrap();
    assert_eq!(preview.files.len(), 4);
    note(
        root,
        "Elsewhere/C.md",
        b"---\ntype: Note\n---\nexternal edit",
    );
    assert_eq!(
        vault
            .apply_schema_change("Note", &add, &preview.id)
            .unwrap_err()
            .code(),
        "conflict"
    );
    for (path, source) in &examples[..3] {
        assert_eq!(fs::read(root.join(path)).unwrap(), *source);
    }
    note(root, examples[3].0, examples[3].1);

    let receipt = vault
        .apply_schema_change("Note", &add, &preview.id)
        .unwrap();
    assert_eq!(vault.property_types().unwrap()["weight"], json!("number"));
    for (path, source) in examples {
        let splice = preview
            .files
            .iter()
            .find(|file| file.path == path)
            .unwrap()
            .splice
            .as_ref()
            .unwrap();
        let wanted = [
            &source[..splice.start_byte],
            splice.replacement.as_bytes(),
            &source[splice.end_byte..],
        ]
        .concat();
        assert_eq!(fs::read(root.join(path)).unwrap(), wanted);
    }

    let rename = SchemaChange::Rename {
        key: "weight".into(),
        to: "mass".into(),
    };
    let plan = vault.preview_schema_change("Note", &rename).unwrap();
    assert!(
        plan.files
            .iter()
            .all(|file| file.former_value == Some(json!(3)))
    );
    let renamed = vault
        .apply_schema_change("Note", &rename, &plan.id)
        .unwrap();
    assert_eq!(vault.property_types().unwrap()["mass"], json!("number"));
    let remove = SchemaChange::Remove { key: "mass".into() };
    let plan = vault.preview_schema_change("Note", &remove).unwrap();
    let removed = vault
        .apply_schema_change("Note", &remove, &plan.id)
        .unwrap();
    vault.undo_schema_change(&removed.id).unwrap();
    vault.undo_schema_change(&renamed.id).unwrap();
    vault.undo_schema_change(&receipt.id).unwrap();
    for (path, source) in examples {
        assert_eq!(fs::read(root.join(path)).unwrap(), source);
    }
    assert!(vault.property_types().unwrap().is_empty());
}

#[test]
fn schema_undo_refuses_after_a_later_edit() {
    let (dir, _state, vault) = fixture();
    note(dir.path(), "Notes/A.md", b"---\ntype: Note\n---\nhello\n");
    let add = add();
    let preview = vault.preview_schema_change("Note", &add).unwrap();
    vault
        .apply_schema_change("Note", &add, &preview.id)
        .unwrap();
    note(
        dir.path(),
        "Notes/A.md",
        b"---\ntype: Note\n---\nexternal edit\n",
    );
    assert_eq!(
        vault.undo_schema_change(&preview.id).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(vault.property_types().unwrap()["weight"], json!("number"));
}

/// How long a schema change over 2,000 objects takes: its preview, its apply.
fn time_two_thousand_objects() -> (f64, f64) {
    let (dir, _state, vault) = fixture();
    for i in 0..2000 {
        note(
            dir.path(),
            &format!("Notes/{i}.md"),
            b"---\ntype: Note\n---\nhello\n",
        );
    }
    let action = add();
    let start = Instant::now();
    let preview = vault.preview_schema_change("Note", &action).unwrap();
    let elapsed = start.elapsed();
    assert_eq!(preview.files.len(), 2001);
    let apply_start = Instant::now();
    let receipt = vault
        .apply_schema_change("Note", &action, &preview.id)
        .unwrap();
    let apply_elapsed = apply_start.elapsed();
    // Keep the measurements in CI logs even when both assertions pass.
    use std::io::Write as _;
    let mut log = std::io::stderr();
    writeln!(
        log,
        "2,000-object schema preview: {elapsed:?}; apply: {apply_elapsed:?}"
    )
    .unwrap();
    assert_eq!(receipt.files.len(), 2002);
    (elapsed.as_secs_f64(), apply_elapsed.as_secs_f64())
}

#[test]
fn schema_change_plans_two_thousand_objects() {
    // Windows publishes each file with a write-through rename (full
    // durability, see batch.rs); on the CI runner 2,000 objects take 15 to
    // 21 s there and ~0.5 s on Linux. Durability is not traded for speed:
    // Windows gets its own bound, which still catches a regression to
    // per-file journal records or fsync storms.
    let apply_limit = if cfg!(windows) { 45.0 } else { 2.0 };
    let within = |(preview, apply): (f64, f64)| preview < 2.0 && apply < apply_limit;
    // A runner's disk is sometimes three times slower for a while, so a slow
    // run is measured once more; a real regression is slow both times.
    let first = time_two_thousand_objects();
    if !within(first) {
        let second = time_two_thousand_objects();
        assert!(
            within(second),
            "preview and apply took {first:?} s, then {second:?} s (limits 2 and {apply_limit} s)"
        );
    }
}

#[test]
fn type_change_maps_properties_and_updates_links_in_both_directions() {
    use pkm_objects::schema::TypeChangeMode;
    let (dir, _state, vault) = fixture();
    let root = dir.path();
    let original = b"\xef\xbb\xbf---\r\ntype: Note\r\nstatus: active\r\ntags: [personal]\r\n---\r\n[Sibling](Sibling.md)\r\n";
    let incoming = b"See [this note](Notes/A.md) and [[Notes/A]].\n";
    note(root, "Notes/A.md", original);
    note(root, "Notes/Sibling.md", b"# Sibling");
    note(root, "Index.md", incoming);

    let mode = TypeChangeMode::Map {
        mapping: [
            ("status".into(), Some("organization".into())),
            ("tags".into(), None),
        ]
        .into(),
    };
    let plan = vault
        .preview_type_change("Notes/A.md", "Person", &mode)
        .unwrap();
    assert_eq!(plan.to, "People/A.md");
    let receipt = vault
        .apply_type_change("Notes/A.md", "Person", &mode, &plan.id)
        .unwrap();
    assert!(!root.join("Notes/A.md").exists());
    let after = fs::read_to_string(root.join("People/A.md")).unwrap();
    assert!(after.starts_with("\u{feff}---\r\ntype: Person\r\norganization: active\r\n"));
    assert!(!after.contains("personal"));
    assert!(after.contains("[Sibling](../Notes/Sibling.md)"));
    assert!(
        fs::read_to_string(root.join("Index.md"))
            .unwrap()
            .contains("[this note](People/A.md)")
    );
    vault.undo_type_change(&receipt.id).unwrap();
    assert!(!root.join("People/A.md").exists());
    assert_eq!(fs::read(root.join("Notes/A.md")).unwrap(), original);
    assert_eq!(fs::read(root.join("Index.md")).unwrap(), incoming);

    let mode = TypeChangeMode::Template;
    let plan = vault
        .preview_type_change("Notes/A.md", "Person", &mode)
        .unwrap();
    vault
        .apply_type_change("Notes/A.md", "Person", &mode, &plan.id)
        .unwrap();
    let after = fs::read_to_string(root.join("People/A.md")).unwrap();
    assert!(after.contains("active: true\r\n"));
    assert!(!after.contains("organization: active"));
}

#[test]
fn attachment_import_creates_and_finds_a_file_wrapper_only_in_object_notebooks() {
    let (root, _state, vault) = fixture();
    let bytes = b"%PDF-1.0\n\xff\0";
    let attachment = vault
        .import_attachment(bytes, "Manual.pdf", Some("Notes"), None)
        .unwrap();
    assert_eq!(attachment.path, "Attachments/Manual.pdf");
    assert_eq!(fs::read(root.path().join(&attachment.path)).unwrap(), bytes);
    let wrapper = vault.find_file_wrapper(&attachment.path).unwrap().unwrap();
    assert_eq!(wrapper, "Files/Manual.pdf.md");
    assert_eq!(
        fs::read_to_string(root.path().join(&wrapper)).unwrap(),
        "---\ntype: File\nfile: \"[[Attachments/Manual.pdf]]\"\n---\n"
    );
    assert!(vault.external_path(&attachment.path).unwrap().is_file());

    let table = vault
        .import_attachment(b"one,two\n", "Log.csv", None, None)
        .unwrap();
    assert_eq!(table.path, "Tables/Log.csv");
    assert!(vault.find_file_wrapper(&table.path).unwrap().is_none());

    let folder = tempfile::tempdir().unwrap();
    let plain = Vault::open(folder.path()).unwrap();
    let attachment = plain
        .import_attachment(bytes, "Manual.pdf", Some("Notes"), None)
        .unwrap();
    assert_eq!(attachment.path, "Notes/Manual.pdf");
    assert!(plain.find_file_wrapper(&attachment.path).unwrap().is_none());
    assert!(!folder.path().join("Files").exists());
}

#[test]
fn captures_have_the_inbox_item_shape_in_object_notebooks() {
    let (_root, _state, vault) = fixture();
    let made = vault
        .capture_note(
            "Other",
            "Read notes",
            "Some text",
            "test",
            Some("2026-12-20T12:00:00Z"),
            &[],
        )
        .unwrap();
    assert_eq!(made.path, "Inbox/Read notes.md");
    let note = vault.read_note(&made.path).unwrap();
    assert!(
        note.source()
            .contains("\ntype: Inbox item\nprocessed: false\nprocessed_to:\n")
    );
    assert_eq!(vault.list_inbox().unwrap().len(), 1);
}

#[test]
fn schema_rename_and_remove_keep_template_link_targets_consistent() {
    let (dir, _state, vault) = fixture();
    let source = fs::read(dir.path().join("Templates/Project.md")).unwrap();
    let rename = SchemaChange::Rename {
        key: "lead".into(),
        to: "owner".into(),
    };
    let plan = vault.preview_schema_change("Project", &rename).unwrap();
    let receipt = vault
        .apply_schema_change("Project", &rename, &plan.id)
        .unwrap();
    let types = vault.object_types().unwrap();
    let property = types
        .get("Project")
        .unwrap()
        .properties
        .iter()
        .find(|property| property.key == "owner")
        .unwrap();
    assert_eq!(property.target.as_deref(), Some("Person"));

    let remove = SchemaChange::Remove {
        key: "owner".into(),
    };
    let plan = vault.preview_schema_change("Project", &remove).unwrap();
    vault
        .apply_schema_change("Project", &remove, &plan.id)
        .unwrap();
    let types = vault.object_types().unwrap();
    assert!(
        types
            .get("Project")
            .unwrap()
            .properties
            .iter()
            .all(|property| property.key != "owner")
    );
    vault.undo_schema_change(&plan.id).unwrap();
    vault.undo_schema_change(&receipt.id).unwrap();
    assert_eq!(
        fs::read(dir.path().join("Templates/Project.md")).unwrap(),
        source
    );
}
