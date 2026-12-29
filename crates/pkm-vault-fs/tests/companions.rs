//! The properties of canvases, drawings and tables, in the hidden note beside
//! the file: the two stay together, and a crash between them loses neither.

use std::{fs, path::Path, process::Command};

use pkm_vault_fs::{
    BatchItem, BatchOperation, BatchRequest, BatchResult, ListKind, Vault, folders::FolderAction,
};

const CANVAS: &str = r#"{"nodes":[],"edges":[]}"#;
const PROPS: &str = "---\nstatus: Open\nwho:\n  - \"[[Jana]]\"\n---\n";
const FILE: &str = "Plans/Map.canvas";
const COMPANION: &str = "Plans/.Map.canvas.properties.md";

struct Fixture {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let fixture = Self {
            root: tempfile::tempdir().unwrap(),
            state: tempfile::tempdir().unwrap(),
        };
        fs::create_dir_all(fixture.root.path().join("Plans")).unwrap();
        fs::create_dir_all(fixture.root.path().join("Archive")).unwrap();
        fixture.write(FILE, CANVAS);
        fixture.write("Jana.md", "# Jana\n");
        fixture.write("Home.md", "[[Plans/Map.canvas]]\n");
        fixture
            .vault()
            .create_companion(FILE, PROPS)
            .expect("properties are written");
        fixture
    }

    fn vault(&self) -> Vault {
        Vault::open_with_batch_state(self.root.path(), self.state.path()).unwrap()
    }

    fn write(&self, path: &str, text: &str) {
        fs::write(self.root.path().join(path), text).unwrap();
    }

    fn text(&self, path: &str) -> Option<String> {
        fs::read_to_string(self.root.path().join(path)).ok()
    }

    /// Every file with properties in it, except in the app's own folders.
    fn holders(&self) -> Vec<String> {
        fn walk(root: &Path, folder: &Path, found: &mut Vec<String>) {
            for entry in fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(root, &path, found);
                } else if fs::read(&path).unwrap() == PROPS.as_bytes() {
                    let path = path.strip_prefix(root).unwrap();
                    found.push(path.to_string_lossy().replace('\\', "/"));
                }
            }
        }
        let mut found = Vec::new();
        walk(self.root.path(), self.root.path(), &mut found);
        found.sort();
        found
    }
}

fn revision(vault: &Vault, path: &str) -> String {
    vault.read_note(path).unwrap().revision().to_string()
}

fn request(id: &str, path: &str, operation: BatchOperation) -> BatchRequest {
    BatchRequest {
        batch_id: id.into(),
        reason: None,
        now: None,
        time_zone: None,
        items: vec![BatchItem {
            item_id: "one".into(),
            path: path.into(),
            operation,
        }],
    }
}

fn move_request(vault: &Vault, id: &str, from: &str, to: &str) -> BatchRequest {
    let links = vault.plan_move_links(from, to).unwrap();
    let mut updates: Vec<_> = links
        .edits
        .iter()
        .map(|edit| pkm_vault_fs::LinkUpdate {
            path: edit.path.clone(),
            expected_revision: revision(vault, &edit.path),
            start_byte: edit.start_byte,
            end_byte: edit.end_byte,
            replacement: edit.inserted.clone(),
        })
        .collect();
    updates.sort();
    request(
        id,
        from,
        BatchOperation::Move {
            expected_revision: revision(vault, from),
            new_path: to.into(),
            link_updates: updates,
        },
    )
}

fn delete_request(vault: &Vault, id: &str, path: &str) -> BatchRequest {
    request(
        id,
        path,
        BatchOperation::Delete {
            expected_revision: revision(vault, path),
        },
    )
}

fn applied(result: &BatchResult) -> bool {
    serde_json::to_value(result).unwrap()["items"][0]["status"] == "applied"
}

fn go(vault: &Vault, request: &BatchRequest) {
    let result = vault.apply_batch(request.clone()).unwrap();
    assert!(
        applied(&result),
        "{}",
        serde_json::to_string(&result).unwrap()
    );
}

