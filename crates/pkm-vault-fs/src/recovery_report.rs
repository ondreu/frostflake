use std::{io, path::PathBuf, time::Duration};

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

/// Which recovery records [`Vault::prune_recovery`] may remove.
#[derive(Clone, Debug)]
pub struct PruneOptions {
    /// How long every file of a record must have been unchanged.
    pub quiet: Duration,
    /// The newest records of each path are kept whatever their state.
    pub keep_per_path: usize,
    /// List the candidates without removing anything.
    pub dry_run: bool,
    /// Remove only these records, normally the ids a dry run listed, so
    /// nothing is removed that the caller has not seen. Other candidates are
    /// still listed.
    pub only: Option<Vec<String>>,
}

impl Default for PruneOptions {
    fn default() -> Self {
        Self {
            quiet: Duration::from_secs(7 * 24 * 60 * 60),
            keep_per_path: 3,
            dry_run: true,
            only: None,
        }
    }
}

/// A record that may be removed: `applied`, or `needs_review` and
/// acknowledged, quiet long enough, and not among the newest of its path.
#[derive(Debug, Serialize)]
pub struct PruneCandidate {
    pub id: String,
    pub path: PathBuf,
    pub status: RecoveryStatus,
    pub acknowledged: bool,
    /// The newest modification time among the record's files, in
    /// milliseconds since the Unix epoch.
    pub last_modified_ms: u64,
    /// Inside the write scope; only these are removed.
    pub writable: bool,
}

#[derive(Debug, Serialize)]
pub struct PruneReport {
    pub dry_run: bool,
    /// Candidates inside the read scope.
    pub candidates: Vec<PruneCandidate>,
    /// Records removed.
    pub pruned: Vec<String>,
    /// Candidates kept because they changed while being removed.
    pub changed: Vec<String>,
    /// Candidates kept because a file was held by another process. They are
    /// tried again on the next pass; empty on Linux, where open files can be
    /// removed.
    pub held: Vec<String>,
}

impl Vault {
    /// Removes old recovery records on request only, never on its own. A
    /// record is removed only when it is a candidate (see [`PruneCandidate`])
    /// inside the write scope and unchanged when checked again after moving
    /// it aside; each removal is audited. `prepared` and unacknowledged
    /// `needs_review` records are never removed.
    pub fn prune_recovery(
        &self,
        _options: &PruneOptions,
        _reason: Option<&str>,
    ) -> Result<PruneReport, VaultError> {
        crate::audit::valid_reason(_reason)?;
        #[cfg(any(target_os = "linux", windows))]
        if let Some(store) = &self.recovery {
            let _guard = crate::SAVE_LOCK
                .lock()
                .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
            let _journal = self.batch_store.as_ref().unwrap().lock()?;
            return store.prune(self, _options, _reason, std::time::SystemTime::now());
        }
        Err(VaultError::RecoveryUnavailable)
    }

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
                #[cfg(any(target_os = "linux", windows))]
                return Self::open_with_recovery(root, _state);
                #[cfg(not(any(target_os = "linux", windows)))]
                return Err(VaultError::RecoveryUnavailable);
            }
            (Some(state), None) => Self::open_with_batch_state(root, state),
            (None, None) => Self::open(root),
        }
    }

    pub fn can_recover(&self) -> bool {
        #[cfg(any(target_os = "linux", windows))]
        {
            self.recovery.is_some()
        }
        #[cfg(not(any(target_os = "linux", windows)))]
        false
    }

    /// Lists saved versions without changing the note or recovery records.
    pub fn recovery_reports(&self) -> Result<Vec<RecoveryReport>, VaultError> {
        #[cfg(any(target_os = "linux", windows))]
        if let Some(store) = &self.recovery {
            let _guard = self.batch_store.as_ref().unwrap().lock_for_reading()?;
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
        #[cfg(any(target_os = "linux", windows))]
        if let Some(store) = &self.recovery {
            let _guard = self.batch_store.as_ref().unwrap().lock_for_reading()?;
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
        #[cfg(any(target_os = "linux", windows))]
        if let Some(store) = &self.recovery {
            let _guard = self.batch_store.as_ref().unwrap().lock()?;
            return store.acknowledge(self, _id, _review_revision);
        }
        Err(VaultError::RecoveryUnavailable)
    }
}
