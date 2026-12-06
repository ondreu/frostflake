//! The sync client as an engine without I/O of its own: it talks to the
//! server through [`Transport`], to the local vault through [`Replica`],
//! and keeps its state through [`StateStore`], so desktop, Android, web,
//! and `pkm-mcp` share one implementation.
//!
//! One round ([`Engine::sync`]) sends an unfinished push, pulls and applies
//! remote versions (merging into local edits), then scans the replica and
//! pushes each local change against the version it was based on. A push
//! that loses the compare-and-swap is dropped; the next pull merges the
//! winner into the local file, and the next scan pushes the merge.

use std::collections::{BTreeMap, BTreeSet};

use pkm_core::merge::{Merge, merge3};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    BlobId, Changes, Content, EnvelopeError, FileId, Heads, Metadata, Push, PushResult, Sequenced,
    VaultId, VaultKey, Version, VersionId,
    naming::{Placed, conflict_copy, free_numbered, path_key, resolve_collisions},
    protocol::{open_content, open_metadata, seal_content, seal_metadata},
};

/// Rounds of push, pull, and merge before [`Engine::sync`] gives up on
/// converging for now.
pub const MAX_ROUNDS: usize = 4;

/// The sync server's API.
#[allow(async_fn_in_trait)]
pub trait Transport {
    async fn heads(&self) -> Result<Heads, SyncError>;
    async fn changes(&self, after: u64) -> Result<Changes, SyncError>;
    async fn missing_blobs(&self, blobs: &[BlobId]) -> Result<Vec<BlobId>, SyncError>;
    async fn put_blob(&self, blob: BlobId, bytes: &[u8]) -> Result<(), SyncError>;
    async fn get_blob(&self, blob: BlobId) -> Result<Vec<u8>, SyncError>;
    async fn push(&self, push: &Push) -> Result<PushResult, SyncError>;
}

/// The local vault. Paths are vault-relative with `/` separators. Writes
/// are revision-checked like every write through the core: `expected` is
/// the revision the caller saw, or `None` when the file must not exist.
pub trait Replica {
    /// Every synced file and the SHA-256 of its bytes.
    fn list(&self) -> Result<Vec<(String, String)>, SyncError>;
    fn read(&self, path: &str) -> Result<Vec<u8>, SyncError>;
    fn write(&self, path: &str, bytes: &[u8], expected: Option<&str>) -> Result<(), SyncError>;
    fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), SyncError>;
    fn delete(&self, path: &str, expected: &str) -> Result<(), SyncError>;
}

/// Durable sync state outside the vault.
pub trait StateStore {
    fn load(&self) -> Result<Option<SyncState>, SyncError>;
    /// Replaces the state durably before returning.
    fn save(&self, state: &SyncState) -> Result<(), SyncError>;
    /// The plaintext of a synced revision, kept as a merge base.
    fn save_base(&self, revision: &str, bytes: &[u8]) -> Result<(), SyncError>;
    fn load_base(&self, revision: &str) -> Result<Option<Vec<u8>>, SyncError>;
    /// Sealed blobs of the unfinished push, so a retry sends the same ids.
    fn save_outgoing(&self, blob: BlobId, bytes: &[u8]) -> Result<(), SyncError>;
    fn load_outgoing(&self, blob: BlobId) -> Result<Vec<u8>, SyncError>;
    fn clear_outgoing(&self) -> Result<(), SyncError>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncError {
    /// The server or the network failed; try again later.
    Transport(String),
    /// The replica refused a write: its revision changed (an edit raced the
    /// sync), or the file system failed. The next round retries.
    Replica(String),
    State(String),
    /// A version could not be opened or does not match its metadata: the
    /// wrong key, or tampering.
    Envelope(String),
    /// The server refused a push as malformed.
    Invalid(String),
}

impl std::fmt::Display for SyncError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Transport(message) => write!(formatter, "sync server: {message}"),
            Self::Replica(message) => write!(formatter, "vault: {message}"),
            Self::State(message) => write!(formatter, "sync state: {message}"),
            Self::Envelope(message) => write!(formatter, "encryption: {message}"),
            Self::Invalid(message) => write!(formatter, "refused push: {message}"),
        }
    }
}

impl std::error::Error for SyncError {}

impl From<EnvelopeError> for SyncError {
    fn from(error: EnvelopeError) -> Self {
        Self::Envelope(error.to_string())
    }
}

/// What the device knows about a synced file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileState {
    pub path: String,
    pub version: VersionId,
    /// SHA-256 of the synced bytes; the local file differs when edited.
    pub revision: String,
    pub created: u64,
    pub deleted: bool,
}

