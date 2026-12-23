//! Times the note search on a folder: `find_bench FOLDER [QUERY…]`.
use std::path::Path;
use std::time::Instant;

use pkm_retrieval::find::{FindFile, FindIndex, FindRequest};

fn collect(folder: &Path, prefix: &str, notes: &mut Vec<(String, String)>) {
    for entry in std::fs::read_dir(folder).unwrap().flatten() {
        let name = format!("{prefix}{}", entry.file_name().to_string_lossy());
        if entry.path().is_dir() {
            collect(&entry.path(), &format!("{name}/"), notes);
        } else if name.ends_with(".md")
            && let Ok(source) = std::fs::read_to_string(entry.path())
        {
            notes.push((name, source));
        }
    }
}

fn main() {
    let mut arguments = std::env::args().skip(1);
    let folder = arguments.next().expect("a folder");
    let mut notes = Vec::new();
    collect(Path::new(&folder), "", &mut notes);
    let start = Instant::now();
    let mut index = FindIndex::new();
    for (path, source) in &notes {
        index.upsert(FindFile {
            path,
            source: Some(source),
            modified: None,
        });
    }
    println!("indexed {} notes in {:?}", index.len(), start.elapsed());
    for query in arguments {
        let start = Instant::now();
        let page = index
            .find(
                &FindRequest {
                    query: query.clone(),
                    ..FindRequest::default()
                },
                |_| true,
            )
            .unwrap();
        println!(
            "{query:?}: {} of {} in {:?}",
            page.hits.len(),
            page.total,
            start.elapsed()
        );
    }
}
