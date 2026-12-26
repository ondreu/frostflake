//! The search index on the disk (`src/disk_index`): it answers as the one in
//! memory does, whatever happens to the notes, to its file, or to the app.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use pkm_retrieval::find::FindRequest;
use pkm_retrieval::graph::GraphOptions;
use pkm_vault_fs::{FolderScope, TaskQuery, Vault, VaultError, index_size, remove_index};
use proptest::prelude::*;
use serde_json::json;

const SOON: Duration = Duration::from_secs(30);

fn ask(query: &str) -> FindRequest {
    FindRequest {
        query: query.to_owned(),
        ..FindRequest::default()
    }
}

fn paths(vault: &Vault, query: &str) -> Vec<String> {
    vault.walk_again_for_tests();
    let found = vault.find_notes(&ask(query), SOON).unwrap();
    assert_eq!(found.reading, None);
    found.page.hits.into_iter().map(|hit| hit.path).collect()
}

fn count(vault: &Vault, query: &str) -> usize {
    vault.walk_again_for_tests();
    vault.find_notes(&ask(query), SOON).unwrap().page.total
}

/// A vault without an index on the disk, opened just now.
fn plain(root: &Path) -> Vault {
    Vault::open(root).unwrap()
}

fn kept(root: &Path, index: &Path) -> Vault {
    let vault = Vault::open(root).unwrap();
    vault.keep_index(index).unwrap();
    vault
}

/// Everything the app and its agents ask of the index, as text.
fn answers(vault: &Vault) -> Vec<(String, String)> {
    vault.walk_again_for_tests();
    let mut all = Vec::new();
    let mut say = |name: &str, answer: serde_json::Value| {
        all.push((
            name.to_owned(),
            serde_json::to_string_pretty(&answer).unwrap(),
        ));
    };
    let words = [
        "",
        "w",
        "alpha",
        "wor beta",
        "\"beta gamma\"",
        "#tag",
        "#tag/a",
        "status:open",
        "alpha status:done",
        "příliš",
        "note 1",
        "zzzz",
        "delta heading",
    ];
    for query in words {
        let request = FindRequest {
            limit: Some(7),
            ..ask(query)
        };
        let found = vault.find_notes(&request, SOON).unwrap();
        // The second page follows the first in both.
        let next = found.page.next_cursor.clone().map(|cursor| {
            let request = FindRequest {
                cursor: Some(cursor),
                ..request
            };
            vault.find_notes(&request, SOON).unwrap()
        });
        say(&format!("find {query:?}"), json!([found, next]));
    }
    say("choices", json!(vault.search_choices(SOON).unwrap()));
    for filter in [Some("#task"), None] {
        let mut tasks = vault.index_tasks(filter).unwrap();
        tasks.sort_by(|a, b| {
            let key = |task: &pkm_vault_fs::QueryTaskHit| serde_json::to_string(task).unwrap();
            key(a).cmp(&key(b))
        });
        say(&format!("tasks {filter:?}"), json!(tasks));
    }
    let query = TaskQuery {
        global_filter: Some("#task"),
        ..TaskQuery::default()
    };
    say(
        "open tasks",
        json!(vault.list_tasks(&query, None, 50).unwrap()),
    );
    let mut files = vault.list_files().unwrap();
    files.retain(|path| path.ends_with(".md") && path != "Broken note.md");
    files.sort();
    for center in [None, files.first().cloned(), files.last().cloned()] {
        let options = GraphOptions::for_app(center.clone(), 2);
        say(
            &format!("graph {center:?}"),
            json!(vault.kept_graph(&options).unwrap()),
        );
    }
    for path in files.iter().take(3) {
        say(
            &format!("links to {path}"),
            json!(vault.backlinks(path, 50).unwrap()),
        );
        say(
            &format!("links to file {path}"),
            json!(vault.file_backlinks(path, 50).unwrap()),
        );
        say(
            &format!("like {path}"),
            json!(vault.similar_notes(path, 5).unwrap()),
        );
    }
    say("tags", json!(vault.tag_tree(None).unwrap()));
    say("tagged", json!(vault.tag_notes("tag").unwrap()));
    say(
        "base",
        json!(vault.query_base(None, 0, 1_700_000_000_000, 0).unwrap()),
    );
    say("broken", json!(vault.broken_links(None, None, 50).unwrap()));
    all
}

fn same(a: &Vault, b: &Vault) {
    for ((name, a), (_, b)) in answers(a).into_iter().zip(answers(b)) {
        assert_eq!(a, b, "{name}");
    }
}

