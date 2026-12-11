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
fn every_seeded_note_parses_its_links_resolve_and_its_table_is_current() {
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
    let table = plan
        .iter()
        .find(|file| file.path == "Projects/Atlas.md")
        .unwrap();
    let text = std::str::from_utf8(&table.bytes).unwrap();
    let range = pkm_core::table_recalc::table_ranges(text)
        .into_iter()
        .next()
        .expect("the sample project holds a table");
    let patches = pkm_core::table_recalc::recalculate_table(text, range).unwrap();
    assert!(
        patches.is_empty(),
        "stored table values are current: {patches:?}"
    );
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
    assert!(tasks.total >= 2, "open tasks listed: {}", tasks.total);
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
    let fixture = tempfile::tempdir().unwrap();
    fs::create_dir_all(fixture.path().join(".frostflake")).unwrap();
    fs::write(
        fixture.path().join(".frostflake/types.json"),
        pkm_objects::default_types_json(),
    )
    .unwrap();
    let vault = create_vault(fixture.path());
    let created = vault
        .create_object(
            "seed-fallback-1",
            "Person",
            "Ada Example",
            "2026-12-11T09:00:00+01:00",
            &BTreeMap::new(),
        )
        .unwrap();
    let text = fs::read_to_string(fixture.path().join(&created.path)).unwrap();
    assert!(text.contains("type: Person"), "{text}");
    assert!(!fixture.path().join("Templates/Person.md").exists());
}
