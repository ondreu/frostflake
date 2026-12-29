//! Canvas (`.canvas`, JSON Canvas) card edits and lists of changes, each
//! planned by [`pkm_core::canvas`] as one byte patch and written with the
//! note rules (revision check, staged replace, audit).

use std::path::Path;

use pkm_core::{EditError, Revision, canvas, sheet::Patch};
use serde::Serialize;

use crate::audit::{PlannedWrite, valid_reason};
use crate::{EditReceipt, NoteReceipt, Vault, VaultError};

/// Whether a path names a canvas.
pub fn is_canvas_path(path: &str) -> bool {
    Path::new(path)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("canvas"))
}

/// A canvas without cards, as the apps and Obsidian write one.
const EMPTY_CANVAS: &str = "{\n\t\"nodes\":[],\n\t\"edges\":[]\n}\n";

/// The receipt of a card edit or a list of canvas changes.
#[derive(Debug, Serialize)]
pub struct CardReceipt {
    pub revision: String,
    /// False when the canvas already had these values; nothing was written.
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
        self.write_canvas_plan(path, expected_revision, reason, |source| {
            canvas::edit_card(source, id, edit)
        })
    }

    /// Applies `ops` in order to the canvas at `path` if it is still at
    /// `expected_revision`, as one write: edits, moves (a group with what
    /// lies inside it), nodes and edges added or removed. Bytes no
    /// operation changed stay; the first failing operation writes nothing.
    pub fn change_canvas(
        &self,
        path: &str,
        expected_revision: Revision,
        ops: &[canvas::CanvasOp],
        reason: Option<&str>,
    ) -> Result<CardReceipt, VaultError> {
        self.write_canvas_plan(path, expected_revision, reason, |source| {
            canvas::plan_changes(source, ops)
        })
    }

    /// Writes a new canvas at `path` holding `nodes`, then `edges` between
    /// them, planned as [`Vault::change_canvas`] plans them. The path must be
    /// free: nothing is ever overwritten. In a notebook of objects the file
    /// goes to its canvas folder; the receipt holds the path used.
    pub fn create_canvas(
        &self,
        path: &str,
        nodes: Vec<canvas::NewNode>,
        edges: Vec<canvas::NewEdge>,
        reason: Option<&str>,
    ) -> Result<NoteReceipt, VaultError> {
        valid_reason(reason)?;
        if !is_canvas_path(path) {
            return Err(VaultError::Canvas(canvas::CanvasError::NotACanvas));
        }
        let ops: Vec<canvas::CanvasOp> = nodes
            .into_iter()
            .map(|node| canvas::CanvasOp::Add { node })
            .chain(
                edges
                    .into_iter()
                    .map(|edge| canvas::CanvasOp::Connect { edge }),
            )
            .collect();
        let mut source = EMPTY_CANVAS.to_owned();
        if let Some(patch) = canvas::plan_changes(&source, &ops).map_err(VaultError::Canvas)? {
            source.replace_range(patch.start..patch.end, &patch.replacement);
        }
        let path = self.place_new_file(path)?;
        self.keep_links(&path)?;
        let revision = pkm_core::Note::from_source(source.clone()).revision();
        let bytes = source.as_bytes();
        let write = || -> Result<(), VaultError> {
            let (directory, name) = self.movable_location(Path::new(&path))?;
            self.clear_leftover(&path)?;
            crate::staging::StagedFile::commit_created(&directory, name, bytes)?;
            crate::durable::sync_directory_after(&directory, "created_file_directory")?;
            Ok(())
        };
        self.audited(
            PlannedWrite {
                kind: "create_file",
                batch: None,
                path: &path,
                new_path: None,
                base: None,
                planned: revision,
                start: 0,
                end: 0,
                inserted: bytes.len(),
                reason,
            },
            write,
            |_| None,
        )
        .map_err(|error| match error.code() {
            "note_exists" => taken(&path),
            _ => error,
        })?;
        Ok(NoteReceipt {
            path,
            revision: revision.to_string(),
        })
    }

    /// Where a new file at `path` goes, after the checks every new file
    /// passes: a portable path with no hidden part, in the write scope, not
    /// differing from another name only in case, and in a folder that is
    /// there. The folder a notebook of objects itself names is made.
    pub(crate) fn place_new_file(&self, requested: &str) -> Result<String, VaultError> {
        if pkm_core::portable::check_relative_path(requested).is_err()
            || requested.split('/').any(|part| part.starts_with('.'))
        {
            return Err(VaultError::InvalidNotePath);
        }
        let path = self.notebook_kind()?.file_path(requested, None);
        let target = Path::new(&path);
        self.check_write(target)?;
        self.refuse_case_collision(&path)?;
        match self.movable_location(target) {
            Ok((directory, name)) => {
                if directory.symlink_metadata(name).is_ok() {
                    return Err(taken(&path));
                }
            }
            Err(error) if error.code() == "note_not_found" => {
                if path == requested {
                    let folder = path.rsplit_once('/').map_or("", |(folder, _)| folder);
                    return Err(VaultError::Attachment {
                        code: "folder_not_found",
                        message: format!("the folder {folder:?} does not exist"),
                    });
                }
                crate::objects::ensure_parent_dir(self, &path)?;
            }
            Err(error) => return Err(error),
        }
        Ok(path)
    }

    /// Refuses a new file whose name or folder is there in other letters.
    pub(crate) fn refuse_case_collision(&self, path: &str) -> Result<(), VaultError> {
        let Some((related, reason)) = self.case_collision(Path::new(path), None)? else {
            return Ok(());
        };
        Err(VaultError::Attachment {
            code: reason,
            message: format!(
                "{path} differs only in upper and lower case (or Unicode form) from {related}"
            ),
        })
    }

    /// Plans one patch on the canvas at `path`, at `expected_revision`, and
    /// writes it with the note rules.
    fn write_canvas_plan(
        &self,
        path: &str,
        expected_revision: Revision,
        reason: Option<&str>,
        plan: impl FnOnce(&str) -> Result<Option<Patch>, canvas::CanvasError>,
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
        let Some(patch) = plan(current.source()).map_err(VaultError::Canvas)? else {
            return Ok(CardReceipt {
                revision: current.revision().to_string(),
                changed: false,
                recovery_id: None,
            });
        };
        let EditReceipt {
            note, recovery_id, ..
        } = self.edit_note_with_reason(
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

fn taken(path: &str) -> VaultError {
    VaultError::Attachment {
        code: "exists",
        message: format!("{path} already exists; nothing was written over it"),
    }
}
