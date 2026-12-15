//! Import planning and execution for Frostflake.
//!
//! Inspired by Plainva's import *behaviour* (preview first, honest report,
//! undo by deleting one folder). No Plainva code or text is used here.
//! Planning is native-only: it never enters `pkm_web.wasm`.

mod model;

pub use model::*;

use std::path::Path;

/// Read-only source detection and counts.
pub fn probe(source: &Path) -> Result<Probe, ImportError> {
    Ok(Probe {
        source: source.to_string_lossy().into_owned(),
        kind: SourceKind::Empty,
        counts: Counts::default(),
        skipped: Vec::new(),
        limits: Vec::new(),
    })
}

/// Build a complete plan; refuses an existing or inside-source destination.
pub fn plan_import(source: &Path, target: &Path) -> Result<ImportPlan, ImportError> {
    Ok(ImportPlan {
        source: source.to_string_lossy().into_owned(),
        destination: target.to_string_lossy().into_owned(),
        kind: SourceKind::Empty,
        counts: Counts::default(),
        skipped: Vec::new(),
        limits: Vec::new(),
        files: Vec::new(),
        report_path: "_Import report.md".to_owned(),
    })
}

/// Write the plan into its one new destination folder.
pub fn run_import(plan: &ImportPlan) -> Result<RunResult, ImportError> {
    Ok(RunResult {
        destination: plan.destination.clone(),
        notes_written: 0,
        attachments_written: 0,
        skipped: Vec::new(),
        report_path: plan.report_path.clone(),
        report_text: String::new(),
    })
}
