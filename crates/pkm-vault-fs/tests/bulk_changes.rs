//! Bulk changes on synthetic notebooks: all of a change or nothing, exact
//! Undo, and nothing written on a stale preview or after a crash.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

use pkm_objects::join::Pick;
use pkm_vault_fs::{BulkChange, Selection, Vault};

const BOOK: &str =
    "---\ntype: Book\nauthor: \"\"\nfrostflake:\n  plural: Books\n---\n# {{title}}\n";
const PAPER: &str =
    "---\ntype: Paper\nwriter: \"\"\nfrostflake:\n  plural: Papers\n---\n# {{title}}\n";

fn open(root: &Path) -> Vault {
    let mut vault = Vault::open_with_batch_state(root.join("vault"), root.join("state")).unwrap();
    vault.set_snapshot_root(root.join("versions")).unwrap();
    vault
}

fn notebook(root: &Path) -> Vault {
    let write = |path: &str, text: &str| {
        let path = root.join("vault").join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    };
    fs::create_dir_all(root.join("state")).unwrap();
    write(
        ".frostflake/notebook.json",
        pkm_objects::notebook::OBJECT_NOTEBOOK_MARKER,
    );
    write(".obsidian/types.json", "{\n  \"mine\": \"text\"\n}\n");
    write("Templates/Book.md", BOOK);
    write("Templates/Paper.md", PAPER);
    write(
        "Templates/Story.md",
        "---\ntype: Book\nauthor: A teller\nfrostflake:\n  template: true\n---\n# {{title}}\n\nA story.\n",
    );
    write(
        "Books/Dune.md",
        "\u{feff}---\r\ntype: Book\r\nauthor: Herbert # him\r\nodd:   1\r\n---\r\nSand é.\r\n",
    );
    write(
        "Books/Dune 2.md",
        "---\ntype: Book\nauthor: Frank\ncreated: 1965-08-01\n---\nMore\n",
    );
    write("Papers/P.md", "---\ntype: Paper\nwriter: Ada\n---\nP\n");
    write("Index.md", "[[Dune 2]] and [[Dune]]\r\n");
    write(
        "Map.canvas",
        "{\"nodes\":[{\"id\":\"a\",\"type\":\"file\",\"file\":\"Books/Dune 2.md\",\"x\":0,\"y\":0,\"width\":9,\"height\":9}],\"edges\":[]}",
    );
    write(
        ".frostflake/pinned.json",
        "{\"pinned\": [\"Books/Dune 2.md\"]}\n",
    );
    fs::write(root.join("vault/Books/old.md"), [0xff, 0xfe, 0]).unwrap();
    open(root)
}

/// Every file of the vault by path, folders not counted.
fn tree(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    fn walk(dir: &Path, found: &mut BTreeMap<PathBuf, Vec<u8>>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(&path, found);
            } else {
                found.insert(path.clone(), fs::read(path).unwrap());
            }
        }
    }
    let mut found = BTreeMap::new();
    walk(&root.join("vault"), &mut found);
    found
}

fn merge_objects(pick: Option<Pick>) -> BulkChange {
    BulkChange::MergeObjects {
        keep: "Books/Dune.md".into(),
        other: "Books/Dune 2.md".into(),
        choices: pick
            .map(|pick| ("author".to_owned(), pick))
            .into_iter()
            .collect(),
    }
}

fn every_change() -> Vec<BulkChange> {
    vec![
        BulkChange::AddDates {
            types: vec!["Book".into(), "Paper".into()],
            keys: vec!["created".into(), "updated".into()],
        },
        BulkChange::SplitType {
            from: "Book".into(),
            name: "Novel".into(),
            plural: "Novels".into(),
            select: Selection::Folder {
                folder: "Books".into(),
            },
        },
        BulkChange::MergeTypes {
            from: "Paper".into(),
            into: "Book".into(),
            mapping: BTreeMap::from([("writer".into(), "author".into())]),
            add: Vec::new(),
        },
        merge_objects(Some(Pick::Keep)),
        BulkChange::RenameProperty {
            key: "author".into(),
            to: "written_by".into(),
            only: None,
        },
        BulkChange::ChangeKind {
            key: "author".into(),
            kind: pkm_objects::PropertyKind::List,
            target: None,
            many: false,
        },
        BulkChange::DefaultTemplate {
            name: "Book".into(),
            template: Some("Templates/Story.md".into()),
        },
    ]
}