#[test]
fn a_rename_a_move_and_back_take_the_properties_along() {
    let fixture = Fixture::new();
    let vault = fixture.vault();
    for (id, from, to, companion) in [
        (
            "a",
            FILE,
            "Plans/Site.canvas",
            "Plans/.Site.canvas.properties.md",
        ),
        (
            "b",
            "Plans/Site.canvas",
            "Plans/site.canvas",
            "Plans/.site.canvas.properties.md",
        ),
        (
            "c",
            "Plans/site.canvas",
            "Archive/Map.canvas",
            "Archive/.Map.canvas.properties.md",
        ),
        ("d", "Archive/Map.canvas", FILE, COMPANION),
    ] {
        go(&vault, &move_request(&vault, id, from, to));
        assert_eq!(fixture.text(to).as_deref(), Some(CANVAS));
        assert_eq!(fixture.holders(), [companion]);
    }
}

#[test]
fn the_trash_holds_both_and_gives_both_back() {
    let fixture = Fixture::new();
    let vault = fixture.vault();
    go(&vault, &delete_request(&vault, "a", FILE));
    assert_eq!(fixture.holders(), [format!(".trash/{COMPANION}")]);
    // The companion is no entry of its own.
    let listed = vault.list_trash().unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].original_path, FILE);
    vault.restore_from_trash(&listed[0].trash_path).unwrap();
    assert_eq!(fixture.text(FILE).as_deref(), Some(CANVAS));
    assert_eq!(fixture.holders(), [COMPANION]);

    // Many at once go another way.
    let gone = vault.trash_many(&[FILE.into()]).remove(0).unwrap().done;
    assert_eq!(fixture.holders(), [format!(".trash/{COMPANION}")]);
    assert!(vault.restore_many(&[gone]).remove(0).is_ok());
    assert_eq!(fixture.holders(), [COMPANION]);

    let gone = vault.trash_many(&[FILE.into()]).remove(0).unwrap().done;
    vault.delete_forever(&gone).unwrap();
    assert!(fixture.holders().is_empty());
}

#[test]
fn two_files_of_one_name_keep_their_own_properties_in_the_trash() {
    let fixture = Fixture::new();
    let vault = fixture.vault();
    go(&vault, &delete_request(&vault, "a", FILE));
    fixture.write(FILE, CANVAS);
    vault
        .create_companion(FILE, "---\nstatus: Done\n---\n")
        .unwrap();
    go(&vault, &delete_request(&vault, "b", FILE));
    for entry in vault.list_trash().unwrap() {
        let second = entry.trash_path.contains("(2)");
        let back = vault.restore_from_trash(&entry.trash_path).unwrap().path;
        let companion = pkm_core::companion::companion_path(&back).unwrap();
        assert_eq!(
            fixture.text(&companion).unwrap().contains("Done"),
            second,
            "{back}"
        );
    }
}

#[test]
fn a_file_never_takes_the_properties_another_left_behind() {
    let fixture = Fixture::new();
    let vault = fixture.vault();
    // Another program deleted the canvas and knows nothing of its companion.
    fs::remove_file(fixture.root.path().join(FILE)).unwrap();
    fixture.write("Archive/Plain.canvas", CANVAS);
    fixture.write("Home.md", "home\n");
    go(
        &vault,
        &move_request(&vault, "a", "Archive/Plain.canvas", FILE),
    );
    assert_eq!(fixture.text(COMPANION), None);
    // They are not lost: the Trash lists them.
    assert_eq!(fixture.holders(), [".trash/Plans/Map.canvas.properties.md"]);
    assert_eq!(vault.list_trash().unwrap().len(), 1);
}

#[test]
fn a_folder_goes_with_the_properties_of_what_is_in_it() {
    let fixture = Fixture::new();
    let vault = fixture.vault();
    let plan = |action| vault.plan_folder(action).unwrap();
    let moved = vault
        .apply_folder(&plan(FolderAction::Move {
            path: "Plans".into(),
            new_path: "Archive/Plans".into(),
        }))
        .unwrap();
    assert_eq!(fixture.holders(), [format!("Archive/{COMPANION}")]);
    vault.undo_folder(&moved.id).unwrap();
    assert_eq!(fixture.holders(), [COMPANION]);
    vault
        .apply_folder(&plan(FolderAction::Delete {
            path: "Plans".into(),
        }))
        .unwrap();
    assert_eq!(fixture.holders(), [format!(".trash/{COMPANION}")]);
    let listed = vault.list_trash().unwrap();
    assert_eq!(listed.len(), 1);
    vault.restore_from_trash(&listed[0].trash_path).unwrap();
    assert_eq!(fixture.holders(), [COMPANION]);
}

