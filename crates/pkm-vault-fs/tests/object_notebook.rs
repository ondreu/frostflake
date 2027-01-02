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
        target: None,
        choices: None,
        stars: None,
        many: false,
        auto: false,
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
    let kinds = vault.property_types().unwrap();
    let add = add();
    let preview = vault.preview_schema_change("Note", &add).unwrap();
    assert_eq!(preview.files.len(), 5);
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
            .filter(|file| file.path != "Views/Notes.base")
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
    assert_eq!(vault.property_types().unwrap(), kinds);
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
    assert_eq!(preview.files.len(), 2002);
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
    // The notes and the template, the registry, and the type's overview.
    assert_eq!(receipt.files.len(), 2003);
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
    assert!(after.contains("birthday:\r\n"));
    assert!(!after.contains("organization: active"));
}

#[test]
fn a_file_that_came_without_an_object_gets_one_that_is_the_same_everywhere() {
    let (root, _state, vault) = fixture();
    for (path, bytes) in [
        ("Pictures/a.png", "one"),
        ("Attachments/a.png", "two"),
        ("Pictures/b [1].png", "no link can hold this name"),
    ] {
        let file = root.path().join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, bytes).unwrap();
    }
    let give = |path: &str| vault.give_file_object(path).unwrap();
    assert_eq!(give("Pictures/a.png").as_deref(), Some("Files/a.png.md"));
    assert_eq!(
        fs::read_to_string(root.path().join("Files/a.png.md")).unwrap(),
        "---\ntype: File\nfile: \"[[Pictures/a.png]]\"\n---\n"
    );
    assert_eq!(
        give("Attachments/a.png").as_deref(),
        Some("Files/a.png 2.md")
    );
    // Asked again, it is the same one.
    assert_eq!(give("Pictures/a.png").as_deref(), Some("Files/a.png.md"));
    assert_eq!(
        give("Attachments/a.png").as_deref(),
        Some("Files/a.png 2.md")
    );
    assert_eq!(give("Pictures/b [1].png"), None);
    assert!(vault.give_file_object("Pictures/gone.png").is_err());
    assert!(vault.give_file_object("../a.png").is_err());
    assert_eq!(fs::read_dir(root.path().join("Files")).unwrap().count(), 2);

    // The file goes where its object went, unless another one shows it.
    let file = vault.file_of_object("Files/a.png.md").unwrap();
    assert_eq!(file, "Pictures/a.png");
    assert_eq!(vault.trash_file_of_object(&file).unwrap(), None);
    fs::remove_file(root.path().join("Files/a.png.md")).unwrap();
    let trash = vault.trash_file_of_object(&file).unwrap().unwrap();
    assert!(!root.path().join("Pictures/a.png").exists());
    assert_eq!(fs::read(root.path().join(&trash)).unwrap(), b"one");
    assert_eq!(vault.trash_file_of_object(&file).unwrap(), None);
    assert_eq!(vault.file_of_object("Notes/A.md"), None);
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
    // The File object is made now, so it carries the dates its type keeps.
    let text = fs::read_to_string(root.path().join(&wrapper)).unwrap();
    let undated: String = text
        .split_inclusive('\n')
        .filter(|line| !line.starts_with("created: 20") && !line.starts_with("updated: 20"))
        .collect();
    assert_eq!(text.lines().count(), undated.lines().count() + 2);
    assert_eq!(
        undated,
        "---\ntype: File\nfile: \"[[Attachments/Manual.pdf]]\"\n---\n"
    );
    assert!(vault.external_path(&attachment.path).unwrap().is_file());

    let table = vault
        .import_attachment(b"one,two\n", "Log.csv", None, None)
        .unwrap();
    assert_eq!(table.path, "Tables/Log.csv");
    assert!(vault.find_file_wrapper(&table.path).unwrap().is_none());

    // The template of a kind of file goes with the templates; a file does not.
    let template = vault
        .import_attachment(b"{}", "Canvas.canvas", Some("Templates"), None)
        .unwrap();
    assert_eq!(template.path, "Templates/Canvas.canvas");
    // What the File template says now is what the next file starts with.
    fs::write(
        root.path().join("Templates/File.md"),
        "---\ntype: File\nfile:\nshelf: Papers\n---\n## What for\n",
    )
    .unwrap();
    let second = vault
        .import_attachment(bytes, "Plan.pdf", Some("Templates"), None)
        .unwrap();
    assert_eq!(second.path, "Attachments/Plan.pdf");
    let wrapper = vault.find_file_wrapper(&second.path).unwrap().unwrap();
    let text = fs::read_to_string(root.path().join(wrapper)).unwrap();
    assert!(
        text.contains("shelf: Papers\n") && text.ends_with("## What for\n"),
        "{text}"
    );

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
            Some("Other"),
            "Read notes",
            "Some text",
            "test",
            Some("2026-12-20T12:00:00+01:00"),
            &[],
        )
        .unwrap();
    assert_eq!(made.path, "Inbox/202612201200.md");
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

