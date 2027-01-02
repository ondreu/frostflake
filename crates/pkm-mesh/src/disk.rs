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

use std::collections::{BTreeMap, BTreeSet};

use pkm_core::paths::path_key;

use crate::{Device, Hash, VersionId};

/// Files that stay on the device although the folder's rules let them sync:
/// where the user's AI requests go. Every member of a group gets every synced
/// file, and some may be other people. The user's own devices tell each other
/// apart from the vault ([`crate::private`]).
pub fn stays_here(path: &str) -> bool {
    let key = path_key(path);
    key.strip_prefix(".frostflake/connections")
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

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
    /// Those of `paths` that `list` leaves out although a file may be there,
    /// because the folder's rules keep them out of sync. Being left out is
    /// no deletion, and nothing is written there.
    fn kept_apart<'a>(&self, paths: &[&'a str]) -> Vec<&'a str> {
        let _ = paths;
        Vec::new()
    }
    /// Those of the mesh's files that are kept apart, where a rule may look
    /// into one that is not in the folder yet.
    fn kept_apart_of(&self, view: &View) -> Vec<String> {
        let paths: Vec<&str> = view.keys().map(String::as_str).collect();
        let apart = self.kept_apart(&paths);
        apart.into_iter().map(str::to_owned).collect()
    }
    /// Whether the user wants any file of the mesh off this device.
    fn hides_any(&self) -> bool {
        false
    }
    /// Those of the mesh's files that are not wanted on this device. They
    /// leave the folder, and the other devices keep them.
    fn hidden(&self, view: &View) -> Vec<String> {
        let _ = view;
        Vec::new()
    }
    /// Takes one of them out of the folder, if it still has this revision.
    fn hide(&self, path: &str, expected: &str) -> Result<(), Self::Error> {
        self.delete(path, expected)
    }
}

/// Every file as the mesh shows it, by its path.
pub type View = BTreeMap<String, Vec<u8>>;

/// The same folder where nobody may wait on the thread (a browser's storage
/// answers later). See [`Disk`] for what each call promises.
#[allow(async_fn_in_trait)]
pub trait AsyncDisk {
    type Error: std::fmt::Debug;
    async fn list(&self) -> Result<Vec<(String, String)>, Self::Error>;
    async fn read(&self, path: &str) -> Result<Vec<u8>, Self::Error>;
    async fn write(
        &self,
        path: &str,
        bytes: &[u8],
        expected: Option<&str>,
    ) -> Result<(), Self::Error>;
    async fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), Self::Error>;
    async fn delete(&self, path: &str, expected: &str) -> Result<(), Self::Error>;
    fn revision(&self, bytes: &[u8]) -> String;
    async fn kept_apart<'a>(&self, paths: &[&'a str]) -> Result<Vec<&'a str>, Self::Error>;
    async fn kept_apart_of(&self, view: &View) -> Result<Vec<String>, Self::Error>;
    async fn hides_any(&self) -> Result<bool, Self::Error>;
    async fn hidden(&self, view: &View) -> Result<Vec<String>, Self::Error>;
    async fn hide(&self, path: &str, expected: &str) -> Result<(), Self::Error>;
}

/// A folder that answers at once, in the form the shared code is written
/// against.
pub struct Direct<'a, D>(pub &'a D);

impl<D: Disk> AsyncDisk for Direct<'_, D> {
    type Error = D::Error;
    async fn list(&self) -> Result<Vec<(String, String)>, D::Error> {
        self.0.list()
    }
    async fn read(&self, path: &str) -> Result<Vec<u8>, D::Error> {
        self.0.read(path)
    }
    async fn write(
        &self,
        path: &str,
        bytes: &[u8],
        expected: Option<&str>,
    ) -> Result<(), D::Error> {
        self.0.write(path, bytes, expected)
    }
    async fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), D::Error> {
        self.0.rename(from, to, expected)
    }
    async fn delete(&self, path: &str, expected: &str) -> Result<(), D::Error> {
        self.0.delete(path, expected)
    }
    fn revision(&self, bytes: &[u8]) -> String {
        self.0.revision(bytes)
    }
    async fn kept_apart<'a>(&self, paths: &[&'a str]) -> Result<Vec<&'a str>, D::Error> {
        Ok(self.0.kept_apart(paths))
    }
    async fn kept_apart_of(&self, view: &View) -> Result<Vec<String>, D::Error> {
        Ok(self.0.kept_apart_of(view))
    }
    async fn hides_any(&self) -> Result<bool, D::Error> {
        Ok(self.0.hides_any())
    }
    async fn hidden(&self, view: &View) -> Result<Vec<String>, D::Error> {
        Ok(self.0.hidden(view))
    }
    async fn hide(&self, path: &str, expected: &str) -> Result<(), D::Error> {
        self.0.hide(path, expected)
    }
}

