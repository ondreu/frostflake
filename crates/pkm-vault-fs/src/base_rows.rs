//! What the bases of a vault know of its files, kept packed between
//! questions ([`Rows`]): a question looks at the files again and reads those
//! that changed, never the others.

use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use pkm_core::companion::companion_path;
use pkm_retrieval::bases::{CachedNote, Packer, Rows, Views};

use crate::bases::is_template_file;
use crate::sync_replica::Stamp;
use crate::walk::walk;
use crate::{Vault, VaultError};

/// Whether the question was withdrawn; looked at every few milliseconds.
pub type Stop<'a> = &'a (dyn Fn() -> bool + Sync);

/// Files one thread reads at a time.
const PIECE: usize = 1024;
/// With more changed notes than this, the index on the disk reads them.
const FEW: usize = 2_000;
/// Texts are kept for other scans in a vault of up to this many files.
const SMALL: usize = 50_000;
/// In a vault of up to this many files each question looks at all of them,
/// however slow the disk is: nobody's change is missed there.
const LOOKED_AT: usize = 20_000;
/// Looking at every file takes longer than this in a large vault: then it is
/// not done for one that the caller knows was changed.
const SLOW: Duration = Duration::from_millis(250);
/// How long a look at every file is believed.
const BELIEVED: Duration = Duration::from_secs(20);

/// The rows of one client: another may see other folders.
#[derive(Default)]
pub(crate) struct BaseRows {
    known: Mutex<Known>,
    /// Held while the files are looked at, so that those who ask at the same
    /// time share one look.
    looking: Mutex<()>,
    pub(crate) views: Views,
    /// Notes that were read for them.
    #[cfg(feature = "fill-counters")]
    read: std::sync::atomic::AtomicU64,
    /// The vault counts as one that takes long to look through.
    #[cfg(feature = "fill-counters")]
    slow: AtomicBool,
}

#[derive(Default)]
struct Known {
    rows: Rows,
    /// When the last look at every file began, and how long it took.
    looked: Option<(Instant, Duration)>,
}

/// A file that is new or was changed.
struct Changed {
    path: String,
    stamp: Stamp,
    /// Of the file, and of the note with its properties where it has one.
    mark: u64,
    size: u64,
    modified: Option<i64>,
    created: Option<i64>,
}

fn millis(time: io::Result<SystemTime>) -> Option<i64> {
    let since = time.ok()?.duration_since(UNIX_EPOCH).ok()?;
    i64::try_from(since.as_millis()).ok()
}

fn split_name(path: &str) -> &str {
    path.rsplit_once('/').map_or(path, |(_, name)| name)
}

fn is_note(path: &str) -> bool {
    std::path::Path::new(path)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
}

/// A stamp in few bytes; 0 is none.
fn mark(stamp: &Stamp) -> u64 {
    use std::hash::{DefaultHasher, Hasher};
    let mut hasher = DefaultHasher::new();
    hasher.write(&stamp.to_bytes());
    hasher.finish().max(1)
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A file that has no properties.
fn bare(file: &Changed) -> CachedNote<'_> {
    static NOTHING: std::sync::LazyLock<serde_json::Map<String, serde_json::Value>> =
        std::sync::LazyLock::new(serde_json::Map::new);
    CachedNote {
        path: &file.path,
        size: file.size,
        mtime_ms: file.modified,
        ctime_ms: file.created,
        properties: &NOTHING,
        tags: &[],
        links: &[],
        embeds: &[],
    }
}

impl BaseRows {
    fn is_slow(&self, files: usize, took: Duration) -> bool {
        #[cfg(feature = "fill-counters")]
        if self.slow.load(Ordering::Relaxed) {
            return true;
        }
        files > LOOKED_AT && took > SLOW
    }
}

impl Vault {
    /// Bases do as in a vault that takes long to look through, test builds only.
    #[cfg(feature = "fill-counters")]
    #[doc(hidden)]
    pub fn look_slowly_for_tests(&self) {
        self.base_rows.slow.store(true, Ordering::Relaxed);
    }

    /// How many notes were read for bases, test builds only.
    #[cfg(feature = "fill-counters")]
    #[doc(hidden)]
    pub fn base_notes_read_for_tests(&self) -> u64 {
        self.base_rows.read.load(Ordering::Relaxed)
    }

