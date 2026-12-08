//! Per-keystroke cost of the windowed reparse on a 5,000-line note.
//! Ignored: run once with `cargo test --release -p pkm-core --test reparse_bench -- --ignored --nocapture`.

use pkm_syntax::parsed::Parsed;
use pkm_syntax::reparse::{Edit, reparse};

fn note(lines: usize) -> String {
    let mut text = String::with_capacity(lines * 48);
    for index in 0..lines {
        text.push_str(&format!(
            "Line {index} mentions a pump and a [[Link|label]] with #tag/{index}.\n\n"
        ));
    }
    text
}

fn percentile(samples: &mut [f64], fraction: f64) -> f64 {
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let index = ((samples.len() - 1) as f64 * fraction).round() as usize;
    samples[index]
}

fn measure(edits: &[(usize, &str)], parsed: &Parsed) -> (Vec<f64>, Vec<usize>) {
    let mut times = Vec::new();
    let mut windows = Vec::new();
    for (offset, text) in edits {
        let start = std::time::Instant::now();
        let result = reparse(
            parsed,
            Edit {
                start: *offset,
                end: *offset,
                replacement: text,
            },
        );
        times.push(start.elapsed().as_secs_f64() * 1000.0);
        if !result.full {
            windows.push(result.window.len());
        }
    }
    (times, windows)
}

#[test]
#[ignore]
fn bench_windowed_reparse() {
    let source = note(5_000);
    let parsed = Parsed::new(&source);
    let mut offsets = Vec::new();
    let mut at = 0;
    while at < source.len() {
        offsets.push(at);
        at += 48;
    }
    // Type one ASCII character inside a paragraph: the windowed path.
    let windowed: Vec<(usize, &str)> = offsets.iter().map(|o| (*o, "x")).collect();
    let (mut inside, windows) = measure(&windowed, &parsed);
    // Insert a block-starting character: the full-parse path.
    let falling: Vec<(usize, &str)> = offsets.iter().map(|o| (*o, "|")).collect();
    let (mut outside, _) = measure(&falling, &parsed);
    println!(
        "windowed n={} ({} windowed) p50 {:.3} ms p95 {:.3} ms",
        inside.len(),
        windows.len(),
        percentile(&mut inside, 0.5),
        percentile(&mut inside, 0.95),
    );
    if !windows.is_empty() {
        println!(
            "window bytes p50 {} p95 {} max {}",
            percentile(
                &mut windows.iter().map(|w| *w as f64).collect::<Vec<_>>(),
                0.5
            ) as usize,
            percentile(
                &mut windows.iter().map(|w| *w as f64).collect::<Vec<_>>(),
                0.95
            ) as usize,
            windows.iter().max().unwrap(),
        );
    }
    println!(
        "fallback n={} p50 {:.3} ms p95 {:.3} ms",
        outside.len(),
        percentile(&mut outside, 0.5),
        percentile(&mut outside, 0.95),
    );
    // Share of random edits that fall back: characters that can start blocks.
    let pieces = ["x", " ", "\n", "|", "#", "`", "-", ">", "*", "[", "]"];
    let mut fallback = 0;
    let mut total = 0;
    for (index, offset) in offsets.iter().enumerate() {
        let text = pieces[index % pieces.len()];
        if text == "x" || text == " " {
            // ASCII prose insertions stay in the window when the guard allows.
        }
        let result = reparse(
            &parsed,
            Edit {
                start: *offset,
                end: *offset,
                replacement: text,
            },
        );
        total += 1;
        if result.full {
            fallback += 1;
        }
    }
    println!(
        "fallback share {:.1}% ({} of {})",
        100.0 * fallback as f64 / total as f64,
        fallback,
        total
    );
    println!("note bytes {}", source.len());
}
