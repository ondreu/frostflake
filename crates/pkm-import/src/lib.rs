//! Import preview and execution for Frostflake.
//!
//! The behaviour is inspired by Plainva's import flow — detect, preview,
//! run into a fresh destination, report honestly — but no Plainva code or
//! text is used. Planning is pure and shared: desktop/MCP read a source from
//! disk, the browser builds the same snapshot from picked files. Only the
//! native feature adds filesystem writes; no filesystem crate reaches wasm.
//! MCP gets a read-only preview tool and never runs an import.

mod model;
mod plan;
pub mod report;
#[cfg(feature = "native")]
mod run;
mod snapshot;
mod source;
pub mod zip;

pub mod planning {
    pub use crate::plan::Prepared;
    #[cfg(feature = "native")]
    pub use crate::plan::{create_note_batch, open_destination, plan_import, rebuild};
    #[cfg(feature = "native")]
    pub use crate::source::read_source;
    pub use crate::source::{Snapshot, SourceEntry};
}

/// The pure, wasm-safe snapshot/probe/plan/report API. Both hosts use these
/// functions; only the way the snapshot is gathered differs.
pub mod planning_pure {
    pub use crate::report::render as render_report;
    pub use crate::snapshot::{
        build_snapshot, plan_snapshot, probe_snapshot, rebuild_snapshot, validate_path,
    };
}

pub use model::*;

#[cfg(feature = "native")]
use std::path::Path;

/// Read-only source detection and counts; repeated calls produce the same
/// JSON bytes for the same source tree.
#[cfg(feature = "native")]
pub fn probe(path: &Path) -> Result<Probe, ImportError> {
    let snapshot = source::read_source(path)?;
    Ok(snapshot::probe_snapshot(&path.to_string_lossy(), &snapshot))
}

/// Build a complete plan. Nothing is written; an existing or inside-source
/// destination is refused.
#[cfg(feature = "native")]
pub fn plan_import(source_path: &Path, target: &Path) -> Result<ImportPlan, ImportError> {
    plan::plan_import(source_path, target).map(|(plan, _)| plan)
}

/// Write the plan into its one new destination folder.
#[cfg(feature = "native")]
pub fn run_import(plan: &ImportPlan) -> Result<RunResult, ImportError> {
    run::run_import(plan)
}
