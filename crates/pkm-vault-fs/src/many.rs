//! One change to many notes: a property, taking it back, the Trash.
//!
//! What a write of one note waits for is the disk, several times over. Here
//! the notes of a batch are read, planned and staged side by side, so their
//! syncs reach the disk together and share its flushes, and each folder is
//! synced once. The order for every note stays that of a single write:
//!
//! 1. it is read, and refused when it is not at the revision asked for;
//! 2. the version it has, and the new text beside it, are on the disk;
//! 3. it is compared with what was read once more and replaced by a rename.
//!
//! So a power cut leaves each note old or new, with the old one kept. A note
//! that cannot be written is told by itself and the others are saved. Between
//! two batches nothing is half done and no lock is held.
//!
//! After the rename a note is changed whatever happens. A folder that cannot
//! be synced then is told beside what Undo needs, never in its place.

use std::{
    collections::{HashMap, HashSet},
    ffi::OsStr,
    io,
    ops::Range,
    path::Path,
    sync::{
        Mutex, PoisonError,
        atomic::{AtomicUsize, Ordering},
    },
};

use cap_std::fs::{Dir, File, OpenOptions};
use pkm_core::{
    EditError, Note, Revision,
    paths::path_key,
    transaction::Patch,
    trash::{stays_inside, trash_meta_path},
};
use pkm_objects::ObjectType;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    SAVE_LOCK, Vault, VaultError,
    audit::PlannedWrite,
    crash_point,
    durable::{self, copy_of},
    load_note, replace_note,
    snapshots::SnapshotStore,
    stage_note,
    trash::{Taken, trash_meta_text},
};

/// The notes written under one lock: few enough that a save made meanwhile
/// does not wait long for them.
const BATCH: usize = 256;
/// The text a batch may hold in memory.
const BATCH_BYTES: u64 = 32 * 1024 * 1024;
/// They mostly wait for the disk, so there are more of them than cores.
const WRITERS: usize = 32;
/// A note that keeps being changed by someone else is left after this many.
const ATTEMPTS: usize = 3;

/// The properties of one note to set and to remove, as `planPropertyEdit`
/// takes them.
#[derive(Clone, Debug, Deserialize)]
pub struct PropertyChange {
    pub path: String,
    pub edit: Value,
}

/// A note as a change left it, and the patch that takes the change back.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct ChangedNote {
    pub path: String,
    pub revision: String,
    pub patch: Patch,
}

/// What was done to a file. It is done and can be undone in either case.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Written<T> {
    pub done: T,
    /// The folder could not be synced after the rename: a power cut may still
    /// take the change back.
    pub unconfirmed: bool,
}

impl<T> Written<T> {
    fn confirmed(done: T) -> Self {
        Self {
            done,
            unconfirmed: false,
        }
    }

    fn with<U>(self, done: U) -> Written<U> {
        Written {
            done,
            unconfirmed: self.unconfirmed,
        }
    }
}

/// What became of each file asked for, in that order.
pub type Each<T> = Vec<Result<Written<T>, VaultError>>;
/// The same while it is being worked out.
type Answers<T> = [Option<Result<Written<T>, VaultError>>];

type Edit = Option<(Range<usize>, String)>;
type PlanEdit<'a> = &'a (dyn Fn(usize, &Note) -> Result<Edit, VaultError> + Sync);

/// One note between reading and replacing it.
struct Planned<'a> {
    at: usize,
    path: &'a str,
    name: &'a OsStr,
    folder: &'a str,
    before: Note,
    after: Note,
    range: Range<usize>,
    replacement: String,
    time: Option<String>,
}

fn stale(actual: Revision) -> VaultError {
    EditError::StaleRevision { actual }.into()
}

fn split(path: &str) -> (&str, &str) {
    path.rsplit_once('/').unwrap_or(("", path))
}