/// What the disk held when the mesh last agreed with it: per path
/// identity, the path as spelled on disk, its revision, and the versions
/// its bytes show (the base of an edit made on disk).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Applied(BTreeMap<String, Known>, Met);

/// The sessions with other devices since the start, counted as they begin.
/// What only this device holds stays in the folder until one that began later
/// has ended well.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Met {
    begun: u64,
    /// The latest one that ended well.
    ended: u64,
}

/// One session, from [`Applied::meets`].
#[derive(Clone, Copy, Debug)]
pub struct Meeting(u64);

#[derive(Clone, Debug, PartialEq, Eq)]
struct Known {
    path: String,
    revision: String,
    shows: Vec<VersionId>,
    /// It did not sync here at the last pass, so whether the file is still
    /// there is not known: gone once it syncs again, it was not deleted for
    /// the others.
    apart: bool,
    /// The sessions begun when it was set apart to leave this device; not
    /// kept over a restart.
    since: Option<u64>,
}

impl Known {
    /// It was taken out of the folder because it is not wanted here. A file
    /// that appears there is another one, and no edit of it.
    fn is_out(&self) -> bool {
        self.apart && self.revision.is_empty()
    }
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
            out.push(u8::from(known.apart));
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
            let apart = take(1)?[0] == 1;
            map.insert(
                path_key(&path),
                Known {
                    path,
                    revision,
                    shows,
                    apart,
                    since: None,
                },
            );
        }
        Some(Self(map, Met::default()))
    }

    /// A session with another device of the group begins, with what the mesh
    /// holds now.
    pub fn meets(&mut self) -> Meeting {
        self.1.begun += 1;
        Meeting(self.1.begun)
    }

    /// It ended well: the other device has all that this one had then.
    pub fn met(&mut self, Meeting(session): Meeting) {
        self.1.ended = self.1.ended.max(session);
    }
}

impl Applied {
    /// A browser makes a new file empty and fills it afterwards. One the mesh
    /// was writing when the tab closed or the space ran out may still be
    /// empty: not an edit, which would empty the note on every device, but a
    /// file for the next reconcile to finish. Call it before the first
    /// reconcile and before the one after a failed one. `listed` is what the
    /// folder holds now, `empty` the revision of no bytes.
    pub fn finish_begun(&mut self, device: &Device, listed: &[(String, String)], empty: &str) {
        let begun: Vec<(String, &String)> = listed
            .iter()
            .filter(|(_, revision)| revision == empty)
            .map(|(path, _)| (path_key(path), path))
            .filter(|(key, _)| !self.0.contains_key(key))
            .collect();
        if begun.is_empty() {
            return;
        }
        let view = device.replica.view();
        let filled: BTreeSet<String> = view
            .iter()
            .filter(|(_, bytes)| !bytes.is_empty())
            .map(|(path, _)| path_key(path))
            .collect();
        for (key, path) in begun {
            if filled.contains(&key) {
                let known = Known {
                    path: path.clone(),
                    revision: empty.to_owned(),
                    shows: device.replica.shows(path),
                    apart: false,
                    since: None,
                };
                self.0.insert(key, known);
            }
        }
    }

    /// Every file the mesh last agreed with, as spelled on disk.
    pub fn paths(&self) -> Vec<&str> {
        self.0.values().map(|known| known.path.as_str()).collect()
    }

    /// Every file that syncs, as it was on disk when the mesh last agreed with
    /// it: its path, its revision, and the versions it shows.
    pub fn shown(&self) -> impl Iterator<Item = (&str, &str, &[VersionId])> {
        self.0.values().filter(|known| !known.apart).map(|known| {
            let shows = known.shows.as_slice();
            (known.path.as_str(), known.revision.as_str(), shows)
        })
    }
}

