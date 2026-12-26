//! Bases for a window that shows some of their rows: only files that changed
//! are read, a question can be withdrawn, and each client has its own rows.

use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

use pkm_retrieval::bases::{Answer, Ask, PageAsk, Span};
use pkm_vault_fs::{BaseClock, BaseSource, FolderScope, Vault, VaultError};

const CLOCK: BaseClock = BaseClock {
    now_ms: 1_700_000_000_000,
    utc_offset_minutes: 60,
};

const BASE: &str = "filters: file.ext == \"md\"\nviews:\n  - type: table\n    order: [file.name, status, file.backlinks]\n    groupBy: status\n    sort:\n      - property: n\n        direction: DESC\n";

fn build(root: &Path, count: usize) {
    for n in 0..count {
        let folder = root.join(["Work", "Private", "Work/Deep"][n % 3]);
        fs::create_dir_all(&folder).unwrap();
        let text = format!(
            "---\nstatus: {}\nn: {n}\n---\nTo [[Note {}]].\n",
            ["open", "done"][n % 2],
            n / 2
        );
        fs::write(folder.join(format!("Note {n}.md")), text).unwrap();
    }
    fs::write(root.join("picture.png"), "x").unwrap();
    fs::write(root.join("Work.base"), BASE).unwrap();
}

fn ask(vault: &Vault, changed: Option<&[String]>) -> Answer {
    let ask = Ask {
        rows: 50,
        properties: true,
        ..Ask::default()
    };
    vault
        .ask_base(
            Some("Work.base"),
            &BaseSource::default(),
            &ask,
            CLOCK,
            changed,
            &|| false,
        )
        .unwrap()
}

fn every_path(vault: &Vault, answer: &Answer) -> Vec<String> {
    let ask = PageAsk {
        paths: Some(Span {
            from: 0,
            count: 100_000,
        }),
        ..PageAsk::default()
    };
    vault
        .base_page(answer.id.as_deref().unwrap(), &ask)
        .unwrap()
        .paths
}

/// What the window is told is what the whole result says.
fn same_as_whole(vault: &Vault, answer: &Answer) {
    let whole = vault
        .query_base(Some("Work.base"), 0, CLOCK.now_ms, CLOCK.utc_offset_minutes)
        .unwrap();
    let paths: Vec<_> = whole
        .groups
        .iter()
        .flat_map(|group| &group.rows)
        .map(|row| row.path.clone())
        .collect();
    assert_eq!(every_path(vault, answer), paths);
    assert_eq!((answer.total, answer.shown), (whole.total, paths.len()));
    assert_eq!(answer.properties, whole.properties);
    let heads: Vec<_> = answer
        .groups
        .iter()
        .map(|group| (group.key.clone(), group.count))
        .collect();
    let groups: Vec<_> = whole
        .groups
        .iter()
        .map(|group| (group.key.clone(), group.rows.len()))
        .collect();
    assert_eq!(heads, groups);
}

fn only_what_changed_is_read(vault: &Vault, root: &Path) {
    // A slow disk takes longer for these than others for a large vault.
    vault.look_slowly_for_tests(false);
    let first = ask(vault, None);
    assert_eq!(vault.base_notes_read_for_tests(), 3_000);
    same_as_whole(vault, &first);
    assert_eq!(vault.base_notes_read_for_tests(), 3_000);

    fs::write(
        root.join("Work/Note 0.md"),
        "---\nstatus: waiting\nn: 0\n---\n",
    )
    .unwrap();
    // Looking at so few files is quick, so they are looked at, whatever was said.
    let edited = ask(vault, Some(&[]));
    assert!(!edited.old);
    assert_eq!(edited.group_count, 3);
    assert_eq!(vault.base_notes_read_for_tests(), 3_001);
    same_as_whole(vault, &edited);

    fs::rename(root.join("Work/Note 3.md"), root.join("Private/Moved.md")).unwrap();
    fs::remove_file(root.join("Private/Note 1.md")).unwrap();
    let moved = ask(vault, None);
    assert_eq!(moved.total, 2_999);
    assert_eq!(vault.base_notes_read_for_tests(), 3_002);
    let paths = every_path(vault, &moved);
    assert!(paths.contains(&"Private/Moved.md".to_owned()));
    assert!(!paths.contains(&"Private/Note 1.md".to_owned()));
    same_as_whole(vault, &moved);
    let fresh = Vault::open(root).unwrap();
    assert_eq!(every_path(&fresh, &ask(&fresh, None)), paths);
    // The answer from before still tells of the notes as they were.
    assert_eq!(every_path(vault, &first).len(), 3_000);
}

#[test]
fn only_files_that_changed_are_read() {
    let root = tempfile::tempdir().unwrap();
    build(root.path(), 3_000);
    only_what_changed_is_read(&Vault::open(root.path()).unwrap(), root.path());
}

#[test]
fn only_files_that_changed_are_read_with_an_index_on_the_disk() {
    let (root, index) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    build(root.path(), 3_000);
    let vault = Vault::open(root.path()).unwrap();
    vault.keep_index(&index.path().join("index")).unwrap();
    only_what_changed_is_read(&vault, root.path());
}

