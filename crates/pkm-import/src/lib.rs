//! Import preview and execution for Frostflake.
//!
//! The behaviour is inspired by Plainva's import flow — detect, preview,
//! run into a fresh destination, report honestly — but no Plainva code or
//! text is used. Planning is pure and shared: desktop/MCP read a source from
//! disk, the browser builds the same snapshot from picked files. Only the
//! native feature reads and writes files.
//!
//! An import keeps the notes as they are, or turns them into objects
//! ([`objects`]). Either way it writes a copy; the source is only read.

mod model;
pub mod objects;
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
    pub use crate::source::read_source;
    pub use crate::source::{Snapshot, SourceEntry};
}

/// The pure, wasm-safe snapshot/probe/plan/report API. Both hosts use these
/// functions; only the way the snapshot is gathered differs.
pub mod planning_pure {
    pub use crate::objects::suggest;
    pub use crate::report::finish;
    pub use crate::snapshot::{
        build_snapshot, plan_snapshot, probe_snapshot, rebuild_snapshot, validate_path,
    };
}

pub use model::*;
#[cfg(feature = "native")]
pub use plan::{check_destination, check_destination_path};
pub use report::counted;

#[cfg(feature = "native")]
use std::path::Path;

/// Read-only source detection and counts; repeated calls produce the same
/// JSON bytes for the same source tree.
#[cfg(feature = "native")]
pub fn probe(path: &Path) -> Result<Probe, ImportError> {
    let snapshot = source::read_source(path)?;
    Ok(snapshot::probe_snapshot(&path.to_string_lossy(), &snapshot))
}

/// The probe and the kinds of thing in the notes, from one reading.
#[cfg(feature = "native")]
pub fn suggest(path: &Path) -> Result<(Probe, objects::Suggestions), ImportError> {
    let snapshot = source::read_source(path)?;
    Ok((
        snapshot::probe_snapshot(&path.to_string_lossy(), &snapshot),
        objects::suggest(&snapshot),
    ))
}

/// Build a complete plan that keeps the notes as they are. Nothing is
/// written; an existing or inside-source destination is refused.
#[cfg(feature = "native")]
pub fn plan_import(source_path: &Path, target: &Path) -> Result<ImportPlan, ImportError> {
    plan::plan_import(source_path, target, None).map(|(plan, _)| plan)
}

/// The same for an import that turns notes into objects.
#[cfg(feature = "native")]
pub fn plan_objects(
    source_path: &Path,
    target: &Path,
    choices: &objects::Choices,
) -> Result<ImportPlan, ImportError> {
    plan::plan_import(source_path, target, Some(choices)).map(|(plan, _)| plan)
}

/// Write the plan into its one new destination folder.
#[cfg(feature = "native")]
pub fn run_import(plan: &ImportPlan) -> Result<RunResult, ImportError> {
    run::run_import(plan)
}
