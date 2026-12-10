//! Synthetic-vault tests for read-only convention detection. Every test takes a
//! byte-for-byte snapshot of the whole fixture and asserts that detection
//! changed neither a file's bytes nor the set of files.

use std::{collections::BTreeMap, fs, path::Path};

use pkm_vault_fs::{Confidence, Conventions, TaskSyntax, Vault};

fn write(root: &Path, path: &str, contents: &str) {
    let target = root.join(path);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(target, contents).unwrap();
}

fn snapshot(root: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(directory: &Path, prefix: &str, files: &mut BTreeMap<String, Vec<u8>>) {
        for entry in fs::read_dir(directory).unwrap() {
            let entry = entry.unwrap();
            let name = entry.file_name().to_string_lossy().to_string();
            if entry.file_type().unwrap().is_dir() {
                walk(&entry.path(), &format!("{prefix}{name}/"), files);
            } else {
                files.insert(format!("{prefix}{name}"), fs::read(entry.path()).unwrap());
            }
        }
    }
    let mut files = BTreeMap::new();
    walk(root, "", &mut files);
    files
}

fn detect(root: &Path) -> Conventions {
    let before = snapshot(root);
    let found = Vault::open(root).unwrap().detect_conventions();
    assert_eq!(
        snapshot(root),
        before,
        "detection must not write to the vault"
    );
    found
}

#[test]
fn obsidian_configs_and_templater_are_detected_read_only() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    write(
        root,
        ".obsidian/daily-notes.json",
        r#"{"folder":"Diary","format":"YYYY-MM-DD","template":"Templates/Day.md"}"#,
    );
    write(
        root,
        ".obsidian/plugins/periodic-notes/data.json",
        r#"{"daily":{"enabled":true,"folder":"Journal","format":"DD.MM.YYYY"}}"#,
    );
    write(
        root,
        ".obsidian/templates.json",
        r#"{"folder":"Templates"}"#,
    );
    write(
        root,
        ".obsidian/plugins/templater-obsidian/data.json",
        r#"{"templates_folder":"Templater"}"#,
    );
    write(root, "Templates/Day.md", "---\ndate: {{date}}\n---\n");
    write(
        root,
        "Diary/2026-03-07.md",
        "- [ ] water the plants 📅 2026-03-08\n",
    );
    write(
        root,
        "All.base",
        "filters: 'file.ext == \"md\"'\nviews: []\n",
    );

    let found = detect(root);
    let daily = found.daily.unwrap();
    assert_eq!(daily.folder, "Diary");
    assert_eq!(daily.date_format, "YYYY-MM-DD");
    assert_eq!(daily.template.as_deref(), Some("Templates/Day.md"));
    assert_eq!(daily.confidence, Confidence::Configured);
    assert_eq!(found.templates_folder.as_deref(), Some("Templates"));
    assert_eq!(found.tasks.tasks_plugin, 1);
    assert_eq!(found.tasks.syntax(), TaskSyntax::TasksPlugin);
    assert_eq!(found.bases, vec!["All.base"]);
    assert!(
        found
            .read_files
            .contains(&".obsidian/daily-notes.json".to_owned())
    );
    assert!(found.read_files.contains(&"Diary/2026-03-07.md".to_owned()));
    assert!(found.skipped_files.is_empty());
}

#[test]
fn plain_markdown_date_names_are_inferred_with_a_share() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    write(root, "Journal/2026-03-07.md", "A day.\n");
    write(root, "Journal/2026-03-08.md", "Another day.\n");
    write(root, "Journal/notes.md", "Not a day.\n");
    write(root, "Other/20260309.md", "Compact date.\n");

    let found = detect(root);
    let daily = found.daily.unwrap();
    assert_eq!(daily.confidence, Confidence::Inferred);
    assert_eq!(daily.folder, "Journal");
    assert_eq!(daily.date_format, "YYYY-MM-DD");
    assert_eq!(daily.template, None);
    assert_eq!(daily.matched_notes, 3);
    assert_eq!(daily.sampled_notes, 4);
    assert!((daily.match_share - 0.75).abs() < f64::EPSILON);
    assert!(found.object_candidates.is_empty());
}