#[test]
fn every_change_applies_once_and_undo_restores_every_byte() {
    for change in every_change() {
        let dir = tempfile::tempdir().unwrap();
        let vault = notebook(dir.path());
        let before = tree(dir.path());
        let plan = vault.preview_bulk_change(&change).unwrap();
        assert_eq!(tree(dir.path()), before, "a preview writes nothing");
        assert!(plan.notices.iter().any(|n| n.code == "not_read"));
        let receipt = vault.apply_bulk_change(&change, &plan.id).unwrap();
        let after = tree(dir.path());
        assert_ne!(after, before);
        // What moved to another folder was not deleted.
        assert!(vault.recently_deleted_files().is_empty());
        for file in &plan.files {
            assert!(receipt.files.contains(&file.path));
        }
        // Only the files of the receipt changed.
        for (path, bytes) in &before {
            let name = path.strip_prefix(dir.path().join("vault")).unwrap();
            if after.get(path) != Some(bytes) {
                assert!(receipt.files.iter().any(|file| Path::new(file) == name));
            }
        }
        // A repeated answer writes nothing again.
        assert_eq!(vault.apply_bulk_change(&change, &plan.id).unwrap(), receipt);
        assert_eq!(tree(dir.path()), after);
        vault.undo_bulk_change(&plan.id, false).unwrap();
        assert_eq!(tree(dir.path()), before, "{change:?}");
    }
}

#[test]
fn merged_objects_leave_one_and_the_other_in_the_trash() {
    let dir = tempfile::tempdir().unwrap();
    let vault = notebook(dir.path());
    let open_question = merge_objects(None);
    let plan = vault.preview_bulk_change(&open_question).unwrap();
    assert!(!plan.decided());
    let before = tree(dir.path());
    let refused = vault
        .apply_bulk_change(&open_question, &plan.id)
        .unwrap_err();
    assert_eq!(refused.code(), "undecided");
    assert_eq!(tree(dir.path()), before);

    let change = merge_objects(Some(Pick::Other));
    let plan = vault.preview_bulk_change(&change).unwrap();
    vault.apply_bulk_change(&change, &plan.id).unwrap();
    let text = |path: &str| fs::read_to_string(dir.path().join("vault").join(path)).unwrap();
    assert_eq!(
        text("Books/Dune.md"),
        "\u{feff}---\r\ntype: Book\r\nauthor: Frank\r\nodd:   1\r\n# him\r\ncreated: 1965-08-01\r\n---\r\nSand é.\r\n\r\nMore\r\n"
    );
    assert_eq!(text("Index.md"), "[[Dune]] and [[Dune]]\r\n");
    assert!(text("Map.canvas").contains("Books/Dune.md"));
    assert!(text(".frostflake/pinned.json").contains("Books/Dune.md"));
    let trash = vault.list_trash().unwrap();
    assert_eq!(trash[0].original_path, "Books/Dune 2.md");
    // The Trash gives it back as it was.
    vault.restore_from_trash(&trash[0].trash_path).unwrap();
    assert_eq!(
        text("Books/Dune 2.md").as_bytes(),
        before[&dir.path().join("vault/Books/Dune 2.md")]
    );
}

#[test]
fn a_changed_notebook_is_never_written_over() {
    for change in every_change() {
        let dir = tempfile::tempdir().unwrap();
        let vault = notebook(dir.path());
        let plan = vault.preview_bulk_change(&change).unwrap();
        // Another program edits a file the change is about.
        let touched = plan
            .files
            .iter()
            .find(|file| file.expected_revision.is_some())
            .unwrap();
        let path = dir.path().join("vault").join(&touched.path);
        let mut text = fs::read_to_string(&path).unwrap();
        text.push(' ');
        fs::write(&path, &text).unwrap();
        let before = tree(dir.path());
        assert_eq!(
            vault
                .apply_bulk_change(&change, &plan.id)
                .unwrap_err()
                .code(),
            "conflict"
        );
        assert_eq!(tree(dir.path()), before);

        // So does one to a file the change only reads.
        for read in ["Templates/Book.md", "Index.md", ".obsidian/types.json"] {
            let plan = vault.preview_bulk_change(&change).unwrap();
            let path = dir.path().join("vault").join(read);
            let own = fs::read_to_string(&path).unwrap();
            fs::write(&path, format!("{own}\n")).unwrap();
            let before = tree(dir.path());
            assert_eq!(
                vault
                    .apply_bulk_change(&change, &plan.id)
                    .unwrap_err()
                    .code(),
                "conflict",
                "{read}"
            );
            assert_eq!(tree(dir.path()), before);
            fs::write(&path, own).unwrap();
        }

        // After the change, an edit outside makes Undo refuse as a whole.
        let plan = vault.preview_bulk_change(&change).unwrap();
        vault.apply_bulk_change(&change, &plan.id).unwrap();
        let path = plan
            .files
            .iter()
            .map(|file| dir.path().join("vault").join(&file.path))
            .find(|path| path.exists())
            .unwrap();
        fs::write(&path, format!("{} ", fs::read_to_string(&path).unwrap())).unwrap();
        let before = tree(dir.path());
        assert_eq!(
            vault.undo_bulk_change(&plan.id, false).unwrap_err().code(),
            "conflict"
        );
        assert_eq!(tree(dir.path()), before);
    }
}

