//! Default-vault seeding (T6): one pure plan, hosts only write bytes.

use std::collections::BTreeMap;
use std::fs;

use pkm_vault_fs::{Vault, seed_plan};

const TODAY: &str = "2026-12-11";

#[test]
fn seed_plan_is_deterministic_for_a_given_date() {
    let first = seed_plan(TODAY);
    let second = seed_plan(TODAY);
    assert_eq!(first, second);
    let other = seed_plan("2026-12-12");
    assert_ne!(first, other);
}

#[test]
fn new_vault_seed_uses_the_canonical_hearth_templates_and_layout() {
    let plan = seed_plan(TODAY);
    let content = |path: &str| {
        std::str::from_utf8(
            &plan
                .iter()
                .find(|file| file.path == path)
                .expect(path)
                .bytes,
        )
        .unwrap()
    };
    assert_eq!(
        content(".frostflake/home/cards/tasks.html"),
        include_str!("../../pkm-core/src/hearth_templates/tasks.html")
    );
    assert_eq!(
        content(".frostflake/home/cards/notes.html"),
        include_str!("../../pkm-core/src/hearth_templates/notes.html")
    );
    assert_eq!(
        content(".frostflake/home/cards/quick-capture.html"),
        include_str!("../../pkm-core/src/hearth_templates/quick-capture.html")
    );
    assert_eq!(
        content(".frostflake/home/cards/daily-note.html"),
        include_str!("../../pkm-core/src/hearth_templates/daily-note.html")
    );
    let layout = pkm_core::hearth::validate_layout(content(pkm_core::hearth::LAYOUT_PATH)).unwrap();
    assert_eq!(layout, pkm_core::hearth::default_layout());
}

#[test]
fn hearth_vault_helpers_are_id_scoped_revision_checked_and_keep_removed_cards() {
    let fixture = tempfile::tempdir().unwrap();
    let vault = Vault::open(fixture.path()).unwrap();
    let source = include_str!("../../pkm-core/src/hearth_templates/tasks.html");
    let created = vault.write_hearth_card("card_1", source, None).unwrap();
    assert_eq!(
        vault.read_hearth_card("card_1").unwrap().revision(),
        created.revision()
    );
    assert_eq!(
        vault.read_hearth_card("../outside").unwrap_err().code(),
        "invalid_hearth"
    );

    let layout = pkm_core::hearth::default_layout();
    let saved = vault.write_hearth_layout(&layout, None).unwrap();
    assert_eq!(
        vault.read_hearth_layout().unwrap().unwrap().revision,
        saved.revision
    );
    let mut empty = layout;
    empty.cards.clear();
    let removed = vault
        .write_hearth_layout(&empty, Some(saved.revision.parse().unwrap()))
        .unwrap();
    assert!(
        vault
            .read_hearth_layout()
            .unwrap()
            .unwrap()
            .layout
            .cards
            .is_empty()
    );
    assert_eq!(
        vault.read_hearth_card("card_1").unwrap().revision(),
        created.revision()
    );
    assert_eq!(
        vault.write_hearth_layout(&empty, None).unwrap_err().code(),
        "conflict"
    );
    assert_ne!(saved.revision, removed.revision);

    let (card, artifact) = vault.read_hearth_artifact("card_1").unwrap();
    let state_revision = artifact
        .state_revision
        .expect("starter has a state section");
    let edit = pkm_core::artifact::StateEdit::Append {
        record: pkm_core::artifact_state::Record {
            id: "record-1".into(),
            data: pkm_core::artifact_state::RecordData::Value {
                ts: "2026-12-13T00:00:00Z".into(),
                d: "device".into(),
                v: serde_json::json!({"ok": true}),
            },
        },
    };
    let (updated, snapshot) = vault
        .write_hearth_artifact("card_1", card.revision(), &edit)
        .unwrap();
    assert_ne!(card.revision(), updated.revision());
    assert_eq!(snapshot.records.len(), 1);
    let stale = pkm_core::artifact::StateEdit::Replace {
        expected_state_revision: state_revision,
        records: Vec::new(),
    };
    assert_eq!(
        vault
            .write_hearth_artifact("card_1", updated.revision(), &stale)
            .unwrap_err()
            .code(),
        "state_conflict"
    );
}

#[test]
fn every_seeded_note_parses_and_its_links_resolve() {
    let plan = seed_plan(TODAY);
    let paths: Vec<&str> = plan.iter().map(|file| file.path.as_str()).collect();
    for file in &plan {
        if file.path.ends_with(".md") {
            let text = std::str::from_utf8(&file.bytes).unwrap();
            for link in markdown_links(text) {
                let resolved = paths
                    .iter()
                    .any(|path| *path == link || *path == format!("{link}.md"));
                assert!(resolved, "{}: unresolved link {link}", file.path);
            }
        }
    }
}

