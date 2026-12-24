//! The note search people use, over the files of a vault: Hearth's field, the
//! switcher, the phone and Deep search. The ranking is
//! [`pkm_retrieval::find::FindIndex`], the same code the browser runs; this
//! module keeps it in step with the files and gives it a model's vectors.
//!
//! No call waits for the whole vault. A search reads files for a moment, and
//! says how far it is; a model reads notes in [`Vault::meaning_step`], which a
//! host runs in the background, and a search uses the vectors there are.

use std::collections::{HashMap, HashSet, VecDeque};
use std::io;
use std::ops::Range;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use pkm_retrieval::find::{
    Choices, FindFile, FindIndex, FindPage, FindRequest, NoteHit, ReadFile, SimilarHit,
};
use pkm_retrieval::graph::{Graph, GraphOptions, NoteLinks, ReadNote};
use pkm_retrieval::similar::{DEFAULT_PER_NOTE, MAX_PAIRS, NearNotes, SimilarOptions, SimilarPair};
use serde::Serialize;

use crate::listing::{is_artifact, is_base, is_canvas, is_excalidraw, is_markdown, is_sheet};
use crate::search::visit_files;
use crate::sync_replica::Stamp;
use crate::{Vault, VaultError, load_note};

/// A walk that takes longer than this is not made again for every key typed.
const SLOW_WALK: Duration = Duration::from_millis(100);

/// How far reading the vault is, in files or in notes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Reading {
    pub done: usize,
    pub total: usize,
}

/// A page of notes, and how much of the vault it was found in.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Found {
    #[serde(flatten)]
    pub page: FindPage,
    /// None once every file is read; else the same question finds more soon.
    pub reading: Option<Reading>,
}

/// The notes near a query in meaning, and how many notes the model has read.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FoundByMeaning {
    pub hits: Vec<NoteHit>,
    pub read: Reading,
}

struct ReadPassage {
    range: Range<usize>,
    key: String,
    vector: Arc<[f32]>,
}

/// When a file was last written, as the index keeps it.
fn written(stamp: &Stamp) -> Option<i64> {
    stamp.modified_ms().and_then(|ms| i64::try_from(ms).ok())
}

/// `work` for every item, in their order, on several threads when there are
/// enough of them. One core stays free for everything else.
fn spread<T: Sync, R: Send>(items: &[T], work: impl Fn(&T) -> R + Sync) -> Vec<R> {
    /// Fewer are done sooner than threads are worth.
    const EACH: usize = 32;
    let threads = std::thread::available_parallelism()
        .map_or(1, |cores| cores.get().saturating_sub(1))
        .min(8)
        .min(items.len() / EACH);
    if threads < 2 {
        return items.iter().map(work).collect();
    }
    let work = &work;
    std::thread::scope(|scope| {
        let parts: Vec<_> = items
            .chunks(items.len().div_ceil(threads))
            .map(|part| scope.spawn(move || part.iter().map(work).collect::<Vec<R>>()))
            .collect();
        parts
            .into_iter()
            .flat_map(|part| match part.join() {
                Ok(done) => done,
                Err(panic) => std::panic::resume_unwind(panic),
            })
            .collect()
    })
}

#[derive(Default)]
struct State {
    index: FindIndex,
    stamps: HashMap<String, Stamp>,
    /// The links of notes whose text is still the one they were read from.
    links: HashMap<String, NoteLinks>,
    /// Notes whose text is not read yet, or changed.
    waiting: VecDeque<String>,
    /// Those the model has read.
    read: HashMap<String, Vec<ReadPassage>>,
    /// Those of them that mean much the same.
    near: NearNotes,
    /// When the last walk ended and how long it took.
    walked: Option<(Instant, Duration)>,
    /// Whether vectors of passages that are gone were dropped since the last change.
    pruned: bool,
}

#[derive(Default)]
pub(crate) struct Finder(Mutex<State>);

impl Finder {
    fn lock(&self) -> MutexGuard<'_, State> {
        // The index is derived: after a panic it is built again.
        self.0.lock().unwrap_or_else(|poisoned| {
            let mut state = poisoned.into_inner();
            *state = State::default();
            self.0.clear_poison();
            state
        })
    }

    /// Uses the texts `known` has instead of copies of the same.
    pub(crate) fn share_texts(&self, known: &[(String, Arc<str>)]) {
        let mut state = self.lock();
        for (path, source) in known {
            state.index.share(path, source);
        }
    }

    pub(crate) fn forget_vectors(&self) {
        let mut state = self.lock();
        state.read.clear();
        state.near.clear();
        state.pruned = false;
    }
}

