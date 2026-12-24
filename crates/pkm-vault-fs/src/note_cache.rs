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

#[cfg(feature = "fill-counters")]
use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::io;
use std::sync::{Arc, Mutex, OnceLock};

use cap_std::fs::Dir;
use pkm_retrieval::bases::CachedNote;
use pkm_retrieval::metadata::{self, Link, Task};
use serde_json::Map;

use crate::sync_replica::Stamp;
use crate::{Vault, VaultError, load_note};
// Per-thread counters for cache-miss fills (see fill_counts), behind
// the `fill-counters` feature so integration tests — which link the
// library without `cfg(test)` — can assert which fill path a scan took.
// Per-thread (not process-global) so parallel test binaries do not
// pollute each other's deltas; the guard snapshots before/after on the
// test's own thread.
#[cfg(feature = "fill-counters")]
thread_local! {
    static FULL_FILLS: Cell<u64> = const { Cell::new(0) };
    static LINK_ONLY_FILLS: Cell<u64> = const { Cell::new(0) };
}

/// Snapshot of `(full fills, link-only fills)` since process start,
/// test builds only. The move-preview guard uses it to assert the
/// property the cold timing bound used to approximate: a cold move
/// preview performs zero full fills and every note is filled
/// link-only. Counting derivations, not wall-clock ratios, keeps the
/// guard deterministic on shared CI runners.
#[cfg(feature = "fill-counters")]
#[doc(hidden)]
pub fn fill_counts() -> (u64, u64) {
    (
        FULL_FILLS.with(|c| c.get()),
        LINK_ONLY_FILLS.with(|c| c.get()),
    )
}

/// Heading text above one task line: the nearest preceding heading.
fn heading_for(headings: &[(usize, String)], start_byte: usize) -> Option<String> {
    headings
        .iter()
        .rev()
        .find(|(start, _)| *start <= start_byte)
        .map(|(_, text)| text.clone())
}

/// One note's parsed data, shared between scans of the vault.
///
/// The link fields (`links`, `movable_links`, `link_targets`) are filled
/// eagerly on every cache miss: the move link planner needs only those,
/// and filling them at read time keeps its cold scan at the plain
/// load-and-extract-links cost. The remaining fields (`tags`,
/// `properties`, `tasks`, `headings`) are derived lazily on first use
/// from the cached `source` (see the accessors below): a move preview
/// that never asks for them never pays their frontmatter/tags/tasks/
/// headings extraction per note. This is derivation timing only — every
/// field still equals the eager computation for the same source, and
/// the stamp validation is untouched, so a cached plan cannot diverge
/// from a fresh one.
pub(crate) struct ParsedNote {
    pub(crate) stamp: Stamp,
    pub(crate) source: Arc<str>,
    pub(crate) revision: Arc<str>,
    /// Normalized tags of the note (frontmatter and inline), for tag
    /// filters. Derived lazily from `source` on first use.
    tags: OnceLock<Arc<[String]>>,
    /// Outgoing links with byte ranges, in source order.
    pub(crate) links: Arc<[Link]>,
    /// Outgoing links to movable files (`MOVABLE_EXTENSIONS`), for the
    /// move link planner: the same extraction `plan_link_updates` does
    /// per note, computed once per stamp so a repeat move plan reuses it
    /// instead of re-parsing every note.
    pub(crate) movable_links: Arc<[Link]>,
    /// Frontmatter properties as the Bases evaluator reads them: the YAML
    /// mapping converted to JSON, empty when there is none or it is not a
    /// mapping. Derived lazily from `source` on first use.
    properties: OnceLock<Arc<Map<String, serde_json::Value>>>,
    /// Link targets as written, in source order (no heading or alias).
    /// Derived lazily from the eager `links` on first use: the move
    /// planner never reads targets, so its cold scan does not pay the
    /// per-link string clones.
    link_targets: OnceLock<Arc<[String]>>,
    /// Targets of the note's embeds, derived from `links` on first use.
    embed_targets: OnceLock<Vec<String>>,
    /// Task lines per filter tag (empty key = no filter) with their nearest
    /// preceding headings, so a repeat scan re-derives nothing. A vault has
    /// one filter, so this is one entry.
    filtered_tasks: Mutex<Vec<(Box<str>, NoteTasks)>>,
}