#[test]
fn shared_type_value_becomes_an_object_candidate_with_a_template() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    write(
        root,
        ".obsidian/templates.json",
        r#"{"folder":"Templates"}"#,
    );
    write(
        root,
        "Templates/book.md",
        "---\ntype: book\ntitle: {{title}}\n---\n",
    );
    for (name, pages, due) in [
        ("Dune", "412", "2026-03-07"),
        ("Emma", "300", "2026-03-08"),
        ("Frankenstein", "280", "2026-03-09"),
    ] {
        write(
            root,
            &format!("Books/{name}.md"),
            &format!("---\ntype: book\ntitle: {name}\npages: {pages}\ndue: {due}\n---\n"),
        );
    }

    let found = detect(root);
    assert_eq!(found.templates_folder.as_deref(), Some("Templates"));
    let book = found
        .object_candidates
        .iter()
        .find(|candidate| candidate.name == "book")
        .expect("a book candidate");
    assert_eq!(book.folder, "Books");
    assert_eq!(book.note_count, 3);
    assert_eq!(book.template.as_deref(), Some("Templates/book.md"));
    let keys: BTreeMap<_, _> = book
        .common_properties
        .iter()
        .map(|property| (property.name.as_str(), property.kind))
        .collect();
    assert_eq!(keys.get("pages"), Some(&pkm_vault_fs::PropertyKind::Number));
    assert_eq!(keys.get("due"), Some(&pkm_vault_fs::PropertyKind::Date));
    assert_eq!(keys.get("title"), Some(&pkm_vault_fs::PropertyKind::Text));
}

#[test]
fn folder_with_shared_keys_becomes_an_object_candidate() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    for (name, born) in [
        ("Ada", "1815-12-10"),
        ("Grace", "1906-12-09"),
        ("Alan", "1912-06-23"),
    ] {
        write(
            root,
            &format!("People/{name}.md"),
            &format!("---\nname: {name}\nborn: {born}\n---\n"),
        );
    }
    let found = detect(root);
    let people = found
        .object_candidates
        .iter()
        .find(|candidate| candidate.name == "People")
        .expect("a People candidate");
    assert_eq!(people.folder, "People");
    assert_eq!(people.note_count, 3);
    assert_eq!(people.common_properties.len(), 2);
    assert_eq!(
        people.common_properties[0].kind,
        pkm_vault_fs::PropertyKind::Date
    );
    assert_eq!(people.template, None);
}

#[test]
fn broken_configs_are_skipped_and_other_config_is_still_used() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    write(root, ".obsidian/daily-notes.json", "{not json");
    write(root, ".obsidian/templates.json", "[]");
    write(
        root,
        ".obsidian/plugins/periodic-notes/data.json",
        r#"{"daily":{"folder":"Journal","format":"YYYY-MM-DD"}}"#,
    );
    write(root, "Journal/2026-03-07.md", "A day.\n");

    let found = detect(root);
    let daily = found.daily.unwrap();
    assert_eq!(daily.folder, "Journal");
    assert_eq!(daily.confidence, Confidence::Configured);
    assert_eq!(found.templates_folder, None);
    for path in [
        ".obsidian/daily-notes.json",
        ".obsidian/templates.json",
        ".obsidian/plugins/periodic-notes/data.json",
    ] {
        assert!(found.read_files.contains(&path.to_owned()), "{path}");
    }
    assert!(
        found
            .skipped_files
            .iter()
            .any(|skipped| skipped.path == ".obsidian/daily-notes.json"
                && skipped.reason == "invalid_json")
    );
}

#[test]
fn empty_vault_has_no_conventions_and_no_files() {
    let root = tempfile::tempdir().unwrap();
    let found = detect(root.path());
    assert!(found.daily.is_none());
    assert_eq!(found.templates_folder, None);
    assert_eq!(found.tasks, pkm_vault_fs::TaskCounts::default());
    assert_eq!(found.tasks.syntax(), TaskSyntax::None);
    assert!(found.object_candidates.is_empty());
    assert!(found.bases.is_empty());
    assert!(found.read_files.is_empty());
    assert!(found.skipped_files.is_empty());
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
}

#[test]
fn oversized_config_is_skipped_and_not_read() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    let padding = "x".repeat(pkm_core::conventions::MAX_CONFIG_BYTES as usize + 1);
    write(
        root,
        ".obsidian/daily-notes.json",
        &format!("{{\"folder\":\"Diary\",\"pad\":\"{padding}\"}}"),
    );
    let found = detect(root);
    assert_eq!(found.daily, None);
    assert!(
        !found
            .read_files
            .contains(&".obsidian/daily-notes.json".to_owned())
    );
    assert!(found.skipped_files.iter().any(|skipped| {
        skipped.path == ".obsidian/daily-notes.json" && skipped.reason.starts_with("too_large")
    }));
}

#[test]
fn detection_reads_at_most_the_documented_number_of_notes() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    for index in 0..pkm_core::conventions::MAX_NOTES + 25 {
        write(root, &format!("Notes/note-{index:04}.md"), "Plain note.\n");
    }
    let found = detect(root);
    let notes_read = found
        .read_files
        .iter()
        .filter(|path| path.ends_with(".md"))
        .count();
    assert_eq!(notes_read, pkm_core::conventions::MAX_NOTES);
}
