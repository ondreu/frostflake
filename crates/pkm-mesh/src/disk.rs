//! Keeping a vault folder and a device's view in step: edits made on disk
//! (by the app, an external editor, or a file manager) become writes in the
//! mesh, and the mesh's view is written to disk. All disk changes go through
//! [`Disk`], which the shared core implements with revision-checked writes,
//! so a file that changes on disk meanwhile is never overwritten.
//!
//! [`Applied`] remembers, per path identity, the disk path and revision the
//! mesh last agreed with. A file whose revision differs is an edit made on
//! disk; a remembered file that is gone was deleted on disk. A crash between
//! a disk change and saving [`Applied`] is harmless: the next scan takes the
//! file back in as an edit, and writing what the view already shows records
//! nothing.

use std::collections::BTreeMap;

use pkm_core::paths::path_key;

use crate::{Device, Hash, VersionId};

/// A vault folder, as the shared core exposes it for sync.
pub trait Disk {
    type Error: std::fmt::Debug;
    /// Every synced file and its revision (equal revisions, equal bytes).
    fn list(&self) -> Result<Vec<(String, String)>, Self::Error>;
    fn read(&self, path: &str) -> Result<Vec<u8>, Self::Error>;
    /// Writes `bytes` if the file still has revision `expected` (`None`:
    /// the file must not exist).
    fn write(&self, path: &str, bytes: &[u8], expected: Option<&str>) -> Result<(), Self::Error>;
    fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), Self::Error>;
    fn delete(&self, path: &str, expected: &str) -> Result<(), Self::Error>;
    /// The revision `list` reports for these bytes.
    fn revision(&self, bytes: &[u8]) -> String;
}

/// What the disk held when the mesh last agreed with it: per path
/// identity, the path as spelled on disk, its revision, and the versions
/// its bytes show (the base of an edit made on disk).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Applied(BTreeMap<String, Known>);

#[derive(Clone, Debug, PartialEq, Eq)]
struct Known {
    path: String,
    revision: String,
    shows: Vec<VersionId>,
}

/// What one [`reconcile`] did.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Report {
    /// Disk changes taken into the mesh, by path.
    pub taken: Vec<String>,
    /// View changes written to disk, by path.
    pub written: Vec<String>,
    /// Files on disk that another file with the same identity shadows
    /// (`Plan.md` next to `plan.md` on Linux): left alone, shown to the
    /// user to rename.
    pub shadowed: Vec<String>,
}

/// Why a reconcile stopped. Everything done before is kept in [`Applied`].
#[derive(Debug)]
pub enum ReconcileError<E> {
    Disk(E),
    /// Saving the device failed, so nothing was written to the folder.
    Save(String),
}

impl Applied {
    /// Serialized for saving next to the device's records (replace the
    /// file atomically).
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::new();
        for known in self.0.values() {
            for text in [&known.path, &known.revision] {
                out.extend((text.len() as u32).to_be_bytes());
                out.extend(text.as_bytes());
            }
            out.extend((known.shows.len() as u32).to_be_bytes());
            for id in &known.shows {
                out.extend(id.0);
            }
        }
        out
    }

    /// `None` for damaged bytes; start from an empty map then, and every
    /// file is taken back in as an edit (bytes equal to the view record
    /// nothing).
    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let mut map = BTreeMap::new();
        let mut rest = bytes;
        let mut take = |count: usize| -> Option<&[u8]> {
            let (head, tail) = (rest.get(..count)?, rest.get(count..)?);
            rest = tail;
            Some(head)
        };
        while let Some(length) = take(4) {
            let length = u32::from_be_bytes(length.try_into().ok()?) as usize;
            let path = String::from_utf8(take(length)?.to_vec()).ok()?;
            let length = u32::from_be_bytes(take(4)?.try_into().ok()?) as usize;
            let revision = String::from_utf8(take(length)?.to_vec()).ok()?;
            let count = u32::from_be_bytes(take(4)?.try_into().ok()?) as usize;
            let mut shows = Vec::new();
            for _ in 0..count {
                shows.push(Hash(take(32)?.try_into().ok()?));
            }
            map.insert(
                path_key(&path),
                Known {
                    path,
                    revision,
                    shows,
                },
            );
        }
        Some(Self(map))
    }
}