/// The tasks of one note under one filter.
#[derive(Clone)]
pub(crate) struct NoteTasks {
    pub(crate) tasks: Arc<[Task]>,
    pub(crate) headings: TaskHeadingRows,
}

/// `(start_byte, heading)` per task line, cached per note and filter.
type TaskHeadingRows = Arc<[(usize, Option<String>)]>;

/// Per-note parsed data seen so far, by vault path. Derived data, never in
/// the vault; shared between views of a vault like the search caches.
#[derive(Default)]
pub(crate) struct NoteParseCache {
    notes: Mutex<HashMap<String, Arc<ParsedNote>>>,
    /// What every note was already read ahead for.
    ahead: Mutex<HashSet<String>>,
}

impl NoteParseCache {
    pub(crate) fn get(&self, path: &str, stamp: Stamp) -> Option<Arc<ParsedNote>> {
        let map = self.notes.lock().ok()?;
        match map.get(path) {
            Some(entry) if entry.stamp == stamp => Some(Arc::clone(entry)),
            _ => None,
        }
    }

    fn insert(&self, path: &str, entry: Arc<ParsedNote>) -> Result<(), VaultError> {
        let mut map = self
            .notes
            .lock()
            .map_err(|_| io::Error::other("note parse cache poisoned"))?;
        map.insert(path.to_owned(), entry);
        Ok(())
    }

