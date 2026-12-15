//! Import commands for the desktop app. Preview is read-only; the run
//! command writes only into the new destination the user previewed.

use std::path::Path;

use serde_json::{Value, json};

fn as_json<T: serde::Serialize>(value: T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|error| error.to_string())
}

/// Preview a source and, with a destination, the exact plan. Never writes.
#[tauri::command]
pub fn preview_import(source: String, destination: Option<String>) -> Result<Value, String> {
    let from = Path::new(&source);
    let detected = pkm_import::probe(from).map_err(|error| error.to_string())?;
    let mut result = json!({ "probe": as_json(detected)? });
    if let Some(target) = destination {
        let planned =
            pkm_import::plan_import(from, Path::new(&target)).map_err(|error| error.to_string())?;
        result["plan"] = as_json(planned)?;
    }
    Ok(result)
}

/// Run a previewed import into one new destination folder. The source is
/// read-only and an existing destination is refused.
#[tauri::command]
pub fn run_import(source: String, destination: String) -> Result<Value, String> {
    let from = Path::new(&source);
    let planned = pkm_import::plan_import(from, Path::new(&destination))
        .map_err(|error| error.to_string())?;
    let outcome = pkm_import::run_import(&planned).map_err(|error| error.to_string())?;
    as_json(outcome)
}
