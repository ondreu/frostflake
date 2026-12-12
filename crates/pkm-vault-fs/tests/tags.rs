//! Nested tags on a synthetic vault: the tag tree with scopes and its
//! cache, and tag subtree renames as one previewed batch item.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

use pkm_vault_fs::{BatchRequest, FolderScope, TagNode, Vault};
use serde_json::{Value, json};

/// BOM, CRLF, Czech diacritics, and emoji around tags; code, fences,
/// comments, math, and URLs that must stay.
const PLAN: &str = "\u{feff}---\r\ntitle: Plán\r\ntags: [Project/Alpha, \"area/home\"]  # keep\r\n---\r\n# Plán 🚀\r\n\r\nŽluťoučký kůň #project/alpha/design and #Project.\r\n`#project` <!-- #project --> $#project$ [#project](https://example.org/#project) [[Note#project]]\r\n```\r\n#project\r\n```\r\nNot #projects or #pro. 🐎\r\n";
const LIST: &str = "---\ntags:\n  - project\n  - 'project/beta'\n  - work\n---\nBody #work\n";
const STRING: &str = "---\ntag: project/gamma, misc\n---\nNo inline tags.\n";
const OTHER: &str = "# Other\n\n#misc only\n";
const PRIVATE: &str = "#project in a private folder\n";

struct Fixture {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    for folder in ["Projects", "Private", ".hidden"] {
        fs::create_dir(root.path().join(folder)).unwrap();
    }
    fs::write(root.path().join("Projects/Plán.md"), PLAN).unwrap();
    fs::write(root.path().join("Projects/List.md"), LIST).unwrap();
    fs::write(root.path().join("Projects/String.md"), STRING).unwrap();
    fs::write(root.path().join("Other.md"), OTHER).unwrap();
    fs::write(root.path().join("Private/Secret.md"), PRIVATE).unwrap();
    fs::write(root.path().join(".hidden/Hidden.md"), PRIVATE).unwrap();
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    Fixture { root, state }
}

fn open(fixture: &Fixture) -> Vault {
    Vault::open_with_batch_state(fixture.root.path(), fixture.state.path().join("batch")).unwrap()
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
                files.insert(path.clone(), fs::read(&path).unwrap());
            }
        }
    }
    files
}

fn find<'a>(nodes: &'a [TagNode], name: &str) -> Option<&'a TagNode> {
    nodes.iter().find_map(|node| {
        if node.name == name {
            Some(node)
        } else {
            find(&node.children, name)
        }
    })
}

fn counts(nodes: &[TagNode], name: &str) -> (usize, usize) {
    let node = find(nodes, name).unwrap_or_else(|| panic!("no tag {name}"));
    (node.direct_notes, node.total_notes)
}

fn rename_request(batch_id: &str, from: &str, to: &str, plan: &str) -> BatchRequest {
    serde_json::from_value(json!({
        "batch_id": batch_id,
        "items": [{"item_id": "rename", "operation": {
            "kind": "rename_tag", "from": from, "to": to, "plan": plan}}],
    }))
    .unwrap()
}

/// Previews the rename and returns the preview item as JSON.
fn preview(vault: &Vault, from: &str, to: &str) -> Value {
    let preview = vault
        .preview_batch(&rename_request("preview", from, to, ""))
        .unwrap();
    serde_json::to_value(&preview).unwrap()["items"][0].clone()
}

fn apply(vault: &Vault, batch_id: &str, from: &str, to: &str, plan: &str) -> Value {
    let result = vault
        .apply_batch(rename_request(batch_id, from, to, plan))
        .unwrap();
    serde_json::to_value(&result).unwrap()["items"][0].clone()
}

