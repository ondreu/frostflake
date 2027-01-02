//! Whole-file operations for the sync client: list every file with its
//! revision (the SHA-256 of its bytes), and read, replace, create, rename,
//! or delete one against the revision the client saw. Notes and
//! attachments (images, PDFs, any other file) alike; a UTF-8 note is
//! replaced through the note edit path. They go through the same scopes,
//! save lock, audit, and durable writes as every other write; the audit
//! `kind` names the operation and the reason is `sync`.

use std::{
    ffi::OsStr,
    io::{self, Read, Write},
    path::{Component, Path},
};

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::{Dir, File, OpenOptions};
use pkm_core::paths::path_key;
use pkm_core::{EditError, Revision};
use pkm_sync::excludes::{
    DEVICE_PATH, DeviceSettings, MAX_SETTINGS_BYTES, SETTINGS_PATH, SyncRules, SyncSettings,
    decided_by, syncable, text_from,
};

use crate::{
    SAVE_LOCK, Vault, VaultError, audit, batch, durable, rename::rename_no_replace,
    staging::StagedFile,
};

pub(crate) const REASON: Option<&str> = Some("sync");

/// What identifies a file's bytes without reading them: its size and
/// modification time, and on Unix its inode and change time, on Windows its
/// file ID and NTFS change time, which no ordinary tool can set back.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct Stamp {
    len: u64,
    modified: Option<std::time::SystemTime>,
    #[cfg(unix)]
    inode: u64,
    #[cfg(unix)]
    changed: (i64, i64),
    #[cfg(windows)]
    identity: Option<(crate::windows::FileId, i64)>,
}

impl Stamp {
    /// Matches no file, so the next scan reads it.
    pub(crate) const NEVER: Self = Self {
        len: u64::MAX,
        modified: None,
        #[cfg(unix)]
        inode: u64::MAX,
        #[cfg(unix)]
        changed: (i64::MIN, i64::MIN),
        #[cfg(windows)]
        identity: None,
    };

    /// The stamp of the file `name` in `directory`, without following a
    /// link. Windows metadata from a path has no change time, so there the
    /// file is opened (as `symlink_metadata` does there anyway).
    pub(crate) fn read(directory: &Dir, name: &str) -> io::Result<Self> {
        #[cfg(windows)]
        {
            let file = directory.open_with(
                name,
                OpenOptions::new().read(true).follow(FollowSymlinks::No),
            )?;
            Self::of_file(&file)
        }
        #[cfg(not(windows))]
        {
            Ok(Self::of(&directory.symlink_metadata(name)?))
        }
    }

    /// [`Stamp::read`] for a file whose metadata was just read.
    pub(crate) fn read_with(
        directory: &Dir,
        name: &str,
        metadata: &cap_std::fs::Metadata,
    ) -> io::Result<Self> {
        #[cfg(windows)]
        {
            let _ = metadata;
            Self::read(directory, name)
        }
        #[cfg(not(windows))]
        {
            let _ = (directory, name);
            Ok(Self::of(metadata))
        }
    }

    /// The stamp of an open file.
    pub(crate) fn of_file(file: &File) -> io::Result<Self> {
        #[cfg(windows)]
        {
            let mut stamp = Self::of(&file.metadata()?);
            stamp.identity = Some(crate::windows::identity(file)?);
            Ok(stamp)
        }
        #[cfg(not(windows))]
        {
            Ok(Self::of(&file.metadata()?))
        }
    }

    /// How many bytes [`Stamp::to_bytes`] gives.
    pub(crate) const BYTES: usize = 56;

    /// The stamp as an index on this device keeps it.
    pub(crate) fn to_bytes(self) -> [u8; Self::BYTES] {
        let mut bytes = [0; Self::BYTES];
        bytes[..8].copy_from_slice(&self.len.to_le_bytes());
        // A time before 1970 is negative; none is one no clock shows.
        let modified = self.modified.map_or(i128::MIN, |time| {
            match time.duration_since(std::time::UNIX_EPOCH) {
                Ok(since) => since.as_nanos() as i128,
                Err(before) => -(before.duration().as_nanos() as i128),
            }
        });
        bytes[8..24].copy_from_slice(&modified.to_le_bytes());
        #[cfg(unix)]
        {
            bytes[24..32].copy_from_slice(&self.inode.to_le_bytes());
            bytes[32..40].copy_from_slice(&self.changed.0.to_le_bytes());
            bytes[40..48].copy_from_slice(&self.changed.1.to_le_bytes());
        }
        #[cfg(windows)]
        if let Some((file, changed)) = self.identity {
            bytes[24..32].copy_from_slice(&file.volume.to_le_bytes());
            bytes[32..48].copy_from_slice(&file.id);
            bytes[48..].copy_from_slice(&changed.to_le_bytes());
        }
        bytes
    }