const WORDS: [&str; 14] = [
    "alpha",
    "beta",
    "gamma",
    "delta",
    "word",
    "words",
    "Příliš",
    "žluťoučký",
    "kůň",
    "note",
    "heading",
    "status",
    "naïve",
    "1",
];

fn name(at: usize) -> String {
    let folder = ["", "A/", "A/Deep/", "B/"][at % 4];
    let name = ["Note", "note", "Alpha beta", "Příliš"][at / 4 % 4];
    // A case apart is the same file on some systems.
    format!("{folder}{name} {at}.md")
}

/// A note of `words`; `step` makes it as long as no other.
fn text(words: &[usize], step: usize) -> String {
    let mut text = String::new();
    let word = |at: usize| WORDS[words.get(at).copied().unwrap_or(0) % WORDS.len()];
    if !words.len().is_multiple_of(3) {
        let status = if words[0].is_multiple_of(2) {
            "open"
        } else {
            "done"
        };
        text += &format!(
            "---\nstatus: {status}\nTags: [tag/{}, {}]\nweight: {}\ndate: 2026-01-0{}\n---\n",
            ["a", "b"][words[0] % 2],
            word(1),
            words[0],
            1 + words[0] % 9,
        );
    }
    text += &format!("# {} heading\n\n", word(0));
    for (at, one) in words.iter().enumerate() {
        text += match one % 11 {
            0 => "\n\n",
            1 => "\n- [ ] #task ",
            2 => "\n- [x] ",
            3 => " #tag ",
            _ => " ",
        };
        if one % 5 == 0 {
            let target = name(*one % 24);
            let target = target.trim_end_matches(".md").rsplit('/').next().unwrap();
            text += &format!("[[{target}]] ");
        }
        text += word(at);
    }
    text += &format!("\n\n{}\n", "x ".repeat(step));
    text
}

#[derive(Clone, Debug)]
enum Change {
    Write(usize, Vec<usize>),
    Remove(usize),
    Rename(usize, usize),
    Touch(usize),
    File(usize),
    Folder,
    /// The app closes and starts again.
    Restart,
    /// It is killed.
    Kill,
    Look,
}

fn change() -> impl Strategy<Value = Change> {
    let words = proptest::collection::vec(0usize..200, 1..30);
    prop_oneof![
        8 => (0usize..24, words).prop_map(|(at, words)| Change::Write(at, words)),
        2 => (0usize..24).prop_map(Change::Remove),
        2 => (0usize..24, 0usize..24).prop_map(|(from, to)| Change::Rename(from, to)),
        1 => (0usize..24).prop_map(Change::Touch),
        1 => (0usize..5).prop_map(Change::File),
        1 => Just(Change::Folder),
        1 => Just(Change::Restart),
        1 => Just(Change::Kill),
        3 => Just(Change::Look),
    ]
}

fn write(root: &Path, path: &str, text: impl AsRef<[u8]>) {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
    }
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 24, ..ProptestConfig::default() })]

    #[test]
    fn it_answers_as_the_index_in_memory(changes in proptest::collection::vec(change(), 1..40)) {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join("vault");
        fs::create_dir(&root).unwrap();
        let mut index = home.path().join("index");
        let mut disk = kept(&root, &index);
        let memory = plain(&root);
        for (step, change) in changes.iter().enumerate() {
            match change {
                Change::Write(at, words) => write(&root, &name(*at), text(words, step)),
                Change::Remove(at) => {
                    let _ = fs::remove_file(root.join(name(*at)));
                }
                Change::Rename(from, to) => {
                    let to = root.join(name(*to));
                    fs::create_dir_all(to.parent().unwrap()).unwrap();
                    let _ = fs::rename(root.join(name(*from)), to);
                }
                Change::Touch(at) => {
                    if let Ok(file) = fs::File::options().append(true).open(root.join(name(*at))) {
                        let time = std::time::UNIX_EPOCH + Duration::from_secs(1_600_000_000 + step as u64);
                        file.set_modified(time).unwrap();
                    }
                }
                Change::File(at) => {
                    let (path, bytes): (&str, &[u8]) = [
                        ("B/Sheet alpha.csv", &b"a,b\n1,2\n"[..]),
                        ("Board.canvas", b"{\"nodes\":[],\"edges\":[]}"),
                        ("Broken note.md", b"alpha \xff beta"),
                        ("All.base", b"views:\n  - type: table\n    name: Table\n"),
                        ("A/Empty.md", b""),
                    ][*at];
                    write(&root, path, bytes);
                }
                Change::Folder => {
                    let (from, to) = (root.join("A"), root.join("C"));
                    if !to.exists() {
                        let _ = fs::rename(from, to);
                    }
                }
                Change::Restart => {
                    drop(disk);
                    disk = kept(&root, &index);
                }
                Change::Kill => {
                    // What is on the disk at this moment is all that is left.
                    let left = home.path().join(format!("index {step}"));
                    // There is nothing before the first question.
                    if index.exists() {
                        copy_dir(&index, &left);
                    }
                    index = left;
                    disk = kept(&root, &index);
                }
                Change::Look => same(&disk, &memory),
            }
        }
        same(&disk, &memory);
        drop(disk);
        same(&kept(&root, &index), &plain(&root));
    }
}

