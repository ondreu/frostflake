//! Execute a plan. Writes go only into the one new destination folder;
//! the source is opened for reading and never touched again after planning.

use std::{fs, path::Path};

use pkm_vault_fs::BatchOutcome;

use crate::{ImportError, ImportPlan, RunResult, Skip, plan, report};

fn record_rejection(skipped: &mut Vec<Skip>, path: &str, reason: &str) {
    skipped.push(Skip {
        path: path.to_owned(),
        reason: format!("apply refused: {reason}"),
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
    fs::create_dir(target)
        .map_err(|error| ImportError(format!("could not create the destination: {error}")))?;
    let vault = plan::open_destination(target)?;
    let mut notes_written = 0;
    let mut attachments_written = 0;
    let mut skipped = plan_to_run.skipped.clone();

    for (index, item) in prepared.iter().enumerate() {
        let destination = &item.file.destination;
        let markdown_note =
            item.file.kind == "note" && destination.to_ascii_lowercase().ends_with(".md");
        if markdown_note {
            match plan::create_note_batch(&format!("import-{index}"), destination, &item.bytes) {
                Ok(request) => match vault.apply_batch(request) {
                    Ok(result) => match result.items.first().map(|entry| &entry.outcome) {
                        Some(BatchOutcome::Applied { .. }) => notes_written += 1,
                        Some(BatchOutcome::Skipped { reason, .. }) => {
                            record_rejection(&mut skipped, destination, reason);
                        }
                        Some(BatchOutcome::Rejected { reason, .. }) => {
                            record_rejection(&mut skipped, destination, reason);
                        }
                        None => record_rejection(
                            &mut skipped,
                            destination,
                            "the batch returned no item",
                        ),
                    },
                    Err(error) => record_rejection(&mut skipped, destination, &error.to_string()),
                },
                Err(error) => record_rejection(&mut skipped, destination, &error.to_string()),
            }
        } else {
            let full = target.join(destination);
            if let Some(parent) = full.parent() {
                if let Err(error) = fs::create_dir_all(parent) {
                    record_rejection(&mut skipped, destination, &error.to_string());
                    continue;
                }
            }
            match fs::write(&full, &item.bytes) {
                Ok(()) => {
                    if item.file.kind == "note" {
                        notes_written += 1
                    } else {
                        attachments_written += 1
                    }
                }
                Err(error) => record_rejection(&mut skipped, destination, &error.to_string()),
            }
        }
    }

    let report_text = report::render(plan_to_run, &skipped, notes_written, attachments_written);
    let report_request = plan::create_note_batch(
        "import-report",
        &plan_to_run.report_path,
        report_text.as_bytes(),
    )?;
    match vault.apply_batch(report_request) {
        Ok(result) => match result.items.first().map(|entry| &entry.outcome) {
            Some(BatchOutcome::Applied { .. }) => notes_written += 1,
            _ => {
                let full = target.join(&plan_to_run.report_path);
                fs::write(full, &report_text)
                    .map_err(|error| ImportError(format!("could not write the report: {error}")))?;
            }
        },
        Err(_) => {
            let full = target.join(&plan_to_run.report_path);
            fs::write(full, &report_text)
                .map_err(|error| ImportError(format!("could not write the report: {error}")))?;
        }
    }

    Ok(RunResult {
        destination: plan_to_run.destination.clone(),
        notes_written,
        attachments_written,
        skipped,
        report_path: plan_to_run.report_path.clone(),
        report_text,
    })
}
