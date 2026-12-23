//! A persistent cache of passage vectors, kept outside the vault.
//!
//! The file is derived data: losing it, or any part of it, only means that
//! passages are embedded again. Entries are keyed by the SHA-256 of the exact
//! chunk text, so unchanged passages keep their vectors across edits and
//! restarts. A rename re-embeds a note's passages only when its title comes
//! from the file name. One file holds one model identity; the format lives in
//! [`pkm_retrieval::vector_codec`] so other hosts share it.
//!
//! Appends and compaction take a separate lock file without blocking. When
//! another process holds it, persistence is skipped for that call: the vectors
//! stay in memory and are written by a later call. The directory is private
//! (0700) and files are 0600 on Unix, because vectors are derived from note
//! text.

use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use pkm_retrieval::vector_codec::{
    decode_header, decode_records, encode_header, encode_record, record_size,
};

/// Vectors keyed by the hex SHA-256 of their chunk text.
pub(crate) type Entries = Vec<(String, Arc<[f32]>)>;

/// Attempts to take the lock before skipping persistence for one call.
const LOCK_ATTEMPTS: u32 = 5;
const LOCK_PAUSE: Duration = Duration::from_millis(10);
/// Enough for any header this format writes.
const HEADER_PROBE: usize = 4096;

/// Where vectors for `vault` are cached: `PKM_INDEX_CACHE`, else
/// `$XDG_CACHE_HOME/frostflake/index`, else `~/.cache/frostflake/index`, followed
/// by the SHA-256 of the canonical vault path. Returns `None` when no cache
/// directory is known or `PKM_INDEX_CACHE=off` keeps vectors in memory only.
/// Services such as an agent container should point `PKM_INDEX_CACHE` at
/// persistent local storage, not at the vault's share.
pub fn default_index_dir(vault: &Path) -> Option<PathBuf> {
    let canonical = fs::canonicalize(vault).unwrap_or_else(|_| vault.to_path_buf());
    let name = pkm_core::Note::from_source(canonical.to_string_lossy().into_owned())
        .revision()
        .to_string();
    Some(index_base()?.join(name))
}

/// Deletes the cached vectors of model `version` for every vault. Another
/// model's vectors, and anything else in the folder, stay.
pub fn remove_vectors(version: &str) -> io::Result<()> {
    match index_base() {
        Some(base) => remove_vectors_in(&base, version),
        None => Ok(()),
    }
}

fn remove_vectors_in(base: &Path, version: &str) -> io::Result<()> {
    let vaults = match fs::read_dir(base) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        vaults => vaults?,
    };
    let name = format!("{}.bin", file_stem(version));
    for vault in vaults {
        match fs::remove_file(vault?.path().join(&name)) {
            Err(error)
                if !matches!(
                    error.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
                ) =>
            {
                return Err(error);
            }
            _ => {}
        }
    }
    Ok(())
}

fn index_base() -> Option<PathBuf> {
    let configured = std::env::var_os("PKM_INDEX_CACHE");
    if configured.as_ref().is_some_and(|value| value == "off") {
        return None;
    }
    configured
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("XDG_CACHE_HOME")
                .filter(|value| !value.is_empty())
                .map(|cache| PathBuf::from(cache).join("frostflake/index"))
        })
        .or_else(|| {
            std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".cache/frostflake/index"))
        })
}

/// What a write attempt did.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Persisted {
    Written,
    /// Another process held the lock; nothing was written.
    Busy,
}

pub(crate) struct VectorStore {
    path: PathBuf,
    lock_path: PathBuf,
    identity: String,
    /// Records in the file, live or not; drives compaction.
    records: usize,
}

fn file_stem(version: &str) -> String {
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
    format!("vectors-{safe}")
}

fn private_file(options: &mut OpenOptions) -> &mut OpenOptions {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
}

