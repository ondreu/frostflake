//! Objects changed on two real devices at once: the dates of an object, and
//! bulk changes against an edit made on the other device meanwhile.

use std::{
    collections::BTreeMap,
    fs,
    path::Path,
    sync::Arc,
    thread,
    time::{Duration, Instant},
};

use pkm_mesh::{RecoveryKit, connect};
use pkm_mesh_native::{
    service::{LanSettings, MeshService},
    state::MeshState,
};
use pkm_vault_fs::{BulkChange, BulkPlan, Vault};
use tempfile::TempDir;

struct Pair {
    dirs: [TempDir; 6],
    services: [Arc<MeshService>; 2],
}

fn settings(peers: Vec<String>) -> LanSettings {
    LanSettings {
        listen: "127.0.0.1:0".into(),
        peers,
        discover: None,
        announce: None,
        interval: 3600,
    }
}

impl Pair {
    fn new(files: &[(&str, &str)]) -> Self {
        let dirs: [TempDir; 6] = std::array::from_fn(|_| tempfile::tempdir().unwrap());
        let root = RecoveryKit::generate().root_key("pass");
        let mut a = MeshState::create_first(dirs[0].path(), &root, "Laptop").unwrap();
        let mut b =
            MeshState::create_joining(dirs[1].path(), a.device.roster.create_op().clone()).unwrap();
        a.device.approve(b.device.member_key(), "Phone").unwrap();
        connect(&mut a.device, &mut b.device, None).unwrap();
        a.flush().unwrap();
        b.flush().unwrap();
        for (path, text) in files {
            let path = dirs[2].path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        let start = |state, vault: &Path, peers| {
            MeshService::start(
                state,
                Vault::open(vault).unwrap(),
                settings(peers),
                Box::new(|_| {}),
            )
            .unwrap()
        };
        let a = start(a, dirs[2].path(), Vec::new());
        let b = start(b, dirs[3].path(), vec![a.listening().to_string()]);
        let pair = Self {
            dirs,
            services: [a, b],
        };
        pair.settle();
        pair
    }

    /// The notebook of one device, as its app opens it.
    fn app(&self, device: usize) -> Vault {
        Vault::open_with_batch_state(self.dirs[2 + device].path(), self.dirs[4 + device].path())
            .unwrap()
    }

    fn files(&self, device: usize) -> BTreeMap<String, String> {
        fn walk(root: &Path, dir: &Path, found: &mut BTreeMap<String, String>) {
            for entry in fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(root, &path, found);
                } else {
                    let name = path.strip_prefix(root).unwrap().to_str().unwrap();
                    found.insert(
                        name.replace('\\', "/"),
                        String::from_utf8_lossy(&fs::read(&path).unwrap()).into(),
                    );
                }
            }
        }
        let root = self.dirs[2 + device].path();
        let mut found = BTreeMap::new();
        walk(root, root, &mut found);
        // Each device keeps its own trash records and app state.
        found.retain(|path, _| !path.starts_with('.') || path.starts_with(".trash/"));
        found
    }

    /// Syncs until both devices hold the same notes.
    fn settle(&self) {
        let started = Instant::now();
        let mut quiet = 0;
        while quiet < 3 {
            for service in &self.services {
                service.round();
            }
            thread::sleep(Duration::from_millis(150));
            quiet = if self.files(0) == self.files(1) {
                quiet + 1
            } else {
                0
            };
            assert!(
                started.elapsed().as_secs() < 40,
                "{:#?}\n{:#?}",
                self.files(0),
                self.files(1)
            );
        }
    }

    fn copies(&self) -> usize {
        self.services
            .iter()
            .map(|service| service.status().recent_conflict_copies().count())
            .sum()
    }
}

/// Types text into a note, as the editor saves it.
fn edit(vault: &Vault, path: &str, old: &str, new: &str) {
    let note = vault.read_note(path).unwrap();
    let start = note.source().find(old).unwrap();
    vault
        .edit_note(path, note.revision(), start..start + old.len(), new)
        .unwrap();
}

fn apply(vault: &Vault, change: &BulkChange) -> BulkPlan {
    let plan = vault.preview_bulk_change(change).unwrap();
    vault.apply_bulk_change(change, &plan.id).unwrap();
    plan
}

fn updated(text: &str) -> String {
    let lines: Vec<_> = text
        .lines()
        .filter_map(|line| line.strip_prefix("updated: "))
        .collect();
    assert_eq!(lines.len(), 1, "{text}");
    // A date and time with its offset, as every device writes it.
    assert!(
        lines[0].len() == 25 && lines[0].starts_with("20") || lines[0] == "2020-01-01",
        "{text}"
    );
    lines[0].into()
}

