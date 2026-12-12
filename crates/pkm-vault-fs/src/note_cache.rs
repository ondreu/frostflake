//! Stamp-keyed per-note parse cache shared by whole-vault scans.
//!
//! Whole-vault readers (backlinks, the tasks query, Bases views) used to
//! re-read and re-parse every note on every call. This cache keeps each
//! note's parsed source, links, tags and task lines keyed by path under the
//! file's [`Stamp`] (size, mtime, inode, ctime — the same stamp the search
//! candidate cache and the tag tree use). A scan over an unchanged vault
//! validates stamps and serves the parsed data without touching file
//! contents; an edited, deleted or renamed note is re-read (a rename is a
//! new path). A note that changed while it was read is stored under
//! [`Stamp::NEVER`], so it is re-read next time and never served stale.
//! Entries for notes no longer visited are evicted once the cache outgrows
//! twice the live set plus slack, like the tag cache.

use std::collections::HashMap;
use std::io;
use std::sync::{Arc, Mutex};

use cap_std::fs::Dir;
use pkm_retrieval::metadata::{self, Link, Task};

use crate::sync_replica::Stamp;
use crate::{Vault, VaultError, load_note};

/// One note's parsed data, shared between scans of the vault.
pub(crate) struct ParsedNote {
    pub(crate) stamp: Stamp,
    pub(crate) source: Arc<str>,
    pub(crate) revision: Arc<str>,
    /// Normalized tags of the note (frontmatter and inline), for tag filters.
    pub(crate) tags: Arc<[String]>,
    /// Outgoing links with byte ranges, in source order.
    pub(crate) links: Arc<[Link]>,
    /// Checkbox task lines with the vault's global filter unset. A scan
    /// with a filter re-derives from `source`, which is cheap next to I/O.
    pub(crate) tasks: Arc<[Task]>,
}

/// Per-note parsed data seen so far, by vault path. Derived data, never in
/// the vault; shared between views of a vault like the search caches.
#[derive(Default)]
pub(crate) struct NoteParseCache(Mutex<HashMap<String, Arc<ParsedNote>>>);

/// Why a cache lookup misses: the note is not cached, or its stamp changed.
enum Slot {
    Hit(Arc<ParsedNote>),
    Miss,
}

impl NoteParseCache {
    fn get(&self, path: &str, stamp: Stamp) -> Option<Arc<ParsedNote>> {
        let map = self.0.lock().ok()?;
        match map.get(path) {
            Some(entry) if entry.stamp == stamp => Some(Arc::clone(entry)),
            _ => None,
        }
    }

    fn insert(&self, path: &str, entry: Arc<ParsedNote>) -> Result<(), VaultError> {
        let mut map = self
            .0
            .lock()
            .map_err(|_| io::Error::other("note parse cache poisoned"))?;
        map.insert(path.to_owned(), entry);
        Ok(())
    }

    /// Forgets entries for notes no longer visited. Called by a whole-vault
    /// scan after it finishes; keeps deleted/renamed notes from lingering.
    fn evict_stale(&self, visited: &[String]) -> Result<(), VaultError> {
        let mut map = self
            .0
            .lock()
            .map_err(|_| io::Error::other("note parse cache poisoned"))?;
        if map.len() > 2 * visited.len() + 1024 {
            let live: std::collections::HashSet<&str> =
                visited.iter().map(String::as_str).collect();
            map.retain(|path, _| live.contains(path.as_str()));
        }
        Ok(())
    }
}

impl Vault {
    /// The parsed note at (`directory`, `name`) for vault `path`, from the
    /// shared parse cache when the file's stamp is unchanged, else read and
    /// parsed afresh (and cached). `Ok(None)` skips the note exactly like
    /// the per-call reads in the scans used to: not a regular file, or gone
    /// / unreadable-as-text mid-scan.
    pub(crate) fn cached_note(
        &self,
        directory: &Dir,
        name: &std::ffi::OsStr,
        path: &str,
    ) -> Result<Option<Arc<ParsedNote>>, VaultError> {
        let stamp = match Stamp::read(directory, &name.to_string_lossy()) {
            Ok(stamp) => stamp,
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::InvalidData
                ) =>
            {
                return Ok(None);
            }
            Err(error) => return Err(VaultError::Io(error)),
        };
        if let Some(hit) = self.note_cache.get(path, stamp) {
            return Ok(Some(hit));
        }
        let (note, file) = match load_note(directory, name) {
            Ok(loaded) => loaded,
            Err(VaultError::NotRegularFile) => return Ok(None),
            Err(VaultError::Io(error))
                if matches!(
                    error.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::InvalidData
                ) =>
            {
                return Ok(None);
            }
            Err(error) => return Err(error),
        };
        let after = Stamp::of_file(&file)?;
        let kept = if after == stamp { stamp } else { Stamp::NEVER };
        let source: Arc<str> = Arc::from(note.source());
        let entry = Arc::new(ParsedNote {
            stamp: kept,
            revision: Arc::from(note.revision().to_string().as_str()),
            tags: metadata::tags(note.source()).into(),
            links: metadata::links(note.source()).into(),
            tasks: metadata::tasks_filtered(note.source(), None).into(),
            source,
        });
        self.note_cache.insert(path, Arc::clone(&entry))?;
        Ok(Some(entry))
    }

    /// Evicts parse-cache entries for notes a scan did not visit.
    pub(crate) fn evict_note_cache(&self, visited: &[String]) -> Result<(), VaultError> {
        self.note_cache.evict_stale(visited)
    }
}
