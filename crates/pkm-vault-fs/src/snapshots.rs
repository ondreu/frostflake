//! Private, content-addressed snapshot store.
//!
//! A host opens one store per vault in its own app-state directory, never
//! inside the vault. The store keeps the exact bytes a write replaced so a
//! note can be browsed, diffed and restored without sync, and so a file
//! deleted outside the app can still be recovered. Every durable step is
//! temp + fsync + atomic rename or append + fsync: a power cut can only
//! leave one extra snapshot for a write that never landed, never the loss
//! of the bytes that a completed write replaced.

use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{self, BufRead, BufReader, Write},
    path::{Path, PathBuf},
    sync::Arc,
};

use serde::{Deserialize, Serialize};
use sha2::Digest;

use crate::{
    Vault, VaultError,
    versions::{HistoryError, HistorySource},
};
use pkm_core::versions::NoteVersion;

const DAY_MS: i64 = 86_400_000;

/// Retention of this private cache: all records for `recent_days`, then the
/// first record of each UTC day for `daily_days`, then a byte cap. A deleted
/// file's last copy is kept for `deleted_days` regardless of the cap.
#[derive(Debug, Clone)]
pub struct Retention {
    pub recent_days: i64,
    pub daily_days: i64,
    pub max_bytes: u64,
    pub deleted_days: i64,
}

impl Default for Retention {
    fn default() -> Self {
        Self {
            recent_days: 7,
            daily_days: 90,
            max_bytes: 2_000_000_000,
            deleted_days: 30,
        }
    }
}

/// One retained write, newest first in a listing. `hash` is the SHA-256 of
/// the exact bytes and doubles as the content address and the revision the
/// timeline shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Snapshot {
    pub id: String,
    pub path: String,
    pub hash: String,
    pub at: i64,
    pub time: String,
    pub kind: String,
    pub deleted: bool,
    pub size: u64,
}

/// A vault-level Recently deleted row. `source` is `snapshot` (this store,
/// including deletes noticed by a scan) or `trash` when a host adds the
/// `.trash`/`.trash-meta` entries.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct DeletedFile {
    pub path: String,
    pub hash: String,
    pub at: i64,
    pub time: String,
    pub size: u64,
    pub source: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SnapshotPruneReport {
    pub records_removed: usize,
    pub bytes_removed: u64,
}

pub struct SnapshotStore {
    root: PathBuf,
}

