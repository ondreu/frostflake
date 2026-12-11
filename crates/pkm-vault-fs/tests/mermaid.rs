//! Mermaid edits through the vault: one fence of a multi-fence note,
//! revision-checked, bytes outside the patch untouched.

use pkm_core::Revision;
use pkm_mermaid::Operation;
use pkm_vault_fs::Vault;
use tempfile::TempDir;

const NOTE: &str = "# Doc\n\n```mermaid\nflowchart TD\n    A[One] --> B[Two]\n```\n\n```mermaid\nsequenceDiagram\n    A->>B: hi\n```\n\nTail.\n";

fn vault_with_note() -> (TempDir, Vault, String) {
    let dir = TempDir::new().unwrap();
    std::fs::write(dir.path().join("Note.md"), NOTE).unwrap();
    let vault = Vault::open(dir.path()).unwrap();
    let revision = vault.read_note("Note.md").unwrap().revision().to_string();
    (dir, vault, revision)
}

#[test]
fn edit_mermaid_changes_only_that_fence() {
    let (_dir, vault, revision) = vault_with_note();
    let expected: Revision = revision.parse().unwrap();
    let receipt = vault
        .edit_mermaid(
            "Note.md",
            expected,
            0,
            &[Operation::RelabelNode {
                id: "A".into(),
                label: "Uno".into(),
            }],
            None,
        )
        .unwrap();
    assert!(receipt.changed);
    let edited = vault.read_note("Note.md").unwrap();
    let source = edited.into_source();
    assert!(source.contains("A[Uno]"), "{source}");
    assert!(
        source.contains("sequenceDiagram\n    A->>B: hi"),
        "second fence changed:\n{source}"
    );
    assert!(source.contains("Tail."), "{source}");
}

#[test]
fn edit_mermaid_refuses_a_stale_revision_and_writes_nothing() {
    let (_dir, vault, revision) = vault_with_note();
    let stale: Revision = "0".repeat(64).parse().unwrap();
    let error = vault
        .edit_mermaid(
            "Note.md",
            stale,
            1,
            &[Operation::EditMessage {
                index: 0,
                text: Some("changed".into()),
                arrow: None,
                from: None,
                to: None,
            }],
            None,
        )
        .unwrap_err();
    assert_eq!(error.code(), "conflict");
    let after = vault.read_note("Note.md").unwrap().into_source();
    assert_eq!(after, NOTE);
    let _ = revision;
}

#[test]
fn edit_mermaid_names_a_missing_fence_and_a_no_op_writes_nothing() {
    let (_dir, vault, revision) = vault_with_note();
    let expected: Revision = revision.parse().unwrap();
    let error = vault
        .edit_mermaid("Note.md", expected, 7, &[], None)
        .unwrap_err();
    assert_eq!(error.code(), "diagram_not_found");
    let receipt = vault
        .edit_mermaid("Note.md", expected, 1, &[], None)
        .unwrap();
    assert!(!receipt.changed);
    assert_eq!(
        vault.read_note("Note.md").unwrap().revision().to_string(),
        revision
    );
}
