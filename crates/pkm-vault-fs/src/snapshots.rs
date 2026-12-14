//! Stub that lets the failing-first tests compile. Replaced by the real
//! content-addressed store in the same commit as the tests turn green.

use std::{io, path::{Path, PathBuf}};

#[derive(Debug, Clone)]
pub struct Retention {
    pub recent_days: i64,
    pub daily_days: i64,
    pub max_bytes: u64,
    pub deleted_days: i64,
}

impl Default for Retention {
    fn default() -> Self {
        Self { recent_days: 7, daily_days: 90, max_bytes: 2_000_000_000, deleted_days: 30 }
    }
}

#[derive(Debug, Clone)]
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

#[derive(Debug, Clone)]
pub struct DeletedFile {
    pub path: String,
    pub hash: String,
    pub at: i64,
    pub time: String,
    pub size: u64,
    pub source: String,
}

#[derive(Debug, Clone, Default)]
pub struct PruneReport {
    pub records_removed: usize,
    pub bytes_removed: u64,
}

pub struct SnapshotStore {
    root: PathBuf,
}

impl SnapshotStore {
    pub fn open(root: impl AsRef<Path>) -> io::Result<Self> {
        std::fs::create_dir_all(root.as_ref())?;
        Ok(Self { root: root.as_ref().to_path_buf() })
    }
    pub fn record(&self, _path: &str, _bytes: &[u8], _kind: &str, _at: i64, _time: &str, _deleted: bool) -> io::Result<Option<Snapshot>> { Ok(None) }
    pub fn list(&self, _path: &str) -> io::Result<Vec<Snapshot>> { Ok(Vec::new()) }
    pub fn bytes(&self, _snapshot: &Snapshot) -> io::Result<Vec<u8>> { Ok(Vec::new()) }
    pub fn recently_deleted(&self) -> io::Result<Vec<DeletedFile>> { Ok(Vec::new()) }
    pub fn prune(&self, _retention: &Retention, _now: i64) -> io::Result<PruneReport> { Ok(PruneReport::default()) }
    pub fn storage_used(&self) -> io::Result<u64> { Ok(0) }
    pub fn index_path(&self, path: &str) -> PathBuf {
        let mut name = String::new();
        for byte in path.as_bytes() { name.push_str(&format!("{byte:02x}")); }
        self.root.join("index").join(format!("{name}.jsonl"))
    }
}