/// `count` notes of some words, in 7 folders.
fn vault_of(root: &Path, count: usize) {
    for at in 0..count {
        let words: Vec<usize> = (0..12).map(|word| (at * 31 + word * 17) % 200).collect();
        write(
            root,
            &format!("F{}/Many {at}.md", at % 7),
            text(&words, at % 50),
        );
    }
}

/// The notes were last written long enough ago for their stamps to count.
fn wait_until_settled() {
    std::thread::sleep(Duration::from_millis(80));
}

fn home_with(count: usize) -> (tempfile::TempDir, PathBuf, PathBuf) {
    let home = tempfile::tempdir().unwrap();
    let (root, index) = (home.path().join("vault"), home.path().join("app/index"));
    fs::create_dir(&root).unwrap();
    vault_of(&root, count);
    wait_until_settled();
    (home, root, index)
}

#[test]
fn a_start_reads_only_what_changed_while_the_app_was_closed() {
    let (_home, root, index) = home_with(300);
    let first = kept(&root, &index);
    assert_eq!(paths(&first, "zebra"), Vec::<String>::new());
    assert_eq!(first.indexed_texts_for_tests(), 300);
    drop(first);
    write(&root, "F1/Many 1.md", "A zebra now.\n");
    write(&root, "F9/New.md", "Another zebra.\n");
    fs::remove_file(root.join("F2/Many 2.md")).unwrap();
    fs::rename(root.join("F3/Many 3.md"), root.join("F3/Moved.md")).unwrap();
    let second = kept(&root, &index);
    let mut found = paths(&second, "zebra");
    found.sort();
    assert_eq!(found, ["F1/Many 1.md", "F9/New.md"]);
    assert_eq!(second.indexed_texts_for_tests(), 3);
    same(&second, &plain(&root));
}

#[test]
fn the_same_length_and_time_do_not_hide_a_change() {
    let (_home, root, index) = home_with(3);
    let path = root.join("F0/Many 0.md");
    fs::write(&path, "A lion here\n").unwrap();
    let time = fs::metadata(&path).unwrap().modified().unwrap();
    wait_until_settled();
    assert_eq!(paths(&kept(&root, &index), "lion"), ["F0/Many 0.md"]);
    fs::write(&path, "A bear here\n").unwrap();
    let file = fs::File::options().append(true).open(&path).unwrap();
    file.set_modified(time).unwrap();
    let vault = kept(&root, &index);
    assert_eq!(paths(&vault, "lion"), Vec::<String>::new());
    assert_eq!(paths(&vault, "bear"), ["F0/Many 0.md"]);
}

#[test]
fn a_file_written_the_moment_it_was_read_is_read_again() {
    // Only a read within the 50 ms counts; a busy machine gets more tries.
    for _ in 0..50 {
        let (_home, root, index) = home_with(3);
        let vault = kept(&root, &index);
        paths(&vault, "alpha");
        write(&root, "Fresh.md", "tiger\n");
        let written = std::time::Instant::now();
        assert_eq!(paths(&vault, "tiger"), ["Fresh.md"]);
        let soon = written.elapsed() < Duration::from_millis(40);
        drop(vault);
        let vault = kept(&root, &index);
        assert_eq!(paths(&vault, "tiger"), ["Fresh.md"]);
        if soon {
            // The old ones are known; this one's stamp may not show another change.
            assert_eq!(vault.indexed_texts_for_tests(), 1);
            return;
        }
    }
    panic!("never read soon enough");
}

/// The one database file there is.
fn file_of(index: &Path) -> PathBuf {
    let files: Vec<PathBuf> = fs::read_dir(index)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|end| end == "db"))
        .collect();
    assert_eq!(files.len(), 1, "{files:?}");
    files[0].clone()
}

