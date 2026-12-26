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

/// Every regular file under `root` that the shared rule syncs, with bytes.
fn tree(root: &Path) -> Vec<(String, Vec<u8>)> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(folder) = stack.pop() {
        for entry in fs::read_dir(folder).unwrap() {
            let entry = entry.unwrap();
            if entry.file_type().unwrap().is_dir() {
                stack.push(entry.path());
            } else {
                let relative = entry.path().strip_prefix(root).unwrap().to_owned();
                let path = relative.to_str().unwrap().replace('\\', "/");
                // The paths the shared rule leaves on each device.
                if path == ".obsidian/workspace.json"
                    || path == ".obsidian/workspace-mobile.json"
                    || path == ".git/HEAD"
                    || path == ".DS_Store"
                    || path.contains(".pkm-staging-")
                    || path.ends_with(".tmp")
                {
                    continue;
                }
                out.push((path, fs::read(entry.path()).unwrap()));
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

    // Overlapping edits pend a record: one file, no copy.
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
    assert_eq!(plans.len(), 1, "{plans:?}");
    assert!(
        !plans.iter().any(|path| path.contains("(conflict ")),
        "{plans:?} must hold no copy file"
    );
}

#[test]
fn hidden_folders_sync_except_per_device_files() {
    let mut nodes = two_nodes();
    nodes[0].put(".obsidian/app.json", b"{\"device\":0}");
    nodes[0].put(".obsidian/plugins/demo/main.js", b"plugin0");
    nodes[0].put(".trash/old.md", b"old\n");
    nodes[0].put(".obsidian/workspace.json", b"{\"device\":0}");
    nodes[1].put(".obsidian/workspace.json", b"{\"device\":1}");
    nodes[0].put(".git/HEAD", b"ref: main\n");
    nodes[0].put("Note.md", b"text\n");
    sync(&mut nodes);
    assert_eq!(
        nodes[1].get(".obsidian/app.json").unwrap(),
        b"{\"device\":0}"
    );
    assert_eq!(
        nodes[1].get(".obsidian/plugins/demo/main.js").unwrap(),
        b"plugin0"
    );
    assert_eq!(nodes[1].get(".trash/old.md").unwrap(), b"old\n");
    // Per-device files stay where they are, on both vaults.
    assert_eq!(
        nodes[0].get(".obsidian/workspace.json").unwrap(),
        b"{\"device\":0}"
    );
    assert_eq!(
        nodes[1].get(".obsidian/workspace.json").unwrap(),
        b"{\"device\":1}"
    );
    assert!(nodes[1].get(".git/HEAD").is_none());
    assert_eq!(nodes[1].get("Note.md").unwrap(), b"text\n");
    // The mesh view holds the synced hidden file.
    assert!(
        nodes[1]
            .device
            .replica
            .view()
            .contains_key(".obsidian/app.json")
    );
}

/// Leaving a folder out of sync says nothing about the files in it: they
/// stay on every device, and edits there stay where they are made.
#[test]
fn files_that_stop_syncing_are_not_deleted_anywhere() {
    let mut nodes = two_nodes();
    nodes[0].put("Private/Diary.md", b"mine\n");
    nodes[0].put("Plan.md", b"one\n");
    sync(&mut nodes);
    assert_eq!(nodes[1].get("Private/Diary.md").unwrap(), b"mine\n");

    nodes[0].put(".frostflake/sync.json", br#"{"exclude":["Private/"]}"#);
    sync(&mut nodes);
    nodes[0].put("Private/Diary.md", b"mine, today\n");
    nodes[1].put("Private/Other.md", b"new\n");
    nodes[1].put("Plan.md", b"two\n");
    sync(&mut nodes);
    assert_eq!(nodes[0].get("Plan.md").unwrap(), b"two\n");
    assert_eq!(nodes[0].get("Private/Diary.md").unwrap(), b"mine, today\n");
    assert_eq!(nodes[1].get("Private/Diary.md").unwrap(), b"mine\n");
    assert_eq!(nodes[0].get("Private/Other.md"), None);

    // Synced again: what each device did meanwhile is taken from there.
    nodes[1].put(".frostflake/sync.json", b"{}");
    sync(&mut nodes);
    for node in &nodes {
        assert_eq!(node.get("Private/Diary.md").unwrap(), b"mine, today\n");
        assert_eq!(node.get("Private/Other.md").unwrap(), b"new\n");
    }
}

/// To free space, say: what a device does with files it keeps out of sync is
/// its own matter, also once they sync again.
#[test]
fn a_file_deleted_while_it_did_not_sync_comes_back_and_stays_elsewhere() {
    let mut nodes = two_nodes();
    nodes[0].put("Private/Diary.md", b"mine\n");
    nodes[0].put("Private/Kept.md", b"kept\n");
    sync(&mut nodes);
    nodes[1].put(".frostflake/sync.json", br#"{"exclude":["Private/"]}"#);
    sync(&mut nodes);
    fs::remove_file(nodes[1].path("Private/Diary.md")).unwrap();
    sync(&mut nodes);
    // Saved and read again in between, as after a restart.
    nodes[1].applied = Applied::from_bytes(&nodes[1].applied.to_bytes()).unwrap();
    nodes[1].put(".frostflake/sync.json", b"{}");
    sync(&mut nodes);
    for node in &nodes {
        assert_eq!(node.get("Private/Diary.md").unwrap(), b"mine\n");
        assert_eq!(node.get("Private/Kept.md").unwrap(), b"kept\n");
    }

    // Deleted while it syncs, it is deleted.
    fs::remove_file(nodes[1].path("Private/Kept.md")).unwrap();
    sync(&mut nodes);
    assert_eq!(nodes[0].get("Private/Kept.md"), None);
}

#[test]
fn a_removed_device_keeps_its_folder_as_it_is() {
    let mut nodes = two_nodes();
    nodes[0].put("Plan.md", b"one\n");
    nodes[0].put("Old.md", b"old\n");
    sync(&mut nodes);
    let removed = nodes[1].device.member_key();
    nodes[0].device.remove_each(&[removed]).unwrap();

    // Before it hears of the removal: an edit, a new note and a deletion.
    nodes[1].put("Plan.md", b"two\n");
    nodes[1].put("Late.md", b"late\n");
    fs::remove_file(nodes[1].path("Old.md")).unwrap();
    nodes[1].reconcile();
    let mine = tree(nodes[1].folder.path());
    let theirs = tree(nodes[0].folder.path());
    let meet = |nodes: &mut [Node; 2]| {
        let [a, b] = nodes;
        let _ = connect(&mut a.device, &mut b.device, None);
        // As after every session, also one that failed.
        a.device.refresh_cutoffs();
        b.device.refresh_cutoffs();
        nodes[0].reconcile();
        nodes[1].reconcile();
    };
    meet(&mut nodes);
    assert!(!nodes[1].device.roster.is_member(&removed), "it knows");
    assert_eq!(tree(nodes[1].folder.path()), mine);

    // And after it.
    nodes[1].put("Later.md", b"later\n");
    nodes[1].put("Plan.md", b"three\n");
    let mine = tree(nodes[1].folder.path());
    meet(&mut nodes);
    meet(&mut nodes);
    assert_eq!(tree(nodes[1].folder.path()), mine);
    assert_eq!(tree(nodes[0].folder.path()), theirs);

    // Joined again, with the same folder: all of it is shared.
    let mut again = Device::joining(nodes[0].device.roster.create_op().clone()).unwrap();
    nodes[0]
        .device
        .approve(again.member_key(), "Laptop")
        .unwrap();
    connect(&mut nodes[0].device, &mut again, None).unwrap();
    nodes[1].device = again;
    nodes[1].applied = Applied::default();
    sync(&mut nodes);
    assert_eq!(nodes[0].get("Late.md").unwrap(), b"late\n");
    assert_eq!(nodes[0].get("Later.md").unwrap(), b"later\n");
    assert_eq!(tree(nodes[0].folder.path()), tree(nodes[1].folder.path()));
}