impl SnapshotStore {
    /// Opens (or creates) a private store. The root is made 0700 on Unix so
    /// snapshots are no more readable than the vault itself.
    pub fn open(root: impl AsRef<Path>) -> io::Result<Self> {
        let root = root.as_ref().to_path_buf();
        fs::create_dir_all(root.join("blobs"))?;
        fs::create_dir_all(root.join("index"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700))?;
        }
        Ok(Self { root })
    }

    /// The append-only index for one vault-relative path. The hex encoding
    /// keeps arbitrary names (including Unicode and separators) safe as a
    /// file name without losing the exact stored path.
    pub fn index_path(&self, path: &str) -> PathBuf {
        let mut name = String::new();
        for byte in path.as_bytes() {
            name.push_str(&format!("{byte:02x}"));
        }
        self.root.join("index").join(format!("{name}.jsonl"))
    }

    /// Records the bytes about to be replaced, before the core write.
    /// Identical consecutive bytes (and an identical delete of them) add no
    /// record and no second blob. `kind` is `edit`, `delete`, `sync` or
    /// `external`. `at` is host-supplied milliseconds and `time` its display
    /// form, so retention is deterministic offline and in tests.
    pub fn record(
        &self,
        path: &str,
        bytes: &[u8],
        kind: &str,
        at: i64,
        time: &str,
        deleted: bool,
    ) -> io::Result<Option<Snapshot>> {
        validate_path(path)?;
        let hash = hash_hex(bytes);
        let previous = self.list(path)?;
        if let Some(last) = previous.first() {
            if last.hash == hash && last.deleted == deleted {
                return Ok(None);
            }
        }
        let blob = self.root.join("blobs").join(&hash);
        if !blob.exists() {
            let tmp = self
                .root
                .join("blobs")
                .join(format!(".tmp-{}-{hash}", std::process::id()));
            let mut file = File::create(&tmp)?;
            file.write_all(bytes)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&tmp, &blob)?;
        }
        let snapshot = Snapshot {
            id: format!("{hash}-{at}-{kind}-{}", previous.len()),
            path: path.to_owned(),
            hash,
            at,
            time: time.to_owned(),
            kind: kind.to_owned(),
            deleted,
            size: bytes.len() as u64,
        };
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.index_path(path))?;
        let mut line = serde_json::to_string(&snapshot)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        line.push('\n');
        file.write_all(line.as_bytes())?;
        file.sync_all()?;
        Ok(Some(snapshot))
    }

    /// This path's retained snapshots, newest first. A torn final line from
    /// a power cut is ignored; earlier records stay readable.
    pub fn list(&self, path: &str) -> io::Result<Vec<Snapshot>> {
        Ok(read_index(&self.index_path(path))?)
    }

    /// Exact bytes of a retained snapshot, verified against its content
    /// address before being handed to a diff or a restore.
    pub fn bytes(&self, snapshot: &Snapshot) -> io::Result<Vec<u8>> {
        let bytes = fs::read(self.root.join("blobs").join(&snapshot.hash))?;
        if hash_hex(&bytes) != snapshot.hash {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "snapshot bytes do not match their content address",
            ));
        }
        Ok(bytes)
    }

    /// Deleted files known to this store, newest first. A delete noticed by
    /// a scan uses the same tombstone, so files deleted outside the app are
    /// listed here too.
    pub fn recently_deleted(&self) -> io::Result<Vec<DeletedFile>> {
        let mut rows = Vec::new();
        for entry in fs::read_dir(self.root.join("index"))? {
            let entry = entry?;
            if entry.file_type()?.is_file() {
                for snapshot in read_index(&entry.path())? {
                    if snapshot.deleted {
                        rows.push(DeletedFile {
                            path: snapshot.path,
                            hash: snapshot.hash,
                            at: snapshot.at,
                            time: snapshot.time,
                            size: snapshot.size,
                            source: "snapshot".to_owned(),
                        });
                    }
                }
            }
        }
        rows.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.path.cmp(&b.path)));
        Ok(rows)
    }

    /// Prunes only this cache, oldest first, under `retention`. The last copy
    /// of a file deleted inside its window is never removed, even when the
    /// byte cap is already exceeded. Returns what was removed.
    pub fn prune(&self, retention: &Retention, now: i64) -> io::Result<SnapshotPruneReport> {
        let mut all: Vec<(PathBuf, Snapshot)> = Vec::new();
        for entry in fs::read_dir(self.root.join("index"))? {
            let entry = entry?;
            if entry.file_type()?.is_file() {
                let index = entry.path();
                for snapshot in read_index(&index)? {
                    all.push((index.clone(), snapshot));
                }
            }
        }
        // Oldest first, so "first of a UTC day" and "last copy of a path"
        // do not depend on directory iteration order.
        all.sort_by_key(|(_, snapshot)| snapshot.at);
        let mut protected: HashSet<String> = HashSet::new();
        let mut last_for_path: HashMap<String, (i64, String)> = HashMap::new();
        let mut seen_day: HashMap<(String, i64), String> = HashMap::new();
        for (_, snapshot) in &all {
            last_for_path.insert(snapshot.path.clone(), (snapshot.at, snapshot.id.clone()));
            if snapshot.at >= now - retention.recent_days * DAY_MS {
                protected.insert(snapshot.id.clone());
            } else if snapshot.at >= now - retention.daily_days * DAY_MS {
                let day = snapshot.at.div_euclid(DAY_MS);
                seen_day
                    .entry((snapshot.path.clone(), day))
                    .or_insert_with(|| snapshot.id.clone());
                protected.insert(snapshot.id.clone());
            }
        }
        for (_, snapshot) in &all {
            if snapshot.deleted && snapshot.at >= now - retention.deleted_days * DAY_MS {
                if let Some((_, id)) = last_for_path.get(&snapshot.path) {
                    protected.insert(id.clone());
                }
                protected.insert(snapshot.id.clone());
            }
        }
        for id in seen_day.values() {
            protected.insert(id.clone());
        }

        let mut candidates: Vec<(PathBuf, Snapshot)> = all
            .iter()
            .filter(|(_, snapshot)| !protected.contains(&snapshot.id))
            .cloned()
            .collect();
        candidates.sort_by_key(|(_, snapshot)| snapshot.at);

        let mut referenced: HashSet<String> = all
            .iter()
            .map(|(_, snapshot)| snapshot.hash.clone())
            .collect();
        let mut total: u64 = referenced
            .iter()
            .filter_map(|hash| fs::metadata(self.root.join("blobs").join(hash)).ok())
            .map(|metadata| metadata.len())
            .sum();
        let mut report = SnapshotPruneReport::default();
        for (_, snapshot) in &candidates {
            if total <= retention.max_bytes {
                break;
            }
            total = total.saturating_sub(snapshot.size);
            report.bytes_removed = report.bytes_removed.saturating_add(snapshot.size);
            report.records_removed += 1;
            protected.remove(&snapshot.id);
        }

        let retained: Vec<(PathBuf, Snapshot)> = all
            .iter()
            .filter(|(_, snapshot)| protected.contains(&snapshot.id))
            .cloned()
            .collect();
        let mut by_index: HashMap<PathBuf, Vec<Snapshot>> = HashMap::new();
        for (index, snapshot) in retained {
            by_index.entry(index).or_default().push(snapshot);
        }
        let mut all_indexes: HashSet<PathBuf> = HashSet::new();
        for entry in fs::read_dir(self.root.join("index"))? {
            let entry = entry?;
            if entry.file_type()?.is_file() {
                all_indexes.insert(entry.path());
            }
        }
        for index in all_indexes {
            let rows = by_index.remove(&index).unwrap_or_default();
            rewrite_index(&index, &rows)?;
        }

        referenced.clear();
        for (_, snapshot) in &all {
            if protected.contains(&snapshot.id) {
                referenced.insert(snapshot.hash.clone());
            }
        }
        for entry in fs::read_dir(self.root.join("blobs"))? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if !name.starts_with(".tmp-") && !referenced.contains(&name) {
                fs::remove_file(entry.path())?;
            }
        }
        Ok(report)
    }

    /// Bytes held by this store, for Settings → Safety.
    pub fn storage_used(&self) -> io::Result<u64> {
        let mut total = 0;
        for entry in fs::read_dir(self.root.join("blobs"))? {
            total += entry?.metadata()?.len();
        }
        Ok(total)
    }
}

