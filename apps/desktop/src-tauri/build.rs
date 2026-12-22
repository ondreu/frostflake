fn main() {
    // The NDK's linker writes no build ID by default, and the nightly's symbols
    // file is matched to a crash by that ID (scripts/split_symbols.sh).
    if std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "android") {
        println!("cargo:rustc-link-arg-cdylib=-Wl,--build-id=sha1");
    }
    tauri_build::build();
}
