//! Import preview and execution for Frostflake.
//!
//! The behaviour is inspired by Plainva's import flow — detect, preview,
//! run into a fresh destination, report honestly — but no Plainva code or
//! text is used. Planning is native-only: it never enters `pkm_web.wasm`.
//! MCP gets a read-only preview tool and never runs an import.

mod model;
mod plan;
mod report;
mod run;
mod source;
mod zip;

pub mod planning {
    pub use crate::plan::{Prepared, create_note_batch, open_destination, plan_import, rebuild};
    pub use crate::source::{Snapshot, SourceEntry, read_source};
}

pub use model::*;

use std::path::Path;

/// Read-only source detection and counts; repeated calls produce the same
/// JSON bytes for the same source tree.
pub fn probe(path: &Path) -> Result<Probe, ImportError> {
    let snapshot = source::read_source(path)?;
    let (plan, _) = plan::build(path, Path::new(""), &snapshot)?;
    Ok(Probe {
        source: plan.source,
        kind: plan.kind,
        counts: plan.counts,
        skipped: plan.skipped,
        limits: plan.limits,
    })
}

/// Build a complete plan. Nothing is written; an existing or inside-source
/// destination is refused.
pub fn plan_import(source: &Path, target: &Path) -> Result<ImportPlan, ImportError> {
    plan::plan_import(source, target).map(|(plan, _)| plan)
}

/// Write the plan into its one new destination folder.
pub fn run_import(plan: &ImportPlan) -> Result<RunResult, ImportError> {
    run::run_import(plan)
}