fn validate_path(path: &str) -> io::Result<()> {
    if path.is_empty()
        || Path::new(path).is_absolute()
        || path
            .split('/')
            .any(|part| part == ".." || part == "." || part.is_empty())
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "snapshot path must be a relative vault path",
        ));
    }
    Ok(())
}

fn hash_hex(bytes: &[u8]) -> String {
    let mut hash = sha2::Sha256::new();
    hash.update(bytes);
    format!("{:x}", hash.finalize())
}

fn read_index(path: &Path) -> io::Result<Vec<Snapshot>> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut rows = Vec::new();
    for line in BufReader::new(file).lines() {
        let line = line?;
        if line.is_empty() {
            continue;
        }
        // A power cut can leave a partial last line. It is the only line we
        // skip: completed records before it stay readable.
        if let Ok(snapshot) = serde_json::from_str::<Snapshot>(&line) {
            rows.push(snapshot);
        }
    }
    rows.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.id.cmp(&b.id)));
    Ok(rows)
}

fn rewrite_index(path: &Path, rows: &[Snapshot]) -> io::Result<()> {
    let tmp = path.with_extension("tmp");
    let mut file = File::create(&tmp)?;
    for row in rows {
        let mut line = serde_json::to_string(row)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        line.push('\n');
        file.write_all(line.as_bytes())?;
    }
    file.sync_all()?;
    drop(file);
    fs::rename(&tmp, path)?;
    Ok(())
}

/// Local snapshots presented as the same `HistorySource` the sync versions
/// use, so one timeline and one restore path cover both sources.
pub struct LocalHistory<'a> {
    vault: &'a Vault,
}

impl<'a> LocalHistory<'a> {
    pub fn new(vault: &'a Vault) -> Self {
        Self { vault }
    }
}

impl HistorySource for LocalHistory<'_> {
    fn versions(&self, path: &str) -> Result<Vec<NoteVersion>, HistoryError> {
        Ok(self
            .vault
            .note_snapshots(path)
            .into_iter()
            .map(|snapshot| NoteVersion {
                revision: snapshot.hash,
                time: snapshot.time,
                device: "Local".to_owned(),
                size: snapshot.size,
            })
            .collect())
    }

    fn version_bytes(&self, path: &str, revision: &str) -> Result<Vec<u8>, HistoryError> {
        let snapshot = self
            .vault
            .note_snapshots(path)
            .into_iter()
            .find(|snapshot| snapshot.hash == revision)
            .ok_or(HistoryError::NotFound)?;
        self.vault
            .read_note_snapshot(&snapshot)
            .map_err(|error| HistoryError::Failed(error.to_string()))
    }
}