impl State {
    /// Brings the names up to date and reads changed notes for up to `budget`.
    fn refresh(&mut self, vault: &Vault, budget: Duration) -> Result<(), VaultError> {
        let started = Instant::now();
        if self
            .walked
            .is_none_or(|(ended, took)| took < SLOW_WALK || ended.elapsed() > took * 4)
        {
            self.walk(vault)?;
            self.walked = Some((Instant::now(), started.elapsed()));
        }
        self.read_waiting(vault, budget.saturating_sub(started.elapsed()))
    }

    fn read_waiting(&mut self, vault: &Vault, budget: Duration) -> Result<(), VaultError> {
        /// As many as take a few milliseconds.
        const PIECE: usize = 256;
        let started = Instant::now();
        while started.elapsed() < budget && !self.waiting.is_empty() {
            let count = self.waiting.len().min(PIECE);
            let paths: Vec<String> = self.waiting.drain(..count).collect();
            let read = spread(&paths, |path| {
                // A scan of the vault may have read it already.
                let known = self
                    .stamps
                    .get(path)
                    .filter(|stamp| **stamp != Stamp::NEVER)
                    .and_then(|stamp| Some((vault.note_cache.get(path, *stamp)?, *stamp)));
                let loaded = match known {
                    Some((note, stamp)) => Ok((Arc::clone(&note.source), stamp)),
                    None => vault.load_for_search(path),
                };
                loaded.map(|(source, after)| {
                    let file = FindIndex::read(FindFile {
                        path,
                        source: Some(&source),
                        modified: written(&after),
                    })
                    .sharing(Arc::clone(&source));
                    (source, after, file)
                })
            });
            let mut left = paths.into_iter();
            for one in read {
                let Some(path) = left.next() else { break };
                if let Err(error) = self.keep(&path, one) {
                    // The others are still to be read.
                    for path in left.rev() {
                        self.waiting.push_front(path);
                    }
                    return Err(error);
                }
            }
        }
        Ok(())
    }

    fn walk(&mut self, vault: &Vault) -> Result<(), VaultError> {
        let mut gone: HashSet<String> = self.stamps.keys().cloned().collect();
        let mut changed = Vec::new();
        // Every client shares this index, so it holds the whole vault; what a
        // client may read is decided for each answer.
        visit_files(
            &vault.root,
            "",
            &crate::access::Access::default(),
            false,
            &mut |directory, name, path| {
                let note = is_markdown(name);
                if !(note
                    || is_base(name)
                    || is_sheet(name)
                    || is_canvas(name)
                    || is_excalidraw(name)
                    || is_artifact(name))
                {
                    return Ok(());
                }
                let stamp = match Stamp::read(directory, name) {
                    Ok(stamp) => stamp,
                    Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
                    Err(error) => return Err(error.into()),
                };
                gone.remove(path);
                if self.stamps.get(path) != Some(&stamp) {
                    changed.push((path.to_owned(), stamp, note));
                }
                Ok(())
            },
        )?;
        for path in gone {
            self.stamps.remove(&path);
            self.index.remove(&path);
            self.links.remove(&path);
            self.read.remove(&path);
            self.near.remove(&path);
            self.pruned = false;
        }
        for (path, stamp, note) in changed {
            let modified = written(&stamp);
            if self.stamps.insert(path.clone(), stamp).is_none() || !note {
                self.index.upsert(FindFile {
                    path: &path,
                    source: None,
                    modified,
                });
            }
            if note {
                self.waiting.push_back(path);
            }
        }
        Ok(())
    }

    fn keep(
        &mut self,
        path: &str,
        loaded: Result<(Arc<str>, Stamp, ReadFile), VaultError>,
    ) -> Result<(), VaultError> {
        // Deleted since it was put on the list.
        let Some(stamp) = self.stamps.get(path).copied() else {
            return Ok(());
        };
        let file = match loaded {
            Ok((source, after, file)) => {
                if after != stamp {
                    // Changed while it was read: the next walk reads it again.
                    self.stamps.insert(path.to_owned(), Stamp::NEVER);
                }
                if self.index.source(path) == Some(&*source) {
                    return Ok(());
                }
                file
            }
            Err(VaultError::NotRegularFile) => self.unread(path, stamp),
            Err(VaultError::Io(error))
                if matches!(
                    error.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::InvalidData
                ) =>
            {
                self.unread(path, stamp)
            }
            Err(error) => return Err(error),
        };
        self.index.put(file);
        self.links.remove(path);
        self.read.remove(path);
        self.near.remove(path);
        self.pruned = false;
        Ok(())
    }

    /// A note whose text cannot be read is found by its name.
    fn unread(&self, path: &str, stamp: Stamp) -> ReadFile {
        FindIndex::read(FindFile {
            path,
            source: None,
            modified: written(&stamp),
        })
    }