/// Does `work` for each item, on up to `threads` threads, and keeps the order.
fn side_by_side<T: Sync, R: Send>(
    items: &[T],
    threads: usize,
    work: impl Fn(&T) -> R + Sync,
) -> Vec<R> {
    let threads = threads.min(items.len());
    if threads <= 1 {
        return items.iter().map(work).collect();
    }
    let next = AtomicUsize::new(0);
    let run = || {
        let mut done = Vec::new();
        while let Some((at, item)) = {
            let at = next.fetch_add(1, Ordering::Relaxed);
            items.get(at).map(|item| (at, item))
        } {
            done.push((at, work(item)));
        }
        done
    };
    let mut done = std::thread::scope(|scope| {
        // A device that gives no more threads does it with those it has.
        let others: Vec<_> = (1..threads)
            .map_while(|_| std::thread::Builder::new().spawn_scoped(scope, run).ok())
            .collect();
        let mut done = run();
        for other in others {
            match other.join() {
                Ok(part) => done.extend(part),
                Err(panic) => std::panic::resume_unwind(panic),
            }
        }
        done
    });
    done.sort_unstable_by_key(|(at, _)| *at);
    done.into_iter().map(|(_, answer)| answer).collect()
}

/// How many replace at once: a rename waits for the disk only on Windows.
fn movers() -> usize {
    if cfg!(windows) { WRITERS } else { planners() }
}

fn planners() -> usize {
    std::thread::available_parallelism().map_or(1, |cores| cores.get().min(8))
}

/// The folders of a batch, opened once each.
#[derive(Default)]
struct Folders(HashMap<String, Dir>);

impl Folders {
    fn get(&self, folder: &str) -> io::Result<&Dir> {
        self.0
            .get(folder)
            .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))
    }

    /// Syncs each of `folders` once, and gives those that could not be.
    fn sync<'a>(
        &self,
        folders: impl Iterator<Item = &'a str>,
        point: &'static str,
    ) -> HashMap<&'a str, io::Error> {
        let distinct: Vec<&str> = folders.collect::<HashSet<_>>().into_iter().collect();
        let synced = side_by_side(&distinct, WRITERS, |folder| {
            self.get(folder)
                .and_then(|directory| durable::sync_directory_after(directory, point))
        });
        distinct
            .into_iter()
            .zip(synced)
            .filter_map(|(folder, synced)| Some((folder, synced.err()?)))
            .collect()
    }
}

impl Vault {
    /// Sets or removes properties in many notes, each planned on the text it
    /// has now. A note changed by someone else in the meantime is planned
    /// again on the new text, never written over. `None`: nothing to change.
    pub fn change_properties(&self, changes: &[PropertyChange]) -> Each<Option<ChangedNote>> {
        let types = self
            .object_types()
            .ok()
            .and_then(|types| serde_json::to_string(&types).ok());
        let requests: Vec<String> = changes
            .iter()
            .map(|change| change.edit.to_string())
            .collect();
        let paths: Vec<&str> = changes.iter().map(|change| change.path.as_str()).collect();
        self.edit_many(&paths, ATTEMPTS, &|at, note| {
            pkm_retrieval::metadata::property_edit(note.source(), &requests[at], types.as_deref())
                .map_err(|error| crate::objects::object_error(error.code, error.message))
        })
    }

    /// Takes changes back, in the order given. A note that is no longer as
    /// the change left it is refused with its revision and stays as it is.
    pub fn undo_changes(&self, steps: &[ChangedNote]) -> Each<Option<ChangedNote>> {
        let paths: Vec<&str> = steps.iter().map(|step| step.path.as_str()).collect();
        self.edit_many(&paths, 1, &|at, note| {
            let step = &steps[at];
            let revision = step.revision.parse().map_err(|_| stale(note.revision()))?;
            Ok(note.compose_patches(revision, std::slice::from_ref(&step.patch))?)
        })
    }

    fn edit_many(
        &self,
        paths: &[&str],
        attempts: usize,
        plan: PlanEdit<'_>,
    ) -> Each<Option<ChangedNote>> {
        let mut done: Vec<Option<Result<Written<Option<ChangedNote>>, VaultError>>> =
            paths.iter().map(|path| refuse_unclear(path)).collect();
        let mut open: Vec<usize> = (0..paths.len()).filter(|at| done[*at].is_none()).collect();
        for attempt in 1..=attempts {
            for batch in self.batches(paths, &open) {
                let answers = self.edit_batch(paths, &batch, plan);
                for (at, answer) in batch.into_iter().zip(answers) {
                    done[at] = Some(answer);
                }
            }
            open.retain(|at| {
                attempt < attempts
                    && matches!(
                        done[*at],
                        Some(Err(VaultError::Edit(EditError::StaleRevision { .. })))
                    )
            });
        }
        done.into_iter()
            .map(|answer| answer.unwrap_or(Err(VaultError::InvalidBatch)))
            .collect()
    }

