//! `AGENTS.md`: the user's rules for every AI, kept as an ordinary note.

use pkm_vault_fs::{FolderScope, Vault};

#[test]
fn a_rule_starts_the_file_and_the_next_one_joins_it() {
    let root = tempfile::tempdir().unwrap();
    let vault = Vault::open(root.path()).unwrap();
    assert_eq!(vault.agent_rules(), None);
    assert_eq!(
        vault.add_agent_rule("Name meetings by date").unwrap(),
        ("- Name meetings by date".into(), true)
    );
    vault.add_agent_rule("Leave Archive alone").unwrap();
    assert!(!vault.add_agent_rule("leave archive ALONE").unwrap().1);
    let text = std::fs::read_to_string(root.path().join("AGENTS.md")).unwrap();
    assert!(
        text.ends_with("- Name meetings by date\n- Leave Archive alone\n"),
        "{text}"
    );
    assert!(vault.agent_rules().unwrap().contains("Leave Archive alone"));
    assert_eq!(
        vault.add_agent_rule(" ").unwrap_err().code(),
        "invalid_rule"
    );
}

#[test]
fn what_the_user_wrote_stays_and_the_app_only_starts_the_file() {
    let root = tempfile::tempdir().unwrap();
    let vault = Vault::open(root.path()).unwrap();
    vault.write_ai_file("AGENTS.md", "# Mine\n", None).unwrap();
    // Made once: it is changed as the note it is.
    assert!(vault.write_ai_file("AGENTS.md", "gone", None).is_err());
    let revision = vault.read_note("AGENTS.md").unwrap().revision();
    assert!(
        vault
            .write_ai_file("AGENTS.md", "gone", Some(revision))
            .is_err()
    );
    assert!(vault.write_ai_file("Other.md", "x", None).is_err());
    vault.add_agent_rule("One").unwrap();
    assert_eq!(
        std::fs::read_to_string(root.path().join("AGENTS.md")).unwrap(),
        "# Mine\n\n## Rules\n\n- One\n"
    );
}

#[test]
fn a_client_of_one_folder_neither_reads_nor_writes_the_rules() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir(root.path().join("Work")).unwrap();
    std::fs::write(root.path().join("AGENTS.md"), "- One\n").unwrap();
    let mut vault = Vault::open(root.path()).unwrap();
    let work = || Some(FolderScope::new(&["Work"]).unwrap());
    vault.set_scopes(work(), work()).unwrap();
    assert_eq!(vault.agent_rules(), None);
    assert_eq!(
        vault.add_agent_rule("Two").unwrap_err().code(),
        "out_of_scope"
    );
    std::fs::remove_file(root.path().join("AGENTS.md")).unwrap();
    assert_eq!(
        vault.add_agent_rule("Two").unwrap_err().code(),
        "out_of_scope"
    );
    assert!(!root.path().join("AGENTS.md").exists());
}
