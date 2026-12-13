//! Moves of sheets, canvases, and bases, and canvas file cards that follow
//! a moved file, on a synthetic vault with byte checks on every file.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

use pkm_core::Note;
use pkm_vault_fs::{BatchRequest, FileAuditLog, FolderScope, Vault, read_audit_log};
use serde_json::{Value, json};

const SHEET: &str = "\u{feff}Item;Qty\r\nValve;2\r\n";
const SPILLS: &str = "# Spills\n\n## Steps\n";
/// Links to the sheet in every style, with CRLF line endings, a code span
/// and a code block that must not change, and a link to another file.
const DAILY: &str = "See [[Parts.csv]], ![[Parts.csv]], [[Data/Parts.csv|the parts]], \
                     [rel](../Data/Parts.csv), [abs](/Data/Parts.csv) and \
                     `[[Parts.csv]]`.\r\n```\r\n[[Parts.csv]]\r\n```\r\nAlso [[Spills#Steps]].\r\n";
const INDEX: &str = "[parts](Parts.csv) [[Plant.canvas]] [[Parts.base]]\n";
/// A compact canvas: a file card for a note with a subpath, one for the
/// sheet, a text card that names the sheet, and a group.
const PLANT: &str = r##"{"nodes":[{"id":"n","type":"file","file":"Research/Spills.md","subpath":"#Steps","x":0,"y":0,"width":200,"height":80},{"id":"s","type":"file","file":"Data/Parts.csv","x":240,"y":0,"width":200,"height":80},{"id":"t","type":"text","text":"Data/Parts.csv","x":0,"y":120,"width":200,"height":60},{"id":"g","type":"group","label":"Plant","x":-20,"y":-20,"width":480,"height":220}],"edges":[{"id":"e","fromNode":"n","toNode":"s"}]}"##;
/// A canvas as Obsidian writes it: tab-indented, one entry per line, CRLF.
const TABBED: &str = "{\r\n\t\"nodes\":[\r\n\t\t{\"id\":\"s\",\"type\":\"file\",\"file\":\"Data/Parts.csv\",\"x\":0,\"y\":0,\"width\":200,\"height\":80},\r\n\t\t{\"id\":\"n\",\"type\":\"file\",\"file\":\"Research/Spills.md\",\"subpath\":\"#Steps\",\"x\":0,\"y\":100,\"width\":200,\"height\":80,\"color\":\"4\"}\r\n\t],\r\n\t\"edges\":[]\r\n}\r\n";
/// Not valid JSON: skipped by moves, so it keeps its bytes.
const BROKEN: &str = "{\"nodes\":[{\"id\":\"s\",\"type\":\"file\",\"file\":\"Data/Parts.csv\"\n";
/// A base whose filter names the sheet by path; bases are not rewritten.
const BASE: &str = "filters:\n  and:\n    - file.path == \"Data/Parts.csv\"\nviews:\n  - type: table\n    name: Parts\n";

struct Fixture {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    for folder in ["Data", "Research", "Daily", "Maps", "Views", "Archive"] {
        fs::create_dir(root.path().join(folder)).unwrap();
    }
    for (path, text) in [
        ("Data/Parts.csv", SHEET),
        ("Data/Index.md", INDEX),
        ("Research/Spills.md", SPILLS),
        ("Daily/2026-12-07.md", DAILY),
        ("Maps/Plant.canvas", PLANT),
        ("Maps/Tabbed.canvas", TABBED),
        ("Maps/Broken.canvas", BROKEN),
        ("Views/Parts.base", BASE),
    ] {
        fs::write(root.path().join(path), text).unwrap();
    }
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    Fixture { root, state }
}

fn open(fixture: &Fixture) -> Vault {
    let mut vault =
        Vault::open_with_batch_state(fixture.root.path(), fixture.state.path().join("batch"))
            .unwrap();
    let log = FileAuditLog::open(
        fixture.state.path().join("audit.jsonl"),
        fixture.root.path(),
    )
    .unwrap();
    vault.set_audit(Arc::new(log), "test", "vault");
    vault
}