#[test]
fn a_damaged_file_is_built_again() {
    let (_home, root, index) = home_with(400);
    let whole = answers(&plain(&root));
    drop(answers(&kept(&root, &index)));
    let good = fs::read(file_of(&index)).unwrap();
    let mut seed = 7u64;
    let mut random = |below: usize| {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        (seed >> 33) as usize % below
    };
    for round in 0..40 {
        let mut bytes = good.clone();
        match round {
            0 => bytes.clear(),
            1 => bytes = b"This is no database.".repeat(500),
            2 => bytes.truncate(good.len() / 2),
            3 => bytes.truncate(4096),
            4 => bytes[good.len() / 3..].fill(0),
            // Some bytes of one place are others.
            _ => {
                let at = random(bytes.len() - 64);
                (0..1 + random(64)).for_each(|more| bytes[at + more] ^= 1 + random(255) as u8);
            }
        }
        remove_index(&index).unwrap();
        fs::create_dir_all(&index).unwrap();
        fs::write(index.join("notes-1.db"), bytes).unwrap();
        let vault = kept(&root, &index);
        // Damage that hides rows from reading is what the check is for.
        vault.check_index(&|| false).unwrap();
        assert_eq!(answers(&vault), whole, "round {round}");
        drop(vault);
        file_of(&index);
    }
}

#[test]
fn an_older_file_that_was_left_behind_goes_at_the_next_start() {
    // Windows cannot delete the one another window still has open.
    let (_home, root, index) = home_with(20);
    drop(answers(&kept(&root, &index)));
    fs::rename(index.join("notes-1.db"), index.join("notes-2.db")).unwrap();
    fs::copy(index.join("notes-2.db"), index.join("notes-1.db")).unwrap();
    let vault = kept(&root, &index);
    assert!(!paths(&vault, "alpha").is_empty());
    assert_eq!(vault.indexed_texts_for_tests(), 0);
    drop(vault);
    assert_eq!(file_of(&index), index.join("notes-2.db"));
}

#[test]
fn a_file_of_another_version_is_left_for_a_new_one() {
    let (_home, root, index) = home_with(20);
    drop(answers(&kept(&root, &index)));
    let file = file_of(&index);
    let db = rusqlite::Connection::open(&file).unwrap();
    db.execute(
        "UPDATE settings SET value = '0 old' WHERE name = 'format'",
        [],
    )
    .unwrap();
    drop(db);
    let vault = kept(&root, &index);
    assert_ne!(paths(&vault, "alpha"), Vec::<String>::new());
    assert_eq!(vault.indexed_texts_for_tests(), 20);
    assert_ne!(file_of(&index), file);
}

#[test]
fn another_mark_for_tasks_is_followed() {
    let (_home, root, index) = home_with(30);
    let vault = kept(&root, &index);
    let marked = vault.index_tasks(Some("#task")).unwrap().len();
    write(
        &root,
        ".frostflake/tasks.json",
        "{\"version\":1,\"filter\":\"\"}",
    );
    let filter = vault.task_filter().unwrap();
    assert_eq!(filter, "");
    let all = vault.index_tasks(Some(&filter)).unwrap().len();
    assert!(all > marked, "{all} {marked}");
    same(&vault, &plain(&root));
}

#[test]
fn two_windows_share_one_file() {
    let (_home, root, index) = home_with(200);
    let one = kept(&root, &index);
    let two = kept(&root, &index);
    assert_ne!(paths(&one, "alpha"), Vec::<String>::new());
    one.save_index();
    // What one read, the other takes over.
    assert_eq!(paths(&two, "alpha"), paths(&one, "alpha"));
    assert_eq!(two.indexed_texts_for_tests(), 0);
    for round in 0..12 {
        write(
            &root,
            "F0/Many 0.md",
            format!("zebra {}\n", "a ".repeat(round)),
        );
        write(
            &root,
            &format!("New {round}.md"),
            format!("zebra{}\n", " b".repeat(round)),
        );
        if round > 0 {
            fs::remove_file(root.join(format!("New {}.md", round - 1))).unwrap();
        }
        let (first, second) = if round % 2 == 0 {
            (&one, &two)
        } else {
            (&two, &one)
        };
        assert_eq!(paths(first, "zebra").len(), 2);
        if round % 3 != 0 {
            first.save_index();
        }
        assert_eq!(paths(second, "zebra").len(), 2);
        second.save_index();
        first.save_index();
    }
    let whole = plain(&root);
    same(&one, &whole);
    same(&two, &whole);
    drop((one, two));
    let vault = kept(&root, &index);
    same(&vault, &whole);
    // The last notes were too fresh to be sure of.
    assert!(vault.indexed_texts_for_tests() <= 2);
}

