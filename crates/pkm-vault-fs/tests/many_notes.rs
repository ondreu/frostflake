//! One change to many notes on a synthetic vault: every note is saved as a
//! single write saves it, what cannot be saved is told by itself, and an
//! interruption leaves each note old or new with its old text kept.

use std::{
    fs, io,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
};

use pkm_vault_fs::{
    AuditPhase, AuditRecord, AuditSink, ChangedNote, PropertyChange, Vault, VaultError,
};
use serde_json::json;

const NOTES: usize = 600;

fn note(at: usize) -> String {
    // Windows line ends, no last line end and equal texts are all there.
    match at % 4 {
        0 => format!("---\nstatus: Idea\nsize: {at}\n---\n# Note {at}\n\nText.\n"),
        1 => format!("---\r\nstatus: Idea\r\nsize: {at}\r\n---\r\n# Příliš {at}\r\n"),
        2 => format!("# Note {at} without properties"),
        _ => "---\nstatus: Idea\nsize: 1\n---\nThe same text.\n".to_owned(),
    }
}

fn path(at: usize) -> String {
    format!("Folder {}/Note {at:04}.md", at % 7)
}

struct Fixture {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        for at in 0..NOTES {
            let file = root.path().join(path(at));
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, note(at)).unwrap();
        }
        Self {
            root,
            state: tempfile::tempdir().unwrap(),
        }
    }

    fn vault(&self) -> Vault {
        open(self.root.path(), self.state.path())
    }

    fn text(&self, path: &str) -> String {
        fs::read_to_string(self.root.path().join(path)).unwrap()
    }

    fn all(&self) -> Vec<String> {
        (0..NOTES).map(|at| self.text(&path(at))).collect()
    }

    /// Everything in the vault that is not a note as it was made.
    fn others(&self) -> Vec<PathBuf> {
        fn walk(folder: &Path, found: &mut Vec<PathBuf>) {
            for entry in fs::read_dir(folder).unwrap().flatten() {
                if entry.file_type().unwrap().is_dir() {
                    walk(&entry.path(), found);
                } else {
                    found.push(entry.path());
                }
            }
        }
        let mut found = Vec::new();
        walk(self.root.path(), &mut found);
        found.retain(|file| {
            let name = file.file_name().unwrap().to_string_lossy();
            !(name.starts_with("Note ") && name.ends_with(".md"))
        });
        found
    }
}

fn open(root: &Path, state: &Path) -> Vault {
    let mut vault = Vault::open(root).unwrap();
    vault.set_snapshot_root(state.join("versions")).unwrap();
    vault
}

fn sized() -> Vec<PropertyChange> {
    (0..NOTES)
        .map(|at| PropertyChange {
            path: path(at),
            edit: json!({ "set": { "size": 4242 } }),
        })
        .collect()
}

fn steps(done: Vec<Result<Option<ChangedNote>, VaultError>>) -> Vec<ChangedNote> {
    done.into_iter()
        .map(|done| done.unwrap().unwrap())
        .collect()
}

fn kept(state: &Path, path: &str) -> Vec<String> {
    let store = pkm_vault_fs::snapshots::SnapshotStore::open(state.join("versions")).unwrap();
    store
        .list(path)
        .unwrap()
        .iter()
        .map(|row| String::from_utf8(store.bytes(row).unwrap()).unwrap())
        .collect()
}

#[test]
fn many_notes_change_as_one_by_one_and_undo_gives_the_exact_bytes_back() {
    let (together, alone) = (Fixture::new(), Fixture::new());
    let before = together.all();
    let vault = together.vault();
    let done = steps(vault.change_properties(&sized()));

    let single = alone.vault();
    for change in sized() {
        let current = single.read_note(&change.path).unwrap();
        let (range, text) = pkm_retrieval::metadata::property_edit(
            current.source(),
            &change.edit.to_string(),
            None,
        )
        .unwrap()
        .unwrap();
        single
            .edit_note(&change.path, current.revision(), range, &text)
            .unwrap();
    }
    assert_eq!(together.all(), alone.all());
    assert!(together.others().is_empty(), "{:?}", together.others());
    assert_eq!(done.len(), NOTES);
    for (at, done) in done.iter().enumerate() {
        assert_eq!(done.path, path(at));
        assert_eq!(kept(together.state.path(), &path(at)), [note(at)]);
    }
    // A second time there is nothing to change, and nothing is written.
    assert!(
        vault
            .change_properties(&sized())
            .iter()
            .all(|done| matches!(done, Ok(None)))
    );

    let back = steps(vault.undo_changes(&done));
    assert_eq!(together.all(), before);
    // Undoing the undo is the change again.
    steps(vault.undo_changes(&back));
    assert_eq!(together.all(), alone.all());
}