#[test]
fn crash_driver() {
    if let Some(root) = std::env::var_os("PKM_BULK_CRASH_ROOT") {
        let vault = open(Path::new(&root));
        let index: usize = std::env::var("PKM_BULK_CRASH_CHANGE")
            .unwrap()
            .parse()
            .unwrap();
        let change = &every_change()[index];
        let plan = vault.preview_bulk_change(change).unwrap();
        let _ = vault.apply_bulk_change(change, &plan.id);
        panic!("crash point did not fire");
    }
}

#[test]
#[cfg(debug_assertions)]
fn a_crash_leaves_all_or_nothing() {
    for index in 0..every_change().len() {
        for point in [
            "object_journal_written",
            "object_file_written",
            "object_copies_written",
            "object_receipt_written",
        ] {
            let dir = tempfile::tempdir().unwrap();
            notebook(dir.path());
            let before = tree(dir.path());
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "crash_driver", "--nocapture"])
                .env("PKM_BULK_CRASH_ROOT", dir.path())
                .env("PKM_BULK_CRASH_CHANGE", index.to_string())
                .env("PKM_TEST_CRASH_AT", point)
                .output()
                .unwrap();
            let stderr = String::from_utf8_lossy(&output.stderr);
            assert!(stderr.contains("aborting at crash point"), "{stderr}");
            let vault = open(dir.path());
            vault.recover_object_operations().unwrap();
            let after = tree(dir.path());
            // Dates move nothing, so nothing is there to crash between.
            if point == "object_receipt_written" {
                assert_ne!(after, before);
            } else {
                assert_eq!(after, before, "{index} {point}");
            }
        }
    }
}

/// `cargo test --release -- --ignored --nocapture` prints the times.
#[test]
#[ignore = "writes 10,000 notes several times"]
fn ten_thousand_objects() {
    let dir = tempfile::tempdir().unwrap();
    let vault = notebook(dir.path());
    let folder = dir.path().join("vault/Papers");
    for number in 0..10_000 {
        fs::write(
            folder.join(format!("Paper {number}.md")),
            format!(
                "---\ntype: Paper\nwriter: W{number}\nn: {number}\n---\nSee [[Dune 2]] é {number}\n"
            ),
        )
        .unwrap();
    }
    let changes = vec![
        BulkChange::AddDates {
            types: vec!["Paper".into()],
            keys: vec!["created".into(), "updated".into()],
        },
        BulkChange::SplitType {
            from: "Paper".into(),
            name: "Report".into(),
            plural: "Reports".into(),
            select: Selection::Folder {
                folder: "Papers".into(),
            },
        },
        BulkChange::MergeTypes {
            from: "Paper".into(),
            into: "Book".into(),
            mapping: BTreeMap::from([("writer".into(), "author".into())]),
            add: Vec::new(),
        },
        merge_objects(Some(Pick::Keep)),
    ];
    let before = tree(dir.path());
    for change in changes {
        let start = std::time::Instant::now();
        let plan = vault.preview_bulk_change(&change).unwrap();
        let previewed = start.elapsed();
        assert!(plan.files.len() >= 10_000);
        vault.apply_bulk_change(&change, &plan.id).unwrap();
        let applied = start.elapsed() - previewed;
        let after = tree(dir.path());
        for (path, bytes) in &before {
            if path.starts_with(&folder) {
                let name = path.file_name().unwrap();
                let at = ["Papers", "Reports", "Books"]
                    .into_iter()
                    .find_map(|folder| {
                        after.get(&dir.path().join("vault").join(folder).join(name))
                    });
                let text = String::from_utf8(at.unwrap().clone()).unwrap();
                let was = String::from_utf8(bytes.clone()).unwrap();
                let body = |text: &str| text.rsplit_once("---\n").unwrap().1.to_owned();
                if !matches!(change, BulkChange::MergeObjects { .. }) {
                    assert_eq!(body(&text), body(&was));
                }
            }
        }
        let undone = std::time::Instant::now();
        vault.undo_bulk_change(&plan.id, false).unwrap();
        println!(
            "{:?}: preview {previewed:?}, apply {applied:?}, undo {:?}",
            std::mem::discriminant(&change),
            undone.elapsed()
        );
        assert!(tree(dir.path()) == before);
    }
}

