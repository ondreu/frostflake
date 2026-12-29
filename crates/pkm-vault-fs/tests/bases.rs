//! Bases over a synthetic vault: folder scopes apply to rows and counts,
//! `.base` files are read without following links, and nothing is written.

use std::fs;

use pkm_retrieval::graph::GraphOptions;
use pkm_vault_fs::{FolderScope, Vault, VaultError};

const NOW: i64 = 20_794 * 86_400_000;

fn fixture() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    for folder in ["Projects/Alpha", "Private", "Bases"] {
        fs::create_dir_all(root.path().join(folder)).unwrap();
    }
    fs::write(
        root.path().join("Projects/Alpha/Pump.md"),
        "\u{feff}---\r\ntype: project\r\nstatus: active\r\n---\r\n# Pump\r\n",
    )
    .unwrap();
    fs::write(
        root.path().join("Projects/Valve.md"),
        "---\ntype: project\nstatus: done\n---\n",
    )
    .unwrap();
    fs::write(
        root.path().join("Private/Salary.md"),
        "---\ntype: project\nstatus: active\n---\n",
    )
    .unwrap();
    fs::write(
        root.path().join("Bases/Projects.base"),
        "filters: 'type == \"project\"'\nviews:\n  - type: table\n    name: Active\n    filters: 'status == \"active\"'\n    order: [file.name, status]\n",
    )
    .unwrap();
    root
}

fn snapshot(root: &std::path::Path) -> Vec<(String, Vec<u8>)> {
    let mut files: Vec<(String, Vec<u8>)> = walkdir(root);
    files.sort();
    files
}

fn walkdir(dir: &std::path::Path) -> Vec<(String, Vec<u8>)> {
    let mut out = Vec::new();
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            out.extend(walkdir(&path));
        } else {
            out.push((path.display().to_string(), fs::read(&path).unwrap()));
        }
    }
    out
}

#[test]
fn a_saved_base_and_the_automatic_base_over_the_vault() {
    let root = fixture();
    let before = snapshot(root.path());
    let vault = Vault::open(root.path()).unwrap();
    let saved = vault
        .query_base(Some("Bases/Projects.base"), 0, NOW, 60)
        .unwrap();
    let rows: Vec<&str> = saved.groups[0]
        .rows
        .iter()
        .map(|r| r.path.as_str())
        .collect();
    // Ties sort by file name.
    assert_eq!(rows, ["Projects/Alpha/Pump.md", "Private/Salary.md"]);
    let auto = vault.query_base(None, 1, NOW, 0).unwrap();
    assert_eq!(auto.views[1].name, "project");
    assert_eq!(auto.total, 3);
    assert_eq!(
        vault.query_base(None, 0, NOW, 0).unwrap().total,
        3,
        "the automatic base lists notes only"
    );
    assert_eq!(snapshot(root.path()), before, "a query writes nothing");
}

#[test]
fn other_files_are_rows_with_file_facts() {
    let root = fixture();
    fs::write(
        root.path().join("Projects/plan.pdf"),
        b"%PDF-1.7 not text \xff",
    )
    .unwrap();
    fs::write(root.path().join("Private/scan.png"), b"\x89PNG").unwrap();
    fs::write(
        root.path().join("Bases/Files.base"),
        "filters: 'file.ext != \"md\" && file.ext != \"base\"'\nviews:\n  - type: table\n    name: Files\n    order: [file.name, file.size]\n",
    )
    .unwrap();
    let mut vault = Vault::open(root.path()).unwrap();
    let result = vault
        .query_base(Some("Bases/Files.base"), 0, NOW, 0)
        .unwrap();
    let rows: Vec<(&str, &serde_json::Value)> = result.groups[0]
        .rows
        .iter()
        .map(|r| (r.path.as_str(), &r.cells[1]))
        .collect();
    assert_eq!(
        rows,
        [
            ("Projects/plan.pdf", &serde_json::json!(19)),
            ("Private/scan.png", &serde_json::json!(4))
        ]
    );
    // Scopes apply to other files as to notes.
    vault
        .set_scopes(
            Some(FolderScope::new(&["Projects", "Bases"]).unwrap()),
            None,
        )
        .unwrap();
    let result = vault
        .query_base(Some("Bases/Files.base"), 0, NOW, 0)
        .unwrap();
    assert_eq!(result.total, 1);
}

