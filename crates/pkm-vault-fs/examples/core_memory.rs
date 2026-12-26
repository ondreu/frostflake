//! What the core of the desktop app holds of a large vault (one-shot, not a CI
//! gate): after the start, with a database open, with several asked at once,
//! and while the search model reads.
//!
//! Usage: core_memory VAULT_DIR INDEX_DIR [SECONDS_OF_THE_MODEL]
//!
//! The model is a stand-in as quick as nothing, with vectors of the real size,
//! so that a minute shows what hours of the real one leave in memory. Prints
//! `name<TAB>ms<TAB>resident MB<TAB>peak MB<TAB>detail`. Synthetic vaults only.
//! Set `PKM_BENCH_STEPS` to a list of names to do only those.

use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use pkm_retrieval::PassageEmbedder;
use pkm_retrieval::bases::Ask;
use pkm_retrieval::find::FindRequest;
use pkm_retrieval::graph::GraphOptions;
use pkm_retrieval::similar::SimilarOptions;
use pkm_vault_fs::{BaseClock, BaseSource, ListKind, TaskAsk, Vault};

fn memory(field: &str) -> u64 {
    fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|status| {
            let line = status.lines().find(|line| line.starts_with(field))?;
            line.split_whitespace().nth(1)?.parse::<u64>().ok()
        })
        .unwrap_or(0)
        / 1024
}

/// Vectors of the model's size, made from the text alone.
struct StandIn;

impl PassageEmbedder for StandIn {
    fn version(&self) -> String {
        "stand-in".into()
    }
    fn embed_query(&self, text: &str) -> Result<Vec<f32>, String> {
        self.embed_document(text)
    }
    fn embed_document(&self, text: &str) -> Result<Vec<f32>, String> {
        let mut seed = text.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
            (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
        });
        let mut vector: Vec<f32> = (0..DIMENSIONS)
            .map(|_| {
                seed ^= seed << 13;
                seed ^= seed >> 7;
                seed ^= seed << 17;
                (seed % 2000) as f32 / 1000.0 - 1.0
            })
            .collect();
        let norm = vector.iter().map(|value| value * value).sum::<f32>().sqrt();
        vector.iter_mut().for_each(|value| *value /= norm);
        Ok(vector)
    }
}
const DIMENSIONS: usize = 384;

