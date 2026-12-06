//! A persistent cache of passage vectors, kept outside the vault.
//!
//! The file is derived data: losing it, or any part of it, only means that
//! passages are embedded again. Entries are keyed by the SHA-256 of the exact
//! chunk text, so unchanged passages keep their vectors across edits, renames,
//! and restarts. One file holds one model version.
//!
//! Layout: an 8-byte magic with the format version, the vector dimension and
//! the model version, then fixed-size records of a 64-byte hex key and the
//! little-endian `f32` vector. New vectors are appended under an advisory lock.
//! A torn record at the end is ignored. Compaction writes a new file and
//! renames it over the old one; a process that appended to the old file at the
//! same moment loses those records, which are recomputed later.

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

const MAGIC: &[u8; 8] = b"PKMVEC\0\x01";
const KEY_BYTES: usize = 64;

/// Vectors keyed by the hex SHA-256 of their chunk text.
pub(crate) type Entries = Vec<(String, Arc<[f32]>)>;

/// Where vectors for `vault` are cached: `PKM_INDEX_CACHE`, else
/// `$XDG_CACHE_HOME/rust-pkm/index`, else `~/.cache/rust-pkm/index`, followed
/// by the SHA-256 of the canonical vault path. Returns `None` when no cache
/// directory is known or `PKM_INDEX_CACHE=off` keeps vectors in memory only.
pub fn default_index_dir(vault: &Path) -> Option<PathBuf> {
    let configured = std::env::var_os("PKM_INDEX_CACHE");
    if configured.as_ref().is_some_and(|value| value == "off") {
        return None;
    }
    let base = configured
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("XDG_CACHE_HOME")
                .filter(|value| !value.is_empty())
                .map(|cache| PathBuf::from(cache).join("rust-pkm/index"))
        })
        .or_else(|| {
            std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".cache/rust-pkm/index"))
        })?;
    let canonical = fs::canonicalize(vault).unwrap_or_else(|_| vault.to_path_buf());
    let name = pkm_core::Note::from_source(canonical.to_string_lossy().into_owned())
        .revision()
        .to_string();
    Some(base.join(name))
}

pub(crate) struct VectorStore {
    path: PathBuf,
    version: String,
    /// Records in the file, live or not; drives compaction.
    records: usize,
}

fn header(version: &str, dim: usize) -> Vec<u8> {
    let mut bytes = MAGIC.to_vec();
    bytes.extend_from_slice(&(dim as u32).to_le_bytes());
    bytes.extend_from_slice(&(version.len() as u32).to_le_bytes());
    bytes.extend_from_slice(version.as_bytes());
    bytes
}

fn record(key: &str, vector: &[f32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(KEY_BYTES + 4 * vector.len());
    bytes.extend_from_slice(key.as_bytes());
    for value in vector {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    bytes
}

/// Parses a store file. Returns `None` when the header is missing, of another
/// format, or for another model version.
fn parse(bytes: &[u8], version: &str) -> Option<(usize, Entries)> {
    let rest = bytes.strip_prefix(MAGIC.as_slice())?;
    let dim = u32::from_le_bytes(rest.get(0..4)?.try_into().ok()?) as usize;
    let length = u32::from_le_bytes(rest.get(4..8)?.try_into().ok()?) as usize;
    if rest.get(8..8 + length)? != version.as_bytes() || dim == 0 {
        return None;
    }
    let body = &rest[8 + length..];
    let size = KEY_BYTES + 4 * dim;
    let entries = body
        .chunks_exact(size)
        .filter_map(|chunk| {
            let key = std::str::from_utf8(&chunk[..KEY_BYTES]).ok()?;
            if !key.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return None;
            }
            let vector: Arc<[f32]> = chunk[KEY_BYTES..]
                .chunks_exact(4)
                .map(|value| f32::from_le_bytes(value.try_into().unwrap()))
                .collect();
            Some((key.to_owned(), vector))
        })
        .collect();
    Some((dim, entries))
}

fn file_name(version: &str) -> String {
    let safe: String = version
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || "-_.".contains(character) {
                character
            } else {
                '_'
            }
        })
        .collect();
    format!("vectors-{safe}.bin")
}

impl VectorStore {
    /// Opens the store for `version` in `dir`, creating the directory, and
    /// returns it with the vectors it already holds.
    pub(crate) fn open(dir: &Path, version: &str) -> io::Result<(Self, Entries)> {
        fs::create_dir_all(dir)?;
        let path = dir.join(file_name(version));
        let entries = match fs::read(&path) {
            Ok(bytes) => parse(&bytes, version).map_or_else(Vec::new, |(_, entries)| entries),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(error) => return Err(error),
        };
        let store = Self {
            path,
            version: version.to_owned(),
            records: entries.len(),
        };
        Ok((store, entries))
    }

    pub(crate) fn records(&self) -> usize {
        self.records
    }