    /// The stamp [`Stamp::to_bytes`] was given; None for other bytes.
    #[cfg(feature = "disk-index")]
    pub(crate) fn from_bytes(bytes: &[u8; Self::BYTES]) -> Option<Self> {
        use std::time::{Duration, UNIX_EPOCH};
        let number = |at: usize| Some(u64::from_le_bytes(bytes[at..at + 8].try_into().ok()?));
        let nanos = i128::from_le_bytes(bytes[8..24].try_into().ok()?);
        let time = |nanos: u128| {
            let seconds = u64::try_from(nanos / 1_000_000_000).ok()?;
            Some(Duration::new(seconds, (nanos % 1_000_000_000) as u32))
        };
        let modified = match nanos {
            i128::MIN => None,
            0.. => Some(UNIX_EPOCH.checked_add(time(nanos as u128)?)?),
            _ => Some(UNIX_EPOCH.checked_sub(time(nanos.unsigned_abs())?)?),
        };
        Some(Self {
            len: number(0)?,
            modified,
            #[cfg(unix)]
            inode: number(24)?,
            #[cfg(unix)]
            changed: (number(32)? as i64, number(40)? as i64),
            #[cfg(windows)]
            identity: (bytes[24..] != [0; 32]).then_some((
                crate::windows::FileId {
                    volume: number(24)?,
                    id: bytes[32..48].try_into().ok()?,
                },
                number(48)? as i64,
            )),
        })
    }

    /// Whether a later change is sure to give the file another stamp: its
    /// filesystem keeps when a file was changed, and that was long enough
    /// before `now`, when it was read, for the clock to have moved on. An
    /// index that outlives the app must not trust the others.
    #[cfg(feature = "disk-index")]
    pub(crate) fn is_settled(&self, now: std::time::SystemTime) -> bool {
        use std::time::{Duration, SystemTime, UNIX_EPOCH};
        /// A kernel's clock moves every 10 ms at most.
        const TICK: Duration = Duration::from_millis(50);
        /// FAT and exFAT have no time of a change, only the time a program may
        /// set, in steps of 2 seconds or 10 ms. A copy put back there can look
        /// the same as what it replaced.
        const STEP: u32 = 10_000_000;
        let past = |changed: SystemTime, nanos: u32| {
            !nanos.is_multiple_of(STEP) && now.duration_since(changed).is_ok_and(|age| age > TICK)
        };
        #[cfg(unix)]
        {
            let (Ok(seconds), Ok(nanos)) =
                (u64::try_from(self.changed.0), u32::try_from(self.changed.1))
            else {
                return false;
            };
            past(UNIX_EPOCH + Duration::new(seconds, nanos), nanos)
        }
        #[cfg(windows)]
        {
            /// From 1601, where Windows counts from, to 1970.
            const TO_1970: Duration = Duration::from_secs(11_644_473_600);
            let Some(since) = self
                .identity
                .and_then(|(_, changed)| u64::try_from(changed).ok())
                .map(|ticks| Duration::new(ticks / 10_000_000, (ticks % 10_000_000) as u32 * 100))
                .and_then(|since| since.checked_sub(TO_1970))
            else {
                return false;
            };
            past(UNIX_EPOCH + since, since.subsec_nanos())
        }
        #[cfg(not(any(unix, windows)))]
        {
            let _ = past;
            false
        }
    }

    /// Milliseconds since the Unix epoch of the file's last modification,
    /// when the filesystem reports one.
    pub(crate) fn modified_ms(&self) -> Option<u64> {
        self.modified
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64)
    }

    /// Milliseconds since the Unix epoch of the file's creation
    /// (birth) time, when the filesystem reports one. On Unix the
    /// change time (ctime) is the closest available stamp and is used
    /// only when no birth time exists; callers treat a missing stamp as
    /// "unknown", never as the epoch.
    pub(crate) fn created_ms(&self) -> Option<u64> {
        #[cfg(unix)]
        {
            let (sec, nsec) = self.changed;
            if sec > 0 {
                return Some((sec as u64) * 1000 + (nsec.max(0) as u64) / 1_000_000);
            }
            None
        }
        #[cfg(not(unix))]
        {
            None
        }
    }

    fn of(metadata: &cap_std::fs::Metadata) -> Self {
        #[cfg(unix)]
        use cap_std::fs::MetadataExt;
        Self {
            len: metadata.len(),
            modified: metadata.modified().ok().map(|time| time.into_std()),
            #[cfg(unix)]
            inode: metadata.ino(),
            #[cfg(unix)]
            changed: (metadata.ctime(), metadata.ctime_nsec()),
            #[cfg(windows)]
            identity: None,
        }
    }
}

