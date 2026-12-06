//! Retrieval-level parity of Rust embeddings with the Python evaluation.
//!
//! Embeds the golden passages and queries with tract, fuses them with the
//! golden BM25 scores, and compares the hybrid rankings and Hit@3 / MRR@10 on
//! the fixture labels with the rankings from the Python cosines.
//! Usage: `cargo run --release -p pkm-embed --example golden_check -- <model cache>`

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use pkm_embed::{Embedder, Role, SNOWFLAKE_ARCTIC_EMBED_XS, cosine};
use pkm_retrieval::{DENSE_SHARE, duplicate_key, fuse_zscore};
use serde_json::Value;

fn load(name: &str) -> Result<Value, Box<dyn std::error::Error>> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/fixtures")
        .join(name);
    Ok(serde_json::from_str(&fs::read_to_string(path)?)?)
}

fn ranking(mut scored: Vec<(f64, &str, String)>) -> Vec<String> {
    scored.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.cmp(b.1)));
    let mut seen = HashSet::new();
    scored
        .into_iter()
        .filter(|(_, _, key)| seen.insert(key.clone()))
        .map(|(_, id, _)| id.to_owned())
        .take(20)
        .collect()
}

/// Hit@3 and reciprocal rank at 10 of the first passage whose duplicate key is relevant.
fn assess(
    ranking: &[String],
    relevant: &HashSet<String>,
    keys: &HashMap<String, String>,
) -> (bool, f64) {
    let rank = ranking
        .iter()
        .take(10)
        .position(|id| relevant.contains(&keys[id]));
    (
        rank.is_some_and(|r| r < 3),
        rank.map_or(0.0, |r| 1.0 / (r as f64 + 1.0)),
    )
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cache = PathBuf::from(
        std::env::args()
            .nth(1)
            .ok_or("usage: golden_check <model cache>")?,
    );
    let embedder = Embedder::open(&SNOWFLAKE_ARCTIC_EMBED_XS, &cache)?;
    let golden = load("rag_golden_scores.json")?;
    for expected in golden["fixtures"].as_array().ok_or("fixtures")? {
        let name = expected["fixture"].as_str().ok_or("name")?;
        let fixture = load(name)?;
        let notes = fixture["notes"].as_object().ok_or("notes")?;
        let started = Instant::now();
        let mut vectors = HashMap::new();
        let mut keys = HashMap::new();
        for passage in expected["passages"].as_array().ok_or("passages")? {
            let id = passage["id"].as_str().ok_or("id")?.to_owned();
            let source = notes[passage["path"].as_str().ok_or("path")?]
                .as_str()
                .ok_or("note")?;
            let start = passage["start"].as_u64().ok_or("start")? as usize;
            let end = passage["end"].as_u64().ok_or("end")? as usize;
            keys.insert(id.clone(), duplicate_key(&source[start..end]));
            vectors.insert(
                id,
                embedder.embed(passage["chunk"].as_str().ok_or("chunk")?, Role::Document)?,
            );
        }
        let labels: HashMap<&str, HashSet<String>> = fixture["queries"]
            .as_array()
            .ok_or("queries")?
            .iter()
            .map(|q| {
                let relevant = q["relevant"]
                    .as_array()
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|r| r["text"].as_str())
                            .map(duplicate_key)
                            .collect()
                    })
                    .unwrap_or_default();
                (q["id"].as_str().unwrap_or_default(), relevant)
            })
            .collect();
        let (mut same, mut same_top3, mut answerable, mut max_delta) = (0, 0, 0, 0f64);
        let (mut python_hits, mut rust_hits, mut python_rr, mut rust_rr) = (0, 0, 0.0, 0.0);
        let queries = expected["queries"].as_array().ok_or("queries")?;
        for query in queries {
            let id = query["id"].as_str().ok_or("id")?;
            let vector = embedder.embed(query["text"].as_str().ok_or("text")?, Role::Query)?;
            let bm25 = query["bm25"].as_object().ok_or("bm25")?;
            let golden_cosine = query["cosine"].as_object().ok_or("cosine")?;
            let ids: Vec<&str> = golden_cosine.keys().map(String::as_str).collect();
            let keyword: Vec<f64> = ids
                .iter()
                .map(|id| bm25.get(*id).and_then(Value::as_f64).unwrap_or(0.0))
                .collect();
            let rust: Vec<f32> = ids
                .iter()
                .map(|id| cosine(&vector, &vectors[*id]))
                .collect();
            let python: Vec<f32> = ids
                .iter()
                .map(|id| golden_cosine[*id].as_f64().unwrap_or(0.0) as f32)
                .collect();
            for (a, b) in rust.iter().zip(&python) {
                max_delta = max_delta.max(f64::from((a - b).abs()));
            }
            let rank = |dense: &[f32]| {
                ranking(
                    fuse_zscore(&keyword, dense, DENSE_SHARE)
                        .into_iter()
                        .zip(&ids)
                        .map(|(score, id)| (score, *id, keys[*id].clone()))
                        .collect(),
                )
            };
            let (from_rust, from_python) = (rank(&rust), rank(&python));
            assert_eq!(
                from_python,
                query["hybrid_ranking"]
                    .as_array()
                    .ok_or("ranking")?
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>(),
                "{name} {id}: golden ranking does not reproduce"
            );
            same += usize::from(from_rust == from_python);
            let top = |r: &[String]| r.iter().take(3).cloned().collect::<HashSet<_>>();
            same_top3 += usize::from(top(&from_rust) == top(&from_python));
            let relevant = &labels[id];
            if !relevant.is_empty() {
                answerable += 1;
                let (hit, rr) = assess(&from_python, relevant, &keys);
                python_hits += usize::from(hit);
                python_rr += rr;
                let (hit, rr) = assess(&from_rust, relevant, &keys);
                rust_hits += usize::from(hit);
                rust_rr += rr;
            }
        }
        let count = queries.len();
        println!(
            "{name}: {count} queries, identical hybrid top-20 {same}/{count}, identical top-3 set {same_top3}/{count}, \
             max |cosine delta| {max_delta:.4}; Hit@3 python {python_hits}/{answerable} rust {rust_hits}/{answerable}; \
             MRR@10 python {:.3} rust {:.3}; embedding took {:.1} s",
            python_rr / answerable as f64,
            rust_rr / answerable as f64,
            started.elapsed().as_secs_f64()
        );
    }
    Ok(())
}
