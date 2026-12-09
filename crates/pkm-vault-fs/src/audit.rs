//! An append-only record of every write a client makes. Records hold paths,
//! revisions, byte offsets, and sizes, never note text. Each write appends an
//! `intent` record before the change and a `result` record after it; the
//! write is refused when the intent cannot be recorded. An intent without a
//! result means the process stopped during the write: check that path.

use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};

use pkm_core::{Note, Revision};
use serde::{Deserialize, Serialize};

use crate::{Vault, VaultError};

/// Longest accepted `reason`, in characters.
pub const MAX_REASON_CHARS: usize = 200;

/// Where audit records go. The file sink serves desktop, MCP, and mobile
/// hosts; a browser host can store records elsewhere.
pub trait AuditSink: Send + Sync {
    /// Stores one record durably before returning.
    fn append(&self, record: &AuditRecord) -> io::Result<()>;
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AuditPhase {
    Intent,
    Result,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct AuditRecord {
    /// Record format version.
    pub v: u32,
    pub phase: AuditPhase,
    /// Shared by the intent and result records of one write.
    pub pair_id: String,
    /// Milliseconds since the Unix epoch.
    pub time_ms: u64,
    pub vault_id: String,
    pub client: String,
    /// Random per opened vault, so records of one process group together.
    pub session: String,
    /// `edit`, `create`, `append_task`, `set_frontmatter`, `move`, or
    /// `link_update`.
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_id: Option<String>,
    pub path: String,
    /// Where a move puts the note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_path: Option<String>,
    /// The revision the write starts from; `None` when it creates a note.
    pub base_revision: Option<String>,
    pub planned_revision: String,
    pub start_byte: usize,
    pub end_byte: usize,
    pub removed_bytes: usize,
    pub inserted_bytes: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// `applied` or `failed`, on result records only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery_id: Option<String>,
}

/// One planned write, before it is recorded.
pub(crate) struct PlannedWrite<'a> {
    pub(crate) kind: &'static str,
    pub(crate) batch: Option<(&'a str, &'a str)>,
    pub(crate) path: &'a str,
    pub(crate) new_path: Option<&'a str>,
    pub(crate) base: Option<Revision>,
    pub(crate) planned: Revision,
    pub(crate) start: usize,
    pub(crate) end: usize,
    pub(crate) inserted: usize,
    pub(crate) reason: Option<&'a str>,
}

#[derive(Clone)]
pub(crate) struct Audit {
    sink: Arc<dyn AuditSink>,
    client: String,
    session: String,
    vault_id: String,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

/// A 16-hex-digit identifier, unique enough to tell records apart.
fn random_id() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_nanos());
    let seed = format!(
        "{}-{nanos}-{}-{:p}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed),
        &COUNTER
    );
    Note::from_source(seed).revision().to_string()[..16].to_owned()
}

/// A stable identifier for the vault at `path`: the first 16 hex digits of
/// the SHA-256 of its canonical path.
pub fn vault_id(path: &Path) -> String {
    let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    Note::from_source(canonical.to_string_lossy().into_owned())
        .revision()
        .to_string()[..16]
        .to_owned()
}

/// Checks that an agent-supplied reason is short, single-line text.
pub(crate) fn valid_reason(reason: Option<&str>) -> Result<(), VaultError> {
    match reason {
        Some(reason)
            if reason.trim().is_empty()
                || reason.chars().count() > MAX_REASON_CHARS
                || reason.chars().any(char::is_control) =>
        {
            Err(VaultError::InvalidReason)
        }
        _ => Ok(()),
    }
}

impl Audit {
    fn record(&self, planned: &PlannedWrite<'_>, phase: AuditPhase, pair_id: &str) -> AuditRecord {
        AuditRecord {
            v: 1,
            phase,
            pair_id: pair_id.to_owned(),
            time_ms: now_ms(),
            vault_id: self.vault_id.clone(),
            client: self.client.clone(),
            session: self.session.clone(),
            kind: planned.kind.to_owned(),
            batch_id: planned.batch.map(|(batch, _)| batch.to_owned()),
            item_id: planned.batch.map(|(_, item)| item.to_owned()),
            path: planned.path.to_owned(),
            new_path: planned.new_path.map(str::to_owned),
            base_revision: planned.base.map(|revision| revision.to_string()),
            planned_revision: planned.planned.to_string(),
            start_byte: planned.start,
            end_byte: planned.end,
            removed_bytes: planned.end - planned.start,
            inserted_bytes: planned.inserted,
            reason: planned.reason.map(str::to_owned),
            outcome: None,
            error_code: None,
            recovery_id: None,
        }
    }
}