/// The folder of `path` respelled to match folders already on disk:
/// `notes/b.md` becomes `Notes/b.md` when `Notes/a.md` exists, because
/// Windows and Android hold one folder for both spellings.
fn on_disk_folders(path: &str, folders: &BTreeMap<String, String>) -> String {
    let parts: Vec<&str> = path.split('/').collect();
    let mut out = Vec::with_capacity(parts.len());
    for (index, part) in parts.iter().enumerate() {
        if index + 1 == parts.len() {
            out.push((*part).to_owned());
            break;
        }
        let prefix: String = parts[..=index].join("/");
        match folders.get(&path_key(&prefix)) {
            Some(spelled) => {
                let name = spelled.rsplit('/').next().unwrap_or(spelled);
                out.push(name.to_owned());
            }
            None => out.push((*part).to_owned()),
        }
    }
    out.join("/")
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// One pass: take disk changes into the mesh, save the device (`save`
/// receives the new device bytes and must make them durable), then write
/// the view to disk.
pub fn reconcile<D: Disk>(
    device: &mut Device,
    applied: &mut Applied,
    disk: &D,
    save: &mut dyn FnMut(&[u8]) -> Result<(), String>,
) -> Result<Report, ReconcileError<D::Error>> {
    let mut report = Report::default();
    // 1. Disk changes become writes on top of what the disk showed.
    let mut groups: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
    for (path, revision) in disk.list().map_err(ReconcileError::Disk)? {
        groups
            .entry(path_key(&path))
            .or_default()
            .push((path, revision));
    }
    let mut on_disk: BTreeMap<String, (String, String)> = BTreeMap::new();
    for (key, mut files) in groups {
        // Of several files with one identity, the one the mesh knows is
        // synced (else the first by name); the others are left alone.
        files.sort();
        let known = applied.0.get(&key).map(|known| known.path.clone());
        let chosen = files
            .iter()
            .position(|(path, _)| Some(path) == known.as_ref())
            .unwrap_or(0);
        let file = files.remove(chosen);
        report
            .shadowed
            .extend(files.into_iter().map(|(path, _)| path));
        on_disk.insert(key, file);
    }
    // What each file on disk shows once its changes are taken: kept if a
    // later disk change is refused.
    let mut scanned = Applied::default();
    for (key, (path, revision)) in &on_disk {
        let base = match applied.0.get(key) {
            Some(known) if known.path == *path && known.revision == *revision => {
                scanned.0.insert(key.clone(), known.clone());
                continue;
            }
            Some(known) => known.shows.clone(),
            None => Vec::new(),
        };
        let bytes = disk.read(path).map_err(ReconcileError::Disk)?;
        if disk.revision(&bytes) != *revision {
            // Changed again while being read; the next pass takes it.
            if let Some(known) = applied.0.get(key) {
                scanned.0.insert(key.clone(), known.clone());
            }
            continue;
        }
        let shows = match device.replica.write_based(path, Some(bytes), &base) {
            Some(id) => vec![id],
            None => device.replica.shows(path),
        };
        scanned.0.insert(
            key.clone(),
            Known {
                path: path.clone(),
                revision: revision.clone(),
                shows,
            },
        );
        report.taken.push(path.clone());
    }
    for (key, known) in &applied.0 {
        if !on_disk.contains_key(key) {
            device.replica.write_based(&known.path, None, &known.shows);
            report.taken.push(known.path.clone());
        }
    }
    *applied = scanned;
    // What the disk holds now, as far as the mesh is concerned.
    let mut current: BTreeMap<String, (String, String)> = on_disk;
    // 2. Nothing reaches the disk before the mesh holds it durably.
    let bytes = device.sync();
    if !bytes.is_empty() {
        save(&bytes).map_err(ReconcileError::Save)?;
    }
    // 3. The view is written to disk. A path whose bytes are not all here is
    // left as it is, and what it held stays the base of the next edit there:
    // the view would show one side only, or nothing.
    let waiting = device.replica.waiting();
    let view = device.replica.view();
    let mut folders: BTreeMap<String, String> = BTreeMap::new();
    for (path, _) in current.values() {
        let parts: Vec<&str> = path.split('/').collect();
        for end in 1..parts.len() {
            let prefix = parts[..end].join("/");
            folders.entry(path_key(&prefix)).or_insert(prefix);
        }
    }
    let wanted: BTreeMap<String, (&String, &Vec<u8>)> = view
        .iter()
        .map(|(path, bytes)| (path_key(path), (path, bytes)))
        .filter(|(key, _)| !waiting.contains(key))
        .collect();
    let mut next = Applied::default();
    for key in &waiting {
        current.remove(key);
        if let Some(known) = applied.0.get(key) {
            next.0.insert(key.clone(), known.clone());
        }
    }
    for (key, (path, bytes)) in &wanted {
        let revision = disk.revision(bytes);
        let shows = device.replica.shows(path);
        let target = match current.remove(key) {
            None => {
                let target = on_disk_folders(path, &folders);
                disk.write(&target, bytes, None)
                    .map_err(|error| stop(applied, &next, error))?;
                report.written.push(target.clone());
                target
            }
            Some((mut at, at_revision)) => {
                // A rename by case, keeping the folder as spelled on disk;
                // never onto a file the user keeps apart (shadowed).
                let renamed = match at.rfind('/') {
                    Some(slash) => format!("{}/{}", &at[..slash], file_name(path)),
                    None => file_name(path).to_owned(),
                };
                if file_name(&at) != file_name(path) && !report.shadowed.contains(&renamed) {
                    disk.rename(&at, &renamed, &at_revision)
                        .map_err(|error| stop(applied, &next, error))?;
                    report.written.push(renamed.clone());
                    at = renamed;
                }
                if at_revision != revision {
                    disk.write(&at, bytes, Some(&at_revision))
                        .map_err(|error| stop(applied, &next, error))?;
                    report.written.push(at.clone());
                }
                at
            }
        };
        next.0.insert(
            key.clone(),
            Known {
                path: target,
                revision,
                shows,
            },
        );
    }
    for (_, (path, revision)) in current {
        disk.delete(&path, &revision)
            .map_err(|error| stop(applied, &next, error))?;
        report.written.push(path);
    }
    *applied = next;
    Ok(report)
}

/// On a refused disk change, the files written this pass replace what the
/// scan recorded for them; the rest keep what the scan recorded.
fn stop<E>(applied: &mut Applied, done: &Applied, error: E) -> ReconcileError<E> {
    for (key, known) in &done.0 {
        applied.0.insert(key.clone(), known.clone());
    }
    ReconcileError::Disk(error)
}
