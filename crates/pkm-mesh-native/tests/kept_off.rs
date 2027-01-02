//! What is not wanted on one device leaves its folder and stays on all the
//! others, and a rule may look into a note: two devices with a synthetic vault
//! folder on disk. The worst that may happen is a file too many somewhere;
//! a file gone from a device that wants it is a failure of everything here.

use std::{collections::BTreeMap, fs, path::PathBuf};

use pkm_mesh::{
    Device, RecoveryKit, connect,
    disk::{Applied, Disk, View, reconcile},
};
use pkm_mesh_native::VaultDisk;
use pkm_vault_fs::{Vault, VaultError};

const DEVICE: &str = ".frostflake/this-device.json";
const SHARED: &str = ".frostflake/sync.json";

struct Node {
    device: Device,
    folder: tempfile::TempDir,
    applied: Applied,
}

impl Node {
    /// One pass of an app that has just started.
    fn reconcile(&mut self) {
        let vault = Vault::open(self.folder.path()).unwrap();
        self.pass(&vault);
    }
    fn pass(&mut self, vault: &Vault) {
        let (device, applied) = (&mut self.device, &mut self.applied);
        reconcile(device, applied, &VaultDisk(vault), &mut |_| Ok(())).unwrap();
    }
    /// One that is cut off before what the folder agrees with was saved.
    fn cut_off(&mut self) {
        let saved = self.applied.to_bytes();
        self.reconcile();
        self.applied = Applied::from_bytes(&saved).unwrap();
    }
    fn path(&self, path: &str) -> PathBuf {
        self.folder.path().join(path)
    }
    fn put(&self, path: &str, text: &str) {
        let full = self.path(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(full, text).unwrap();
    }
    fn get(&self, path: &str) -> Option<String> {
        fs::read_to_string(self.path(path)).ok()
    }
    fn hide(&self, patterns: &[&str]) {
        self.put(DEVICE, &serde_json::json!({ "hide": patterns }).to_string());
    }
    /// The user's own files.
    fn files(&self) -> BTreeMap<String, String> {
        let mut out = BTreeMap::new();
        let mut folders = vec![self.folder.path().to_path_buf()];
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                let name = path.strip_prefix(self.folder.path()).unwrap();
                let name = name.to_str().unwrap().replace('\\', "/");
                if name == ".frostflake" {
                    continue;
                }
                if path.is_dir() {
                    folders.push(path);
                } else {
                    out.insert(name, fs::read_to_string(&path).unwrap());
                }
            }
        }
        out
    }
}

/// Home, where everything is, and work.
fn home_and_work() -> [Node; 2] {
    let root = RecoveryKit::generate().root_key("pass");
    let mut first = Device::first(&root, "Home");
    let mut second = Device::joining(first.roster.create_op().clone()).unwrap();
    first.approve(second.member_key(), "Work").unwrap();
    connect(&mut first, &mut second, None).unwrap();
    [first, second].map(|device| Node {
        device,
        folder: tempfile::tempdir().unwrap(),
        applied: Applied::default(),
    })
}

fn meet([a, b]: &mut [Node; 2]) {
    let (one, two) = (a.applied.meets(), b.applied.meets());
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.applied.met(one);
    b.applied.met(two);
}

fn sync(nodes: &mut [Node; 2]) {
    for _ in 0..3 {
        nodes[0].reconcile();
        nodes[1].reconcile();
        meet(nodes);
        nodes[0].reconcile();
        nodes[1].reconcile();
    }
}

fn paths(node: &Node) -> Vec<String> {
    node.files().into_keys().collect()
}

#[test]
fn a_folder_that_is_not_wanted_here_goes_here_and_nowhere_else() {
    let mut nodes = home_and_work();
    nodes[0].put("Medical/Teeth.md", "one\n");
    nodes[0].put("Medical/Scans/x.png", "picture");
    nodes[0].put("Plan.md", "plan\n");
    sync(&mut nodes);
    assert_eq!(nodes[0].files(), nodes[1].files());

    nodes[1].hide(&["Medical/"]);
    sync(&mut nodes);
    assert_eq!(paths(&nodes[1]), ["Plan.md"]);
    assert!(
        !nodes[1].path("Medical").exists(),
        "no empty folder is left"
    );
    assert_eq!(nodes[0].files().len(), 3);
    assert_eq!(nodes[0].get(DEVICE), None, "the rule is this device's own");

    // What the others write there later does not come, and is not lost.
    nodes[0].put("Medical/Teeth.md", "one\ntwo\n");
    nodes[0].put("Medical/New.md", "new\n");
    sync(&mut nodes);
    assert_eq!(paths(&nodes[1]), ["Plan.md"]);

    // Wanted again, all of it is back as it is by now.
    nodes[1].hide(&[]);
    sync(&mut nodes);
    assert_eq!(nodes[0].files(), nodes[1].files());
    assert_eq!(
        nodes[1].get("Medical/Teeth.md").as_deref(),
        Some("one\ntwo\n")
    );
}

