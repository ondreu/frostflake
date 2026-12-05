use std::sync::Arc;

use pkm_core::{EditError, Note, Revision};
use pkm_vault_fs::{
    BatchRequest, BatchState, Citation, SearchQuery, Vault, VaultError, VaultOptions,
};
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
    batch_state: Option<Arc<BatchState>>,
    tool_router: ToolRouter<Self>,
}

#[tool_router]
impl Server {
    fn new(vault: Vault, allow_write: bool, batch_state: Option<BatchState>) -> Self {
        let mut tool_router = Self::tool_router();
        if !allow_write {
            tool_router.remove_route("edit_note");
        }
        if batch_state.is_none() {
            tool_router.remove_route("apply_batch");
        }
        Self {
            vault: Arc::new(vault),
            batch_state: batch_state.map(Arc::new),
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
        note_result(result)
    }

    #[tool(
        description = "Search current Markdown by a literal phrase. Returns paginated excerpts and revision-bound citations.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn search(
        &self,
        Parameters(request): Parameters<SearchQuery>,
    ) -> Result<CallToolResult, ErrorData> {
        let vault = Arc::clone(&self.vault);
        run_vault(move || vault.search(request)).await
    }

    #[tool(
        description = "Verify the exact quote of a search citation. Returns stale if the cited note changed or disappeared.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn resolve_citation(
        &self,
        Parameters(citation): Parameters<Citation>,
    ) -> Result<CallToolResult, ErrorData> {
        let vault = Arc::clone(&self.vault);
        run_vault(move || vault.resolve_citation(citation)).await
    }

    #[tool(
        description = "Apply 1–5 operations to the test vault. Retry the same batch ID with the identical payload; use a new ID to correct rejected items. Inspect each item result.",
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
        let Some(state) = self.batch_state.clone() else {
            return Ok(CallToolResult::structured_error(
                json!({"error": "batch_disabled"}),
            ));
        };
        let vault = Arc::clone(&self.vault);
        run_vault(move || state.apply(&vault, request)).await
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
        note_result(result)
    }
}

#[tool_handler(router = self.tool_router, name = "pkm-mcp", version = "0.1.0")]
impl ServerHandler for Server {}

async fn run_vault<T: Serialize + Send + 'static>(
    operation: impl FnOnce() -> Result<T, VaultError> + Send + 'static,
) -> Result<CallToolResult, ErrorData> {
    let result = tokio::task::spawn_blocking(operation)
        .await
        .map_err(|_| ErrorData::internal_error("Vault operation failed", None))?;
    note_result(result)
}

fn note_result(result: Result<impl Serialize, VaultError>) -> Result<CallToolResult, ErrorData> {
    let error = match result {
        Ok(snapshot) => {
            let value = serde_json::to_value(snapshot)
                .map_err(|_| ErrorData::internal_error("Snapshot serialization failed", None))?;
            return Ok(CallToolResult::structured(value));
        }
        Err(VaultError::Edit(EditError::StaleRevision { actual })) => {
            json!({"error": "conflict", "current_revision": actual.to_string()})
        }
        Err(error) => json!({"error": error.code()}),
    };
    Ok(CallToolResult::structured_error(error))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let options = VaultOptions::from_env("pkm-mcp")?;
    let (vault, state) = options.open()?;
    let service = Server::new(vault, options.allow_write, state)
        .serve(rmcp::transport::stdio())
        .await?;
    service.waiting().await?;
    Ok(())
}
