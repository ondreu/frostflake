//! Native inspection entry points for the WASM parity and legacy editor comparisons.

#[cfg(not(target_arch = "wasm32"))]
#[path = "syntax_probe/blocks.rs"]
mod blocks;

#[cfg(not(target_arch = "wasm32"))]
fn main() -> std::io::Result<()> {
    use std::io::Read;

    let mut source = String::new();
    std::io::stdin().read_to_string(&mut source)?;
    let argument = std::env::args().nth(1).expect("blocks or json");
    if argument == "blocks" {
        println!("{}", blocks::compare(&source));
        return Ok(());
    }
    if argument == "json" {
        let (status, json) = pkm_web::syntax(source.as_bytes());
        assert_eq!(status, pkm_web::status::OK);
        print!("{json}");
        return Ok(());
    }

    panic!("expected blocks or json");
}

#[cfg(target_arch = "wasm32")]
fn main() {}