#[test]
fn a_tag_or_a_property_takes_a_note_off_this_device_and_gives_it_back() {
    let mut nodes = home_and_work();
    nodes[0].put("A.md", "---\ntags: [medical/teeth]\n---\ntext\n");
    nodes[0].put("B.md", "---\nstatus: private\n---\n");
    nodes[0].put("C.md", "nothing\n");
    nodes[0].put("Map.canvas", "{}");
    nodes[0].put(".Map.canvas.properties.md", "---\ntags: medical\n---\n");
    sync(&mut nodes);
    nodes[1].hide(&["#medical", "status: private"]);
    sync(&mut nodes);
    assert_eq!(paths(&nodes[1]), ["C.md"]);
    assert_eq!(nodes[0].files().len(), 5);
    // The tag goes at home: the note is for work again. One comes: it goes.
    nodes[0].put("A.md", "text\n");
    nodes[0].put("C.md", "now #medical\n");
    sync(&mut nodes);
    assert_eq!(paths(&nodes[1]), ["A.md"]);
    assert_eq!(nodes[0].files().len(), 5);
}

#[test]
fn what_only_this_device_has_waits_until_another_one_has_it() {
    let mut nodes = home_and_work();
    nodes[1].hide(&["Medical/"]);
    sync(&mut nodes);
    nodes[1].put("Medical/Mine.md", "written at work\n");
    for _ in 0..4 {
        nodes[1].reconcile();
    }
    assert!(nodes[1].path("Medical/Mine.md").exists(), "nobody has it");
    // A session that began before it was set apart says nothing about it.
    let early = nodes[1].applied.meets();
    nodes[1].put("Medical/Mine.md", "written at work, and more\n");
    nodes[1].reconcile();
    nodes[1].applied.met(early);
    nodes[1].reconcile();
    nodes[1].reconcile();
    assert!(nodes[1].path("Medical/Mine.md").exists());
    sync(&mut nodes);
    assert!(!nodes[1].path("Medical/Mine.md").exists());
    assert_eq!(
        nodes[0].get("Medical/Mine.md").as_deref(),
        Some("written at work, and more\n")
    );
}

#[test]
fn a_pass_that_is_cut_off_deletes_nothing_elsewhere() {
    for cuts in 1..5 {
        let mut nodes = home_and_work();
        nodes[0].put("Medical/Teeth.md", "one\n");
        nodes[0].put("Medical/Eyes.md", "two\n");
        sync(&mut nodes);
        nodes[1].hide(&["Medical/"]);
        for _ in 0..cuts {
            nodes[1].cut_off();
        }
        nodes[1].reconcile();
        nodes[1].cut_off();
        // Changed its mind at the worst moment.
        nodes[1].hide(&[]);
        sync(&mut nodes);
        assert_eq!(nodes[0].files().len(), 2, "cut off {cuts} times");
        assert_eq!(nodes[0].files(), nodes[1].files());
        // And with nothing remembered at all.
        nodes[1].hide(&["Medical/"]);
        sync(&mut nodes);
        nodes[1].applied = Applied::default();
        sync(&mut nodes);
        assert_eq!(nodes[0].files().len(), 2);
        assert!(nodes[1].files().is_empty());
    }
}

