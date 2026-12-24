//! Puts a pinned model into the cache and takes it out again. The network is
//! the caller's: it hands over a function that reads one URL, so this crate
//! stays without one and the rules here are tested without a server.

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::Path;

use sha2::{Digest, Sha256};

use crate::{ModelSpec, file_sha256, hex};

#[derive(Debug)]
pub enum InstallError {
    /// The caller stopped the download. Nothing of it stays.
    Stopped,
    /// The server sent something else than the pinned file. Nothing of it stays.
    WrongFile(&'static str),
    Network(String),
    Io(io::Error),
}

impl From<io::Error> for InstallError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

/// Downloads what is missing of `spec` into `cache`. `fetch` reads a URL and
/// passes its bytes on in pieces; it must stop when the receiver returns
/// false. `progress` hears how many bytes of the whole model are there and
/// returns false to stop.
///
/// A file gets its name only after its SHA-256 matched, so the cache never
/// holds a partial or altered model under a name [`crate::Embedder::open`] reads.
pub fn install(
    spec: &ModelSpec,
    cache: &Path,
    mut fetch: impl FnMut(&str, &mut dyn FnMut(&[u8]) -> bool) -> Result<(), String>,
    mut progress: impl FnMut(u64) -> bool,
) -> Result<(), InstallError> {
    let directory = spec.directory(cache);
    let mut done = 0;
    for (file, (_, url)) in spec.files.iter().zip(spec.urls()) {
        let target = directory.join(file.name);
        if target.is_file() && file_sha256(&target)? == file.sha256 {
            done += file.bytes;
            if !progress(done) {
                return Err(InstallError::Stopped);
            }
            continue;
        }
        fs::create_dir_all(target.parent().unwrap_or(&directory))?;
        let partial = target.with_extension(format!("partial-{}", std::process::id()));
        let result = (|| {
            let mut out = File::create(&partial)?;
            let mut digest = Sha256::new();
            let mut received = 0u64;
            let mut problem = None;
            let fetched = fetch(&url, &mut |piece| {
                received += piece.len() as u64;
                if received > file.bytes {
                    problem = Some(InstallError::WrongFile(file.name));
                } else if !progress(done + received) {
                    problem = Some(InstallError::Stopped);
                } else if let Err(error) = out.write_all(piece) {
                    problem = Some(InstallError::Io(error));
                } else {
                    digest.update(piece);
                }
                problem.is_none()
            });
            if let Some(problem) = problem {
                return Err(problem);
            }
            fetched.map_err(InstallError::Network)?;
            if hex(digest) != file.sha256 {
                return Err(InstallError::WrongFile(file.name));
            }
            out.sync_all()?;
            drop(out);
            // The check and the write to the disk take a moment, too.
            if !progress(done + received) {
                return Err(InstallError::Stopped);
            }
            fs::rename(&partial, &target)?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&partial);
        }
        result?;
        done += file.bytes;
    }
    Ok(())
}

/// Removes the pinned files of `spec` from `cache`, and the folders that are
/// empty after it. Anything else in the cache stays.
pub fn uninstall(spec: &ModelSpec, cache: &Path) -> io::Result<()> {
    let directory = spec.directory(cache);
    for file in spec.files {
        match fs::remove_file(directory.join(file.name)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
    }
    // remove_dir refuses a folder that still holds something.
    for file in spec.files {
        let mut folder = Path::new(file.name).parent();
        while let Some(part) = folder.filter(|part| !part.as_os_str().is_empty()) {
            let _ = fs::remove_dir(directory.join(part));
            folder = part.parent();
        }
    }
    let _ = fs::remove_dir(&directory);
    if let Some(model) = directory.parent() {
        let _ = fs::remove_dir(model);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ModelFile, Pooling};

    /// "ice" and "{}": small files with their real SHA-256.
    const TINY: ModelSpec = ModelSpec {
        name: "tiny",
        repo: "test/tiny",
        revision: "0123456789abcdef",
        license: "none",
        onnx: "onnx/model.onnx",
        files: &[
            ModelFile {
                name: "onnx/model.onnx",
                sha256: "4cb0b250c6250d528f3e61d07d970892168db68bbff1ea5be4a851eda411adfb",
                bytes: 3,
            },
            ModelFile {
                name: "tokenizer.json",
                sha256: "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
                bytes: 2,
            },
        ],
        pooling: Pooling::Cls,
        query_prefix: "",
        document_prefix: "",
        max_tokens: 8,
        unrelated: 0.3,
    };

    fn served(url: &str) -> &'static [u8] {
        if url.ends_with("model.onnx") {
            b"ice"
        } else {
            b"{}"
        }
    }

    fn names(folder: &Path) -> Vec<String> {
        let mut found = Vec::new();
        let mut folders = vec![folder.to_path_buf()];
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(folder).unwrap().flatten() {
                if entry.path().is_dir() {
                    folders.push(entry.path());
                }
                found.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
        found.sort();
        found
    }

    #[test]
    fn a_model_is_installed_whole_reported_and_removed_without_a_trace() {
        let cache = tempfile::tempdir().unwrap();
        fs::write(cache.path().join("other.txt"), "stays").unwrap();
        let mut heard = Vec::new();
        install(
            &TINY,
            cache.path(),
            |url, send| {
                assert!(
                    url.starts_with("https://huggingface.co/test/tiny/resolve/0123456789abcdef/")
                );
                for byte in served(url) {
                    assert!(send(&[*byte]));
                }
                Ok(())
            },
            |done| {
                heard.push(done);
                true
            },
        )
        .unwrap();
        // Each file is heard once more before it gets its name.
        assert_eq!(heard, [1, 2, 3, 3, 4, 5, 5]);
        assert_eq!(TINY.bytes(), 5);
        crate::verify_cache(&TINY, cache.path()).unwrap();
        // A second call finds both files and asks for none.
        install(
            &TINY,
            cache.path(),
            |_, _| Err("asked again".into()),
            |_| true,
        )
        .unwrap();
        uninstall(&TINY, cache.path()).unwrap();
        assert_eq!(names(cache.path()), ["other.txt"]);
        uninstall(&TINY, cache.path()).unwrap();
    }

    #[test]
    fn an_altered_long_broken_or_stopped_download_leaves_no_file() {
        for (case, answer) in [
            ("altered", &b"icy"[..]),
            ("long", b"iceberg"),
            ("cut", b"ic"),
        ] {
            let cache = tempfile::tempdir().unwrap();
            let result = install(
                &TINY,
                cache.path(),
                |_, send| {
                    send(answer);
                    Ok(())
                },
                |_| true,
            );
            assert!(
                matches!(result, Err(InstallError::WrongFile("onnx/model.onnx"))),
                "{case}"
            );
            assert_eq!(
                names(cache.path()),
                ["0123456789abcdef", "onnx", "test--tiny"],
                "{case}"
            );
        }
        let cache = tempfile::tempdir().unwrap();
        let broken = install(
            &TINY,
            cache.path(),
            |_, send| {
                send(b"i");
                Err("the line went dead".into())
            },
            |_| true,
        );
        assert!(matches!(broken, Err(InstallError::Network(_))));
        let stopped = install(
            &TINY,
            cache.path(),
            |url, send| {
                assert!(!send(served(url)), "the receiver says stop");
                Ok(())
            },
            |_| false,
        );
        assert!(matches!(stopped, Err(InstallError::Stopped)));
        // Stopped after the last byte, while the file is checked and written.
        let mut calls = 0;
        let late = install(
            &TINY,
            cache.path(),
            |url, send| {
                assert!(send(served(url)));
                Ok(())
            },
            |_| {
                calls += 1;
                calls == 1
            },
        );
        assert!(matches!(late, Err(InstallError::Stopped)));
        assert_eq!(
            names(cache.path()),
            ["0123456789abcdef", "onnx", "test--tiny"]
        );
    }
}
