use std::sync::Arc;

use pkm_core::{EditError, Note, Revision};
use pkm_vault_fs::{
    BatchRequest, BatchResult, BatchState, Citation, ResolvedCitation, SearchPage, SearchQuery,
    Vault, VaultError, VaultOptions,
};
use serde::Serialize;

struct Session {
    vault: Arc<Vault>,
    batch_state: Option<Arc<BatchState>>,
    allow_write: bool,
}

#[derive(Serialize)]
struct Snapshot {
    path: String,
    source: String,
    revision: String,
}

impl Snapshot {
    fn new(path: String, note: Note) -> Self {
        Self {
            path,
            revision: note.revision().to_string(),
            source: note.into_source(),
        }
    }
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum CommandError {
    Conflict { current_revision: String },
    Failed { message: String },
}

impl From<VaultError> for CommandError {
    fn from(error: VaultError) -> Self {
        match error {
            VaultError::Edit(EditError::StaleRevision { actual }) => Self::Conflict {
                current_revision: actual.to_string(),
            },
            other => Self::Failed {
                message: other.to_string(),
            },
        }
    }
}

#[tauri::command]
fn can_write(session: tauri::State<'_, Session>) -> bool {
    session.allow_write
}

#[tauri::command]
fn read_note(session: tauri::State<'_, Session>, path: String) -> Result<Snapshot, CommandError> {
    let note = session.vault.read_note(&path)?;
    Ok(Snapshot::new(path, note))
}

#[tauri::command]
fn edit_note(
    session: tauri::State<'_, Session>,
    path: String,
    revision: String,
    start_byte: usize,
    end_byte: usize,
    replacement: String,
) -> Result<Snapshot, CommandError> {
    if !session.allow_write {
        return Err(CommandError::Failed {
            message: "Vault je otevřený jen pro čtení.".into(),
        });
    }
    let revision = revision
        .parse::<Revision>()
        .map_err(|error| CommandError::Failed {
            message: error.to_string(),
        })?;
    let note = session
        .vault
        .edit_note(&path, revision, start_byte..end_byte, &replacement)?;
    Ok(Snapshot::new(path, note))
}

#[tauri::command]
fn can_apply_batch(session: tauri::State<'_, Session>) -> bool {
    session.batch_state.is_some()
}

#[tauri::command]
async fn search(
    session: tauri::State<'_, Session>,
    request: SearchQuery,
) -> Result<SearchPage, CommandError> {
    let vault = Arc::clone(&session.vault);
    run_vault(move || vault.search(request)).await
}

#[tauri::command]
async fn resolve_citation(
    session: tauri::State<'_, Session>,
    citation: Citation,
) -> Result<ResolvedCitation, CommandError> {
    let vault = Arc::clone(&session.vault);
    run_vault(move || vault.resolve_citation(citation)).await
}

#[tauri::command]
async fn apply_batch(
    session: tauri::State<'_, Session>,
    request: BatchRequest,
) -> Result<BatchResult, CommandError> {
    let state = session
        .batch_state
        .clone()
        .ok_or_else(|| CommandError::Failed {
            message: "Dávkový zápis není povolený.".into(),
        })?;
    let vault = Arc::clone(&session.vault);
    run_vault(move || state.apply(&vault, request)).await
}

async fn run_vault<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, VaultError> + Send + 'static,
) -> Result<T, CommandError> {
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|error| CommandError::Failed {
            message: error.to_string(),
        })?
        .map_err(CommandError::from)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let options = VaultOptions::from_env("pkm-desktop")?;
    let (vault, state) = options.open()?;
    tauri::Builder::default()
        .manage(Session {
            vault: Arc::new(vault),
            batch_state: state.map(Arc::new),
            allow_write: options.allow_write,
        })
        .invoke_handler(tauri::generate_handler![
            can_write,
            read_note,
            edit_note,
            can_apply_batch,
            search,
            resolve_citation,
            apply_batch
        ])
        .run(tauri::generate_context!())?;
    Ok(())
}
