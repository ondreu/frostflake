//! Names the code that reads notes, for the search index on the disk
//! (`src/disk_index`): what it keeps was made by this code, and another
//! version may read the same note differently. Hashing the sources needs no
//! one to remember a number.

use std::path::{Path, PathBuf};

fn collect(path: &Path, files: &mut Vec<PathBuf>) {
    if path.is_dir() {
        let mut inside: Vec<PathBuf> = std::fs::read_dir(path)
            .expect("a source folder")
            .map(|entry| entry.expect("a source file").path())
            .collect();
        inside.sort();
        inside.iter().for_each(|path| collect(path, files));
    } else {
        files.push(path.to_owned());
    }
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    let mut files = Vec::new();
    for source in [
        "src/note_cache.rs",
        "src/disk_index",
        "../pkm-core/src",
        "../pkm-core/Cargo.toml",
        "../pkm-objects/src",
        "../pkm-retrieval/src",
        "../pkm-retrieval/Cargo.toml",
        "../pkm-syntax/src",
        "../pkm-syntax/Cargo.toml",
        "../../third_party/comrak/src",
    ] {
        let path = Path::new(source);
        println!("cargo:rerun-if-changed={source}");
        collect(path, &mut files);
    }
    // FNV-1a, 64 bits.
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for file in files {
        for byte in std::fs::read(&file).expect("a source file") {
            hash = (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
        }
    }
    println!("cargo:rustc-env=PKM_NOTE_READER={hash:016x}");
}