/// The database view of the app: the first rows of all notes, as JSON.
fn database(vault: &Vault) -> String {
    let clock = BaseClock {
        now_ms: 1_700_000_000_000,
        utc_offset_minutes: 60,
    };
    let ask = Ask {
        rows: 200,
        properties: true,
        ..Ask::default()
    };
    let answer = vault
        .ask_base(None, &BaseSource::default(), &ask, clock, None, &|| false)
        .expect("base");
    let bytes = serde_json::to_string(&answer).expect("json").len();
    format!("{bytes} bytes to the window")
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let [_, root, index, rest @ ..] = &args[..] else {
        eprintln!("usage: core_memory VAULT_DIR INDEX_DIR [SECONDS_OF_THE_MODEL]");
        std::process::exit(2);
    };
    let seconds = rest
        .first()
        .map_or(30, |text| text.parse().expect("seconds"));
    let only = std::env::var("PKM_BENCH_STEPS").unwrap_or_default();
    let step = |name: &str, work: &mut dyn FnMut() -> String| {
        if !only.is_empty() && only.split(',').all(|one| one != name) {
            return;
        }
        // The peak from here on.
        let _ = fs::write("/proc/self/clear_refs", "5");
        let started = Instant::now();
        let detail = work();
        let ms = started.elapsed().as_millis();
        let (now, peak) = (memory("VmRSS:"), memory("VmHWM:"));
        println!("{name}\t{ms}\t{now}\t{peak}\t{detail}");
    };
    let vault = Vault::open(Path::new(root)).expect("open vault");
    vault.keep_index(Path::new(index)).expect("index folder");
    step("start", &mut || {
        while vault
            .read_ahead_for(Duration::from_millis(200))
            .expect("read")
            .is_some()
        {}
        let ask = FindRequest {
            query: "thermal".into(),
            ..FindRequest::default()
        };
        let found = vault.find_notes(&ask, Duration::from_millis(200));
        format!("{} hits", found.expect("search").page.total)
    });
    step("database", &mut || database(&vault));
    step("database_again", &mut || database(&vault));
    step("databases_at_once", &mut || {
        std::thread::scope(|scope| {
            let all: Vec<_> = (0..4).map(|_| scope.spawn(|| database(&vault))).collect();
            all.into_iter()
                .for_each(|one| drop(one.join().expect("answer")));
        });
        "4 questions".into()
    });
    let mut read = 0;
    step("model", &mut || {
        if !vault.has_embedder() {
            vault.set_embedder(Arc::new(StandIn));
            vault.persist_vectors(Path::new(index)).expect("vectors");
        }
        let until = Instant::now() + Duration::from_secs(seconds);
        loop {
            let now = vault
                .meaning_step(Duration::from_millis(200))
                .expect("model");
            read = now.done;
            if now.done >= now.total || Instant::now() >= until {
                return format!("{} of {} notes read", now.done, now.total);
            }
        }
    });
    step("meaning", &mut || {
        let ask = FindRequest {
            query: "copper winter".into(),
            ..FindRequest::default()
        };
        let found = vault.find_by_meaning(&ask, true).expect("meaning");
        format!("{} hits", found.map_or(0, |found| found.hits.len()))
    });
    step("passages", &mut || {
        let page = vault.search("which copper winter report", None, 5);
        format!(
            "{} hits, by words and passages",
            page.expect("search").hits.len()
        )
    });
    step("similar", &mut || {
        let ask = FindRequest {
            query: "thermal".into(),
            ..FindRequest::default()
        };
        let found = vault.find_notes(&ask, Duration::from_millis(200));
        let path = &found.expect("search").page.hits[0].path;
        let near = vault.similar_notes(path, 10).expect("similar");
        format!("{} notes like one", near.len())
    });
    step("graph", &mut || {
        let options = GraphOptions::for_app(None, 1);
        let graph = vault.kept_graph(&options).expect("graph");
        format!("{} of {} notes", graph.nodes.len(), graph.total)
    });
    // With an empty filter in the vault every checkbox is a task.
    for name in ["tasks", "tasks_again"] {
        step(name, &mut || {
            let ask = TaskAsk {
                global_filter: vault.task_filter().ok(),
                today: "2026-12-26".into(),
                ..TaskAsk::default()
            };
            let found = vault.find_tasks(&ask).expect("tasks");
            let bytes = serde_json::to_vec(&found).expect("json").len();
            format!(
                "{} of {} tasks, {bytes} bytes",
                found.tasks.len(),
                found.total
            )
        });
    }
    step("tasks_words", &mut || {
        let ask = TaskAsk {
            global_filter: vault.task_filter().ok(),
            words: Some("thermal".into()),
            ..TaskAsk::default()
        };
        format!("{} tasks", vault.find_tasks(&ask).expect("tasks").total)
    });
    step("task_query", &mut || {
        let found = vault.query_tasks("not done\nsort by due", Some("2026-12-26"));
        let found = found.expect("query");
        format!("{} of {} tasks", found.tasks.len(), found.total)
    });
    step("tags", &mut || {
        let tree = vault.tag_tree(None).expect("tags");
        format!("{} bytes", serde_json::to_vec(&tree).expect("json").len())
    });
    step("tag_notes", &mut || {
        let tree = vault.tag_tree(None).expect("tags");
        let name = tree
            .tags
            .first()
            .map(|tag| tag.name.clone())
            .unwrap_or_default();
        format!("{} notes", vault.tag_notes(&name).expect("notes").len())
    });
    step("folder", &mut || {
        let page = vault
            .list_notes("", ListKind::All, None, 200)
            .expect("folder");
        format!("{} entries", page.entries.len())
    });
    step("inbox", &mut || {
        format!(
            "{} groups",
            vault.list_inbox().map(|all| all.len()).unwrap_or(0)
        )
    });
    step("pairs", &mut || {
        let pairs = vault.similar_pairs(&SimilarOptions::default());
        format!("{} pairs of similar notes", pairs.expect("pairs").len())
    });
    step("everything", &mut || {
        let filter = vault.task_filter().expect("filter");
        let tasks = vault.index_tasks(Some(&filter)).expect("tasks").len();
        let tags = vault.tag_tree(None).expect("tags").tags.len();
        database(&vault);
        format!("{tasks} tasks, {tags} tags and a database")
    });
}
