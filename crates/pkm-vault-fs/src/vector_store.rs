//! The vectors of the passages a model has read, on the disk and outside the
//! vault.
//!
//! The file is derived data: losing it, or any part of it, only means that
//! passages are embedded again. Entries are keyed by the SHA-256 of the exact
//! chunk text, so unchanged passages keep their vectors across edits and
//! restarts. A rename re-embeds a note's passages only when its title comes
//! from the file name. One file holds one model identity; the format lives in
//! [`pkm_retrieval::vector_codec`] so other hosts share it.
//!
//! A vault of a million notes has ten million passages, so in memory is only
//! which passage is where: about sixteen bytes for each. A question reads the
//! file from one end to the other. Without a folder for the file the vectors
//! are in memory, up to a limit.
//!
//! Appends and compaction take a separate lock file without blocking. When
//! another process holds it, persistence is skipped for that call: the vectors
//! stay in memory and are written by a later call. The directory is private
//! (0700) and files are 0600 on Unix, because vectors are derived from note
//! text.

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

pub(crate) use pkm_retrieval::vector_codec::Key;
use pkm_retrieval::vector_codec::{
    Header, decode_header, encode_header, encode_record, record_dot, record_key, record_size,
    record_vector,
};

/// Attempts to take the lock before skipping persistence for one call.
const LOCK_ATTEMPTS: u32 = 5;
const LOCK_PAUSE: Duration = Duration::from_millis(10);
/// Enough for any header this format writes.
const HEADER_PROBE: usize = 4096;
/// Bytes read at a time.
const READ: usize = 1 << 20;
/// Bytes that wait for the file before they are written.
const WRITE: usize = 1 << 20;
/// Vectors that are in no file take this much memory at most.
const MOST_IN_MEMORY: usize = 512 << 20;
/// Compact the vectors when there are more than this many times the live ones.
const COMPACT_FACTOR: usize = 2;
/// The place of a vector that was dropped.
const GONE: u32 = u32::MAX;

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

/// The chunk text a vector is of.
pub(crate) fn key_of(chunk: &str) -> Key {
    let hash = pkm_core::Revision::of(chunk.as_bytes()).to_bytes();
    std::array::from_fn(|at| hash[at])
}

fn read_exact_at(file: &File, buffer: &mut [u8], offset: u64) -> io::Result<()> {
    #[cfg(unix)]
    {
        std::os::unix::fs::FileExt::read_exact_at(file, buffer, offset)
    }
    #[cfg(windows)]
    {
        let mut done = 0;
        while done < buffer.len() {
            let at = offset + done as u64;
            match std::os::windows::fs::FileExt::seek_read(file, &mut buffer[done..], at)? {
                0 => return Err(io::ErrorKind::UnexpectedEof.into()),
                read => done += read,
            }
        }
        Ok(())
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (file, buffer, offset);
        Err(io::ErrorKind::Unsupported.into())
    }
}

/// Which slot a key has. Most are in order, twelve bytes each; the ones that
/// came since are in a map until there are many.
#[derive(Default)]
struct Keys {
    hashes: Vec<u64>,
    slots: Vec<u32>,
    recent: HashMap<u64, u32>,
}

impl Keys {
    fn hash(key: &Key) -> u64 {
        u64::from_le_bytes(std::array::from_fn(|at| key[at]))
    }

    fn get(&self, key: &Key) -> Option<u32> {
        let hash = Self::hash(key);
        self.recent.get(&hash).copied().or_else(|| {
            let at = self.hashes.binary_search(&hash).ok()?;
            Some(self.slots[at])
        })
    }

    fn insert(&mut self, key: &Key, slot: u32) {
        self.recent.insert(Self::hash(key), slot);
        if self.recent.len() > 4096 + self.hashes.len() / 16 {
            self.settle(|_| true);
        }
    }