    /// Forgets entries for notes no longer visited. Called by a whole-vault
    /// scan after it finishes; keeps deleted/renamed notes from lingering.
    fn evict_stale(&self, visited: &[String]) -> Result<(), VaultError> {
        let mut map = self
            .notes
            .lock()
            .map_err(|_| io::Error::other("note parse cache poisoned"))?;
        if map.len() > 2 * visited.len() + 1024 {
            let live: HashSet<&str> = visited.iter().map(String::as_str).collect();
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
    /// / unreadable-as-text mid-scan. Every field is filled eagerly, as
    /// before; the lazy fields are pre-derived so a later lazy consumer
    /// finds them ready.
    pub(crate) fn cached_note(
        &self,
        directory: &Dir,
        name: &std::ffi::OsStr,
        path: &str,
    ) -> Result<Option<Arc<ParsedNote>>, VaultError> {
        self.cached_note_inner(directory, name, path, true)
    }

    /// Like [`cached_note`](Self::cached_note), but a cache miss fills only
    /// the link fields (`links`, `movable_links`, `link_targets`) plus
    /// `source`/`revision`/`stamp`: the move link planner's cold scan
    /// needs nothing else, and leaving the tags/properties/tasks/headings
    /// derivation to first use is what keeps its cold preview at the
    /// plain load-and-extract-links cost instead of the full parse fill.
    /// Cached-plan equality is unaffected: both paths derive from the same
    /// source under the same stamp, and revisiting the note through any
    /// scan sees the same derived data.
    pub(crate) fn cached_note_links(
        &self,
        directory: &Dir,
        name: &std::ffi::OsStr,
        path: &str,
    ) -> Result<Option<Arc<ParsedNote>>, VaultError> {
        self.cached_note_inner(directory, name, path, false)
    }

    fn cached_note_inner(
        &self,
        directory: &Dir,
        name: &std::ffi::OsStr,
        path: &str,
        full: bool,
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
        // One link extraction instead of two: `movable_links` (the move
        // planner's set) is extracted once, and the md-only `links` set
        // is its exact subset — wikilinks and embeds pass through
        // unchanged, and a Markdown link is kept exactly when its
        // percent-decoded target ends in `.md` (the same test
        // `links_to(source, &["md"])` applies: `link.target` in a
        // `Link` is already percent-decoded). Every other scan sees
        // byte-identical link data for the stamp.
        let movable_links: Arc<[Link]> = metadata::links_to(
            note.source(),
            pkm_retrieval::link_update::MOVABLE_EXTENSIONS,
        )
        .into();
        let to_note = |link: &Link| {
            link.kind != metadata::LinkKind::Markdown
                || std::path::Path::new(&link.target)
                    .extension()
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
        };
        let links: Arc<[Link]> = if movable_links.iter().all(to_note) {
            Arc::clone(&movable_links)
        } else {
            movable_links
                .iter()
                .filter(|link| to_note(link))
                .cloned()
                .collect()
        };
        #[cfg(feature = "fill-counters")]
        if full {
            FULL_FILLS.with(|c| c.set(c.get() + 1));
        } else {
            LINK_ONLY_FILLS.with(|c| c.set(c.get() + 1));
        }
        let entry = Arc::new(ParsedNote {
            stamp: kept,
            revision: Arc::from(note.revision().to_string().as_str()),
            tags: OnceLock::new(),
            links,
            movable_links,
            properties: OnceLock::new(),
            link_targets: OnceLock::new(),
            embed_targets: OnceLock::new(),
            filtered_tasks: Mutex::default(),
            source,
        });
        self.note_cache.insert(path, Arc::clone(&entry))?;
        Ok(Some(entry))
    }

    /// Reads every note into the cache on several threads and derives what
    /// `prepare` asks for, once per `purpose`, so that the first scan of a
    /// large vault does not wait for one thread. Scans that start together
    /// wait for one reading. Only a head start: the scan that follows checks
    /// every note as always, and reads and reports whatever was skipped here.
    pub(crate) fn read_ahead(
        &self,
        purpose: &str,
        prepare: impl Fn(&str, &ParsedNote) + Sync,
    ) -> Result<(), VaultError> {
        /// Fewer notes are read sooner than threads are worth.
        const ENOUGH: usize = 1000;
        /// Notes one thread takes at a time.
        const PIECE: usize = 64;
        let mut ahead = self
            .note_cache
            .ahead
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !ahead.insert(purpose.to_owned()) {
            return Ok(());
        }
        // The rest of the machine keeps a core.
        let threads = std::thread::available_parallelism()
            .map_or(1, |cores| cores.get().saturating_sub(1))
            .min(8);
        if threads < 2 {
            return Ok(());
        }
        let mut paths: Vec<String> = Vec::new();
        // The cache holds the whole vault; each scan decides what its client sees.
        let all = crate::access::Access::default();
        crate::search::visit_notes(&self.root, "", &all, &mut |_, _, path| {
            paths.push(path.to_owned());
            Ok(())
        })?;
        if paths.len() < ENOUGH {
            return Ok(());
        }
        let next = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..threads {
                scope.spawn(|| {
                    // Notes of one folder follow each other.
                    let mut open: Option<(&str, Dir)> = None;
                    loop {
                        let at = next.fetch_add(PIECE, std::sync::atomic::Ordering::Relaxed);
                        let Some(piece) = paths.get(at..paths.len().min(at + PIECE)) else {
                            break;
                        };
                        if piece.is_empty() {
                            break;
                        }
                        for path in piece {
                            let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
                            if open.as_ref().is_none_or(|(known, _)| *known != folder) {
                                open = self.folder(folder).ok().map(|found| (folder, found));
                            }
                            if let Some((_, directory)) = &open
                                && let Ok(Some(note)) =
                                    self.cached_note(directory, name.as_ref(), path)
                            {
                                prepare(path, &note);
                            }
                        }
                    }
                });
            }
        });
        let texts: Vec<(String, Arc<str>)> = self
            .note_cache
            .notes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .iter()
            .map(|(path, note)| (path.clone(), Arc::clone(&note.source)))
            .collect();
        self.finder.share_texts(&texts);
        Ok(())
    }