#[test]
fn links_in_the_properties_follow_a_renamed_note() {
    let fixture = Fixture::new();
    let vault = fixture.vault();
    go(
        &vault,
        &move_request(&vault, "a", "Jana.md", "Jana Nova.md"),
    );
    assert!(fixture.text(COMPANION).unwrap().contains("[[Jana Nova]]"));
    // Also when the folder of the note moves, and the link has a path.
    fs::create_dir(fixture.root.path().join("People")).unwrap();
    go(
        &vault,
        &move_request(&vault, "b", "Jana Nova.md", "People/Jana Nova.md"),
    );
    fixture.write(COMPANION, "---\nwho: \"[[People/Jana Nova]]\"\n---\n");
    let plan = vault
        .plan_folder(FolderAction::Move {
            path: "People".into(),
            new_path: "Team".into(),
        })
        .unwrap();
    vault.apply_folder(&plan).unwrap();
    assert!(
        fixture
            .text(COMPANION)
            .unwrap()
            .contains("[[Team/Jana Nova]]")
    );
}

#[test]
fn nothing_lists_or_finds_the_companion() {
    let fixture = Fixture::new();
    let vault = fixture.vault();
    let everything = format!(
        "{:?} {:?}",
        vault.list_notes("Plans", ListKind::All, None, 100).unwrap(),
        vault.backlinks("Jana.md", 100).unwrap()
    );
    assert!(!everything.contains("properties.md"), "{everything}");
    // It is read and changed by name, but only beside a file of that kind,
    // and it moves only with its file.
    assert_eq!(vault.read_note(COMPANION).unwrap().source(), PROPS);
    assert!(vault.read_note("Plans/.secret.md").is_err());
    assert!(vault.create_companion("Plans/None.canvas", PROPS).is_err());
    assert!(vault.create_companion("Jana.md", PROPS).is_err());
    let result = vault
        .apply_batch(delete_request(&vault, "x", COMPANION))
        .unwrap();
    assert!(!applied(&result));
    assert_eq!(fixture.holders(), [COMPANION]);
}

#[test]
fn a_base_shows_the_file_with_its_properties() {
    let fixture = Fixture::new();
    fixture.write("All.base", "filters: file.ext == \"canvas\"\nviews:\n  - type: table\n    name: T\n    order: [file.path, status]\n");
    let vault = fixture.vault();
    let shown = |vault: &Vault| {
        let page = vault.query_base(Some("All.base"), 0, 0, 0).unwrap();
        serde_json::to_string(&page).unwrap()
    };
    let first = shown(&vault);
    assert!(first.contains("\"Plans/Map.canvas\""), "{first}");
    assert!(first.contains("\"Open\""), "{first}");
    assert!(!first.contains("properties.md"), "{first}");
    // A change of the properties alone is seen.
    let note = vault.read_note(COMPANION).unwrap();
    let at = note.source().find("Open").unwrap();
    vault
        .edit_note(COMPANION, note.revision(), at..at + 4, "Closed")
        .unwrap();
    assert!(shown(&vault).contains("\"Closed\""));
}

/// Another program, or an older version, deletes the canvas alone.
fn with_leftover() -> Fixture {
    let fixture = Fixture::new();
    fs::remove_file(fixture.root.path().join(FILE)).unwrap();
    fixture
}

