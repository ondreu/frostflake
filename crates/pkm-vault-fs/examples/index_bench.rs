//! What a start and the everyday scans of a large vault cost, in time and in
//! memory (one-shot, not a CI gate).
//!
//! Usage: index_bench VAULT_DIR [INDEX_DIR]
//!
//! Reads a synthetic vault (`scripts/gen_large_vault.py`) as the desktop app
//! does after it opened one: search until every note is read, some searches,
//! the task list, the whole Flake, the Flake around one note, the links to
//! a note, and a base. Everything but the first line is done twice. With INDEX_DIR the
//! search index is kept there: run it twice for a first and a second start.
//! Prints `name<TAB>ms<TAB>resident MB<TAB>detail`, and the peak at the end.
//! Set BENCH_ONLY to a list of names (`start,tasks`) to do only those.

use std::path::Path;
use std::time::{Duration, Instant};

use pkm_retrieval::find::FindRequest;
use pkm_retrieval::graph::GraphOptions;
use pkm_vault_fs::Vault;

fn memory(field: &str) -> u64 {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|status| {
            status
                .lines()
                .find(|line| line.starts_with(field))
                .and_then(|line| line.split_whitespace().nth(1)?.parse::<u64>().ok())
        })
        .unwrap_or(0)
        / 1024
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let Some(root) = args.get(1) else {
        eprintln!("usage: index_bench VAULT_DIR [INDEX_DIR]");
        std::process::exit(2);
    };
    let only = std::env::var("BENCH_ONLY").unwrap_or_default();
    let step = |name: &str, times: usize, work: &mut dyn FnMut() -> String| {
        if !only.is_empty() && !only.split(',').any(|one| one == name) {
            return;
        }
        for _ in 0..times {
            let started = Instant::now();
            let detail = work();
            let ms = started.elapsed().as_secs_f64() * 1000.0;
            println!("{name}\t{ms:.1}\t{}\t{detail}", memory("VmRSS:"));
        }
    };
    let vault = Vault::open(Path::new(root)).expect("open vault");
    let kept = args.get(2).is_some();
    if let Some(dir) = args.get(2) {
        vault.keep_index(Path::new(dir)).expect("index folder");
    }
    let ask = |query: &str| FindRequest {
        query: query.to_owned(),
        ..FindRequest::default()
    };
    step("read", 1, &mut || loop {
        let reading = vault
            .read_ahead_for(Duration::from_millis(200))
            .expect("read");
        if reading.is_none() {
            return String::new();
        }
    });
    step("start", 1, &mut || loop {
        let found = vault
            .find_notes(&ask("thermal"), Duration::from_millis(200))
            .expect("search");
        if found.reading.is_none() {
            return format!("{} hits, kept {kept}", found.page.total);
        }
    });
    // As fast as a person types; the best of three says what the work costs.
    for query in [
        "t",
        "thermal measurements",
        "note 0012",
        "status:active garden",
    ] {
        step("find", 3, &mut || {
            let found = vault
                .find_notes(&ask(query), Duration::from_millis(200))
                .expect("search");
            format!("{query:?} {} hits", found.page.total)
        });
    }
    let filter = vault.task_filter().expect("task filter");
    step("tasks", 2, &mut || {
        let tasks = vault.index_tasks(Some(&filter)).expect("tasks");
        format!("{} tasks", tasks.len())
    });
    let hub = "Alpha/Overview/0/Note 00000.md".to_owned();
    for (name, center) in [("flake", None), ("flake_of_note", Some(hub.clone()))] {
        step(name, 2, &mut || {
            let graph = vault
                .kept_graph(&GraphOptions::for_app(center.clone(), 1))
                .expect("graph");
            format!("{} of {} notes", graph.nodes.len(), graph.total)
        });
    }
    step("backlinks", 2, &mut || {
        format!(
            "{} links",
            vault.backlinks(&hub, 1000).expect("backlinks").len()
        )
    });
    step("similar", 2, &mut || {
        format!(
            "{} notes",
            vault.similar_notes(&hub, 10).expect("similar").len()
        )
    });
    step("tags", 2, &mut || {
        format!("{} tags", vault.tag_tree(None).expect("tags").tags.len())
    });
    step("base", 2, &mut || {
        let rows = vault
            .query_base(None, 0, 1_700_000_000_000, 0)
            .expect("base");
        format!("{} groups", rows.groups.len())
    });
    println!("peak\t\t{}\t", memory("VmHWM:"));
}