fn change(value: serde_json::Value) -> SchemaChange {
    serde_json::from_value(value).unwrap()
}

fn tree(root: &Path) -> std::collections::BTreeMap<String, Vec<u8>> {
    fn walk(root: &Path, at: &Path, out: &mut std::collections::BTreeMap<String, Vec<u8>>) {
        for entry in fs::read_dir(at).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(root, &path, out);
            } else {
                let name = path.strip_prefix(root).unwrap().to_string_lossy();
                out.insert(name.replace('\\', "/"), fs::read(&path).unwrap());
            }
        }
    }
    let mut out = std::collections::BTreeMap::new();
    walk(root, root, &mut out);
    out
}

/// Every step of an edited type, then every Undo back to the first byte.
#[test]
fn property_edits_reach_objects_templates_and_overview_and_undo_exactly() {
    let (dir, _state, vault) = fixture();
    let root = dir.path();
    note(
        root,
        "Books/R.U.R..md",
        b"\xef\xbb\xbf---\r\ntype: Book\r\nstatus: Reading # slow\r\nmine: 1\r\n---\r\ntext\r\n",
    );
    let extra = vault.create_type_template("Book", "Short review").unwrap();
    assert_eq!(extra, "Templates/Short review.md");
    let types = vault.object_types().unwrap();
    assert_eq!(
        types.get("Book").unwrap().templates,
        std::slice::from_ref(&extra)
    );
    let start = tree(root);

    let steps = [
        json!({"action": "add", "key": "translator", "kind": "link", "target": "Person"}),
        json!({"action": "rename_choice", "key": "status", "from": "Reading", "to": "On the go"}),
        json!({"action": "rename", "key": "status", "to": "state"}),
        json!({"action": "define", "key": "finished", "kind": "text", "choices": ["yes", "no"]}),
        json!({"action": "remove", "key": "state"}),
    ];
    let mut done = Vec::new();
    for step in steps {
        let action = change(step);
        let plan = vault.preview_schema_change("Book", &action).unwrap();
        done.push(plan.id.clone());
        vault
            .apply_schema_change("Book", &action, &plan.id)
            .unwrap();
    }
    for path in ["Books/R.U.R..md", extra.as_str(), "Templates/Book.md"] {
        let text = fs::read_to_string(root.join(path)).unwrap();
        assert!(!text.contains("state:"), "{path}: {text}");
        assert!(text.contains("translator:"), "{path}: {text}");
    }
    let book = fs::read_to_string(root.join("Books/R.U.R..md")).unwrap();
    assert_eq!(
        book,
        "\u{feff}---\r\ntype: Book\r\n# slow\r\nmine: 1\r\ntranslator:\r\n---\r\ntext\r\n"
    );
    let base = fs::read_to_string(root.join("Views/Books.base")).unwrap();
    assert!(base.contains("- translator\n"), "{base}");
    assert!(!base.contains("- state\n"), "{base}");
    let kind = vault.object_types().unwrap();
    let finished = kind
        .get("Book")
        .unwrap()
        .properties
        .iter()
        .find(|property| property.key == "finished")
        .unwrap();
    assert_eq!(finished.choices.as_ref().unwrap().len(), 2);

    for id in done.iter().rev() {
        vault.undo_schema_change(id).unwrap();
    }
    assert_eq!(tree(root), start);
}

