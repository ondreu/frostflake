//! Warm merge timing over the step 2 synthetic vault: one three-way merge per
//! note, with two disjoint word edits on the same prose line. Run with
//! `--release`: `cargo run -p pkm-core --release --example merge_bench`.

use std::time::Instant;

use pkm_core::merge;

const NOTES: usize = 500;

fn note(index: usize) -> String {
    format!(
        "# Note {index}\n\nThe pump is noisy and the valve sticks at step {}.\n\n```\n# not a heading [[not a link]]\n- [ ] not a task\n```\n\n<!-- a comment -->\n\nClosing prose with `code` and more words to index.\n",
        index % 17
    )
}

fn main() {
    let notes: Vec<String> = (0..NOTES).map(note).collect();
    let mut best = f64::MAX;
    for _ in 0..4 {
        let start = Instant::now();
        let mut count = 0usize;
        for source in &notes {
            let ours = source.replacen("noisy", "loud", 1);
            let theirs = source.replacen("sticks", "seizes", 1);
            match merge::merge3(source, &ours, &theirs) {
                merge::Merge::Clean(text) => {
                    assert!(text.contains("The pump is loud and the valve seizes"));
                    count += 1;
                }
                merge::Merge::Conflict => panic!("a plain prose merge conflicted"),
            }
        }
        assert_eq!(count, NOTES);
        best = best.min(start.elapsed().as_secs_f64() * 1e3);
    }
    println!("notes {NOTES}");
    println!("merge warm {best:.1} ms");
}
