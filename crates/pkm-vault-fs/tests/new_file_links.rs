//! A new file of any kind takes no link from the file that has its name.

use std::{collections::BTreeMap, fs, path::Path};

use pkm_vault_fs::{BatchItem, BatchOperation, BatchOutcome, BatchRequest, FolderScope, Vault};

struct Fixture {
    root: tempfile::TempDir,
    _state: tempfile::TempDir,
    vault: Vault,
}

impl Fixture {
    fn new(files: &[(&str, &str)]) -> Self {
        let root = tempfile::tempdir().unwrap();
        for (path, text) in files {
            let file = root.path().join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }
        let state = tempfile::tempdir().unwrap();
        let vault = Vault::open_with_batch_state(root.path(), state.path()).unwrap();
        Self {
            root,
            _state: state,
            vault,
        }
    }

    fn text(&self, path: &str) -> String {
        fs::read_to_string(self.root.path().join(path)).unwrap()
    }

    fn all(&self) -> BTreeMap<String, Vec<u8>> {
        fn walk(folder: &Path, root: &Path, files: &mut BTreeMap<String, Vec<u8>>) {
            for entry in fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, root, files);
                } else {
                    let name = path.strip_prefix(root).unwrap().to_string_lossy();
                    files.insert(name.replace('\\', "/"), fs::read(&path).unwrap());
                }
            }
        }
        let mut files = BTreeMap::new();
        walk(self.root.path(), self.root.path(), &mut files);
        files
    }
}

/// A vault with `Jobs/<name>` and a note that links to it by name.
fn linked(name: &str) -> Fixture {
    Fixture::new(&[
        (&format!("Jobs/{name}"), ""),
        (
            "Links.md",
            &format!("---\nsee: '[[{name}]]'\n---\n![[{name}|300]] [[{name}]]\n"),
        ),
    ])
}

fn kept(fixture: &Fixture, name: &str) {
    assert_eq!(
        fixture.text("Links.md"),
        format!("---\nsee: '[[Jobs/{name}]]'\n---\n![[Jobs/{name}|300]] [[Jobs/{name}]]\n"),
    );
}

fn create(path: &str, source: &str) -> BatchRequest {
    BatchRequest {
        batch_id: "create".into(),
        items: vec![BatchItem {
            item_id: "new".into(),
            path: path.into(),
            operation: BatchOperation::Create {
                source: source.into(),
                create_folders: path.contains('/'),
            },
        }],
        reason: None,
        now: None,
        time_zone: None,
    }
}

#[test]
fn a_new_base_leaves_links_to_the_older_one() {
    let base = "views:\n  - type: table\n    name: All\n";
    let fixture = linked("Board.base");
    fixture.vault.create_base_from("Board.base", base).unwrap();
    kept(&fixture, "Board.base");

    let fixture = linked("Board.base");
    fixture
        .vault
        .create_automatic_base("Board.base", 0)
        .unwrap();
    kept(&fixture, "Board.base");
}

#[test]
fn an_automatic_base_is_not_made_beside_one_in_other_letters() {
    let fixture = Fixture::new(&[("Board.base", "views: []\n")]);
    let before = fixture.all();
    let error = fixture.vault.create_automatic_base("board.base", 0);
    assert_eq!(error.unwrap_err().code(), "case_collision");
    assert_eq!(fixture.all(), before);
}

#[test]
fn a_new_canvas_leaves_links_to_the_older_one() {
    let fixture = linked("Board.canvas");
    fixture
        .vault
        .create_canvas("Board.canvas", Vec::new(), Vec::new(), None)
        .unwrap();
    kept(&fixture, "Board.canvas");
}

#[test]
fn a_new_drawing_or_table_leaves_links_to_the_older_one() {
    let name = "Board.excalidraw";
    let fixture = linked(name);
    let result = fixture.vault.apply_batch(create(name, "{}\n")).unwrap();
    let told = serde_json::to_string(&result).unwrap();
    assert!(
        matches!(result.items[0].outcome, BatchOutcome::Applied { .. }),
        "{told}"
    );
    kept(&fixture, name);

    // The app makes a table as it brings in a file.
    let fixture = linked("Board.csv");
    fixture
        .vault
        .import_attachment(b"a,b\n", "Board.csv", Some("A"), None)
        .unwrap();
    kept(&fixture, "Board.csv");
}