#[test]
fn a_shared_property_may_be_another_kind_and_a_link_needs_a_known_type() {
    let (dir, _state, vault) = fixture();
    let code = |value| {
        vault
            .preview_schema_change("Book", &change(value))
            .unwrap_err()
            .code()
    };
    let kind = |name: &str, key: &str| {
        let types = vault.object_types().unwrap();
        let mut all = types.get(name).unwrap().properties.clone().into_iter();
        all.find(|property| property.key == key).unwrap().kind
    };
    let run = |name: &str, value| {
        let action = change(value);
        let plan = vault.preview_schema_change(name, &action).unwrap();
        vault.apply_schema_change(name, &action, &plan.id).unwrap();
    };
    let start = tree(dir.path());
    let registry = vault.property_types().unwrap();
    let other = kind("Project", "status");
    let define = change(json!({"action": "define", "key": "status", "kind": "date"}));
    let plan = vault.preview_schema_change("Book", &define).unwrap();
    vault
        .apply_schema_change("Book", &define, &plan.id)
        .unwrap();
    assert_eq!(kind("Book", "status"), PropertyKind::Date);
    assert_eq!(kind("Project", "status"), other);
    assert_eq!(
        vault.property_types().unwrap().get("status"),
        registry.get("status")
    );
    vault.undo_schema_change(&plan.id).unwrap();
    assert_eq!(tree(dir.path()), start);
    // The same name in a second type, from the start.
    run(
        "Book",
        json!({"action": "add", "key": "size", "kind": "number"}),
    );
    run(
        "Idea",
        json!({"action": "add", "key": "size", "kind": "text"}),
    );
    run(
        "Person",
        json!({"action": "add", "key": "size", "kind": "link"}),
    );
    assert_eq!(kind("Book", "size"), PropertyKind::Number);
    assert_eq!(kind("Idea", "size"), PropertyKind::Text);
    assert_eq!(kind("Person", "size"), PropertyKind::Link);
    assert_eq!(
        code(json!({"action": "add", "key": "x", "kind": "link", "target": "Nobody"})),
        "unknown_type"
    );
}

#[test]
fn removing_a_type_keeps_its_objects_and_undoes() {
    let (dir, _state, vault) = fixture();
    let root = dir.path();
    let source = b"---\ntype: Idea\nstatus: new\n---\ntext\n";
    note(root, "Ideas/One.md", source);
    vault.create_type_template("Idea", "Quick").unwrap();
    let start = tree(root);
    let remove = change(json!({"action": "remove_type"}));
    assert_eq!(
        vault
            .preview_schema_change("Person", &remove)
            .unwrap_err()
            .code(),
        "type_in_use"
    );
    let plan = vault.preview_schema_change("Idea", &remove).unwrap();
    vault
        .apply_schema_change("Idea", &remove, &plan.id)
        .unwrap();
    assert!(vault.object_types().unwrap().get("Idea").is_none());
    assert!(!root.join("Templates/Quick.md").exists());
    assert_eq!(fs::read(root.join("Ideas/One.md")).unwrap(), source);
    vault.undo_schema_change(&plan.id).unwrap();
    assert_eq!(tree(root), start);
}

#[test]
fn an_object_starts_from_a_further_template() {
    let (dir, _state, vault) = fixture();
    let root = dir.path();
    let path = vault.create_type_template("Book", "Short review").unwrap();
    let text = fs::read_to_string(root.join(&path)).unwrap();
    fs::write(
        root.join(&path),
        text.replace("status: To read", "status: Read")
            .replace("## Summary", "## In one line"),
    )
    .unwrap();
    let create = |id: &str, title: &str, template: Option<&str>| {
        vault.create_object_from(
            id,
            "Book",
            title,
            "2026-12-22T10:00:00Z",
            &Default::default(),
            template,
        )
    };
    let made = create("one", "Dune", Some(&path)).unwrap();
    let text = fs::read_to_string(root.join(&made.path)).unwrap();
    assert!(text.contains("status: Read\n"), "{text}");
    assert!(text.contains("## In one line"), "{text}");
    assert!(!text.contains("frostflake"), "{text}");
    let error = create("two", "Emma", Some("Templates/Person.md")).unwrap_err();
    assert_eq!(error.code(), "missing_template");
}