/// How long the storage may take until what was written survives a power
/// cut, in seconds.
const SETTLE: u64 = 60;

/// For a folder whose writes may be lost after they returned, as a browser's
/// can: it gives no way to wait until a file is on the disk, but keeps
/// [`Applied`] safely. After a power cut a file can then be missing, empty,
/// or as it was before, and would pass for an edit or a deletion made here,
/// which every other device would follow. This remembers the files that
/// changed within the last minute; [`Unsettled::heal`] puts them right before
/// the first reconcile after a start.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Unsettled(BTreeMap<String, Recent>);

#[derive(Clone, Debug, PartialEq, Eq)]
struct Recent {
    at: u64,
    /// When the pass that last changed it began, in milliseconds. A file
    /// written before that is not newer than what the pass took or wrote.
    since: u64,
    /// The revisions replaced here, by the mesh or by the user, oldest first.
    before: Vec<String>,
    /// What the file showed before all of them.
    base: Vec<VersionId>,
}

impl Unsettled {
    /// Notes what one reconcile changed, `before` and `after` it. It began at
    /// `since`, in milliseconds; `now` is in seconds.
    pub fn note(&mut self, before: &Applied, after: &Applied, since: u64, now: u64) {
        for (key, known) in &after.0 {
            let old = before.0.get(key);
            if old.is_some_and(|old| old.revision == known.revision) {
                continue;
            }
            let recent = self.0.entry(key.clone()).or_insert(Recent {
                at: now,
                since,
                before: Vec::new(),
                base: old.map(|old| old.shows.clone()).unwrap_or_default(),
            });
            (recent.at, recent.since) = (now, since);
            if let Some(old) = old {
                recent.before.push(old.revision.clone());
            }
        }
    }

    /// Forgets what has been on the disk long enough; true when that was
    /// anything, so the caller saves the rest.
    pub fn settle(&mut self, now: u64) -> bool {
        let held = self.0.len();
        self.0
            .retain(|_, recent| recent.at.saturating_add(SETTLE) > now);
        self.0.len() < held
    }

    /// Makes the next reconcile write a file again that lost its last write,
    /// given what the folder holds now. `empty` is the revision of no bytes.
    ///
    /// `written` says when a file was last written, in milliseconds. It tells
    /// a write that was lost from the user's undo of it, which leaves the same
    /// bytes. `None` is for a storage that loses no write: what it holds is
    /// what the user wants.
    pub fn heal(
        &self,
        device: &Device,
        applied: &mut Applied,
        listed: &[(String, String)],
        written: &dyn Fn(&str) -> Option<u64>,
        empty: &str,
    ) {
        let on_disk: BTreeMap<String, &(String, String)> = listed
            .iter()
            .map(|file| (path_key(&file.0), file))
            .collect();
        for (key, recent) in &self.0 {
            let Some(known) = applied.0.get_mut(key) else {
                continue;
            };
            match on_disk.get(key) {
                None => {
                    applied.0.remove(key);
                }
                Some((path, revision)) if *path == known.path && *revision != known.revision => {
                    let lost = written(path).is_some_and(|at| at < recent.since);
                    if revision == empty || lost && recent.before.contains(revision) {
                        known.revision.clone_from(revision);
                    } else if lost {
                        // Older, but no pass saw it: one of several quick
                        // saves, or another file that was moved here. Beside
                        // what was taken since, not on top of it.
                        known.shows.clone_from(&recent.base);
                    }
                }
                Some(_) => {}
            }
        }
        applied.finish_begun(device, listed, empty);
    }

    /// One line per file, for saving next to [`Applied`].
    pub fn to_text(&self) -> String {
        self.0
            .iter()
            .map(|(key, recent)| {
                let base: Vec<String> = recent.base.iter().map(Hash::hex).collect();
                let (before, base) = (recent.before.join(","), base.join(","));
                format!("{} {} {before} {base} {key}\n", recent.at, recent.since)
            })
            .collect()
    }