#[test]
fn a_file_one_window_missed_for_a_moment_stays_found_in_the_other() {
    let (home, root, index) = home_with(60);
    let one = kept(&root, &index);
    let two = kept(&root, &index);
    assert_eq!(paths(&one, "\"many 5\""), paths(&two, "\"many 5\""));
    one.save_index();
    assert_eq!(paths(&two, "alpha"), paths(&one, "alpha"));
    let (inside, outside) = (root.join("F5"), home.path().join("F5"));
    fs::rename(&inside, &outside).unwrap();
    let less = paths(&one, "alpha");
    one.save_index();
    fs::rename(&outside, &inside).unwrap();
    assert_ne!(paths(&two, "alpha"), less);
    same(&two, &plain(&root));
    same(&one, &plain(&root));
}

/// The words of notes that are gone are swept out in time. A window that
/// still knows the notes must not go on asking for them.
#[test]
fn words_one_window_swept_out_are_read_again_by_the_other() {
    let (home, root, index) = home_with(70);
    let one = kept(&root, &index);
    let two = kept(&root, &index);
    paths(&one, "alpha");
    one.save_index();
    let count = |vault: &Vault| count(vault, "alpha");
    let all = count(&two);
    let (inside, outside) = (root.join("F5"), home.path().join("F5"));
    fs::rename(&inside, &outside).unwrap();
    assert!(count(&one) < all);
    // Enough old rows for a sweep, and some time for it.
    for round in 0..90 {
        for at in 0..60 {
            write(&root, &format!("New {at}.md"), format!("round{round}\n"));
        }
        paths(&one, "zzzz");
        one.save_index();
    }
    drop(one);
    fs::rename(&outside, &inside).unwrap();
    assert_eq!(count(&two), all);
    same(&two, &plain(&root));
}

#[test]
fn windows_that_begin_and_write_at_once_agree() {
    let (_home, root, index) = home_with(600);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                let vault = kept(&root, &index);
                for round in 0..5 {
                    paths(&vault, "alpha");
                    vault.save_index();
                    let own = format!("{:?}", std::thread::current().id());
                    write(
                        &root,
                        &format!("{own}.md"),
                        format!("own{}\n", " z".repeat(round)),
                    );
                }
            });
        }
    });
    same(&kept(&root, &index), &plain(&root));
}

#[test]
fn many_edits_leave_no_old_words_and_little_waste() {
    let (_home, root, index) = home_with(100);
    let vault = kept(&root, &index);
    paths(&vault, "alpha");
    vault.save_index();
    let before = index_size(&index).unwrap();
    for round in 0..120 {
        for at in 0..100 {
            let more = "again ".repeat(1 + (round + at) % 40);
            write(
                &root,
                &format!("F{}/Many {at}.md", at % 7),
                format!("round{round} {more}\n"),
            );
        }
        assert_eq!(count(&vault, "alpha"), 0);
        vault.save_index();
    }
    assert_eq!(count(&vault, "round119"), 100);
    assert_eq!(count(&vault, "round118"), 0);
    same(&vault, &plain(&root));
    let after = index_size(&index).unwrap();
    assert!(after < 8 * before + 4_000_000, "{before} {after}");
}

#[test]
fn a_view_sees_only_its_folders() {
    let (_home, root, index) = home_with(70);
    write(
        &root,
        "Private/Secret.md",
        "alpha [[Many 1]] #tag/a\n- [ ] #task alpha\n",
    );
    let scoped = |vault: Vault| {
        let mut view = vault.view().unwrap();
        view.set_scopes(Some(FolderScope::new(&["F1", "F3"]).unwrap()), None)
            .unwrap();
        view
    };
    let (disk, memory) = (scoped(kept(&root, &index)), scoped(plain(&root)));
    same(&disk, &memory);
    let all = answers(&disk);
    for (name, answer) in all {
        for hidden in ["Secret", "F0/", "F2/"] {
            assert!(!answer.contains(hidden), "{name} shows {hidden}: {answer}");
        }
    }
}