#[test]
fn a_new_file_never_takes_the_properties_another_left_behind() {
    let aside = [".trash/Plans/Map.canvas.properties.md"];
    let fixture = with_leftover();
    let vault = fixture.vault();
    vault
        .create_canvas(FILE, Vec::new(), Vec::new(), None)
        .unwrap();
    assert_eq!(fixture.holders(), aside, "a new canvas");
    assert_eq!(vault.list_trash().unwrap().len(), 1, "the Trash lists them");
    // Its own properties are untouched when the name is taken.
    vault.create_companion(FILE, "---\nown: 1\n---\n").unwrap();
    assert!(
        vault
            .create_canvas(FILE, Vec::new(), Vec::new(), None)
            .is_err()
    );
    assert_eq!(fixture.text(COMPANION).unwrap(), "---\nown: 1\n---\n");

    let fixture = with_leftover();
    fs::rename(
        fixture.root.path().join(COMPANION),
        fixture
            .root
            .path()
            .join("Plans/.Map.excalidraw.properties.md"),
    )
    .unwrap();
    go(
        &fixture.vault(),
        &request(
            "new",
            "Plans/Map.excalidraw",
            BatchOperation::Create {
                source: "{}".into(),
                create_folders: false,
            },
        ),
    );
    assert_eq!(
        fixture.holders(),
        [".trash/Plans/Map.excalidraw.properties.md"],
        "a new drawing"
    );

    let fixture = with_leftover();
    fs::create_dir(fixture.root.path().join("Attachments")).unwrap();
    fs::rename(
        fixture.root.path().join(COMPANION),
        fixture
            .root
            .path()
            .join("Attachments/.Parts.csv.properties.md"),
    )
    .unwrap();
    let made = fixture
        .vault()
        .import_attachment(b"a,b\n", "Parts.csv", Some("Attachments"), None)
        .unwrap();
    assert_eq!(made.path, "Attachments/Parts.csv");
    assert_eq!(
        fixture.holders(),
        [".trash/Attachments/Parts.csv.properties.md"],
        "an imported table"
    );
}

#[test]
fn a_folder_that_is_imported_brings_the_properties_of_its_files() {
    let fixture = Fixture::new();
    let own = b"---\nown: 1\n---\n".to_vec();
    let report = fixture
        .vault()
        .import_folder(
            &[
                (COMPANION.into(), own.clone()),
                (FILE.into(), b"{}".to_vec()),
                ("Plans/.Gone.csv.properties.md".into(), own),
            ],
            1024,
        )
        .unwrap();
    assert_eq!(report.copied, ["Plans/Map 1.canvas"]);
    assert_eq!(report.skipped.len(), 1, "only the one without its file");
    assert_eq!(
        fixture.text("Plans/.Map 1.canvas.properties.md").unwrap(),
        "---\nown: 1\n---\n"
    );
    assert_eq!(fixture.holders(), [COMPANION], "the one here is untouched");
}

#[test]
fn properties_that_sync_brings_before_their_file_stay() {
    let fixture = with_leftover();
    fixture
        .vault()
        .sync_write(FILE, CANVAS.as_bytes(), None)
        .unwrap();
    assert_eq!(fixture.text(FILE).as_deref(), Some(CANVAS));
    assert_eq!(fixture.holders(), [COMPANION]);
}

#[test]
fn a_link_to_the_file_itself_follows_its_new_name() {
    let fixture = Fixture::new();
    let own = |name: &str| format!("---\nabout: \"[[{name}]]\"\nwho: \"[[Jana]]\"\n---\n");
    fixture.write(COMPANION, &own("Plans/Map.canvas"));
    let vault = fixture.vault();
    go(
        &vault,
        &move_request(&vault, "a", FILE, "Archive/Site.canvas"),
    );
    assert_eq!(
        fixture.text("Archive/.Site.canvas.properties.md").unwrap(),
        own("Archive/Site.canvas")
    );
    go(
        &vault,
        &move_request(&vault, "b", "Archive/Site.canvas", FILE),
    );
    assert_eq!(fixture.text(COMPANION).unwrap(), own("Plans/Map.canvas"));
}