    /// Reads what `to_text` wrote; a line that does not parse is skipped.
    pub fn from_text(text: &str) -> Self {
        Self(
            text.lines()
                .filter_map(|line| {
                    let mut fields = line.splitn(5, ' ');
                    let at = fields.next()?.parse().ok()?;
                    let since = fields.next()?.parse().ok()?;
                    let list = |text: &str| -> Vec<String> {
                        let all = text.split(',').filter(|one| !one.is_empty());
                        all.map(str::to_owned).collect()
                    };
                    let before = list(fields.next()?);
                    let base = list(fields.next()?);
                    let base: Option<Vec<_>> = base.iter().map(|id| Hash::from_hex(id)).collect();
                    let recent = Recent {
                        at,
                        since,
                        before,
                        base: base.unwrap_or_default(),
                    };
                    Some((fields.next()?.to_owned(), recent))
                })
                .collect(),
        )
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
/// the view to disk. A device that was removed leaves the folder alone.
pub fn reconcile<D: Disk>(
    device: &mut Device,
    applied: &mut Applied,
    disk: &D,
    save: &mut dyn FnMut(&[u8]) -> Result<(), String>,
) -> Result<Report, ReconcileError<D::Error>> {
    pkm_pairing::at_once(reconcile_async(
        device,
        applied,
        &Direct(disk),
        &mut async |bytes: &[u8]| save(bytes),
    ))
}

/// [`reconcile`] for a folder and a save that cannot block. Whoever runs it
/// lets it finish: dropped half way, `applied` misses what was written.
pub async fn reconcile_async<D: AsyncDisk>(
    device: &mut Device,
    applied: &mut Applied,
    disk: &D,
    save: &mut impl AsyncFnMut(&[u8]) -> Result<(), String>,
) -> Result<Report, ReconcileError<D::Error>> {
    let mut report = Report::default();
    // The others drop what a removed device writes, and so does its own view:
    // written to disk, that view would undo the user's work here. The folder
    // is the user's alone from now on. One that has not heard yet that it was
    // let in is no member either, but it is not named, and syncs its folder.
    let me = device.member_key();
    if device.roster.named().contains_key(&me) && !device.roster.is_member(&me) {
        let bytes = device.sync();
        if !bytes.is_empty() {
            save(&bytes).await.map_err(ReconcileError::Save)?;
        }
        return Ok(report);
    }
    // Asked before and after listing: the rules may change in between, and
    // whatever either of them keeps apart was not deleted.
    let mut apart: BTreeSet<String> = BTreeSet::new();
    let known = applied.paths();
    let before = disk.kept_apart(&known).await;
    apart.extend(
        before
            .map_err(ReconcileError::Disk)?
            .into_iter()
            .map(path_key),
    );
    apart.extend(
        known
            .iter()
            .filter(|path| stays_here(path))
            .map(|path| path_key(path)),
    );
    // 1. Disk changes become writes on top of what the disk showed.
    let mut groups: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
    let listed = disk.list().await.map_err(ReconcileError::Disk)?;
    let after = disk.kept_apart(&known).await;
    apart.extend(
        after
            .map_err(ReconcileError::Disk)?
            .into_iter()
            .map(path_key),
    );
    // What is not wanted on this device and is not in the folder left it: that
    // is no deletion, also when the pass that took it out was cut off.
    let hides = disk.hides_any().await.map_err(ReconcileError::Disk)?;
    let mut out: BTreeSet<String> = BTreeSet::new();
    let mut unwanted: BTreeSet<String> = BTreeSet::new();
    if hides {
        let view = device.replica.view();
        let hidden = disk.hidden(&view).await.map_err(ReconcileError::Disk)?;
        let there: BTreeSet<String> = listed.iter().map(|(path, _)| path_key(path)).collect();
        unwanted.extend(hidden.iter().map(|path| path_key(path)));
        let gone = unwanted.iter().filter(|key| !there.contains(*key));
        // One that is kept here for what is in it is there all the same.
        out.extend(gone.filter(|key| !apart.contains(*key)).cloned());
        apart.extend(out.iter().cloned());
    }
    for (path, revision) in listed {
        if stays_here(&path) {
            continue;
        }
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
    let before = std::mem::take(&mut applied.0);
    let mut scanned = Applied(BTreeMap::new(), applied.1);
    applied.0.clone_from(&before);
    // By their bytes: the files gone from where they were, and the new ones.
    let mut gone: BTreeMap<&str, Vec<&Known>> = BTreeMap::new();
    for (key, known) in &applied.0 {
        if !known.apart && !apart.contains(key) && !on_disk.contains_key(key) {
            gone.entry(&known.revision).or_default().push(known);
        }
    }
    let mut new: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for (key, (path, revision)) in &on_disk {
        if !applied.0.contains_key(key) {
            new.entry(revision).or_default().push(path);
        }
    }
    for (key, (path, revision)) in &on_disk {
        let base = match applied.0.get(key) {
            Some(known) if known.path == *path && known.revision == *revision => {
                let known = Known {
                    apart: false,
                    ..known.clone()
                };
                scanned.0.insert(key.clone(), known);
                continue;
            }
            Some(known) if !known.is_out() => known.shows.clone(),
            // Wanted again and begun here, but not filled before the tab
            // closed (see `finish_begun`): the rest of this pass does that.
            Some(known)
                if !unwanted.contains(key)
                    && *revision == disk.revision(&[])
                    && !device.replica.shows(path).is_empty() =>
            {
                let known = Known {
                    path: path.clone(),
                    revision: revision.clone(),
                    shows: device.replica.shows(path),
                    apart: false,
                    ..known.clone()
                };
                scanned.0.insert(key.clone(), known);
                continue;
            }
            Some(_) => Vec::new(),
            None => {
                let gone = gone.get(revision.as_str()).map_or(&[][..], Vec::as_slice);
                let mut from = match new.get(revision.as_str()) {
                    Some(new) if !gone.is_empty() => moved_from(gone, new, path),
                    _ => Vec::new(),
                };
                // The text goes along, an earlier deletion there does not.
                from.retain(|id| {
                    let version = device.replica.versions.get(id);
                    version.is_some_and(crate::Version::has_content)
                });
                from
            }
        };
        let bytes = disk.read(path).await.map_err(ReconcileError::Disk)?;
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
                apart: false,
                since: None,
            },
        );
        report.taken.push(path.clone());
    }
    for (key, known) in &applied.0 {
        if on_disk.contains_key(key) {
            continue;
        }
        if apart.contains(key) {
            // What it last agreed with stays the base for when it syncs again.
            let mut known = Known {
                apart: true,
                ..known.clone()
            };
            // Out of the folder, also when nothing noted that it went.
            if out.contains(key) {
                known.revision.clear();
            }
            scanned.0.insert(key.clone(), known);
            continue;
        }
        if known.apart {
            continue;
        }
        device.replica.write_based(&known.path, None, &known.shows);
        report.taken.push(known.path.clone());
    }
    *applied = scanned;
    // What the disk holds now, as far as the mesh is concerned.
    let mut current: BTreeMap<String, (String, String)> = on_disk;
    // 2. Nothing reaches the disk before the mesh holds it durably.
    let bytes = device.sync();
    if !bytes.is_empty() {
        save(&bytes).await.map_err(ReconcileError::Save)?;
    }
    // 3. The view is written to disk. A path whose bytes are not all here is
    // left as it is, and what it held stays the base of the next edit there:
    // the view would show one side only, or nothing.
    // So is one that does not sync here.
    let mut waiting = device.replica.waiting();
    let view = device.replica.view();
    let shown: Vec<&str> = view.keys().map(String::as_str).collect();
    // One that is not wanted here goes when all of it is in the mesh.
    let mut leaving: BTreeMap<String, String> = BTreeMap::new();
    if hides {
        let hidden = disk.hidden(&view).await.map_err(ReconcileError::Disk)?;
        for path in hidden {
            let key = path_key(&path);
            if !waiting.contains(&key) {
                leaving.insert(key, path);
            }
        }
    }
    let more = disk.kept_apart_of(&view).await;
    waiting.extend(
        more.map_err(ReconcileError::Disk)?
            .iter()
            .map(|path| path_key(path)),
    );
    waiting.extend(
        shown
            .iter()
            .filter(|path| stays_here(path))
            .map(|path| path_key(path)),
    );
    waiting.extend(apart);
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
        .filter(|(key, _)| !waiting.contains(key) && !leaving.contains_key(key))
        .collect();
    let mut next = Applied(BTreeMap::new(), applied.1);
    leaving.retain(|key, _| !waiting.contains(key));
    let from_others = from_others(device, applied, &leaving);
    for (key, path) in &leaving {
        let Some(known) = applied.0.get(key) else {
            continue;
        };
        let mut known = Known {
            apart: true,
            ..known.clone()
        };
        if let Some((at, revision)) = current.remove(key) {
            let was = before.get(key);
            let set_apart = was.filter(|was| was.apart && was.revision == revision);
            known.since = set_apart
                .and_then(|was| was.since)
                .or(Some(applied.1.begun));
            // First it is set apart, and that is saved with what the folder
            // agrees with; only the next pass takes it out. However that pass
            // ends, the file being gone is then no deletion. And what only
            // this device had waits until another one has it too.
            let elsewhere =
                from_others.contains(key) || known.since.is_some_and(|at| at < applied.1.ended);
            if set_apart.is_some() && elsewhere && device.replica.pending_conflict(path).is_none() {
                // Set apart whatever becomes of it: a folder that could not be
                // settled afterwards may have lost the file all the same.
                next.0.insert(key.clone(), known.clone());
                disk.hide(&at, &revision)
                    .await
                    .map_err(|error| stop(applied, &next, error))?;
                report.written.push(at);
                known.revision.clear();
            }
        }
        next.0.insert(key.clone(), known);
    }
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
                    .await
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
                        .await
                        .map_err(|error| stop(applied, &next, error))?;
                    report.written.push(renamed.clone());
                    at = renamed;
                }
                if at_revision != revision {
                    disk.write(&at, bytes, Some(&at_revision))
                        .await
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
                apart: false,
                since: None,
            },
        );
    }
    for (_, (path, revision)) in current {
        disk.delete(&path, &revision)
            .await
            .map_err(|error| stop(applied, &next, error))?;
        report.written.push(path);
    }
    *applied = next;
    Ok(report)
}

