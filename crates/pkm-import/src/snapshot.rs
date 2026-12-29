//! Pure snapshot layer: everything the planner needs, with no filesystem.
//!
//! Desktop and MCP gather entries from disk; the browser gathers the same
//! entries from a picker token. Both call [`build_snapshot`] so detection,
//! skip reasons and named limits are decided by one implementation. An
//! unsafe entry path is a refusal, never a skip-and-continue.

use std::collections::HashSet;

use pkm_core::companion::companion_owner;

use crate::{ImportError, ImportPlan, Probe, Skip, objects::Choices, plan, source};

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
    let mut configs = Vec::new();
    let mut companions = Vec::new();
    for entry in entries {
        validate_path(&entry.path)?;
        all_names.push(entry.path.clone());
        if companion_owner(&entry.path).is_some() {
            companions.push(entry);
            continue;
        }
        if entry
            .path
            .split('/')
            .any(|segment| segment.starts_with('.') || source::system_file(segment))
        {
            if source::is_config(&entry.path)
                && let Some(text) = entry.text()
            {
                configs.push((entry.path.clone(), text.to_owned()));
            }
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
        kept.push(entry);
    }
    // The properties of a canvas, drawing or table come exactly when it does.
    let mut waiting: HashSet<String> = kept.iter().map(|entry| entry.path.clone()).collect();
    companions.retain(|entry| {
        let comes = companion_owner(&entry.path).is_some_and(|owner| waiting.remove(&owner));
        if !comes {
            skipped.push(Skip {
                path: entry.path.clone(),
                reason: "hidden_or_system".to_owned(),
            });
        }
        comes
    });
    let kind = source::detect(&kept, &all_names, zip_source);
    Ok(source::Snapshot {
        kind,
        entries: kept,
        companions,
        skipped,
        configs,
    })
}

/// Read-only probe from a snapshot. `source` is the label the user picked.
pub fn probe_snapshot(source: &str, snapshot: &source::Snapshot) -> Probe {
    let (plan, _) = plan::build(source, "", snapshot, None)
        .expect("planning from a validated snapshot cannot fail");
    Probe {
        source: plan.source,
        kind: plan.kind,
        counts: plan.counts,
        skipped: plan.skipped,
        limits: plan.limits,
    }
}

/// Plan from a snapshot. `destination` is a path label on desktop and the new
/// vault name on the web; the planner only uses it as an opaque label. With
/// `choices` the notes become objects; without, they stay as they are.
pub fn plan_snapshot(
    source: &str,
    destination: &str,
    snapshot: &source::Snapshot,
    choices: Option<&Choices>,
) -> Result<(ImportPlan, Vec<plan::Prepared>), ImportError> {
    plan::build(source, destination, snapshot, choices)
}

/// Re-plan from a fresh snapshot and refuse a stale expected plan. Nothing is
/// written; the caller decides what to do with the returned bytes.
pub fn rebuild_snapshot(
    source: &str,
    destination: &str,
    snapshot: &source::Snapshot,
    expected: &ImportPlan,
) -> Result<(ImportPlan, Vec<plan::Prepared>), ImportError> {
    let (fresh, prepared) = plan::build(source, destination, snapshot, expected.choices.as_ref())?;
    if &fresh != expected {
        return Err(ImportError(
            "the plan is stale: probe the source again".to_owned(),
        ));
    }
    Ok((fresh, prepared))
}