#[test]
fn folder_scopes_apply_to_rows_and_counts() {
    let root = fixture();
    let mut vault = Vault::open(root.path()).unwrap();
    vault
        .set_scopes(
            Some(FolderScope::new(&["Projects", "Bases"]).unwrap()),
            None,
        )
        .unwrap();
    let saved = vault
        .query_base(Some("Bases/Projects.base"), 0, NOW, 0)
        .unwrap();
    let rows: Vec<&str> = saved.groups[0]
        .rows
        .iter()
        .map(|r| r.path.as_str())
        .collect();
    assert_eq!(rows, ["Projects/Alpha/Pump.md"]);
    assert_eq!(saved.total, 1);
    let auto = vault.query_base(None, 0, NOW, 0).unwrap();
    assert_eq!(auto.total, 2);
    // A base outside the scope is not read.
    fs::write(root.path().join("Private/Secret.base"), "views: []\n").unwrap();
    assert!(matches!(
        vault.query_base(Some("Private/Secret.base"), 0, NOW, 0),
        Err(VaultError::OutOfScope)
    ));
}

#[test]
fn base_files_are_checked() {
    let root = fixture();
    let vault = Vault::open(root.path()).unwrap();
    let error = vault
        .query_base(Some("Projects/Valve.md"), 0, NOW, 0)
        .unwrap_err();
    assert_eq!(error.code(), "invalid_base");
    fs::write(root.path().join("Bases/Broken.base"), "filters: [\n").unwrap();
    let error = vault
        .query_base(Some("Bases/Broken.base"), 0, NOW, 0)
        .unwrap_err();
    assert_eq!(error.code(), "invalid_base");
    assert!(error.to_string().starts_with("The base file is not valid"));
    let error = vault
        .query_base(Some("../outside.base"), 0, NOW, 0)
        .unwrap_err();
    assert!(
        matches!(error, VaultError::InvalidNotePath | VaultError::OutOfScope),
        "{error:?}"
    );
    #[cfg(unix)]
    {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("Linked.base"), "views: []\n").unwrap();
        std::os::unix::fs::symlink(
            outside.path().join("Linked.base"),
            root.path().join("Bases/Linked.base"),
        )
        .unwrap();
        let error = vault
            .query_base(Some("Bases/Linked.base"), 0, NOW, 0)
            .unwrap_err();
        assert_eq!(error.code(), "not_regular_file");
    }
}

#[test]
fn this_is_the_saved_base_file_through_the_vault() {
    let root = fixture();
    fs::write(
        root.path().join("Bases/Here.base"),
        "filters: 'file.inFolder(this.file.folder)'\nviews:\n  - type: table\n    name: Here\n    order: [file.name]\n",
    )
    .unwrap();
    fs::write(root.path().join("Bases/Inside.md"), "# Inside\n").unwrap();
    let vault = Vault::open(root.path()).unwrap();
    let result = vault
        .query_base(Some("Bases/Here.base"), 0, NOW, 0)
        .unwrap();
    assert!(result.unsupported.is_empty(), "{:?}", result.unsupported);
    let rows: Vec<&str> = result.groups[0]
        .rows
        .iter()
        .map(|r| r.path.as_str())
        .collect();
    // The folder of the base file is Bases: its notes and the base files there.
    assert_eq!(
        rows,
        ["Bases/Here.base", "Bases/Inside.md", "Bases/Projects.base"]
    );
}

#[test]
fn listings_show_saved_bases_only_with_all_kinds() {
    use pkm_vault_fs::{ListEntry, ListKind};
    let root = fixture();
    let vault = Vault::open(root.path()).unwrap();
    let page = vault.list_notes("Bases", ListKind::All, None, 10).unwrap();
    assert!(
        matches!(&page.entries[..], [ListEntry::Base { path, name }] if path == "Bases/Projects.base" && name == "Projects.base"),
        "{:?}",
        page.entries
    );
    assert!(
        vault
            .list_notes("Bases", ListKind::Notes, None, 10)
            .unwrap()
            .entries
            .is_empty()
    );
    assert!(
        vault
            .list_notes_tagged(
                "Bases",
                ListKind::All,
                &["work"],
                pkm_retrieval::metadata::TagMatch::Descendants,
                None,
                10,
            )
            .unwrap()
            .entries
            .is_empty()
    );
}