    /// The rows of every file this client may read, as the files are now.
    /// Files directly in the templates folder have none. In a large vault only
    /// the files `changed` are looked at when the caller names them; the
    /// second answer is whether others may have changed since.
    pub(crate) fn base_rows(
        &self,
        changed: Option<&[String]>,
        stop: Stop,
    ) -> Result<(Rows, bool), VaultError> {
        let asked = Instant::now();
        let kept = &self.base_rows;
        let good = || {
            let known = locked(&kept.known);
            let (began, _) = known.looked?;
            (began >= asked).then(|| (known.rows.clone(), false))
        };
        let _looking = loop {
            if let Some(rows) = good() {
                return Ok(rows);
            }
            match kept.looking.try_lock() {
                Ok(looking) => break looking,
                Err(TryLockError::Poisoned(looking)) => break looking.into_inner(),
                Err(TryLockError::WouldBlock) if stop() => return Err(VaultError::Stopped),
                Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(3)),
            }
        };
        if let Some(rows) = good() {
            return Ok(rows);
        }
        let began = Instant::now();
        let (mut rows, looked) = {
            let known = locked(&kept.known);
            (known.rows.clone(), known.looked)
        };
        let named = changed
            .zip(looked)
            .filter(|(_, (_, took))| kept.is_slow(rows.len(), *took));
        let (mut new, gone) = match named {
            Some((changed, _)) => self.look_at(&rows, changed)?,
            None => self.look_for_changes(&rows, stop)?,
        };
        let took = began.elapsed();
        // Rows that are drawn together are packed together.
        new.sort_unstable_by(|a, b| {
            (!is_note(&a.path), &a.path).cmp(&(!is_note(&b.path), &b.path))
        });
        let (packed, finished) = self.pack(&new, rows.len() + new.len(), stop)?;
        let gone: Vec<&str> = gone.iter().map(String::as_str).collect();
        rows.change(&gone, packed);
        let mut known = locked(&kept.known);
        known.rows = rows.clone();
        if !finished {
            // What was read so far is not read again.
            return Err(VaultError::Stopped);
        }
        if let Some((_, (began, _))) = named {
            return Ok((rows, began.elapsed() > BELIEVED));
        }
        known.looked = Some((began, took));
        Ok((rows, false))
    }

    /// The same for some files.
    fn look_at(
        &self,
        rows: &Rows,
        paths: &[String],
    ) -> Result<(Vec<Changed>, Vec<String>), VaultError> {
        let templates = self.templates_folder();
        let (mut new, mut gone) = (Vec::new(), Vec::new());
        for path in paths {
            if path.split('/').any(|part| part.starts_with('.')) || !self.access.can_read(path) {
                continue;
            }
            let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
            let there = match self.folder(folder) {
                Ok(directory) if !is_template_file(path, &templates) => {
                    self.look_at_file(&directory, name, path)?
                }
                Ok(_) => None,
                Err(error) if error.kind() == io::ErrorKind::NotFound => None,
                Err(error) => return Err(error.into()),
            };
            let known = rows.known(path);
            match there {
                None if known.is_some() => gone.push(path.clone()),
                Some(file) if known.is_none_or(|(_, known)| known != file.mark) => {
                    new.push(file);
                }
                _ => {}
            }
        }
        Ok((new, gone))
    }

    /// None for what is no file, or gone.
    fn look_at_file(
        &self,
        directory: &cap_std::fs::Dir,
        name: &str,
        path: &str,
    ) -> Result<Option<Changed>, VaultError> {
        let found = directory
            .symlink_metadata(name)
            .and_then(|metadata| Ok((Stamp::read_with(directory, name, &metadata)?, metadata)));
        match found {
            Ok((_, metadata)) if !metadata.is_file() => Ok(None),
            Ok((stamp, metadata)) => Ok(Some(Changed {
                path: path.to_owned(),
                mark: match companion_path(name) {
                    Some(companion) => {
                        let beside = directory
                            .symlink_metadata(&companion)
                            .and_then(|found| Stamp::read_with(directory, &companion, &found));
                        // Added so that neither can stand in for the other.
                        mark(&stamp)
                            .wrapping_mul(31)
                            .wrapping_add(beside.map_or(0, |stamp| mark(&stamp)))
                            .max(1)
                    }
                    None => mark(&stamp),
                },
                stamp,
                size: metadata.len(),
                modified: millis(metadata.modified().map(|time| time.into_std())),
                created: millis(metadata.created().map(|time| time.into_std())),
            })),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    /// The files that are not as `rows` has them, and those that are gone.
    fn look_for_changes(
        &self,
        rows: &Rows,
        stop: Stop,
    ) -> Result<(Vec<Changed>, Vec<String>), VaultError> {
        let templates = self.templates_folder();
        let there: Vec<AtomicBool> = (0..rows.len()).map(|_| AtomicBool::new(false)).collect();
        let new = walk(
            &self.root,
            |folder| self.access.may_enter(folder),
            |directory, name, path| {
                if stop() {
                    return Err(VaultError::Stopped);
                }
                if is_template_file(path, &templates) || !self.access.can_read(path) {
                    return Ok(None);
                }
                let Some(file) = self.look_at_file(directory, name, path)? else {
                    return Ok(None);
                };
                if let Some((at, known)) = rows.known(path)
                    && known == file.mark
                {
                    there[at].store(true, Ordering::Relaxed);
                    return Ok(None);
                }
                Ok(Some(file))
            },
        )?;
        let gone = there.iter().enumerate();
        let gone = gone.filter(|(_, there)| !there.load(Ordering::Relaxed));
        let gone = gone.filter_map(|(at, _)| rows.path_at(at));
        let gone = gone.map(str::to_owned).collect();
        Ok((new, gone))
    }

    /// Reads and packs `files`; false when it was stopped before the last.
    fn pack(
        &self,
        files: &[Changed],
        total: usize,
        stop: Stop,
    ) -> Result<(Vec<Packer>, bool), VaultError> {
        let mut packed = Vec::new();
        let notes = files.iter().filter(|file| is_note(&file.path)).count();
        // Only once: a note may change while others are read.
        let kept = notes > FEW && self.finish_reading_until(stop)?;
        let threads = std::thread::available_parallelism()
            .map_or(1, |cores| cores.get().saturating_sub(1))
            .clamp(1, 8);
        for batch in files.chunks(threads * PIECE) {
            if stop() {
                return Ok((packed, false));
            }
            let mut records = if kept {
                self.kept_records(batch.iter().map(|file| (&*file.path, &file.stamp)))
            } else {
                Vec::new()
            };
            let pieces = batch.chunks(PIECE.min(batch.len().div_ceil(threads).max(32)));
            let parts: Vec<Result<Packer, VaultError>> = std::thread::scope(|scope| {
                let mut work: Vec<_> = pieces
                    .map(|piece| {
                        let rest = records.split_off(records.len().min(piece.len()));
                        let mut records = std::mem::replace(&mut records, rest);
                        move || {
                            records.resize_with(piece.len(), || None);
                            self.pack_piece(piece, records, total <= SMALL, stop)
                        }
                    })
                    .collect();
                let own = work.pop();
                let others: Vec<_> = work.into_iter().map(|work| scope.spawn(work)).collect();
                let own = own.map(|work| work());
                let mut parts: Vec<_> = others
                    .into_iter()
                    .map(|other| {
                        other
                            .join()
                            .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
                    })
                    .collect();
                parts.extend(own);
                parts
            });
            for part in parts {
                match part {
                    Ok(part) => packed.push(part),
                    Err(VaultError::Stopped) => return Ok((packed, false)),
                    Err(error) => return Err(error),
                }
            }
        }
        Ok((packed, true))
    }

    fn pack_piece(
        &self,
        files: &[Changed],
        records: Vec<Option<crate::note_cache::KeptRecord>>,
        keep: bool,
        stop: Stop,
    ) -> Result<Packer, VaultError> {
        let mut packer = Packer::default();
        // Files of one folder follow each other.
        let mut open: Option<(&str, cap_std::fs::Dir)> = None;
        for (file, record) in files.iter().zip(records) {
            let companion = companion_path(&file.path);
            if companion.is_none() && !is_note(&file.path) {
                packer.add(&bare(file), file.mark);
                continue;
            }
            #[cfg(feature = "fill-counters")]
            self.base_rows.read.fetch_add(1, Ordering::Relaxed);
            let known = record.and_then(|record| record.note(file.stamp));
            let note = match known {
                Some(note) => note,
                None => {
                    if stop() {
                        return Err(VaultError::Stopped);
                    }
                    let (folder, name) = file.path.rsplit_once('/').unwrap_or(("", &file.path));
                    if open.as_ref().is_none_or(|(known, _)| *known != folder) {
                        open = match self.folder(folder) {
                            Ok(found) => Some((folder, found)),
                            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
                            Err(error) => return Err(error.into()),
                        };
                    }
                    let Some((_, directory)) = &open else {
                        continue;
                    };
                    let (name, at) = match &companion {
                        Some(at) => (split_name(at), at),
                        None => (name, &file.path),
                    };
                    match self.note_facts(directory, name.as_ref(), at, keep) {
                        Ok(Some(note)) => note,
                        // Shown without them, not left out.
                        _ if companion.is_some() => {
                            packer.add(&bare(file), file.mark);
                            continue;
                        }
                        Ok(None) => continue,
                        Err(error) => return Err(error),
                    }
                }
            };
            let row = note.cached_bases_note(&file.path, file.size, file.modified, file.created);
            // A note that was changed since is read again by the next look.
            packer.add(
                &row,
                if companion.is_some() || note.stamp == file.stamp {
                    file.mark
                } else {
                    0
                },
            );
        }
        Ok(packer)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_slow_disk_does_not_make_a_small_vault_a_large_one() {
        let rows = BaseRows::default();
        let slow = Duration::from_secs(9);
        assert!(!rows.is_slow(3_000, slow));
        assert!(!rows.is_slow(1_000_000, Duration::from_millis(20)));
        assert!(rows.is_slow(1_000_000, slow));
    }
}