    /// Appends vectors under an exclusive advisory lock. A file with another
    /// header is replaced first.
    pub(crate) fn append(&mut self, entries: &[(String, Arc<[f32]>)]) -> io::Result<()> {
        let Some((_, first)) = entries.first() else {
            return Ok(());
        };
        let dim = first.len();
        let mut file = OpenOptions::new()
            .read(true)
            .append(true)
            .create(true)
            .open(&self.path)?;
        file.lock()?;
        let expected = header(&self.version, dim);
        let mut existing = vec![0; expected.len()];
        let length = file.metadata()?.len();
        let matches = length >= expected.len() as u64 && {
            (&file).read_exact(&mut existing)?;
            existing == expected
        };
        if !matches {
            drop(file);
            return self.rewrite(entries);
        }
        // Drop a torn record so later records stay aligned.
        let size = (KEY_BYTES + 4 * dim) as u64;
        let tail = (length - expected.len() as u64) % size;
        if tail != 0 {
            file.set_len(length - tail)?;
        }
        let mut bytes = Vec::with_capacity(entries.len() * size as usize);
        for (key, vector) in entries {
            if vector.len() == dim && key.len() == KEY_BYTES {
                bytes.extend(record(key, vector));
            }
        }
        file.write_all(&bytes)?;
        self.records += entries.len();
        Ok(())
    }

    /// Replaces the file with exactly `entries`.
    pub(crate) fn rewrite(&mut self, entries: &[(String, Arc<[f32]>)]) -> io::Result<()> {
        let dir = self.path.parent().unwrap_or(Path::new("."));
        let dim = entries.first().map_or(0, |(_, vector)| vector.len());
        let temporary = dir.join(format!(
            ".{}.{}.tmp",
            file_name(&self.version),
            std::process::id()
        ));
        let result = (|| {
            let mut writer = BufWriter::new(File::create(&temporary)?);
            if dim > 0 {
                writer.write_all(&header(&self.version, dim))?;
                for (key, vector) in entries {
                    if vector.len() == dim && key.len() == KEY_BYTES {
                        writer.write_all(&record(key, vector))?;
                    }
                }
            }
            writer
                .into_inner()
                .map_err(|error| error.into_error())?
                .sync_all()?;
            fs::rename(&temporary, &self.path)
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result?;
        self.records = entries.len();
        Ok(())
    }
}

/// Loads every vector of a store into a map, for tests and tools.
#[allow(dead_code)]
pub(crate) fn load_map(dir: &Path, version: &str) -> io::Result<HashMap<String, Arc<[f32]>>> {
    Ok(VectorStore::open(dir, version)?.1.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(n: u8) -> String {
        format!("{n:064x}")
    }

    #[test]
    fn appends_reloads_and_ignores_a_torn_tail() {
        let dir = tempfile::tempdir().unwrap();
        let (mut store, loaded) = VectorStore::open(dir.path(), "m-v1").unwrap();
        assert!(loaded.is_empty());
        store
            .append(&[
                (key(1), Arc::from(vec![1.0, 2.0])),
                (key(2), Arc::from(vec![3.0, 4.0])),
            ])
            .unwrap();
        let path = dir.path().join(file_name("m-v1"));
        let mut file = OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(&[7; 10]).unwrap();
        drop(file);
        let map = load_map(dir.path(), "m-v1").unwrap();
        assert_eq!(map.len(), 2);
        assert_eq!(&*map[&key(2)], &[3.0, 4.0]);
        // The next append trims the torn bytes and stays aligned.
        let (mut store, _) = VectorStore::open(dir.path(), "m-v1").unwrap();
        store
            .append(&[(key(3), Arc::from(vec![5.0, 6.0]))])
            .unwrap();
        let map = load_map(dir.path(), "m-v1").unwrap();
        assert_eq!(map.len(), 3);
        assert_eq!(&*map[&key(3)], &[5.0, 6.0]);
    }

    #[test]
    fn another_model_version_starts_empty_and_compaction_keeps_given_entries() {
        let dir = tempfile::tempdir().unwrap();
        let (mut store, _) = VectorStore::open(dir.path(), "m-v1").unwrap();
        store.append(&[(key(1), Arc::from(vec![1.0]))]).unwrap();
        assert!(load_map(dir.path(), "m-v2").unwrap().is_empty());
        store.append(&[(key(2), Arc::from(vec![2.0]))]).unwrap();
        assert_eq!(store.records(), 2);
        store.rewrite(&[(key(2), Arc::from(vec![2.0]))]).unwrap();
        assert_eq!(store.records(), 1);
        let map = load_map(dir.path(), "m-v1").unwrap();
        assert_eq!(map.keys().collect::<Vec<_>>(), vec![&key(2)]);
        let names: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names.len(), 1, "no temporary files remain: {names:?}");
    }

    #[test]
    fn a_header_for_another_dimension_is_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let (mut store, _) = VectorStore::open(dir.path(), "m").unwrap();
        store
            .append(&[(key(1), Arc::from(vec![1.0, 2.0]))])
            .unwrap();
        store
            .append(&[(key(2), Arc::from(vec![1.0, 2.0, 3.0]))])
            .unwrap();
        let map = load_map(dir.path(), "m").unwrap();
        assert_eq!(map.len(), 1);
        assert_eq!(map[&key(2)].len(), 3);
    }
}
