//! Exports a vault as the app does, for checks at real size:
//! `cargo run --release -p pkm-vault-fs --example export_vault -- <vault> <new.zip> [--trash]`
use std::path::PathBuf;

fn main() -> std::io::Result<()> {
    let args: Vec<PathBuf> = std::env::args_os().skip(1).map(PathBuf::from).collect();
    let trash = args.iter().any(|arg| arg == "--trash");
    let started = std::time::Instant::now();
    let report = pkm_vault_fs::export_vault(&args[0], &args[1], trash, &mut |_| true)?;
    println!("{report:?} in {:.1?}", started.elapsed());
    Ok(())
}