#[test]
fn a_new_attachment_leaves_links_to_the_older_one() {
    let fixture = linked("photo.png");
    let made = fixture
        .vault
        .import_attachment(b"new", "photo.png", Some("A"), None)
        .unwrap();
    assert_eq!(made.path, "A/photo.png");
    kept(&fixture, "photo.png");

    let fixture = linked("photo.png");
    fixture
        .vault
        .import_folder(&[("photo.png".to_owned(), b"new".to_vec())], 1000)
        .unwrap();
    kept(&fixture, "photo.png");
}

#[test]
fn a_new_file_object_leaves_links_to_older_files() {
    let seed = pkm_objects::seed::object_seed_plan("2026-12-20", false);
    // A notebook of objects is made in an empty folder.
    let empty = Fixture::new(&[]);
    empty.vault.seed_with("2026-12-20", &seed).unwrap();
    let root = empty.root.path();
    fs::create_dir_all(root.join("Pictures/Old")).unwrap();
    fs::write(root.join("Pictures/Old/photo.png"), "old").unwrap();
    fs::write(root.join("Links.md"), "![[photo.png]]\n").unwrap();
    let made = empty
        .vault
        .import_attachment(b"new", "photo.png", None, None)
        .unwrap();
    assert_eq!(made.path, "Attachments/photo.png");
    let links = empty.text("Links.md");
    let paths = empty.vault.list_files().unwrap();
    let raw = links
        .trim()
        .trim_start_matches("![[")
        .trim_end_matches("]]");
    let target = pkm_retrieval::links::resolve_wikilink(paths, "Links.md", raw).unwrap();
    assert_eq!(target.path, "Pictures/Old/photo.png", "{links}");
}

#[test]
fn a_link_that_cannot_be_kept_stops_the_new_file() {
    let base = "views:\n  - type: table\n    name: All\n";
    // The name with its folder would be two entries of the list.
    let fixture = Fixture::new(&[
        ("Jobs, old/Board.base", ""),
        ("Links.md", "---\nsee: [[Board.base]]\n---\n"),
    ]);
    let before = fixture.all();
    let error = fixture
        .vault
        .create_base_from("Board.base", base)
        .unwrap_err();
    assert!(error.to_string().contains("Links.md"), "{error}");
    assert_eq!(fixture.all(), before);
}

/// The folder of a note this client may not see is not told, neither in the
/// answer nor in a note it does see.
#[test]
fn a_hidden_note_stays_hidden() {
    let mut fixture = Fixture::new(&[
        ("Private/Dune.md", "secret\n"),
        ("Open/Links.md", "[[Dune]]\n"),
    ]);
    fixture
        .vault
        .set_scopes(Some(FolderScope::new(&["Open"]).unwrap()), None)
        .unwrap();
    let before = fixture.all();
    let request = create("Open/Dune.md", "mine\n");
    let preview = fixture.vault.preview_batch(&request).unwrap();
    let told = serde_json::to_string(&preview).unwrap();
    assert!(told.contains("link_problems"), "{told}");
    let answer = fixture.vault.apply_batch(request).unwrap();
    for told in [told, serde_json::to_string(&answer).unwrap()] {
        assert!(!told.contains("Private"), "{told}");
        assert!(!told.contains("Links.md"), "{told}");
    }
    assert_eq!(fixture.all(), before);
}

#[test]
fn a_preview_plans_links_in_what_the_batch_writes_before() {
    let fixture = Fixture::new(&[("Shelf/Dune.md", ""), ("Links.md", "[[Dune]]\n")]);
    let revision = pkm_core::Revision::of(b"[[Dune]]\n").to_string();
    let mut request = create("Dune.md", "new\n");
    request.items.insert(
        0,
        BatchItem {
            item_id: "edit".into(),
            path: "Links.md".into(),
            operation: BatchOperation::Edit {
                expected_revision: revision,
                start_byte: 0,
                end_byte: 0,
                replacement: "Words before ".into(),
            },
        },
    );
    let preview = serde_json::to_value(fixture.vault.preview_batch(&request).unwrap()).unwrap();
    assert_eq!(preview["items"][1]["link_updates"][0]["start_byte"], 15);
    fixture.vault.apply_batch(request).unwrap();
    assert_eq!(fixture.text("Links.md"), "Words before [[Shelf/Dune]]\n");
}
