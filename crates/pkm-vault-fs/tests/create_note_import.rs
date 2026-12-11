//! T5/T5b: plain-note creation and attachment import on the shared core.
//!
//! `Vault::create_note` plans through `Vault::plan_note` (the same planner
//! MCP `create_note` uses) and writes through the batch create path, so the
//! bytes and the refusal codes match MCP for the same request.
//! `Vault::import_attachment` plans the folder and unique name in the core
//! (Obsidian `attachmentFolderPath` for external vaults, our default folder
//! otherwise) and writes the exact bytes without overwriting.

use std::{fs, path::Path};

use pkm_vault_fs::{Vault, VaultError};
use serde_json::json;

const NOW: &str = "2026-12-11T10:00:00+01:00[Europe/Prague]";

struct Fixture {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
}

fn fixture(app_json: Option<&str>) -> Fixture {
    let root = tempfile::tempdir().unwrap();
    if let Some(app) = app_json {
        fs::create_dir_all(root.path().join(".obsidian")).unwrap();
        fs::write(root.path().join(".obsidian/app.json"), app).unwrap();
    }
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    Fixture { root, state }
}

fn open(fixture: &Fixture) -> Vault {
    Vault::open_with_batch_state(fixture.root.path(), fixture.state.path().join("batch")).unwrap()
}

fn code(error: &VaultError) -> &str {
    error.code()
}

fn read(root: &Path, rel: &str) -> Vec<u8> {
    fs::read(root.join(rel)).unwrap()
}

// ---- T5: create_note ----------------------------------------------------

#[test]
fn create_note_at_root_matches_mcp_bytes() {
    let f = fixture(None);
    let vault = open(&f);
    let receipt = vault
        .create_note("T5 note", None, "Hello body.\n", None, NOW)
        .unwrap();
    assert_eq!(receipt.path, "T5 note.md");
    assert_eq!(
        read(f.root.path(), "T5 note.md"),
        b"# T5 note\n\nHello body.\n".to_vec()
    );
    // The second create of the same request is refused `exists`.
    let again = vault.create_note("T5 note", None, "Hello body.\n", None, NOW);
    assert_eq!(code(&again.unwrap_err()), "exists");
}

#[test]
fn create_note_in_folder_creates_the_folder() {
    let f = fixture(None);
    let vault = open(&f);
    let receipt = vault
        .create_note("Deep note", Some("Research/Deep"), "", None, NOW)
        .unwrap();
    assert_eq!(receipt.path, "Research/Deep/Deep note.md");
    assert_eq!(
        read(f.root.path(), &receipt.path),
        b"# Deep note\n".to_vec()
    );
}

#[test]
fn create_note_from_template_renders_and_appends_body() {
    let f = fixture(None);
    fs::create_dir_all(f.root.path().join("Templates")).unwrap();
    fs::write(
        f.root.path().join("Templates/Meet.md"),
        "# {{title}}\n\nDate: {{date}} at {{time}}\n",
    )
    .unwrap();
    let vault = open(&f);
    let receipt = vault
        .create_note(
            "Standup",
            None,
            "Agenda item.\n",
            Some("Templates/Meet.md"),
            NOW,
        )
        .unwrap();
    assert_eq!(receipt.path, "Standup.md");
    assert_eq!(
        read(f.root.path(), "Standup.md"),
        b"# Standup\n\nDate: 2026-12-11 at 10:00\n\nAgenda item.\n".to_vec()
    );
}

#[test]
fn create_note_refuses_a_missing_template() {
    let f = fixture(None);
    // The folder exists; the file does not (a missing folder is
    // `template_folder_missing`, as daily notes refuse it).
    fs::create_dir_all(f.root.path().join("Templates")).unwrap();
    let vault = open(&f);
    let err = vault
        .create_note("Standup", None, "", Some("Templates/Gone.md"), NOW)
        .unwrap_err();
    assert_eq!(code(&err), "template_missing");
    assert!(!f.root.path().join("Standup.md").exists());
}

