//! Note version history over sync (T17): the vault-side façade hosts
//! call. The history itself lives in the sync source — the server's
//! retained versions or the mesh's append-only logs — and this module
//! only decides scope and the local vault's part: which paths this
//! client may see, and restoring an old version as a new one through
//! the ordinary revision-checked edit path. Restoring never rewrites
//! history; the restored bytes become the note's next version, and
//! bytes outside the note are never touched. A vault with no sync
//! source keeps no earlier versions, which is the typed `no_history`
//! error, so hosts can say so in words.

use pkm_core::{Revision, transaction::Patch};

use crate::VaultError;

/// The current note lined up against one retained version, as MCP and
/// the history view show it: `note` lines are only in the current text,
/// `copy` lines only in the selected version.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct VersionComparison {
    pub path: String,
    /// The selected version's revision (echoed back).
    pub revision: String,
    /// The current note's revision.
    pub current_revision: String,
    /// The compared lines, or null when either side is non-UTF-8 or past
    /// the core compare cap. Empty when the texts are identical.
    pub lines: Option<Vec<ComparedVersionLine>>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct ComparedVersionLine {
    /// `same`, `note` (only in the current text), or `copy` (only in the
    /// selected version).
    pub side: String,
    pub text: String,
}

/// The history-source kinds a host can plug in. The sync engine and the
/// mesh replica answer through it; hosts compose, this module decides.
pub trait HistorySource {
    /// This note's retained versions, newest first.
    fn versions(&self, path: &str) -> Result<Vec<pkm_core::versions::NoteVersion>, HistoryError>;
    /// One retained version's bytes by its listing revision.
    fn version_bytes(&self, path: &str, revision: &str) -> Result<Vec<u8>, HistoryError>;
}

/// Why a history read failed, without any secret or key material: hosts
/// map it to the vault's typed errors. `NoHistory` is the unsynced
/// vault's answer; `NotFound` a revision this source does not retain.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HistoryError {
    NoHistory,
    NotFound,
    /// Anything else (transport, tampered metadata): the message carries
    /// no keys, tokens, or note bytes.
    Failed(String),
}

impl std::fmt::Display for HistoryError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoHistory => formatter.write_str("no version history"),
            Self::NotFound => formatter.write_str("version not found"),
            Self::Failed(message) => formatter.write_str(message),
        }
    }
}

impl From<HistoryError> for VaultError {
    fn from(error: HistoryError) -> Self {
        match error {
            HistoryError::NoHistory => VaultError::NoHistory,
            HistoryError::NotFound => VaultError::VersionNotFound,
            HistoryError::Failed(message) => VaultError::Io(std::io::Error::other(message)),
        }
    }
}

impl crate::Vault {
    /// Scope-checks a history listing for `path` and returns it from
    /// `source`, newest first. An unsynced vault answers `no_history`.
    pub fn note_versions(
        &self,
        source: &dyn HistorySource,
        path: &str,
    ) -> Result<Vec<pkm_core::versions::NoteVersion>, VaultError> {
        self.check_read(std::path::Path::new(path))?;
        source.versions(path).map_err(VaultError::from)
    }

    /// Scope-checks and reads one retained version's bytes.
    pub fn read_note_version(
        &self,
        source: &dyn HistorySource,
        path: &str,
        revision: &str,
    ) -> Result<Vec<u8>, VaultError> {
        self.check_read(std::path::Path::new(path))?;
        source
            .version_bytes(path, revision)
            .map_err(VaultError::from)
    }

    /// Lines up the note as it stands now against one retained version,
    /// for "what changed" in the history view and through MCP: `note` is
    /// the current text, `copy` the selected version. `lines` is empty
    /// when the versions have identical text, and null when either is
    /// non-UTF-8 or past the core compare cap.
    pub fn compare_note_version(
        &self,
        source: &dyn HistorySource,
        path: &str,
        revision: &str,
    ) -> Result<VersionComparison, VaultError> {
        self.check_read(std::path::Path::new(path))?;
        let selected = source
            .version_bytes(path, revision)
            .map_err(VaultError::from)?;
        let current = self.read_note(path)?;
        let lines = match (
            std::str::from_utf8(current.source().as_bytes()),
            std::str::from_utf8(&selected),
        ) {
            (Ok(note), Ok(previous)) => {
                pkm_core::compare::compare_lines(note, previous).map(|compared| {
                    compared
                        .into_iter()
                        .map(|line| ComparedVersionLine {
                            side: match line.side {
                                pkm_core::compare::Side::Same => "same",
                                pkm_core::compare::Side::Note => "note",
                                pkm_core::compare::Side::Copy => "copy",
                            }
                            .to_string(),
                            text: line.text,
                        })
                        .collect::<Vec<_>>()
                })
            }
            _ => None,
        };
        Ok(VersionComparison {
            path: path.to_string(),
            revision: revision.to_string(),
            current_revision: current.revision().to_string(),
            lines,
        })
    }

    /// Restores a retained version as the note's next version (T17): the
    /// old bytes go in through the ordinary revision-checked edit path,
    /// against the note's current revision, so history only ever grows
    /// and bytes outside the note are untouched. A non-UTF-8 version
    /// cannot be restored into a Markdown note this way and is refused
    /// with `invalid_note_encoding` before anything is written; binary
    /// attachments restore through their own byte path.
    pub fn restore_note_version(
        &self,
        source: &dyn HistorySource,
        path: &str,
        revision: &str,
    ) -> Result<crate::EditReceipt, VaultError> {
        self.check_write(std::path::Path::new(path))?;
        let bytes = self.read_note_version(source, path, revision)?;
        let text = String::from_utf8(bytes).map_err(|_| {
            VaultError::Io(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "this version is not UTF-8 text and cannot be restored into a note",
            ))
        })?;
        let current = self.read_note(path)?;
        let expected: Revision = current.revision();
        let patches = [Patch {
            start_byte: 0,
            end_byte: current.source().len(),
            replacement: text,
        }];
        self.edit_note_patches(path, expected, &patches, Some("version restored"))
    }
}
