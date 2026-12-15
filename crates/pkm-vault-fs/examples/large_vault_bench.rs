//! Large-vault benchmark harness (one-shot, not a CI gate).
//!
//! Usage: large_vault_bench VAULT_DIR
//!
//! Measures, in release builds through the shared core (`pkm-vault-fs`):
//! cold open, warm open, three full-text searches, backlinks of the hub
//! note (twice: the repeat is served by the parse cache), a tasks query
//! (twice), a Bases view (twice), a rename of the hub (linked from
//! ~500 notes), and a single-note save. Prints one line per measurement:
//! `name<TAB>ms<TAB>detail`. Peak RSS (VmHWM) is sampled from
//! /proc/self/status at the end and printed as `peak_rss_kb`.
//!
//! The rename and save run last because they mutate the vault; run each
//! measurement on a fresh copy of the generated vault.

use std::path::Path;
use std::process::exit;
use std::time::Instant;

use pkm_vault_fs::{BatchItem, BatchOperation, BatchRequest, TaskQuery, TaskStateFilter, Vault};

fn peak_rss_kb() -> u64 {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|status| {
            status
                .lines()
                .find(|line| line.starts_with("VmHWM:"))
                .and_then(|line| line.split_whitespace().nth(1))
                .and_then(|value| value.parse::<u64>().ok())
        })
        .unwrap_or(0)
}