// ---- T5b: import_attachment ----------------------------------------------

#[test]
fn import_uses_the_default_folder_and_unique_names() {
    let f = fixture(None);
    let vault = open(&f);
    let png = b"\x89PNG synthetic image bytes";
    let first = vault
        .import_attachment(png, "pixel.png", None, None)
        .unwrap();
    assert_eq!(first.path, "Attachments/pixel.png");
    assert_eq!(first.embed, "![[Attachments/pixel.png]]");
    let second = vault
        .import_attachment(png, "pixel.png", None, None)
        .unwrap();
    assert_eq!(second.path, "Attachments/pixel 1.png");
    let third = vault
        .import_attachment(png, "pixel.png", None, None)
        .unwrap();
    assert_eq!(third.path, "Attachments/pixel 2.png");
    // No import ever overwrites: every file holds the exact bytes.
    for path in [&first.path, &second.path, &third.path] {
        assert_eq!(read(f.root.path(), path), png.to_vec());
    }
}

#[test]
fn import_refuses_traversal_and_separators() {
    let f = fixture(None);
    let vault = open(&f);
    for name in [
        "../evil.png",
        "a/b.png",
        "a\\b.png",
        "..",
        ".hidden.png",
        "",
    ] {
        let err = vault.import_attachment(b"x", name, None, None).unwrap_err();
        assert_eq!(code(&err), "invalid_attachment_name", "name {name:?}");
    }
    assert!(!f.root.path().join("evil.png").exists());
}

#[test]
fn import_follows_obsidian_attachment_folder() {
    // "/" puts the file at the vault root.
    let f = fixture(Some("{\"attachmentFolderPath\": \"/\"}"));
    let vault = open(&f);
    let got = vault
        .import_attachment(b"root bytes", "root.png", None, None)
        .unwrap();
    assert_eq!(got.path, "root.png");

    // "./" puts it beside the note.
    let f = fixture(Some("{\"attachmentFolderPath\": \"./\"}"));
    fs::write(f.root.path().join("Note.md"), "# Note\n").unwrap();
    let vault = open(&f);
    let got = vault
        .import_attachment(b"beside", "side.png", None, Some("Note.md"))
        .unwrap();
    assert_eq!(got.path, "side.png");
}

#[test]
fn import_obsidian_subfolder_and_named_folder() {
    // "./sub" puts it in a subfolder of the note's folder.
    let f = fixture(Some("{\"attachmentFolderPath\": \"./sub\"}"));
    fs::create_dir_all(f.root.path().join("Research")).unwrap();
    fs::write(f.root.path().join("Research/Note.md"), "# Note\n").unwrap();
    let vault = open(&f);
    let got = vault
        .import_attachment(b"sub", "img.png", None, Some("Research/Note.md"))
        .unwrap();
    assert_eq!(got.path, "Research/sub/img.png");

    // A named folder is vault-relative.
    let f = fixture(Some("{\"attachmentFolderPath\": \"Assets\"}"));
    let vault = open(&f);
    let got = vault
        .import_attachment(b"named", "img.png", None, None)
        .unwrap();
    assert_eq!(got.path, "Assets/img.png");
}

#[test]
fn import_explicit_folder_wins_and_embeds_follow_kind() {
    let f = fixture(Some("{\"attachmentFolderPath\": \"Assets\"}"));
    let vault = open(&f);
    // An explicit folder (the explorer drop target) wins over the setting.
    let got = vault
        .import_attachment(b"%PDF-1.7 synthetic", "doc.pdf", Some("Research"), None)
        .unwrap();
    assert_eq!(got.path, "Research/doc.pdf");
    assert_eq!(got.embed, "![[Research/doc.pdf]]");
    // A non-embeddable type gets a plain vault link.
    let got = vault
        .import_attachment(b"PK synthetic zip", "pack.zip", Some("Research"), None)
        .unwrap();
    assert_eq!(got.embed, "[[Research/pack.zip]]");
    let _ = json!(null);
}