#[test]
fn a_file_named_twice_gets_both_changes() {
    let fixture = Fixture::new();
    let vault = fixture.vault();
    let change = |edit| PropertyChange {
        path: path(0),
        edit,
    };
    let mut done = steps(vault.change_properties(&[
        change(json!({ "set": { "size": 1 } })),
        change(json!({ "remove": ["status"] })),
    ]));
    assert_eq!(
        fixture.text(&path(0)),
        "---\nsize: 1\n---\n# Note 0\n\nText.\n"
    );
    done.reverse();
    steps(vault.undo_changes(&done));
    assert_eq!(fixture.text(&path(0)), note(0));
}

#[test]
fn a_note_that_cannot_be_saved_is_named_and_the_others_are_saved() {
    let fixture = Fixture::new();
    let vault = fixture.vault();
    let locked = fixture.root.path().join(path(40));
    let writable = fs::metadata(&locked).unwrap().permissions();
    let mut permissions = writable.clone();
    permissions.set_readonly(true);
    fs::set_permissions(&locked, permissions).unwrap();
    fs::remove_file(fixture.root.path().join(path(41))).unwrap();
    fs::write(
        fixture.root.path().join(path(42)),
        "---\nsize: 1\nsize: 2\n---\n",
    )
    .unwrap();
    let mut changes = sized();
    changes[43].path = "../outside.md".into();

    let done = vault.change_properties(&changes);
    let codes: Vec<(usize, &str)> = done
        .iter()
        .enumerate()
        .filter_map(|(at, done)| Some((at, done.as_ref().err()?.code())))
        .collect();
    assert_eq!(
        codes.iter().map(|(at, _)| *at).collect::<Vec<_>>(),
        [40, 41, 42, 43]
    );
    assert_eq!(codes[2].1, "invalid_frontmatter");
    assert_eq!(fixture.text(&path(40)), note(40));
    let done: Vec<ChangedNote> = done.into_iter().flatten().flatten().collect();
    assert_eq!(done.len(), NOTES - 4);
    for step in &done {
        assert!(fixture.text(&step.path).contains("size: 4242"));
    }

    // What was done can be undone, and one that changed since stays.
    fs::write(fixture.root.path().join(path(8)), "Someone else.\n").unwrap();
    let undone = vault.undo_changes(&done);
    for (step, undone) in done.iter().zip(&undone) {
        let changed = step.path == path(8);
        assert_eq!(undone.is_err(), changed, "{}", step.path);
        assert_eq!(fixture.text(&step.path) == "Someone else.\n", changed);
    }
    assert_eq!(fixture.text(&path(12)), note(12));
    fs::set_permissions(&locked, writable).unwrap();
}

#[test]
fn nothing_is_written_when_the_old_text_cannot_be_kept() {
    let fixture = Fixture::new();
    let before = fixture.all();
    let vault = fixture.vault();
    let blobs = fixture.state.path().join("versions/blobs");
    fs::remove_dir_all(&blobs).unwrap();
    fs::write(&blobs, "a file in its place").unwrap();
    assert!(vault.change_properties(&sized()).iter().all(Result::is_err));
    let paths: Vec<String> = (0..NOTES).map(path).collect();
    assert!(vault.trash_many(&paths).iter().all(Result::is_err));
    assert_eq!(fixture.all(), before);
    let others: Vec<PathBuf> = fixture.others();
    assert!(others.is_empty(), "{others:?}");
}

/// Changes a note between the moment a batch has read it and its write.
struct Elsewhere {
    file: PathBuf,
    times: usize,
    seen: AtomicUsize,
    records: Mutex<Vec<AuditRecord>>,
}

impl AuditSink for Elsewhere {
    fn append(&self, record: &AuditRecord) -> io::Result<()> {
        self.append_all(std::slice::from_ref(record))
    }

    fn append_all(&self, records: &[AuditRecord]) -> io::Result<()> {
        let intent = records[0].phase == AuditPhase::Intent;
        if intent
            && records
                .iter()
                .any(|record| self.file.ends_with(&record.path))
            && self.seen.fetch_add(1, Ordering::Relaxed) < self.times
        {
            let text = fs::read_to_string(&self.file)?;
            fs::write(&self.file, format!("{text}\nWritten elsewhere."))?;
        }
        self.records.lock().unwrap().extend_from_slice(records);
        Ok(())
    }
}

fn elsewhere(fixture: &Fixture, at: usize, times: usize) -> (Vault, Arc<Elsewhere>) {
    let sink = Arc::new(Elsewhere {
        file: fixture.root.path().join(path(at)),
        times,
        seen: AtomicUsize::new(0),
        records: Mutex::default(),
    });
    let mut vault = fixture.vault();
    vault.set_audit(sink.clone(), "test", "vault");
    (vault, sink)
}