fn report(name: &str, started: Instant, detail: &str) {
    println!(
        "{name}\t{}\t{detail}",
        started.elapsed().as_secs_f64() * 1000.0
    );
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 2 {
        eprintln!("usage: {} VAULT_DIR", args[0]);
        exit(2);
    }
    let root = Path::new(&args[1]);
    let state_dir = std::env::temp_dir().join(format!("large-vault-bench-{}", std::process::id()));
    std::fs::create_dir_all(&state_dir).expect("batch state dir");

    // Cold open: Vault::open is lazy (no reads), so also time the first
    // directory listing, which is what discovers the vault.
    let t = Instant::now();
    let vault = Vault::open_with_batch_state(root, &state_dir).expect("open vault");
    let paths = vault.list_paths().expect("list paths");
    report("cold_open", t, &format!("{} paths", paths.len()));

    // Warm open: a second handle on the same vault.
    let t = Instant::now();
    let warm = Vault::open_with_batch_state(root, &state_dir).expect("warm open");
    let warm_paths = warm.list_paths().expect("warm list");
    report("warm_open", t, &format!("{} paths", warm_paths.len()));
    drop(warm);

    // Full-text search (BM25 path; no embedder is configured here).
    for query in [
        "thermal measurements",
        "committee workshop",
        "garden irrigation",
    ] {
        let t = Instant::now();
        let page = vault.search(query, None, 20).expect("search");
        report("search", t, &format!("{query:?} hits={}", page.hits.len()));
    }
    // Second search of the same query (term cache warm).
    let t = Instant::now();
    let page = vault
        .search("thermal measurements", None, 20)
        .expect("search2");
    report("search_repeat", t, &format!("hits={}", page.hits.len()));

    // Backlinks of the hub note (linked from the first 500 notes), twice:
    // the repeat is served by the stamp-keyed parse cache.
    let hub = "Alpha/Overview/0/Note 00000.md";
    let t = Instant::now();
    let back = vault.backlinks(hub, 100000).expect("backlinks");
    report("backlinks_hub", t, &format!("{} backlinks", back.len()));
    let t = Instant::now();
    let back = vault.backlinks(hub, 100000).expect("backlinks repeat");
    report(
        "backlinks_hub_repeat",
        t,
        &format!("{} backlinks", back.len()),
    );

    // Tasks query over the whole vault, twice.
    let t = Instant::now();
    let query = TaskQuery {
        folder: None,
        state: TaskStateFilter::Open,
        due_from: None,
        due_to: None,
        tags: &[],
        tag_match: pkm_vault_fs::TagMatch::Descendants,
        global_filter: None,
    };
    let page = vault.list_tasks(&query, None, 100).expect("tasks");
    report("tasks_open", t, &format!("{} tasks", page.tasks.len()));
    let t = Instant::now();
    let page = vault.list_tasks(&query, None, 100).expect("tasks repeat");
    report(
        "tasks_open_repeat",
        t,
        &format!("{} tasks", page.tasks.len()),
    );

    // Bases view over the whole vault, twice.
    let t = Instant::now();
    let result = vault
        .query_base(Some("All tasks.base"), 0, 1_700_000_000_000, 0)
        .expect("base");
    report(
        "base_view",
        t,
        &format!("{:?}", std::mem::size_of_val(&result)),
    );
    let t = Instant::now();
    let result = vault
        .query_base(Some("All tasks.base"), 0, 1_700_000_000_000, 0)
        .expect("base repeat");
    report(
        "base_view_repeat",
        t,
        &format!("{:?}", std::mem::size_of_val(&result)),
    );

    // tasks-query block over the whole vault, twice. The repeat is served
    // by the parse cache (heading paths included); the first call may
    // already be warm from the backlinks scan above (shared cache).
    let t = Instant::now();
    let qt = vault
        .query_tasks("not done", Some("2026-01-15"))
        .expect("query_tasks");
    report("query_tasks", t, &format!("{} tasks", qt.tasks.len()));
    let t = Instant::now();
    let qt = vault
        .query_tasks("not done", Some("2026-01-15"))
        .expect("query_tasks repeat");
    report(
        "query_tasks_repeat",
        t,
        &format!("{} tasks", qt.tasks.len()),
    );

    // Single-note save: append a line to one note via the edit path.
    let note_path = "Beta/Overview/0/Note 00001.md";
    let note = vault.read_note(note_path).expect("read for save");
    let source = note.source().to_owned();
    let revision = note.revision();
    let t = Instant::now();
    vault
        .edit_note(
            note_path,
            revision,
            source.len()..source.len(),
            "\nBenchmark append line.\n",
        )
        .expect("save");
    report("save_one", t, "edit_note append");

    // Rename the hub: preview plans the link updates, apply performs the
    // move and rewrites every inbound link.
    let hub_note = vault.read_note(hub).expect("read hub");
    let hub_revision = hub_note.revision().to_string();
    let new_hub = "Alpha/Overview/0/Hub Renamed.md";
    let t = Instant::now();
    let preview = vault
        .preview_batch(&BatchRequest {
            batch_id: "bench-rename-preview".to_owned(),
            items: vec![BatchItem {
                item_id: "rename".to_owned(),
                path: hub.to_owned(),
                operation: BatchOperation::Move {
                    expected_revision: hub_revision.clone(),
                    new_path: new_hub.to_owned(),
                    link_updates: Vec::new(),
                },
            }],
            reason: None,
            now: None,
            time_zone: None,
        })
        .expect("rename preview");
    let link_updates = preview
        .items
        .iter()
        .find_map(|item| match &item.outcome {
            pkm_vault_fs::PreviewOutcome::WouldApply { link_updates, .. } => {
                Some(link_updates.clone())
            }
            _ => None,
        })
        .unwrap_or_default();
    report(
        "rename_preview",
        t,
        &format!("{} link updates", link_updates.len()),
    );

    let t = Instant::now();
    let result = vault
        .apply_batch(BatchRequest {
            batch_id: "bench-rename".to_owned(),
            items: vec![BatchItem {
                item_id: "rename".to_owned(),
                path: hub.to_owned(),
                operation: BatchOperation::Move {
                    expected_revision: hub_revision,
                    new_path: new_hub.to_owned(),
                    link_updates,
                },
            }],
            reason: None,
            now: None,
            time_zone: None,
        })
        .expect("rename apply");
    report("rename_apply", t, &format!("{:?}", result.items.len()));

    println!("peak_rss_kb\t{}", peak_rss_kb());
}