#[test]
fn a_new_object_starts_from_the_default_template() {
    let dir = tempfile::tempdir().unwrap();
    let vault = notebook(dir.path());
    let vars = BTreeMap::new();
    let make = |title: &str, template: Option<&str>| {
        let now = "2026-12-23T10:00:00+01:00";
        let made = vault.create_object_from(title, "Book", title, now, &vars, template);
        fs::read_to_string(dir.path().join("vault").join(made.unwrap().path)).unwrap()
    };
    assert!(!make("One", None).contains("A story."));
    let choose = BulkChange::DefaultTemplate {
        name: "Book".into(),
        template: Some("Templates/Story.md".into()),
    };
    let plan = vault.preview_bulk_change(&choose).unwrap();
    vault.apply_bulk_change(&choose, &plan.id).unwrap();
    let set = vault.object_types().unwrap();
    let book = set.get("Book").unwrap();
    assert_eq!(book.default_template.as_deref(), Some("Templates/Story.md"));
    let two = make("Two", None);
    assert!(two.contains("A story.") && two.contains("author: A teller"));
    assert!(!two.contains("default"), "the mark stays in the template");
    // The type's own template can still be asked for by name.
    assert!(!make("Three", Some("Templates/Book.md")).contains("A story."));
}

/// A vault without types, as another app left it.
fn folder(root: &Path) -> Vault {
    let write = |path: &str, text: &str| {
        let path = root.join("vault").join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    };
    fs::create_dir_all(root.join("state")).unwrap();
    write("Work/A.md", "---\nstav: open\n---\nA\n");
    write("Work/B.md", "---\r\nstav: done # yes\r\n---\r\nB\r\n");
    write("Work/C.md", "---\nstav: late\n---\nC\n");
    write(
        "Work.base",
        "filters: stav != \"x\"\nviews:\n  - type: table\n    order: [stav]\n",
    );
    open(root)
}

fn from_base(skip: &[&str]) -> BulkChange {
    BulkChange::RenameProperty {
        key: "stav".into(),
        to: "state".into(),
        only: Some(Box::new(pkm_vault_fs::RenameScope {
            base: "Work.base".into(),
            notes: ["A", "B", "C"]
                .iter()
                .map(|name| format!("Work/{name}.md"))
                .collect(),
            skip: skip.iter().map(|path| (*path).to_owned()).collect(),
            ..Default::default()
        })),
    }
}

#[test]
fn a_rename_from_a_base_in_a_plain_folder_never_writes_over_a_change() {
    let root = tempfile::tempdir().unwrap();
    let vault = folder(root.path());
    let at = |name: &str| root.path().join("vault").join(name);
    let before = tree(root.path());
    let plan = vault.preview_bulk_change(&from_base(&[])).unwrap();
    assert_eq!(plan.objects.len(), 3);
    assert_eq!(tree(root.path()), before);

    // Somebody writes in one of them after the person agreed.
    let theirs = "---\nstav: open\n---\nA, theirs\n";
    fs::write(at("Work/A.md"), theirs).unwrap();
    let written = tree(root.path());
    let refused = vault
        .apply_bulk_change(&from_base(&[]), &plan.id)
        .unwrap_err();
    assert_eq!(refused.code(), "conflict");
    assert_eq!(tree(root.path()), written);

    let change = from_base(&["Work/A.md"]);
    let plan = vault.preview_bulk_change(&change).unwrap();
    vault.apply_bulk_change(&change, &plan.id).unwrap();
    assert_eq!(fs::read_to_string(at("Work/A.md")).unwrap(), theirs);
    assert_eq!(
        fs::read_to_string(at("Work/B.md")).unwrap(),
        "---\r\nstate: done # yes\r\n---\r\nB\r\n"
    );

    // Undo leaves what was changed since, and puts back the rest.
    let later = "---\nstate: later\n---\nC\n";
    fs::write(at("Work/C.md"), later).unwrap();
    assert!(vault.undo_bulk_change(&plan.id, false).is_err());
    let undone = vault.undo_bulk_change(&plan.id, true).unwrap();
    assert_eq!(undone.kept, ["Work/C.md"]);
    assert_eq!(fs::read_to_string(at("Work/C.md")).unwrap(), later);
    for path in ["Work/B.md", "Work.base"] {
        assert_eq!(fs::read(at(path)).unwrap(), before[&at(path)], "{path}");
    }
}
