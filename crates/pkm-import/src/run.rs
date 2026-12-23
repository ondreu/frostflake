//! Execute a plan. Writes go only into the one new destination folder;
//! the source is opened for reading and never touched again after planning.
//!
//! `apply_batch` needs a journal in a state directory *outside* the vault,
//! which would be a second destination. Import therefore writes the
//! planned bytes directly: byte-exact for an unchanged file, and the
//! already-rewritten bytes for a changed one.

use std::{fs, io, path::Path};

use crate::{ImportError, ImportPlan, RunResult, plan, report};

/// The file being written. It gets its real name only when it is whole, so a
/// run that stops leaves nothing half-written under a planned name.
pub(crate) const PART: &str = ".frostflake-import.part";

/// Writes a file that must not exist yet, whole or not at all.
fn create(target: &Path, path: &Path, bytes: &[u8]) -> io::Result<()> {
    place(target, path, &mut &*bytes)
}

/// Copies a file of any size to one that must not exist yet.
fn copy(target: &Path, from: &Path, to: &Path) -> io::Result<()> {
    place(target, to, &mut fs::File::open(from)?)
}

fn place(target: &Path, path: &Path, bytes: &mut dyn io::Read) -> io::Result<()> {
    let part = target.join(PART);
    let mut file = fs::File::create(&part)?;
    io::copy(bytes, &mut file)?;
    drop(file);
    if path.symlink_metadata().is_ok() {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    fs::rename(&part, path)
}

/// Write a planned import. A stale plan, an existing destination and an
/// inside-source destination are all refused before the first write.
pub fn run_import(plan_to_run: &ImportPlan) -> Result<RunResult, ImportError> {
    let source = Path::new(&plan_to_run.source);
    let target = Path::new(&plan_to_run.destination);
    let (fresh, prepared) = plan::plan_import(source, target, plan_to_run.choices.as_ref())?;
    if &fresh != plan_to_run {
        return Err(ImportError(
            "the plan is stale: probe the source again".to_owned(),
        ));
    }
    let failed =
        |error: io::Error| ImportError(format!("could not create the destination: {error}"));
    let resume = fresh.resume;
    if resume {
        // Only a folder that holds the start of this very plan is finished;
        // anything else is a refusal, never a merge or a delete.
        if !plan::stopped_at(&prepared, source, target)? {
            return Err(ImportError(format!(
                "destination already exists: {}",
                target.display()
            )));
        }
    } else {
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(failed)?;
        }
        // Not `create_dir_all`: a folder someone made meanwhile is not ours.
        fs::create_dir(target).map_err(failed)?;
    }
    let mut failures = Vec::new();
    for item in &prepared {
        let destination = &item.file.destination;
        let full = target.join(destination);
        if resume && full.symlink_metadata().is_ok() {
            // Already written by the stopped run, byte for byte.
            continue;
        }
        let result = full
            .parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|()| {
                if item.copy {
                    copy(target, &source.join(&item.file.source), &full)
                } else {
                    create(target, &full, &item.bytes)
                }
            });
        if let Err(error) = result {
            failures.push(plan::failed(destination, &error.to_string()));
        }
    }
    let result = report::finish(plan_to_run, failures);
    let write = |path: &str, text: &str| {
        let full = target.join(path);
        full.parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|()| create(target, &full, text.as_bytes()))
            .map_err(|error| ImportError(format!("could not write the report: {error}")))
    };
    if let (Some(objects), Some(text)) = (&plan_to_run.objects, &result.changes_text) {
        write(&objects.changes_path, text)?;
    }
    write(&result.report_path, &result.report_text)?;
    // Left only when the last file failed; the import is over, so it may go.
    let _ = fs::remove_file(target.join(PART));
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Gives some bytes and then fails, as a source that goes away does.
    struct Breaks(bool);

    impl io::Read for Breaks {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            if std::mem::replace(&mut self.0, true) {
                return Err(io::Error::other("gone"));
            }
            out[..4].copy_from_slice(b"half");
            Ok(4)
        }
    }

    #[test]
    fn a_file_gets_its_name_only_when_it_is_whole() {
        let target = std::env::temp_dir().join(format!("pkm-import-place-{}", std::process::id()));
        fs::create_dir(&target).unwrap();
        let path = target.join("One.md");
        assert!(place(&target, &path, &mut Breaks(false)).is_err());
        assert!(!path.exists(), "nothing half-written under its name");
        assert_eq!(fs::read(target.join(PART)).unwrap(), b"half");
        place(&target, &path, &mut &b"whole"[..]).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"whole");
        assert!(!target.join(PART).exists());
        assert!(place(&target, &path, &mut &b"other"[..]).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"whole", "never replaced");
        fs::remove_dir_all(&target).unwrap();
    }
}
