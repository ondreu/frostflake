use std::{io, sync::Arc};

use pkm_core::commands::{BatchRequest, Citation, SearchRequest};
use pkm_core::{EditError, Note, Revision};
use pkm_vault_fs::{CommandError, SessionOptions, Vault, VaultError};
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
    tool_router: ToolRouter<Self>,
}

#[tool_router]
impl Server {
    fn new(vault: Vault, allow_write: bool) -> Self {
        let mut tool_router = Self::tool_router();
        if !allow_write {
            tool_router.remove_route("edit_note");
        }
        if !allow_write || !vault.can_apply_batch() {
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
        note_result(result)
    }

    #[tool(
        description = "Search the latest Markdown snapshots. Use the returned next_cursor to continue and resolve_citation to validate a quote.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn search(
        &self,
        Parameters(request): Parameters<SearchRequest>,
    ) -> Result<CallToolResult, ErrorData> {
        let vault = Arc::clone(&self.vault);
        let result = tokio::task::spawn_blocking(move || vault.search(request))
            .await
            .map_err(|_| ErrorData::internal_error("Vault search task failed", None))?;
        command_result(result)
    }

    #[tool(
        description = "Verify the cited revision and return the exact quote or a stale result.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn resolve_citation(
        &self,
        Parameters(citation): Parameters<Citation>,
    ) -> Result<CallToolResult, ErrorData> {
        let vault = Arc::clone(&self.vault);
        let result = tokio::task::spawn_blocking(move || vault.resolve_citation(citation))
            .await
            .map_err(|_| ErrorData::internal_error("Citation task failed", None))?;
        command_result(result)
    }

    #[tool(
        description = "Create or revision-edit up to five test-vault notes. Retry the identical batch_id and items after interruption. Check each outcome after a partial result.",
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
        command_result(result)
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

fn note_result(result: Result<NoteSnapshot, VaultError>) -> Result<CallToolResult, ErrorData> {
    let error = match result {
        Ok(snapshot) => {
            let value = serde_json::to_value(snapshot)
                .map_err(|_| ErrorData::internal_error("Snapshot serialization failed", None))?;
            return Ok(CallToolResult::structured(value));
        }
        Err(VaultError::Edit(EditError::StaleRevision { actual })) => {
            json!({"error": "conflict", "current_revision": actual.to_string()})
        }
        Err(VaultError::Edit(EditError::InvalidRange)) => json!({"error": "invalid_byte_range"}),
        Err(VaultError::InvalidNotePath) => json!({"error": "invalid_note_path"}),
        Err(VaultError::NotRegularFile) => json!({"error": "not_regular_file"}),
        Err(VaultError::Io(error)) => match error.kind() {
            io::ErrorKind::NotFound => json!({"error": "note_not_found"}),
            io::ErrorKind::InvalidData => json!({"error": "invalid_note_encoding"}),
            io::ErrorKind::PermissionDenied => json!({"error": "permission_denied"}),
            _ => json!({"error": "vault_io_error"}),
        },
    };
    Ok(CallToolResult::structured_error(error))
}

fn command_result<T: Serialize>(
    result: Result<T, CommandError>,
) -> Result<CallToolResult, ErrorData> {
    match result {
        Ok(value) => serde_json::to_value(value)
            .map(CallToolResult::structured)
            .map_err(|_| ErrorData::internal_error("Result serialization failed", None)),
        Err(error) => Ok(CallToolResult::structured_error(
            json!({"error": error.code}),
        )),
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let options = SessionOptions::from_env("pkm-mcp")?;
    let service = Server::new(options.open_vault()?, options.allow_write)
        .serve(rmcp::transport::stdio())
        .await?;
    service.waiting().await?;
    Ok(())
}