const TYPE: &str = "---\ntype: Book\nauthor: \"\"\ncreated:\nupdated:\nfrostflake:\n  plural: Books\n  auto: {created: true, updated: true}\n---\n# {{title}}\n";
const PAPER: &str = "---\ntype: Paper\nwriter: \"\"\nfrostflake:\n  plural: Papers\n---\n";

fn notebook() -> Vec<(&'static str, &'static str)> {
    vec![
        (
            ".frostflake/notebook.json",
            pkm_objects::notebook::OBJECT_NOTEBOOK_MARKER,
        ),
        ("Templates/Book.md", TYPE),
        ("Templates/Paper.md", PAPER),
        (
            "Books/Dune.md",
            "---\ntype: Book\nauthor: Herbert\ncreated: 1965-08-01\nupdated: 2020-01-01\n---\nFirst line.\n\nMiddle line.\n\nLast line.\n",
        ),
        (
            "Books/Second.md",
            "---\ntype: Book\nauthor: Herbert\ncreated: 1965-08-01\n---\nSecond text.\n\nIts end.\n",
        ),
        (
            "Papers/P.md",
            "---\ntype: Paper\nwriter: Ada\n---\nPaper text.\n\nIts end.\n",
        ),
        ("Index.md", "[[Second]]\n"),
    ]
}

#[test]
fn both_devices_edit_an_object_and_the_later_time_stays() {
    let pair = Pair::new(&notebook());
    let (laptop, phone) = (pair.app(0), pair.app(1));
    edit(&laptop, "Books/Dune.md", "First line.", "First line!");
    thread::sleep(Duration::from_millis(1_100));
    edit(&phone, "Books/Dune.md", "Last line.", "Last line?");
    let times = [0, 1].map(|device| updated(&pair.files(device)["Books/Dune.md"]));
    assert!(times[0] < times[1], "{times:?}");
    pair.settle();
    let text = &pair.files(0)["Books/Dune.md"];
    assert_eq!(&updated(text), &times[1]);
    assert!(text.contains("created: 1965-08-01\n"), "{text}");
    assert!(
        text.ends_with("First line!\n\nMiddle line.\n\nLast line?\n"),
        "{text}"
    );
    assert_eq!(pair.copies(), 0);
    assert!(!pair.files(0).keys().any(|path| path.contains("conflict")));
}

/// The mesh pairs a move with an edit elsewhere only when the moved file kept
/// its bytes. An object that changed type did not, so the edited one stays
/// beside it: nothing is lost and nothing is asked.
#[test]
fn an_edit_made_meanwhile_survives_a_merge_of_types() {
    let pair = Pair::new(&notebook());
    apply(
        &pair.app(0),
        &BulkChange::MergeTypes {
            from: "Paper".into(),
            into: "Book".into(),
            mapping: BTreeMap::from([("writer".into(), "author".into())]),
            add: Vec::new(),
        },
    );
    edit(&pair.app(1), "Papers/P.md", "Its end.", "Its new end.");
    pair.settle();
    let files = pair.files(1);
    let moved = &files["Books/P.md"];
    assert!(
        moved.starts_with("---\ntype: Book\nauthor: Ada\n") && moved.ends_with("Its end.\n"),
        "{moved}"
    );
    assert_eq!(
        files["Papers/P.md"],
        "---\ntype: Paper\nwriter: Ada\n---\nPaper text.\n\nIts new end.\n"
    );
    assert_eq!(pair.copies(), 0);
}

#[test]
fn an_edit_made_meanwhile_survives_a_merge_of_objects() {
    let pair = Pair::new(&notebook());
    let laptop = pair.app(0);
    apply(
        &laptop,
        &BulkChange::MergeObjects {
            keep: "Books/Dune.md".into(),
            other: "Books/Second.md".into(),
            choices: BTreeMap::new(),
        },
    );
    let phone = pair.app(1);
    edit(
        &phone,
        "Books/Second.md",
        "Its end.",
        "Written on the phone.",
    );
    edit(&phone, "Books/Dune.md", "First line.", "First line, phone.");
    pair.settle();
    let files = pair.files(0);
    let kept = &files["Books/Dune.md"];
    assert!(
        kept.contains("First line, phone.") && kept.contains("Second text."),
        "{files:#?}"
    );
    assert_ne!(updated(kept), "2020-01-01");
    assert_eq!(pair.copies(), 0);
    assert_eq!(files["Index.md"], "[[Dune]]\n");
    // What was written into the second object meanwhile is still somewhere.
    assert!(
        files
            .values()
            .any(|text| text.contains("Written on the phone.")),
        "{files:#?}"
    );
}