#[test]
fn every_page_of_the_guide_reads_and_leads_somewhere() {
    let fixture = tempfile::tempdir().unwrap();
    let vault = create_vault(fixture.path());
    vault.seed_object_notebook(true).unwrap();
    let files = fixture.path();
    let mut paths = Vec::new();
    for folder in fs::read_dir(files).unwrap() {
        let folder = folder.unwrap().file_name().into_string().unwrap();
        if folder.starts_with('.') {
            continue;
        }
        for file in fs::read_dir(files.join(&folder)).unwrap() {
            let name = file.unwrap().file_name().into_string().unwrap();
            paths.push(format!("{folder}/{name}"));
        }
    }
    // The left panel shows where to start.
    let pinned = fs::read_to_string(files.join(".frostflake/pinned.json")).unwrap();
    assert!(pinned.contains("Notes/Start here.md"), "{pinned}");
    assert!(paths.iter().any(|path| path == "Notes/Start here.md"));
    for path in &paths {
        if !path.ends_with(".md") || path.starts_with("Templates/") {
            continue;
        }
        let text = fs::read_to_string(files.join(path)).unwrap();
        assert!(!text.contains("{{TODAY}}"), "{path}");
        assert!(pkm_objects::join::values(&text).is_ok(), "{path}");
        for link in markdown_links(&text.replace("`[[`", "")) {
            let found = paths
                .iter()
                .any(|path| *path == link || *path == format!("{link}.md"));
            assert!(found, "{path}: {link} leads nowhere");
        }
    }
    let types = vault.object_types().unwrap();
    let book = types.get("Book").unwrap();
    assert_eq!(book.templates, ["Templates/Reading notes.md"]);
    for (base, total) in [("Books", 2), ("People", 2), ("Files", 1), ("Daily", 1)] {
        let base = format!("Views/{base}.base");
        let shown = vault.query_base(Some(&base), 0, 0, 0).unwrap();
        assert_eq!(shown.total, total, "{base}");
    }
    let drawing = "Drawings/Garden plan.excalidraw.md";
    let source = fs::read_to_string(files.join(drawing)).unwrap();
    let scene = source.split("```json\n").nth(1).unwrap();
    let scene = scene.split("\n```").next().unwrap();
    let scene: serde_json::Value = serde_json::from_str(scene).unwrap();
    assert_eq!(scene["elements"].as_array().unwrap().len(), 6);
}

fn markdown_links(text: &str) -> Vec<String> {
    let mut links = Vec::new();
    let mut rest = text;
    while let Some(open) = rest.find("[[") {
        let after = &rest[open + 2..];
        let Some(close) = after.find("]]") else { break };
        let inner = &after[..close];
        let target = inner.split(['#', '|', '^']).next().unwrap_or("").trim();
        if !target.is_empty() {
            links.push(target.to_owned());
        }
        rest = &after[close + 2..];
    }
    links
}

#[test]
fn the_seeded_bases_evaluate_over_the_seeded_notes() {
    let fixture = tempfile::tempdir().unwrap();
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    let vault = Vault::open_with_batch_state(fixture.path(), state.path().join("batch")).unwrap();
    vault.seed_with(TODAY, &seed_plan(TODAY)).unwrap();
    let plan = seed_plan(TODAY);
    for file in &plan {
        let on_disk = fs::read(fixture.path().join(&file.path)).unwrap();
        assert_eq!(on_disk, file.bytes, "{}", file.path);
    }
    let inbox = vault.query_base(Some("Inbox.base"), 0, 0, 0).unwrap();
    assert_eq!(inbox.total, 1, "one unprocessed capture");
    let tasks = vault.query_base(Some("Tasks.base"), 0, 0, 0).unwrap();
    // A database lists notes: the one open Task object. The task in the daily
    // note is a line, which the Tasks view and `list_tasks` show.
    assert_eq!(tasks.total, 1, "the open Task object");
    let daily = fs::read_to_string(fixture.path().join(format!("Daily/{TODAY}.md"))).unwrap();
    assert!(
        daily.contains("#task"),
        "daily note carries a task: {daily}"
    );
}

#[test]
fn seeding_a_non_empty_folder_is_refused_and_writes_nothing() {
    let fixture = tempfile::tempdir().unwrap();
    fs::write(fixture.path().join("Existing.md"), "# Existing\n").unwrap();
    let vault = Vault::open(fixture.path()).unwrap();
    let error = vault.seed().unwrap_err();
    assert_eq!(error.code(), "vault_not_empty", "{error}");
    assert!(!fixture.path().join("Start here.md").exists());
    assert_eq!(
        fs::read_to_string(fixture.path().join("Existing.md")).unwrap(),
        "# Existing\n"
    );
}

fn create_vault(root: &std::path::Path) -> Vault {
    let state = tempfile::tempdir().unwrap();
    let dir = state.path().join("batch");
    fs::create_dir(&dir).unwrap();
    let vault = Vault::open_with_batch_state(root, &dir).unwrap();
    std::mem::forget(state);
    vault
}

#[test]
fn create_object_uses_the_shipped_template_when_the_file_is_missing() {
    // The seed plan ships each default type's definition template, so a
    // seeded vault creates objects from those files.
    let plan = seed_plan(TODAY);
    let person = plan
        .iter()
        .find(|file| file.path == "Templates/Person.md")
        .expect("the seed ships the Person definition");
    let text = std::str::from_utf8(&person.bytes).unwrap();
    assert!(
        text.contains("frostflake:\n") && text.contains("plural: People"),
        "{text}"
    );
    assert!(
        !plan
            .iter()
            .any(|file| file.path == ".frostflake/types.json"),
        "definitions live in templates, not types.json"
    );
    let fixture = tempfile::tempdir().unwrap();
    let vault = create_vault(fixture.path());
    vault.seed_with(TODAY, &seed_plan(TODAY)).unwrap();
    let created = vault
        .create_object(
            "seed-fallback-1",
            "Person",
            "Bea Example",
            "2026-12-11T09:00:00+01:00",
            &BTreeMap::new(),
        )
        .unwrap();
    let text = fs::read_to_string(fixture.path().join(&created.path)).unwrap();
    assert!(text.contains("type: Person"), "{text}");
}
