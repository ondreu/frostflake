//! An artifact or a canvas made by the chat is a file of its own: it is
//! created without overwriting, listed, edited in place, and undone into the
//! Trash. Other HTML files stay attachments.

use std::fs;

use pkm_core::transaction::Patch;
use pkm_vault_fs::{BatchItem, BatchOperation, BatchRequest, Vault};

const PAGE: &str = "<!doctype html>\r\n<main>\u{e9} one</main>\r\n<script>go()</script>";

#[test]
fn created_files_are_listed_edited_in_place_and_undone() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("Game.artifact.html"), "mine").unwrap();
    fs::write(root.path().join("page.html"), "<p>saved page</p>").unwrap();
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    let vault = Vault::open_with_batch_state(root.path(), state.path().join("batch")).unwrap();

    for (name, source) in [
        ("Game.artifact.html", PAGE),
        ("Map.canvas", "{\"nodes\":[],\"edges\":[]}\n"),
    ] {
        let path = vault
            .import_attachment_with_setting(source.as_bytes(), name, Some(""), None, 1 << 20, None)
            .unwrap()
            .path;
        let listed = vault.list_paths().unwrap();
        assert!(listed.contains(&path), "{path} in {listed:?}");
        assert!(!listed.iter().any(|path| path == "page.html"), "{listed:?}");

        let note = vault.read_note(&path).unwrap();
        assert_eq!(note.source(), source);
        let edited = vault
            .edit_note_patches(
                &path,
                note.revision(),
                &[Patch {
                    start_byte: 0,
                    end_byte: 0,
                    replacement: " ".into(),
                }],
                None,
            )
            .unwrap()
            .note;
        assert_eq!(
            fs::read_to_string(root.path().join(&path)).unwrap(),
            format!(" {source}")
        );

        let undone = vault
            .apply_batch(BatchRequest {
                batch_id: format!("undo-{name}"),
                items: vec![BatchItem {
                    item_id: "undo".into(),
                    path: path.clone(),
                    operation: BatchOperation::Delete {
                        expected_revision: edited.revision().to_string(),
                    },
                }],
                reason: None,
                now: None,
                time_zone: None,
            })
            .unwrap();
        let undone = serde_json::to_value(&undone).unwrap();
        assert_eq!(undone["items"][0]["status"], "applied", "{undone}");
        assert!(!root.path().join(&path).exists());
    }
    assert_eq!(
        fs::read_to_string(root.path().join("Game.artifact.html")).unwrap(),
        "mine"
    );
}