    /// Puts all in order, without those whose slot is not to `stay`.
    fn settle(&mut self, stay: impl Fn(u32) -> bool) {
        let mut new: Vec<(u64, u32)> = std::mem::take(&mut self.recent).into_iter().collect();
        new.sort_unstable();
        let mut new = new.into_iter().peekable();
        let old = std::mem::take(&mut self.hashes)
            .into_iter()
            .zip(std::mem::take(&mut self.slots));
        let mut push = |(hash, slot): (u64, u32)| {
            if stay(slot) {
                self.hashes.push(hash);
                self.slots.push(slot);
            }
        };
        for (hash, slot) in old {
            while let Some(one) = new.next_if(|one| one.0 < hash) {
                push(one);
            }
            push(new.next_if(|one| one.0 == hash).unwrap_or((hash, slot)));
        }
        new.for_each(push);
        self.hashes.shrink_to_fit();
        self.slots.shrink_to_fit();
    }
}

struct Place {
    path: PathBuf,
    lock_path: PathBuf,
}

/// Records somewhere: first those of the file, then those that are in none.
#[derive(Clone, Default)]
struct Records {
    file: Option<Arc<File>>,
    /// Of the file, or how a new one begins; None before the first vector.
    header: Option<Header>,
    /// How many are in the file.
    filed: usize,
    rest: Arc<Vec<u8>>,
}

impl Records {
    fn size(&self) -> usize {
        self.header.map_or(1, |header| record_size(header.dim))
    }

    fn count(&self) -> usize {
        self.filed + self.rest.len() / self.size()
    }

    /// Gives every record from number `from` to `visit`, in order.
    fn each(&self, from: usize, to: usize, visit: &mut impl FnMut(usize, &[u8])) -> io::Result<()> {
        let size = self.size();
        let many = (READ / size).max(1);
        let mut buffer = Vec::new();
        let mut at = from;
        while at < to.min(self.filed) {
            let (Some(file), Some(header)) = (&self.file, self.header) else {
                break;
            };
            let count = many.min(to.min(self.filed) - at);
            buffer.resize(count * size, 0);
            read_exact_at(file, &mut buffer, header.length as u64 + (at * size) as u64)?;
            for (index, record) in buffer.chunks_exact(size).enumerate() {
                visit(at + index, record);
            }
            at += count;
        }
        let rest = self.rest.chunks_exact(size).enumerate();
        for (index, record) in rest {
            let number = self.filed + index;
            if number >= at && number < to {
                visit(number, record);
            }
        }
        Ok(())
    }
}

/// The vectors of one model, by a number for each: its slot, which stays the
/// same as long as the process runs.
#[derive(Default)]
pub(crate) struct Vectors {
    identity: String,
    place: Option<Place>,
    keys: Keys,
    /// The number of a slot's record.
    at: Arc<Vec<u32>>,
    records: Records,
    /// Writes to the file that failed.
    pub(crate) errors: usize,
}

/// The vectors as they were at one moment, to be read while others are added.
pub(crate) struct Reading {
    at: Arc<Vec<u32>>,
    records: Records,
}

/// How near every vector is to a question, by slot.
pub(crate) struct Scores {
    at: Arc<Vec<u32>>,
    by_record: Vec<f32>,
}

impl Scores {
    /// None for a vector that was dropped.
    pub(crate) fn get(&self, slot: u32) -> Option<f32> {
        let record = *self.at.get(slot as usize)?;
        self.by_record.get(record as usize).copied()
    }
}