#[test]
fn a_new_note_where_a_hidden_one_was_replaces_it_nowhere() {
    let mut nodes = home_and_work();
    nodes[0].put("Medical/Teeth.md", "one\n");
    nodes[0].put("Tagged.md", "years of notes #medical\n");
    sync(&mut nodes);
    nodes[1].hide(&["Medical/", "#medical"]);
    sync(&mut nodes);
    assert!(nodes[1].files().is_empty());
    // At work nobody can see that there is one already.
    nodes[1].put("Medical/Teeth.md", "a template\n");
    nodes[1].put("Tagged.md", "begun anew\n");
    sync(&mut nodes);
    for path in ["Medical/Teeth.md", "Tagged.md"] {
        // Both are kept as the two sides of a question.
        let home = &nodes[0].device.replica;
        let open = home.pending_conflict(path).expect(path);
        let sides = format!("{open:?}");
        assert!(!sides.is_empty());
        let texts: Vec<String> = home
            .note_versions(path)
            .iter()
            .filter_map(|version| home.read_note_version(path, &version.revision))
            .map(|bytes| String::from_utf8(bytes).unwrap())
            .collect();
        assert_eq!(texts.len(), 2, "{path}: {texts:?}");
    }
    // An empty one, as a browser begins it, empties nothing.
    let mut nodes = home_and_work();
    nodes[0].put("Medical/Teeth.md", "one\n");
    sync(&mut nodes);
    nodes[1].hide(&["Medical/"]);
    sync(&mut nodes);
    nodes[1].put("Medical/Teeth.md", "");
    sync(&mut nodes);
    assert!(
        nodes[0]
            .device
            .replica
            .pending_conflict("Medical/Teeth.md")
            .is_some()
            || nodes[0].get("Medical/Teeth.md").as_deref() == Some("one\n")
    );
}

#[test]
fn a_private_tag_keeps_a_note_from_leaving() {
    let mut nodes = home_and_work();
    nodes[0].put(
        SHARED,
        r##"{"exclude":["#private"],"include":["share: true"]}"##,
    );
    sync(&mut nodes);
    nodes[0].put("Diary.md", "---\ntags: private\n---\nmine\n");
    nodes[0].put("Open.md", "open\n");
    nodes[0].put("Both.md", "---\ntags: private\nshare: true\n---\n");
    sync(&mut nodes);
    assert_eq!(paths(&nodes[1]), ["Both.md", "Open.md"]);
    // One that is there already stays there, and is not deleted by the tag.
    nodes[0].put("Open.md", "open #private from now on\n");
    sync(&mut nodes);
    assert_eq!(nodes[1].get("Open.md").as_deref(), Some("open\n"));
    assert_eq!(
        nodes[0].get("Open.md").as_deref(),
        Some("open #private from now on\n")
    );
    // Without it the note syncs on from what both had.
    nodes[0].put("Open.md", "open from now on\n");
    nodes[0].put("Diary.md", "---\ntags: open\n---\nmine\n");
    sync(&mut nodes);
    assert_eq!(nodes[0].files(), nodes[1].files());
    assert_eq!(nodes[1].files().len(), 3);
}

#[test]
fn an_include_brings_back_a_file_of_a_folder_that_is_left_out() {
    let mut nodes = home_and_work();
    nodes[0].put("Work/Plan.md", "plan\n");
    nodes[0].put("Work/Notes.md", "---\nshare: true\n---\n");
    nodes[0].put("Work/Draft.md", "draft\n");
    sync(&mut nodes);
    nodes[0].put(
        SHARED,
        r#"{"exclude":["Work/"],"include":["Work/Plan.md","share: true"]}"#,
    );
    sync(&mut nodes);
    nodes[0].put("Work/Plan.md", "a new plan\n");
    nodes[0].put("Work/Notes.md", "---\nshare: true\n---\nmore\n");
    nodes[0].put("Work/Draft.md", "only here\n");
    nodes[0].put("Work/New.md", "---\nshare: true\n---\n");
    sync(&mut nodes);
    assert_eq!(
        nodes[1].get("Work/Plan.md").as_deref(),
        Some("a new plan\n")
    );
    assert!(nodes[1].get("Work/Notes.md").unwrap().ends_with("more\n"));
    assert_eq!(nodes[1].get("Work/Draft.md").as_deref(), Some("draft\n"));
    assert!(nodes[1].get("Work/New.md").is_some());
}

