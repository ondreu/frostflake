//! Per-keystroke cost of planning a transaction and reparsing, on the
//! 5,000-line note of `reparse_bench.rs`.
//! Ignored: run once with `cargo test --release -p pkm-core --test transaction_bench -- --ignored --nocapture`.

use pkm_core::blocks::{blocks, unit_hash};
use pkm_core::transaction::{Step, plan_transaction};
use pkm_syntax::offset::utf16_at;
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
    samples[((samples.len() - 1) as f64 * fraction).round() as usize]
}

#[test]
#[ignore]
fn bench_plan_transaction_and_reparse() {
    let source = note(5_000);
    let parsed = Parsed::new(&source);
    let units = blocks(&source);
    // One step per position, every 48 bytes: the editor's side (the unit's
    // hash and the UTF-16 offset) is prepared outside the timing.
    let mut steps = Vec::new();
    let mut at = 0;
    while at < source.len() {
        let unit = units
            .iter()
            .find(|unit| unit.start <= at && at < unit.end)
            .unwrap();
        let utf16 = utf16_at(&source, at).unwrap();
        steps.push(Step {
            unit_hash: unit_hash(&source, unit),
            start_utf16: utf16,
            end_utf16: utf16,
            text: "x".into(),
        });
        at += 48;
    }
    let (mut plan, mut total) = (Vec::new(), Vec::new());
    for step in &steps {
        let started = std::time::Instant::now();
        let patches = plan_transaction(&source, std::slice::from_ref(step)).unwrap();
        plan.push(started.elapsed().as_secs_f64() * 1000.0);
        let patch = &patches[0];
        let _ = reparse(
            &parsed,
            Edit {
                start: patch.start_byte,
                end: patch.end_byte,
                replacement: &patch.replacement,
            },
        );
        total.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    println!(
        "{} bytes, n={}: plan p50 {:.3} ms p95 {:.3} ms; plan+reparse p50 {:.3} ms p95 {:.3} ms",
        source.len(),
        steps.len(),
        percentile(&mut plan, 0.5),
        percentile(&mut plan, 0.95),
        percentile(&mut total, 0.5),
        percentile(&mut total, 0.95),
    );
}