#[test]
fn a_note_edited_elsewhere_during_the_change_keeps_that_edit() {
    let fixture = Fixture::new();
    let (vault, sink) = elsewhere(&fixture, 100, 1);
    let done = steps(vault.change_properties(&sized()));
    let text = fixture.text(&path(100));
    assert!(text.contains("size: 4242") && text.ends_with("Written elsewhere."));
    // Its undo takes back the property alone.
    steps(vault.undo_changes(&done));
    assert_eq!(
        fixture.text(&path(100)),
        format!("{}\nWritten elsewhere.", note(100))
    );
    let records = sink.records.lock().unwrap();
    let count = |phase, outcome: Option<&str>| {
        records
            .iter()
            .filter(|record| record.phase == phase && record.outcome.as_deref() == outcome)
            .count()
    };
    assert_eq!(count(AuditPhase::Intent, None), 2 * NOTES + 1);
    assert_eq!(count(AuditPhase::Result, Some("applied")), 2 * NOTES);
    assert_eq!(count(AuditPhase::Result, Some("failed")), 1);
}

#[test]
fn a_note_edited_elsewhere_all_the_time_is_named_and_never_written_over() {
    let fixture = Fixture::new();
    let (vault, _) = elsewhere(&fixture, 100, usize::MAX);
    let done = vault.change_properties(&sized());
    for (at, done) in done.iter().enumerate() {
        match done {
            Err(error) => assert_eq!((at, error.code()), (100, "conflict")),
            Ok(done) => assert!(done.is_some()),
        }
    }
    assert_eq!(
        fixture.text(&path(100)),
        format!("{}{}", note(100), "\nWritten elsewhere.".repeat(3))
    );

    // Undo and the Trash do not try again: it is another note now.
    let fixture = Fixture::new();
    let done = steps(fixture.vault().change_properties(&sized()));
    let (vault, _) = elsewhere(&fixture, 100, 1);
    let undone = vault.undo_changes(&done);
    assert_eq!(undone.iter().filter(|done| done.is_err()).count(), 1);
    assert!(fixture.text(&path(100)).contains("size: 4242"));
    let (vault, _) = elsewhere(&fixture, 101, 1);
    let paths: Vec<String> = (0..NOTES).map(path).collect();
    let trashed = vault.trash_many(&paths);
    let failed: Vec<_> = trashed
        .iter()
        .filter_map(|done| done.as_ref().err())
        .collect();
    assert_eq!(failed.len(), 1, "{failed:?}");
    assert!(fixture.text(&path(101)).ends_with("Written elsewhere."));
}

#[test]
fn many_notes_go_to_the_trash_and_come_back() {
    let fixture = Fixture::new();
    let before = fixture.all();
    let vault = fixture.vault();
    // The names that are taken there, in any case, are kept.
    let taken = fixture.root.path().join(".trash/folder 0/note 0000.md");
    fs::create_dir_all(taken.parent().unwrap()).unwrap();
    fs::write(&taken, "Older.\n").unwrap();
    let pinned = vault.pin_note(&path(5), None, None, None).unwrap();
    vault
        .pin_note(&path(6), None, Some(&pinned.revision), None)
        .unwrap();
    let mut paths: Vec<String> = (0..NOTES).map(path).collect();
    paths.remove(6);
    paths.push("Folder 0/Missing.md".into());

    let trashed = vault.trash_many(&paths);
    let gone: Vec<String> = trashed.into_iter().flatten().collect();
    assert_eq!(gone.len(), NOTES - 1);
    assert_eq!(gone[0], ".trash/Folder 0/Note 0000 (2).md");
    assert_eq!(gone[1], ".trash/Folder 1/Note 0001.md");
    assert_eq!(fs::read_to_string(&taken).unwrap(), "Older.\n");
    for (at, trash_path) in paths.iter().zip(&gone) {
        assert!(!fixture.root.path().join(at).exists());
        let store =
            pkm_vault_fs::snapshots::SnapshotStore::open(fixture.state.path().join("versions"))
                .unwrap();
        assert!(store.list(at).unwrap()[0].deleted, "{trash_path}");
    }
    let pinned = vault.list_pinned().unwrap().pinned;
    assert_eq!(
        pinned.iter().map(|pin| &pin.path).collect::<Vec<_>>(),
        [&path(6)]
    );

    // One place was taken in the meantime, one file is gone for good.
    fs::write(fixture.root.path().join(path(1)), "New.\n").unwrap();
    fs::remove_file(fixture.root.path().join(&gone[2])).unwrap();
    let back = vault.restore_many(&gone);
    assert!(back[2].is_err());
    let at_one = back[1].as_ref().unwrap();
    assert_eq!(
        (at_one.path.as_str(), at_one.taken),
        ("Folder 1/Note 0001 (2).md", true)
    );
    assert_eq!(fixture.text(&at_one.path), before[1]);
    assert_eq!(fixture.text(&path(1)), "New.\n");
    for at in (0..NOTES).filter(|at| ![1, 2].contains(at)) {
        assert_eq!(fixture.text(&path(at)), before[at]);
    }
    assert_eq!(fs::read_to_string(&taken).unwrap(), "Older.\n");
}

