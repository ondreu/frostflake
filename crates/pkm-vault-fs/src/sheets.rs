//! Sheets (`.csv` files) cell by cell: a page of the grid to read, and one
//! cell to set, planned by [`pkm_core::sheet`] as one byte patch and
//! written with the note rules (revision check, staged replace, audit).

use std::path::Path;

use pkm_core::{EditError, Revision, sheet};
use serde::Serialize;

use crate::{EditReceipt, Vault, VaultError};

/// Whether a path names a sheet.
pub fn is_sheet_path(path: &str) -> bool {
    Path::new(path)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("csv"))
}

/// Whether a path names a file that is read like a note but is not
/// Markdown: a sheet or a canvas. Note operations (tasks, front matter,
/// creates, byte edits over MCP) do not apply to it; a batch `move` does.
pub fn is_not_markdown_path(path: &str) -> bool {
    Path::new(path).extension().is_some_and(|extension| {
        extension.eq_ignore_ascii_case("csv") || extension.eq_ignore_ascii_case("canvas")
    })
}

/// A page of a sheet's grid.
#[derive(Debug, Serialize)]
pub struct SheetPage {
    pub path: String,
    pub revision: String,
    pub delimiter: String,
    /// Rows in the whole sheet, and the most cells any row has.
    pub total_rows: usize,
    pub total_columns: usize,
    /// The first row and column of this page.
    pub start_row: usize,
    pub start_column: usize,
    /// Each row's cells from `start_column`, at most the column limit.
    pub rows: Vec<Vec<String>>,
    /// Where the next page of rows starts, when there is one.
    pub next_row: Option<usize>,
    /// Whether rows have cells past this page's columns.
    pub more_columns: bool,
}

/// The receipt of a cell edit.
#[derive(Debug, Serialize)]
pub struct CellReceipt {
    pub revision: String,
    /// The cell's value before the edit (empty past the end of the sheet).
    pub old_value: String,
    /// False when the cell already had the value; nothing was written.
    pub changed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery_id: Option<String>,
}

fn require_sheet(path: &str) -> Result<(), VaultError> {
    if is_sheet_path(path) {
        Ok(())
    } else {
        Err(VaultError::InvalidSheet(
            "A sheet is a file ending in .csv.".into(),
        ))
    }
}

impl Vault {
    /// The CSV files in the folder of the one at `path`: what its formulas may
    /// read, and whose formulas may read it. One outside this client's scope is
    /// among them, marked hidden, so that an edit here does not break it unseen.
    /// A file in another encoding is left out, unless it may hold a formula
    /// that reads another file: that one could not follow, so it has no source.
    pub fn sheets_beside(&self, path: &str) -> Result<pkm_core::csv_block::Beside, VaultError> {
        use pkm_core::csv_block::{Beside, BesideFile};
        require_sheet(path)?;
        self.check_read(Path::new(path))?;
        let (directory, name) = self.note_location(Path::new(path))?;
        let folder = path.rsplit_once('/').map(|(folder, _)| folder);
        let name = name.to_string_lossy().into_owned();
        let mut files = Vec::new();
        for entry in directory.entries()? {
            let entry = entry?;
            let Ok(other) = entry.file_name().into_string() else {
                continue;
            };
            if other == name || !is_sheet_path(&other) || !entry.file_type()?.is_file() {
                continue;
            }
            let source = match crate::load_note(&directory, other.as_ref()) {
                Ok((note, _)) => Some(note.source().to_owned()),
                Err(VaultError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                    continue;
                }
                Err(error)
                    if matches!(error, VaultError::NotText)
                        || matches!(&error, VaultError::Io(io) if io.kind() == std::io::ErrorKind::InvalidData) =>
                {
                    match directory.read(&other) {
                        Ok(bytes) if !(bytes.contains(&b'=') && bytes.contains(&b'!')) => continue,
                        _ => None,
                    }
                }
                Err(_) => None,
            };
            let at = folder.map_or_else(|| other.clone(), |folder| format!("{folder}/{other}"));
            files.push(BesideFile {
                hidden: !self.can_read_path(&at),
                name: other,
                source,
            });
        }
        files.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(Beside { name, files })
    }

    /// A page of the sheet at `path`: rows from `start_row` (at most
    /// `row_limit`), cells from `start_column` (at most `column_limit`).
    pub fn read_sheet(
        &self,
        path: &str,
        start_row: usize,
        row_limit: usize,
        start_column: usize,
        column_limit: usize,
    ) -> Result<SheetPage, VaultError> {
        require_sheet(path)?;
        let note = self.read_note(path)?;
        let grid = sheet::parse(note.source())
            .map_err(|error| VaultError::InvalidSheet(error.to_string()))?;
        let total_rows = grid.rows.len();
        let total_columns = grid
            .rows
            .iter()
            .map(|row| row.cells.len())
            .max()
            .unwrap_or(0);
        let end = start_row.saturating_add(row_limit).min(total_rows);
        let rows: Vec<Vec<String>> = grid
            .rows
            .get(start_row.min(total_rows)..end)
            .unwrap_or_default()
            .iter()
            .map(|row| {
                row.cells
                    .iter()
                    .skip(start_column)
                    .take(column_limit)
                    .map(|cell| cell.value.clone())
                    .collect()
            })
            .collect();
        Ok(SheetPage {
            path: path.to_owned(),
            revision: note.revision().to_string(),
            delimiter: grid.delimiter.to_string(),
            total_rows,
            total_columns,
            start_row,
            start_column,
            rows,
            next_row: (end < total_rows).then_some(end),
            more_columns: start_column.saturating_add(column_limit) < total_columns,
        })
    }

    /// Sets one cell of the sheet at `path` if it is still at
    /// `expected_revision`: quoted as needed, a short row extended, rows
    /// added past the end; every other byte stays.
    pub fn set_cell(
        &self,
        path: &str,
        expected_revision: Revision,
        row: usize,
        column: usize,
        value: &str,
        reason: Option<&str>,
    ) -> Result<CellReceipt, VaultError> {
        require_sheet(path)?;
        if row > 1_000_000 || column > 10_000 {
            return Err(VaultError::InvalidSheet(
                "That cell is too far outside the sheet.".into(),
            ));
        }
        let current = self.read_note(path)?;
        if current.revision() != expected_revision {
            return Err(EditError::StaleRevision {
                actual: current.revision(),
            }
            .into());
        }
        let grid = sheet::parse(current.source())
            .map_err(|error| VaultError::InvalidSheet(error.to_string()))?;
        let old_value = grid
            .rows
            .get(row)
            .and_then(|record| record.cells.get(column))
            .map(|cell| cell.value.clone())
            .unwrap_or_default();
        let Some(patch) = grid.set(current.source(), row, column, value) else {
            return Ok(CellReceipt {
                revision: current.revision().to_string(),
                old_value,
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
        Ok(CellReceipt {
            revision: note.revision().to_string(),
            old_value,
            changed: true,
            recovery_id,
        })
    }
}