impl Reading {
    /// The cosine of `query` and every vector: one look at all of them, on
    /// several threads when there are many.
    pub(crate) fn scores(&self, query: &[f32]) -> io::Result<Scores> {
        /// Fewer are done sooner than threads are worth.
        const EACH: usize = 16_384;
        let count = self.records.count();
        let mut by_record = vec![0.0; count];
        if self
            .records
            .header
            .is_some_and(|header| header.dim == query.len())
        {
            let threads = std::thread::available_parallelism()
                .map_or(1, |cores| cores.get().saturating_sub(1))
                .min(4)
                .min(count / EACH)
                .max(1);
            let part = count.div_ceil(threads).max(1);
            let score = |index: usize, scores: &mut [f32]| {
                let from = index * part;
                self.records
                    .each(from, from + scores.len(), &mut |number, record| {
                        scores[number - from] = record_dot(query, record);
                    })
            };
            if threads == 1 {
                score(0, &mut by_record)?;
            } else {
                std::thread::scope(|scope| {
                    let parts: Vec<_> = by_record
                        .chunks_mut(part)
                        .enumerate()
                        .map(|(index, scores)| scope.spawn(move || score(index, scores)))
                        .collect();
                    parts.into_iter().try_for_each(|part| match part.join() {
                        Ok(done) => done,
                        Err(panic) => std::panic::resume_unwind(panic),
                    })
                })?;
            }
        }
        Ok(Scores {
            at: Arc::clone(&self.at),
            by_record,
        })
    }

    /// The vectors in these slots, without those that were dropped.
    pub(crate) fn vectors(&self, slots: &[u32]) -> io::Result<Vec<Vec<f32>>> {
        let mut found = Vec::with_capacity(slots.len());
        let place = |slot: &u32| self.at.get(*slot as usize).map_or(GONE, |at| *at) as usize;
        let mut slots = slots.iter().map(place).peekable();
        while let Some(from) = slots.next() {
            // The passages of a note mostly follow each other.
            let mut to = from + 1;
            while slots.next_if_eq(&to).is_some() {
                to += 1;
            }
            self.records.each(from, to, &mut |_, record| {
                found.push(record_vector(record));
            })?;
        }
        Ok(found)
    }
}

/// Another number for every file.
fn new_file_number() -> u64 {
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = std::hash::RandomState::new().build_hasher();
    hasher.write_u32(std::process::id());
    hasher.finish()
}

impl Vectors {
    /// In memory, until [`Vectors::open`] is called.
    pub(crate) fn new(identity: String) -> Self {
        Self {
            identity,
            ..Self::default()
        }
    }

    /// Those kept in `dir` for a model `version` (used in the file name),
    /// which is created if need be. How many they are is [`Vectors::len`].
    pub(crate) fn open(dir: &Path, version: &str, identity: String) -> io::Result<Self> {
        private_dir(dir)?;
        let stem = file_stem(version);
        let mut vectors = Self::new(identity);
        let place = Place {
            path: dir.join(format!("{stem}.bin")),
            lock_path: dir.join(format!("{stem}.lock")),
        };
        if let Some(records) = vectors.file_at(&place.path)? {
            vectors.records = records;
            vectors.take_keys(0)?;
        }
        vectors.place = Some(place);
        Ok(vectors)
    }