#[test]
fn a_client_sees_only_its_folders() {
    let root = tempfile::tempdir().unwrap();
    build(root.path(), 300);
    let whole = Vault::open(root.path()).unwrap();
    assert_eq!(ask(&whole, None).total, 300);
    let mut scoped = whole.view().unwrap();
    scoped
        .set_scopes(Some(FolderScope::new(&["Work"]).unwrap()), None)
        .unwrap();
    let given = BaseSource {
        source: Some(BASE.into()),
        this: None,
    };
    let asked = |vault: &Vault, changed: Option<&[String]>| {
        let ask = Ask {
            rows: 1_000,
            ..Ask::default()
        };
        let answer = vault
            .ask_base(None, &given, &ask, CLOCK, changed, &|| false)
            .unwrap();
        serde_json::to_string(&answer).unwrap()
    };
    for changed in [Some(&[][..]), None] {
        let answer = asked(&scoped, changed);
        assert!(
            answer.contains("Work/Note 0.md") && !answer.contains("Private"),
            "{answer}"
        );
        assert!(asked(&whole, changed).contains("Private"));
    }
    // Nor can it look into another client's answer.
    let theirs = ask(&whole, None).id.unwrap();
    let paths = PageAsk {
        paths: Some(Span {
            from: 0,
            count: 999,
        }),
        ..PageAsk::default()
    };
    let seen = scoped
        .base_page(&theirs, &paths)
        .map_or(Vec::new(), |page| page.paths);
    assert!(!seen.iter().any(|path| path.starts_with("Private")));
}

#[test]
fn a_withdrawn_question_ends_and_what_it_read_is_kept() {
    let root = tempfile::tempdir().unwrap();
    build(root.path(), 20_000);
    let vault = Vault::open(root.path()).unwrap();
    let looks = AtomicUsize::new(0);
    // The walk asks once for each file; this is somewhere in the reading.
    let stop = || looks.fetch_add(1, Ordering::Relaxed) > 28_000;
    let refused = vault.ask_base(
        Some("Work.base"),
        &BaseSource::default(),
        &Ask::default(),
        CLOCK,
        None,
        &stop,
    );
    assert!(matches!(refused, Err(VaultError::Stopped)), "{refused:?}");
    let read = vault.base_notes_read_for_tests();
    assert!(read > 1_000 && read < 15_000, "{read}");
    let answer = ask(&vault, None);
    same_as_whole(&vault, &answer);
    // At most the pieces that were being read are read twice.
    let twice = vault.base_notes_read_for_tests() - 20_000;
    assert!(twice < read && twice <= 8 * 1024, "{twice} of {read}");
}

#[test]
fn those_who_ask_at_once_share_one_reading() {
    let root = tempfile::tempdir().unwrap();
    build(root.path(), 5_000);
    let vault = Vault::open(root.path()).unwrap();
    std::thread::scope(|scope| {
        for _ in 0..6 {
            scope.spawn(|| assert_eq!(ask(&vault, None).total, 5_000));
        }
    });
    assert_eq!(vault.base_notes_read_for_tests(), 5_000);
}

#[test]
fn a_base_says_what_it_is_without_reading_a_note() {
    let root = tempfile::tempdir().unwrap();
    build(root.path(), 30);
    let vault = Vault::open(root.path()).unwrap();
    let ask = Ask {
        only: Some(pkm_retrieval::bases::Only::Views),
        ..Ask::default()
    };
    let answer = vault
        .ask_base(
            Some("Work.base"),
            &BaseSource::default(),
            &ask,
            CLOCK,
            None,
            &|| false,
        )
        .unwrap();
    assert_eq!(
        (answer.views.len(), answer.columns.len(), answer.id),
        (1, 3, None)
    );
    assert_eq!(vault.base_notes_read_for_tests(), 0);
}

#[test]
fn a_large_vault_is_not_looked_through_for_a_change_that_is_named() {
    let root = tempfile::tempdir().unwrap();
    build(root.path(), 300);
    let vault = Vault::open(root.path()).unwrap();
    vault.look_slowly_for_tests(true);
    let first = ask(&vault, Some(&[]));
    assert_eq!(first.total, 300);
    let write = |path: &str| fs::write(root.path().join(path), "---\nstatus: new\n---\n").unwrap();
    write("Work/Note 0.md");
    write("Work/Fresh.md");
    write("Private/Fresh.md");
    fs::remove_file(root.path().join("Work/Note 3.md")).unwrap();
    // The same question has the same answer, which can be paged on.
    assert_eq!(ask(&vault, Some(&[])).id, first.id);
    let named = [
        "Work/Note 0.md",
        "Work/Fresh.md",
        "Work/Note 3.md",
        "Work/Gone.md",
        "No/Such.md",
        "../out.md",
        ".git/x.md",
    ]
    .map(str::to_owned);
    let told = ask(&vault, Some(&named));
    assert_eq!(told.total, 300);
    assert_eq!(vault.base_notes_read_for_tests(), 302);
    let paths = every_path(&vault, &told);
    assert!(
        paths.contains(&"Work/Fresh.md".to_owned())
            && !paths.contains(&"Private/Fresh.md".to_owned())
    );
    let looked = ask(&vault, None);
    assert_eq!(looked.total, 301);
    assert_eq!(vault.base_notes_read_for_tests(), 303);
    same_as_whole(&vault, &looked);
}