#[test]
fn renaming_a_type_keeps_links_and_saved_views_and_undoes() {
    let (dir, _state, vault) = fixture();
    let root = dir.path();
    note(root, "People/Ada.md", b"---\ntype: Person # her\n---\nx\n");
    note(
        root,
        "Notes/A.md",
        b"---\ntype: Note\n---\n[Ada](../People/Ada.md)\n",
    );
    let base = root.join("Views/People.base");
    let mut views = fs::read_to_string(&base).unwrap();
    views.push_str("  - type: list\n    name: Mine\n");
    fs::write(&base, &views).unwrap();
    let start = tree(root);
    let rename = change(json!({"action": "rename_type", "to": "Contact", "plural": "Contacts"}));
    let plan = vault.preview_schema_change("Person", &rename).unwrap();
    vault
        .apply_schema_change("Person", &rename, &plan.id)
        .unwrap();
    let types = vault.object_types().unwrap();
    assert!(types.get("Person").is_none());
    assert_eq!(types.get("Contact").unwrap().base, "Views/Contacts.base");
    let project = types.get("Project").unwrap();
    let lead = project
        .properties
        .iter()
        .find(|property| property.key == "lead")
        .unwrap();
    assert_eq!(lead.target.as_deref(), Some("Contact"));
    assert_eq!(
        fs::read_to_string(root.join("People/Ada.md")).unwrap(),
        "---\ntype: Contact # her\n---\nx\n"
    );
    let moved = fs::read_to_string(root.join("Views/Contacts.base")).unwrap();
    assert_eq!(moved, views.replace("\"Person\"", "\"Contact\""));
    assert!(!base.exists());
    vault.undo_schema_change(&plan.id).unwrap();
    assert_eq!(tree(root), start);
    let taken = change(json!({"action": "rename_type", "to": "Human", "plural": "books"}));
    let error = vault.preview_schema_change("Person", &taken).unwrap_err();
    assert_eq!(error.code(), "exists");
}

/// Without the fix the old template stayed and Book was still in the list.
#[test]
fn a_renamed_type_leaves_no_empty_one_behind() {
    let (dir, _state, vault) = fixture();
    note(dir.path(), "Books/A.md", b"---\ntype: Book\n---\nx\n");
    let (_, revision) = vault.type_template_file("Templates/Book.md").unwrap();
    vault
        .rename_type("Book", "Novel", &revision, "rename", false)
        .unwrap();
    let types = vault.object_types().unwrap();
    assert!(types.get("Book").is_none());
    assert_eq!(types.get("Novel").unwrap().template, "Templates/Book.md");
    let moved = fs::read_to_string(dir.path().join("Novels/A.md")).unwrap();
    assert!(moved.contains("type: Novel"), "{moved}");
}

#[test]
fn an_overview_changed_after_the_preview_is_not_written_over() {
    let (dir, _state, vault) = fixture();
    let base = "Views/Books.base";
    let rename = json!({"action": "rename_type", "to": "Novel", "plural": "Novels"});
    for (value, to) in [
        (
            json!({"action": "rename", "key": "status", "to": "state"}),
            None,
        ),
        (json!({"action": "remove", "key": "status"}), None),
        (rename, Some("Views/Novels.base")),
    ] {
        let action = change(value);
        let plan = vault.preview_schema_change("Book", &action).unwrap();
        let shown = plan.files.iter().find(|file| file.path == base).unwrap();
        assert!(shown.splice.is_some());
        assert_eq!(shown.to.as_deref(), to);
        assert_eq!(plan.base_revision.as_ref(), Some(&shown.expected_revision));
        // Changed after the preview.
        let mut edited = fs::read(dir.path().join(base)).unwrap();
        edited.extend_from_slice(b"# mine\n");
        note(dir.path(), base, &edited);
        let before = tree(dir.path());
        let refused = vault.apply_schema_change("Book", &action, &plan.id);
        assert_eq!(refused.unwrap_err().code(), "conflict");
        assert_eq!(tree(dir.path()), before);
        // Created after the preview.
        fs::remove_file(dir.path().join(base)).unwrap();
        let plan = vault.preview_schema_change("Book", &action).unwrap();
        assert!(plan.base_revision.is_none());
        note(dir.path(), base, &edited);
        let refused = vault.apply_schema_change("Book", &action, &plan.id);
        assert_eq!(refused.unwrap_err().code(), "conflict");
        assert_eq!(tree(dir.path()), before);
    }
}

