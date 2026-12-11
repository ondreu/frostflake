//! Warm timing of the metadata consumers over a synthetic vault: the whole
//! note graph, then a per-note pass of tags, links, and tasks the way the
//! task list, search, and listing do it. Run with `--release` for the record:
//! `cargo run -p pkm-retrieval --release --example vault_bench`.

use std::time::Instant;

use pkm_retrieval::graph::{self, GraphNote, GraphOptions};

const NOTES: usize = 500;

fn note(index: usize) -> String {
    let topic = index % 37;
    let mut text = format!("---\ntags: [topic/{topic}, shared]\n---\n# Note {index}\n\n");
    text.push_str(&format!("## Part {topic}\n\n"));
    text.push_str("The pump is noisy and the valve sticks. See [[Note ");
    text.push_str(&format!(
        "{}]] and [the plan](Note%20{}.md).\n\n",
        (index + 1) % NOTES,
        (index + 2) % NOTES
    ));
    text.push_str(&format!(
        "A #inline/tag{} and a #shared tag.\n\n",
        index % 11
    ));
    text.push_str(&format!(
        "- [{}] Task {index} due 2026-12-15\n\n",
        if index.is_multiple_of(3) { "x" } else { " " }
    ));
    text.push_str("```\n# not a heading [[not a link]]\n- [ ] not a task\n```\n\n");
    text.push_str("### Close\n\nClosing prose with `code` and more words to index.\n");
    text
}

fn notes() -> Vec<GraphNote> {
    (0..NOTES)
        .map(|index| GraphNote {
            path: format!("Folder/Note {index}.md"),
            text: note(index),
        })
        .collect()
}

fn main() {
    let notes = notes();
    let options = GraphOptions {
        limit: 1000,
        ..GraphOptions::default()
    };

    // Warm every path once, then measure the best of three.
    let mut best_graph = f64::MAX;
    let mut best_pass = f64::MAX;
    for _ in 0..4 {
        let start = Instant::now();
        let built = graph::build(&notes, &options);
        let graph_ms = start.elapsed().as_secs_f64() * 1e3;
        assert!(built.nodes.len() >= NOTES);

        let start = Instant::now();
        let mut count = 0usize;
        for note in &notes {
            count += pkm_retrieval::metadata::tags(&note.text).len();
            count += pkm_retrieval::metadata::links(&note.text).len();
            count += pkm_retrieval::metadata::tasks(&note.text).len();
        }
        let pass_ms = start.elapsed().as_secs_f64() * 1e3;
        assert!(count > NOTES);
        best_graph = best_graph.min(graph_ms);
        best_pass = best_pass.min(pass_ms);
    }
    println!("notes {NOTES}");
    println!("graph warm {best_graph:.1} ms");
    println!("metadata pass warm {best_pass:.1} ms");
}
