//! Mermaid edits: one fence of a note edited through the shared
//! revision-checked write path, planned by [`pkm_mermaid`].

use std::path::Path;

use pkm_core::{EditError, Revision};
use serde::Serialize;

use crate::{EditReceipt, Vault, VaultError};

/// The receipt of a mermaid edit.
#[derive(Debug, Serialize)]
pub struct MermaidReceipt {
    pub revision: String,
    /// False when the operations changed nothing; nothing was written.
    pub changed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery_id: Option<String>,
}

impl Vault {
    /// Applies `operations` to the mermaid fence `index` of the note at
    /// `path` if it is still at `expected_revision`, as one write.
    /// Bytes outside the planned patches stay byte for byte.
    pub fn edit_mermaid(
        &self,
        path: &str,
        expected_revision: Revision,
        index: usize,
        operations: &[pkm_mermaid::Operation],
        reason: Option<&str>,
    ) -> Result<MermaidReceipt, VaultError> {
        if !is_markdown_path(path) {
            return Err(VaultError::Mermaid(pkm_mermaid::EditError {
                code: "not_a_note",
                message: "mermaid edits apply to Markdown notes".to_owned(),
            }));
        }
        let current = self.read_note(path)?;
        if current.revision() != expected_revision {
            return Err(EditError::StaleRevision {
                actual: current.revision(),
            }
            .into());
        }
        let fences = pkm_mermaid::find_fences(current.source());
        let Some(fence) = fences.iter().find(|fence| fence.index == index) else {
            return Err(VaultError::Mermaid(pkm_mermaid::EditError {
                code: "diagram_not_found",
                message: format!("the note has no mermaid fence at index {index}"),
            }));
        };
        let body = &current.source()[fence.body_start..fence.body_end];
        let patches = pkm_mermaid::plan_edits(body, operations).map_err(VaultError::Mermaid)?;
        if patches.is_empty() {
            return Ok(MermaidReceipt {
                revision: current.revision().to_string(),
                changed: false,
                recovery_id: None,
            });
        }
        let shifted: Vec<pkm_core::transaction::Patch> = patches
            .iter()
            .map(|patch| pkm_core::transaction::Patch {
                start_byte: fence.body_start + patch.start_byte,
                end_byte: fence.body_start + patch.end_byte,
                replacement: patch.replacement.clone(),
            })
            .collect();
        let EditReceipt {
            note, recovery_id, ..
        } = self.edit_note_patches(path, expected_revision, &shifted, reason)?;
        Ok(MermaidReceipt {
            revision: note.revision().to_string(),
            changed: true,
            recovery_id,
        })
    }
}

fn is_markdown_path(path: &str) -> bool {
    Path::new(path)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
}