impl Vault {
    /// Records every later write of this vault handle in `sink`.
    pub fn set_audit(&mut self, sink: Arc<dyn AuditSink>, client: &str, vault_id: &str) {
        self.audit = Some(Audit {
            sink,
            client: client.to_owned(),
            session: random_id(),
            vault_id: vault_id.to_owned(),
        });
    }

    pub fn is_audited(&self) -> bool {
        self.audit.is_some()
    }

    /// Runs `write` between an intent and a result record. Without an audit
    /// sink it only runs `write`. `recovery` extracts the recovery ID.
    pub(crate) fn audited<T>(
        &self,
        planned: PlannedWrite<'_>,
        write: impl FnOnce() -> Result<T, VaultError>,
        recovery: impl Fn(&T) -> Option<String>,
    ) -> Result<T, VaultError> {
        let Some(audit) = &self.audit else {
            return write();
        };
        let pair_id = random_id();
        audit
            .sink
            .append(&audit.record(&planned, AuditPhase::Intent, &pair_id))
            .map_err(|_| VaultError::AuditUnavailable)?;
        crate::crash_point("audit_intent");
        let result = write();
        crate::crash_point("audit_written");
        let mut record = audit.record(&planned, AuditPhase::Result, &pair_id);
        match &result {
            Ok(value) => {
                record.outcome = Some("applied".into());
                record.recovery_id = recovery(value);
            }
            Err(error) => {
                record.outcome = Some("failed".into());
                record.error_code = Some(error.code().into());
                if let VaultError::RecoveryRequired { id } = error {
                    record.recovery_id = Some(id.clone());
                }
            }
        }
        // The write already happened or failed; an unrecorded result leaves
        // an unpaired intent, which tells a reader to check the path.
        let _ = audit.sink.append(&record);
        result
    }
}

/// Appends JSON lines to a private file outside the vault. Each append opens
/// the file, takes an exclusive lock, writes one line, and syncs it, so
/// several processes can share one log.
pub struct FileAuditLog {
    path: PathBuf,
}

impl FileAuditLog {
    /// Opens or creates the log at `path`, which must not lie inside `vault`.
    pub fn open(path: impl Into<PathBuf>, vault: &Path) -> io::Result<Self> {
        let path = path.into();
        let parent = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let parent = fs::canonicalize(parent)?;
        let vault = fs::canonicalize(vault)?;
        if parent.starts_with(&vault) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "the audit log must be outside the vault",
            ));
        }
        let path = parent.join(path.file_name().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "the audit log needs a file name",
            )
        })?);
        let log = Self { path };
        log.open_file()?;
        Ok(log)
    }

    fn open_file(&self) -> io::Result<fs::File> {
        let mut options = OpenOptions::new();
        options.append(true).create(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        // Refuse a symbolic link planted at the log path.
        #[cfg(target_os = "linux")]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32);
        }
        #[cfg(not(target_os = "linux"))]
        if fs::symlink_metadata(&self.path).is_ok_and(|meta| meta.file_type().is_symlink()) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "the audit log must not be a symbolic link",
            ));
        }
        let file = options.open(&self.path)?;
        if !file.metadata()?.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "the audit log must be a regular file",
            ));
        }
        Ok(file)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl AuditSink for FileAuditLog {
    fn append(&self, record: &AuditRecord) -> io::Result<()> {
        let mut line = serde_json::to_vec(record).map_err(io::Error::other)?;
        line.push(b'\n');
        let mut file = self.open_file()?;
        file.lock()?;
        let written = file.write_all(&line).and_then(|()| file.sync_data());
        let _ = file.unlock();
        written
    }
}

/// Reads every whole record of a log; a torn last line is ignored.
pub fn read_audit_log(path: &Path) -> io::Result<Vec<AuditRecord>> {
    // On Windows the writer's `LockFileEx` lock is mandatory: a read during
    // an append fails with a lock violation until the append is done.
    #[cfg(windows)]
    let text = crate::windows::retry_busy(|| fs::read_to_string(path))?;
    #[cfg(not(windows))]
    let text = fs::read_to_string(path)?;
    Ok(text
        .lines()
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect())
}
