use std::{io, path::PathBuf};

use pkm_core::Note;
use serde::{Serialize, Serializer, ser::SerializeStruct};

use crate::{Vault, VaultError};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryStatus {
    Prepared,
    Applied,
    NeedsReview,
}

#[derive(Debug)]
pub enum RecoveryVersion {
    Note(Note),
    Missing,
    Unreadable(io::Error),
}

impl Serialize for RecoveryVersion {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut state = serializer.serialize_struct("RecoveryVersion", 3)?;
        match self {
            Self::Note(note) => {
                state.serialize_field("status", "available")?;
                state.serialize_field("revision", &note.revision().to_string())?;
                state.serialize_field("source", note.source())?;
            }
            Self::Missing => state.serialize_field("status", "missing")?,
            Self::Unreadable(_) => state.serialize_field("status", "unreadable")?,
        }
        state.end()
    }
}

fn serialize_note<S: Serializer>(note: &Note, serializer: S) -> Result<S::Ok, S::Error> {
    let mut state = serializer.serialize_struct("Note", 2)?;
    state.serialize_field("revision", &note.revision().to_string())?;
    state.serialize_field("source", note.source())?;
    state.end()
}

#[derive(Debug, Serialize)]
pub struct RecoveryReport {
    pub id: String,
    pub path: PathBuf,
    pub base_revision: String,
    pub status: RecoveryStatus,
    #[serde(serialize_with = "serialize_note")]
    pub proposed: Note,
    pub live: RecoveryVersion,
    pub displaced_path: Option<PathBuf>,
    pub displaced: Option<RecoveryVersion>,
    pub review_revision: String,
    pub acknowledged: bool,
}

#[derive(Serialize)]
pub struct RecoverySummary {
    pub id: String,
    pub path: PathBuf,
    pub status: RecoveryStatus,
    pub acknowledged: bool,
}

impl From<RecoveryReport> for RecoverySummary {
    fn from(report: RecoveryReport) -> Self {
        Self {
            id: report.id,
            path: report.path,
            status: report.status,
            acknowledged: report.acknowledged,
        }
    }
}

impl Vault {
    /// Opens a client session with one optional state directory for test writes.
    pub fn open_session(
        root: PathBuf,
        batch_state: Option<PathBuf>,
        recovery_state: Option<PathBuf>,
    ) -> Result<Self, VaultError> {
        match (batch_state, recovery_state) {
            (Some(_), Some(_)) => Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "set either PKM_BATCH_STATE or PKM_TEST_RECOVERY_STATE",
            )
            .into()),
            (None, Some(_state)) => {
                #[cfg(target_os = "linux")]
                return Self::open_with_recovery(root, _state);
                #[cfg(not(target_os = "linux"))]
                return Err(VaultError::RecoveryUnavailable);
            }
            (Some(state), None) => Self::open_with_batch_state(root, state),
            (None, None) => Self::open(root),
        }
    }

    pub fn can_recover(&self) -> bool {
        #[cfg(target_os = "linux")]
        {
            self.recovery.is_some()
        }
        #[cfg(not(target_os = "linux"))]
        false
    }

    /// Lists saved versions without changing the note or recovery records.
    pub fn recovery_reports(&self) -> Result<Vec<RecoveryReport>, VaultError> {
        #[cfg(target_os = "linux")]
        if let Some(store) = &self.recovery {
            let _guard = self.batch_store.as_ref().unwrap().lock()?;
            return store.reports(self);
        }
        Err(VaultError::RecoveryUnavailable)
    }

    pub fn recovery_summaries(&self) -> Result<Vec<RecoverySummary>, VaultError> {
        Ok(self
            .recovery_reports()?
            .into_iter()
            .map(RecoverySummary::from)
            .collect())
    }

    pub fn recovery_report(&self, _id: &str) -> Result<RecoveryReport, VaultError> {
        #[cfg(target_os = "linux")]
        if let Some(store) = &self.recovery {
            let _guard = self.batch_store.as_ref().unwrap().lock()?;
            return store.report(self, _id)?.ok_or(VaultError::RecoveryNotFound);
        }
        Err(VaultError::RecoveryUnavailable)
    }

    /// Acknowledges exactly the versions reviewed. The live note and retained files are untouched.
    pub fn acknowledge_recovery(
        &self,
        _id: &str,
        _review_revision: &str,
    ) -> Result<RecoveryReport, VaultError> {
        #[cfg(target_os = "linux")]
        if let Some(store) = &self.recovery {
            let _guard = self.batch_store.as_ref().unwrap().lock()?;
            return store.acknowledge(self, _id, _review_revision);
        }
        Err(VaultError::RecoveryUnavailable)
    }
}
