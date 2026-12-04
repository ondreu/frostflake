use pkm_core::commands::{
    BatchRequest, BatchResult, Citation, CitationResult, SearchPage, SearchRequest,
};
use pkm_core::{EditError, Note, Revision};
use pkm_vault_fs::{CommandError as VaultCommandError, SessionOptions, Vault, VaultError};
use serde::Serialize;

struct Session {
    vault: Vault,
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
fn can_apply_batch(session: tauri::State<'_, Session>) -> bool {
    session.allow_write && session.vault.can_apply_batch()
}

#[tauri::command]
async fn search(
    session: tauri::State<'_, Session>,
    request: SearchRequest,
) -> Result<SearchPage, VaultCommandError> {
    session.vault.search(request)
}

#[tauri::command]
async fn resolve_citation(
    session: tauri::State<'_, Session>,
    citation: Citation,
) -> Result<CitationResult, VaultCommandError> {
    session.vault.resolve_citation(citation)
}

#[tauri::command]
async fn apply_batch(
    session: tauri::State<'_, Session>,
    request: BatchRequest,
) -> Result<BatchResult, VaultCommandError> {
    session.vault.apply_batch(request)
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

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let options = SessionOptions::from_env("pkm-desktop")?;
    tauri::Builder::default()
        .manage(Session {
            vault: options.open_vault()?,
            allow_write: options.allow_write,
        })
        .invoke_handler(tauri::generate_handler![
            can_write,
            can_apply_batch,
            read_note,
            edit_note,
            search,
            resolve_citation,
            apply_batch
        ])
        .run(tauri::generate_context!())?;
    Ok(())
}
