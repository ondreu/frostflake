//! Reads `{"documents": [...], "queries": [...]}` on stdin and writes the same
//! shape with vectors, for parity checks against `scripts/local_embeddings.py`.
//! Usage: `cargo run --release -p pkm-embed --example embed_json -- <model cache>`

use std::io::{self, Read};
use std::path::PathBuf;
use std::time::Instant;

use pkm_embed::{Embedder, Role, SNOWFLAKE_ARCTIC_EMBED_XS};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cache = PathBuf::from(
        std::env::args()
            .nth(1)
            .ok_or("usage: embed_json <model cache>")?,
    );
    let mut input = String::new();
    io::stdin().read_to_string(&mut input)?;
    let request: serde_json::Value = serde_json::from_str(&input)?;
    let started = Instant::now();
    let embedder = Embedder::open(&SNOWFLAKE_ARCTIC_EMBED_XS, &cache)?;
    let load_ms = started.elapsed().as_secs_f64() * 1000.0;
    let mut timings = Vec::new();
    let mut run = |key: &str, role: Role| -> Result<Vec<Vec<f32>>, Box<dyn std::error::Error>> {
        let mut vectors = Vec::new();
        for text in request[key].as_array().ok_or("expected an array")? {
            let begin = Instant::now();
            vectors.push(embedder.embed(text.as_str().ok_or("expected text")?, role)?);
            timings.push(begin.elapsed().as_secs_f64() * 1000.0);
        }
        Ok(vectors)
    };
    let documents = run("documents", Role::Document)?;
    let queries = run("queries", Role::Query)?;
    timings.sort_by(f64::total_cmp);
    let p50 = timings.get(timings.len() / 2).copied().unwrap_or_default();
    println!(
        "{}",
        serde_json::json!({
            "model": SNOWFLAKE_ARCTIC_EMBED_XS.version(),
            "load_ms": load_ms,
            "p50_ms": p50,
            "documents": documents,
            "queries": queries,
        })
    );
    Ok(())
}