#[test]
fn the_graph_covers_readable_notes_only() {
    let root = fixture();
    fs::write(
        root.path().join("Projects/Valve.md"),
        "Links to [[Pump]] and [[Salary]].\n",
    )
    .unwrap();
    fs::write(root.path().join("Projects/bad.md"), b"\xff [[Pump]]").unwrap();
    let before = snapshot(root.path());
    let mut vault = Vault::open(root.path()).unwrap();
    let graph = vault.graph(&GraphOptions::default()).unwrap();
    let mut ids: Vec<&str> = graph.nodes.iter().map(|node| node.id.as_str()).collect();
    ids.sort();
    assert_eq!(
        ids,
        [
            "Private/Salary.md",
            "Projects/Alpha/Pump.md",
            "Projects/Valve.md"
        ]
    );
    assert_eq!(graph.edges.len(), 2);
    // Outside the read scope a note is not a node, and a link to it is a ghost.
    vault
        .set_scopes(Some(FolderScope::new(&["Projects"]).unwrap()), None)
        .unwrap();
    let graph = vault.graph(&GraphOptions::default()).unwrap();
    let mut ids: Vec<(&str, bool)> = graph
        .nodes
        .iter()
        .map(|node| (node.id.as_str(), node.ghost))
        .collect();
    ids.sort();
    assert_eq!(
        ids,
        [
            ("Projects/Alpha/Pump.md", false),
            ("Projects/Valve.md", false),
            ("Salary", true)
        ]
    );
    assert_eq!(
        snapshot(root.path()),
        before,
        "building the graph writes nothing"
    );
}

/// A `.base` definition is text like a note: the view-definition editor
/// reads it at a revision and writes only the planned byte patches.
#[test]
fn a_base_definition_edit_is_a_revision_checked_note_edit() {
    let root = fixture();
    let vault = Vault::open(root.path()).unwrap();
    let path = "Bases/Projects.base";
    let note = vault.read_note(path).unwrap();
    let source = note.source();
    let start = source.find("type: table").unwrap();
    let patches = [pkm_core::transaction::Patch {
        start_byte: start,
        end_byte: start + "type: table".len(),
        replacement: "type: cards".into(),
    }];
    let receipt = vault
        .edit_note_patches(path, note.revision(), &patches, None)
        .unwrap();
    assert!(receipt.note.source().contains("type: cards"));
    assert_eq!(
        fs::read_to_string(root.path().join(path)).unwrap(),
        source.replace("type: table", "type: cards"),
    );
}
#[test]
fn template_notes_are_not_objects_in_bases() {
    let root = fixture();
    fs::create_dir_all(root.path().join("Templates")).unwrap();
    fs::write(
        root.path().join("Templates/Note.md"),
        "---\ntype: project\nstatus: active\n---\n# Note\n",
    )
    .unwrap();
    let vault = Vault::open(root.path()).unwrap();
    let auto = vault.query_base(None, 0, NOW, 0).unwrap();
    assert_eq!(auto.total, 3, "a template is a shape, not an object row");
    let saved = vault
        .query_base(Some("Bases/Projects.base"), 0, NOW, 60)
        .unwrap();
    assert!(
        !saved
            .groups
            .iter()
            .flat_map(|group| group.rows.iter())
            .any(|row| row.path == "Templates/Note.md"),
        "a saved base must not list the template note either"
    );
}
#[test]
fn a_configured_template_folder_is_excluded_from_bases() {
    let root = fixture();
    fs::create_dir_all(root.path().join(".obsidian")).unwrap();
    fs::create_dir_all(root.path().join("Tpl")).unwrap();
    fs::write(
        root.path().join(".obsidian/templates.json"),
        "{\"folder\": \"Tpl\"}\n",
    )
    .unwrap();
    fs::write(
        root.path().join("Tpl/Person.md"),
        "---\ntype: project\nstatus: active\n---\n# Person\n",
    )
    .unwrap();
    let vault = Vault::open(root.path()).unwrap();
    assert_eq!(vault.query_base(None, 0, NOW, 0).unwrap().total, 3);
}