fn snapshot(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut files = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                stack.push(path);
            } else {
                let bytes = fs::read(&path).unwrap();
                files.insert(path.strip_prefix(root).unwrap().to_path_buf(), bytes);
            }
        }
    }
    files
}

fn revision(text: &str) -> String {
    Note::from_source(text.to_owned()).revision().to_string()
}

fn request(batch_id: &str, from: &str, source: &str, to: &str, updates: Value) -> BatchRequest {
    serde_json::from_value(json!({
        "batch_id": batch_id,
        "reason": "tidy files",
        "items": [{"item_id": "move", "path": from, "operation": {
            "kind": "move", "expected_revision": revision(source),
            "new_path": to, "link_updates": updates,
        }}]
    }))
    .unwrap()
}

fn preview(vault: &Vault, request: &BatchRequest) -> Value {
    serde_json::to_value(vault.preview_batch(request).unwrap()).unwrap()["items"][0].clone()
}

/// Previews the move, applies it with the listed updates, and returns the
/// preview item.
fn previewed_move(vault: &Vault, from: &str, source: &str, to: &str) -> Value {
    let item = preview(
        vault,
        &request(&format!("preview {to}"), from, source, to, json!([])),
    );
    assert_eq!(item["status"], "would_apply", "{item}");
    assert_eq!(item["new_path"], to, "{item}");
    // Preview leaves out an empty list.
    let updates = item.get("link_updates").cloned().unwrap_or(json!([]));
    let applied = serde_json::to_value(
        vault
            .apply_batch(request(&format!("apply {to}"), from, source, to, updates))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(applied["items"][0]["status"], "applied", "{applied}");
    assert!(
        applied["items"][0].get("link_conflicts").is_none(),
        "{applied}"
    );
    item
}

fn updates_of(item: &Value) -> Vec<(String, String, String)> {
    item["link_updates"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .map(|update| {
            (
                update["path"].as_str().unwrap().to_owned(),
                update["expected_revision"].as_str().unwrap().to_owned(),
                update["replacement"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

#[test]
fn a_sheet_moves_with_every_link_and_card_and_nothing_else() {
    let fixture = fixture();
    let vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    let to = "Archive/Spare parts.csv";

    let item = previewed_move(&vault, "Data/Parts.csv", SHEET, to);
    // The broken canvas is skipped without a problem; the base is not
    // rewritten.
    assert!(item.get("link_problems").is_none(), "{item}");
    assert_eq!(
        updates_of(&item),
        [
            ("Daily/2026-12-07.md", DAILY, "Spare parts.csv"),
            ("Daily/2026-12-07.md", DAILY, "Spare parts.csv"),
            ("Daily/2026-12-07.md", DAILY, "Archive/Spare parts.csv"),
            ("Daily/2026-12-07.md", DAILY, "../Archive/Spare%20parts.csv"),
            ("Daily/2026-12-07.md", DAILY, "/Archive/Spare%20parts.csv"),
            ("Data/Index.md", INDEX, "../Archive/Spare%20parts.csv"),
            ("Maps/Plant.canvas", PLANT, "\"Archive/Spare parts.csv\""),
            ("Maps/Tabbed.canvas", TABBED, "\"Archive/Spare parts.csv\""),
        ]
        .map(|(path, source, replacement)| {
            (path.to_owned(), revision(source), replacement.to_owned())
        })
    );
    // A canvas update spans the whole `file` string, quotes included.
    let card = &item["link_updates"][6];
    let start = card["start_byte"].as_u64().unwrap() as usize;
    let end = card["end_byte"].as_u64().unwrap() as usize;
    assert_eq!(&PLANT[start..end], "\"Data/Parts.csv\"");

    let mut expected = before.clone();
    expected.remove(Path::new("Data/Parts.csv"));
    expected.insert(to.into(), SHEET.as_bytes().to_vec());
    expected.insert(
        "Daily/2026-12-07.md".into(),
        "See [[Spare parts.csv]], ![[Spare parts.csv]], [[Archive/Spare parts.csv|the parts]], \
         [rel](../Archive/Spare%20parts.csv), [abs](/Archive/Spare%20parts.csv) and \
         `[[Parts.csv]]`.\r\n```\r\n[[Parts.csv]]\r\n```\r\nAlso [[Spills#Steps]].\r\n"
            .into(),
    );
    expected.insert(
        "Data/Index.md".into(),
        INDEX
            .replace("(Parts.csv)", "(../Archive/Spare%20parts.csv)")
            .into_bytes(),
    );
    // Only the file values of the sheet's cards change: not the text card
    // that names it, the note card, or any other byte.
    expected.insert(
        "Maps/Plant.canvas".into(),
        PLANT
            .replace(
                "\"file\":\"Data/Parts.csv\"",
                "\"file\":\"Archive/Spare parts.csv\"",
            )
            .into_bytes(),
    );
    expected.insert(
        "Maps/Tabbed.canvas".into(),
        TABBED
            .replace(
                "\"file\":\"Data/Parts.csv\"",
                "\"file\":\"Archive/Spare parts.csv\"",
            )
            .into_bytes(),
    );
    assert_eq!(snapshot(fixture.root.path()), expected);
    assert!(PLANT.contains("\"text\":\"Data/Parts.csv\""));

    let records = read_audit_log(&fixture.state.path().join("audit.jsonl")).unwrap();
    let kinds: Vec<_> = records
        .iter()
        .map(|record| format!("{:?} {} {}", record.phase, record.kind, record.path))
        .collect();
    assert_eq!(
        kinds,
        [
            "Intent move Data/Parts.csv",
            "Result move Data/Parts.csv",
            "Intent link_update Daily/2026-12-07.md",
            "Result link_update Daily/2026-12-07.md",
            "Intent link_update Data/Index.md",
            "Result link_update Data/Index.md",
            "Intent link_update Maps/Plant.canvas",
            "Result link_update Maps/Plant.canvas",
            "Intent link_update Maps/Tabbed.canvas",
            "Result link_update Maps/Tabbed.canvas",
        ]
    );
    assert_eq!(records[1].new_path.as_deref(), Some(to));
}

#[test]
fn canvas_cards_follow_a_moved_note_and_keep_their_subpath() {
    let fixture = fixture();
    let vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    // A name with a double quote is not portable (Windows forbids it), so
    // a move to it is refused; this move uses a plain name instead.
    let to = "Archive/Spill kit.md";

    let item = previewed_move(&vault, "Research/Spills.md", SPILLS, to);
    let replacements: Vec<_> = updates_of(&item)
        .into_iter()
        .map(|(path, _, replacement)| (path, replacement))
        .collect();
    assert_eq!(
        replacements,
        [
            ("Daily/2026-12-07.md".into(), "Spill kit".into()),
            (
                "Maps/Plant.canvas".into(),
                r#""Archive/Spill kit.md""#.into()
            ),
            (
                "Maps/Tabbed.canvas".into(),
                r#""Archive/Spill kit.md""#.into()
            ),
        ]
    );

    let mut expected = before.clone();
    expected.remove(Path::new("Research/Spills.md"));
    expected.insert(to.into(), SPILLS.as_bytes().to_vec());
    expected.insert(
        "Daily/2026-12-07.md".into(),
        DAILY
            .replace("[[Spills#Steps]]", "[[Spill kit#Steps]]")
            .into_bytes(),
    );
    // The subpath and every other byte stay.
    let card = |canvas: &str| {
        canvas
            .replace(
                "\"file\":\"Research/Spills.md\",\"subpath\":\"#Steps\"",
                "\"file\":\"Archive/Spill kit.md\",\"subpath\":\"#Steps\"",
            )
            .into_bytes()
    };
    expected.insert("Maps/Plant.canvas".into(), card(PLANT));
    expected.insert("Maps/Tabbed.canvas".into(), card(TABBED));
    assert_ne!(expected[Path::new("Maps/Plant.canvas")], PLANT.as_bytes());
    assert_ne!(expected[Path::new("Maps/Tabbed.canvas")], TABBED.as_bytes());
    assert_eq!(snapshot(fixture.root.path()), expected);
    // The rewritten canvases are still canvases the core reads.
    for canvas in ["Maps/Plant.canvas", "Maps/Tabbed.canvas"] {
        let source = fs::read_to_string(fixture.root.path().join(canvas)).unwrap();
        let files: Vec<_> = pkm_core::canvas::file_references(&source)
            .unwrap()
            .into_iter()
            .map(|reference| reference.file)
            .collect();
        assert!(files.contains(&to.to_owned()), "{files:?}");
    }
}

#[test]
fn a_canvas_and_a_base_move_byte_for_byte() {
    let fixture = fixture();
    let vault = open(&fixture);
    let before = snapshot(fixture.root.path());

    // Renamed, so the name-only link must follow; the canvas's own cards
    // name vault paths and stay as they are.
    let item = previewed_move(
        &vault,
        "Maps/Plant.canvas",
        PLANT,
        "Archive/Plant layout.canvas",
    );
    assert_eq!(
        updates_of(&item),
        [(
            "Data/Index.md".to_owned(),
            revision(INDEX),
            "Plant layout.canvas".to_owned()
        )]
    );
    // The revision a base move expects is the one of its raw text.
    assert_eq!(
        vault
            .read_base_source("Views/Parts.base")
            .unwrap()
            .revision()
            .to_string(),
        revision(BASE)
    );
    let item = previewed_move(&vault, "Views/Parts.base", BASE, "Archive/Parts view.base");
    let index = INDEX
        .replace("[[Plant.canvas]]", "[[Plant layout.canvas]]")
        .replace("[[Parts.base]]", "[[Parts view.base]]");
    assert_eq!(
        updates_of(&item),
        [(
            "Data/Index.md".to_owned(),
            revision(&INDEX.replace("[[Plant.canvas]]", "[[Plant layout.canvas]]")),
            "Parts view.base".to_owned()
        )]
    );

    let mut expected = before.clone();
    expected.remove(Path::new("Maps/Plant.canvas"));
    expected.remove(Path::new("Views/Parts.base"));
    expected.insert(
        "Archive/Plant layout.canvas".into(),
        PLANT.as_bytes().to_vec(),
    );
    expected.insert("Archive/Parts view.base".into(), BASE.as_bytes().to_vec());
    expected.insert("Data/Index.md".into(), index.into_bytes());
    assert_eq!(snapshot(fixture.root.path()), expected);
    // A base moves like a note and is readable at its revision, so the
    // definition editor can patch it byte-exactly.
    assert_eq!(
        vault.read_note("Archive/Parts view.base").unwrap().source(),
        BASE
    );
}

#[test]
fn moves_of_sheets_canvases_and_bases_are_checked() {
    let fixture = fixture();
    let vault = open(&fixture);
    fs::write(fixture.root.path().join("Archive/stock.csv"), "a\n").unwrap();
    fs::write(fixture.root.path().join("Archive/Stock.md"), "# Stock\n").unwrap();
    fs::write(fixture.root.path().join("Archive/Old.base"), "views: []\n").unwrap();
    let before = snapshot(fixture.root.path());
    let reason = |from: &str, source: &str, to: &str| -> String {
        let item = preview(&vault, &request("check", from, source, to, json!([])));
        let result = serde_json::to_value(
            vault
                .apply_batch(request(&format!("check {to}"), from, source, to, json!([])))
                .unwrap(),
        )
        .unwrap();
        let applied = &result["items"][0];
        if item["status"] == "would_apply" {
            assert_eq!(applied["status"], "applied", "{applied}");
            return String::new();
        }
        assert_eq!(applied["reason"], item["reason"], "{applied} {item}");
        item["reason"].as_str().unwrap_or("").to_owned()
    };
    let cases = [
        // The target exists.
        ("Data/Parts.csv", SHEET, "Archive/stock.csv", "exists"),
        ("Views/Parts.base", BASE, "Archive/Old.base", "exists"),
        ("Maps/Plant.canvas", PLANT, "Maps/Tabbed.canvas", "exists"),
        // The folder does not exist.
        (
            "Data/Parts.csv",
            SHEET,
            "Missing/Parts.csv",
            "folder_not_found",
        ),
        // The kind stays the same.
        (
            "Data/Parts.csv",
            SHEET,
            "Data/Parts.md",
            "invalid_note_path",
        ),
        (
            "Data/Parts.csv",
            SHEET,
            "Data/Parts.canvas",
            "invalid_note_path",
        ),
        (
            "Views/Parts.base",
            BASE,
            "Views/Parts.md",
            "invalid_note_path",
        ),
        (
            "Maps/Plant.canvas",
            PLANT,
            "Maps/Plant.base",
            "invalid_note_path",
        ),
        (
            "Maps/Plant.canvas",
            PLANT,
            "Maps/Plant.txt",
            "invalid_note_path",
        ),
        // The revision is checked.
        ("Data/Parts.csv", "stale", "Archive/Parts.csv", "conflict"),
        (
            "Views/Parts.base",
            "stale",
            "Archive/Parts.base",
            "conflict",
        ),
        (
            "Maps/Plant.canvas",
            "stale",
            "Archive/Plant.canvas",
            "conflict",
        ),
        // A renamed sheet must not share its name with another sheet.
        (
            "Data/Parts.csv",
            SHEET,
            "Data/STOCK.csv",
            "equivalent_exists",
        ),
        // An unchanged path is skipped.
        ("Data/Parts.csv", SHEET, "Data/Parts.csv", ""),
    ];
    for (from, source, to, expected) in cases {
        if expected.is_empty() {
            let item = preview(&vault, &request("same", from, source, to, json!([])));
            assert_eq!(item["status"], "would_skip", "{item}");
            assert_eq!(item["reason"], "unchanged", "{item}");
            continue;
        }
        assert_eq!(reason(from, source, to), expected, "{from} -> {to}");
    }
    assert_eq!(snapshot(fixture.root.path()), before);
    // Archive/Stock.md is a note, and a note does not collide with a sheet:
    // only the sheet Archive/stock.csv did.
    fs::remove_file(fixture.root.path().join("Archive/stock.csv")).unwrap();
    let item = preview(
        &vault,
        &request(
            "note-name",
            "Data/Parts.csv",
            SHEET,
            "Data/Stock.csv",
            json!([]),
        ),
    );
    assert_eq!(item["status"], "would_apply", "{item}");
}

#[test]
fn a_canvas_changed_after_the_preview_refuses_the_move() {
    let fixture = fixture();
    let vault = open(&fixture);
    let to = "Archive/Parts.csv";
    let item = preview(
        &vault,
        &request("p", "Data/Parts.csv", SHEET, to, json!([])),
    );
    let updates = item["link_updates"].clone();
    // An external edit of a canvas that shows the sheet.
    let changed = TABBED.replace("\"color\":\"4\"", "\"color\":\"5\"");
    fs::write(fixture.root.path().join("Maps/Tabbed.canvas"), &changed).unwrap();
    let before = snapshot(fixture.root.path());
    let result = serde_json::to_value(
        vault
            .apply_batch(request("a", "Data/Parts.csv", SHEET, to, updates))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(result["items"][0]["reason"], "links_changed", "{result}");
    assert_eq!(snapshot(fixture.root.path()), before);
    assert!(
        read_audit_log(&fixture.state.path().join("audit.jsonl"))
            .unwrap()
            .is_empty()
    );
    // A new preview plans against the changed canvas and applies.
    let item = previewed_move(&vault, "Data/Parts.csv", SHEET, to);
    assert!(
        updates_of(&item).contains(&(
            "Maps/Tabbed.canvas".to_owned(),
            revision(&changed),
            "\"Archive/Parts.csv\"".to_owned()
        )),
        "{item}"
    );
    assert_eq!(
        fs::read_to_string(fixture.root.path().join("Maps/Tabbed.canvas")).unwrap(),
        changed.replace("Data/Parts.csv", "Archive/Parts.csv")
    );
}

#[test]
fn an_invalid_canvas_is_skipped_and_kept() {
    let fixture = fixture();
    let vault = open(&fixture);
    // Only the broken canvas names the note; the move needs no update.
    fs::remove_file(fixture.root.path().join("Maps/Plant.canvas")).unwrap();
    fs::remove_file(fixture.root.path().join("Maps/Tabbed.canvas")).unwrap();
    let broken = "{\"nodes\":[{\"id\":\"n\",\"type\":\"file\",\"file\":\"Research/Spills.md\"},]}";
    fs::write(fixture.root.path().join("Maps/Broken.canvas"), broken).unwrap();
    assert!(pkm_core::canvas::file_references(broken).is_err());
    let item = previewed_move(&vault, "Research/Spills.md", SPILLS, "Archive/Spills.md");
    assert!(item.get("link_problems").is_none(), "{item}");
    assert!(
        updates_of(&item)
            .iter()
            .all(|(path, _, _)| path != "Maps/Broken.canvas"),
        "{item}"
    );
    assert_eq!(
        fs::read_to_string(fixture.root.path().join("Maps/Broken.canvas")).unwrap(),
        broken
    );
}

#[test]
fn canvases_outside_the_scopes_are_problems() {
    let fixture = fixture();
    let mut vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    let problems = |vault: &Vault| -> Vec<(String, String)> {
        let item = preview(
            vault,
            &request("s", "Data/Parts.csv", SHEET, "Archive/Parts.csv", json!([])),
        );
        assert_eq!(item["reason"], "link_problems", "{item}");
        item["link_problems"]
            .as_array()
            .unwrap()
            .iter()
            .map(|problem| {
                (
                    problem["path"].as_str().unwrap().to_owned(),
                    problem["reason"].as_str().unwrap().to_owned(),
                )
            })
            .collect()
    };
    // Maps may be read but not changed.
    vault
        .set_scopes(
            None,
            Some(FolderScope::new(&["Data", "Daily", "Archive"]).unwrap()),
        )
        .unwrap();
    let outside = |path: &str| (path.to_owned(), "outside_write_scope".to_owned());
    assert_eq!(
        problems(&vault),
        [outside("Maps/Plant.canvas"), outside("Maps/Tabbed.canvas")]
    );
    // Maps may not even be read: the problems name no path.
    vault
        .set_scopes(
            Some(FolderScope::new(&["Data", "Daily", "Archive"]).unwrap()),
            Some(FolderScope::new(&["Data", "Daily", "Archive"]).unwrap()),
        )
        .unwrap();
    assert_eq!(problems(&vault), [outside(""), outside("")]);
    assert_eq!(snapshot(fixture.root.path()), before);
}

#[test]
fn a_card_that_would_start_showing_the_moved_file_is_a_problem() {
    let fixture = fixture();
    let vault = open(&fixture);
    let ghost = r#"{"nodes":[{"id":"g","type":"file","file":"Archive/Parts.csv","x":0,"y":0,"width":1,"height":1}]}"#;
    fs::write(fixture.root.path().join("Maps/Ghost.canvas"), ghost).unwrap();
    let before = snapshot(fixture.root.path());
    let item = preview(
        &vault,
        &request("g", "Data/Parts.csv", SHEET, "Archive/Parts.csv", json!([])),
    );
    assert_eq!(item["reason"], "link_problems", "{item}");
    assert_eq!(item["link_problems"][0]["path"], "Maps/Ghost.canvas");
    assert_eq!(
        item["link_problems"][0]["reason"],
        "would_resolve_elsewhere"
    );
    assert_eq!(snapshot(fixture.root.path()), before);
}