#[test]
fn a_further_template_stays_inside_the_write_scope() {
    let (dir, state, _vault) = fixture();
    let mut vault = Vault::open_with_batch_state(dir.path(), state.path()).unwrap();
    let scope = |folder| Some(pkm_vault_fs::FolderScope::new(&[folder]).unwrap());
    vault.set_scopes(None, scope("Books")).unwrap();
    let before = tree(dir.path());
    let refused = vault.create_type_template("Book", "Novel");
    assert_eq!(refused.unwrap_err().code(), "out_of_scope");
    assert_eq!(tree(dir.path()), before);
    vault.set_scopes(None, scope("Templates")).unwrap();
    vault.create_type_template("Book", "Novel").unwrap();
}

/// The properties of a canvas are in a hidden note, whose links follow too.
#[test]
fn a_type_change_leads_the_properties_of_a_canvas_along() {
    let (dir, _state, vault) = fixture();
    let root = dir.path();
    note(root, "Notes/Ada.md", b"---\ntype: Note\n---\nhello\n");
    note(root, "Plans/Map.canvas", br#"{"nodes":[],"edges":[]}"#);
    let hidden = "Plans/.Map.canvas.properties.md";
    let before = "---\nwho: '[[Notes/Ada]]'\n---\n";
    note(root, hidden, before.as_bytes());
    let mode = pkm_objects::schema::TypeChangeMode::Map {
        mapping: Default::default(),
    };
    let plan = vault
        .preview_type_change("Notes/Ada.md", "Person", &mode)
        .unwrap();
    let receipt = vault
        .apply_type_change("Notes/Ada.md", "Person", &mode, &plan.id)
        .unwrap();
    let text = || fs::read_to_string(root.join(hidden)).unwrap();
    assert_eq!(text(), "---\nwho: '[[People/Ada]]'\n---\n");
    vault.undo_type_change(&receipt.id).unwrap();
    assert_eq!(text(), before);
}

#[test]
fn a_refused_file_object_leaves_old_properties_where_they_are() {
    let (dir, _state, vault) = fixture();
    let root = dir.path();
    let hidden = "Attachments/.Parts.csv.properties.md";
    note(root, hidden, b"---\nstatus: open\n---\n");
    note(root, "Files/Parts.csv.md", b"mine\n");
    let made = || vault.create_file_object("Attachments/Parts.csv", b"a,b\n");
    assert!(made().is_err());
    assert!(root.join(hidden).exists());
    assert!(!root.join("Attachments/Parts.csv").exists());
    fs::remove_file(root.join("Files/Parts.csv.md")).unwrap();
    made().unwrap();
    assert!(
        !root.join(hidden).exists(),
        "the new file does not get them"
    );
    assert!(
        root.join(".trash/Attachments/Parts.csv.properties.md")
            .exists()
    );
}

/// Its File object was in the way of a file that had been deleted.
#[test]
fn a_deleted_file_can_be_added_again() {
    let (dir, _state, vault) = fixture();
    let add = |bytes: &[u8]| vault.create_file_object("Attachments/a.pdf", bytes);
    add(b"pdf").unwrap();
    let object = dir.path().join("Files/a.pdf.md");
    let mine = fs::read_to_string(&object).unwrap() + "my words\n";
    fs::write(&object, &mine).unwrap();
    assert!(add(b"pdf").is_err(), "it is still there");
    for bytes in [b"pdf", b"new"] {
        fs::remove_file(dir.path().join("Attachments/a.pdf")).unwrap();
        add(bytes).unwrap();
        assert_eq!(
            fs::read(dir.path().join("Attachments/a.pdf")).unwrap(),
            bytes
        );
        assert_eq!(fs::read_to_string(&object).unwrap(), mine);
    }
}

#[test]
fn a_new_day_starts_from_the_template_of_its_type() {
    let (dir, _state, vault) = fixture();
    let settings = vault.daily_settings();
    let template = dir.path().join("Templates/Daily.md");
    let own = fs::read_to_string(&template).unwrap().replacen(
        "type: Daily\n",
        "type: Daily\nmood: calm\n",
        1,
    ) + "\n## Plan for {{date}}\n\n- [ ] Water the plants\n";
    fs::write(&template, own).unwrap();
    let made = vault
        .daily_note(
            "2026-12-30",
            &settings,
            Some("2026-12-31T07:15:00+01:00"),
            true,
        )
        .unwrap();
    let source = fs::read_to_string(dir.path().join(&made.path)).unwrap();
    for wanted in [
        "type: Daily\n",
        "mood: calm\n",
        "date: 2026-12-30\n",
        "## Plan for 2026-12-30\n\n- [ ] Water the plants\n",
    ] {
        assert!(source.contains(wanted), "{wanted:?} in {source}");
    }
    assert!(!source.contains("frostflake:"), "{source}");

    // A template nobody can use does not keep the user from the day.
    fs::write(&template, "---\ntype: Daily\nbroken: [\n---\n").unwrap();
    let made = vault
        .daily_note(
            "2026-12-31",
            &settings,
            Some("2026-12-31T07:15:00+01:00"),
            true,
        )
        .unwrap();
    assert!(made.created);
}

/// Another kind for the same property was dropped without a word, and the
/// overview left behind kept a new type from taking the name.
#[test]
fn a_removed_type_can_be_made_again() {
    let (dir, _state, vault) = fixture();
    let gadget = |name: &str, kind| pkm_objects::ObjectType {
        name: name.into(),
        icon: "star".into(),
        properties: vec![pkm_objects::Property {
            key: "power".into(),
            kind,
            ..Default::default()
        }],
        ..Default::default()
    };
    let remove = |name: &str| {
        let action = SchemaChange::RemoveType {};
        let plan = vault.preview_schema_change(name, &action).unwrap();
        vault.apply_schema_change(name, &action, &plan.id).unwrap();
        plan.id
    };
    let overview = dir.path().join("Views/Gadgets.base");
    vault
        .create_type(gadget("Gadget", PropertyKind::Number), false)
        .unwrap();
    note(
        dir.path(),
        "Gadgets/Drill.md",
        b"---\ntype: Gadget\npower: 3\n---\n",
    );
    remove("Gadget");
    assert!(vault.object_types().unwrap().get("Gadget").is_none());
    assert!(overview.exists(), "the objects that stay keep their list");
    let made = vault
        .create_type(gadget("Gadget", PropertyKind::Text), false)
        .unwrap();
    assert_eq!(made.warnings, Vec::<String>::new());
    let types = vault.object_types().unwrap();
    let power = &types.get("Gadget").unwrap().properties[0];
    assert_eq!(power.kind, PropertyKind::Text);

    fs::remove_file(dir.path().join("Gadgets/Drill.md")).unwrap();
    let removed = remove("Gadget");
    assert!(!overview.exists());
    vault.undo_schema_change(&removed).unwrap();
    assert!(overview.exists());
    remove("Gadget");
    vault
        .create_type(gadget("Tool", PropertyKind::Date), false)
        .unwrap();
    let rename = change(json!({"action": "rename_type", "to": "Gadget", "plural": "Gadgets"}));
    let plan = vault.preview_schema_change("Tool", &rename).unwrap();
    vault
        .apply_schema_change("Tool", &rename, &plan.id)
        .unwrap();
    assert!(overview.exists());
}
