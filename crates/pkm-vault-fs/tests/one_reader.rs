//! Places that used to read a note's Markdown on their own and now ask the
//! syntax tree: each test is a note they read differently from the editor.

use pkm_core::{conventions, csv_block};
use pkm_objects::schema::{SchemaChange, plan_schema_edit};
use serde_json::json;
use std::fs;
use tempfile::TempDir;

fn write(root: &TempDir, path: &str, source: &str) {
    let path = root.path().join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, source).unwrap();
}

#[test]
fn a_table_shown_inside_other_code_is_no_table() {
    let source = "````md\n```csv\na,b\n```\n````\n\n```csv\r\nc,d\r\n```\r\n";
    let found = csv_block::blocks(source);
    assert_eq!(found.len(), 1);
    assert_eq!(&source[found[0].body.clone()], "c,d\r\n");
    // A new row must end as the ones around it do.
    assert_eq!(found[0].eol, "\r\n");
}

#[test]
fn tasks_are_counted_as_the_task_list_has_them() {
    let note = "---\ntype: Note\n--- \n- [ ] one\n1. [ ] two 📅 2026-12-24\n+ [/] three (due:: 2026-12-24)\n\n```\n- [ ] in code\n```\n\n%%\n- [ ] hidden\n%%\n";
    let facts = conventions::parse_note_prefix(note);
    let tasks = &facts.tasks;
    assert_eq!(
        (
            tasks.checkboxes,
            tasks.plain,
            tasks.tasks_plugin,
            tasks.dataview
        ),
        (3, 1, 1, 1)
    );
    assert_eq!(facts.properties, [("type".to_owned(), "Note".to_owned())]);
}

#[test]
fn a_property_goes_into_the_block_every_reader_knows() {
    let change: SchemaChange =
        serde_json::from_value(json!({"action": "add", "key": "pages", "kind": "number"})).unwrap();
    for (open, close) in [("---\n", "...\n"), ("\u{feff}---\r\n", "--- \r\n")] {
        let eol = if open.ends_with("\r\n") { "\r\n" } else { "\n" };
        let source = format!("{open}type: Book{eol}{close}Text{eol}{eol}---{eol}End{eol}");
        let splice = plan_schema_edit(&source, &change).unwrap().splice.unwrap();
        let mut after = source.clone();
        after.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
        let block = pkm_syntax::front::block(&after).unwrap();
        assert!(after[block.body.clone()].contains("pages:"), "{after:?}");
        // Everything outside it, its closing line too, is as it was.
        let old = pkm_syntax::front::block(&source).unwrap();
        assert_eq!(after[block.close.start..], source[old.close.start..]);
        assert!(after.starts_with(&source[..old.body.end]), "{after:?}");
    }
}

#[test]
fn a_capture_ends_its_properties_where_the_editor_does() {
    let source =
        "---\ninbox: app\n...\n\n# Call Ada\n\n```\n- [ ] in code\n```\n\nShe asked about *it*.\n";
    assert!(pkm_inbox::body_of(source).starts_with("# Call Ada"));
}

#[test]
fn a_new_day_takes_over_only_real_tasks() {
    let settings = pkm_daily::DailySettings {
        carry_over: true,
        ..pkm_daily::DailySettings::default()
    };
    let day = |path: &str, source: &str| (path.to_owned(), source.to_owned());
    let plan = pkm_daily::plan_daily_note(
        &settings,
        "2026-12-09",
        "08:00",
        // A task in the template is there already, whatever its list mark.
        Some("* [ ] Feed the cat\n"),
        &[day(
            "Daily/2026-12-08.md",
            "- [ ] Feed the cat\n1. [ ] Numbered\n\n```\n- [ ] in code\n```\n",
        )],
    )
    .unwrap();
    assert_eq!(plan.carried, 1, "{}", plan.source);
    assert!(plan.source.contains("Numbered") && !plan.source.contains("in code"));
}

#[test]
fn a_template_is_put_in_below_properties_of_every_form() {
    let rendered = pkm_daily::render_note(
        "---\ncompany: Acme\n---\nBody\n",
        "A",
        "",
        "08:00",
        "2026-12-09",
    )
    .unwrap();
    for target in ["---\ntype: P\n...\nText\n", "---\ntype: P\n--- \nText\n"] {
        let plan = pkm_daily::plan_insert_template(target, &rendered, 0, 0).unwrap();
        let mut after = target.to_owned();
        let mut patches = plan.patches;
        patches.sort_by_key(|patch| std::cmp::Reverse(patch.start_byte));
        for patch in patches {
            after.replace_range(patch.start_byte..patch.end_byte, &patch.replacement);
        }
        let block = pkm_syntax::front::block(&after).unwrap();
        assert_eq!(&after[block.body.clone()], "type: P\ncompany: Acme\n");
        assert_eq!(&after[block.end()..], "Body\nText\n");
    }
}

#[test]
fn a_template_is_told_the_title_and_type_the_note_shows() {
    let names = |source: &str| pkm_retrieval::template_names(source, "Notes/Plan B.md");
    let own = |title: &str, kind: &str| (title.to_owned(), kind.to_owned());
    assert_eq!(
        names("---\ntype: \"Trip\" # own\n---\n# *Winter* trip #\n"),
        own("Winter trip", "Trip")
    );
    // Neither a comment in code nor a line of the text that looks like a property.
    assert_eq!(
        names("Text\n\n```sh\n# comment\n```\n\ntype: no\n"),
        own("Plan B", "")
    );
}

#[test]
fn a_section_moved_to_its_own_note_keeps_every_link() {
    let root = TempDir::new().unwrap();
    let state = TempDir::new().unwrap();
    write(&root, "Other/C.md", "# C\n");
    let links = "[a](Other/C.md \"Its (title)\") [b [x]](<Other/C.md>) `[c](Other/C.md)`";
    write(
        &root,
        "Log.md",
        &format!("# Log\n\n## Part\n\n{links}\n\n## End\n"),
    );
    write(&root, "Notes/In.md", "See [it](../Log.md#Part).\n");
    let vault = pkm_vault_fs::Vault::open_with_batch_state(root.path(), state.path()).unwrap();
    vault
        .extract_section("Log.md", "Part", "Notes/Part.md", false, None, None)
        .unwrap();
    let made = fs::read_to_string(root.path().join("Notes/Part.md")).unwrap();
    assert!(
        made.contains(
            "[a](../Other/C.md \"Its (title)\") [b [x]](<../Other/C.md>) `[c](Other/C.md)`"
        ),
        "{made}"
    );
    assert_eq!(
        fs::read_to_string(root.path().join("Notes/In.md")).unwrap(),
        "See [it](Part.md#Part).\n"
    );
}