/// Of the files that leave this device, those whose every version came from
/// another one: it has them.
fn from_others(
    device: &Device,
    applied: &Applied,
    leaving: &BTreeMap<String, String>,
) -> BTreeSet<String> {
    let shows = |key: &String| applied.0.get(key).map(|known| &known.shows);
    let ids: Vec<VersionId> = leaving
        .keys()
        .filter_map(shows)
        .flatten()
        .copied()
        .collect();
    if ids.is_empty() {
        return BTreeSet::new();
    }
    let me = &device.replica.author().device;
    let entries = device.replica.entries_for_versions(&ids);
    let others: BTreeSet<VersionId> = entries
        .iter()
        .filter(|entry| entry.author.device != *me)
        .map(|entry| entry.version.id())
        .collect();
    let keys = leaving.keys().filter(|key| {
        shows(key).is_some_and(|ids| !ids.is_empty() && ids.iter().all(|id| others.contains(id)))
    });
    keys.cloned().collect()
}

/// What a file that is new on disk goes on from: the versions of the one file
/// that is gone from another path and had the same bytes. Of several, the one
/// with the same name (a folder was moved). When that does not say it, it is a
/// new file: a second copy at worst, never one file taken for another.
fn moved_from(gone: &[&Known], new: &[&str], path: &str) -> Vec<VersionId> {
    if let ([gone], [_]) = (gone, new) {
        return gone.shows.clone();
    }
    let name = |path: &str| path_key(path.rsplit('/').next().unwrap_or(path));
    let this = name(path);
    let mut from = gone.iter().filter(|known| name(&known.path) == this);
    match (from.next(), from.next()) {
        (Some(known), None) if new.iter().filter(|new| name(new) == this).count() == 1 => {
            known.shows.clone()
        }
        _ => Vec::new(),
    }
}

/// On a refused disk change, the files written this pass replace what the
/// scan recorded for them; the rest keep what the scan recorded.
fn stop<E>(applied: &mut Applied, done: &Applied, error: E) -> ReconcileError<E> {
    for (key, known) in &done.0 {
        applied.0.insert(key.clone(), known.clone());
    }
    ReconcileError::Disk(error)
}