#[test]
fn the_tree_counts_inline_and_frontmatter_tags_once_per_note() {
    let fixture = fixture();
    let vault = open(&fixture);
    let tree = vault.tag_tree(None).unwrap();
    // Plán, List, String, Other, Secret; the hidden folder is skipped.
    assert_eq!(tree.tagged_notes, 5);
    // `project` directly in Plán (inline), List (frontmatter), and Secret.
    assert_eq!(counts(&tree.tags, "project"), (3, 4));
    // Plán has project/alpha in frontmatter and inline: counted once.
    assert_eq!(counts(&tree.tags, "project/alpha"), (1, 1));
    assert_eq!(counts(&tree.tags, "project/alpha/design"), (1, 1));
    assert_eq!(counts(&tree.tags, "project/beta"), (1, 1));
    assert_eq!(counts(&tree.tags, "project/gamma"), (1, 1));
    assert_eq!(counts(&tree.tags, "misc"), (2, 2));
    // `#projects` and `#pro` are their own tags, not under `project`.
    let names: Vec<&str> = tree.tags.iter().map(|node| node.name.as_str()).collect();
    assert_eq!(
        names,
        ["area", "misc", "pro", "project", "projects", "work"]
    );
    let children: Vec<&str> = find(&tree.tags, "project")
        .unwrap()
        .children
        .iter()
        .map(|node| node.segment.as_str())
        .collect();
    assert_eq!(children, ["alpha", "beta", "gamma"]);

    let scoped = vault.tag_tree(Some("#Project/Alpha")).unwrap();
    assert_eq!(scoped.tags.len(), 1);
    assert_eq!(scoped.tagged_notes, 1);
    // A prefix is a whole segment: `pro` is not the start of `project`.
    let pro = vault.tag_tree(Some("pro")).unwrap();
    assert_eq!(pro.tags.len(), 1);
    assert!(pro.tags[0].children.is_empty());
    assert!(vault.tag_tree(Some("proj")).unwrap().tags.is_empty());

    // A changed note is read again; the cache never serves stale tags.
    fs::write(fixture.root.path().join("Other.md"), "#misc/new\n").unwrap();
    let tree = vault.tag_tree(None).unwrap();
    assert_eq!(counts(&tree.tags, "misc"), (1, 2));
    assert_eq!(counts(&tree.tags, "misc/new"), (1, 1));
}

#[test]
fn folder_scopes_hide_notes_from_the_tree() {
    let fixture = fixture();
    let mut vault = open(&fixture);
    vault
        .set_scopes(Some(FolderScope::new(&["Projects"]).unwrap()), None)
        .unwrap();
    let tree = vault.tag_tree(None).unwrap();
    assert_eq!(tree.tagged_notes, 3);
    assert_eq!(counts(&tree.tags, "project"), (2, 3));
    assert!(find(&tree.tags, "misc").is_some_and(|node| node.total_notes == 1));
    // A wider handle sharing the cache still sees everything.
    let wide = open(&fixture);
    assert_eq!(wide.tag_tree(None).unwrap().tagged_notes, 5);
}

#[test]
fn a_rename_previews_then_rewrites_only_tag_bytes() {
    let fixture = fixture();
    let vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    let item = preview(&vault, "project", "work");
    assert_eq!(item["status"], "would_apply", "{item}");
    let plan = item["plan"].as_str().unwrap().to_owned();
    let updates = item["tag_updates"].as_array().unwrap();
    // A dry run writes nothing.
    assert_eq!(snapshot(fixture.root.path()), before);
    let paths: std::collections::BTreeSet<&str> = updates
        .iter()
        .map(|update| update["path"].as_str().unwrap())
        .collect();
    assert_eq!(
        paths.into_iter().collect::<Vec<_>>(),
        [
            "Private/Secret.md",
            "Projects/List.md",
            "Projects/Plán.md",
            "Projects/String.md"
        ]
    );

    let applied = apply(&vault, "rename-1", "project", "work", &plan);
    assert_eq!(applied["status"], "applied", "{applied}");
    let read = |path: &str| fs::read_to_string(fixture.root.path().join(path)).unwrap();
    assert_eq!(
        read("Projects/Plán.md"),
        "\u{feff}---\r\ntitle: Plán\r\ntags: [work/Alpha, \"area/home\"]  # keep\r\n---\r\n# Plán 🚀\r\n\r\nŽluťoučký kůň #work/alpha/design and #work.\r\n`#project` <!-- #project --> $#project$ [#work](https://example.org/#project) [[Note#project]]\r\n```\r\n#project\r\n```\r\nNot #projects or #pro. 🐎\r\n"
    );
    // Merged into the existing `work`: one list entry left.
    assert_eq!(
        read("Projects/List.md"),
        "---\ntags:\n  - work\n  - 'work/beta'\n---\nBody #work\n"
    );
    assert_eq!(
        read("Projects/String.md"),
        "---\ntag: work/gamma, misc\n---\nNo inline tags.\n"
    );
    assert_eq!(read("Other.md"), OTHER);
    assert_eq!(read(".hidden/Hidden.md"), PRIVATE);
    let tree = vault.tag_tree(None).unwrap();
    assert!(find(&tree.tags, "project").is_none());
    assert_eq!(counts(&tree.tags, "work"), (3, 4));

    // A resend reports the first outcome and writes nothing more.
    let after = snapshot(fixture.root.path());
    assert_eq!(apply(&vault, "rename-1", "project", "work", &plan), applied);
    assert_eq!(snapshot(fixture.root.path()), after);
    // The rename is done: nothing left to rename.
    assert_eq!(preview(&vault, "project", "work")["status"], "would_skip");
}

