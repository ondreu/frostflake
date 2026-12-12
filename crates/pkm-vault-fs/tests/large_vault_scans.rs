//! Guard for the stamp-keyed per-note parse cache: on a 2,000-note vault a
//! repeat backlinks/tasks/Bases/tasks-query call must take at most a quarter
//! of the cold call, an external edit, delete or rename between calls must
//! be seen, and cached results must equal a fresh uncached vault's results.

use std::fs;
use std::io::Write;
use std::time::Instant;

use pkm_vault_fs::{TaskQuery, TaskStateFilter, Vault};

const NOTES: usize = 2000;

fn build_vault(root: &std::path::Path) {
    fs::create_dir_all(root.join("a/b")).unwrap();
    fs::write(root.join("Hub.md"), "# Hub\n").unwrap();
    for i in 0..NOTES {
        let dir = if i % 2 == 0 {
            root.join("a")
        } else {
            root.join("a/b")
        };
        let body = format!(
            "---\ntags: [t{i}]\nproject: p{}\n---\n# Note {i}\n\n\
             Links [[Hub]] and [[missing-{i}]].\n\
             - [ ] Task {i} [due:: 2026-01-{:02}] #ops #task\n",
            i % 7,
            (i % 28) + 1
        );
        fs::write(dir.join(format!("Note {i:04}.md")), body).unwrap();
        let _ = fs::File::create(dir.join(format!("Note {i:04}.base")));
    }
    fs::write(
        root.join("All.base"),
        "filters:\n  and:\n    - file.ext == \"md\"\nviews:\n  - type: table\n    name: All\n",
    )
    .unwrap();
}

fn timed<T>(f: impl FnOnce() -> T) -> (T, std::time::Duration) {
    let t = Instant::now();
    let v = f();
    (v, t.elapsed())
}

fn bump(path: &std::path::Path) {
    // Force a new stamp: append + truncate back, then bump mtime.
    let mut f = fs::OpenOptions::new().append(true).open(path).unwrap();
    write!(f, " ").unwrap();
    drop(f);
    let len = fs::metadata(path).unwrap().len();
    fs::OpenOptions::new()
        .write(true)
        .open(path)
        .unwrap()
        .set_len(len - 1)
        .unwrap();
}