    /// Splits `open` into batches. A file named twice is in two of them, so
    /// the second change sees the first. The same file is the same
    /// [`path_key`]: `Note.md` and `note.md` are one on some disks.
    fn batches(&self, paths: &[&str], open: &[usize]) -> Vec<Vec<usize>> {
        let mut batches = Vec::new();
        let mut batch = Vec::new();
        let mut named = HashSet::new();
        let mut bytes = 0;
        for at in open {
            let path = paths[*at];
            let key = path_key(path);
            let size = self
                .root
                .symlink_metadata(path)
                .map_or(0, |metadata| metadata.len());
            if !batch.is_empty()
                && (batch.len() >= BATCH || bytes + size > BATCH_BYTES || named.contains(&key))
            {
                batches.push(std::mem::take(&mut batch));
                named.clear();
                bytes = 0;
            }
            batch.push(*at);
            named.insert(key);
            bytes += size;
        }
        if !batch.is_empty() {
            batches.push(batch);
        }
        batches
    }

    fn edit_batch(
        &self,
        paths: &[&str],
        batch: &[usize],
        plan: PlanEdit<'_>,
    ) -> Each<Option<ChangedNote>> {
        // The recovery store keeps a record of its own for every write.
        #[cfg(any(target_os = "linux", windows))]
        if self.recovery.is_some() {
            return batch
                .iter()
                .map(|at| self.edit_alone(paths[*at], *at, plan))
                .collect();
        }
        let mut answers: Vec<Option<Result<Written<Option<ChangedNote>>, VaultError>>> =
            batch.iter().map(|_| None).collect();
        let slot: HashMap<usize, usize> = batch
            .iter()
            .enumerate()
            .map(|(slot, at)| (*at, slot))
            .collect();
        let refused = |answers: &mut Vec<_>, at: usize, error: VaultError| {
            answers[slot[&at]] = Some(Err(error));
        };

        let locked = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))
            .and_then(|guard| {
                let journal = self
                    .batch_store
                    .as_ref()
                    .map(crate::batch::BatchStore::lock)
                    .transpose()?;
                Ok((guard, journal))
            });
        let _guards = match locked {
            Ok(guards) => guards,
            Err(error) => {
                return batch.iter().map(|_| Err(copy_of(&error).into())).collect();
            }
        };

        let mut folders = Folders::default();
        for at in batch {
            let (folder, _) = split(paths[*at]);
            if !folders.0.contains_key(folder)
                && let Ok((directory, _)) = self.note_location(Path::new(paths[*at]))
            {
                folders.0.insert(folder.to_owned(), directory);
            }
        }
        let templates = self.templates_folder();
        let kinds: Mutex<HashMap<String, Option<ObjectType>>> = Mutex::default();
        let kind_of = |name: &str| {
            let mut kinds = kinds.lock().unwrap_or_else(PoisonError::into_inner);
            match kinds.get(name) {
                Some(kind) => kind.clone(),
                None => {
                    let kind = self.type_with_dates(name);
                    kinds.insert(name.to_owned(), kind.clone());
                    kind
                }
            }
        };
        let read = side_by_side(batch, planners(), |at| {
            let path = paths[*at];
            self.check_write(Path::new(path))?;
            let (_, name) = self.note_location(Path::new(path))?;
            let (folder, _) = split(path);
            let (before, original) = load_note(folders.get(folder)?, name)?;
            let Some((range, replacement)) = plan(*at, &before)? else {
                return Ok(None);
            };
            let stamped = self.stamp_edit_as(
                path,
                before.source(),
                &range,
                &replacement,
                &templates,
                &kind_of,
            );
            let (range, replacement, time) = match stamped {
                Some(edit) => (edit.range, edit.replacement, edit.time),
                None => (range, replacement, None),
            };
            let after = before.apply_edit(before.revision(), range.clone(), &replacement)?;
            Ok::<_, VaultError>((after != before).then(|| {
                (
                    Planned {
                        at: *at,
                        path,
                        name,
                        folder,
                        before,
                        after,
                        range,
                        replacement,
                        time,
                    },
                    Mutex::new(Some(original)),
                )
            }))
        });
        let mut planned = Vec::with_capacity(read.len());
        for (at, read) in batch.iter().zip(read) {
            match read {
                Ok(Some(note)) => planned.push(note),
                Ok(None) => answers[slot[at]] = Some(Ok(Written::confirmed(None))),
                Err(error) => refused(&mut answers, *at, error),
            }
        }

        let writes: Vec<PlannedWrite<'_>> = planned
            .iter()
            .map(|(note, _)| PlannedWrite {
                kind: "edit",
                batch: None,
                path: note.path,
                new_path: None,
                base: Some(note.before.revision()),
                planned: note.after.revision(),
                start: note.range.start,
                end: note.range.end,
                inserted: note.replacement.len(),
                reason: None,
            })
            .collect();
        let written = self.audited_each(&writes, || self.replace_all(&planned, &folders));
        let mut saved = Vec::new();
        for ((note, _), written) in planned.into_iter().zip(written) {
            answers[slot[&note.at]] = Some(written.map(|written| {
                saved.push((note.path, note.time));
                written.with(Some(ChangedNote {
                    path: note.path.to_owned(),
                    revision: note.after.revision().to_string(),
                    patch: Patch {
                        start_byte: note.range.start,
                        end_byte: note.range.start + note.replacement.len(),
                        replacement: note.before.source()[note.range].to_owned(),
                    },
                }))
            }));
        }
        for (path, time) in saved {
            self.edit_sessions.saved(path, time);
        }
        answers
            .into_iter()
            .map(|answer| answer.unwrap_or(Err(VaultError::InvalidBatch)))
            .collect()
    }

    /// The version and the new text of each note reach the disk, then each
    /// note is replaced, then the folders reach the disk.
    fn replace_all(
        &self,
        planned: &[(Planned<'_>, Mutex<Option<File>>)],
        folders: &Folders,
    ) -> Each<()> {
        let store = self.snapshot_store().map(|store| &**store);
        let staged = side_by_side(planned, WRITERS, |(note, original)| {
            keep_version(store, note.path, &note.before, "edit", false)?;
            // Windows cannot rename over a file this process holds open.
            let original = original
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take()
                .ok_or(VaultError::NotRegularFile)?;
            Ok::<_, VaultError>(stage_note(
                folders.get(note.folder)?,
                &note.after,
                &original,
            )?)
        });
        let kept = sync_versions(store);
        crash_point("many_staged");
        let work: Vec<_> = planned
            .iter()
            .zip(staged)
            .map(|((note, _), staged)| (note, Mutex::new(Some(staged))))
            .collect();
        let mut replaced = side_by_side(&work, movers(), |(note, staged)| {
            let staged = staged
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take()
                .ok_or(VaultError::InvalidBatch)??;
            if let Err(error) = &kept {
                return Err(copy_of(error).into());
            }
            replace_note(
                staged,
                folders.get(note.folder)?,
                note.name,
                note.before.revision(),
            )?;
            crash_point("many_replaced");
            Ok(Written::confirmed(()))
        });
        let unsynced = folders.sync(
            work.iter()
                .zip(&replaced)
                .filter(|(_, replaced)| replaced.is_ok())
                .map(|((note, _), _)| note.folder),
            "note_directory",
        );
        for ((note, _), replaced) in work.iter().zip(&mut replaced) {
            if let Ok(replaced) = replaced {
                replaced.unconfirmed = unsynced.contains_key(note.folder);
            }
        }
        replaced
    }

    #[cfg(any(target_os = "linux", windows))]
    fn edit_alone(
        &self,
        path: &str,
        at: usize,
        plan: PlanEdit<'_>,
    ) -> Result<Written<Option<ChangedNote>>, VaultError> {
        self.check_write(Path::new(path))?;
        let before = self.read_note(path)?;
        let Some((range, replacement)) = plan(at, &before)? else {
            return Ok(Written::confirmed(None));
        };
        let after = self
            .edit_note_with_receipt(path, before.revision(), range, &replacement)?
            .note;
        let patch = difference(after.source(), before.source());
        Ok(Written::confirmed((after != before).then(|| ChangedNote {
            path: path.to_owned(),
            revision: after.revision().to_string(),
            patch,
        })))
    }

    /// Moves notes to the Trash and gives the path each has there. The text
    /// is kept as a version too, and where the note was, before it moves.
    pub fn trash_many(&self, paths: &[String]) -> Each<String> {
        let paths: Vec<&str> = paths.iter().map(String::as_str).collect();
        self.move_many(&paths, |paths, batch, answers| {
            self.trash_batch(paths, batch, answers);
        })
    }

    /// Brings files back from the Trash, each to where it was, or beside the
    /// file that is there now.
    pub fn restore_many(&self, trash_paths: &[String]) -> Each<crate::RestoreReceipt> {
        let paths: Vec<&str> = trash_paths.iter().map(String::as_str).collect();
        self.move_many(&paths, |paths, batch, answers| {
            self.restore_batch(paths, batch, answers);
        })
    }

    fn move_many<T>(
        &self,
        paths: &[&str],
        run: impl Fn(&[&str], &[usize], &mut Answers<T>),
    ) -> Each<T> {
        let mut answers: Vec<_> = paths.iter().map(|path| refuse_unclear(path)).collect();
        let open: Vec<usize> = (0..paths.len())
            .filter(|at| answers[*at].is_none())
            .collect();
        for batch in self.batches(paths, &open) {
            let guards = SAVE_LOCK
                .lock()
                .map_err(|_| io::Error::other("vault save lock is poisoned"))
                .and_then(|guard| {
                    let journal = self
                        .batch_store
                        .as_ref()
                        .map(crate::batch::BatchStore::lock)
                        .transpose()?;
                    Ok((guard, journal))
                });
            match guards {
                Ok(_guards) => run(paths, &batch, &mut answers),
                Err(error) => {
                    for at in batch {
                        answers[at] = Some(Err(copy_of(&error).into()));
                    }
                }
            }
        }
        answers
            .into_iter()
            .map(|answer| answer.unwrap_or(Err(VaultError::InvalidBatch)))
            .collect()
    }

    fn trash_batch(&self, paths: &[&str], batch: &[usize], answers: &mut Answers<String>) {
        let mut taken = Taken::default();
        let mut folders = Folders::default();
        let mut moves = Vec::new();
        for at in batch {
            match self.plan_trash(paths[*at], &mut taken, &mut folders) {
                Ok((note, trash_path)) => moves.push((*at, note, trash_path)),
                Err(error) => answers[*at] = Some(Err(error)),
            }
        }
        // A folder made here is in its parent before anything moves into it.
        let metas: Vec<String> = moves
            .iter()
            .filter_map(|(_, _, to)| trash_meta_path(to))
            .collect();
        let made = self.sync_folders_above(
            moves
                .iter()
                .map(|(_, _, to)| to.as_str())
                .chain(metas.iter().map(String::as_str)),
        );
        let writes: Vec<PlannedWrite<'_>> = moves
            .iter()
            .map(|(at, note, trash_path)| PlannedWrite {
                kind: "delete",
                batch: None,
                path: paths[*at],
                new_path: Some(trash_path),
                base: Some(note.revision()),
                planned: note.revision(),
                start: 0,
                end: 0,
                inserted: 0,
                reason: None,
            })
            .collect();
        let store = self.snapshot_store().map(|store| &**store);
        let moved = self.audited_each(&writes, || {
            let ready = side_by_side(&moves, WRITERS, |(at, note, trash_path)| {
                if let Err(error) = &made {
                    return Err(copy_of(error).into());
                }
                keep_version(store, paths[*at], note, "delete", true)?;
                keep_trash_meta(&folders, trash_path, paths[*at])?;
                Ok::<_, VaultError>(())
            });
            let kept = sync_versions(store).and_then(|()| {
                let unsynced =
                    folders.sync(metas.iter().map(|meta| split(meta).0), "move_directories");
                unsynced.into_values().next().map_or(Ok(()), Err)
            });
            crash_point("many_staged");
            let work: Vec<_> = moves.iter().zip(ready).collect();
            let mut moved = side_by_side(&work, movers(), |((at, note, trash_path), ready)| {
                let go = || {
                    if let Err(error) = &kept {
                        return Err(copy_of(error).into());
                    }
                    let (folder, name) = split(paths[*at]);
                    let (trash_folder, trash_name) = split(trash_path);
                    let from = folders.get(folder)?;
                    let (now, _) = load_note(from, OsStr::new(name))?;
                    if now.revision() != note.revision() {
                        return Err(stale(now.revision()));
                    }
                    drop(now);
                    self.bring_companion(paths[*at], trash_path)?;
                    crate::rename::rename_no_replace(
                        from,
                        OsStr::new(name),
                        folders.get(trash_folder)?,
                        OsStr::new(trash_name),
                    )
                    .inspect_err(|_| self.leave_companion(paths[*at], trash_path))?;
                    crash_point("many_replaced");
                    Ok(Written::confirmed(()))
                };
                if let Err(error) = ready {
                    return Err(again(error));
                }
                let moved = go();
                if moved.is_err() {
                    self.remove_trash_meta(trash_path);
                }
                moved
            });
            let ends = moves
                .iter()
                .map(|(at, _, to)| [split(paths[*at]).0, split(to).0])
                .collect();
            sync_moved(&folders, ends, &mut moved, "delete_directory");
            for ((at, _, trash_path), moved) in moves.iter().zip(&moved) {
                if moved.as_ref().is_ok_and(|moved| !moved.unconfirmed) {
                    self.settle_companion(paths[*at], trash_path);
                }
            }
            moved
        });
        let gone: Vec<&str> = moves
            .iter()
            .zip(&moved)
            .filter(|(_, moved)| moved.is_ok())
            .map(|((at, _, _), _)| paths[*at])
            .collect();
        self.unpin_gone(&gone);
        for ((at, _, trash_path), moved) in moves.into_iter().zip(moved) {
            answers[at] = Some(moved.map(|moved| moved.with(trash_path)));
        }
    }

    fn plan_trash(
        &self,
        path: &str,
        taken: &mut Taken,
        folders: &mut Folders,
    ) -> Result<(Note, String), VaultError> {
        // It would leave a recovery record without the note it is about.
        #[cfg(any(target_os = "linux", windows))]
        if self.recovery.is_some() {
            return Err(VaultError::MoveUnavailable);
        }
        self.check_write(Path::new(path))?;
        let (directory, name) = self.movable_location(Path::new(path))?;
        let (note, _) = load_note(&directory, name)?;
        folders
            .0
            .entry(split(path).0.to_owned())
            .or_insert(directory);
        // A name whose sidecar is there is not free: a sync may bring the
        // sidecar before the file it tells about.
        let trash_path = pkm_core::trash::free_trash_path(path, |candidate| {
            taken.contains(self, candidate)
                || trash_meta_path(candidate).is_some_and(|meta| taken.contains(self, &meta))
                || pkm_core::companion::companion_path(candidate)
                    .is_some_and(|companion| taken.contains(self, &companion))
        });
        for file in [Some(trash_path.clone()), trash_meta_path(&trash_path)]
            .iter()
            .flatten()
        {
            let (folder, _) = split(file);
            if !folders.0.contains_key(folder) {
                let (directory, _) = self.open_parent(file, true)?;
                folders.0.insert(folder.to_owned(), directory);
            }
        }
        taken.hold(self, &trash_path);
        Ok((note, trash_path))
    }

    /// Syncs the folders above those the files go to: some may be new.
    fn sync_folders_above<'a>(&self, paths: impl Iterator<Item = &'a str>) -> io::Result<()> {
        let mut above = HashSet::new();
        for path in paths {
            let mut folder = split(path).0;
            while !folder.is_empty() {
                folder = split(folder).0;
                if !above.insert(folder) {
                    break;
                }
            }
        }
        for folder in above {
            let directory = if folder.is_empty() {
                self.root.try_clone()?
            } else {
                self.root.open_dir(folder)?
            };
            durable::sync_directory_after(&directory, "created_folder")?;
        }
        Ok(())
    }

    fn restore_batch(
        &self,
        paths: &[&str],
        batch: &[usize],
        answers: &mut Answers<crate::RestoreReceipt>,
    ) {
        let mut taken = Taken::default();
        let mut folders = Folders::default();
        let mut moves = Vec::new();
        for at in batch {
            match self.plan_restore(paths[*at], &mut taken, &mut folders) {
                Ok((receipt, revision)) => moves.push((*at, receipt, revision)),
                Err(error) => answers[*at] = Some(Err(error)),
            }
        }
        let made =
            self.sync_folders_above(moves.iter().map(|(_, receipt, _)| receipt.path.as_str()));
        let writes: Vec<PlannedWrite<'_>> = moves
            .iter()
            .map(|(at, receipt, revision)| PlannedWrite {
                kind: "restore",
                batch: None,
                path: paths[*at],
                new_path: Some(&receipt.path),
                base: None,
                planned: *revision,
                start: 0,
                end: 0,
                inserted: 0,
                reason: Some("restore from trash"),
            })
            .collect();
        let moved = self.audited_each(&writes, || {
            let mut moved = side_by_side(&moves, movers(), |(at, receipt, _)| {
                if let Err(error) = &made {
                    return Err(copy_of(error).into());
                }
                let (from, from_name) = split(paths[*at]);
                let (to, to_name) = split(&receipt.path);
                self.bring_companion(paths[*at], &receipt.path)?;
                crate::rename::rename_no_replace(
                    folders.get(from)?,
                    OsStr::new(from_name),
                    folders.get(to)?,
                    OsStr::new(to_name),
                )
                .inspect_err(|_| self.leave_companion(paths[*at], &receipt.path))?;
                crash_point("many_replaced");
                Ok::<_, VaultError>(Written::confirmed(()))
            });
            let ends = moves
                .iter()
                .map(|(at, receipt, _)| [split(paths[*at]).0, split(&receipt.path).0])
                .collect();
            sync_moved(&folders, ends, &mut moved, "move_directories");
            moved
        });
        for ((at, receipt, _), moved) in moves.into_iter().zip(moved) {
            // Only once the move is on the disk: it says where the file was.
            if moved.as_ref().is_ok_and(|moved| !moved.unconfirmed) {
                self.settle_companion(paths[at], &receipt.path);
                self.remove_trash_meta(paths[at]);
            }
            answers[at] = Some(moved.map(|moved| moved.with(receipt)));
        }
    }

    fn plan_restore(
        &self,
        trash_path: &str,
        taken: &mut Taken,
        folders: &mut Folders,
    ) -> Result<(crate::RestoreReceipt, Revision), VaultError> {
        if !pkm_core::trash::is_trash_path(trash_path) {
            return Err(VaultError::InvalidTrashPath);
        }
        let original = self
            .trash_original(trash_path)
            .ok_or(VaultError::InvalidTrashPath)?;
        self.check_write(Path::new(&original))?;
        let (from, name) = self.open_parent(trash_path, false)?;
        let revision = Revision::of(&crate::trash::read_in(&from, &name)?);
        folders
            .0
            .entry(split(trash_path).0.to_owned())
            .or_insert(from);
        let path = pkm_core::trash::free_restore_target(&original, |candidate| {
            taken.contains(self, candidate)
        });
        let (folder, _) = split(&path);
        if !folders.0.contains_key(folder) {
            let (directory, _) = self.open_parent(&path, true)?;
            folders.0.insert(folder.to_owned(), directory);
        }
        taken.hold(self, &path);
        Ok((
            crate::RestoreReceipt {
                taken: path != original,
                path,
                original_path: original,
            },
            revision,
        ))
    }
}