/// Merges local snapshots with retained sync versions into one timeline:
/// newest source first, duplicate revisions removed. Both carry the same
/// revision (the SHA-256 of the exact bytes), so a local copy of a synced
/// version is shown once.
pub fn merge_versions(local: Vec<NoteVersion>, sync: Vec<NoteVersion>) -> Vec<NoteVersion> {
    let mut seen = HashSet::new();
    local
        .into_iter()
        .chain(sync)
        .filter(|version| seen.insert(version.revision.clone()))
        .collect()
}

/// The vault side of the safety net. A host enables it with
/// [`Vault::set_snapshot_root`] on its private app-state directory; without
/// it every read below is empty, and no write records anything.
impl Vault {
    /// Enables local snapshots in a private directory outside the vault.
    /// The store is shared by every view of this vault.
    pub fn set_snapshot_root(&mut self, root: impl AsRef<Path>) -> Result<(), VaultError> {
        self.snapshots = Some(Arc::new(SnapshotStore::open(root)?));
        Ok(())
    }

    fn snapshot_store(&self) -> Option<&Arc<SnapshotStore>> {
        self.snapshots.as_ref()
    }

    /// Records exact bytes before a core write, or a tombstone for a
    /// deletion. Called with the bytes the write is about to replace, so
    /// no re-read can observe a later state.
    pub(crate) fn snapshot_before_write(
        &self,
        path: &str,
        bytes: &[u8],
        kind: &str,
        deleted: bool,
    ) {
        let Some(store) = self.snapshot_store() else {
            return;
        };
        let now = jiff::Timestamp::now();
        let at = now.as_millisecond();
        let time = now.to_string();
        // A snapshot is cache, never a write gate: a full private store must
        // not stop the user's note from being saved.
        let _ = store.record(path, bytes, kind, at, &time, deleted);
    }

    /// A change noticed by a scan of an external vault: the file changed or
    /// disappeared outside the app. The bytes are the last ones we have.
    pub fn snapshot_external_change(&self, path: &str, bytes: &[u8], deleted: bool) {
        self.snapshot_before_write(path, bytes, "external", deleted);
    }

    /// Local snapshots for one note, newest first.
    pub fn note_snapshots(&self, path: &str) -> Vec<Snapshot> {
        self.snapshot_store()
            .and_then(|store| store.list(path).ok())
            .unwrap_or_default()
    }

    /// The scoped form for MCP agents: a path outside `--read-scope` returns
    /// `out_of_scope` and no snapshot metadata, let alone bytes.
    pub fn note_snapshots_scoped(&self, path: &str) -> Result<Vec<Snapshot>, VaultError> {
        self.check_read(Path::new(path))?;
        Ok(self.note_snapshots(path))
    }

    /// Recently deleted files the caller may read; out-of-scope paths are
    /// dropped from the list rather than named.
    pub fn recently_deleted_files_scoped(&self) -> Vec<DeletedFile> {
        self.recently_deleted_files()
            .into_iter()
            .filter(|row| self.check_read(Path::new(&row.path)).is_ok())
            .collect()
    }

    /// Exact bytes of one local snapshot, verified against its hash.
    pub fn read_note_snapshot(&self, snapshot: &Snapshot) -> Result<Vec<u8>, VaultError> {
        let store = self
            .snapshot_store()
            .ok_or(VaultError::RecoveryUnavailable)?;
        Ok(store.bytes(snapshot)?)
    }

    pub fn recently_deleted_files(&self) -> Vec<DeletedFile> {
        self.snapshot_store()
            .and_then(|store| store.recently_deleted().ok())
            .unwrap_or_default()
    }

    pub fn prune_snapshots(
        &self,
        retention: &Retention,
    ) -> Result<SnapshotPruneReport, VaultError> {
        let store = self
            .snapshot_store()
            .ok_or(VaultError::RecoveryUnavailable)?;
        Ok(store.prune(retention, jiff::Timestamp::now().as_millisecond())?)
    }

    /// Bytes held by this vault's private snapshot store, for Settings.
    pub fn snapshot_storage_used(&self) -> u64 {
        self.snapshot_store()
            .and_then(|store| store.storage_used().ok())
            .unwrap_or_default()
    }
}