fn private_dir(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

impl VectorStore {
    /// Opens the store in `dir` for a model `version` (used in the file name)
    /// and `identity` (checked against the header), creating the directory,
    /// and returns it with the vectors it already holds.
    pub(crate) fn open(dir: &Path, version: &str, identity: &str) -> io::Result<(Self, Entries)> {
        private_dir(dir)?;
        let stem = file_stem(version);
        let path = dir.join(format!("{stem}.bin"));
        let entries: Entries = match fs::read(&path) {
            Ok(bytes) => match decode_header(&bytes, identity) {
                Ok(header) => decode_records(&bytes, &header)
                    .entries
                    .into_iter()
                    .map(|(key, vector)| (key, Arc::from(vector)))
                    .collect(),
                Err(_) => Vec::new(),
            },
            Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(error) => return Err(error),
        };
        let store = Self {
            lock_path: dir.join(format!("{stem}.lock")),
            path,
            identity: identity.to_owned(),
            records: entries.len(),
        };
        Ok((store, entries))
    }

    pub(crate) fn records(&self) -> usize {
        self.records
    }

    /// Takes the lock file without blocking for long, or returns `None`.
    fn lock(&self) -> io::Result<Option<File>> {
        let file = private_file(OpenOptions::new().write(true).create(true).truncate(false))
            .open(&self.lock_path)?;
        for attempt in 0..LOCK_ATTEMPTS {
            match crate::file_lock::try_lock(&file) {
                Ok(()) => return Ok(Some(file)),
                Err(fs::TryLockError::WouldBlock) => {
                    if attempt + 1 < LOCK_ATTEMPTS {
                        std::thread::sleep(LOCK_PAUSE);
                    }
                }
                Err(fs::TryLockError::Error(error)) => return Err(error),
            }
        }
        Ok(None)
    }

    /// Appends vectors. A file with another header is replaced, and a torn
    /// record at the end is cut off first so records stay aligned.
    pub(crate) fn append(&mut self, entries: &[(String, Arc<[f32]>)]) -> io::Result<Persisted> {
        let Some((_, first)) = entries.first() else {
            return Ok(Persisted::Written);
        };
        let Some(_lock) = self.lock()? else {
            return Ok(Persisted::Busy);
        };
        let mut file = private_file(OpenOptions::new().read(true).write(true).create(true))
            .truncate(false)
            .open(&self.path)?;
        let length = file.metadata()?.len();
        let mut probe = Vec::with_capacity(HEADER_PROBE);
        (&file).take(HEADER_PROBE as u64).read_to_end(&mut probe)?;
        let header = match decode_header(&probe, &self.identity) {
            Ok(header) if header.dim == first.len() => header,
            _ => {
                drop(file);
                return self.rewrite_locked(entries);
            }
        };
        let size = record_size(header.dim) as u64;
        let aligned = header.length as u64 + (length - header.length as u64) / size * size;
        if aligned != length {
            file.set_len(aligned)?;
        }
        let mut bytes = Vec::with_capacity(entries.len() * size as usize);
        let mut written = 0;
        for (key, vector) in entries {
            if let Some(record) = encode_record(key, vector, header.dim) {
                bytes.extend(record);
                written += 1;
            }
        }
        file.seek(SeekFrom::Start(aligned))?;
        file.write_all(&bytes)?;
        self.records += written;
        Ok(Persisted::Written)
    }

    /// Replaces the file with exactly `entries`.
    pub(crate) fn rewrite(&mut self, entries: &[(String, Arc<[f32]>)]) -> io::Result<Persisted> {
        let Some(_lock) = self.lock()? else {
            return Ok(Persisted::Busy);
        };
        self.rewrite_locked(entries)
    }

    fn rewrite_locked(&mut self, entries: &[(String, Arc<[f32]>)]) -> io::Result<Persisted> {
        let dir = self.path.parent().unwrap_or(Path::new("."));
        let dim = entries.first().map_or(0, |(_, vector)| vector.len());
        let temporary = dir.join(format!(
            ".{}.{}.tmp",
            self.path.file_name().unwrap_or_default().to_string_lossy(),
            std::process::id()
        ));
        let mut written = 0;
        let result = (|| {
            let file = private_file(OpenOptions::new().write(true).create(true).truncate(true))
                .open(&temporary)?;
            let mut writer = BufWriter::new(file);
            if dim > 0 {
                writer.write_all(&encode_header(&self.identity, dim))?;
                for (key, vector) in entries {
                    if let Some(record) = encode_record(key, vector, dim) {
                        writer.write_all(&record)?;
                        written += 1;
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
        self.records = written;
        Ok(Persisted::Written)
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn key(n: u8) -> String {
        format!("{n:064x}")
    }

    fn load(dir: &Path, identity: &str) -> HashMap<String, Arc<[f32]>> {
        VectorStore::open(dir, "m", identity)
            .unwrap()
            .1
            .into_iter()
            .collect()
    }

    #[test]
    fn removing_a_model_takes_its_vectors_of_every_vault_and_nothing_else() {
        let base = tempfile::tempdir().unwrap();
        for vault in ["one", "two"] {
            for model in ["m@1", "other@2"] {
                let dir = base.path().join(vault);
                let (mut store, _) = VectorStore::open(&dir, model, model).unwrap();
                store.append(&[(key(1), Arc::from(vec![1.0]))]).unwrap();
            }
        }
        std::fs::write(base.path().join("notes.txt"), "keep").unwrap();
        remove_vectors_in(base.path(), "m@1").unwrap();
        for vault in ["one", "two"] {
            let dir = base.path().join(vault);
            assert!(VectorStore::open(&dir, "m@1", "m@1").unwrap().1.is_empty());
            assert_eq!(
                VectorStore::open(&dir, "other@2", "other@2")
                    .unwrap()
                    .1
                    .len(),
                1
            );
        }
        assert!(base.path().join("notes.txt").exists());
        remove_vectors_in(&base.path().join("missing"), "m@1").unwrap();
    }

    #[test]
    fn appends_reloads_and_ignores_a_torn_tail() {
        let dir = tempfile::tempdir().unwrap();
        let (mut store, loaded) = VectorStore::open(dir.path(), "m", "m@1").unwrap();
        assert!(loaded.is_empty());
        let written = store
            .append(&[
                (key(1), Arc::from(vec![1.0, 2.0])),
                (key(2), Arc::from(vec![3.0, 4.0])),
            ])
            .unwrap();
        assert_eq!(written, Persisted::Written);
        let path = dir.path().join("vectors-m.bin");
        let mut file = OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(&[7; 10]).unwrap();
        drop(file);
        let map = load(dir.path(), "m@1");
        assert_eq!(map.len(), 2);
        assert_eq!(&*map[&key(2)], &[3.0, 4.0]);
        let (mut store, _) = VectorStore::open(dir.path(), "m", "m@1").unwrap();
        store
            .append(&[
                (key(3), Arc::from(vec![5.0, 6.0])),
                (key(4), Arc::from(vec![1.0])),
            ])
            .unwrap();
        assert_eq!(
            store.records(),
            3,
            "the wrong-dimension entry is not counted"
        );
        let map = load(dir.path(), "m@1");
        assert_eq!(map.len(), 3);
        assert_eq!(&*map[&key(3)], &[5.0, 6.0]);
    }

    #[test]
    fn another_identity_starts_empty_and_compaction_keeps_given_entries() {
        let dir = tempfile::tempdir().unwrap();
        let (mut store, _) = VectorStore::open(dir.path(), "m", "m@1").unwrap();
        store.append(&[(key(1), Arc::from(vec![1.0]))]).unwrap();
        assert!(load(dir.path(), "m@2").is_empty());
        store.append(&[(key(2), Arc::from(vec![2.0]))]).unwrap();
        assert_eq!(store.records(), 2);
        store.rewrite(&[(key(2), Arc::from(vec![2.0]))]).unwrap();
        assert_eq!(store.records(), 1);
        assert_eq!(
            load(dir.path(), "m@1").keys().collect::<Vec<_>>(),
            vec![&key(2)]
        );
        let mut names: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(
            names,
            ["vectors-m.bin", "vectors-m.lock"],
            "no temporary files"
        );
    }

    #[test]
    fn a_held_lock_skips_persistence_without_blocking() {
        let dir = tempfile::tempdir().unwrap();
        let (mut store, _) = VectorStore::open(dir.path(), "m", "m@1").unwrap();
        let holder = File::create(dir.path().join("vectors-m.lock")).unwrap();
        crate::file_lock::lock(&holder).unwrap();
        let started = std::time::Instant::now();
        let result = store.append(&[(key(1), Arc::from(vec![1.0]))]).unwrap();
        assert_eq!(result, Persisted::Busy);
        assert!(started.elapsed() < Duration::from_secs(1));
        assert_eq!(store.records(), 0);
        crate::file_lock::unlock(&holder).unwrap();
        assert_eq!(
            store.append(&[(key(1), Arc::from(vec![1.0]))]).unwrap(),
            Persisted::Written
        );
    }

    #[cfg(unix)]
    #[test]
    fn the_cache_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let parent = tempfile::tempdir().unwrap();
        let dir = parent.path().join("index");
        let (mut store, _) = VectorStore::open(&dir, "m", "m@1").unwrap();
        store.append(&[(key(1), Arc::from(vec![1.0]))]).unwrap();
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&dir.join("vectors-m.bin")), 0o600);
        assert_eq!(mode(&dir.join("vectors-m.lock")), 0o600);
    }
}