/// A view changed without saving, and a base embedded in a note.
#[test]
fn a_given_source_and_this_are_evaluated_without_writing() {
    let root = fixture();
    let before = snapshot(root.path());
    let vault = Vault::open(root.path()).unwrap();
    let given = pkm_vault_fs::BaseSource {
        source: Some("filters: 'file.path == this.file.path'\n".into()),
        this: Some("Private/Salary.md".into()),
    };
    let result = vault
        .query_base_as(Some("Bases/Projects.base"), &given, 0, NOW, 0)
        .unwrap();
    assert_eq!(result.total, 1);
    assert_eq!(result.groups[0].rows[0].path, "Private/Salary.md");
    assert_eq!(snapshot(root.path()), before);
}

#[test]
fn a_new_base_is_written_once_and_only_as_a_base() {
    let root = fixture();
    let vault = Vault::open(root.path()).unwrap();
    let source = "views:\n  - type: table\n    name: Mine\n";
    vault.create_base_from("Bases/Mine.base", source).unwrap();
    let read = || fs::read_to_string(root.path().join("Bases/Mine.base")).unwrap();
    assert_eq!(read(), source);
    // Never over an existing file, never outside .base, never broken text.
    let before = snapshot(root.path());
    assert!(
        vault
            .create_base_from("Bases/Mine.base", "views: []\n")
            .is_err()
    );
    assert!(vault.create_base_from("Bases/Mine.md", source).is_err());
    assert!(vault.create_base_from("../Mine.base", source).is_err());
    assert!(
        vault
            .create_base_from("Bases/Bad.base", "views: [\n")
            .is_err()
    );
    assert_eq!(snapshot(root.path()), before);
}

/// Nodes and links by name: the two walk the files in different orders.
fn drawn(graph: &pkm_retrieval::graph::Graph) -> (Vec<String>, Vec<String>, usize) {
    let mut nodes: Vec<String> = graph.nodes.iter().map(|node| format!("{node:?}")).collect();
    let mut edges: Vec<String> = graph
        .edges
        .iter()
        .map(|edge| {
            format!(
                "{} > {}: {:?}",
                graph.nodes[edge.source].id, graph.nodes[edge.target].id, edge.context
            )
        })
        .collect();
    nodes.sort();
    edges.sort();
    (nodes, edges, graph.total)
}

#[test]
fn the_kept_graph_answers_as_one_read_anew() {
    let root = fixture();
    let write = |path: &str, text: &str| fs::write(root.path().join(path), text).unwrap();
    write(
        "Projects/Valve.md",
        "---\ntags: [work]\nparts: [\"[[Pump]]\", \"[[Nobody]]\"]\n---\nLinks to [[Pump]] and [[Salary]].\n\nAgain [[Pump|the pump]] here, and [[Nowhere]].\n",
    );
    fs::write(root.path().join("Projects/bad.md"), b"\xff [[Pump]]").unwrap();
    let mut vault = Vault::open(root.path()).unwrap();
    let same = |vault: &Vault, when: &str| {
        for center in [
            None,
            Some("Projects/Valve.md"),
            Some("Projects/Alpha/Pump.md"),
            Some("Gone.md"),
        ] {
            for depth in [1, 2] {
                let options = GraphOptions::for_app(center.map(str::to_owned), depth);
                assert_eq!(
                    drawn(&vault.kept_graph(&options).unwrap()),
                    drawn(&vault.graph(&options).unwrap()),
                    "{when}, {center:?}, {depth}"
                );
            }
        }
    };
    same(&vault, "at first");
    let links = |vault: &Vault| {
        let options = GraphOptions::for_app(Some("Projects/Valve.md".into()), 1);
        vault.kept_graph(&options).unwrap().edges.len()
    };
    assert_eq!(links(&vault), 6);
    // A link just written, a note that came and one that went are there at once.
    write("Projects/Valve.md", "Only [[Pump]] now, not [[New one]].\n");
    same(&vault, "after a change");
    assert_eq!(links(&vault), 2);
    write("Projects/New one.md", "Back to [[Valve]].\n");
    same(&vault, "after a new note");
    fs::remove_file(root.path().join("Projects/New one.md")).unwrap();
    same(&vault, "after a deleted note");
    vault
        .set_scopes(Some(FolderScope::new(&["Projects"]).unwrap()), None)
        .unwrap();
    same(&vault, "with a read scope");
}
