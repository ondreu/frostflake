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
use pkm_retrieval::bases::CachedNote;
use pkm_retrieval::metadata::{self, Link, Task};
use serde_json::Map;

use crate::sync_replica::Stamp;
use crate::{Vault, VaultError, load_note};

/// Heading text above one task line: the nearest preceding heading.
fn heading_for(headings: &[(usize, String)], start_byte: usize) -> Option<String> {
    headings
        .iter()
        .rev()
        .find(|(start, _)| *start <= start_byte)
        .map(|(_, text)| text.clone())
}

/// One note's parsed data, shared between scans of the vault.
pub(crate) struct ParsedNote {
    pub(crate) stamp: Stamp,
    pub(crate) source: Arc<str>,
    pub(crate) revision: Arc<str>,
    /// Normalized tags of the note (frontmatter and inline), for tag filters.
    pub(crate) tags: Arc<[String]>,
    /// Outgoing links with byte ranges, in source order.
    pub(crate) links: Arc<[Link]>,
    /// Outgoing links to movable files (`MOVABLE_EXTENSIONS`), for the
    /// move link planner: the same extraction `plan_link_updates` does
    /// per note, computed once per stamp so a repeat move plan reuses it
    /// instead of re-parsing every note.
    pub(crate) movable_links: Arc<[Link]>,
    /// Checkbox task lines with the vault's global filter unset. A scan
    /// with a filter re-derives from `source`, which is cheap next to I/O.
    pub(crate) tasks: Arc<[Task]>,
    /// Frontmatter properties as the Bases evaluator reads them: the YAML
    /// mapping converted to JSON, empty when there is none or it is not a
    /// mapping. Computed once per stamp.
    pub(crate) properties: Arc<Map<String, serde_json::Value>>,
    /// Link targets as written, in source order (no heading or alias).
    pub(crate) link_targets: Arc<[String]>,
    /// (start_byte, text) of every heading, in source order.
    headings: Arc<[(usize, String)]>,
    /// Global-filter task lines with their nearest preceding heading,
    /// keyed by the filter tag (empty key = no filter). Computed once per
    /// stamp on first use.
    task_headings: Mutex<HashMap<String, TaskHeadingRows>>,
    /// Filtered task lines per filter tag (empty key = no filter), so a
    /// repeat scan under the vault's global filter re-derives nothing.
    filtered_tasks: Mutex<HashMap<String, Arc<[Task]>>>,
}

/// `(start_byte, heading)` per task line, cached per note and filter.
type TaskHeadingRows = Arc<[(usize, Option<String>)]>;

/// Per-note parsed data seen so far, by vault path. Derived data, never in
/// the vault; shared between views of a vault like the search caches.
#[derive(Default)]
pub(crate) struct NoteParseCache(Mutex<HashMap<String, Arc<ParsedNote>>>);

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
        let tags: Arc<[String]> = metadata::tags(note.source()).into();
        let links: Arc<[Link]> = metadata::links(note.source()).into();
        let movable_links: Arc<[Link]> = metadata::links_to(
            note.source(),
            pkm_retrieval::link_update::MOVABLE_EXTENSIONS,
        )
        .into();
        let properties: Arc<Map<String, serde_json::Value>> =
            Arc::new(match metadata::frontmatter(note.source()) {
                Some(metadata::Frontmatter {
                    value: Some(serde_json::Value::Object(object)),
                    ..
                }) => object,
                _ => Map::new(),
            });
        let link_targets: Arc<[String]> = links.iter().map(|link| link.target.clone()).collect();
        let headings: Arc<[(usize, String)]> = pkm_syntax::Parsed::new(note.source())
            .headings()
            .into_iter()
            .map(|heading| (heading.range.start, heading.text))
            .collect();
        let entry = Arc::new(ParsedNote {
            stamp: kept,
            revision: Arc::from(note.revision().to_string().as_str()),
            tags,
            links,
            movable_links,
            tasks: metadata::tasks_filtered(note.source(), None).into(),
            properties,
            link_targets,
            headings,
            task_headings: Mutex::new(HashMap::new()),
            filtered_tasks: Mutex::new(HashMap::new()),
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

impl ParsedNote {
    /// The note as a cached Bases row input: file facts now, cached
    /// properties/tags/link targets from the parse cache.
    pub(crate) fn cached_bases_note<'a>(
        &'a self,
        path: &'a str,
        size: u64,
        mtime_ms: Option<i64>,
        ctime_ms: Option<i64>,
    ) -> CachedNote<'a> {
        CachedNote {
            path,
            size,
            mtime_ms,
            ctime_ms,
            properties: &self.properties,
            tags: &self.tags,
            links: &self.link_targets,
        }
    }

    /// Task lines under `filter` (the vault's global filter tag; `None`
    /// for every checkbox), cached per stamp. The unfiltered lines are
    /// the ones parsed with the note; a filtered scan derives once and
    /// reuses.
    pub(crate) fn tasks_for(&self, filter: Option<&str>) -> Result<Arc<[Task]>, VaultError> {
        let key = filter.unwrap_or("");
        if let Ok(map) = self.filtered_tasks.lock()
            && let Some(hit) = map.get(key)
        {
            return Ok(Arc::clone(hit));
        }
        let computed: Arc<[Task]> = match filter {
            None => Arc::clone(&self.tasks),
            Some(_) => metadata::tasks_filtered(&self.source, filter).into(),
        };
        let mut map = self
            .filtered_tasks
            .lock()
            .map_err(|_| io::Error::other("note filtered tasks poisoned"))?;
        map.insert(key.to_owned(), Arc::clone(&computed));
        Ok(computed)
    }

    /// Heading rows for already-derived `tasks`, cached under `key` (the
    /// global-filter tag, empty for none). Callers that already hold the
    /// task lines (the cached scan) skip a second derivation.
    pub(crate) fn task_headings_for(
        &self,
        key: &str,
        tasks: &[Task],
    ) -> Result<TaskHeadingRows, VaultError> {
        if let Ok(map) = self.task_headings.lock()
            && let Some(hit) = map.get(key)
        {
            return Ok(Arc::clone(hit));
        }
        let computed: TaskHeadingRows = tasks
            .iter()
            .map(|task| {
                (
                    task.start_byte,
                    heading_for(&self.headings, task.start_byte),
                )
            })
            .collect();
        let mut map = self
            .task_headings
            .lock()
            .map_err(|_| io::Error::other("note task headings poisoned"))?;
        map.insert(key.to_owned(), Arc::clone(&computed));
        Ok(computed)
    }
}