const CHILD: &str = "PKM_TEST_MANY_CHILD";

/// Child of the crash tests; without its variables it does nothing.
#[test]
#[ignore]
fn child_changes_many() {
    let Some(root) = std::env::var_os(CHILD) else {
        return;
    };
    let state = std::env::var_os("PKM_TEST_MANY_STATE").unwrap();
    let vault = open(Path::new(&root), Path::new(&state));
    if std::env::var_os("PKM_TEST_MANY_TRASH").is_some() {
        let paths: Vec<String> = (0..NOTES).map(path).collect();
        let done = vault.trash_many(&paths);
        eprintln!(
            "failed: {}",
            done.iter().filter(|done| done.is_err()).count()
        );
    } else {
        let done = vault.change_properties(&sized());
        eprintln!(
            "failed: {}",
            done.iter().filter(|done| done.is_err()).count()
        );
    }
}

#[cfg(debug_assertions)]
fn child(fixture: &Fixture, variables: &[(&str, &str)]) -> String {
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--ignored", "--exact", "child_changes_many", "--nocapture"])
        .env(CHILD, fixture.root.path())
        .env("PKM_TEST_MANY_STATE", fixture.state.path())
        .envs(variables.iter().copied())
        .output()
        .unwrap();
    String::from_utf8_lossy(&output.stderr).into_owned()
}

#[cfg(debug_assertions)]
#[test]
fn a_crash_leaves_every_note_old_or_new_with_the_old_text_kept() {
    for point in ["many_staged", "many_replaced"] {
        let fixture = Fixture::new();
        let said = child(&fixture, &[("PKM_TEST_CRASH_AT", point)]);
        assert!(said.contains("aborting at crash point"), "{said}");
        let vault = fixture.vault();
        let mut new = 0;
        for at in 0..NOTES {
            let text = fixture.text(&path(at));
            if text != note(at) {
                new += 1;
                assert!(text.contains("size: 4242"), "{text}");
                assert_eq!(kept(fixture.state.path(), &path(at)), [note(at)]);
            }
        }
        assert_eq!(new > 0, point == "many_replaced");
        assert!(new < NOTES);
        // The same change goes through afterwards, over what is there.
        assert!(vault.change_properties(&sized()).iter().all(Result::is_ok));
        for text in fixture.all() {
            assert!(text.contains("size: 4242"));
        }
    }
}

#[cfg(debug_assertions)]
#[test]
fn a_crash_while_notes_go_to_the_trash_loses_none_and_each_can_come_back() {
    let fixture = Fixture::new();
    let said = child(
        &fixture,
        &[
            ("PKM_TEST_CRASH_AT", "many_replaced"),
            ("PKM_TEST_MANY_TRASH", "1"),
        ],
    );
    assert!(said.contains("aborting at crash point"), "{said}");
    let vault = fixture.vault();
    let gone: Vec<String> = vault
        .list_trash()
        .unwrap()
        .into_iter()
        .map(|entry| entry.trash_path)
        .collect();
    assert!(!gone.is_empty());
    assert!(vault.restore_many(&gone).iter().all(Result::is_ok));
    for at in 0..NOTES {
        assert_eq!(fixture.text(&path(at)), note(at));
    }
}

#[cfg(debug_assertions)]
#[test]
fn nothing_is_replaced_before_its_new_text_is_on_the_disk() {
    let fixture = Fixture::new();
    let before = fixture.all();
    let said = child(&fixture, &[("PKM_TEST_FAIL_SYNC", "staged_file")]);
    assert!(said.contains(&format!("failed: {NOTES}")), "{said}");
    assert_eq!(fixture.all(), before);
    let said = child(
        &fixture,
        &[
            ("PKM_TEST_FAIL_SYNC", "staged_file"),
            ("PKM_TEST_MANY_TRASH", "1"),
        ],
    );
    assert!(said.contains(&format!("failed: {NOTES}")), "{said}");
    assert_eq!(fixture.all(), before);
    // A folder that cannot be synced afterwards is told for its notes.
    let said = child(&fixture, &[("PKM_TEST_FAIL_SYNC", "note_directory")]);
    assert!(said.contains(&format!("failed: {NOTES}")), "{said}");
}