    /// The file that is there now; None when it is none of this model.
    fn file_at(&self, path: &Path) -> io::Result<Option<Records>> {
        let file = match File::open(path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        let length = file.metadata()?.len();
        let mut probe = vec![0; HEADER_PROBE.min(usize::try_from(length).unwrap_or(HEADER_PROBE))];
        read_exact_at(&file, &mut probe, 0)?;
        Ok(decode_header(&probe, &self.identity).ok().map(|header| {
            let filed = (length - header.length as u64) / record_size(header.dim) as u64;
            Records {
                file: Some(Arc::new(file)),
                header: Some(header),
                filed: filed as usize,
                rest: Arc::default(),
            }
        }))
    }

    /// Gives slots to the records of the file from number `from` on.
    fn take_keys(&mut self, from: usize) -> io::Result<()> {
        let Self {
            keys, at, records, ..
        } = self;
        let at = Arc::make_mut(at);
        records.each(from, records.filed, &mut |number, record| {
            if let Some(key) = record_key(record)
                && keys.get(&key).is_none()
            {
                keys.insert(&key, at.len() as u32);
                at.push(number as u32);
            }
        })?;
        keys.settle(|_| true);
        Ok(())
    }

    /// How many vectors there are.
    pub(crate) fn len(&self) -> usize {
        self.keys.hashes.len() + self.keys.recent.len()
    }

    pub(crate) fn slot(&self, key: &Key) -> Option<u32> {
        self.keys.get(key)
    }

    pub(crate) fn reading(&self) -> Reading {
        Reading {
            at: Arc::clone(&self.at),
            records: self.records.clone(),
        }
    }

    /// Takes a new vector and gives its slot. It is written with others later:
    /// see [`Vectors::write`].
    pub(crate) fn add(&mut self, key: &Key, vector: &[f32]) -> Result<u32, String> {
        if let Some(slot) = self.keys.get(key) {
            return Ok(slot);
        }
        let header = *self.records.header.get_or_insert(Header {
            dim: vector.len(),
            length: 0,
            file: 0,
        });
        if header.dim != vector.len() {
            return Err("the model gave a vector of another length".into());
        }
        if self.records.rest.len() >= MOST_IN_MEMORY {
            return Err("there is no more room for vectors".into());
        }
        let slot = u32::try_from(self.at.len()).map_err(|_| "too many vectors")?;
        let number = self.records.count() as u32;
        encode_record(key, vector, Arc::make_mut(&mut self.records.rest));
        Arc::make_mut(&mut self.at).push(number);
        self.keys.insert(key, slot);
        if self.place.is_some() && self.records.rest.len() >= WRITE {
            self.write();
        }
        Ok(slot)
    }

    /// Writes to the file what is not in it yet. A failure is counted, and
    /// what waits is written by a later call.
    pub(crate) fn write(&mut self) {
        if !self.records.rest.is_empty() && self.append().is_err() {
            self.errors += 1;
        }
    }

    /// Takes the lock file without blocking for long, or returns `None`.
    fn lock(place: &Place) -> io::Result<Option<File>> {
        let file = private_file(OpenOptions::new().write(true).create(true).truncate(false))
            .open(&place.lock_path)?;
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

    /// False when another process holds the lock: then nothing is written.
    fn append(&mut self) -> io::Result<bool> {
        let Some(place) = &self.place else {
            return Ok(false);
        };
        let Some(_lock) = Self::lock(place)? else {
            return Ok(false);
        };
        let path = place.path.clone();
        let dim = self.records.header.map(|header| header.dim);
        match self.file_at(&path)? {
            Some(now) if now.header.map(|header| header.dim) == dim => {
                if now.header == self.records.header {
                    self.follow(now)?;
                } else {
                    self.move_to(now)?;
                }
            }
            // There is none, or none that can be used.
            _ => return self.rewrite_locked(&path).map(|()| true),
        }
        let Some(header) = self.records.header else {
            return Ok(true);
        };
        let file = private_file(OpenOptions::new().read(true).write(true)).open(&path)?;
        // A torn record at the end is written over, so that records stay aligned.
        let end = header.length as u64 + (self.records.filed * self.records.size()) as u64;
        file.set_len(end)?;
        let mut writer = &file;
        io::Seek::seek(&mut writer, io::SeekFrom::Start(end))?;
        writer.write_all(&self.records.rest)?;
        self.records.filed = self.records.count();
        self.records.rest = Arc::default();
        Ok(true)
    }

    /// Takes over what another process added to the same file.
    fn follow(&mut self, now: Records) -> io::Result<()> {
        let before = self.records.filed;
        // A file that lost records at its end is not one to add to.
        let Some(more) = now.filed.checked_sub(before) else {
            return Err(io::ErrorKind::InvalidData.into());
        };
        if more == 0 {
            return Ok(());
        }
        for number in Arc::make_mut(&mut self.at) {
            if *number != GONE && *number as usize >= before {
                *number += more as u32;
            }
        }
        self.records.filed = now.filed;
        self.take_keys(before)
    }

    /// Another process put a file with other records in the place of this one.
    fn move_to(&mut self, now: Records) -> io::Result<()> {
        let old = std::mem::replace(&mut self.records, now);
        let slots = Self::by_record(&self.at, old.count());
        let mut at = vec![GONE; self.at.len()];
        let mut there: HashMap<u64, u32> = HashMap::new();
        self.records
            .each(0, self.records.filed, &mut |number, record| {
                if let Some(key) = record_key(record) {
                    there.entry(Keys::hash(&key)).or_insert(number as u32);
                }
            })?;
        let mut rest = Vec::new();
        let (filed, size) = (self.records.filed, self.records.size());
        old.each(0, old.count(), &mut |number, record| {
            let slot = slots[number];
            if slot == GONE {
                return;
            }
            let known = record_key(record).and_then(|key| there.get(&Keys::hash(&key)));
            at[slot as usize] = known.copied().unwrap_or_else(|| {
                rest.extend_from_slice(record);
                (filed + rest.len() / size - 1) as u32
            });
        })?;
        self.records.rest = Arc::new(rest);
        self.at = Arc::new(at);
        self.take_keys(0)
    }

    /// The slot of every record; [`GONE`] for one that has none.
    fn by_record(at: &[u32], count: usize) -> Vec<u32> {
        let mut slots = vec![GONE; count];
        for (slot, number) in at.iter().enumerate() {
            if let Some(one) = slots.get_mut(*number as usize) {
                *one = slot as u32;
            }
        }
        slots
    }

    /// Forgets the vectors of every slot but `live`, and writes the file anew
    /// once most of it is of no use.
    pub(crate) fn keep_only(&mut self, live: impl IntoIterator<Item = u32>) {
        let mut stay = vec![false; self.at.len()];
        let mut count: usize = 0;
        for slot in live {
            if let Some(one) = stay.get_mut(slot as usize) {
                count += usize::from(!std::mem::replace(one, true));
            }
        }
        let gone = self
            .at
            .iter()
            .zip(&stay)
            .any(|(at, stay)| !stay && *at != GONE);
        if gone {
            for (at, stay) in Arc::make_mut(&mut self.at).iter_mut().zip(&stay) {
                if !stay {
                    *at = GONE;
                }
            }
            self.keys.settle(|slot| stay[slot as usize]);
        }
        if self.records.count() <= COMPACT_FACTOR * count.max(1) {
            self.write();
            return;
        }
        let done = match &self.place {
            None => self.compact(&mut io::sink(), true),
            Some(place) => {
                let path = place.path.clone();
                match Self::lock(place) {
                    Ok(Some(_lock)) => self.rewrite_locked(&path),
                    Ok(None) => Ok(()),
                    Err(error) => Err(error),
                }
            }
        };
        if done.is_err() {
            self.errors += 1;
        }
    }

    /// Gives the records that have a slot to `writer`, one after the other;
    /// `keep` has them in memory from then on.
    fn compact(&mut self, writer: &mut impl Write, keep: bool) -> io::Result<()> {
        let old = self.records.clone();
        let slots = Self::by_record(&self.at, old.count());
        let mut at = vec![GONE; self.at.len()];
        let (mut count, mut rest, mut failed) = (0, Vec::new(), Ok(()));
        old.each(0, old.count(), &mut |number, record| {
            if slots[number] == GONE || failed.is_err() {
                return;
            }
            failed = writer.write_all(record);
            if keep {
                rest.extend_from_slice(record);
            }
            at[slots[number] as usize] = count;
            count += 1;
        })?;
        failed?;
        self.at = Arc::new(at);
        self.records.file = None;
        self.records.filed = if keep { 0 } else { count as usize };
        self.records.rest = Arc::new(rest);
        Ok(())
    }

    /// Replaces the file with the vectors there are.
    fn rewrite_locked(&mut self, path: &Path) -> io::Result<()> {
        let Some(Header { dim, .. }) = self.records.header else {
            return Ok(());
        };
        let dir = path.parent().unwrap_or(Path::new("."));
        let temporary = dir.join(format!(
            ".{}.{}.tmp",
            path.file_name().unwrap_or_default().to_string_lossy(),
            std::process::id()
        ));
        let (before, places) = (self.records.clone(), Arc::clone(&self.at));
        let result = (|| {
            let file = private_file(OpenOptions::new().write(true).create(true).truncate(true))
                .open(&temporary)?;
            let mut writer = BufWriter::with_capacity(READ, file);
            let head = encode_header(&self.identity, dim, new_file_number());
            writer.write_all(&head)?;
            self.compact(&mut writer, false)?;
            writer
                .into_inner()
                .map_err(|error| error.into_error())?
                .sync_all()?;
            let header = decode_header(&head, &self.identity)
                .map_err(|_| io::Error::from(io::ErrorKind::InvalidData))?;
            fs::rename(&temporary, path)?;
            self.records.header = Some(header);
            self.records.file = Some(Arc::new(File::open(path)?));
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
            // The old file is still open, whatever has its place now.
            (self.records, self.at) = (before, places);
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(n: u32) -> Key {
        key_of(&n.to_string())
    }

    fn vector(n: u32) -> Vec<f32> {
        vec![n as f32, 1.0, -(n as f32) / 2.0]
    }

    fn open(dir: &Path) -> Vectors {
        Vectors::open(dir, "m", "m@1".into()).unwrap()
    }

    fn add(vectors: &mut Vectors, numbers: impl IntoIterator<Item = u32>) -> Vec<u32> {
        let slots = numbers
            .into_iter()
            .map(|n| vectors.add(&key(n), &vector(n)).unwrap())
            .collect();
        vectors.write();
        slots
    }

    /// That every number has its own vector, by both ways to ask.
    fn check(vectors: &Vectors, numbers: impl IntoIterator<Item = u32>) {
        let reading = vectors.reading();
        let scores = reading.scores(&[1.0, 0.0, 0.0]).unwrap();
        for n in numbers {
            let slot = vectors
                .slot(&key(n))
                .unwrap_or_else(|| panic!("{n} is gone"));
            let near = |value: f32| (value - n as f32).abs() <= n as f32 / 200.0;
            assert!(
                near(scores.get(slot).unwrap()),
                "{n}: {:?}",
                scores.get(slot)
            );
            assert!(near(reading.vectors(&[slot]).unwrap()[0][0]), "{n}");
        }
    }

    #[test]
    fn removing_a_model_takes_its_vectors_of_every_vault_and_nothing_else() {
        let base = tempfile::tempdir().unwrap();
        for vault in ["one", "two"] {
            for model in ["m@1", "other@2"] {
                let dir = base.path().join(vault);
                let mut store = Vectors::open(&dir, model, model.into()).unwrap();
                add(&mut store, [1]);
            }
        }
        std::fs::write(base.path().join("notes.txt"), "keep").unwrap();
        remove_vectors_in(base.path(), "m@1").unwrap();
        for vault in ["one", "two"] {
            let dir = base.path().join(vault);
            assert_eq!(Vectors::open(&dir, "m@1", "m@1".into()).unwrap().len(), 0);
            let other = Vectors::open(&dir, "other@2", "other@2".into()).unwrap();
            assert_eq!(other.len(), 1);
        }
        assert!(base.path().join("notes.txt").exists());
        remove_vectors_in(&base.path().join("missing"), "m@1").unwrap();
    }

    #[test]
    fn appends_reloads_and_ignores_a_torn_tail() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = open(dir.path());
        assert_eq!(add(&mut store, [1, 2, 1]), [0, 1, 0]);
        check(&store, [1, 2]);
        let path = dir.path().join("vectors-m.bin");
        let mut file = OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(&[7; 10]).unwrap();
        drop(file);
        let mut store = open(dir.path());
        assert_eq!(store.len(), 2);
        assert!(store.add(&key(9), &[1.0]).is_err(), "another length");
        add(&mut store, 3..5000);
        assert_eq!((store.len(), store.errors), (4999, 0));
        check(&store, 1..5000);
        check(&open(dir.path()), 1..5000);
    }

    #[test]
    fn vectors_without_a_folder_are_in_memory() {
        let mut store = Vectors::new("m@1".into());
        add(&mut store, 1..100);
        store.keep_only((0..10).chain(50..60));
        assert_eq!((store.len(), store.records.count()), (20, 20));
        check(&store, (1..11).chain(51..61));
        assert!(store.slot(&key(12)).is_none());
        assert!(
            store
                .reading()
                .scores(&[1.0, 0.0, 0.0])
                .unwrap()
                .get(11)
                .is_none()
        );
        assert!(store.reading().vectors(&[11]).unwrap().is_empty());
        assert_eq!(add(&mut store, [12]), [99], "a slot is never given again");
        check(&store, [12, 51]);
    }

    #[test]
    fn another_identity_starts_empty_and_compaction_keeps_the_live_ones() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = open(dir.path());
        add(&mut store, 1..=2);
        let other = Vectors::open(dir.path(), "m", "m@2".into()).unwrap();
        assert_eq!(other.len(), 0);
        let size = || {
            fs::metadata(dir.path().join("vectors-m.bin"))
                .unwrap()
                .len()
        };
        let before = size();
        store.keep_only([1]);
        assert_eq!(size(), before, "half of it is of use");
        add(&mut store, [3]);
        store.keep_only([1]);
        assert!(size() < before);
        check(&store, [2]);
        assert_eq!((open(dir.path()).len(), store.errors), (1, 0));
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
    fn two_processes_add_to_one_file_and_each_keeps_its_slots() {
        let dir = tempfile::tempdir().unwrap();
        let (mut one, mut two) = (open(dir.path()), open(dir.path()));
        add(&mut one, 1..10);
        add(&mut two, 5..20);
        add(&mut one, 20..30);
        check(&one, 1..30);
        // What was asked before goes on with the file of then.
        let reading = one.reading();
        let slot = one.slot(&key(3)).unwrap();
        // The second leaves only some, in a new file.
        let live: Vec<u32> = [7, 15]
            .iter()
            .map(|n| two.slot(&key(*n)).unwrap())
            .collect();
        two.keep_only(live);
        assert_eq!(open(dir.path()).len(), 2);
        assert!((reading.vectors(&[slot]).unwrap()[0][0] - 3.0).abs() < 0.1);
        check(&one, 1..30);
        add(&mut one, [40]);
        assert_eq!(one.slot(&key(3)), Some(slot));
        check(&one, (1..30).chain([40]));
        check(&two, [7, 15]);
        check(&open(dir.path()), (1..30).chain([40]));
        // The file is deleted: the first writes all it has again.
        fs::remove_file(dir.path().join("vectors-m.bin")).unwrap();
        check(&one, 1..30);
        add(&mut one, [41]);
        check(&open(dir.path()), (1..30).chain([40, 41]));
        assert_eq!((one.errors, two.errors), (0, 0));
    }

    #[test]
    fn a_held_lock_skips_persistence_without_blocking() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = open(dir.path());
        let holder = File::create(dir.path().join("vectors-m.lock")).unwrap();
        crate::file_lock::lock(&holder).unwrap();
        let started = std::time::Instant::now();
        add(&mut store, [1]);
        assert!(started.elapsed() < Duration::from_secs(1));
        check(&store, [1]);
        assert_eq!((open(dir.path()).len(), store.errors), (0, 0));
        crate::file_lock::unlock(&holder).unwrap();
        store.write();
        assert_eq!(open(dir.path()).len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn the_cache_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let parent = tempfile::tempdir().unwrap();
        let dir = parent.path().join("index");
        add(&mut open(&dir), [1]);
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&dir.join("vectors-m.bin")), 0o600);
        assert_eq!(mode(&dir.join("vectors-m.lock")), 0o600);
    }
}
