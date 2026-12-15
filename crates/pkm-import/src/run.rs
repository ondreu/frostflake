//! Execute a plan. Writes go only into the one new destination folder;
//! the source is opened for reading and never touched again after planning.
//!
//! `apply_batch` needs a journal in a state directory *outside* the vault,
//! which would be a second destination. Import therefore writes the
//! planned bytes directly: byte-exact for an unchanged file, and the
//! already-rewritten bytes for a changed one. The batch builder stays
//! available to hosts that already own such a state directory.

use std::{fs, path::Path};

use crate::{ImportError, ImportPlan, RunResult, Skip, plan, report};

fn record_failure(skipped: &mut Vec<Skip>, path: &str, reason: &str) {
    skipped.push(Skip {
        path: path.to_owned(),
        reason: format!("write failed: {reason}"),
    });
}

/// Write a planned import. A stale plan, an existing destination and an
/// inside-source destination are all refused before the first write.
pub fn run_import(plan_to_run: &ImportPlan) -> Result<RunResult, ImportError> {
    let source = Path::new(&plan_to_run.source);
    let target = Path::new(&plan_to_run.destination);
    let (fresh, prepared) = plan::rebuild(source, target)?;
    if &fresh != plan_to_run {
        return Err(ImportError(
            "the plan is stale: probe the source again".to_owned(),
        ));
    }
    fs::create_dir_all(target)
        .map_err(|error| ImportError(format!("could not create the destination: {error}")))?;
    let mut notes_written = 0;
    let mut attachments_written = 0;
    let mut skipped = plan_to_run.skipped.clone();
    let mut written = Vec::new();

    for item in &prepared {
        let destination = &item.file.destination;
        let full = target.join(destination);
        if let Some(parent) = full.parent()
            && let Err(error) = fs::create_dir_all(parent)
        {
            record_failure(&mut skipped, destination, &error.to_string());
            continue;
        }
        match fs::write(&full, &item.bytes) {
            Ok(()) => {
                written.push(destination.clone());
                if item.file.kind == "note" {
                    notes_written += 1
                } else {
                    attachments_written += 1
                }
            }
            Err(error) => record_failure(&mut skipped, destination, &error.to_string()),
        }
    }

    written.push(plan_to_run.report_path.clone());
    let report_text = report::render(
        plan_to_run,
        &skipped,
        notes_written,
        attachments_written,
        &written,
    );
    let report_path = target.join(&plan_to_run.report_path);
    fs::write(&report_path, &report_text)
        .map_err(|error| ImportError(format!("could not write the report: {error}")))?;
    notes_written += 1;

    Ok(RunResult {
        destination: plan_to_run.destination.clone(),
        notes_written,
        attachments_written,
        skipped,
        report_path: plan_to_run.report_path.clone(),
        report_text,
    })
}
