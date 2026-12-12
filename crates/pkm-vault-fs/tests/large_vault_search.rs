//! Large-vault search guard (December 12 perf work).
//!
//! Builds a deterministic 2,000-note vault and checks two things:
//!
//! 1. A repeat full-text search over an unchanged vault stays fast. Before
//!    the candidate cache, every search re-read and re-parsed all 10,000
//!    notes (~520 ms on the bench desktop for a repeat query against a
//!    200 ms target). The bound below is generous for CI hardware but far
//!    below the old full-rescan cost at this scale, so a regression to
//!    re-reading every note fails here.
//! 2. An external edit between searches is seen by the next search (the
//!    cache is validated by file stamp, never by path alone), and a note
//!    deleted meanwhile stops matching.

use std::fs;
use std::path::Path;
use std::time::Instant;

use pkm_vault_fs::Vault;

const NOTES: usize = 2000;
/// Backstop for the repeat-search budget, in milliseconds. The real guard
/// is the ratio below (repeat at most a quarter of the cold full parse),
/// which is hardware-independent; this cap only catches pathological
/// slowness. See docs/perf/2026-12-12-large-vault.md.
const REPEAT_BUDGET_MS: u64 = 5000;

/// Writes the deterministic vault: `NOTES` notes in nested folders, each
/// with frontmatter, tags, links, tasks, and searchable prose. Returns the
/// path of the note carrying the unique marker word.
fn build_vault(root: &Path) -> String {
    let marker_path = "Topic0/Sub0/Note 00000.md";
    for i in 0..NOTES {
        let folder = root.join(format!("Topic{}/Sub{}", i % 8, (i / 8) % 6));
        fs::create_dir_all(&folder).unwrap();
        let extra = if i == 0 {
            "\n\nThe zebrafish marker sentence lives only here.\n"
        } else {
            ""
        };
        let text = format!(
            "---\ntitle: Note {i:05}\nstatus: active\ntags:\n  - project/alpha\n---\n\n# Note {i:05}\n\nOrdinary planning prose about schedules and reviews and field tests for note {i}.{extra}\n\nSee [[Note 00001]].\n\n- [ ] Task {i}: do the thing 📅 2026-06-15\n"
        );
        fs::write(folder.join(format!("Note {i:05}.md")), text).unwrap();
    }
    marker_path.to_owned()
}

fn search_names(vault: &Vault, query: &str) -> Vec<String> {
    vault
        .search(query, None, 20)
        .unwrap()
        .hits
        .iter()
        .map(|hit| hit.citation.path.clone())
        .collect()
}

#[test]
fn repeat_search_stays_fast_and_fresh_on_a_large_vault() {
    let root = tempfile::tempdir().unwrap();
    let marker = build_vault(root.path());
    let vault = Vault::open(root.path()).unwrap();

    // Warm the caches with a first search, then time repeats. (The unique
    // word is searched alone: the scorer is OR over terms, so a two-word
    // query would still match on the surviving word.)
    let cold_started = Instant::now();
    let first = search_names(&vault, "zebrafish");
    let cold_ms = cold_started.elapsed().as_millis();
    assert_eq!(first, vec![marker.clone()], "marker note is found cold");

    // Repeat on an unchanged vault: the guard. Best of three, to forgive a
    // loaded CI runner a single scheduling hiccup. With the candidate
    // cache a repeat skips reading and parsing every note, so it runs in
    // a small fraction of the cold search; without the cache a repeat
    // still re-reads and re-parses every note and costs a large fraction
    // of the cold search. Measured on the bench desktop at 2,000 notes
    // (release): cold 122 ms, cached repeat 10 ms, uncached repeat 54 ms
    // against a 155 ms cold. Requiring the repeat to be at most a quarter
    // of the cold search therefore fails if the fixed path regresses by
    // ~3x or more, and does not depend on CI hardware speed.
    let mut best = u128::MAX;
    for _ in 0..3 {
        let started = Instant::now();
        let again = search_names(&vault, "zebrafish");
        best = best.min(started.elapsed().as_millis());
        assert_eq!(again, vec![marker.clone()]);
    }
    assert!(
        best * 4 <= cold_ms.max(1),
        "repeat search over {NOTES} unchanged notes took {best} ms against a {cold_ms} ms cold \
         search; a repeat must skip the full re-read/re-parse (candidate cache)"
    );
    assert!(
        best <= REPEAT_BUDGET_MS as u128,
        "repeat search over {NOTES} unchanged notes took {best} ms (budget {REPEAT_BUDGET_MS} ms)"
    );

    // An external edit is picked up by the next search.
    let marker_file = root.path().join(&marker);
    let edited = fs::read_to_string(&marker_file)
        .unwrap()
        .replace("zebrafish", "quokka");
    fs::write(&marker_file, edited).unwrap();
    assert!(
        search_names(&vault, "zebrafish").is_empty(),
        "the edited-away word no longer matches"
    );
    assert_eq!(
        search_names(&vault, "quokka"),
        vec![marker.clone()],
        "the new word matches after the external edit"
    );

    // A deleted note stops matching.
    fs::remove_file(&marker_file).unwrap();
    assert!(
        search_names(&vault, "quokka").is_empty(),
        "the deleted note no longer matches"
    );
}