#[test]
fn a_delete_names_the_links_in_properties_that_break() {
    let fixture = Fixture::new();
    let vault = fixture.vault();
    let preview = vault
        .preview_batch(&delete_request(&vault, "p", "Jana.md"))
        .unwrap();
    let applied = vault
        .apply_batch(delete_request(&vault, "a", "Jana.md"))
        .unwrap();
    for (what, result) in [
        ("preview", serde_json::to_value(&preview).unwrap()),
        ("applied", serde_json::to_value(&applied).unwrap()),
    ] {
        let broken = &result["items"][0]["broken_links"];
        assert_eq!(broken.as_array().map(Vec::len), Some(1), "{what}: {result}");
        assert_eq!(broken[0]["path"], COMPANION);
        assert_eq!(broken[0]["link"], "[[Jana]]");
    }
    // A link to the file in its own properties goes with it.
    fixture.write("Home.md", "home\n");
    fixture.write(COMPANION, "---\nabout: \"[[Plans/Map.canvas]]\"\n---\n");
    let gone = vault
        .preview_batch(&delete_request(&vault, "own", FILE))
        .unwrap();
    let gone = serde_json::to_value(&gone).unwrap();
    assert!(gone["items"][0].get("broken_links").is_none(), "{gone}");
}

#[test]
fn a_link_that_yaml_would_misread_stays_and_is_named() {
    let fixture = Fixture::new();
    // A comma ends an entry of a list in brackets.
    let bare = "---\nwho: [[Jana]]\nquoted: '[[Jana]]'\n---\n";
    fixture.write(COMPANION, bare);
    let vault = fixture.vault();
    let result = vault
        .apply_batch(move_request(&vault, "a", "Jana.md", "O'Hara, Jana.md"))
        .unwrap();
    assert!(applied(&result));
    let result = serde_json::to_value(&result).unwrap();
    assert_eq!(
        result["items"][0]["link_conflicts"],
        serde_json::json!([COMPANION])
    );
    // What can be written is, as YAML asks.
    assert_eq!(
        fixture.text(COMPANION).unwrap(),
        "---\nwho: [[Jana]]\nquoted: '[[O''Hara, Jana]]'\n---\n"
    );

    // The same when a folder moves.
    fs::create_dir(fixture.root.path().join("People")).unwrap();
    fixture.write("People/Ada.md", "Ada\n");
    fixture.write(COMPANION, "---\nwho: [[People/Ada]]\n---\n");
    let plan = vault
        .plan_folder(FolderAction::Move {
            path: "People".into(),
            new_path: "Family, close".into(),
        })
        .unwrap();
    assert_eq!(plan.unwritten.len(), 1);
    assert_eq!(plan.unwritten[0].path, COMPANION);
    vault.apply_folder(&plan).unwrap();
}

/// A new file takes no link over from the properties of a canvas, whichever way
/// it is made, and properties left at its own place do not count.
#[test]
fn a_new_file_takes_no_link_from_the_properties_of_a_canvas() {
    let fixture = Fixture::new();
    let props = "---\nwho: '[[Jana]]'\nsee: \"[[Parts.csv]]\"\n---\n";
    let vault = fixture.vault();
    fs::create_dir_all(fixture.root.path().join("Ann's")).unwrap();
    fs::rename(
        fixture.root.path().join("Jana.md"),
        fixture.root.path().join("Ann's/Jana.md"),
    )
    .unwrap();
    fixture.write("Ann's/Parts.csv", "a,b\n");
    fixture.write(COMPANION, props);
    // Left by a file another program deleted: it goes to the Trash as it is.
    fixture.write(".Parts.csv.properties.md", props);
    vault
        .apply_batch(request(
            "new",
            "Jana.md",
            BatchOperation::Create {
                source: "# Jana\n".into(),
                create_folders: false,
            },
        ))
        .unwrap();
    vault
        .import_attachment(b"c,d\n", "Parts.csv", Some(""), None)
        .unwrap();
    assert_eq!(
        fixture.text(COMPANION).unwrap(),
        "---\nwho: '[[Ann''s/Jana]]'\nsee: \"[[Ann's/Parts.csv]]\"\n---\n"
    );
    assert!(
        fixture
            .text(".trash/Parts.csv.properties.md")
            .unwrap()
            .contains("[[Parts.csv]]")
    );
}