/// The files a sync scan found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SyncListing {
    /// Files within the size limit, with their revisions, sorted by path.
    pub files: Vec<(String, Revision)>,
    /// Files over the size limit, never read, with their sizes, sorted.
    pub oversized: Vec<(String, u64)>,
    /// Files kept on this device, where a rule about what is in a note is set.
    pub left_out: Vec<String>,
}

/// The text that decides for a file of the mesh where a pattern looks inside.
fn text_of<'a>(
    view: &'a std::collections::BTreeMap<String, Vec<u8>>,
    path: &str,
) -> Option<std::borrow::Cow<'a, str>> {
    let bytes = view.get(&decided_by(path)?)?;
    Some(text_from(bytes))
}

/// Revisions from the last scan, so a scan reads only files whose stamp
/// changed. Shared by every handle of a vault.
#[derive(Default)]
pub(crate) struct HashCache(
    std::sync::Mutex<std::collections::HashMap<String, (Stamp, Revision)>>,
    std::sync::Mutex<Insides>,
);

/// What the patterns that look into a note said, so that a note is read for
/// them only when it changed.
#[derive(Default)]
struct Insides {
    /// The patterns this is the answer of.
    rules: String,
    /// By path: the stamp of the text that decides, and whether the file is
    /// kept here.
    known: std::collections::HashMap<String, (Option<Stamp>, bool)>,
    /// The files the last scan left out for what is in them, by their key.
    left_out: std::collections::BTreeSet<String>,
}

/// One scan's shared state, so the walk stays a small function.
struct WalkState<'a> {
    previous: &'a std::collections::HashMap<String, (Stamp, Revision)>,
    seen: &'a mut std::collections::HashMap<String, (Stamp, Revision)>,
    limit: u64,
    oversized: &'a mut Vec<(String, u64)>,
    rules: &'a SyncRules,
    /// Kept here for what is in them.
    left_out: &'a mut Vec<String>,
}

impl Vault {
    /// This vault's one sync rule, read from `.frostflake/sync.json`, with
    /// what is not wanted on this device.
    fn sync_rules(&self) -> SyncRules {
        let read = |path| {
            let bytes = self.read_vault_file(path, MAX_SETTINGS_BYTES);
            bytes.ok().flatten()
        };
        SyncRules::new(SyncSettings::parse(read(SETTINGS_PATH).as_deref()))
            .on_device(DeviceSettings::parse(read(DEVICE_PATH).as_deref()))
    }

    fn insides(&self) -> std::sync::MutexGuard<'_, Insides> {
        let insides = self.sync_hashes.1.lock();
        insides.unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Whether the file `path` in `directory` is kept here, for its path or
    /// for what is in it.
    fn kept_here(&self, directory: &Dir, path: &str, rules: &SyncRules) -> bool {
        let decides = rules.looks_inside().then(|| decided_by(path)).flatten();
        let Some(decides) = decides else {
            return rules.excluded(path);
        };
        let name = decides.rsplit('/').next().unwrap_or(&decides);
        let stamp = Stamp::read(directory, name).ok();
        let asked = format!("{:?}", rules.settings());
        {
            let mut insides = self.insides();
            if insides.rules != asked {
                insides.rules.clone_from(&asked);
                insides.known.clear();
            }
            if let Some((was, kept)) = insides.known.get(path)
                && *was == stamp
                && stamp != Some(Stamp::NEVER)
            {
                return *kept;
            }
        }
        let text = match stamp.as_ref() {
            None => None,
            Some(_) => match load_bytes(directory, OsStr::new(name)) {
                Ok((bytes, _)) => Some(bytes),
                // What it says is not known: it stays until it can be read.
                Err(_) => return true,
            },
        };
        let text = text.as_deref().map(text_from);
        let kept = rules.excluded_with(path, text.as_deref());
        // Changed while it was read: looked at again the next time.
        let settled = Stamp::read(directory, name).ok() == stamp;
        let mut insides = self.insides();
        if settled && insides.rules == asked {
            insides.known.insert(path.to_owned(), (stamp, kept));
        }
        kept
    }