/// `Folder//Note.md` or `Folder/./Note.md` opens a file under a second name,
/// so two changes of it would not be seen as such.
fn refuse_unclear<T>(path: &str) -> Option<Result<T, VaultError>> {
    (!stays_inside(path)).then_some(Err(VaultError::InvalidNotePath))
}

/// Syncs the folders at both ends of every move that was made.
fn sync_moved(folders: &Folders, ends: Vec<[&str; 2]>, moved: &mut Each<()>, point: &'static str) {
    let made = ends
        .iter()
        .zip(moved.iter())
        .filter(|(_, moved)| moved.is_ok())
        .flat_map(|(ends, _)| *ends);
    let unsynced = folders.sync(made, point);
    for (ends, moved) in ends.iter().zip(moved) {
        if let Ok(moved) = moved {
            moved.unconfirmed = ends.iter().any(|end| unsynced.contains_key(end));
        }
    }
}

/// Where the file was, on the disk before it moves: its name in the Trash
/// does not always tell. A sidecar that is already there tells about another
/// file, and stays as it is.
fn keep_trash_meta(folders: &Folders, trash_path: &str, original: &str) -> io::Result<()> {
    use std::io::Write;
    let Some(meta_path) = trash_meta_path(trash_path) else {
        return Ok(());
    };
    let (folder, name) = split(&meta_path);
    let folder = folders.get(folder)?;
    let text = trash_meta_text(original)?;
    let mut file = folder.open_with(name, OpenOptions::new().write(true).create_new(true))?;
    let kept = file
        .write_all(text.as_bytes())
        .and_then(|()| durable::sync_file(&file, "staged_file"));
    drop(file);
    if kept.is_err() {
        let _ = folder.remove_file(name);
    }
    kept
}