/// A push sent but not yet answered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pending {
    pub push: Push,
    /// Per version: the path and the plaintext revision it records.
    pub records: Vec<(String, String)>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncState {
    /// The last vault sequence applied to the replica.
    pub applied: u64,
    pub files: BTreeMap<FileId, FileState>,
    pub pending: Option<Pending>,
}

/// What one call to [`Engine::sync`] did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Report {
    pub pulled: usize,
    pub pushed: usize,
    pub merged: Vec<String>,
    /// Conflict copies made, with the note each belongs to.
    pub conflicts: Vec<(String, String)>,
    /// Files moved because another file claimed their path.
    pub renamed: Vec<(String, String)>,
    /// False when changes kept racing and another round is needed.
    pub converged: bool,
}

pub struct Engine<'a, T, R, S> {
    pub vault: VaultId,
    pub key: &'a VaultKey,
    /// Shown in conflict copy names and metadata.
    pub device: String,
    /// The device's clock for display only, in milliseconds.
    pub now_ms: u64,
    pub transport: &'a T,
    pub replica: &'a R,
    pub store: &'a S,
}

pub fn revision_of(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

impl<T: Transport, R: Replica, S: StateStore> Engine<'_, T, R, S> {
    pub async fn sync(&self) -> Result<Report, SyncError> {
        let mut state = self.store.load()?.unwrap_or_default();
        let mut report = Report::default();
        for _ in 0..MAX_ROUNDS {
            if let Some(pending) = state.pending.clone() {
                self.send(&mut state, pending, &mut report).await?;
            }
            self.pull(&mut state, &mut report).await?;
            let changes = self.scan(&state)?;
            if changes.is_empty() {
                report.converged = true;
                return Ok(report);
            }
            for change in changes {
                let pending = self.prepare(change)?;
                state.pending = Some(pending.clone());
                self.store.save(&state)?;
                if !self.send(&mut state, pending, &mut report).await? {
                    // Lost a compare-and-swap: pull and merge first.
                    break;
                }
            }
        }
        Ok(report)
    }

    /// Sends the pending push. Returns false when a parent was no longer the
    /// head; the push is dropped and the next pull merges.
    async fn send(
        &self,
        state: &mut SyncState,
        pending: Pending,
        report: &mut Report,
    ) -> Result<bool, SyncError> {
        let blobs: Vec<BlobId> = pending
            .push
            .versions
            .iter()
            .flat_map(|version| match &version.content {
                Content::Chunks { blobs } => blobs.clone(),
                _ => Vec::new(),
            })
            .collect();
        for blob in self.transport.missing_blobs(&blobs).await? {
            let bytes = self.store.load_outgoing(blob)?;
            self.transport.put_blob(blob, &bytes).await?;
        }
        let accepted = match self.transport.push(&pending.push).await? {
            PushResult::Accepted { seqs } => {
                for ((version, (path, revision)), seq) in
                    pending.push.versions.iter().zip(&pending.records).zip(seqs)
                {
                    let created = state.files.get(&version.file_id).map_or(seq, |f| f.created);
                    state.files.insert(
                        version.file_id,
                        FileState {
                            path: path.clone(),
                            version: version.version_id,
                            revision: revision.clone(),
                            created,
                            deleted: version.content == Content::Tombstone,
                        },
                    );
                }
                report.pushed += pending.push.versions.len();
                true
            }
            PushResult::Conflict { .. } => false,
            PushResult::MissingBlobs { blobs } => {
                return Err(SyncError::Transport(format!(
                    "server still lacks {} blobs after upload",
                    blobs.len()
                )));
            }
            PushResult::Invalid { reason } => return Err(SyncError::Invalid(reason)),
        };
        state.pending = None;
        self.store.save(state)?;
        self.store.clear_outgoing()?;
        Ok(accepted)
    }

    async fn pull(&self, state: &mut SyncState, report: &mut Report) -> Result<(), SyncError> {
        if state.applied == 0 && state.files.is_empty() {
            // A new device starts from the heads, not the whole history.
            let heads = self.transport.heads().await?;
            for head in &heads.heads {
                self.apply(state, head, report).await?;
            }
            state.applied = heads.sequence;
            self.settle(state, report)?;
            self.store.save(state)?;
        }
        loop {
            let page = self.transport.changes(state.applied).await?;
            for sequenced in &page.versions {
                self.apply(state, sequenced, report).await?;
                state.applied = sequenced.seq;
            }
            if !page.versions.is_empty() {
                self.settle(state, report)?;
                self.store.save(state)?;
            }
            if !page.more {
                return Ok(());
            }
        }
    }

    async fn content(&self, version: &Version, metadata: &Metadata) -> Result<Vec<u8>, SyncError> {
        let bytes = match &version.content {
            Content::Chunks { blobs } => {
                let mut sealed = Vec::with_capacity(blobs.len());
                for blob in blobs {
                    sealed.push(self.transport.get_blob(*blob).await?);
                }
                open_content(self.key, self.vault, version, &sealed)?
            }
            Content::Inherit => self
                .store
                .load_base(&metadata.revision)?
                .ok_or_else(|| SyncError::State("the inherited content is not known".into()))?,
            Content::Tombstone => return Ok(Vec::new()),
        };
        if revision_of(&bytes) != metadata.revision {
            return Err(SyncError::Envelope(
                "content does not match its revision".into(),
            ));
        }
        Ok(bytes)
    }

    /// Applies one remote version to the replica, merging into a local edit.
    async fn apply(
        &self,
        state: &mut SyncState,
        sequenced: &Sequenced,
        report: &mut Report,
    ) -> Result<(), SyncError> {
        let version = &sequenced.version;
        let known = state.files.get(&version.file_id).cloned();
        if known
            .as_ref()
            .is_some_and(|file| file.version == version.version_id)
        {
            return Ok(()); // Our own push, coming back.
        }
        let metadata = open_metadata(self.key, self.vault, version)?;
        let theirs = self.content(version, &metadata).await?;
        report.pulled += 1;
        let local = self.local_revisions()?;
        let deleted = version.content == Content::Tombstone;

        match known.filter(|file| !file.deleted) {
            None => {
                let key = path_key(&metadata.path);
                let occupant = local.iter().find(|(path, _)| path_key(path) == key);
                let tracked = occupant.is_some_and(|(path, _)| {
                    state.files.values().any(|file| {
                        !file.deleted && path_key(&file.path) == key && file.path == **path
                    })
                });
                if !deleted && !tracked {
                    // An untracked local file in the way keeps its bytes
                    // under a free name; the next scan pushes it.
                    if let Some((path, current)) = occupant {
                        let aside = free_numbered(path, &self.taken(&local));
                        self.replica.rename(path, &aside, current)?;
                    }
                    self.replica.write(&metadata.path, &theirs, None)?;
                }
                // A tracked file in the way is a path collision: `settle`
                // decides who keeps the path once the base is saved.
            }
            Some(file) => {
                let current = local.get(&file.path).cloned();
                let edited = current.as_ref() != Some(&file.revision);
                let mut path = file.path.clone();
                if deleted {
                    if let Some(current) = &current {
                        if edited {
                            // Never lose an edit to a delete: keep it as a
                            // new file under a conflict name.
                            let copy = conflict_copy(&path, &self.label(), &self.taken(&local));
                            self.replica.rename(&path, &copy, current)?;
                            report.conflicts.push((copy, path.clone()));
                        } else {
                            self.replica.delete(&path, current)?;
                        }
                    }
                } else {
                    if metadata.path != path {
                        if let Some(current) = &current {
                            self.replica.rename(&path, &metadata.path, current)?;
                        }
                        path = metadata.path.clone();
                    }
                    match &current {
                        None => self.replica.write(&path, &theirs, None)?,
                        Some(current) if !edited => {
                            if *current != metadata.revision {
                                self.replica.write(&path, &theirs, Some(current))?;
                            }
                        }
                        Some(current) => {
                            self.merge_into(&file, &path, current, &theirs, report)?;
                        }
                    }
                }
            }
        }
        if !deleted {
            self.store.save_base(&metadata.revision, &theirs)?;
        }
        state.files.insert(
            version.file_id,
            FileState {
                path: metadata.path,
                version: version.version_id,
                revision: metadata.revision,
                created: sequenced.file_created,
                deleted,
            },
        );
        Ok(())
    }

    /// Merges a remote version into a locally edited file. A clean merge is
    /// written and pushed by the next scan; an overlap keeps the local bytes
    /// as a conflict copy and takes the remote version.
    fn merge_into(
        &self,
        file: &FileState,
        path: &str,
        current: &str,
        theirs: &[u8],
        report: &mut Report,
    ) -> Result<(), SyncError> {
        let ours = self.replica.read(path)?;
        let base = self.store.load_base(&file.revision)?;
        let merged = match (
            base.as_deref().map(std::str::from_utf8),
            std::str::from_utf8(&ours),
            std::str::from_utf8(theirs),
        ) {
            (Some(Ok(base)), Ok(ours), Ok(theirs)) => merge3(base, ours, theirs),
            // Binary content or a lost base is never merged.
            _ => Merge::Conflict,
        };
        match merged {
            Merge::Clean(text) => {
                self.replica.write(path, text.as_bytes(), Some(current))?;
                report.merged.push(path.to_owned());
            }
            Merge::Conflict => {
                let local = self.local_revisions()?;
                let copy = conflict_copy(path, &self.label(), &self.taken(&local));
                self.replica.write(&copy, &ours, None)?;
                self.replica.write(path, theirs, Some(current))?;
                report.conflicts.push((copy, path.to_owned()));
            }
        }
        Ok(())
    }

    /// Puts files that lost a path collision under their deterministic
    /// names and the winner's bytes at the path. The next scan pushes each
    /// loser's rename.
    fn settle(&self, state: &mut SyncState, report: &mut Report) -> Result<(), SyncError> {
        let live: Vec<Placed> = state
            .files
            .iter()
            .filter(|(_, file)| !file.deleted)
            .map(|(id, file)| Placed {
                file: *id,
                path: file.path.clone(),
                created: file.created,
            })
            .collect();
        let moves = resolve_collisions(&live);
        for (loser, to) in moves {
            let lost = state.files[&loser].clone();
            let key = path_key(&lost.path);
            let winner = live
                .iter()
                .filter(|placed| placed.file != loser && path_key(&placed.path) == key)
                .min_by_key(|placed| (placed.created, placed.file))
                .map(|placed| state.files[&placed.file].clone())
                .expect("a collision has a winner");
            let base = |revision: &str| {
                self.store.load_base(revision)?.ok_or_else(|| {
                    SyncError::State("a collision needs a synced version that is not stored".into())
                })
            };
            let local = self.local_revisions()?;
            if !local.keys().any(|path| path_key(path) == path_key(&to)) {
                self.replica.write(&to, &base(&lost.revision)?, None)?;
            }
            // On a case-sensitive file system the loser may sit next to the
            // winner under a case variant of the path.
            if lost.path != winner.path && local.get(&lost.path) == Some(&lost.revision) {
                self.replica.delete(&lost.path, &lost.revision)?;
            }
            match local.get(&winner.path) {
                Some(current) if *current == winner.revision => {}
                Some(current) if *current == lost.revision => {
                    self.replica
                        .write(&winner.path, &base(&winner.revision)?, Some(current))?;
                }
                Some(current) => {
                    let bytes = self.replica.read(&winner.path)?;
                    let copy = conflict_copy(&winner.path, &self.label(), &self.taken(&local));
                    self.replica.write(&copy, &bytes, None)?;
                    self.replica
                        .write(&winner.path, &base(&winner.revision)?, Some(current))?;
                    report.conflicts.push((copy, winner.path.clone()));
                }
                None => self
                    .replica
                    .write(&winner.path, &base(&winner.revision)?, None)?,
            }
            report.renamed.push((lost.path, to));
        }
        Ok(())
    }

    fn local_revisions(&self) -> Result<BTreeMap<String, String>, SyncError> {
        Ok(self.replica.list()?.into_iter().collect())
    }

    fn taken(&self, local: &BTreeMap<String, String>) -> BTreeSet<String> {
        local.keys().map(|path| path_key(path)).collect()
    }

    fn label(&self) -> String {
        format!("{}, {}", self.device, display_time(self.now_ms))
    }

    /// Local changes against the synced state, one version each.
    fn scan(&self, state: &SyncState) -> Result<Vec<Change>, SyncError> {
        let local = self.local_revisions()?;
        let mut claimed: BTreeSet<&str> = BTreeSet::new();
        let mut changes = Vec::new();
        let mut missing = Vec::new();
        // A path claimed by two live files belongs to the one created first.
        let mut owners: BTreeMap<String, (u64, FileId)> = BTreeMap::new();
        for (id, file) in state.files.iter().filter(|(_, file)| !file.deleted) {
            let entry = owners
                .entry(path_key(&file.path))
                .or_insert((file.created, *id));
            if (file.created, *id) < *entry {
                *entry = (file.created, *id);
            }
        }
        for (id, file) in state.files.iter().filter(|(_, file)| !file.deleted) {
            if owners.get(&path_key(&file.path)) != Some(&(file.created, *id)) {
                missing.push((*id, file));
                continue;
            }
            match local.get(&file.path) {
                Some(revision) => {
                    claimed.insert(&file.path);
                    if *revision != file.revision {
                        changes.push(Change::Edit {
                            file: *id,
                            parent: file.version,
                            path: file.path.clone(),
                        });
                    }
                }
                None => missing.push((*id, file)),
            }
        }
        for (id, file) in missing {
            // Gone from its path: renamed if a new path holds its bytes.
            let renamed = local
                .iter()
                .find(|(path, revision)| {
                    !claimed.contains(path.as_str()) && **revision == file.revision
                })
                .map(|(path, _)| path.clone());
            match renamed {
                Some(to) => {
                    claimed.insert(local.get_key_value(&to).expect("listed").0);
                    changes.push(Change::Rename {
                        file: id,
                        parent: file.version,
                        to,
                        revision: file.revision.clone(),
                    });
                }
                None => changes.push(Change::Delete {
                    file: id,
                    parent: file.version,
                    path: file.path.clone(),
                    revision: file.revision.clone(),
                }),
            }
        }
        for path in local.keys() {
            if !claimed.contains(path.as_str()) {
                changes.push(Change::Create { path: path.clone() });
            }
        }
        Ok(changes)
    }

    /// Seals a change into a pending push; its blobs go to the outbox.
    fn prepare(&self, change: Change) -> Result<Pending, SyncError> {
        let version_id =
            VersionId::random().map_err(|error| SyncError::State(error.to_string()))?;
        let (file, parent, path, bytes, content) = match change {
            Change::Create { path } => {
                let file = FileId::random().map_err(|error| SyncError::State(error.to_string()))?;
                let bytes = self.replica.read(&path)?;
                (file, None, path, Some(bytes), None)
            }
            Change::Edit { file, parent, path } => {
                let bytes = self.replica.read(&path)?;
                (file, Some(parent), path, Some(bytes), None)
            }
            Change::Rename {
                file,
                parent,
                to,
                revision,
            } => (
                file,
                Some(parent),
                to,
                None,
                Some((Content::Inherit, revision)),
            ),
            Change::Delete {
                file,
                parent,
                path,
                revision,
            } => (
                file,
                Some(parent),
                path,
                None,
                Some((Content::Tombstone, revision)),
            ),
        };
        let (content, revision, size) = match (bytes, content) {
            (Some(bytes), _) => {
                let blobs = seal_content(self.key, self.vault, file, version_id, &bytes)?;
                for (blob, sealed) in &blobs {
                    self.store.save_outgoing(*blob, sealed)?;
                }
                self.store.save_base(&revision_of(&bytes), &bytes)?;
                (
                    Content::Chunks {
                        blobs: blobs.into_iter().map(|(blob, _)| blob).collect(),
                    },
                    revision_of(&bytes),
                    bytes.len() as u64,
                )
            }
            (None, Some((content, revision))) => (content, revision, 0),
            (None, None) => unreachable!("every change has content"),
        };
        let mut version = Version {
            version_id,
            file_id: file,
            parent,
            group: None,
            content,
            metadata: String::new(),
        };
        let metadata = Metadata {
            path: path.clone(),
            revision: revision.clone(),
            size,
            device: self.device.clone(),
            display_time_ms: self.now_ms,
        };
        version.metadata = seal_metadata(self.key, self.vault, &version, &metadata)?;
        Ok(Pending {
            push: Push {
                versions: vec![version],
            },
            records: vec![(path, revision)],
        })
    }
}

enum Change {
    Create {
        path: String,
    },
    Edit {
        file: FileId,
        parent: VersionId,
        path: String,
    },
    Rename {
        file: FileId,
        parent: VersionId,
        to: String,
        revision: String,
    },
    Delete {
        file: FileId,
        parent: VersionId,
        path: String,
        revision: String,
    },
}

/// `2026-12-06 14.03` in UTC, for conflict copy names.
pub fn display_time(ms: u64) -> String {
    let minutes = ms / 60_000;
    let (days, minute_of_day) = (minutes / 1440, minutes % 1440);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}.{:02}",
        minute_of_day / 60,
        minute_of_day % 60
    )
}

#[cfg(test)]
mod tests {
    use super::display_time;

    #[test]
    fn formats_display_times() {
        assert_eq!(display_time(0), "1970-01-01 00.00");
        assert_eq!(display_time(1_796_556_180_000), "2026-12-06 11.23");
        assert_eq!(display_time(951_782_400_000), "2000-02-29 00.00");
    }
}