    /// The mesh's files that are not for this folder: as [`Self::sync_kept_apart`],
    /// and one that is not here yet goes by the text it comes with.
    pub fn sync_kept_apart_of(
        &self,
        view: &std::collections::BTreeMap<String, Vec<u8>>,
    ) -> Vec<String> {
        let rules = self.sync_rules();
        let paths: Vec<&str> = view.keys().map(String::as_str).collect();
        if !rules.looks_inside() {
            let apart = self.sync_kept_apart(&paths);
            return apart.into_iter().map(str::to_owned).collect();
        }
        let (here, coming): (Vec<&str>, Vec<&str>) = paths
            .into_iter()
            .partition(|path| self.file_location(path).is_ok_and(|(d, n)| d.exists(n)));
        let mut apart: Vec<String> = self
            .sync_kept_apart(&here)
            .into_iter()
            .map(str::to_owned)
            .collect();
        apart.extend(
            coming
                .into_iter()
                .filter(|path| {
                    !syncable(path, &SyncRules::default()) && rules.excluded(path)
                        || !self.access.can_read(path)
                        || rules.excluded_with(path, text_of(view, path).as_deref())
                })
                .map(str::to_owned),
        );
        apart
    }

    /// Whether these bytes of an earlier version of a note may go to another
    /// device: one written while a rule kept the note here may not.
    pub fn sync_may_tell(&self, path: &str, bytes: &[u8]) -> bool {
        let rules = self.sync_rules();
        !rules.looks_inside()
            || decided_by(path).as_deref() != Some(path)
            || !rules.excluded_with(path, Some(&text_from(bytes)))
    }

    /// Whether the sync between devices took files out of this folder that are
    /// not all back yet; an error when that cannot be told.
    pub fn sync_took_away(&self) -> Result<bool, String> {
        let device = self.read_config(DEVICE_PATH);
        let device = device.map_err(|error| format!("{DEVICE_PATH}: {error}"))?;
        DeviceSettings::took_away(device.as_ref().map(String::as_bytes))
    }

    /// Notes in [`DEVICE_PATH`] that files are taken out, or that all are back
    /// and none is hidden any more.
    pub fn sync_mark_away(&self, away: bool) -> Result<(), VaultError> {
        let device = self.read_config(DEVICE_PATH)?;
        let bytes = device.as_ref().map(String::as_bytes);
        if DeviceSettings::took_away(bytes) == Ok(away) {
            return Ok(());
        }
        let marked = DeviceSettings::marked(bytes, away).ok_or(VaultError::NotText)?;
        self.write_config(DEVICE_PATH, bytes.map(Revision::of), &marked)
    }

    /// Whether anything is to stay off this device.
    pub fn sync_hides_any(&self) -> bool {
        self.sync_rules().hides_any()
    }

    /// Those of the mesh's files that are not wanted on this device.
    pub fn sync_hidden(&self, view: &std::collections::BTreeMap<String, Vec<u8>>) -> Vec<String> {
        let rules = self.sync_rules();
        if !rules.hides_any() {
            return Vec::new();
        }
        view.keys()
            .filter(|path| rules.hidden(path, text_of(view, path).as_deref()))
            .cloned()
            .collect()
    }

    /// Takes a file that is not wanted on this device out of the folder while
    /// its revision is still `expected`. It is no deletion: nothing is listed
    /// as recently deleted, and the other devices keep the file. Folders that
    /// are not wanted as a whole go when they are empty.
    pub fn sync_hide(&self, path: &str, expected: Revision) -> Result<(), VaultError> {
        self.sync_mark_away(true)?;
        self.remove_synced(path, expected, Some("kept off this device"), false)?;
        let hashes = self.sync_hashes.0.lock();
        let mut hashes = hashes.unwrap_or_else(std::sync::PoisonError::into_inner);
        hashes.remove(path);
        drop(hashes);
        let rules = self.sync_rules();
        let mut folder = path;
        while let Some((above, _)) = folder.rsplit_once('/') {
            folder = above;
            if !rules.hides_folder(folder) {
                break;
            }
            let Ok((directory, name)) = self.file_location(folder) else {
                break;
            };
            // Refused while anything is in it.
            if directory.remove_dir(name).is_err() {
                break;
            }
        }
        Ok(())
    }

