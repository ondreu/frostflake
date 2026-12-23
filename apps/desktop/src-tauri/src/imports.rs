//! Import commands for the desktop app. Suggesting and previewing only read;
//! the run writes the previewed plan into its one new folder. The plan stays
//! here between the two, so what is written is what was shown.

use std::{
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use pkm_import::{ImportPlan, objects::Choices};
use serde_json::{Value, json};

#[derive(Default)]
pub struct Imports {
    previewed: Mutex<Option<ImportPlan>>,
    /// The folder this session imported into last.
    imported: Mutex<Option<PathBuf>>,
}

impl Imports {
    /// Whether `folder` is the notebook this session just made.
    pub fn made(&self, folder: &Path) -> bool {
        self.imported
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_deref()
            == Some(folder)
    }
}

fn as_json<T: serde::Serialize>(value: T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|error| error.to_string())
}

/// Runs file work off the window's thread.
async fn apart<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, pkm_import::ImportError> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| "The import stopped unexpectedly. Try again.".to_owned())?
        .map_err(|error| error.to_string())
}

/// What the source is, and the kinds of thing in its notes. A destination
/// that cannot be used is refused now, before anyone goes through the types.
/// Never writes.
#[tauri::command]
pub async fn suggest_import(source: String, destination: String) -> Result<Value, String> {
    let (probe, suggestions) = apart(move || {
        let from = Path::new(&source);
        pkm_import::check_destination_path(from, Path::new(&destination))?;
        pkm_import::suggest(from)
    })
    .await?;
    Ok(json!({ "probe": as_json(probe)?, "suggestions": as_json(suggestions)? }))
}

/// The exact plan for a new folder. Never writes.
#[tauri::command]
pub async fn preview_import(
    state: tauri::State<'_, Imports>,
    source: String,
    destination: String,
    choices: Option<Choices>,
) -> Result<Value, String> {
    let (probe, plan) = apart(move || {
        let (from, to) = (Path::new(&source), Path::new(&destination));
        let plan = match &choices {
            Some(choices) => pkm_import::plan_objects(from, to, choices)?,
            None => pkm_import::plan_import(from, to)?,
        };
        Ok((pkm_import::probe(from)?, plan))
    })
    .await?;
    let result = json!({ "probe": as_json(probe)?, "plan": as_json(&plan)? });
    *state
        .previewed
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = Some(plan);
    Ok(result)
}

/// Writes the previewed plan. A source that changed since, or a destination
/// that exists, is refused.
#[tauri::command]
pub async fn run_import(
    state: tauri::State<'_, Imports>,
    source: String,
    destination: String,
) -> Result<Value, String> {
    let plan = state
        .previewed
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
        .filter(|plan| plan.source == source && plan.destination == destination)
        .ok_or("Preview the import again before running it.")?;
    let outcome = apart(move || pkm_import::run_import(&plan)).await?;
    *state
        .imported
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = Some(PathBuf::from(&outcome.destination));
    as_json(outcome)
}