#[test]
fn repeat_calls_are_fast_and_fresh() {
    let root = tempfile::tempdir().unwrap();
    build_vault(root.path());
    let vault = Vault::open(root.path()).unwrap();
    let tq = TaskQuery {
        state: TaskStateFilter::Any,
        ..TaskQuery::default()
    };

    // Each scan's cold call runs on a fresh vault (own parse cache), so an
    // earlier scan cannot warm it. The repeat is the best of two: one
    // warm-up call absorbs first-touch effects (page cache, allocator)
    // that are not the cache's doing.

    // Backlinks: cold vs repeat (ratio guard) + freshness.
    let back_vault = Vault::open(root.path()).unwrap();
    let (cold_back, cold_t) = timed(|| back_vault.backlinks("Hub.md", usize::MAX).unwrap());
    let (rep_back, rep_t1) = timed(|| back_vault.backlinks("Hub.md", usize::MAX).unwrap());
    let (_, rep_t2) = timed(|| back_vault.backlinks("Hub.md", usize::MAX).unwrap());
    let rep_t = rep_t1.min(rep_t2);
    assert_eq!(cold_back.len(), NOTES);
    assert_eq!(
        rep_back
            .iter()
            .map(|b| (b.path.clone(), b.link.start_byte))
            .collect::<Vec<_>>(),
        cold_back
            .iter()
            .map(|b| (b.path.clone(), b.link.start_byte))
            .collect::<Vec<_>>()
    );
    assert!(
        rep_t * 4 <= cold_t,
        "repeat backlinks {rep_t:?} > cold/4 {cold_t:?}"
    );
    assert!(rep_t < std::time::Duration::from_secs(5));

    // Tasks: cold vs best-of-two repeat + freshness (edit adds a task;
    // delete removes).
    let task_vault = Vault::open(root.path()).unwrap();
    let (cold_tasks, cold_t2) =
        timed(|| task_vault.list_tasks(&tq, None, 100).unwrap().tasks.len());
    let (rep_tasks, rep_t2a) = timed(|| task_vault.list_tasks(&tq, None, 100).unwrap().tasks.len());
    let (_, rep_t2b) = timed(|| task_vault.list_tasks(&tq, None, 100).unwrap().tasks.len());
    let rep_t2 = rep_t2a.min(rep_t2b);
    assert_eq!(cold_tasks, 100);
    assert_eq!(rep_tasks, cold_tasks);
    assert!(
        rep_t2 * 4 <= cold_t2,
        "repeat tasks {rep_t2:?} > cold/4 {cold_t2:?}"
    );

    // Bases: cold vs best-of-two repeat. The evaluator reads cached
    // per-note properties/tags/links (no full-text clone, no re-parse of
    // frontmatter/tags/links), so the repeat must also clear cold/4; the
    // cold call still pays the parse-cache build. Measured at build time:
    // cold ~1.0 s vs repeat ~0.05 s on the bench desktop (release), so
    // cold/4 discriminates a cache miss (repeat ~= cold) with headroom.
    let run_base = |v: &Vault| {
        let r = v
            .query_base(Some("All.base"), 0, 1_700_000_000_000, 0)
            .unwrap();
        format!("{r:?}").len()
    };
    let base_vault = Vault::open(root.path()).unwrap();
    let (cold_base, cold_t3) = timed(|| run_base(&base_vault));
    let (rep_base, rep_t3a) = timed(|| run_base(&base_vault));
    let (_, rep_t3b) = timed(|| run_base(&base_vault));
    let rep_t3 = rep_t3a.min(rep_t3b);
    assert_eq!(rep_base, cold_base);
    assert!(
        rep_t3 * 4 <= cold_t3,
        "repeat bases {rep_t3:?} > cold/4 {cold_t3:?}"
    );

    // query_tasks: cold vs best-of-two repeat. The first call routes
    // through the parse cache (heading path per task line cached per
    // stamp); the repeat must clear cold/4 and equal a fresh vault.
    let qt_vault = Vault::open(root.path()).unwrap();
    let (cold_qt, cold_t4) = timed(|| {
        qt_vault
            .query_tasks("not done", Some("2026-01-15"))
            .unwrap()
    });
    let (rep_qt, rep_t4a) = timed(|| {
        qt_vault
            .query_tasks("not done", Some("2026-01-15"))
            .unwrap()
    });
    let (_, rep_t4b) = timed(|| {
        qt_vault
            .query_tasks("not done", Some("2026-01-15"))
            .unwrap()
    });
    let rep_t4 = rep_t4a.min(rep_t4b);
    assert_eq!(cold_qt.tasks.len(), NOTES);
    assert_eq!(
        rep_qt
            .tasks
            .iter()
            .map(|t| (t.path.clone(), t.task.line))
            .collect::<Vec<_>>(),
        cold_qt
            .tasks
            .iter()
            .map(|t| (t.path.clone(), t.task.line))
            .collect::<Vec<_>>()
    );
    assert!(
        cold_qt.tasks.iter().all(|t| t.task.heading.is_some()),
        "query_tasks headings missing on cold call"
    );
    assert!(
        rep_t4 * 4 <= cold_t4,
        "repeat query_tasks {rep_t4:?} > cold/4 {cold_t4:?}"
    );
    assert!(rep_t4 < std::time::Duration::from_secs(5));

    // Freshness: external edit adds a backlink + task + query_task heading;
    // delete removes both.
    let target = root.path().join("a/Note 0000.md");
    let mut f = fs::OpenOptions::new().append(true).open(&target).unwrap();
    writeln!(
        f,
        "Another [[Hub]] link.\n## Fresh heading zzfresh\n- [ ] Fresh task zzfresh #task"
    )
    .unwrap();
    drop(f);
    bump(&target);
    let after_edit = vault.backlinks("Hub.md", usize::MAX).unwrap();
    assert_eq!(
        after_edit.len(),
        NOTES + 1,
        "external edit not seen by backlinks"
    );
    // The fresh task has no due date -> sorts last; page a full walk instead.
    let mut seen_fresh = false;
    let mut cursor = None;
    for _ in 0..40 {
        let page = vault.list_tasks(&tq, cursor.as_deref(), 100).unwrap();
        if page
            .tasks
            .iter()
            .any(|t| t.task.text.contains("Fresh task zzfresh"))
        {
            seen_fresh = true;
            break;
        }
        cursor = page.next_cursor;
        if cursor.is_none() {
            break;
        }
    }
    assert!(seen_fresh, "external edit not seen by tasks");

    let qt_after = vault.query_tasks("not done", Some("2026-01-15")).unwrap();
    let fresh_hit = qt_after
        .tasks
        .iter()
        .find(|t| t.task.text.contains("Fresh task zzfresh"));
    assert!(fresh_hit.is_some(), "external edit not seen by query_tasks");
    assert_eq!(
        fresh_hit.unwrap().task.heading.as_deref(),
        Some("Fresh heading zzfresh")
    );

    fs::remove_file(&target).unwrap();
    let after_del = vault.backlinks("Hub.md", usize::MAX).unwrap();
    assert_eq!(after_del.len(), NOTES - 1, "delete not seen by backlinks");
    let qt_deleted = vault.query_tasks("not done", Some("2026-01-15")).unwrap();
    assert!(
        !qt_deleted
            .tasks
            .iter()
            .any(|t| t.task.text.contains("Fresh task zzfresh")),
        "delete not seen by query_tasks"
    );

    // Rename: old path gone, new path works, backlinks follow the renamed note.
    let renamed = root.path().join("a/Renamed 0002.md");
    fs::rename(root.path().join("a/b/Note 0003.md"), &renamed).unwrap();
    let rb = vault.backlinks("Hub.md", usize::MAX).unwrap();
    assert!(
        rb.iter().any(|b| b.path == "a/Renamed 0002.md"),
        "rename not seen"
    );
    assert!(
        !rb.iter().any(|b| b.path == "a/b/Note 0003.md"),
        "stale path after rename"
    );
    let qt_renamed = vault.query_tasks("not done", Some("2026-01-15")).unwrap();
    assert!(
        qt_renamed
            .tasks
            .iter()
            .any(|t| t.path == "a/Renamed 0002.md"),
        "rename not seen by query_tasks"
    );
    assert!(
        !qt_renamed
            .tasks
            .iter()
            .any(|t| t.path == "a/b/Note 0003.md"),
        "stale path after rename in query_tasks"
    );

    // Equality vs a fresh (uncached) vault over the final tree.
    let fresh_vault = Vault::open(root.path()).unwrap();
    let a = vault.backlinks("Hub.md", usize::MAX).unwrap();
    let b = fresh_vault.backlinks("Hub.md", usize::MAX).unwrap();
    assert_eq!(a.len(), b.len());
    for (x, y) in a.iter().zip(&b) {
        assert_eq!(x.path, y.path);
        assert_eq!(x.revision, y.revision);
        assert_eq!(x.link.start_byte, y.link.start_byte);
    }
    let ta = vault.list_tasks(&tq, None, 100).unwrap().tasks;
    let tb = fresh_vault.list_tasks(&tq, None, 100).unwrap().tasks;
    assert_eq!(ta.len(), tb.len());
    for (x, y) in ta.iter().zip(&tb) {
        assert_eq!(x.path, y.path);
        assert_eq!(x.revision, y.revision);
        assert_eq!(x.task.text, y.task.text);
        assert_eq!(x.task.start_byte, y.task.start_byte);
    }

    let qa = vault.query_tasks("not done", Some("2026-01-15")).unwrap();
    let qb = fresh_vault
        .query_tasks("not done", Some("2026-01-15"))
        .unwrap();
    assert_eq!(qa.tasks.len(), qb.tasks.len());
    for (x, y) in qa.tasks.iter().zip(&qb.tasks) {
        assert_eq!(x.path, y.path);
        assert_eq!(x.revision, y.revision);
        assert_eq!(x.task.text, y.task.text);
        assert_eq!(x.task.heading, y.task.heading);
    }

    let ba = vault
        .query_base(Some("All.base"), 0, 1_700_000_000_000, 0)
        .unwrap();
    let bb = fresh_vault
        .query_base(Some("All.base"), 0, 1_700_000_000_000, 0)
        .unwrap();
    assert_eq!(
        format!("{ba:?}"),
        format!("{bb:?}"),
        "cached bases != fresh bases"
    );
}
