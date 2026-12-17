//! Pure snapshot layer: everything the planner needs, with no filesystem.
//!
//! Desktop and MCP gather entries from disk; the browser gathers the same
//! entries from a picker token. Both call [`build_snapshot`] so detection,
//! skip reasons and named limits are decided by one implementation. An
//! unsafe entry path is a refusal, never a skip-and-continue.

use crate::{ImportError, ImportPlan, Probe, Skip, plan, source};

/// Reject absolute, backslash, NUL and traversal/empty segments. The rule is
/// identical to the one a ZIP name must pass, so a manifest can never name a
/// path outside the new vault.
pub fn validate_path(path: &str) -> Result<(), ImportError> {
    let unsafe_path = path.is_empty()
        || path.starts_with('/')
        || path.contains('\\')
        || path.contains('\0')
        || path
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..");
    if unsafe_path {
        return Err(ImportError(format!("unsafe source path: {path}")));
    }
    Ok(())
}

/// Apply the shared skip/limit rules to already-gathered entries and detect
/// the source kind. For a native gathering this is idempotent (the walker
/// already applied the same bounds); for the browser it is the only place
/// those rules run.
pub fn build_snapshot(
    entries: Vec<source::SourceEntry>,
    mut skipped: Vec<Skip>,
    names: Vec<String>,
    zip_source: bool,
) -> Result<source::Snapshot, ImportError> {
    // Detection sees every raw, validated path, even one this snapshot skips:
    // `.obsidian/app.json` must still identify an Obsidian vault.
    let mut all_names = names;
    let mut kept = Vec::with_capacity(entries.len());
    let mut total = 0usize;
    for entry in entries {
        validate_path(&entry.path)?;
        all_names.push(entry.path.clone());
        if entry
            .path
            .split('/')
            .any(|segment| segment.starts_with('.') || source::system_file(segment))
        {
            skipped.push(Skip {
                path: entry.path,
                reason: "hidden_or_system".to_owned(),
            });
            continue;
        }
        if entry.path.split('/').count().saturating_sub(1) > source::MAX_DEPTH {
            skipped.push(Skip {
                path: entry.path,
                reason: "too_deep".to_owned(),
            });
            continue;
        }
        if kept.len() >= source::MAX_FILES {
            skipped.push(Skip {
                path: entry.path,
                reason: "file_limit".to_owned(),
            });
            continue;
        }
        let size = entry.size.max(entry.bytes.len());
        if size > source::MAX_FILE_BYTES {
            skipped.push(Skip {
                path: entry.path,
                reason: "too_large".to_owned(),
            });
            continue;
        }
        if total.saturating_add(size) > source::MAX_TOTAL_BYTES {
            skipped.push(Skip {
                path: entry.path,
                reason: "size_limit".to_owned(),
            });
            continue;
        }
        total += size;
        kept.push(entry);
    }
    let kind = source::detect(&kept, &all_names, zip_source);
    Ok(source::Snapshot {
        kind,
        entries: kept,
        skipped,
    })
}

/// Read-only probe from a snapshot. `source` is the label the user picked.
pub fn probe_snapshot(source: &str, snapshot: &source::Snapshot) -> Probe {
    let (plan, _) =
        plan::build(source, "", snapshot).expect("planning from a validated snapshot cannot fail");
    Probe {
        source: plan.source,
        kind: plan.kind,
        counts: plan.counts,
        skipped: plan.skipped,
        limits: plan.limits,
    }
}

/// Plan from a snapshot. `destination` is a path label on desktop and the new
/// vault name on the web; the planner only uses it as an opaque label.
pub fn plan_snapshot(
    source: &str,
    destination: &str,
    snapshot: &source::Snapshot,
) -> Result<(ImportPlan, Vec<plan::Prepared>), ImportError> {
    plan::build(source, destination, snapshot)
}

/// Re-plan from a fresh snapshot and refuse a stale expected plan. Nothing is
/// written; the caller decides what to do with the returned bytes.
pub fn rebuild_snapshot(
    source: &str,
    destination: &str,
    snapshot: &source::Snapshot,
    expected: &ImportPlan,
) -> Result<(ImportPlan, Vec<plan::Prepared>), ImportError> {
    let (fresh, prepared) = plan::build(source, destination, snapshot)?;
    if &fresh != expected {
        return Err(ImportError(
            "the plan is stale: probe the source again".to_owned(),
        ));
    }
    Ok((fresh, prepared))
}
