//! Canvas (`.canvas`, JSON Canvas) card edits, planned by
//! [`pkm_core::canvas`] as one byte patch and written with the note rules
//! (revision check, staged replace, audit).

use std::path::Path;

use pkm_core::{EditError, Revision, canvas};
use serde::Serialize;

use crate::{EditReceipt, Vault, VaultError};

/// Whether a path names a canvas.
pub fn is_canvas_path(path: &str) -> bool {
    Path::new(path)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("canvas"))
}

/// The receipt of a card edit.
#[derive(Debug, Serialize)]
pub struct CardReceipt {
    pub revision: String,
    /// False when the card already had these values; nothing was written.
    pub changed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery_id: Option<String>,
}

impl Vault {
    /// Moves, resizes, or retexts the card `id` of the canvas at `path` if
    /// it is still at `expected_revision`; only those values change.
    pub fn edit_canvas_card(
        &self,
        path: &str,
        expected_revision: Revision,
        id: &str,
        edit: &canvas::CardEdit,
        reason: Option<&str>,
    ) -> Result<CardReceipt, VaultError> {
        if !is_canvas_path(path) {
            return Err(VaultError::Canvas(canvas::CanvasError::NotACanvas));
        }
        let current = self.read_note(path)?;
        if current.revision() != expected_revision {
            return Err(EditError::StaleRevision {
                actual: current.revision(),
            }
            .into());
        }
        let patch = canvas::edit_card(current.source(), id, edit).map_err(VaultError::Canvas)?;
        let Some(patch) = patch else {
            return Ok(CardReceipt {
                revision: current.revision().to_string(),
                changed: false,
                recovery_id: None,
            });
        };
        let EditReceipt { note, recovery_id } = self.edit_note_with_reason(
            path,
            expected_revision,
            patch.start..patch.end,
            &patch.replacement,
            reason,
        )?;
        Ok(CardReceipt {
            revision: note.revision().to_string(),
            changed: true,
            recovery_id,
        })
    }
}