/// A folder whose note gets a tag right before it is listed, and loses it
/// right after: another program saves in between.
struct Flickers<'a>(VaultDisk<'a>, PathBuf);
impl Disk for Flickers<'_> {
    type Error = VaultError;
    fn list(&self) -> Result<Vec<(String, String)>, VaultError> {
        fs::write(&self.1, "text #private\n").unwrap();
        let listed = self.0.list();
        fs::write(&self.1, "text, again\n").unwrap();
        listed
    }
    fn read(&self, path: &str) -> Result<Vec<u8>, VaultError> {
        self.0.read(path)
    }
    fn write(&self, path: &str, bytes: &[u8], expected: Option<&str>) -> Result<(), VaultError> {
        self.0.write(path, bytes, expected)
    }
    fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), VaultError> {
        self.0.rename(from, to, expected)
    }
    fn delete(&self, path: &str, expected: &str) -> Result<(), VaultError> {
        self.0.delete(path, expected)
    }
    fn revision(&self, bytes: &[u8]) -> String {
        self.0.revision(bytes)
    }
    fn kept_apart<'a>(&self, paths: &[&'a str]) -> Vec<&'a str> {
        self.0.kept_apart(paths)
    }
    fn kept_apart_of(&self, view: &View) -> Vec<String> {
        self.0.kept_apart_of(view)
    }
}

