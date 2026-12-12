use pkm_syntax_spike::{events, fingerprint};
use std::io::{self, Read};
use std::time::Instant;

fn main() -> io::Result<()> {
    let mut source = String::new();
    io::stdin().read_to_string(&mut source)?;
    if let Some(repetitions) = std::env::args().nth(1) {
        for _ in 0..repetitions.parse::<usize>().unwrap() {
            let start = Instant::now();
            let (digest, records, limited) = fingerprint(&source).expect("projection failed");
            println!(
                "{digest:016x} {records} {limited} {:.3}",
                start.elapsed().as_secs_f64() * 1000.0
            );
        }
    } else {
        for (event, range) in events(&source) {
            println!("{event:?} {range:?} {:?}", &source[range.clone()]);
        }
    }
    Ok(())
}
