//! Release-only measurement entry points for the syntax parser.

fn parse_count(source: &str) -> usize {
    let tree = pkm_syntax::parse(std::hint::black_box(source));
    std::hint::black_box(&tree);
    tree.tokens().count()
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    #[unsafe(no_mangle)]
    pub extern "C" fn probe_alloc(len: usize) -> *mut u8 {
        // Match pkm_web: the host initializes the buffer before parsing.
        let mut buffer = Vec::<u8>::with_capacity(len.max(1));
        let ptr = buffer.as_mut_ptr();
        std::mem::forget(buffer);
        ptr
    }

    /// The caller has initialized the buffer from probe_alloc with valid UTF-8.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn probe_parse(ptr: *const u8, len: usize) -> usize {
        // SAFETY: the measurement host provides a readable buffer of this length.
        let bytes = unsafe { std::slice::from_raw_parts(ptr, len) };
        super::parse_count(std::str::from_utf8(bytes).unwrap())
    }

    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn probe_free(ptr: *mut u8, len: usize) {
        // SAFETY: the measurement host passes its original allocation and length.
        drop(unsafe { Vec::from_raw_parts(ptr, 0, len.max(1)) });
    }
}

#[cfg(target_arch = "wasm32")]
fn main() {}

#[cfg(not(target_arch = "wasm32"))]
fn main() -> std::io::Result<()> {
    use std::{io::Read, time::Instant};

    let mut arguments = std::env::args().skip(1);
    let runs = arguments
        .next()
        .expect("run count")
        .parse()
        .expect("integer run count");
    let bytes = arguments
        .next()
        .expect("byte count")
        .parse()
        .expect("integer byte count");
    let primed = arguments.next().as_deref() == Some("primed");

    let start = Instant::now();
    let mut source = String::with_capacity(bytes);
    let allocation = start.elapsed();
    let start = Instant::now();
    std::io::stdin().read_to_string(&mut source)?;
    let input = start.elapsed();
    let initialization = if primed {
        let start = Instant::now();
        std::hint::black_box(parse_count(""));
        start.elapsed().as_secs_f64() * 1000.0
    } else {
        0.0
    };
    println!(
        "{:.6} {:.6} {initialization:.6}",
        allocation.as_secs_f64() * 1000.0,
        input.as_secs_f64() * 1000.0
    );
    for _ in 0..runs {
        let start = Instant::now();
        let count = parse_count(&source);
        println!("{count} {:.6}", start.elapsed().as_secs_f64() * 1000.0);
    }
    Ok(())
}
