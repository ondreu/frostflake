//! Moving one task on a synthetic vault: the bytes that move, the bytes that
//! stay, and what is refused before anything is written.

use std::fs;

use pkm_core::Note;
use pkm_vault_fs::{FolderScope, MoveTaskReceipt, MoveTaskRequest, Vault, VaultError};
use tempfile::TempDir;

const STALE: &str = "0000000000000000000000000000000000000000000000000000000000000000";

fn revision(text: &str) -> String {
    Note::from_source(text.to_owned()).revision().to_string()
}

fn vault(files: &[(&str, &str)]) -> (TempDir, Vault) {
    let root = tempfile::tempdir().unwrap();
    for (path, text) in files {
        let path = root.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
    // Every checkbox is a task.
    fs::create_dir(root.path().join(".frostflake")).unwrap();
    fs::write(
        root.path().join(".frostflake/tasks.json"),
        r#"{"filter":""}"#,
    )
    .unwrap();
    let vault = Vault::open(root.path()).unwrap();
    (root, vault)
}

fn read(root: &TempDir, path: &str) -> String {
    String::from_utf8(fs::read(root.path().join(path)).unwrap()).unwrap()
}

/// A move of the task on `line` of `source`, the text of `path`.
fn moving<'a>(path: &'a str, line: usize, expected: &'a str) -> MoveTaskRequest<'a> {
    MoveTaskRequest {
        path,
        line: Some(line),
        task_id: None,
        target_path: None,
        heading: None,
        expected_revision: expected,
        expected_target_revision: None,
        reason: None,
        dry_run: false,
    }
}

/// The receipt's line is where the task now stands, and its revisions are
/// those of the files.
fn check(root: &TempDir, receipt: &MoveTaskReceipt) {
    let target = read(root, &receipt.target_path);
    let from_line: String = target
        .split_inclusive('\n')
        .skip(receipt.line - 1)
        .collect();
    assert!(from_line.starts_with(&receipt.text), "{receipt:?}");
    assert_eq!(receipt.target_revision, revision(&target));
    assert_eq!(receipt.revision, revision(&read(root, &receipt.path)));
}

#[test]
fn a_task_moves_with_what_is_under_it_byte_for_byte() {
    let from = "\u{feff}# Loď\r\n\r\n- [ ] Trup\r\n    - [ ] Brousit #a\r\n      zrno 80\r\n\r\n        - [x] papír\r\n    \t- hluboko\r\n    - [ ] Lak\r\n\r\nKonec";
    let to = "\u{feff}# Dům\r\n\r\n- [ ] Střecha";
    let (root, vault) = vault(&[("A/From.md", from), ("B/To.md", to)]);
    let expected = revision(from);
    let request = MoveTaskRequest {
        target_path: Some("B/To.md"),
        ..moving("A/From.md", 4, &expected)
    };

    let planned = vault
        .move_task(MoveTaskRequest {
            dry_run: true,
            ..request.clone()
        })
        .unwrap();
    assert!(!planned.changed && planned.dry_run);
    assert_eq!(read(&root, "A/From.md"), from);
    assert_eq!(read(&root, "B/To.md"), to);

    let receipt = vault.move_task(request).unwrap();
    let lines = "- [ ] Brousit #a\r\n  zrno 80\r\n\r\n    - [x] papír\r\n\t- hluboko\r\n";
    assert_eq!(receipt.text, lines);
    assert_eq!((receipt.text, receipt.line), (planned.text, planned.line));
    assert_eq!((receipt.moved, receipt.changed), (2, true));
    assert_eq!(
        read(&root, "A/From.md"),
        "\u{feff}# Loď\r\n\r\n- [ ] Trup\r\n    - [ ] Lak\r\n\r\nKonec"
    );
    assert_eq!(read(&root, "B/To.md"), format!("{to}\r\n{lines}"));
}

#[test]
fn a_moved_task_takes_the_line_endings_of_its_new_note() {
    let from = "\u{feff}- [ ] A\n\t- [ ] b\n- [ ] C\n";
    let to = "x\r\n";
    let (root, vault) = vault(&[("From.md", from), ("To.md", to), ("Empty.md", "")]);
    let expected = revision(from);
    let receipt = vault
        .move_task(MoveTaskRequest {
            target_path: Some("To.md"),
            ..moving("From.md", 1, &expected)
        })
        .unwrap();
    check(&root, &receipt);
    assert_eq!(read(&root, "From.md"), "\u{feff}- [ ] C\n");
    assert_eq!(read(&root, "To.md"), "x\r\n- [ ] A\r\n\t- [ ] b\r\n");
    let receipt = vault
        .move_task(MoveTaskRequest {
            target_path: Some("Empty.md"),
            ..moving("From.md", 1, &receipt.revision)
        })
        .unwrap();
    check(&root, &receipt);
    assert_eq!(read(&root, "From.md"), "\u{feff}");
    assert_eq!(read(&root, "Empty.md"), "- [ ] C\n");
}

#[test]
fn a_heading_names_the_place_in_another_note_and_in_the_same_one() {
    let from = "## Now\n- [ ] A ^a1\n  - [ ] a\n\n## Later\n\nText\n\n## Done\n";
    let to = "# P\n\n## Next\n- [ ] first\n\n## Other\nend\n";
    let (root, vault) = vault(&[("From.md", from), ("To.md", to)]);
    let expected = revision(from);
    let down = vault
        .move_task(MoveTaskRequest {
            line: None,
            task_id: Some("^a1"),
            heading: Some("later"),
            ..moving("From.md", 0, &expected)
        })
        .unwrap();
    check(&root, &down);
    assert_eq!(
        (down.line, down.revision == down.target_revision),
        (6, true)
    );
    assert_eq!(
        read(&root, "From.md"),
        "## Now\n\n## Later\n\nText\n- [ ] A ^a1\n  - [ ] a\n\n## Done\n"
    );
    // Naming the note itself is the same move, here back up.
    let up = vault
        .move_task(MoveTaskRequest {
            target_path: Some("From.md"),
            heading: Some("## Now"),
            ..moving("From.md", down.line, &down.revision)
        })
        .unwrap();
    check(&root, &up);
    assert_eq!(read(&root, "From.md"), from);

    let away = vault
        .move_task(MoveTaskRequest {
            target_path: Some("To.md"),
            heading: Some("Next"),
            expected_target_revision: Some(&revision(to)),
            ..moving("From.md", 2, &up.revision)
        })
        .unwrap();
    check(&root, &away);
    assert_eq!(
        read(&root, "To.md"),
        "# P\n\n## Next\n- [ ] first\n- [ ] A ^a1\n  - [ ] a\n\n## Other\nend\n"
    );
    assert_eq!(
        read(&root, "From.md"),
        "## Now\n\n## Later\n\nText\n\n## Done\n"
    );
}

/// The place touches the lines that go: one write still has both patches.
#[test]
fn a_nested_task_at_the_end_moves_out_of_its_parent() {
    let note = "- [ ] A\n  - [ ] b";
    let (root, vault) = vault(&[("N.md", note)]);
    let expected = revision(note);
    let receipt = vault.move_task(moving("N.md", 2, &expected)).unwrap();
    assert_eq!(read(&root, "N.md"), "- [ ] A\n\n- [ ] b\n");
    check(&root, &receipt);
}

#[test]
fn every_refusal_leaves_both_notes_as_they_are() {
    let from = "- [ ] A\n\n> - [ ] quoted\n\ntext\n";
    let to = "# To\n";
    let open = "```\ncode\n";
    let (root, mut vault) = vault(&[
        ("In/From.md", from),
        ("In/To.md", to),
        ("In/Open.md", open),
        ("Out/To.md", to),
    ]);
    let expected = revision(from);
    let base = MoveTaskRequest {
        target_path: Some("In/To.md"),
        ..moving("In/From.md", 1, &expected)
    };
    let unchanged = |error: VaultError, code: &str, says: &str| {
        assert_eq!(error.code(), code, "{error}");
        assert!(error.to_string().contains(says), "{error}");
        assert_eq!(read(&root, "In/From.md"), from);
        assert_eq!(read(&root, "In/To.md"), to);
        assert_eq!(read(&root, "In/Open.md"), open);
        assert_eq!(read(&root, "Out/To.md"), to);
    };
    for (request, code, says) in [
        (
            MoveTaskRequest {
                expected_target_revision: Some(STALE),
                ..base.clone()
            },
            "conflict",
            "In/To.md",
        ),
        (
            MoveTaskRequest {
                target_path: Some("In/None.md"),
                ..base.clone()
            },
            "note_not_found",
            "In/None.md",
        ),
        (
            MoveTaskRequest {
                target_path: Some("In/from.md"),
                ..base.clone()
            },
            "invalid_request",
            "same note",
        ),
        (
            MoveTaskRequest {
                target_path: Some("In/To.txt"),
                ..base.clone()
            },
            "not_a_note",
            "In/To.txt",
        ),
        (
            MoveTaskRequest {
                heading: Some("Never"),
                ..base.clone()
            },
            "heading_not_found",
            "Never",
        ),
        (
            MoveTaskRequest {
                target_path: Some("In/Open.md"),
                ..base.clone()
            },
            "task_place_unfit",
            "In/Open.md",
        ),
        (
            MoveTaskRequest {
                line: Some(3),
                ..base.clone()
            },
            "task_not_a_list_line",
            "quote",
        ),
    ] {
        unchanged(vault.move_task(request).unwrap_err(), code, says);
    }
    let error = vault
        .move_task(MoveTaskRequest {
            line: Some(5),
            ..base.clone()
        })
        .unwrap_err();
    assert!(matches!(error, VaultError::InvalidTaskText(_)), "{error}");
    let error = vault
        .move_task(MoveTaskRequest {
            expected_revision: STALE,
            ..base.clone()
        })
        .unwrap_err();
    assert!(matches!(error, VaultError::Edit(_)), "{error}");

    vault
        .set_scopes(None, Some(FolderScope::new(&["In"]).unwrap()))
        .unwrap();
    let out = MoveTaskRequest {
        target_path: Some("Out/To.md"),
        ..base.clone()
    };
    unchanged(vault.move_task(out).unwrap_err(), "out_of_scope", "");
    vault
        .set_scopes(None, Some(FolderScope::new(&["Out"]).unwrap()))
        .unwrap();
    let out = MoveTaskRequest {
        target_path: Some("Out/To.md"),
        ..base
    };
    unchanged(vault.move_task(out).unwrap_err(), "out_of_scope", "");

    // Already at the end of its own note.
    let (root, vault) = self::vault(&[("One.md", "- [ ] A\n")]);
    let expected = revision("- [ ] A\n");
    let error = vault.move_task(moving("One.md", 1, &expected)).unwrap_err();
    assert_eq!(error.code(), "task_already_there");
    assert_eq!(read(&root, "One.md"), "- [ ] A\n");
}