#[test]
fn a_stale_plan_is_rejected_and_nothing_is_written() {
    let fixture = fixture();
    let vault = open(&fixture);
    let item = preview(&vault, "project", "work");
    let plan = item["plan"].as_str().unwrap().to_owned();
    // An external change after the preview changes the plan.
    fs::write(
        fixture.root.path().join("Other.md"),
        "# Other\n\n#misc #project/new\n",
    )
    .unwrap();
    let before = snapshot(fixture.root.path());
    let applied = apply(&vault, "stale", "project", "work", &plan);
    assert_eq!(applied["status"], "rejected");
    assert_eq!(applied["reason"], "tags_changed");
    assert_eq!(snapshot(fixture.root.path()), before);
    // A wrong plan is rejected the same way.
    let applied = apply(&vault, "wrong", "project", "work", "0000");
    assert_eq!(applied["reason"], "tags_changed");
    assert_eq!(snapshot(fixture.root.path()), before);
}

#[test]
fn scopes_skip_notes_outside_the_write_scope_and_hide_unreadable_ones() {
    let fixture = fixture();
    let mut vault = open(&fixture);
    vault
        .set_scopes(
            Some(FolderScope::new(&["Projects", "Private"]).unwrap()),
            Some(FolderScope::new(&["Projects"]).unwrap()),
        )
        .unwrap();
    let item = preview(&vault, "project", "work");
    assert_eq!(
        item["skipped_notes"],
        json!([{"path": "Private/Secret.md", "reason": "out_of_write_scope"}])
    );
    let plan = item["plan"].as_str().unwrap().to_owned();
    let applied = apply(&vault, "scoped", "project", "work", &plan);
    assert_eq!(applied["status"], "applied", "{applied}");
    assert_eq!(applied["skipped_notes"], item["skipped_notes"]);
    assert_eq!(
        fs::read_to_string(fixture.root.path().join("Private/Secret.md")).unwrap(),
        PRIVATE
    );

    // A client that cannot read Private never hears of it.
    let mut narrow = open(&fixture);
    narrow
        .set_scopes(Some(FolderScope::new(&["Projects"]).unwrap()), None)
        .unwrap();
    fs::write(fixture.root.path().join("Projects/New.md"), "#project\n").unwrap();
    let item = preview(&narrow, "project", "work");
    assert!(item.get("skipped_notes").is_none(), "{item}");
    let paths: Vec<&str> = item["tag_updates"]
        .as_array()
        .unwrap()
        .iter()
        .map(|update| update["path"].as_str().unwrap())
        .collect();
    assert_eq!(paths, ["Projects/New.md"]);
}