    /// Every file the client may read, with its revision, sorted by path.
    /// The shared exclude rule decides which paths sync; symbolic links are
    /// left out. Files whose size and times match the last scan are not read
    /// again.
    pub fn sync_list(&self) -> Result<Vec<(String, Revision)>, VaultError> {
        Ok(self.sync_scan(None)?.files)
    }

    /// Those of `paths` that [`Vault::sync_list`] leaves out whether or not a
    /// file is there: excluded by the rule, or not for this client to read.
    pub fn sync_kept_apart<'a>(&self, paths: &[&'a str]) -> Vec<&'a str> {
        let rules = self.sync_rules();
        let inside = rules.looks_inside();
        let left_out = if inside {
            self.insides().left_out.clone()
        } else {
            std::collections::BTreeSet::new()
        };
        let apart = |path: &&&str| {
            if !self.access.can_read(path) {
                return true;
            }
            if !inside {
                return !syncable(path, &rules);
            }
            // What the last scan left out was not deleted, whatever the note
            // says by now.
            if left_out.contains(&path_key(path)) {
                return true;
            }
            match self.file_location(path) {
                Ok((directory, name)) if directory.exists(name) => {
                    self.kept_here(&directory, path, &rules)
                }
                // It cannot be asked: the path alone tells.
                _ => !syncable(path, &rules),
            }
        };
        paths.iter().filter(apart).copied().collect()
    }

    /// Like [`Vault::sync_list`], but files larger than `max_len` bytes are
    /// never read: they are listed apart, with their sizes.
    pub fn sync_scan(&self, max_len: Option<u64>) -> Result<SyncListing, VaultError> {
        let previous = std::mem::take(
            &mut *self
                .sync_hashes
                .0
                .lock()
                .map_err(|_| io::Error::other("sync hash cache is poisoned"))?,
        );
        let mut seen = std::collections::HashMap::new();
        let mut oversized = Vec::new();
        let limit = max_len.unwrap_or(u64::MAX);
        let rules = self.sync_rules();
        let mut left_out = Vec::new();
        {
            let mut walk = WalkState {
                previous: &previous,
                seen: &mut seen,
                limit,
                oversized: &mut oversized,
                rules: &rules,
                left_out: &mut left_out,
            };
            self.sync_walk(&self.root, "", &mut walk)?;
        }
        self.insides().left_out = left_out.iter().map(|path| path_key(path)).collect();
        // A path the previous scan knew but this one did not was deleted
        // outside the app. Its last retained bytes become a tombstone, which
        // is what Recently deleted restores. App deletes already wrote one.
        for path in previous.keys() {
            // One that only stopped syncing is still there.
            let there = |(directory, name): (Dir, &OsStr)| directory.exists(name);
            if seen.contains_key(path) || self.file_location(path).is_ok_and(there) {
                continue;
            }
            let Some(last) = self.note_snapshots(path).into_iter().next() else {
                continue;
            };
            if last.deleted {
                continue;
            }
            if let Ok(bytes) = self.read_note_snapshot(&last) {
                self.snapshot_external_change(path, &bytes, true);
            }
        }
        oversized.sort();
        let mut found: Vec<(String, Revision)> = seen
            .iter()
            .map(|(path, (_, revision))| (path.clone(), *revision))
            .collect();
        found.sort_by(|a, b| a.0.cmp(&b.0));
        *self
            .sync_hashes
            .0
            .lock()
            .map_err(|_| io::Error::other("sync hash cache is poisoned"))? = seen;
        Ok(SyncListing {
            files: found,
            oversized,
            left_out,
        })
    }

    fn sync_walk(
        &self,
        directory: &Dir,
        prefix: &str,
        walk: &mut WalkState<'_>,
    ) -> Result<(), VaultError> {
        for entry in directory.entries()? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            let path = if prefix.is_empty() {
                name.to_owned()
            } else {
                format!("{prefix}/{name}")
            };
            let kind = entry.file_type()?;
            if kind.is_dir() {
                if walk.rules.excluded_folder(&path) {
                    continue;
                }
                if self.access.may_enter(&path) {
                    self.sync_walk(&entry.open_dir()?, &path, walk)?;
                }
            } else if kind.is_file() && self.access.can_read(&path) {
                if self.kept_here(directory, &path, walk.rules) {
                    if walk.rules.looks_inside() {
                        walk.left_out.push(path);
                    }
                    continue;
                }
                let stamp = Stamp::read(directory, name)?;
                if stamp.len > walk.limit {
                    walk.oversized.push((path, stamp.len));
                    continue;
                }
                let revision = match walk.previous.get(&path) {
                    Some((known, revision)) if *known == stamp => *revision,
                    _ => {
                        let (bytes, file) = load_bytes(directory, OsStr::new(name))?;
                        // Written since it was asked: these are the bytes
                        // that would go out.
                        if walk.rules.looks_inside()
                            && decided_by(&path).as_deref() == Some(path.as_str())
                            && walk.rules.excluded_with(&path, Some(&text_from(&bytes)))
                        {
                            walk.left_out.push(path);
                            continue;
                        }
                        // A changed stamp means someone outside the app wrote
                        // these bytes; keep them so the note still has a
                        // timeline even though no app write touched it.
                        if path.ends_with(".md") {
                            self.snapshot_external_change(&path, &bytes, false);
                        }
                        let revision = Revision::of(&bytes);
                        // A file that changed while it was read is read
                        // again next time: its revision is not kept.
                        let after = Stamp::of_file(&file)?;
                        let kept = if after == stamp { stamp } else { Stamp::NEVER };
                        walk.seen.insert(path, (kept, revision));
                        continue;
                    }
                };
                walk.seen.insert(path, (stamp, revision));
            }
        }
        Ok(())
    }

    /// A file's bytes, for the sync client.
    pub fn sync_read(&self, path: &str) -> Result<Vec<u8>, VaultError> {
        self.check_read(Path::new(path))?;
        self.valid_sync_path(path)?;
        let (directory, name) = self.file_location(path)?;
        Ok(load_bytes(&directory, name)?.0)
    }

    /// Replaces a file's bytes if its revision is still `expected`, or
    /// creates it when `expected` is `None` and nothing is at the path.
    pub fn sync_write(
        &self,
        path: &str,
        bytes: &[u8],
        expected: Option<Revision>,
    ) -> Result<(), VaultError> {
        let Some(expected) = expected else {
            return self.sync_create(path, bytes);
        };
        // Sync applies a remote write; the bytes it replaces belong in the
        // private timeline before the note edit path runs. The identical
        // second hook in `edit_note_as_given` dedupes, so this row keeps
        // its `sync` kind.
        if let Ok(old) = self.sync_read(path) {
            self.snapshot_before_save(path, &old, bytes, "sync");
        }
        let is_note = Path::new(path)
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("md"));
        if is_note && let Ok(text) = std::str::from_utf8(bytes) {
            match self.read_note(path) {
                Ok(current) => {
                    if current.revision() != expected {
                        return Err(EditError::StaleRevision {
                            actual: current.revision(),
                        }
                        .into());
                    }
                    return self
                        .edit_note_as_given(
                            path,
                            expected,
                            0..current.source().len(),
                            text,
                            REASON,
                            crate::Replaced::Typing,
                        )
                        .map(|_| ());
                }
                // In a hidden folder it is no note to the app, but it syncs:
                // a note one device moved to `.trash` while another edited it.
                Err(VaultError::InvalidNotePath) => {}
                // A note that is not UTF-8 yet is replaced as a file.
                Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::InvalidData => {}
                Err(error) => return Err(error),
            }
        }
        self.sync_replace(path, bytes, expected)
    }

    /// Replaces any file: staged next to it, synced, checked against the
    /// revision again, renamed over it, and the directory synced.
    fn sync_replace(&self, path: &str, bytes: &[u8], expected: Revision) -> Result<(), VaultError> {
        self.check_write(Path::new(path))?;
        self.valid_sync_path(path)?;
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        // A save in another process that keeps this vault's journal waits, too.
        let _journal = self
            .batch_store
            .as_ref()
            .map(batch::BatchStore::lock)
            .transpose()?;
        self.audited(
            audit::PlannedWrite {
                kind: "edit",
                batch: None,
                path,
                new_path: None,
                base: Some(expected),
                planned: Revision::of(bytes),
                start: 0,
                end: 0,
                inserted: bytes.len(),
                reason: REASON,
            },
            || {
                let (directory, name) = self.file_location(path)?;
                let check = |directory: &Dir| -> Result<File, VaultError> {
                    let (current, file) = load_bytes(directory, name)?;
                    let actual = Revision::of(&current);
                    if actual != expected {
                        return Err(EditError::StaleRevision { actual }.into());
                    }
                    Ok(file)
                };
                let original = check(&directory)?;
                let (old, _) = load_bytes(&directory, name)?;
                self.snapshot_before_save(path, &old, bytes, "sync");
                let mut staged = StagedFile::new(&directory)?;
                staged.write_all(bytes)?;
                staged
                    .as_file()
                    .set_permissions(original.metadata()?.permissions())?;
                // Windows cannot rename over a file this process holds open.
                drop(original);
                durable::sync_file(staged.as_file(), "staged_file")?;
                check(&directory)?;
                staged.replace(name)?;
                durable::sync_directory_after(&directory, "note_directory")?;
                Ok(())
            },
            |_| None,
        )
    }

    fn sync_create(&self, path: &str, bytes: &[u8]) -> Result<(), VaultError> {
        self.check_write(Path::new(path))?;
        self.valid_sync_path(path)?;
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        // A save in another process that keeps this vault's journal waits, too.
        let _journal = self
            .batch_store
            .as_ref()
            .map(batch::BatchStore::lock)
            .transpose()?;
        self.audited(
            audit::PlannedWrite {
                kind: "create",
                batch: None,
                path,
                new_path: None,
                base: None,
                planned: Revision::of(bytes),
                start: 0,
                end: 0,
                inserted: bytes.len(),
                reason: REASON,
            },
            || {
                let (directory, name) = self.sync_location(path)?;
                let mut staged = StagedFile::new(&directory)?;
                staged.write_all(bytes)?;
                durable::sync_file(staged.as_file(), "created_file")?;
                // Fails if a file appeared at the path meanwhile.
                staged.commit_new(name)?;
                durable::sync_directory_after(&directory, "created_directory")?;
                Ok(())
            },
            |_| None,
        )
    }

    /// Moves a note whose revision is still `expected`, never replacing a
    /// file at the destination. Links in other notes are not changed: sync
    /// delivers those edits as versions of their own.
    pub fn sync_rename(&self, from: &str, to: &str, expected: Revision) -> Result<(), VaultError> {
        self.check_write(Path::new(from))?;
        self.check_write(Path::new(to))?;
        self.valid_sync_path(to)?;
        #[cfg(any(target_os = "linux", windows))]
        if self.recovery.is_some() {
            return Err(VaultError::MoveUnavailable);
        }
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        // A save in another process that keeps this vault's journal waits, too.
        let _journal = self
            .batch_store
            .as_ref()
            .map(batch::BatchStore::lock)
            .transpose()?;
        self.audited(
            audit::PlannedWrite {
                kind: "move",
                batch: None,
                path: from,
                new_path: Some(to),
                base: Some(expected),
                planned: expected,
                start: 0,
                end: 0,
                inserted: 0,
                reason: REASON,
            },
            || {
                let (from_dir, from_name) = self.file_location(from)?;
                let (to_dir, to_name) = self.sync_location(to)?;
                let actual = Revision::of(&load_bytes(&from_dir, from_name)?.0);
                if actual != expected {
                    return Err(EditError::StaleRevision { actual }.into());
                }
                rename_no_replace(&from_dir, from_name, &to_dir, to_name)?;
                durable::sync_directory_after(&from_dir, "move_directories")?;
                durable::sync_directory_after(&to_dir, "move_directories")?;
                Ok(())
            },
            |_| None,
        )
    }

    /// Deletes a note whose revision is still `expected`.
    pub fn sync_delete(&self, path: &str, expected: Revision) -> Result<(), VaultError> {
        self.remove_synced(path, expected, REASON, true)
    }

    fn remove_synced(
        &self,
        path: &str,
        expected: Revision,
        reason: Option<&str>,
        keep: bool,
    ) -> Result<(), VaultError> {
        self.check_write(Path::new(path))?;
        #[cfg(any(target_os = "linux", windows))]
        if self.recovery.is_some() {
            return Err(VaultError::MoveUnavailable);
        }
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        // A save in another process that keeps this vault's journal waits, too.
        let _journal = self
            .batch_store
            .as_ref()
            .map(batch::BatchStore::lock)
            .transpose()?;
        self.audited(
            audit::PlannedWrite {
                kind: "delete",
                batch: None,
                path,
                new_path: None,
                base: Some(expected),
                planned: expected,
                start: 0,
                end: 0,
                inserted: 0,
                reason,
            },
            || {
                let (directory, name) = self.file_location(path)?;
                let actual = Revision::of(&load_bytes(&directory, name)?.0);
                if actual != expected {
                    return Err(EditError::StaleRevision { actual }.into());
                }
                if keep {
                    let (old, _) = load_bytes(&directory, name)?;
                    self.snapshot_before_write(path, &old, "sync", true);
                }
                directory.remove_file(name)?;
                durable::sync_directory_after(&directory, "note_directory")?;
                Ok(())
            },
            |_| None,
        )
    }

    /// The folder and name of an existing file, without following links.
    pub(crate) fn file_location<'path>(
        &self,
        path: &'path str,
    ) -> Result<(Dir, &'path OsStr), VaultError> {
        let mut components = Path::new(path).components();
        let Some(Component::Normal(name)) = components.next_back() else {
            return Err(VaultError::InvalidNotePath);
        };
        let mut directory = self.root.try_clone()?;
        for component in components {
            let Component::Normal(folder) = component else {
                return Err(VaultError::InvalidNotePath);
            };
            directory = directory.open_dir_nofollow(folder)?;
        }
        Ok((directory, name))
    }

    /// Like `file_location`, creating missing folders durably; the path was
    /// checked with `valid_sync_path`.
    pub(crate) fn sync_location<'path>(
        &self,
        path: &'path str,
    ) -> Result<(Dir, &'path OsStr), VaultError> {
        let path = Path::new(path);
        let mut components = path.components();
        let Some(Component::Normal(name)) = components.next_back() else {
            return Err(VaultError::InvalidNotePath);
        };
        let mut directory = self.root.try_clone()?;
        for component in components {
            let Component::Normal(folder) = component else {
                return Err(VaultError::InvalidNotePath);
            };
            match directory.create_dir(folder) {
                Ok(()) => durable::sync_directory_after(&directory, "created_directory")?,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.into()),
            }
            directory = directory.open_dir_nofollow(folder)?;
        }
        Ok((directory, name))
    }
    /// A path this vault's sync rule may use, with portable names all the way.
    pub(crate) fn valid_sync_path(&self, path: &str) -> Result<(), VaultError> {
        // Windows only: a name such as `note.md:x` would write an alternate data
        // stream, and a drive-relative or UNC name would leave the vault. Other
        // platforms keep syncing such names; the sync engine decides about them.
        #[cfg(windows)]
        if pkm_core::portable::check_relative_path(path).is_err() {
            return Err(VaultError::InvalidNotePath);
        }
        // Where a rule looks into notes, whoever asks has looked; what never
        // syncs is refused all the same.
        let rules = self.sync_rules();
        let allowed =
            syncable(path, &rules) || rules.looks_inside() && syncable(path, &SyncRules::default());
        let valid = allowed
            && Path::new(path).components().all(
                |component| matches!(component, Component::Normal(part) if part.to_str().is_some()),
            );
        if valid {
            Ok(())
        } else {
            Err(VaultError::InvalidNotePath)
        }
    }
}

