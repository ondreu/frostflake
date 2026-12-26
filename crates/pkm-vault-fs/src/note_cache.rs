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
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use cap_std::fs::Dir;
use pkm_retrieval::bases::CachedNote;
use pkm_retrieval::metadata::{self, Link, Task};
use serde_json::Map;

#[cfg(feature = "disk-index")]
use crate::disk_index::NoteRecord;
use crate::sync_replica::Stamp;
use crate::{Vault, VaultError, load_note};
// Per-thread counter of cache-miss fills (see fill_count), behind the
// `fill-counters` feature so that integration tests, which link the library
// without `cfg(test)`, can use it.
// Per-thread (not process-global) so parallel test binaries do not
// pollute each other's deltas; the guard snapshots before/after on the
// test's own thread.
#[cfg(feature = "fill-counters")]
thread_local! {
    static FILLS: Cell<u64> = const { Cell::new(0) };
}

/// How many notes this thread read into the cache, test builds only.
/// Counting reads, not wall-clock ratios, keeps the guards deterministic on
/// shared CI runners.
#[cfg(feature = "fill-counters")]
#[doc(hidden)]
pub fn fill_count() -> u64 {
    FILLS.with(|c| c.get())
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
/// Only the links are extracted when a note is read. Everything else is
/// derived from `source` when a scan first asks for it: a large vault would
/// pay for it with time and with several times the memory of its text.
pub(crate) struct ParsedNote {
    pub(crate) stamp: Stamp,
    /// None for a note whose other fields come from the index on the disk:
    /// they are all filled then, and nobody needs its text.
    source: Option<Arc<str>>,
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

/// Those of a note's links that lead to notes; see [`ParsedNote::read`].
fn links_to_notes(movable_links: &Arc<[Link]>) -> Arc<[Link]> {
    let to_note = |link: &Link| {
        link.kind != metadata::LinkKind::Markdown
            || std::path::Path::new(&link.target)
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
    };
    if movable_links.iter().all(to_note) {
        Arc::clone(movable_links)
    } else {
        movable_links
            .iter()
            .filter(|link| to_note(link))
            .cloned()
            .collect()
    }
}

/// What the index on the disk has of a note, not unpacked yet.
#[cfg(feature = "disk-index")]
pub(crate) struct KeptRecord(pub(crate) crate::disk_index::PackedRecord);

#[cfg(not(feature = "disk-index"))]
pub(crate) enum KeptRecord {}

impl KeptRecord {
    /// None when it is damaged: then the file is read.
    pub(crate) fn note(self, stamp: Stamp) -> Option<Arc<ParsedNote>> {
        #[cfg(feature = "disk-index")]
        {
            // Its tasks are not asked for, whatever the filter was.
            let record = self.0.open()?;
            Some(Arc::new(ParsedNote::of_record(record, stamp, "")))
        }
        #[cfg(not(feature = "disk-index"))]
        {
            let _ = stamp;
            match self {}
        }
    }
}

/// What a scan of the vault wants to know of its notes.
#[derive(Clone, Copy)]
pub(crate) enum Need<'a> {
    Links,
    Properties,
    /// The tasks under this filter: notes without any may be left out.
    Tasks(Option<&'a str>),
}

/// The notes of one scan. Their texts are there only when they were read for
/// it; see [`Vault::text_of`].
pub(crate) enum NoteScan<'v> {
    Read(Vec<(String, Arc<ParsedNote>)>),
    /// Too many to have at once, maybe: each comes from the disk in its turn.
    #[cfg(feature = "disk-index")]
    Kept(&'v Vault, Vec<crate::find::KeptPath>),
    #[cfg(not(feature = "disk-index"))]
    #[allow(dead_code)]
    Kept(std::convert::Infallible, std::marker::PhantomData<&'v ()>),
}

impl NoteScan<'_> {
    pub(crate) fn paths(&self) -> Vec<String> {
        match self {
            Self::Read(notes) => notes.iter().map(|(path, _)| path.clone()).collect(),
            #[cfg(feature = "disk-index")]
            Self::Kept(_, notes) => notes.iter().map(|note| note.path.to_string()).collect(),
            #[cfg(not(feature = "disk-index"))]
            Self::Kept(never, _) => match *never {},
        }
    }

    /// Goes through the notes in their order. `visit` gets each one's place, its
    /// path and a mark that is another one when the file is (0 when that is not
    /// known), and reads it only if it asks for it; None is a note that is gone.
    pub(crate) fn each_marked(
        &self,
        mut visit: impl FnMut(usize, &str, u64, &mut Reader<'_>) -> Result<(), VaultError>,
    ) -> Result<(), VaultError> {
        match self {
            Self::Read(notes) => {
                for (at, (path, note)) in notes.iter().enumerate() {
                    visit(at, path, note.mark(), &mut || Ok(Some(Arc::clone(note))))?;
                }
            }
            #[cfg(feature = "disk-index")]
            Self::Kept(vault, notes) => {
                for (at, known) in notes.iter().enumerate() {
                    visit(at, &known.path, known.mark, &mut || vault.facts(known))?;
                }
            }
            #[cfg(not(feature = "disk-index"))]
            Self::Kept(never, _) => match *never {},
        }
        Ok(())
    }

    /// The note in this place, unless it is gone.
    pub(crate) fn one(
        &self,
        at: usize,
        visit: impl FnOnce(&str, &ParsedNote) -> Result<(), VaultError>,
    ) -> Result<(), VaultError> {
        match self {
            Self::Read(notes) => visit(&notes[at].0, &notes[at].1),
            #[cfg(feature = "disk-index")]
            Self::Kept(vault, notes) => match vault.facts(&notes[at])? {
                Some(note) => visit(&notes[at].path, &note),
                None => Ok(()),
            },
            #[cfg(not(feature = "disk-index"))]
            Self::Kept(never, _) => match *never {},
        }
    }

    pub(crate) fn each(
        &self,
        mut visit: impl FnMut(&str, &ParsedNote) -> Result<(), VaultError>,
    ) -> Result<(), VaultError> {
        match self {
            Self::Read(notes) => notes.iter().try_for_each(|(path, note)| visit(path, note)),
            #[cfg(feature = "disk-index")]
            Self::Kept(vault, notes) => {
                for known in notes {
                    if let Some(note) = vault.facts(known)? {
                        visit(&known.path, &note)?;
                    }
                }
                Ok(())
            }
            #[cfg(not(feature = "disk-index"))]
            Self::Kept(never, _) => match *never {},
        }
    }
}

/// Reads the note a scan has come to.
pub(crate) type Reader<'r> = dyn FnMut() -> Result<Option<Arc<ParsedNote>>, VaultError> + 'r;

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
    /// How many bytes to keep when what is not kept costs little to have
    /// again, from the index on the disk; None keeps everything.
    room: OnceLock<usize>,
    used: AtomicUsize,
}

impl NoteParseCache {
    /// Keeps about `bytes` from now on.
    #[cfg(feature = "disk-index")]
    pub(crate) fn limit(&self, bytes: usize) {
        let _ = self.room.set(bytes);
    }

    /// Keeps `entry` if there is room.
    #[cfg(feature = "disk-index")]
    pub(crate) fn offer(&self, path: &str, entry: &Arc<ParsedNote>) {
        let _ = self.insert(path, Arc::clone(entry));
    }

    #[cfg(feature = "disk-index")]
    pub(crate) fn clear(&self) {
        if let Ok(mut map) = self.notes.lock() {
            map.clear();
            self.used.store(0, Ordering::Relaxed);
        }
    }

    #[cfg(feature = "disk-index")]
    pub(crate) fn remove(&self, path: &str) {
        if let Ok(mut map) = self.notes.lock()
            && let Some(old) = map.remove(path)
        {
            self.used.fetch_sub(old.size(), Ordering::Relaxed);
        }
    }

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
        let size = entry.size();
        let room = self.room.get().copied().unwrap_or(usize::MAX);
        let before = match map.remove(path) {
            Some(old) => self.used.fetch_sub(old.size(), Ordering::Relaxed) - old.size(),
            None => self.used.load(Ordering::Relaxed),
        };
        // First come, first kept: a scan goes through all notes in turn, and
        // would find nothing if each pushed out the one before.
        if before + size <= room {
            self.used.fetch_add(size, Ordering::Relaxed);
            map.insert(path.to_owned(), entry);
        }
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
            map.retain(|path, note| {
                let keep = live.contains(path.as_str());
                if !keep {
                    self.used.fetch_sub(note.size(), Ordering::Relaxed);
                }
                keep
            });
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
        self.load(directory, name, path, true, true)
    }

    /// A note's facts for a scan that needs no text, and has a place of its
    /// own to keep them: the index on the disk may know them. `keep` puts them
    /// in the shared cache too.
    pub(crate) fn note_facts(
        &self,
        directory: &Dir,
        name: &std::ffi::OsStr,
        path: &str,
        keep: bool,
    ) -> Result<Option<Arc<ParsedNote>>, VaultError> {
        self.load(directory, name, path, false, keep)
    }

    fn load(
        &self,
        directory: &Dir,
        name: &std::ffi::OsStr,
        path: &str,
        text: bool,
        keep: bool,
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
        if let Some(hit) = self.note_cache.get(path, stamp)
            && (hit.source.is_some() || !text)
        {
            return Ok(Some(hit));
        }
        #[cfg(feature = "disk-index")]
        if !text && let Some(known) = self.kept_facts(path, &stamp) {
            return Ok(Some(known));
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
        #[cfg(feature = "fill-counters")]
        FILLS.with(|c| c.set(c.get() + 1));
        let entry = Arc::new(ParsedNote::read(&note, kept));
        if keep {
            self.note_cache.insert(path, Arc::clone(&entry))?;
        }
        Ok(Some(entry))
    }

    /// Reads every note into the cache on several threads and derives what
    /// `prepare` asks for, once per `purpose`, so that the first scan of a
    /// large vault does not wait for one thread. Scans that start together
    /// wait for one reading. Only a head start: the scan that follows checks
    /// every note as always, and reads and reports whatever was skipped here.
    pub(crate) fn read_ahead(&self, purpose: &str, prepare: impl Fn(&str, &ParsedNote) + Sync) {
        /// Fewer notes are read sooner than threads are worth.
        const ENOUGH: usize = 1000;
        /// Notes one thread takes at a time.
        const PIECE: usize = 64;
        // The index on the disk reads them, once for every scan.
        // What fails is the scan's to report.
        if self.finish_reading().unwrap_or(true) {
            return;
        }
        let mut ahead = self
            .note_cache
            .ahead
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !ahead.insert(purpose.to_owned()) {
            return;
        }
        // The rest of the machine keeps a core.
        let threads = std::thread::available_parallelism()
            .map_or(1, |cores| cores.get().saturating_sub(1))
            .min(8);
        if threads < 2 {
            return;
        }
        let mut paths: Vec<String> = Vec::new();
        // The cache holds the whole vault; each scan decides what its client sees.
        let all = crate::access::Access::default();
        let walked = crate::search::visit_notes(&self.root, "", &all, &mut |_, _, path| {
            paths.push(path.to_owned());
            Ok(())
        });
        // A folder that cannot be read is the scan's to report, if its client
        // may see it at all.
        if walked.is_err() || paths.len() < ENOUGH {
            return;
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
            .map(|(path, note)| (path.clone(), Arc::clone(note.source())))
            .collect();
        self.finder.share_texts(&texts);
    }

    /// The notes this client may read that are `wanted`, as the files are
    /// now. `wanted` is asked about each path.
    pub(crate) fn scan_notes(
        &self,
        need: Need<'_>,
        mut wanted: impl FnMut(&str) -> bool,
    ) -> Result<NoteScan<'_>, VaultError> {
        #[cfg(feature = "disk-index")]
        {
            let tasks = match need {
                Need::Tasks(filter) => Some(filter.unwrap_or("")),
                _ => None,
            };
            if let Some(mut notes) = self.kept_notes(tasks)? {
                notes.retain(|note| wanted(&note.path));
                return Ok(NoteScan::Kept(self, notes));
            }
        }
        match need {
            Need::Links => self.read_ahead("links", |_, _| ()),
            Need::Properties => self.read_ahead("dates", |_, note| {
                note.properties();
            }),
            Need::Tasks(filter) => {
                let purpose = format!("tasks {}", filter.unwrap_or(""));
                self.read_ahead(&purpose, |path, note| {
                    let _ = note.tasks_for(path, filter);
                });
            }
        }
        let mut notes = Vec::new();
        let mut visited: Vec<String> = Vec::new();
        crate::search::visit_notes(
            &self.root,
            "",
            &self.access,
            &mut |directory, name, path| {
                if !wanted(path) {
                    return Ok(());
                }
                if let Some(parsed) = self.cached_note(directory, name.as_ref(), path)? {
                    notes.push((path.to_owned(), parsed));
                }
                visited.push(path.to_owned());
                Ok(())
            },
        )?;
        self.note_cache.evict_stale(&visited)?;
        // A disk names its files in an order of its own, another on each machine.
        notes.sort_unstable_by(|(a, _), (b, _)| a.cmp(b));
        Ok(NoteScan::Read(notes))
    }

    /// The folder at a vault path, without following links.
    pub(crate) fn folder(&self, path: &str) -> io::Result<Dir> {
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
    /// The file it was read from in few bytes; 0 when that changed meanwhile.
    fn mark(&self) -> u64 {
        use std::hash::{DefaultHasher, Hasher};
        if self.stamp == Stamp::NEVER {
            return 0;
        }
        let mut hasher = DefaultHasher::new();
        hasher.write(&self.stamp.to_bytes());
        hasher.finish().max(1)
    }

    /// Reads a note; `stamp` is that of the file with this text.
    pub(crate) fn read(note: &pkm_core::Note, stamp: Stamp) -> Self {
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
        let links = links_to_notes(&movable_links);
        Self {
            stamp,
            revision: Arc::from(note.revision().to_string().as_str()),
            tags: OnceLock::new(),
            links,
            movable_links,
            properties: OnceLock::new(),
            link_targets: OnceLock::new(),
            embed_targets: OnceLock::new(),
            filtered_tasks: Mutex::default(),
            source: Some(Arc::from(note.source())),
        }
    }

    /// What the index on the disk keeps of the note at `path`.
    #[cfg(feature = "disk-index")]
    pub(crate) fn record(&self, path: &str, filter: &str) -> NoteRecord {
        let filter = Some(filter).filter(|filter| !filter.is_empty());
        // Kept with the note, for who asks for its tasks next.
        let NoteTasks { tasks, headings } = self
            .tasks_for(path, filter)
            .unwrap_or_else(|_| self.find_tasks(path, filter));
        NoteRecord {
            revision: self.revision.to_string(),
            tags: self.tags().to_vec(),
            links: self.movable_links.to_vec(),
            properties: self.properties().as_ref().clone(),
            tasks: tasks
                .iter()
                .cloned()
                .zip(headings.iter().map(|(_, heading)| heading.clone()))
                .collect(),
        }
    }

    /// The note `record` was made of, but for its text.
    #[cfg(feature = "disk-index")]
    pub(crate) fn of_record(record: NoteRecord, stamp: Stamp, filter: &str) -> Self {
        let movable_links: Arc<[Link]> = record.links.into();
        let (tasks, headings): (Vec<Task>, Vec<_>) = record
            .tasks
            .into_iter()
            .map(|(task, heading)| {
                let row = (task.start_byte, heading);
                (task, row)
            })
            .unzip();
        let tasks = NoteTasks {
            tasks: tasks.into(),
            headings: headings.into(),
        };
        Self {
            stamp,
            source: None,
            revision: record.revision.into(),
            tags: OnceLock::from(Arc::from(record.tags)),
            links: links_to_notes(&movable_links),
            movable_links,
            properties: OnceLock::from(Arc::new(record.properties)),
            link_targets: OnceLock::new(),
            embed_targets: OnceLock::new(),
            filtered_tasks: Mutex::new(vec![(filter.into(), tasks)]),
        }
    }

    /// The text, unless the note comes from the index on the disk.
    pub(crate) fn text(&self) -> Option<&Arc<str>> {
        self.source.as_ref()
    }

    /// The text of a note that [`Vault::cached_note`] gave.
    pub(crate) fn source(&self) -> &Arc<str> {
        static NONE: OnceLock<Arc<str>> = OnceLock::new();
        debug_assert!(self.source.is_some(), "a scan without texts asks for one");
        self.source
            .as_ref()
            .unwrap_or_else(|| NONE.get_or_init(|| Arc::from("")))
    }

    /// About how many bytes it takes, once a scan asked for everything.
    fn size(&self) -> usize {
        /// The note itself, its place in the cache and its properties.
        const NOTE: usize = 1024;
        /// A link with its target.
        const LINK: usize = 192;
        NOTE + self.movable_links.len() * LINK
            + self.source.as_ref().map_or(0, |source| source.len())
    }

    /// Normalized tags, derived from `source` on first use and cached for
    /// the stamp. Identical to the eager `metadata::tags` fill.
    pub(crate) fn tags(&self) -> &Arc<[String]> {
        self.tags
            .get_or_init(|| metadata::tags(self.source()).into())
    }

    /// Frontmatter properties as the Bases evaluator reads them, derived
    /// from `source` on first use and cached for the stamp.
    pub(crate) fn properties(&self) -> &Arc<Map<String, serde_json::Value>> {
        self.properties.get_or_init(|| {
            Arc::new(match metadata::frontmatter(self.source()) {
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
        let computed = self.find_tasks(path, filter);
        let mut known = self
            .filtered_tasks
            .lock()
            .map_err(|_| io::Error::other("note filtered tasks poisoned"))?;
        if find(&known).is_none() {
            known.push((key.into(), computed.clone()));
        }
        Ok(computed)
    }

    fn find_tasks(&self, path: &str, filter: Option<&str>) -> NoteTasks {
        let source = self.source();
        let title = pkm_retrieval::task_api::note_title(path);
        let tasks: Arc<[Task]> = pkm_retrieval::task_objects::object_task(source, title)
            .into_iter()
            .chain(metadata::tasks_filtered(source, filter))
            .collect();
        let above: Vec<(usize, String)> = if tasks.iter().all(|task| task.object) {
            Vec::new()
        } else {
            pkm_syntax::Parsed::new(source)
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
        NoteTasks { tasks, headings }
    }
}