#[test]
fn renames_are_alone_checked_and_need_batch_state() {
    let fixture = fixture();
    let vault = open(&fixture);
    let request: BatchRequest = serde_json::from_value(json!({
        "batch_id": "two",
        "items": [
            {"item_id": "a", "operation": {"kind": "rename_tag", "from": "project", "to": "x"}},
            {"item_id": "b", "path": "Other.md", "operation": {
                "kind": "append_task", "expected_revision": "0", "line": "- [ ] x"}},
        ],
    }))
    .unwrap();
    let previewed = serde_json::to_value(vault.preview_batch(&request).unwrap()).unwrap();
    assert_eq!(previewed["items"][0]["reason"], "move_not_alone");
    // Invalid targets and a path on the item are refused.
    assert_eq!(preview_reason(&vault, "project", "2026"), "invalid_tag");
    assert_eq!(
        preview_reason(&vault, "project", "two words"),
        "invalid_tag"
    );
    assert_eq!(preview_reason(&vault, "", "x"), "invalid_tag");
    let with_path: BatchRequest = serde_json::from_value(json!({
        "batch_id": "path",
        "items": [{"item_id": "a", "path": "Other.md", "operation": {
            "kind": "rename_tag", "from": "project", "to": "x"}}],
    }))
    .unwrap();
    let previewed = serde_json::to_value(vault.preview_batch(&with_path).unwrap()).unwrap();
    assert_eq!(previewed["items"][0]["status"], "rejected");
    // An unknown tag and a rename to itself change nothing.
    assert_eq!(preview(&vault, "nothing", "x")["status"], "would_skip");
    assert_eq!(preview(&vault, "work", "work")["status"], "would_skip");
    // Without batch state, nothing can be applied.
    let plain = Vault::open(fixture.root.path()).unwrap();
    assert!(
        plain
            .apply_batch(rename_request("x", "project", "x", ""))
            .is_err()
    );
}

fn preview_reason(vault: &Vault, from: &str, to: &str) -> String {
    preview(vault, from, to)["reason"]
        .as_str()
        .unwrap_or_default()
        .to_owned()
}

#[test]
fn renaming_into_a_descendant_and_back_round_trips() {
    let fixture = fixture();
    let vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    let item = preview(&vault, "misc", "misc/old");
    let plan = item["plan"].as_str().unwrap().to_owned();
    assert_eq!(
        apply(&vault, "down", "misc", "misc/old", &plan)["status"],
        "applied"
    );
    assert_eq!(
        fs::read_to_string(fixture.root.path().join("Other.md")).unwrap(),
        "# Other\n\n#misc/old only\n"
    );
    let item = preview(&vault, "misc/old", "misc");
    let plan = item["plan"].as_str().unwrap().to_owned();
    assert_eq!(
        apply(&vault, "up", "misc/old", "misc", &plan)["status"],
        "applied"
    );
    assert_eq!(snapshot(fixture.root.path()), before);
}

/// The native tree of a vault on disk equals the tree the WebAssembly
/// export builds from the same notes, and both equal the golden JSON that
/// `scripts/web_core_abi.mjs` checks against the built module.
#[test]
fn the_native_tree_matches_the_web_tree_and_the_golden_file() {
    let file =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/fixtures/tag_tree_golden.json");
    let mut golden: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
    // PKM_UPDATE_GOLDEN=1 rewrites the expected trees after a deliberate change.
    let update = std::env::var_os("PKM_UPDATE_GOLDEN").is_some();
    let root = tempfile::tempdir().unwrap();
    for note in golden["notes"].as_array().unwrap() {
        let path = root.path().join(note["path"].as_str().unwrap());
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, note["source"].as_str().unwrap()).unwrap();
    }
    let vault = Vault::open(root.path()).unwrap();
    for (prefix, key) in [(None, "expected"), (Some("project"), "expected_project")] {
        let native = serde_json::to_value(vault.tag_tree(prefix).unwrap()).unwrap();
        let mut request = json!({"notes": golden["notes"]});
        if let Some(prefix) = prefix {
            request["prefix"] = json!(prefix);
        }
        let web: Value = serde_json::from_str(
            &pkm_retrieval::tags::tag_tree_json(&request.to_string()).unwrap(),
        )
        .unwrap();
        assert_eq!(native, web, "{key}");
        if update {
            golden[key] = native;
        } else {
            assert_eq!(native, golden[key], "{key}: {native}");
        }
    }
    if update {
        fs::write(&file, serde_json::to_string_pretty(&golden).unwrap() + "\n").unwrap();
    }
}