#[test]
fn it_is_never_kept_in_the_notebook() {
    let (home, root, _) = home_with(1);
    let vault = plain(&root);
    for dir in ["index", ".index", ".", "F0/../index"] {
        assert!(vault.keep_index(&root.join(dir)).is_err(), "{dir}");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&root, home.path().join("link")).unwrap();
        assert!(vault.keep_index(&home.path().join("link/index")).is_err());
    }
    let _ = home;
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
    assert_eq!(vault.index_dir(), None);
    assert_ne!(paths(&vault, "heading"), Vec::<String>::new());
}

#[test]
fn only_its_owner_can_read_it_and_backups_leave_it_out() {
    let (_home, root, index) = home_with(5);
    let vault = kept(&root, &index);
    paths(&vault, "alpha");
    vault.save_index();
    assert_eq!(vault.index_dir().as_deref(), Some(&*index));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&index), 0o700);
        for entry in fs::read_dir(&index).unwrap() {
            let path = entry.unwrap().path();
            if path.to_string_lossy().contains(".db") {
                assert_eq!(mode(&path), 0o600, "{path:?}");
            }
        }
    }
    let tag = fs::read_to_string(index.join("CACHEDIR.TAG")).unwrap();
    assert!(tag.starts_with("Signature: 8a477f597d28d172789f06886806bc55"));
}

#[test]
fn it_can_be_deleted_and_built_again() {
    let (_home, root, index) = home_with(50);
    assert_eq!(index_size(&index).unwrap(), 0);
    let vault = kept(&root, &index);
    let found = paths(&vault, "alpha");
    vault.save_index();
    assert!(index_size(&index).unwrap() > 10_000);
    vault.rebuild_index().unwrap();
    assert_eq!(paths(&vault, "alpha"), found);
    assert_eq!(vault.indexed_texts_for_tests(), 100);
    drop(vault);
    fs::write(index.join("mine.txt"), "not the index").unwrap();
    remove_index(&index).unwrap();
    let left: Vec<_> = fs::read_dir(&index).unwrap().collect();
    assert_eq!(left.len(), 1);
    fs::remove_file(index.join("mine.txt")).unwrap();
    remove_index(&index).unwrap();
    assert!(!index.exists());
    remove_index(&index).unwrap();
}

/// Each graph has the names of all notes: with one for every note that is
/// opened, a million notes filled the memory.
#[test]
fn graphs_are_made_one_at_a_time_and_end_when_nobody_waits() {
    use std::sync::{
        atomic::{AtomicBool, AtomicU32, Ordering::SeqCst},
        mpsc,
    };
    let home = tempfile::tempdir().unwrap();
    let root = home.path().join("vault");
    fs::create_dir(&root).unwrap();
    vault_of(&root, 30);
    let vault = Vault::open(&root).unwrap();
    vault.keep_index(&home.path().join("index")).unwrap();
    let options = GraphOptions::for_app(None, 1);
    let whole = json!(vault.kept_graph(&options).unwrap());

    let (at_work, working) = mpsc::channel();
    let (go_on, wait) = mpsc::channel::<()>();
    let (wait, asked) = (std::sync::Mutex::new(wait), AtomicU32::new(0));
    // The first graph stands still in the middle of the notes.
    let slow = || {
        if asked.fetch_add(1, SeqCst) == 10 {
            at_work.send(()).unwrap();
            // Not for ever, so that a failure below is seen.
            let _ = wait.lock().unwrap().recv_timeout(Duration::from_secs(10));
        }
        false
    };
    let (withdrawn, second_done) = (AtomicBool::new(false), AtomicBool::new(false));
    std::thread::scope(|scope| {
        let first = scope.spawn(|| vault.kept_graph_until(&options, &slow));
        working.recv().unwrap();
        let second = scope.spawn(|| {
            let graph = vault.kept_graph(&options);
            second_done.store(true, SeqCst);
            graph
        });
        let third = scope.spawn(|| {
            let stop = || withdrawn.load(SeqCst);
            vault.kept_graph_until(&options, &stop)
        });
        std::thread::sleep(Duration::from_millis(100));
        assert!(!second_done.load(SeqCst), "two graphs at once");
        withdrawn.store(true, SeqCst);
        let third = third.join().unwrap();
        assert!(matches!(third, Err(VaultError::Stopped)), "{third:?}");
        go_on.send(()).unwrap();
        for graph in [first, second] {
            assert_eq!(json!(graph.join().unwrap().unwrap()), whole);
        }
    });
    let asked = AtomicU32::new(0);
    let stop = || asked.fetch_add(1, SeqCst) > 10;
    let ended = vault.kept_graph_until(&options, &stop);
    assert!(matches!(ended, Err(VaultError::Stopped)), "{ended:?}");
}