/// Keeps the text a note has before it is replaced or moved. Unlike with a
/// single save this is a condition: nobody looks at each of many notes.
fn keep_version(
    store: Option<&SnapshotStore>,
    path: &str,
    note: &Note,
    kind: &str,
    deleted: bool,
) -> io::Result<()> {
    let Some(store) = store else {
        return Ok(());
    };
    let now = jiff::Timestamp::now();
    store
        .record(
            path,
            note.source().as_bytes(),
            kind,
            now.as_millisecond(),
            &now.to_string(),
            deleted,
        )
        .map(|_| ())
}

fn sync_versions(store: Option<&SnapshotStore>) -> io::Result<()> {
    store.map_or(Ok(()), SnapshotStore::sync_folders)
}

/// The patch that makes `to` of `from`.
#[cfg(any(target_os = "linux", windows))]
fn difference(from: &str, to: &str) -> Patch {
    let start = from
        .char_indices()
        .zip(to.chars())
        .find(|((_, left), right)| left != right)
        .map_or(from.len().min(to.len()), |((at, _), _)| at);
    let end: usize = from[start..]
        .chars()
        .rev()
        .zip(to[start..].chars().rev())
        .take_while(|(left, right)| left == right)
        .map(|(same, _)| same.len_utf8())
        .sum();
    Patch {
        start_byte: start,
        end_byte: from.len() - end,
        replacement: to[start..to.len() - end].to_owned(),
    }
}

fn again(error: &VaultError) -> VaultError {
    match error {
        VaultError::Io(error) => copy_of(error).into(),
        other => io::Error::other(other.to_string()).into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_names_of_one_file_are_never_in_one_batch() {
        let root = tempfile::tempdir().unwrap();
        let vault = Vault::open(root.path()).unwrap();
        let batches = |paths: &[&str]| {
            let all: Vec<usize> = (0..paths.len()).collect();
            vault.batches(paths, &all)
        };
        assert_eq!(batches(&["A/Note.md", "B/Note.md"]), [[0, 1]]);
        for (one, other) in [
            ("Note.md", "note.md"),
            ("Žluť/Note.md", "žluť/NOTE.md"),
            ("Caf\u{e9}.md", "Cafe\u{301}.md"),
        ] {
            assert_eq!(
                batches(&[one, "Between.md", other]),
                [vec![0, 1], vec![2]],
                "{one} {other}"
            );
        }
    }
}
