//! Two devices, each with a synthetic vault folder on disk, syncing through
//! the mesh. Files are edited directly on disk, as an external editor or a
//! file manager would.

use std::{fs, path::Path};

use pkm_mesh::{
    Device, RecoveryKit, connect,
    disk::{Applied, reconcile},
};
use pkm_mesh_native::VaultDisk;
use pkm_vault_fs::Vault;

struct Node {
    device: Device,
    folder: tempfile::TempDir,
    applied: Applied,
}

impl Node {
    fn reconcile(&mut self) {
        let vault = Vault::open(self.folder.path()).unwrap();
        reconcile(
            &mut self.device,
            &mut self.applied,
            &VaultDisk(&vault),
            &mut |_| Ok(()),
        )
        .unwrap();
    }
    fn path(&self, path: &str) -> std::path::PathBuf {
        self.folder.path().join(path)
    }
    fn put(&self, path: &str, bytes: &[u8]) {
        let full = self.path(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(full, bytes).unwrap();
    }
    fn get(&self, path: &str) -> Option<Vec<u8>> {
        fs::read(self.path(path)).ok()
    }
}

fn two_nodes() -> [Node; 2] {
    let root = RecoveryKit::generate().root_key("pass");
    let mut first = Device::first(&root, "Desktop");
    let mut second = Device::joining(first.roster.create_op().clone()).unwrap();
    first.approve(second.member_key(), "Laptop").unwrap();
    connect(&mut first, &mut second, None).unwrap();
    [first, second].map(|device| Node {
        device,
        folder: tempfile::tempdir().unwrap(),
        applied: Applied::default(),
    })
}

fn sync(nodes: &mut [Node; 2]) {
    for _ in 0..2 {
        nodes[0].reconcile();
        nodes[1].reconcile();
        let [a, b] = nodes;
        connect(&mut a.device, &mut b.device, None).unwrap();
        nodes[0].reconcile();
        nodes[1].reconcile();
    }
}

/// Every regular file under `root` (hidden folders left out), with bytes.
fn tree(root: &Path) -> Vec<(String, Vec<u8>)> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(folder) = stack.pop() {
        for entry in fs::read_dir(folder).unwrap() {
            let entry = entry.unwrap();
            let name = entry.file_name().into_string().unwrap();
            if name.starts_with('.') {
                continue;
            }
            if entry.file_type().unwrap().is_dir() {
                stack.push(entry.path());
            } else {
                let relative = entry.path().strip_prefix(root).unwrap().to_owned();
                out.push((
                    relative.to_str().unwrap().replace('\\', "/"),
                    fs::read(entry.path()).unwrap(),
                ));
            }
        }
    }
    out.sort();
    out
}

#[test]
fn notes_and_attachments_reach_the_other_vault_byte_for_byte() {
    let mut nodes = two_nodes();
    let note = "\u{feff}---\ntags: [synthetic]\n---\n# Pumps\r\nflow line\r\nno final newline";
    nodes[0].put("Research/Pumps.md", note.as_bytes());
    nodes[0].put("Attachments/diagram.png", &[0, 159, 146, 150, 255]);
    sync(&mut nodes);
    assert_eq!(tree(nodes[0].folder.path()), tree(nodes[1].folder.path()));
    assert_eq!(nodes[1].get("Research/Pumps.md").unwrap(), note.as_bytes());

    // An edit in the middle, made on the other device: every byte outside
    // the edited range stays as it was.
    let edited = note.replace("flow line", "flow line, measured twice");
    nodes[1].put("Research/Pumps.md", edited.as_bytes());
    sync(&mut nodes);
    assert_eq!(
        nodes[0].get("Research/Pumps.md").unwrap(),
        edited.as_bytes()
    );
    assert_eq!(tree(nodes[0].folder.path()), tree(nodes[1].folder.path()));
}

#[test]
fn deletions_and_concurrent_edits_on_disk_reach_both_vaults() {
    let mut nodes = two_nodes();
    nodes[0].put("Plan.md", b"one\ntwo\nthree\n");
    nodes[0].put("Old.md", b"old\n");
    sync(&mut nodes);
    fs::remove_file(nodes[1].path("Old.md")).unwrap();
    nodes[0].put("Plan.md", b"ONE\ntwo\nthree\n");
    nodes[1].put("Plan.md", b"one\ntwo\nTHREE\n");
    sync(&mut nodes);
    assert_eq!(nodes[0].get("Old.md"), None);
    assert_eq!(nodes[0].get("Plan.md").unwrap(), b"ONE\ntwo\nTHREE\n");
    assert_eq!(tree(nodes[0].folder.path()), tree(nodes[1].folder.path()));

    // Overlapping edits keep both: a conflict copy appears as a file.
    nodes[0].put("Plan.md", b"ONE\ntwo\nfrom desktop\n");
    nodes[1].put("Plan.md", b"ONE\ntwo\nfrom laptop\n");
    sync(&mut nodes);
    let files = tree(nodes[0].folder.path());
    assert_eq!(files, tree(nodes[1].folder.path()));
    let plans: Vec<&String> = files
        .iter()
        .map(|(path, _)| path)
        .filter(|path| path.starts_with("Plan"))
        .collect();
    assert_eq!(plans.len(), 2, "{plans:?}");
    assert!(plans.iter().any(|path| path.contains("(conflict ")));
}

#[test]
fn hidden_folders_are_left_alone() {
    let mut nodes = two_nodes();
    nodes[0].put(".obsidian/workspace.json", b"{\"device\": 0}");
    nodes[1].put(".obsidian/workspace.json", b"{\"device\": 1}");
    nodes[0].put("Note.md", b"text\n");
    sync(&mut nodes);
    assert_eq!(
        nodes[0].get(".obsidian/workspace.json").unwrap(),
        b"{\"device\": 0}"
    );
    assert_eq!(
        nodes[1].get(".obsidian/workspace.json").unwrap(),
        b"{\"device\": 1}"
    );
    assert_eq!(nodes[1].get("Note.md").unwrap(), b"text\n");
}