#[test]
fn a_tag_that_comes_and_goes_while_it_is_looked_at_deletes_nothing() {
    let mut nodes = home_and_work();
    nodes[1].put(SHARED, r##"{"exclude":["#private"]}"##);
    nodes[1].put("A.md", "text\n");
    sync(&mut nodes);
    assert!(nodes[0].path("A.md").exists());
    let work = &mut nodes[1];
    let vault = Vault::open(work.folder.path()).unwrap();
    let disk = Flickers(VaultDisk(&vault), work.path("A.md"));
    for _ in 0..3 {
        reconcile(&mut work.device, &mut work.applied, &disk, &mut |_| Ok(())).unwrap();
        assert!(work.device.replica.view().contains_key("A.md"));
    }
    sync(&mut nodes);
    assert_eq!(nodes[0].get("A.md").as_deref(), Some("text, again\n"));
    assert_eq!(nodes[0].files(), nodes[1].files());
}

#[test]
fn a_disk_that_kept_nothing_of_two_passes_deletes_nothing_elsewhere() {
    let mut nodes = home_and_work();
    nodes[0].put("Medical/Teeth.md", "one\n");
    sync(&mut nodes);
    let saved = nodes[1].applied.to_bytes();
    nodes[1].hide(&["Medical/"]);
    for _ in 0..3 {
        nodes[1].reconcile();
    }
    assert!(nodes[1].files().is_empty());
    nodes[1].applied = Applied::from_bytes(&saved).unwrap();
    sync(&mut nodes);
    assert_eq!(paths(&nodes[0]), ["Medical/Teeth.md"]);
    assert!(nodes[1].files().is_empty());
}

#[test]
fn a_new_note_after_a_pass_that_was_cut_off_replaces_nothing_either() {
    let mut nodes = home_and_work();
    nodes[0].put("Medical/Teeth.md", "one\n");
    sync(&mut nodes);
    nodes[1].hide(&["Medical/"]);
    nodes[1].reconcile();
    meet(&mut nodes);
    // It goes, and the app ends before that is saved.
    nodes[1].cut_off();
    assert!(nodes[1].files().is_empty());
    assert!(nodes[1].get(DEVICE).unwrap().contains("away"));
    nodes[1].reconcile();
    nodes[1].put("Medical/Teeth.md", "a template\n");
    sync(&mut nodes);
    let home = &nodes[0].device.replica;
    assert!(home.pending_conflict("Medical/Teeth.md").is_some());
}

#[test]
fn a_note_that_comes_back_and_was_only_begun_is_finished() {
    let mut nodes = home_and_work();
    nodes[0].put("Medical/Teeth.md", "one\n");
    sync(&mut nodes);
    nodes[1].hide(&["Medical/"]);
    sync(&mut nodes);
    nodes[1].hide(&[]);
    // As a browser leaves it when its tab closes while it writes.
    nodes[1].put("Medical/Teeth.md", "");
    sync(&mut nodes);
    for node in &nodes {
        assert_eq!(node.get("Medical/Teeth.md").as_deref(), Some("one\n"));
        let replica = &node.device.replica;
        assert!(replica.pending_conflict("Medical/Teeth.md").is_none());
    }
}

#[test]
fn a_damaged_file_of_this_device_does_not_pass_for_nothing_hidden() {
    let nodes = home_and_work();
    let vault = Vault::open(nodes[1].folder.path()).unwrap();
    assert_eq!(vault.sync_took_away(), Ok(false));
    nodes[1].put(DEVICE, r##"{"hide":["#x"],"away":tr"##);
    assert!(vault.sync_took_away().is_err());
}

#[test]
fn the_older_sync_brings_everything_back_and_forgets_the_rule() {
    let nodes = home_and_work();
    let vault = Vault::open(nodes[0].folder.path()).unwrap();
    vault.sync_mark_away(false).unwrap();
    assert!(!vault.sync_hides_any());
    nodes[0].put(DEVICE, r##"{"hide":["#x"],"away":true,"later":1}"##);
    assert!(vault.sync_hides_any());
    vault.sync_mark_away(false).unwrap();
    assert!(!vault.sync_hides_any());
    assert!(nodes[0].get(DEVICE).unwrap().contains("later"));
}

/// A small generator, so that a failure can be run again.
struct Dice(u64);
impl Dice {
    fn roll(&mut self, sides: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % sides
    }
}

#[test]
fn whatever_is_ruled_written_and_cut_off_no_note_is_lost() {
    const RULES: [&[&str]; 5] = [
        &[],
        &["Medical/"],
        &["#x"],
        &["Medical/", "s: p"],
        &["*.md"],
    ];
    let out = [
        "{}",
        r##"{"exclude":["#x"]}"##,
        r#"{"exclude":["Medical/"],"include":["s: p"]}"#,
    ];
    for seed in 1..=60_u64 {
        let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let mut nodes = home_and_work();
        let mut made: Vec<(String, String)> = Vec::new();
        let mut clashes: Vec<String> = Vec::new();
        for step in 0..40 {
            let at = dice.roll(2) as usize;
            match dice.roll(13) {
                // Another note where one may be hidden.
                12 if !made.is_empty() => {
                    let (path, _) = made[dice.roll(made.len() as u64) as usize].clone();
                    if !nodes[1].path(&path).exists() && !clashes.contains(&path) {
                        nodes[1].put(&path, &format!("another, {step}\n"));
                        clashes.push(path);
                    }
                }
                0..=2 => {
                    let folder = ["", "Medical/", "Work/"][dice.roll(3) as usize];
                    let path = format!("{folder}N{step}.md");
                    let id = format!("note-{seed}-{step}");
                    nodes[at].put(&path, &format!("{id}\n"));
                    made.push((path, id));
                }
                3..=5 if !made.is_empty() => {
                    let (path, id) = &made[dice.roll(made.len() as u64) as usize];
                    if nodes[at].path(path).exists() {
                        let more = ["", "#x\n", "---\n"][dice.roll(3) as usize];
                        let text = match more {
                            "---\n" => format!("---\ns: p\n---\n{id}\n{step}\n"),
                            more => format!("{id}\n{more}{step}\n"),
                        };
                        nodes[at].put(path, &text);
                    }
                }
                6 => {
                    let rules = RULES[dice.roll(5) as usize];
                    nodes[1].hide(rules);
                }
                7 => nodes[at].put(SHARED, out[dice.roll(3) as usize]),
                8 => nodes[at].cut_off(),
                9 => meet(&mut nodes),
                _ => nodes[at].reconcile(),
            }
        }
        // Every rule goes, and everything there ever was is everywhere.
        nodes[1].hide(&[]);
        for _ in 0..3 {
            nodes[0].put(SHARED, "{}");
            nodes[1].put(SHARED, "{}");
            sync(&mut nodes);
        }
        for node in &nodes {
            let files = node.files();
            for (path, id) in &made {
                if clashes.contains(path) {
                    // Nowhere replaced: the first one is shown, or kept as a
                    // side of a question or as a version.
                    let replica = &node.device.replica;
                    let mut versions = replica.note_versions(path).into_iter();
                    assert!(
                        versions.any(|version| replica
                            .read_note_version(path, &version.revision)
                            .is_some_and(|bytes| String::from_utf8_lossy(&bytes).contains(id))),
                        "seed {seed}: {path} lost its first text"
                    );
                    continue;
                }
                let text = files.get(path);
                assert!(
                    text.is_some_and(|text| text.contains(id)),
                    "seed {seed}: {path} is {text:?}, all: {:?}",
                    files.keys()
                );
            }
        }
    }
}