    /// Reads the links of notes that have none yet for up to `budget`; whether all have them now.
    fn read_links(&mut self, budget: Duration) -> bool {
        const PIECE: usize = 512;
        let State { index, links, .. } = self;
        let missing: Vec<&str> = index
            .notes()
            .filter(|path| !links.contains_key(*path))
            .collect();
        // Looking for them takes longer than the budget in a very large vault:
        // it does not count, and every call reads some.
        let started = Instant::now();
        for (at, piece) in missing.chunks(PIECE).enumerate() {
            if at > 0 && started.elapsed() >= budget {
                return false;
            }
            let read = spread(piece, |path| index.source(path).map(NoteLinks::read));
            for (path, read) in piece.iter().zip(read) {
                if let Some(read) = read {
                    links.insert((*path).to_owned(), read);
                }
            }
        }
        true
    }

    fn reading(&self) -> Option<Reading> {
        (!self.waiting.is_empty()).then(|| Reading {
            done: self.stamps.len().saturating_sub(self.waiting.len()),
            total: self.stamps.len(),
        })
    }

    fn read_by_model(&self) -> Reading {
        Reading {
            done: self.read.len(),
            total: self.index.notes().count() + self.waiting.len(),
        }
    }
}

impl Vault {
    fn load_for_search(&self, path: &str) -> Result<(Arc<str>, Stamp), VaultError> {
        let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
        let mut directory = self.root.try_clone()?;
        for part in parent.split('/').filter(|part| !part.is_empty()) {
            directory = cap_fs_ext::DirExt::open_dir_nofollow(&directory, part)?;
        }
        let (note, file) = load_note(&directory, name.as_ref())?;
        Ok((Arc::from(note.source()), Stamp::of_file(&file)?))
    }

    /// Notes, tables, drawings and bases this client may read that match,
    /// best first. Reads changed files for up to `budget` before it answers.
    pub fn find_notes(&self, request: &FindRequest, budget: Duration) -> Result<Found, VaultError> {
        let mut state = self.finder.lock();
        state.refresh(self, budget)?;
        let page = state
            .index
            .find(request, |path| self.access.can_read(path))
            .map_err(|error| match error {
                pkm_retrieval::search::SearchError::InvalidCursor => VaultError::InvalidCursor,
                _ => VaultError::InvalidSearchCriteria,
            })?;
        Ok(Found {
            page,
            reading: state.reading(),
        })
    }

    /// The types, tags and folders of the notes this client may read.
    pub fn search_choices(&self, budget: Duration) -> Result<Choices, VaultError> {
        let mut state = self.finder.lock();
        state.refresh(self, budget)?;
        Ok(state.index.choices(|path| self.access.can_read(path)))
    }

    /// The notes this client may read that are most like `path`: by meaning
    /// once a model has read them, else by their words. Changed notes are
    /// read first, a little at a time, so that a search meanwhile is answered.
    pub fn similar_notes(&self, path: &str, limit: usize) -> Result<Vec<SimilarHit>, VaultError> {
        const PIECE: Duration = Duration::from_millis(50);
        self.finder.lock().refresh(self, PIECE)?;
        while {
            let mut state = self.finder.lock();
            state.read_waiting(self, PIECE)?;
            state.reading().is_some()
        } {
            std::thread::yield_now();
        }
        let near = self.near_pairs(&SimilarOptions {
            per_note: limit.max(DEFAULT_PER_NOTE),
            max_pairs: MAX_PAIRS,
        });
        if let Some(pairs) = near {
            // Best first already.
            return Ok(pairs
                .into_iter()
                .filter(|pair| pair.a == path || pair.b == path)
                .take(limit)
                .map(|pair| SimilarHit {
                    path: if pair.a == path { pair.b } else { pair.a },
                    score: pair.score,
                })
                .collect());
        }
        Ok(self
            .finder
            .lock()
            .index
            .similar_to(path, limit, |path| self.access.can_read(path)))
    }

    /// The same answer as [`Vault::graph`], from what is kept in memory: only
    /// changed notes are read. For a host that asks for every note it opens.
    /// The files are always looked through first, so that a link just written
    /// is there; reading is done a little at a time, so that a search
    /// meanwhile is answered.
    pub fn kept_graph(&self, options: &GraphOptions) -> Result<Graph, VaultError> {
        const PIECE: Duration = Duration::from_millis(50);
        {
            let mut state = self.finder.lock();
            let started = Instant::now();
            state.walk(self)?;
            state.walked = Some((Instant::now(), started.elapsed()));
        }
        loop {
            let mut state = self.finder.lock();
            state.read_waiting(self, PIECE)?;
            if state.reading().is_none() && state.read_links(PIECE) {
                let State { index, links, .. } = &*state;
                let mut notes: Vec<ReadNote> = index
                    .notes()
                    .filter(|path| self.access.can_read(path))
                    .filter_map(|path| {
                        Some(ReadNote {
                            path,
                            text: index.source(path)?,
                            links: links.get(path)?,
                        })
                    })
                    .collect();
                notes.sort_unstable_by_key(|note| note.path);
                return Ok(pkm_retrieval::graph::build_read(&notes, options));
            }
            drop(state);
            std::thread::yield_now();
        }
    }

