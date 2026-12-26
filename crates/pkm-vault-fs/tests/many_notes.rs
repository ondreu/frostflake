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
    AuditPhase, AuditRecord, AuditSink, ChangedNote, Each, PropertyChange, Vault, Written,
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

fn steps(done: Each<Option<ChangedNote>>) -> Vec<ChangedNote> {
    done.into_iter()
        .map(|done| {
            let done = done.unwrap();
            assert!(!done.unconfirmed);
            done.done.unwrap()
        })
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
            .all(|done| matches!(done, Ok(Written { done: None, .. })))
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
fn a_file_named_twice_in_other_letters_gets_both_changes_where_that_is_one_file() {
    let fixture = Fixture::new();
    let other = path(0).to_lowercase();
    if !fixture.root.path().join(&other).exists() {
        return; // Two files on this disk; `batches` is tested on its own.
    }
    let vault = fixture.vault();
    let change = |path, edit| PropertyChange { path, edit };
    steps(vault.change_properties(&[
        change(path(0), json!({ "set": { "size": 1 } })),
        change(other, json!({ "remove": ["status"] })),
    ]));
    assert_eq!(
        fixture.text(&path(0)),
        "---\nsize: 1\n---\n# Note 0\n\nText.\n"
    );
}

#[test]
fn a_second_spelling_of_a_path_is_refused_and_no_change_is_lost() {
    let fixture = Fixture::new();
    let vault = fixture.vault();
    for other in ["Folder 0//Note 0000.md", "Folder 0/./Note 0000.md"] {
        let before = fixture.text(&path(0));
        let change = |path: &str, edit| PropertyChange {
            path: path.to_owned(),
            edit,
        };
        let done = vault.change_properties(&[
            change(&path(0), json!({ "set": { "size": 1 } })),
            change(other, json!({ "remove": ["status"] })),
        ]);
        assert_eq!(done[1].as_ref().unwrap_err().code(), "invalid_note_path");
        let step = done[0].as_ref().unwrap().done.clone().unwrap();
        assert!(fixture.text(&path(0)).contains("size: 1\n"));
        steps(vault.undo_changes(&[step]));
        assert_eq!(fixture.text(&path(0)), before);
        let gone = vault.trash_many(&[other.to_owned()]);
        assert_eq!(gone[0].as_ref().unwrap_err().code(), "invalid_note_path");
        assert_eq!(fixture.text(&path(0)), before);
    }
}

#[test]
fn a_sidecar_that_is_already_in_the_trash_stays_as_it_is() {
    let fixture = Fixture::new();
    let vault = fixture.vault();
    // As a sync leaves it that brings the sidecar before its file.
    let sidecar = fixture
        .root
        .path()
        .join(".trash-meta/Folder 0/Note 0000.md.json");
    let text = r#"{"originalPath":"Elsewhere/Note 0000.md","deletedAtMs":1}"#;
    fs::create_dir_all(sidecar.parent().unwrap()).unwrap();
    fs::write(&sidecar, text).unwrap();
    let gone = vault.trash_many(&[path(0), path(7)]);
    let gone: Vec<String> = gone.into_iter().map(|gone| gone.unwrap().done).collect();
    assert_eq!(gone[0], ".trash/Folder 0/Note 0000 (2).md");
    assert_eq!(gone[1], ".trash/Folder 0/Note 0007.md");
    assert_eq!(fs::read_to_string(&sidecar).unwrap(), text);
    assert!(vault.restore_many(&gone).iter().all(Result::is_ok));
    assert_eq!(fixture.text(&path(0)), note(0));
    assert_eq!(fs::read_to_string(&sidecar).unwrap(), text);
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
    let done: Vec<ChangedNote> = done
        .into_iter()
        .flatten()
        .filter_map(|done| done.done)
        .collect();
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
            Ok(done) => assert!(done.done.is_some()),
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
    let gone: Vec<String> = trashed
        .into_iter()
        .flatten()
        .map(|gone| gone.done)
        .collect();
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
    let at_one = &back[1].as_ref().unwrap().done;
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
    let undo = std::env::var_os("PKM_TEST_MANY_UNDO").is_some();
    if let Some(gone) = std::env::var_os("PKM_TEST_MANY_RESTORE") {
        let gone: Vec<String> = serde_json::from_slice(&fs::read(gone).unwrap()).unwrap();
        told("restore", vault.restore_many(&gone));
        return;
    }
    if std::env::var_os("PKM_TEST_MANY_TRASH").is_some() {
        let paths: Vec<String> = (0..NOTES).map(path).collect();
        let done = told("trash", vault.trash_many(&paths));
        if undo {
            told("restore", vault.restore_many(&done));
        }
    } else {
        let done = told("change", vault.change_properties(&sized()));
        let done: Vec<ChangedNote> = done.into_iter().flatten().collect();
        if undo {
            told("undo", vault.undo_changes(&done));
        }
    }
}

/// Says what became of the notes and gives what was done.
fn told<T>(what: &str, done: Each<T>) -> Vec<T> {
    let failed = done.iter().filter(|done| done.is_err()).count();
    let unconfirmed = done
        .iter()
        .flatten()
        .filter(|done| done.unconfirmed)
        .count();
    eprintln!("{what} failed: {failed}, unconfirmed: {unconfirmed};");
    if let Some(error) = done.iter().find_map(|done| done.as_ref().err()) {
        eprintln!("{what} code: {};", error.code());
    }
    done.into_iter().flatten().map(|done| done.done).collect()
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
    assert!(
        said.contains(&format!("failed: {NOTES}, unconfirmed: 0;")),
        "{said}"
    );
    assert_eq!(fixture.all(), before);
    let said = child(
        &fixture,
        &[
            ("PKM_TEST_FAIL_SYNC", "staged_file"),
            ("PKM_TEST_MANY_TRASH", "1"),
        ],
    );
    assert!(
        said.contains(&format!("failed: {NOTES}, unconfirmed: 0;")),
        "{said}"
    );
    assert_eq!(fixture.all(), before);
}

#[cfg(debug_assertions)]
#[test]
fn a_note_whose_folder_cannot_be_synced_afterwards_is_told_and_can_be_undone() {
    let fixture = Fixture::new();
    let before = fixture.all();
    let kept = format!("failed: 0, unconfirmed: {NOTES};");
    let run = |more: &[(&str, &str)]| child(&fixture, more);

    let point = ("PKM_TEST_FAIL_SYNC", "note_directory");
    let said = run(&[point]);
    assert!(said.contains(&format!("change {kept}")), "{said}");
    for text in fixture.all() {
        assert!(text.contains("size: 4242"));
    }
    for (at, text) in before.iter().enumerate() {
        fs::write(fixture.root.path().join(path(at)), text).unwrap();
    }
    let said = run(&[point, ("PKM_TEST_MANY_UNDO", "1")]);
    assert!(said.contains(&format!("change {kept}")), "{said}");
    assert!(said.contains(&format!("undo {kept}")), "{said}");
    assert_eq!(fixture.all(), before);

    // The same with the Trash, where the one end or the other is not synced.
    let trash = ("PKM_TEST_MANY_TRASH", "1");
    let said = run(&[
        ("PKM_TEST_FAIL_SYNC", "delete_directory"),
        trash,
        ("PKM_TEST_MANY_UNDO", "1"),
    ]);
    assert!(said.contains(&format!("trash {kept}")), "{said}");
    assert!(
        said.contains("restore failed: 0, unconfirmed: 0;"),
        "{said}"
    );
    assert_eq!(fixture.all(), before);

    let vault = fixture.vault();
    let paths: Vec<String> = (0..NOTES).map(path).collect();
    let gone = told("trash", vault.trash_many(&paths));
    let list = fixture.state.path().join("gone.json");
    fs::write(&list, serde_json::to_vec(&gone).unwrap()).unwrap();
    let said = run(&[
        ("PKM_TEST_FAIL_SYNC", "move_directories"),
        ("PKM_TEST_MANY_RESTORE", list.to_str().unwrap()),
    ]);
    assert!(said.contains(&format!("restore {kept}")), "{said}");
    assert_eq!(fixture.all(), before);
    // Where each file was is still told, should the move be lost.
    let meta = fixture.root.path().join(".trash-meta");
    assert!(meta.join("Folder 0/Note 0000.md.json").exists());
}

#[cfg(debug_assertions)]
#[test]
fn a_folder_that_cannot_be_synced_before_the_move_moves_nothing() {
    let fixture = Fixture::new();
    let before = fixture.all();
    for point in ["created_folder", "move_directories"] {
        let said = child(
            &fixture,
            &[("PKM_TEST_FAIL_SYNC", point), ("PKM_TEST_MANY_TRASH", "1")],
        );
        assert!(
            said.contains(&format!("trash failed: {NOTES}, unconfirmed: 0;")),
            "{said}"
        );
        // It does not say that a write was made.
        assert!(!said.contains("code: sync_failed;"), "{said}");
        assert_eq!(fixture.all(), before);
        let others = fixture.others();
        assert!(others.is_empty(), "{others:?}");
    }
}
