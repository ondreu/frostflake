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

/// What counts as a month for [`Retention::monthly`].
const MONTH_DAYS: i64 = 30;

/// While a file is written on, its versions are at least this far apart: the
/// app saves every second, and the ones between are the same text with a few
/// words fewer.
const SESSION_MS: i64 = 120_000;

/// Less text than this, written and deleted again between two versions, is
/// corrections and no loss.
const SHORT_REMOVAL: usize = 16;

/// Retention of this private cache: all records for `recent_days`, then the
/// first record of each UTC day for `daily_days`, then, with `monthly`, the
/// first of every [`MONTH_DAYS`], a file deleted since then excepted. Over
/// `max_bytes` the oldest of those days and months go too. A deleted file's
/// last copy is kept for `deleted_days` regardless of the cap.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Retention {
    pub recent_days: i64,
    pub daily_days: i64,
    pub monthly: bool,
    pub max_bytes: u64,
    pub deleted_days: i64,
}

impl Default for Retention {
    fn default() -> Self {
        Self {
            recent_days: 7,
            daily_days: 90,
            monthly: true,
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
    /// The hash of the bytes written in place of these, where the write kept
    /// them on purpose ([`SnapshotStore::keep`]). It ties a file to its
    /// earlier versions whatever its name became.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
    /// The hash of the [`ORIGINAL`] these bytes were made from, or their own.
    /// It is found by this also when the rows between were pruned.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
}

/// The `kind` of bytes no write of this app made: the file as it came. Such a
/// row is never pruned, for the file itself has been written over since.
pub const ORIGINAL: &str = "original";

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

/// How much text the saves since one version deleted that no version has.
#[derive(serde::Serialize, serde::Deserialize)]
struct Lost {
    /// The version.
    id: String,
    /// The hash of the bytes the last counted save replaced, what the saves
    /// before it deleted, and what it did.
    bytes: String,
    before: usize,
    now: usize,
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

    /// Held while the store is written to: by any number of writes at once
    /// (`alone` false), or by one [`Self::prune`], which would drop what is
    /// added while it works. Other processes keep versions here too.
    fn lock(&self, alone: bool) -> io::Result<File> {
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(self.root.join("lock"))?;
        if alone {
            crate::file_lock::lock(&file)?;
        } else {
            crate::file_lock::lock_shared(&file)?;
        }
        Ok(file)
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
        let _writing = self.lock(false);
        let hash = hash_hex(bytes);
        let previous = self.list(path)?;
        if !self.root.join("blobs").join(&hash).exists() {
            self.write_blob(&hash, bytes)?;
        }
        if previous
            .first()
            .is_some_and(|last| last.hash == hash && last.deleted == deleted)
        {
            return Ok(None);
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
            next: None,
            origin: None,
        };
        self.append(path, &snapshot)?;
        Ok(Some(snapshot))
    }

    /// Records the bytes a save is about to replace with `next`, unless the
    /// newest record stands in for them: another save of the last
    /// [`SESSION_MS`]. It does while the text written since and deleted again,
    /// which is in no version, comes to less than [`SHORT_REMOVAL`] over all
    /// the saves since. So one hour of writing leaves some thirty versions,
    /// and at most one more for every [`SHORT_REMOVAL`] bytes deleted.
    pub fn record_save(
        &self,
        path: &str,
        bytes: &[u8],
        next: &[u8],
        kind: &str,
        at: i64,
        time: &str,
    ) -> io::Result<Option<Snapshot>> {
        validate_path(path)?;
        // A file with a NUL is no text, and nobody types in it.
        if matches!(kind, "edit" | "sync")
            && !bytes.contains(&0)
            && let Some(last) = self.list(path)?.first()
            && matches!(last.kind.as_str(), "edit" | "sync")
            && !last.deleted
            && (0..SESSION_MS).contains(&(at - last.at))
            && let Ok(kept) = self.bytes(last)
        {
            let lost = pkm_core::versions::lost_between(&kept, bytes, next);
            if self.lose(path, &last.id, bytes, lost) {
                return Ok(None);
            }
        }
        self.record(path, bytes, kind, at, time, false)
    }

    /// Adds `lost` to what the saves since the version `id` deleted for good,
    /// and says whether the sum is still short. It is on disk because the
    /// next save may come from another process, or after a restart. Where it
    /// cannot be read or stored, the answer is no: better a version too many.
    fn lose(&self, path: &str, id: &str, bytes: &[u8], lost: usize) -> bool {
        let file = self.lost_file(&self.index_path(path));
        let mut sum = Lost {
            id: id.to_owned(),
            bytes: hash_hex(bytes),
            before: 0,
            now: lost,
        };
        match fs::read(&file) {
            Ok(text) => match serde_json::from_slice::<Lost>(&text) {
                // The same save again, or one that did not go through.
                Ok(old) if old.id == id && old.bytes == sum.bytes => sum.before = old.before,
                Ok(old) if old.id == id => sum.before = old.before + old.now,
                Ok(_) => {}
                Err(_) => {
                    let _ = fs::remove_file(&file);
                    return false;
                }
            },
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return false,
        }
        if sum.before + sum.now >= SHORT_REMOVAL {
            return false;
        }
        if lost == 0 {
            return true;
        }
        let store = || -> io::Result<()> {
            fs::create_dir_all(self.root.join("lost"))?;
            let fresh = file.with_extension(format!("tmp-{}", std::process::id()));
            fs::write(&fresh, serde_json::to_vec(&sum)?)?;
            fs::rename(&fresh, &file)
        };
        store().is_ok()
    }

    /// The [`Lost`] of the file with this index.
    fn lost_file(&self, index: &Path) -> PathBuf {
        let name = index.file_name().unwrap_or_default();
        self.root.join("lost").join(name)
    }

    fn write_blob(&self, hash: &str, bytes: &[u8]) -> io::Result<()> {
        let blobs = self.root.join("blobs");
        // Two notes with the same text may be kept at the same moment.
        let tmp = blobs.join(format!(".tmp-{:016x}-{hash}", crate::staging::random()));
        let mut file = File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, blobs.join(hash))
    }

    fn append(&self, path: &str, snapshot: &Snapshot) -> io::Result<()> {
        let mut line = serde_json::to_string(snapshot)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        line.push('\n');
        let index = self.index_path(path);
        // After a power cut in the middle of a line, this one starts anew.
        if fs::read(&index).is_ok_and(|text| text.last().is_some_and(|last| *last != b'\n')) {
            line.insert(0, '\n');
        }
        let mut file = OpenOptions::new().create(true).append(true).open(index)?;
        file.write_all(line.as_bytes())?;
        file.sync_all()
    }

    /// Stores `bytes` of the file at `path` before `next` (a SHA-256) takes
    /// their place, and reads them back: an error means they are not safe
    /// here and the file must not be written over. Bytes that no write of
    /// this app made become an [`ORIGINAL`], which is never pruned.
    pub fn keep(
        &self,
        path: &str,
        bytes: &[u8],
        next: &str,
        at: i64,
        time: &str,
    ) -> io::Result<Snapshot> {
        validate_path(path)?;
        let _writing = self.lock(false);
        let hash = hash_hex(bytes);
        let made_here = |row: &Snapshot| row.next.as_deref() == Some(hash.as_str());
        let previous = self.list(path)?;
        let parent = match previous.iter().find(|row| made_here(row)).cloned() {
            Some(row) => Some(row),
            None => self.rows()?.into_iter().find(made_here),
        };
        let blob = self.root.join("blobs").join(&hash);
        if fs::read(&blob).map(|kept| hash_hex(&kept) == hash).ok() != Some(true) {
            self.write_blob(&hash, bytes)?;
        }
        let kind = if parent.is_some() { "edit" } else { ORIGINAL };
        let origin = parent
            .and_then(|row| row.origin)
            .unwrap_or_else(|| hash.clone());
        let snapshot = Snapshot {
            id: format!("{hash}-{at}-{kind}-{}", previous.len()),
            path: path.to_owned(),
            hash,
            at,
            time: time.to_owned(),
            kind: kind.to_owned(),
            deleted: false,
            size: bytes.len() as u64,
            next: Some(next.to_owned()),
            origin: Some(origin),
        };
        self.append(path, &snapshot)?;
        self.sync_folders()?;
        let listed = self.list(path)?.iter().any(|row| row.id == snapshot.id);
        if !listed || self.bytes(&snapshot)? != bytes {
            return Err(io::Error::other("the snapshot could not be read back"));
        }
        Ok(snapshot)
    }

    /// Makes the names of the files written so far durable.
    pub(crate) fn sync_folders(&self) -> io::Result<()> {
        #[cfg(unix)]
        for part in ["blobs", "index"] {
            File::open(self.root.join(part))?.sync_all()?;
        }
        Ok(())
    }

    /// Every row of every path.
    fn rows(&self) -> io::Result<Vec<Snapshot>> {
        let mut rows = Vec::new();
        for entry in fs::read_dir(self.root.join("index"))? {
            let entry = entry?;
            if entry.file_type()?.is_file() {
                rows.extend(read_index(&entry.path())?);
            }
        }
        Ok(rows)
    }

    /// The earlier versions of the file at `path`, whose bytes have the hash
    /// `current` now, newest first: those kept under this name, and those
    /// kept under the names it had before.
    pub fn lineage(&self, path: &str, current: &str) -> io::Result<Vec<Snapshot>> {
        let mut found = self.list(path)?;
        let mut all: Option<Vec<Snapshot>> = None;
        let mut names = HashSet::from([path.to_owned()]);
        let mut seen = HashSet::new();
        let mut hash = current.to_owned();
        while seen.insert(hash.clone()) {
            let came_from = |row: &&Snapshot| row.next.as_deref() == Some(hash.as_str());
            let mut before = found.iter().find(came_from).cloned();
            if before.is_none() {
                if all.is_none() {
                    all = Some(self.rows()?);
                }
                before = all.iter().flatten().find(came_from).cloned();
            }
            let Some(row) = before else { break };
            if names.insert(row.path.clone()) {
                found.extend(self.list(&row.path)?);
            }
            // The rows between may be pruned; the original is not.
            let first = |other: &&Snapshot| {
                other.kind == ORIGINAL && row.origin.as_deref() == Some(other.hash.as_str())
            };
            if !found.iter().any(|other| first(&other)) {
                if all.is_none() {
                    all = Some(self.rows()?);
                }
                found.extend(all.iter().flatten().find(first).cloned());
            }
            if row.kind == ORIGINAL {
                break;
            }
            hash = row.hash;
        }
        let mut listed = HashSet::new();
        found.retain(|row| listed.insert((row.path.clone(), row.id.clone())));
        // From this name back to the first one, each newest first: a stable
        // sort keeps that for rows of one millisecond. An original may have
        // been found before what was made of it.
        found.sort_by_key(|row| (std::cmp::Reverse(row.at), row.kind == ORIGINAL));
        Ok(found)
    }

    /// This path's retained snapshots, newest first. A torn final line from
    /// a power cut is ignored; earlier records stay readable.
    pub fn list(&self, path: &str) -> io::Result<Vec<Snapshot>> {
        read_index(&self.index_path(path))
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

    /// Prunes only this cache, under `retention`. The last copy of a file
    /// deleted inside its window is never removed, nor what the last days
    /// left, even when the byte cap is exceeded. Returns what was removed.
    pub fn prune(&self, retention: &Retention, now: i64) -> io::Result<SnapshotPruneReport> {
        let _alone = self.lock(true)?;
        let mut all: Vec<(PathBuf, Snapshot)> = Vec::new();
        for entry in fs::read_dir(self.root.join("index"))? {
            let entry = entry?;
            if entry.file_type()?.is_file() {
                let index = entry.path();
                for snapshot in read_index(&index)?.into_iter().rev() {
                    all.push((index.clone(), snapshot));
                }
            }
        }
        // Oldest first, so "first of a UTC day" and "last copy of a path"
        // do not depend on directory iteration order.
        all.sort_by_key(|(_, snapshot)| snapshot.at);
        let mut last_for_path: HashMap<&str, &Snapshot> = HashMap::new();
        let mut last_kept: HashMap<&str, &str> = HashMap::new();
        for (_, snapshot) in &all {
            last_for_path.insert(&snapshot.path, snapshot);
            if snapshot.next.is_some() {
                last_kept.insert(&snapshot.path, &snapshot.id);
            }
        }
        // Rows of one file in one day or month: the first is what the file
        // was when that began.
        let mut begun: HashSet<(&str, bool, i64)> = HashSet::new();
        // The last one kept of each file names the original it was made from.
        let mut protected: HashSet<String> =
            last_kept.values().map(|id| (*id).to_owned()).collect();
        let mut thinned: Vec<&Snapshot> = Vec::new();
        for (_, snapshot) in &all {
            let age = now - snapshot.at;
            if snapshot.kind == ORIGINAL || age <= retention.recent_days * DAY_MS {
                protected.insert(snapshot.id.clone());
                continue;
            }
            if snapshot.deleted && age <= retention.deleted_days * DAY_MS {
                protected.insert(snapshot.id.clone());
                if let Some(last) = last_for_path.get(snapshot.path.as_str()) {
                    protected.insert(last.id.clone());
                }
                continue;
            }
            let day = snapshot.at.div_euclid(DAY_MS);
            let first = if age <= retention.daily_days * DAY_MS {
                begun.insert((&snapshot.path, false, day))
            } else {
                let gone = last_for_path
                    .get(snapshot.path.as_str())
                    .is_some_and(|last| {
                        last.deleted && now - last.at > retention.daily_days * DAY_MS
                    });
                retention.monthly
                    && !gone
                    && begun.insert((&snapshot.path, true, day.div_euclid(MONTH_DAYS)))
            };
            if first {
                thinned.push(snapshot);
            }
        }

        // The same bytes under two rows take their room once.
        let mut uses: HashMap<&str, usize> = HashMap::new();
        for (_, snapshot) in &all {
            uses.entry(&snapshot.hash).or_default();
        }
        let sizes: HashMap<&str, u64> = uses
            .keys()
            .filter_map(|hash| {
                let blob = fs::metadata(self.root.join("blobs").join(hash)).ok()?;
                Some((*hash, blob.len()))
            })
            .collect();
        let size = |hash: &str| sizes.get(hash).copied().unwrap_or_default();
        let before: u64 = sizes.values().sum();
        let thinned_ids: HashSet<&str> = thinned.iter().map(|row| row.id.as_str()).collect();
        for (_, snapshot) in &all {
            if protected.contains(&snapshot.id) || thinned_ids.contains(snapshot.id.as_str()) {
                *uses.entry(&snapshot.hash).or_default() += 1;
            }
        }
        let mut total: u64 = uses
            .iter()
            .filter(|(_, count)| **count > 0)
            .map(|(hash, _)| size(hash))
            .sum();
        for snapshot in thinned {
            if protected.contains(&snapshot.id) {
                continue;
            }
            if total <= retention.max_bytes {
                protected.insert(snapshot.id.clone());
                continue;
            }
            let count = uses.entry(&snapshot.hash).or_default();
            *count -= 1;
            if *count == 0 {
                total -= size(&snapshot.hash);
            }
        }
        let report = SnapshotPruneReport {
            records_removed: all
                .iter()
                .filter(|(_, snapshot)| !protected.contains(&snapshot.id))
                .count(),
            bytes_removed: before - total,
        };
        if report.records_removed == 0 {
            return Ok(report);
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
            if rows.is_empty() {
                let _ = fs::remove_file(self.lost_file(&index));
            }
            rewrite_index(&index, &rows)?;
        }

        let mut referenced: HashSet<String> = HashSet::new();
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
    // Lines are written in the order things happened, which tells two of one
    // millisecond apart.
    rows.reverse();
    rows.sort_by_key(|row| std::cmp::Reverse(row.at));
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

    pub(crate) fn snapshot_store(&self) -> Option<&Arc<SnapshotStore>> {
        self.snapshots.as_ref()
    }

    /// Records the bytes a save replaces with `next`, as
    /// [`SnapshotStore::record_save`] says. Like
    /// [`Self::snapshot_before_write`], never a write gate.
    pub(crate) fn snapshot_before_save(&self, path: &str, bytes: &[u8], next: &[u8], kind: &str) {
        if let Some(store) = self.snapshot_store() {
            let now = jiff::Timestamp::now();
            let _ = store.record_save(
                path,
                bytes,
                next,
                kind,
                now.as_millisecond(),
                &now.to_string(),
            );
        }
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

    /// Stores the bytes a write is about to replace where they can be had
    /// back, or refuses: unlike [`Self::snapshot_before_write`] this is a
    /// gate, for a picture or a PDF has no other copy of its original.
    pub(crate) fn keep_replaced(
        &self,
        path: &str,
        bytes: &[u8],
        next: pkm_core::Revision,
    ) -> Result<(), VaultError> {
        let now = jiff::Timestamp::now();
        self.snapshot_store()
            .ok_or_else(|| io::Error::other("this vault keeps no local versions"))
            .and_then(|store| {
                store.keep(
                    path,
                    bytes,
                    &next.to_string(),
                    now.as_millisecond(),
                    &now.to_string(),
                )
            })
            .map(|_| ())
            .map_err(|error| VaultError::Attachment {
                code: "original_not_kept",
                message: format!("the file as it is could not be stored first: {error}"),
            })
    }

    /// The earlier versions of a picture or PDF, newest first, also those
    /// kept before it was renamed or moved.
    pub fn attachment_versions(&self, path: &str) -> Result<Vec<Snapshot>, VaultError> {
        self.check_read(Path::new(path))?;
        let Some(store) = self.snapshot_store() else {
            return Ok(Vec::new());
        };
        // A file that is gone still has the versions under its name.
        let current = self
            .attachment_info(path)
            .map(|info| info.revision)
            .unwrap_or_default();
        Ok(store.lineage(path, &current)?)
    }

    /// The exact bytes of one of [`Self::attachment_versions`].
    pub fn attachment_version(&self, path: &str, revision: &str) -> Result<Vec<u8>, VaultError> {
        let row = self
            .attachment_versions(path)?
            .into_iter()
            .find(|row| row.hash == revision)
            .ok_or_else(|| VaultError::Attachment {
                code: "version_not_found",
                message: "that version is not kept on this device".to_owned(),
            })?;
        self.read_note_snapshot(&row)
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
