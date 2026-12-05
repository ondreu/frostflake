use std::{env, io, path::PathBuf, sync::Arc};

use pkm_core::{EditError, Note, Revision};
use pkm_vault_fs::{BatchRequest, Citation, Vault, VaultError};
use rmcp::{
    ErrorData, ServerHandler, ServiceExt,
    handler::server::{router::tool::ToolRouter, wrapper::Parameters},
    model::CallToolResult,
    tool, tool_handler, tool_router,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Deserialize, JsonSchema)]
struct ReadNote {
    /// Path to a Markdown file relative to the vault root.
    path: String,
}

#[derive(Deserialize, JsonSchema)]
struct EditNote {
    /// Path to an existing Markdown file relative to the vault root.
    path: String,
    /// Revision returned by read_note for the source being edited.
    expected_revision: String,
    /// Inclusive UTF-8 byte offset in the returned source.
    start_byte: usize,
    /// Exclusive UTF-8 byte offset in the returned source.
    end_byte: usize,
    replacement: String,
}

#[derive(Deserialize, JsonSchema)]
struct Search {
    query: String,
    cursor: Option<String>,
    limit: Option<usize>,
}

#[derive(Serialize)]
struct NoteSnapshot {
    path: String,
    revision: String,
    source: String,
}

impl NoteSnapshot {
    fn new(path: String, note: Note) -> Self {
        Self {
            path,
            revision: note.revision().to_string(),
            source: note.into_source(),
        }
    }
}

#[derive(Clone)]
struct Server {
    vault: Arc<Vault>,
    tool_router: ToolRouter<Self>,
}

#[tool_router]
impl Server {
    fn new(vault: Vault, allow_write: bool) -> Self {
        let mut tool_router = Self::tool_router();
        if !allow_write {
            tool_router.remove_route("edit_note");
        }
        if !allow_write || !vault.can_batch() {
            tool_router.remove_route("apply_batch");
        }
        Self {
            vault: Arc::new(vault),
            tool_router,
        }
    }

    #[tool(
        description = "Read the exact Markdown source and revision of an existing vault note.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn read_note(
        &self,
        Parameters(ReadNote { path }): Parameters<ReadNote>,
    ) -> Result<CallToolResult, ErrorData> {
        let vault = Arc::clone(&self.vault);
        let result = tokio::task::spawn_blocking(move || {
            vault
                .read_note(&path)
                .map(|note| NoteSnapshot::new(path, note))
        })
        .await
        .map_err(|_| ErrorData::internal_error("Vault read task failed", None))?;
        vault_result(result)
    }

    #[tool(
        description = "Search current Markdown using whole words, ignoring case and diacritics. Pass next_cursor to continue. A changed result set expires the cursor.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn search(
        &self,
        Parameters(input): Parameters<Search>,
    ) -> Result<CallToolResult, ErrorData> {
        let vault = Arc::clone(&self.vault);
        let result = tokio::task::spawn_blocking(move || {
            vault.search(
                &input.query,
                input.cursor.as_deref(),
                input.limit.unwrap_or(5),
            )
        })
        .await
        .map_err(|_| ErrorData::internal_error("Vault search task failed", None))?;
        vault_result(result)
    }

    #[tool(
        description = "Verify a search citation against the current Markdown note and return its exact excerpt or stale status.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn resolve_citation(
        &self,
        Parameters(citation): Parameters<Citation>,
    ) -> Result<CallToolResult, ErrorData> {
        let vault = Arc::clone(&self.vault);
        let result = tokio::task::spawn_blocking(move || vault.resolve_citation(&citation))
            .await
            .map_err(|_| ErrorData::internal_error("Citation lookup task failed", None))?;
        vault_result(result)
    }

    #[tool(
        description = "Apply 1 to 6 ordered test-vault operations, returning each item's outcome. After an interrupted reply resend the exact request with the same batch_id. Use a new batch_id to repair rejected items.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn apply_batch(
        &self,
        Parameters(request): Parameters<BatchRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        let vault = Arc::clone(&self.vault);
        let result = tokio::task::spawn_blocking(move || vault.apply_batch(request))
            .await
            .map_err(|_| ErrorData::internal_error("Vault batch task failed", None))?;
        vault_result(result)
    }

    #[tool(
        description = "Replace a UTF-8 byte range in an existing test-vault note. A stale revision returns a conflict with the current revision. On conflict, read the note again before preparing a new edit.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            open_world_hint = false
        )
    )]
    async fn edit_note(
        &self,
        Parameters(edit): Parameters<EditNote>,
    ) -> Result<CallToolResult, ErrorData> {
        let Ok(revision) = edit.expected_revision.parse::<Revision>() else {
            return Ok(CallToolResult::structured_error(
                json!({"error": "invalid_revision"}),
            ));
        };
        let vault = Arc::clone(&self.vault);
        let result = tokio::task::spawn_blocking(move || {
            vault
                .edit_note(
                    &edit.path,
                    revision,
                    edit.start_byte..edit.end_byte,
                    &edit.replacement,
                )
                .map(|note| NoteSnapshot::new(edit.path, note))
        })
        .await
        .map_err(|_| ErrorData::internal_error("Vault edit task failed", None))?;
        vault_result(result)
    }
}

#[tool_handler(router = self.tool_router, name = "pkm-mcp", version = "0.1.0")]
impl ServerHandler for Server {}

fn vault_result(result: Result<impl Serialize, VaultError>) -> Result<CallToolResult, ErrorData> {
    let error = match result {
        Ok(snapshot) => {
            let value = serde_json::to_value(snapshot)
                .map_err(|_| ErrorData::internal_error("Result serialization failed", None))?;
            return Ok(CallToolResult::structured(value));
        }
        Err(VaultError::Edit(EditError::StaleRevision { actual })) => {
            json!({"error": "conflict", "current_revision": actual.to_string()})
        }
        Err(error) => json!({"error": error.code()}),
    };
    Ok(CallToolResult::structured_error(error))
}

fn arguments() -> io::Result<(PathBuf, bool)> {
    let invalid = || {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "usage: pkm-mcp VAULT [--allow-write]",
        )
    };
    let mut args = env::args_os().skip(1);
    let vault = args
        .next()
        .filter(|value| !value.is_empty() && value != "--allow-write")
        .ok_or_else(invalid)?;
    let allow_write = match args.next() {
        None => false,
        Some(flag) if flag == "--allow-write" && args.next().is_none() => true,
        _ => return Err(invalid()),
    };
    Ok((vault.into(), allow_write))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let (path, allow_write) = arguments()?;
    let vault = match env::var_os("PKM_BATCH_STATE").filter(|_| allow_write) {
        Some(state) => Vault::open_with_batch_state(path, state)?,
        None => Vault::open(path)?,
    };
    let service = Server::new(vault, allow_write)
        .serve(rmcp::transport::stdio())
        .await?;
    service.waiting().await?;
    Ok(())
}
