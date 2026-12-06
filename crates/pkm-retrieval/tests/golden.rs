//! Parity with the Python evaluation that chose the default retrieval.
//! `scripts/fixtures/rag_golden_scores.json` comes from `scripts/rag_golden.py`.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

use pkm_retrieval::{Bm25, DENSE_SHARE, duplicate_key, fuse_zscore, parse_note};
use serde_json::Value;

const RANK_DEPTH: usize = 20;

fn load(name: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/fixtures")
        .join(name);
    serde_json::from_str(&fs::read_to_string(path).expect("fixture")).expect("JSON")
}

fn close(left: f64, right: f64) -> bool {
    (left - right).abs() <= 1e-9 * left.abs().max(right.abs()).max(1.0)
}

/// Orders by descending score, then passage ID, keeps the best passage of each
/// duplicate key, and cuts at the evaluation's rank depth.
fn ranking(mut scored: Vec<(f64, String, String)>) -> Vec<String> {
    scored.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let mut seen = HashSet::new();
    scored
        .into_iter()
        .filter(|(_, _, key)| seen.insert(key.clone()))
        .map(|(_, id, _)| id)
        .take(RANK_DEPTH)
        .collect()
}

#[test]
fn passages_bm25_and_hybrid_match_the_python_evaluation() {
    let golden = load("rag_golden_scores.json");
    for expected in golden["fixtures"].as_array().unwrap() {
        let name = expected["fixture"].as_str().unwrap();
        let fixture = load(name);
        let mut passages = Vec::new();
        let mut notes: Vec<_> = fixture["notes"].as_object().unwrap().iter().collect();
        notes.sort_by_key(|(path, _)| *path);
        for (path, source) in notes {
            let note = parse_note(path, source.as_str().unwrap());
            for passage in &note.passages {
                passages.push((
                    format!("{path}:{}", passage.line),
                    path.clone(),
                    passage.start,
                    passage.end,
                    note.chunk_text(passage),
                    duplicate_key(&passage.text),
                ));
            }
        }
        let mut actual: Vec<_> = passages
            .iter()
            .map(|(id, _, start, end, chunk, _)| (id.clone(), *start, *end, chunk.clone()))
            .collect();
        let mut wanted: Vec<_> = expected["passages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| {
                (
                    p["id"].as_str().unwrap().to_owned(),
                    p["start"].as_u64().unwrap() as usize,
                    p["end"].as_u64().unwrap() as usize,
                    p["chunk"].as_str().unwrap().to_owned(),
                )
            })
            .collect();
        actual.sort();
        wanted.sort();
        assert_eq!(actual, wanted, "{name}: passages differ");

        let index = Bm25::new(passages.iter().map(|p| p.4.as_str()));
        for query in expected["queries"].as_array().unwrap() {
            let id = query["id"].as_str().unwrap();
            let folder = query["folder"].as_str();
            let scores = index.scores(query["text"].as_str().unwrap());
            let in_scope: Vec<usize> = (0..passages.len())
                .filter(|&i| folder.is_none_or(|f| passages[i].1.starts_with(&format!("{f}/"))))
                .collect();
            let bm25 = query["bm25"].as_object().unwrap();
            let positive: HashMap<&str, f64> = in_scope
                .iter()
                .filter(|&&i| scores[i] > 0.0)
                .map(|&i| (passages[i].0.as_str(), scores[i]))
                .collect();
            assert_eq!(positive.len(), bm25.len(), "{name} {id}: BM25 hit count");
            for (passage, score) in bm25 {
                let actual = positive.get(passage.as_str()).copied().unwrap_or_default();
                assert!(
                    close(actual, score.as_f64().unwrap()),
                    "{name} {id} {passage}: BM25 {actual} vs {score}"
                );
            }
            let bm25_ranking = ranking(
                in_scope
                    .iter()
                    .filter(|&&i| scores[i] > 0.0)
                    .map(|&i| (scores[i], passages[i].0.clone(), passages[i].5.clone()))
                    .collect(),
            );
            let wanted: Vec<_> = query["bm25_ranking"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_owned())
                .collect();
            assert_eq!(bm25_ranking, wanted, "{name} {id}: BM25 ranking");

            let cosine = query["cosine"].as_object().unwrap();
            let keyword: Vec<f64> = in_scope.iter().map(|&i| scores[i]).collect();
            let dense: Vec<f32> = in_scope
                .iter()
                .map(|&i| cosine[&passages[i].0].as_f64().unwrap() as f32)
                .collect();
            let fused = fuse_zscore(&keyword, &dense, DENSE_SHARE);
            let hybrid = ranking(
                in_scope
                    .iter()
                    .zip(fused)
                    .map(|(&i, score)| (score, passages[i].0.clone(), passages[i].5.clone()))
                    .collect(),
            );
            let wanted: Vec<_> = query["hybrid_ranking"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_owned())
                .collect();
            assert_eq!(hybrid, wanted, "{name} {id}: hybrid ranking");
        }
    }
}