/// Runs in a process of its own, which a crash point ends.
#[test]
fn child() {
    let Ok(root) = std::env::var("PKM_TEST_COMPANION_ROOT") else {
        return;
    };
    let state = std::env::var("PKM_TEST_COMPANION_STATE").unwrap();
    let vault = Vault::open_with_batch_state(root, state).unwrap();
    match std::env::var("PKM_TEST_COMPANION_WHAT").unwrap().as_str() {
        "move" => go(
            &vault,
            &move_request(&vault, "m", FILE, "Archive/Map.canvas"),
        ),
        "comma" => go(
            &vault,
            &move_request(&vault, "m", FILE, "Archive/Map, old.canvas"),
        ),
        "case" => go(&vault, &move_request(&vault, "m", FILE, "Plans/map.canvas")),
        "delete" => go(&vault, &delete_request(&vault, "d", FILE)),
        "forever" => vault.delete_forever(&format!(".trash/{FILE}")).unwrap(),
        "many" => drop(vault.trash_many(&[FILE.into()])),
        "restore" => drop(vault.restore_from_trash(&format!(".trash/{FILE}"))),
        other => panic!("{other}"),
    }
}

#[cfg(debug_assertions)]
#[test]
fn a_crash_between_the_two_files_leaves_the_properties_beside_the_file() {
    for (what, point) in [
        ("move", "companion_copied"),
        ("move", "move_renamed"),
        ("delete", "companion_copied"),
        ("delete", "delete_moved"),
        ("many", "companion_copied"),
        ("many", "many_replaced"),
        ("restore", "companion_copied"),
    ] {
        let fixture = Fixture::new();
        if what == "restore" {
            let vault = fixture.vault();
            go(&vault, &delete_request(&vault, "r", FILE));
        }
        let vault = fixture.vault();
        let again = match what {
            "move" => Some(move_request(&vault, "m", FILE, "Archive/Map.canvas")),
            "delete" => Some(delete_request(&vault, "d", FILE)),
            _ => None,
        };
        crash(&fixture, what, point);

        let places = [
            FILE.to_owned(),
            "Archive/Map.canvas".into(),
            format!(".trash/{FILE}"),
        ];
        let at: Vec<_> = places
            .iter()
            .filter(|path| fixture.text(path).is_some())
            .collect();
        assert_eq!(at.len(), 1, "{what} at {point}: the file is in one place");
        let companion = pkm_core::companion::companion_path(at[0]).unwrap();
        assert_eq!(
            fixture.text(&companion).as_deref(),
            Some(PROPS),
            "{what} at {point}: its properties are beside it"
        );

        // The same request again finishes it, and leaves one copy.
        let vault = fixture.vault();
        match (what, again) {
            (_, Some(request)) => go(&vault, &request),
            ("many", _) if at[0] == FILE => {
                assert!(vault.trash_many(&[FILE.into()]).remove(0).is_ok());
            }
            ("restore", _) => {
                vault.restore_from_trash(at[0]).unwrap();
                assert_eq!(fixture.holders(), [COMPANION], "{what} at {point}");
            }
            _ => {}
        }
        if matches!(what, "move" | "delete") && point != "companion_copied" || what == "move" {
            assert_eq!(fixture.holders().len(), 1, "{what} at {point}");
        }
    }
}

/// Runs `child` until it dies at `point`.
#[cfg(debug_assertions)]
fn crash(fixture: &Fixture, what: &str, point: &str) {
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "child", "--nocapture"])
        .env("PKM_TEST_COMPANION_ROOT", fixture.root.path())
        .env("PKM_TEST_COMPANION_STATE", fixture.state.path())
        .env("PKM_TEST_COMPANION_WHAT", what)
        .env("PKM_TEST_CRASH_AT", point)
        .output()
        .unwrap();
    let said = String::from_utf8_lossy(&output.stderr);
    assert!(said.contains("aborting at crash point"), "{what}: {said}");
}

#[cfg(debug_assertions)]
#[test]
fn a_crash_while_deleting_for_good_never_leaves_a_file_without_its_properties() {
    let fixture = Fixture::new();
    let vault = fixture.vault();
    go(&vault, &delete_request(&vault, "a", FILE));
    crash(&fixture, "forever", "deleted_forever");
    assert_eq!(fixture.text(&format!(".trash/{FILE}")), None);
    assert!(fixture.vault().list_trash().unwrap().is_empty());
    // What is left has no file, and a new file does not get it.
    let vault = fixture.vault();
    vault
        .create_canvas(FILE, Vec::new(), Vec::new(), None)
        .unwrap();
    assert_eq!(fixture.text(COMPANION), None);
}