    /// Notes near `request.query` in meaning, without those its words find
    /// unless `alone`. Uses the notes the model has read so far; None without
    /// a model.
    pub fn find_by_meaning(
        &self,
        request: &FindRequest,
        alone: bool,
    ) -> Result<Option<FoundByMeaning>, VaultError> {
        let Some(dense) = self.dense() else {
            return Ok(None);
        };
        let words = self.finder.lock().index.plain_words(&request.query);
        // The model works outside the lock: a search by words never waits for it.
        let query = if words.trim().is_empty() {
            None
        } else {
            Some(
                dense
                    .embedder
                    .embed_query(&words)
                    .map_err(io::Error::other)?,
            )
        };
        let state = self.finder.lock();
        let hits = match query {
            None => Vec::new(),
            Some(query) => {
                let scored = state.read.iter().flat_map(|(path, passages)| {
                    let query = &query;
                    passages.iter().map(move |passage| {
                        let score = query
                            .iter()
                            .zip(passage.vector.iter())
                            .map(|(a, b)| a * b)
                            .sum();
                        (path.as_str(), passage.range.clone(), score)
                    })
                });
                state
                    .index
                    .by_meaning(request, scored, alone, |path| self.access.can_read(path))
                    .map_err(|_| VaultError::InvalidSearchCriteria)?
            }
        };
        Ok(Some(FoundByMeaning {
            hits,
            read: state.read_by_model(),
        }))
    }

    /// Lets the model read notes for about `budget`, one note at least, and
    /// says how far it is. A host calls it in the background until it is done.
    pub fn meaning_step(&self, budget: Duration) -> Result<Reading, VaultError> {
        let started = Instant::now();
        let Some(dense) = self.dense() else {
            return Ok(Reading::default());
        };
        {
            let mut state = self.finder.lock();
            state.refresh(self, budget)?;
        }
        loop {
            let next = {
                let mut state = self.finder.lock();
                let path = state
                    .index
                    .notes()
                    .find(|path| !state.read.contains_key(*path))
                    .map(str::to_owned);
                if path.is_none() && state.waiting.is_empty() && !state.pruned {
                    let live = state
                        .read
                        .values()
                        .flatten()
                        .map(|passage| passage.key.clone())
                        .collect();
                    dense.keep_only(&live);
                    state.pruned = true;
                }
                path.map(|path| {
                    let source = state.index.source(&path).unwrap_or_default().to_owned();
                    let passages = state.index.passages(&path);
                    (path, source, passages)
                })
            };
            let Some((path, source, passages)) = next else {
                break;
            };
            let keys: Vec<(String, &str)> = passages
                .iter()
                .map(|passage| {
                    let key = pkm_core::Note::from_source(passage.chunk.clone())
                        .revision()
                        .to_string();
                    (key, passage.chunk.as_str())
                })
                .collect();
            let vectors = dense.vectors_of(&keys).map_err(io::Error::other)?;
            let read: Vec<ReadPassage> = passages
                .iter()
                .zip(keys)
                .zip(vectors)
                .map(|((passage, (key, _)), vector)| ReadPassage {
                    range: passage.range.clone(),
                    key,
                    vector,
                })
                .collect();
            let mut state = self.finder.lock();
            // The model or the note may have changed meanwhile.
            if !self.dense().is_some_and(|now| Arc::ptr_eq(&now, &dense)) {
                break;
            }
            if state.index.source(&path) == Some(source.as_str()) {
                let vectors = read.iter().map(|passage| &*passage.vector);
                state.near.set(&path, vectors, dense.embedder.unrelated());
                state.read.insert(path, read);
            }
            drop(state);
            if started.elapsed() >= budget {
                break;
            }
        }
        Ok(self.finder.lock().read_by_model())
    }

    /// The pairs of notes that mean much the same; None until the model has
    /// read the whole vault, when words alone have to do.
    pub(crate) fn near_pairs(&self, options: &SimilarOptions) -> Option<Vec<SimilarPair>> {
        let dense = self.dense().filter(|_| self.meaning_ready())?;
        let state = self.finder.lock();
        Some(
            state
                .near
                .pairs(options, dense.embedder.unrelated(), |path| {
                    self.access.can_read(path)
                }),
        )
    }

    /// Whether the model has read every note this process knows of.
    pub fn meaning_ready(&self) -> bool {
        let state = self.finder.lock();
        let read = state.read_by_model();
        self.dense().is_some() && read.done == read.total && state.walked.is_some()
    }
}