    /// The folder at a vault path, without following links.
    fn folder(&self, path: &str) -> io::Result<Dir> {
        let mut directory = self.root.try_clone()?;
        for part in path.split('/').filter(|part| !part.is_empty()) {
            directory = cap_fs_ext::DirExt::open_dir_nofollow(&directory, part)?;
        }
        Ok(directory)
    }

    /// Evicts parse-cache entries for notes a scan did not visit.
    pub(crate) fn evict_note_cache(&self, visited: &[String]) -> Result<(), VaultError> {
        self.note_cache.evict_stale(visited)
    }
}

impl ParsedNote {
    /// Normalized tags, derived from `source` on first use and cached for
    /// the stamp. Identical to the eager `metadata::tags` fill.
    pub(crate) fn tags(&self) -> &Arc<[String]> {
        self.tags
            .get_or_init(|| metadata::tags(&self.source).into())
    }

    /// Frontmatter properties as the Bases evaluator reads them, derived
    /// from `source` on first use and cached for the stamp.
    pub(crate) fn properties(&self) -> &Arc<Map<String, serde_json::Value>> {
        self.properties.get_or_init(|| {
            Arc::new(match metadata::frontmatter(&self.source) {
                Some(metadata::Frontmatter {
                    value: Some(serde_json::Value::Object(object)),
                    ..
                }) => object,
                _ => Map::new(),
            })
        })
    }

    /// Link targets as written, derived from the eager `links` on first
    /// use and cached for the stamp.
    pub(crate) fn link_targets(&self) -> &Arc<[String]> {
        self.link_targets
            .get_or_init(|| self.links.iter().map(|link| link.target.clone()).collect())
    }

    fn embed_targets(&self) -> &[String] {
        self.embed_targets.get_or_init(|| {
            self.links
                .iter()
                .filter(|link| link.kind == metadata::LinkKind::Embed)
                .map(|link| link.target.clone())
                .collect()
        })
    }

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
            properties: self.properties(),
            tags: self.tags(),
            links: self.link_targets(),
            embeds: self.embed_targets(),
        }
    }

    /// Tasks under `filter` (the vault's global filter tag; `None` for
    /// every checkbox), cached per stamp: the note itself when it is a
    /// Task object, then its task lines, each with the heading above it.
    pub(crate) fn tasks_for(
        &self,
        path: &str,
        filter: Option<&str>,
    ) -> Result<NoteTasks, VaultError> {
        let key = filter.unwrap_or("");
        let find = |known: &[(Box<str>, NoteTasks)]| {
            known
                .iter()
                .find(|(tag, _)| &**tag == key)
                .map(|(_, tasks)| tasks.clone())
        };
        let poisoned = |_| io::Error::other("note filtered tasks poisoned");
        if let Some(hit) = find(&self.filtered_tasks.lock().map_err(poisoned)?) {
            return Ok(hit);
        }
        let title = pkm_retrieval::task_api::note_title(path);
        let tasks: Arc<[Task]> = pkm_retrieval::task_objects::object_task(&self.source, title)
            .into_iter()
            .chain(metadata::tasks_filtered(&self.source, filter))
            .collect();
        let above: Vec<(usize, String)> = if tasks.iter().all(|task| task.object) {
            Vec::new()
        } else {
            pkm_syntax::Parsed::new(&self.source)
                .headings()
                .into_iter()
                .map(|heading| (heading.range.start, heading.text))
                .collect()
        };
        let headings: TaskHeadingRows = tasks
            .iter()
            .map(|task| {
                (
                    task.start_byte,
                    (!task.object)
                        .then(|| heading_for(&above, task.start_byte))
                        .flatten(),
                )
            })
            .collect();
        let computed = NoteTasks { tasks, headings };
        let mut known = self
            .filtered_tasks
            .lock()
            .map_err(|_| io::Error::other("note filtered tasks poisoned"))?;
        if find(&known).is_none() {
            known.push((key.into(), computed.clone()));
        }
        Ok(computed)
    }
}
