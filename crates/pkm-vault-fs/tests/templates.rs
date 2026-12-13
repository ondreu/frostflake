//! Templates in the vault: listing the detected folder, creating from a
//! template, and inserting one — byte-exact through the shared core.

use std::fs;

use pkm_vault_fs::Vault;

const NOW: &str = "2026-12-11T10:00:00+01:00[Europe/Prague]";

struct Fixture {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
}

fn fixture() -> Fixture {
    Fixture {
        root: tempfile::tempdir().unwrap(),
        state: tempfile::tempdir().unwrap(),
    }
}

fn open(fixture: &Fixture) -> Vault {
    Vault::open_with_batch_state(fixture.root.path(), fixture.state.path()).unwrap()
}

fn write(fixture: &Fixture, path: &str, text: &str) {
    let target = fixture.root.path().join(path);
    fs::create_dir_all(target.parent().unwrap()).unwrap();
    fs::write(target, text).unwrap();
}

#[test]
fn list_templates_reads_the_detected_folder_and_the_root_fallback() {
    let f = fixture();
    write(&f, "Templates/Person.md", "# {{title}}\n");
    write(&f, "Templates/Meeting.md", "# Meeting\n");
    write(&f, "Notes/Not a template.md", "# Hi\n");
    let vault = open(&f);
    let list = vault.list_templates().unwrap();
    assert_eq!(list.templates_folder, None);
    assert_eq!(
        list.templates
            .iter()
            .map(|t| t.path.as_str())
            .collect::<Vec<_>>(),
        ["Templates/Meeting.md", "Templates/Person.md"]
    );

    // Obsidian's own configuration wins over the root fallback.
    write(&f, ".obsidian/templates.json", "{\"folder\":\"Tpl\"}");
    write(&f, "Tpl/Day.md", "# Day\n");
    let list = vault.list_templates().unwrap();
    assert_eq!(list.templates_folder.as_deref(), Some("Tpl"));
    assert_eq!(
        list.templates
            .iter()
            .map(|t| t.path.as_str())
            .collect::<Vec<_>>(),
        ["Tpl/Day.md"]
    );
}

#[test]
fn create_from_template_writes_the_rendered_note_once() {
    let f = fixture();
    write(
        &f,
        "Templates/Meet.md",
        "---\ntags: [meet]\n---\n\n# {{title}}\n\n{{cursor}}Agenda.\n",
    );
    let vault = open(&f);
    let receipt = vault
        .create_from_template("Standup", None, "", "Templates/Meet.md", NOW)
        .unwrap();
    assert_eq!(receipt.path, "Standup.md");
    let bytes = fs::read_to_string(f.root.path().join("Standup.md")).unwrap();
    assert_eq!(bytes, "---\ntags: [meet]\n---\n\n# Standup\n\nAgenda.\n");
    assert_eq!(receipt.cursor_byte, Some(bytes.find("Agenda.").unwrap()));
    // A second create refuses instead of overwriting.
    let err = vault
        .create_from_template("Standup", None, "", "Templates/Meet.md", NOW)
        .unwrap_err();
    assert_eq!(err.code(), "exists");
    // The template itself is untouched.
    assert!(
        fs::read_to_string(f.root.path().join("Templates/Meet.md"))
            .unwrap()
            .contains("{{cursor}}")
    );
}

#[test]
fn insert_template_merges_frontmatter_and_is_revision_checked() {
    let f = fixture();
    write(
        &f,
        "Templates/Person.md",
        "---\ntags: [person]\ncompany: Acme\n---\n\n# {{title}}\n\n{{cursor}}Notes.\n",
    );
    write(&f, "Ada.md", "---\ntags: [work]\n---\n\n# Ada\n\nTail.\n");
    let vault = open(&f);
    let note = vault.read_note("Ada.md").unwrap();
    let revision = note.revision();
    let at = note.source().find("Tail.").unwrap();
    let receipt = vault
        .insert_template(pkm_vault_fs::TemplateInsert {
            path: "Ada.md",
            template_path: "Templates/Person.md",
            expected_revision: revision,
            at_byte: at,
            replace_len: 0,
            now: NOW,
            reason: None,
        })
        .unwrap();
    // The template body (blank line included) lands at the caret; the one
    // new key joins the frontmatter; every other byte is the note's own.
    assert_eq!(
        fs::read_to_string(f.root.path().join("Ada.md")).unwrap(),
        "---\ntags: [work]\ncompany: Acme\n---\n\n# Ada\n\n\n# Ada\n\nNotes.\nTail.\n"
    );
    assert_eq!(receipt.cursor_byte, {
        let text = fs::read_to_string(f.root.path().join("Ada.md")).unwrap();
        text.find("Notes.").unwrap()
    });
    // A stale revision writes nothing.
    let err = vault
        .insert_template(pkm_vault_fs::TemplateInsert {
            path: "Ada.md",
            template_path: "Templates/Person.md",
            expected_revision: revision,
            at_byte: 0,
            replace_len: 0,
            now: NOW,
            reason: None,
        })
        .unwrap_err();
    assert_eq!(err.code(), "conflict");
    assert!(
        fs::read_to_string(f.root.path().join("Ada.md"))
            .unwrap()
            .contains("Tail.")
    );
}

#[test]
fn insert_template_refuses_missing_templates_and_bad_ranges() {
    let f = fixture();
    write(&f, "Ada.md", "# Ada\n");
    let vault = open(&f);
    let note = vault.read_note("Ada.md").unwrap();
    let revision = note.revision();
    let err = vault
        .insert_template(pkm_vault_fs::TemplateInsert {
            path: "Ada.md",
            template_path: "Templates/Nope.md",
            expected_revision: revision,
            at_byte: 0,
            replace_len: 0,
            now: NOW,
            reason: None,
        })
        .unwrap_err();
    assert_eq!(err.code(), "template_folder_missing");
    write(&f, "Templates/Empty.md", "Body.\n");
    let err = vault
        .insert_template(pkm_vault_fs::TemplateInsert {
            path: "Ada.md",
            template_path: "Templates/Empty.md",
            expected_revision: revision,
            at_byte: 99,
            replace_len: 0,
            now: NOW,
            reason: None,
        })
        .unwrap_err();
    assert_eq!(err.code(), "invalid_range");
    assert_eq!(
        fs::read_to_string(f.root.path().join("Ada.md")).unwrap(),
        "# Ada\n"
    );
}