/// A regular file's bytes, read without following a link.
pub(crate) fn load_bytes(directory: &Dir, name: &OsStr) -> Result<(Vec<u8>, File), VaultError> {
    if !directory.symlink_metadata(name)?.is_file() {
        return Err(VaultError::NotRegularFile);
    }
    let mut file = directory.open_with(
        name,
        OpenOptions::new().read(true).follow(FollowSymlinks::No),
    )?;
    if !file.metadata()?.is_file() {
        return Err(VaultError::NotRegularFile);
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok((bytes, file))
}

#[cfg(all(test, unix, feature = "disk-index"))]
mod stamp_tests {
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    #[test]
    fn a_file_without_a_real_time_of_its_change_is_never_settled() {
        let now = UNIX_EPOCH + Duration::from_secs(1_000);
        let settled = |seconds, nanos| {
            let changed = (seconds, nanos);
            Stamp {
                changed,
                ..Stamp::NEVER
            }
            .is_settled(now)
        };
        assert!(settled(900, 123_456_789));
        assert!(!settled(999, 990_000_001), "the clock may not have moved");
        assert!(!settled(900, 0), "FAT keeps every other second");
        assert!(!settled(900, 120_000_000), "exFAT keeps steps of 10 ms");
        assert!(!settled(2_000, 123_456_789), "the clock was set back");
        assert!(!settled(-5, 123_456_789));
    }
}
