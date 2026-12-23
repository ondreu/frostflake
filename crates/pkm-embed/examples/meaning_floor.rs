//! Where "found by meaning" should end: for each question of the retrieval
//! fixtures, the similarity of the notes that answer it and of the best that
//! do not. The two constants in `pkm_retrieval::find` come from its table.
//! Usage: `cargo run --release -p pkm-embed --example meaning_floor -- <model cache>`

use std::path::{Path, PathBuf};

use pkm_embed::{Embedder, Role, SNOWFLAKE_ARCTIC_EMBED_XS, cosine};
use pkm_retrieval::find::{FindFile, FindIndex};
use serde_json::Value;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cache = PathBuf::from(std::env::args().nth(1).ok_or("give the model cache")?);
    let model = Embedder::open(&SNOWFLAKE_ARCTIC_EMBED_XS, &cache)?;
    // For each question: whether each note answers it, nearest first.
    let mut questions: Vec<Vec<(f32, bool)>> = Vec::new();
    for name in ["rag_english_dev.json", "rag_english_dev2.json"] {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../scripts/fixtures")
            .join(name);
        let fixture: Value = serde_json::from_str(&std::fs::read_to_string(path)?)?;
        let mut index = FindIndex::new();
        let mut passages = Vec::new();
        for (path, source) in fixture["notes"].as_object().ok_or("no notes")? {
            index.upsert(FindFile {
                path,
                source: source.as_str(),
                modified: None,
            });
            for passage in index.passages(path) {
                if !passage.brief {
                    passages.push((path, model.embed(&passage.chunk, Role::Document)?));
                }
            }
        }
        for question in fixture["queries"].as_array().ok_or("no queries")? {
            let text = question["text"].as_str().ok_or("no text")?;
            let query = model.embed(text, Role::Query)?;
            let mut notes: Vec<(f32, &str)> = Vec::new();
            for (path, vector) in &passages {
                let score = cosine(&query, vector);
                match notes.iter_mut().find(|(_, of)| of == path) {
                    Some(note) => note.0 = note.0.max(score),
                    None => notes.push((score, path.as_str())),
                }
            }
            notes.sort_by(|a, b| b.0.total_cmp(&a.0));
            let answers = |path: &str| {
                question["relevant"]
                    .as_array()
                    .is_some_and(|all| all.iter().any(|hit| hit["path"] == path))
            };
            println!(
                "{:<44} {}",
                text.chars().take(44).collect::<String>(),
                notes
                    .iter()
                    .take(5)
                    .map(|(score, path)| format!(
                        "{}{score:.2}",
                        if answers(path) { "+" } else { " " }
                    ))
                    .collect::<Vec<_>>()
                    .join(" ")
            );
            questions.push(
                notes
                    .iter()
                    .map(|(score, path)| (*score, answers(path)))
                    .collect(),
            );
        }
    }
    println!(
        "floor spread  answers kept   other notes per question   questions without an answer that show none"
    );
    for floor in [0.2_f32, 0.25, 0.3, 0.35, 0.4, 0.45] {
        for spread in [0.05, 0.08, 0.1, 0.15] {
            let (mut kept, mut answers, mut others, mut quiet, mut without) = (0, 0, 0, 0, 0);
            for notes in &questions {
                let least = floor.max(notes[0].0 - spread);
                let shown: Vec<_> = notes.iter().filter(|(score, _)| *score >= least).collect();
                let all = notes.iter().filter(|(_, answer)| *answer).count();
                answers += all;
                kept += shown.iter().filter(|(_, answer)| *answer).count();
                others += shown.iter().filter(|(_, answer)| !*answer).count();
                if all == 0 {
                    without += 1;
                    quiet += usize::from(shown.is_empty());
                }
            }
            println!(
                "{floor:.2}  {spread:.2}    {kept}/{answers}   {:.1}   {quiet}/{without}",
                others as f32 / questions.len() as f32
            );
        }
    }
    Ok(())
}