#[cfg(debug_assertions)]
#[test]
fn a_move_cut_short_still_leads_the_files_own_link_to_it() {
    let fixture = Fixture::new();
    fixture.write(COMPANION, "---\nabout: \"[[Plans/Map.canvas]]\"\n---\n");
    let vault = fixture.vault();
    let again = move_request(&vault, "m", FILE, "Archive/Map.canvas");
    crash(&fixture, "move", "move_renamed");
    go(&fixture.vault(), &again);
    assert_eq!(
        fixture.text("Archive/.Map.canvas.properties.md").unwrap(),
        "---\nabout: \"[[Archive/Map.canvas]]\"\n---\n"
    );
}

/// Nothing links to the file, so only its own properties are still due.
#[cfg(debug_assertions)]
#[test]
fn a_move_without_links_that_is_cut_short_is_still_finished() {
    let fixture = Fixture::new();
    // One link of its own to follow, and one that YAML would misread.
    fixture.write("Home.md", "---\nsee: [[Plans/Map.canvas]]\n---\n");
    fixture.write(COMPANION, "---\nabout: \"[[Plans/Map.canvas]]\"\n---\n");
    let to = "Archive/Map, old.canvas";
    let vault = fixture.vault();
    let again = move_request(&vault, "m", FILE, to);
    crash(&fixture, "comma", "move_renamed");
    let result = fixture.vault().apply_batch(again).unwrap();
    assert!(applied(&result));
    let result = serde_json::to_value(&result).unwrap();
    assert_eq!(
        result["items"][0]["link_conflicts"],
        serde_json::json!(["Home.md"])
    );
    assert_eq!(fixture.text(COMPANION), None);
    assert_eq!(
        fixture
            .text("Archive/.Map, old.canvas.properties.md")
            .unwrap(),
        "---\nabout: \"[[Archive/Map, old.canvas]]\"\n---\n"
    );
}

/// The new path says whether a move that was cut short happened. A file made
/// at the old one since stays as it is, with properties of its own.
#[cfg(debug_assertions)]
#[test]
fn a_finished_move_leaves_a_new_file_at_the_old_path_alone() {
    let own = "---\nabout: \"[[Plans/Map.canvas]]\"\n---\n";
    let new = "---\nstatus: New\n---\n";
    let to = "Archive/Map, old.canvas";
    // The same bytes or others; its own properties, or the copy still there.
    for (text, properties, left) in [
        (CANVAS, new, Some(new)),
        ("{}", new, Some(new)),
        (CANVAS, own, None),
    ] {
        let fixture = Fixture::new();
        fixture.write("Home.md", "---\nsee: [[Plans/Map.canvas]]\n---\n");
        fixture.write(COMPANION, own);
        let again = move_request(&fixture.vault(), "m", FILE, to);
        crash(&fixture, "comma", "move_renamed");
        fixture.write(FILE, text);
        fixture.write(COMPANION, properties);
        let result = fixture.vault().apply_batch(again).unwrap();
        assert!(applied(&result));
        let result = serde_json::to_value(&result).unwrap();
        assert_eq!(
            result["items"][0]["link_conflicts"],
            serde_json::json!(["Home.md"])
        );
        assert_eq!(fixture.text(FILE).as_deref(), Some(text));
        assert_eq!(fixture.text(COMPANION).as_deref(), left);
        assert_eq!(fixture.text(to).as_deref(), Some(CANVAS));
        assert_eq!(
            fixture
                .text("Archive/.Map, old.canvas.properties.md")
                .unwrap(),
            "---\nabout: \"[[Archive/Map, old.canvas]]\"\n---\n"
        );
    }
}

