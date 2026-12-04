use std::{fmt, io, path::Path};

use pkm_core::{
    EditError, Note, Revision,
    commands::{Citation, CitationResult, SearchPage, SearchRequest},
    search::Query,
};
use serde::Serialize;

use crate::{Vault, VaultError, load_note};

#[derive(Debug, Serialize)]
pub struct CommandError {
    pub code: &'static str,
}

impl CommandError {
    pub(crate) fn new(code: &'static str) -> Self {
        Self { code }
    }
}

impl fmt::Display for CommandError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.code)
    }
}

impl std::error::Error for CommandError {}

impl From<VaultError> for CommandError {
    fn from(error: VaultError) -> Self {
        let code = match error {
            VaultError::InvalidNotePath => "invalid_note_path",
            VaultError::NotRegularFile => "not_regular_file",
            VaultError::Edit(EditError::StaleRevision { .. }) => "conflict",
            VaultError::Edit(EditError::InvalidRange) => "invalid_byte_range",
            VaultError::Io(error) => match error.kind() {
                io::ErrorKind::NotFound => "note_not_found",
                io::ErrorKind::InvalidData => "invalid_note_encoding",
                io::ErrorKind::PermissionDenied => "permission_denied",
                _ => "vault_io_error",
            },
        };
        Self::new(code)
    }
}

impl From<io::Error> for CommandError {
    fn from(error: io::Error) -> Self {
        VaultError::from(error).into()
    }
}

impl Vault {
    pub fn search(&self, request: SearchRequest) -> Result<SearchPage, CommandError> {
        let query = Query::try_from(request).map_err(|error| CommandError::new(error.code()))?;
        let prefix = query.folder().unwrap_or("");
        if query.folder().is_some() && wire_path(prefix).is_none() {
            return Err(CommandError::new("invalid_folder"));
        }
        let notes = self.collect_notes(prefix)?;
        query
            .search(notes)
            .map_err(|error| CommandError::new(error.code()))
    }

    pub fn resolve_citation(&self, citation: Citation) -> Result<CitationResult, CommandError> {
        let path =
            wire_path(&citation.path).ok_or_else(|| CommandError::new("invalid_note_path"))?;
        let revision = citation
            .revision
            .parse::<Revision>()
            .map_err(|_| CommandError::new("invalid_revision"))?;
        let digest = citation
            .quote_sha256
            .parse::<Revision>()
            .map_err(|_| CommandError::new("invalid_citation"))?;
        let note = match self.read_note(path) {
            Ok(note) => note,
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(CitationResult::Stale {
                    current_revision: None,
                });
            }
            Err(error) => return Err(error.into()),
        };
        if note.revision() != revision {
            return Ok(CitationResult::Stale {
                current_revision: Some(note.revision().to_string()),
            });
        }
        let quote = note
            .source()
            .get(citation.start_byte..citation.end_byte)
            .filter(|quote| !quote.is_empty() && Revision::from_bytes(quote.as_bytes()) == digest)
            .ok_or_else(|| CommandError::new("invalid_citation"))?;
        Ok(CitationResult::Valid {
            quote: quote.to_owned(),
        })
    }

    fn collect_notes(&self, prefix: &str) -> Result<Vec<(String, Note)>, VaultError> {
        let mut notes = Vec::new();
        let mut folders = vec![prefix.to_owned()];
        while let Some(prefix) = folders.pop() {
            let directory = self.open_folder(Path::new(&prefix).components())?;
            for entry in directory.entries()? {
                let entry = entry?;
                let name = entry.file_name();
                let Some(name) = name.to_str().filter(|name| wire_path(name).is_some()) else {
                    continue;
                };
                let kind = entry.file_type()?;
                let path = if prefix.is_empty() {
                    name.to_owned()
                } else {
                    format!("{prefix}/{name}")
                };
                if kind.is_dir() {
                    folders.push(path);
                } else if kind.is_file()
                    && Path::new(name)
                        .extension()
                        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
                {
                    match load_note(&directory, name.as_ref()) {
                        Ok((note, _)) => notes.push((path, note)),
                        Err(VaultError::Io(error))
                            if matches!(
                                error.kind(),
                                io::ErrorKind::NotFound | io::ErrorKind::InvalidData
                            ) => {}
                        Err(error) => return Err(error),
                    }
                }
            }
        }
        Ok(notes)
    }
}

/// A portable wire path has unambiguous separators and contains no hidden metadata.
pub(crate) fn wire_path(value: &str) -> Option<&Path> {
    (!value.contains(['\\', ':', '\0'])
        && value
            .split('/')
            .all(|segment| !segment.is_empty() && !segment.starts_with('.')))
    .then(|| Path::new(value))
}
