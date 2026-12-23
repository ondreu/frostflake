//! Execute a plan. Writes go only into the one new destination folder;
//! the source is opened for reading and never touched again after planning.
//!
//! `apply_batch` needs a journal in a state directory *outside* the vault,
//! which would be a second destination. Import therefore writes the
//! planned bytes directly: byte-exact for an unchanged file, and the
//! already-rewritten bytes for a changed one.

use std::{
    fs,
    io::{self, Write},
    path::Path,
};

use crate::{ImportError, ImportPlan, RunResult, plan, report};

/// Writes a file that must not exist yet.
fn create(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    file.write_all(bytes)
}

/// Copies a file of any size to one that must not exist yet.
fn copy(from: &Path, to: &Path) -> io::Result<()> {
    let mut source = fs::File::open(from)?;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(to)?;
    io::copy(&mut source, &mut file).map(|_| ())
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
                    copy(&source.join(&item.file.source), &full)
                } else {
                    create(&full, &item.bytes)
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
            .and_then(|()| create(&full, text.as_bytes()))
            .map_err(|error| ImportError(format!("could not write the report: {error}")))
    };
    if let (Some(objects), Some(text)) = (&plan_to_run.objects, &result.changes_text) {
        write(&objects.changes_path, text)?;
    }
    write(&result.report_path, &result.report_text)?;
    Ok(result)
}