/// A link that already follows shows the file moved, wherever it is now.
#[cfg(debug_assertions)]
#[test]
fn a_move_whose_links_follow_never_moves_another_file() {
    let to = "Archive/Map.canvas";
    let fixture = Fixture::new();
    let again = move_request(&fixture.vault(), "m", FILE, to);
    crash(&fixture, "move", "move_link_updated");
    let home = fixture.text("Home.md").unwrap();
    assert!(home.contains("[[Archive/Map.canvas]]"), "{home}");
    fixture.write(FILE, CANVAS);
    // Moved on by another program: the file at the old path is a new one.
    fs::remove_file(fixture.root.path().join(to)).unwrap();
    let result = fixture.vault().apply_batch(again.clone()).unwrap();
    let result = serde_json::to_value(&result).unwrap();
    assert_eq!(result["items"][0]["reason"], "conflict", "{result}");
    assert_eq!(fixture.text(FILE).as_deref(), Some(CANVAS));
    assert_eq!(fixture.text(to), None);

    // Changed since at its new path: still the file that moved.
    let fixture = Fixture::new();
    crash(&fixture, "move", "move_link_updated");
    fixture.write(FILE, CANVAS);
    fixture.write(to, "{}");
    go(&fixture.vault(), &again);
    assert_eq!(fixture.text(FILE).as_deref(), Some(CANVAS));
    assert_eq!(fixture.text(to).as_deref(), Some("{}"));
}

#[cfg(debug_assertions)]
#[test]
fn an_unrelated_file_at_the_new_path_is_no_finished_move() {
    let to = "Archive/Map.canvas";
    for source_stays in [true, false] {
        let fixture = Fixture::new();
        let again = move_request(&fixture.vault(), "m", FILE, to);
        crash(&fixture, "move", "batch_pending");
        if !source_stays {
            fs::remove_file(fixture.root.path().join(FILE)).unwrap();
        }
        fixture.write(to, "{}");
        let home = fixture.text("Home.md");
        let result = fixture.vault().apply_batch(again).unwrap();
        let result = serde_json::to_value(&result).unwrap();
        assert_eq!(result["items"][0]["reason"], "exists", "{result}");
        assert_eq!(fixture.text(to).as_deref(), Some("{}"));
        assert_eq!(fixture.text("Home.md"), home);
        assert_eq!(fixture.holders(), [COMPANION]);
        assert_eq!(fixture.text(FILE).is_some(), source_stays);
    }
}

/// The copy made for a move that never happened is not another file's.
#[cfg(debug_assertions)]
#[test]
fn a_file_that_took_the_place_of_a_move_does_not_keep_its_properties() {
    let to = "Archive/Map.canvas";
    let fixture = Fixture::new();
    let again = move_request(&fixture.vault(), "m", FILE, to);
    crash(&fixture, "move", "companion_copied");
    fixture.write(to, "{}");
    let result = fixture.vault().apply_batch(again).unwrap();
    let result = serde_json::to_value(&result).unwrap();
    assert_eq!(result["items"][0]["reason"], "exists", "{result}");
    assert_eq!(fixture.text(FILE).as_deref(), Some(CANVAS));
    assert_eq!(fixture.text(COMPANION).as_deref(), Some(PROPS));
    assert_eq!(fixture.text(to).as_deref(), Some("{}"));
    assert_eq!(fixture.text("Archive/.Map.canvas.properties.md"), None);
    assert_eq!(
        fixture
            .text(".trash/Archive/Map.canvas.properties.md")
            .as_deref(),
        Some(PROPS)
    );
}

/// Only where two spellings are two files.
#[cfg(all(debug_assertions, target_os = "linux"))]
#[test]
fn a_new_file_at_the_old_spelling_keeps_its_properties() {
    let to = "Plans/map.canvas";
    let new = "---\nstatus: New\n---\n";
    // The file that moved has properties, or none.
    for own in [Some(PROPS), None] {
        let fixture = Fixture::new();
        fixture.write("Home.md", "# Home\n");
        if own.is_none() {
            fs::remove_file(fixture.root.path().join(COMPANION)).unwrap();
        }
        let again = move_request(&fixture.vault(), "m", FILE, to);
        crash(&fixture, "case", "move_renamed");
        fixture.write(FILE, "{}");
        fixture.write(COMPANION, new);
        go(&fixture.vault(), &again);
        assert_eq!(fixture.text(FILE).as_deref(), Some("{}"));
        assert_eq!(fixture.text(COMPANION).as_deref(), Some(new));
        assert_eq!(fixture.text(to).as_deref(), Some(CANVAS));
        assert_eq!(
            fixture.text("Plans/.map.canvas.properties.md").as_deref(),
            own
        );
    }
}
