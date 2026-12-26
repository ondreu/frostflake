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
//! `base_change` adds a line to one note of the synthetic
//! vault and takes it out again.
//! Set BENCH_ONLY to a list of names (`start,tasks`) to do only those.

use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use pkm_retrieval::bases::{Ask, PageAsk, Window};
use pkm_retrieval::find::FindRequest;
use pkm_retrieval::graph::GraphOptions;
use pkm_vault_fs::{BaseClock, BaseSource, Vault};

fn memory(field: &str) -> u64 {
    fs::read_to_string("/proc/self/status")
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
    let wanted = |name: &str| only.is_empty() || only.split(',').any(|one| one == name);
    let step = |name: &str, times: usize, work: &mut dyn FnMut() -> String| {
        if !wanted(name) {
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
    // What a window asks while a person opens a base, sorts it, looks for a
    // word, scrolls, and changes one note.
    let clock = BaseClock {
        now_ms: 1_700_000_000_000,
        utc_offset_minutes: 60,
    };
    let base = |source: Option<&str>, ask: Ask, changed: Option<&[String]>| {
        let given = BaseSource {
            source: source.map(str::to_owned),
            this: None,
        };
        vault
            .ask_base(None, &given, &ask, clock, changed, &|| false)
            .expect("base")
    };
    let first = || Ask {
        rows: 200,
        properties: true,
        ..Ask::default()
    };
    step("base_open", 2, &mut || {
        let answer = base(None, first(), None);
        let json = serde_json::to_string(&answer).expect("json");
        format!("{} rows, {} bytes to the window", answer.total, json.len())
    });
    let sorted = "filters: file.ext == \"md\"\nformulas:\n  days: (today() - file.ctime).days\nviews:\n  - type: table\n    order: [file.name, status, formula.days]\n    sort:\n      - property: due\n        direction: DESC\n      - property: file.mtime\n        direction: ASC\n    groupBy: status\n    summaries:\n      status: Unique\n";
    let mut id = String::new();
    step("base_sort", 2, &mut || {
        let answer = base(Some(sorted), first(), Some(&[]));
        id = answer.id.clone().unwrap_or_default();
        format!("{} groups, {} rows", answer.group_count, answer.total)
    });
    step("base_find", 2, &mut || {
        let search = Ask {
            search: "note 0012".into(),
            ..first()
        };
        format!("{} found", base(Some(sorted), search, Some(&[])).shown)
    });
    step("base_scroll", 2, &mut || {
        let mut rows = 0;
        for from in (0..200_000).step_by(1000) {
            let windows = vec![Window {
                group: 0,
                from,
                count: 100,
            }];
            let ask = PageAsk {
                windows,
                ..PageAsk::default()
            };
            let page = vault.base_page(&id, &ask).expect("still kept");
            rows += page.windows[0].rows.len();
        }
        format!("{rows} rows in 200 pages")
    });
    let edited = Path::new(root).join(&hub);
    if wanted("base_change") && edited.is_file() {
        let source = fs::read(&edited).expect("note");
        let named = [hub.clone()];
        for (text, changed) in [
            ([&source[..], b"\n"].concat(), Some(&named[..])),
            (source, None),
        ] {
            fs::write(&edited, text).expect("write");
            step("base_change", 1, &mut || {
                let answer = base(Some(sorted), first(), changed);
                let told = if changed.is_some() {
                    ", told which"
                } else {
                    ""
                };
                format!("{} rows{told}", answer.total)
            });
        }
    }
    // Every row at once, as an export or an old window asks for.
    step("base", 1, &mut || {
        let rows = vault
            .query_base(None, 0, 1_700_000_000_000, 0)
            .expect("base");
        format!("{} groups", rows.groups.len())
    });
    println!("peak\t\t{}\t", memory("VmHWM:"));
}
