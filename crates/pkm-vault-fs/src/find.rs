//! The note search people use, over the files of a vault: Hearth's field, the
//! switcher, the phone and Deep search. The ranking is
//! [`pkm_retrieval::find::FindIndex`], the same code the browser runs; this
//! module keeps it in step with the files and gives it a model's vectors.
//!
//! The index is in memory, or in a file on this device when the host names a
//! folder for it ([`Vault::keep_index`]): both answer the same.
//!
//! No call waits for the whole vault. A search reads files for a moment, and
//! says how far it is; a model reads notes in [`Vault::meaning_step`], which a
//! host runs in the background, and a search uses the vectors there are.

use std::collections::{HashMap, VecDeque};
use std::io;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use pkm_retrieval::find::{
    Card, Choices, FindFile, FindIndex, FindPage, FindRequest, NoteHit, ReadFile, Search, Shelf,
    SimilarHit,
};
use pkm_retrieval::graph::{Graph, GraphOptions, NoteLinks, ReadNote};
use pkm_retrieval::similar::{DEFAULT_PER_NOTE, MAX_PAIRS, NearNotes, SimilarOptions, SimilarPair};
use serde::Serialize;

#[cfg(feature = "disk-index")]
use crate::disk_index::{self, DiskIndex, Trouble};
use crate::listing::{is_artifact, is_base, is_canvas, is_excalidraw, is_markdown, is_sheet};
#[cfg(feature = "disk-index")]
use crate::note_cache::ParsedNote;
use crate::search::{LIKELY, Likely};
use crate::sync_replica::Stamp;
use crate::walk::walk;
use crate::{Vault, VaultError, load_note};

/// The index in memory has no trouble with a disk.
#[cfg(not(feature = "disk-index"))]
type Trouble = std::convert::Infallible;

/// How long a scan of the vault may keep a search waiting.
const PIECE: Duration = Duration::from_millis(50);
/// A walk that takes longer than this is not made again for every key typed.
const SLOW_WALK: Duration = Duration::from_millis(25);
/// The same where there are too few files for that: the computer was busy for
/// a moment, and an answer by the names of before would only be older. A
/// folder on a network can be slower.
const SLOW_WALK_OF_FEW: Duration = Duration::from_millis(250);
const FEW: usize = 10_000;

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

/// Notes up to this many are compared with each other as the model reads them,
/// which takes the square of the time and keeps a list for each. In a larger
/// vault a note is compared with the others when it is asked for.
const COMPARED: usize = 20_000;

/// What the model has read, by the notes' numbers in the index.
#[derive(Default)]
struct ReadByModel {
    notes: Vec<Option<ReadNoteOf>>,
    done: usize,
    /// The notes before this one are read or no notes.
    next: u32,
}

struct ReadNoteOf {
    /// The slot of each passage's vector, in their order.
    passages: Box<[u32]>,
    /// Which text it was: see [`Kept::mark`].
    mark: u64,
    /// One over the length of all its vectors together, which is what it is
    /// compared with the others by; 0 when they say nothing.
    scale: f32,
}

/// Marks a passage that is too short to be shown as found by its meaning.
const BRIEF: u32 = 1 << 31;

impl ReadByModel {
    fn get(&self, number: u32) -> Option<&ReadNoteOf> {
        self.notes.get(number as usize)?.as_ref()
    }

    fn insert(&mut self, number: u32, note: ReadNoteOf) {
        let at = number as usize;
        if self.notes.len() <= at {
            self.notes.resize_with(at + 1, || None);
        }
        self.done += usize::from(self.notes[at].replace(note).is_none());
    }

    fn remove(&mut self, number: u32) {
        if let Some(known) = self.notes.get_mut(number as usize)
            && known.take().is_some()
        {
            self.done -= 1;
        }
        self.next = self.next.min(number);
    }

    /// Forgets the notes that are other ones now.
    #[cfg(feature = "disk-index")]
    fn check(&mut self, mark: impl Fn(u32) -> Option<u64>) -> bool {
        let gone: Vec<u32> = self
            .iter()
            .filter(|(number, note)| mark(*number) != Some(note.mark))
            .map(|(number, _)| number)
            .collect();
        gone.iter().for_each(|number| self.remove(*number));
        !gone.is_empty()
    }

    fn iter(&self) -> impl Iterator<Item = (u32, &ReadNoteOf)> {
        self.notes
            .iter()
            .enumerate()
            .filter_map(|(number, note)| Some((number as u32, note.as_ref()?)))
    }
}

/// The sum of a note's vectors and one over its length.
fn together(vectors: &[Vec<f32>]) -> (Vec<f32>, f32) {
    let mut sum = vectors.first().cloned().unwrap_or_default();
    for vector in vectors.iter().skip(1) {
        sum.iter_mut().zip(vector).for_each(|(a, b)| *a += b);
    }
    let length = sum.iter().map(|value| value * value).sum::<f32>().sqrt();
    let scale = if length > f32::EPSILON {
        1.0 / length
    } else {
        0.0
    };
    (sum, scale)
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

/// The index in memory, with what it was read from.
#[derive(Default)]
struct Memory {
    index: FindIndex,
    /// By number in the index.
    stamps: Vec<Stamp>,
    /// The links of notes whose text is still the one they were read from.
    links: HashMap<String, NoteLinks>,
}

impl Memory {
    fn set_stamp(&mut self, path: &str, stamp: Stamp) {
        if let Some(number) = self.index.number(path) {
            let number = number as usize;
            if self.stamps.len() <= number {
                self.stamps.resize(number + 1, Stamp::NEVER);
            }
            self.stamps[number] = stamp;
        }
    }
}

/// A note's path and its tags.
#[cfg(feature = "disk-index")]
type Tagged = (Box<str>, Arc<[String]>);

enum Kept {
    Memory(Box<Memory>),
    #[cfg(feature = "disk-index")]
    Disk(Box<DiskIndex>),
}

impl Default for Kept {
    fn default() -> Self {
        Self::Memory(Box::default())
    }
}

/// How many files are in the index, by number, for a walk of the vault.
enum Known<'a> {
    Memory(&'a Memory),
    #[cfg(feature = "disk-index")]
    Disk(&'a disk_index::Table),
}

impl Known<'_> {
    /// The file's number, and whether it is as the index knows it.
    fn look(&self, path: &str, stamp: &Stamp) -> (Option<u32>, bool) {
        match self {
            Self::Memory(memory) => {
                let number = memory.index.number(path);
                let known = number.and_then(|number| memory.stamps.get(number as usize));
                (number, known == Some(stamp))
            }
            #[cfg(feature = "disk-index")]
            Self::Disk(table) => {
                let number = table.number(path);
                let known = number.and_then(|number| table.stamp(number));
                (number, known == Some(stamp.to_bytes()))
            }
        }
    }
}

impl Known<'_> {
    fn number(&self, path: &str) -> Option<u32> {
        match self {
            Self::Memory(memory) => memory.index.number(path),
            #[cfg(feature = "disk-index")]
            Self::Disk(table) => table.number(path),
        }
    }

    /// The stamp a file had when the vault was last looked through, for the
    /// index in memory.
    fn stamp(&self, path: &str) -> Option<Stamp> {
        match self {
            Self::Memory(memory) => {
                let number = memory.index.number(path)?;
                memory.stamps.get(number as usize).copied()
            }
            #[cfg(feature = "disk-index")]
            Self::Disk(_) => None,
        }
    }
}

impl Kept {
    fn known(&self) -> Known<'_> {
        match self {
            Self::Memory(memory) => Known::Memory(memory),
            #[cfg(feature = "disk-index")]
            Self::Disk(index) => Known::Disk(index.table()),
        }
    }

    fn numbers(&self) -> u32 {
        match self {
            Self::Memory(memory) => memory.index.numbers(),
            #[cfg(feature = "disk-index")]
            Self::Disk(index) => index.numbers(),
        }
    }

    fn path(&self, number: u32) -> Option<&str> {
        match self {
            Self::Memory(memory) => memory.index.card(number).map(Card::path),
            #[cfg(feature = "disk-index")]
            Self::Disk(index) => index.card(number).map(Card::path),
        }
    }

    /// Tells the file at a number, as it is now, from any other.
    fn mark(&self, number: u32) -> Option<u64> {
        use std::hash::{Hash, Hasher};
        let stamp = match self {
            Self::Memory(memory) => memory.stamps.get(number as usize)?.to_bytes(),
            #[cfg(feature = "disk-index")]
            Self::Disk(index) => index.table().stamp(number)?,
        };
        let mut hasher = std::hash::DefaultHasher::new();
        (self.path(number)?, stamp).hash(&mut hasher);
        Some(hasher.finish())
    }

    fn number(&self, path: &str) -> Option<u32> {
        self.known().number(path)
    }

    fn is_note(&self, number: u32) -> bool {
        match self {
            Self::Memory(memory) => memory.index.card(number).is_some_and(Card::is_note),
            #[cfg(feature = "disk-index")]
            Self::Disk(index) => index.card(number).is_some_and(Card::is_note),
        }
    }

    fn files(&self) -> usize {
        match self {
            Self::Memory(memory) => memory.index.files(),
            #[cfg(feature = "disk-index")]
            Self::Disk(index) => index.files(),
        }
    }

    fn has_note(&self, path: &str) -> bool {
        match self {
            Self::Memory(memory) => memory.index.source(path).is_some(),
            #[cfg(feature = "disk-index")]
            Self::Disk(index) => index
                .number(path)
                .and_then(|number| index.card(number))
                .is_some_and(Card::is_note),
        }
    }

    fn note_count(&self) -> usize {
        match self {
            Self::Memory(memory) => memory.index.notes().count(),
            #[cfg(feature = "disk-index")]
            Self::Disk(index) => index.note_count(),
        }
    }

    /// The text a note has in the index.
    fn text(&self, path: &str, vault: &Vault) -> Option<Arc<str>> {
        match self {
            Self::Memory(memory) => memory.index.text(memory.index.number(path)?),
            #[cfg(feature = "disk-index")]
            Self::Disk(index) => {
                let stamp = index.table().stamp(index.number(path)?)?;
                vault.text_under(path, &stamp)
            }
        }
    }
}

/// Asks the search index; None when the file on the disk could not be read,
/// which has begun another one: ask again.
macro_rules! ask {
    ($state:expr, $vault:expr, |$search:ident| $answer:expr) => {{
        let answer: Result<_, Trouble> = match &$state.kept {
            Kept::Memory(memory) => {
                let $search = Search(&memory.index);
                Ok($answer)
            }
            #[cfg(feature = "disk-index")]
            Kept::Disk(index) => {
                index.ask(&|path, stamp| $vault.text_under(path, stamp), |shelf| {
                    let $search = Search(shelf);
                    $answer
                })
            }
        };
        match answer {
            Ok(answer) => Some(answer),
            Err(trouble) => {
                $state.repair($vault, trouble);
                None
            }
        }
    }};
}

#[derive(Default)]
struct State {
    kept: Kept,
    /// The folder of the index on the disk and the vault's mark for tasks,
    /// until the index is first asked: opening a large one takes a moment.
    #[cfg(feature = "disk-index")]
    unopened: Option<(std::path::PathBuf, String)>,
    /// Notes whose text is not read yet, or changed.
    waiting: VecDeque<String>,
    /// Those of them the index on the disk has as they were, by number.
    #[cfg(feature = "disk-index")]
    queued: Vec<bool>,
    /// How often the file on the disk had to be begun again.
    #[cfg(feature = "disk-index")]
    repairs: u32,
    /// Those the model has read.
    read: ReadByModel,
    /// Those of them that mean much the same, while there are not too many.
    near: NearNotes,
    /// When the last walk ended and how long it took.
    walked: Option<(Instant, Duration)>,
    /// Whether vectors of passages that are gone were dropped since the last change.
    pruned: bool,
    /// Instead of [`COMPARED`].
    #[cfg(feature = "fill-counters")]
    compared: Option<usize>,
    /// Texts read into the index so far.
    #[cfg(feature = "fill-counters")]
    texts: u64,
}

#[derive(Default)]
pub(crate) struct Finder(Mutex<State>);

impl Finder {
    fn lock(&self) -> MutexGuard<'_, State> {
        // The index is derived: after a panic it is built again.
        #[cfg_attr(not(feature = "disk-index"), allow(unused_mut))]
        let mut state = self.0.lock().unwrap_or_else(|poisoned| {
            let mut state = poisoned.into_inner();
            state.forget();
            self.0.clear_poison();
            state
        });
        #[cfg(feature = "disk-index")]
        if let Some((dir, filter)) = state.unopened.take()
            // Else it stays in memory: search works, and starts anew each time.
            && let Ok(index) = DiskIndex::open(&dir, &filter)
        {
            state.kept = Kept::Disk(Box::new(index));
        }
        state
    }

    /// Uses the texts `known` has instead of copies of the same.
    pub(crate) fn share_texts(&self, known: &[(String, Arc<str>)]) {
        if let Kept::Memory(memory) = &mut self.lock().kept {
            for (path, source) in known {
                memory.index.share(path, source);
            }
        }
    }

    pub(crate) fn forget_vectors(&self) {
        let mut state = self.lock();
        state.read = ReadByModel::default();
        state.near.clear();
        state.pruned = false;
    }
}

/// What a walk found out about a file.
enum Look {
    Same(u32),
    Changed {
        number: Option<u32>,
        path: String,
        stamp: Stamp,
        note: bool,
    },
}

impl State {
    /// Whether the notes are too many to be compared with each other.
    fn is_large(&self) -> bool {
        #[cfg(feature = "fill-counters")]
        if let Some(compared) = self.compared {
            return self.kept.files() > compared;
        }
        self.kept.files() > COMPARED
    }

    /// Forgets everything that is derived from the notes; the file on the
    /// disk, if there is one, is as good as before.
    fn forget(&mut self) {
        #[cfg(feature = "disk-index")]
        let unopened = match std::mem::take(&mut self.kept) {
            Kept::Disk(index) => Some((index.dir().to_owned(), index.filter().to_owned())),
            Kept::Memory(_) => self.unopened.take(),
        };
        *self = Self {
            #[cfg(feature = "disk-index")]
            unopened,
            ..Self::default()
        };
    }

    /// Begins the index again after `trouble` with its file, in memory when
    /// the disk does not get better.
    #[cfg(feature = "disk-index")]
    fn repair(&mut self, vault: &Vault, _trouble: Trouble) {
        const TIMES: u32 = 3;
        self.repairs += 1;
        if self.repairs > TIMES || self.begin_again(vault).is_err() {
            self.kept = Kept::default();
        }
    }

    #[cfg(not(feature = "disk-index"))]
    fn repair(&mut self, _: &Vault, trouble: Trouble) {
        match trouble {}
    }

    /// Leaves the file on the disk for a new one, and reads every note again.
    #[cfg(feature = "disk-index")]
    fn begin_again(&mut self, vault: &Vault) -> io::Result<()> {
        self.waiting.clear();
        self.queued.clear();
        self.walked = None;
        self.read = ReadByModel::default();
        self.near.clear();
        self.pruned = false;
        // They hold tasks under the filter of before.
        vault.note_cache.clear();
        match &mut self.kept {
            Kept::Disk(index) => index.again(&vault.task_filter().unwrap_or_default()),
            Kept::Memory(_) => Ok(()),
        }
    }

    /// Brings the names up to date and reads changed notes for up to `budget`.
    fn refresh(&mut self, vault: &Vault, budget: Duration) -> Result<(), VaultError> {
        let started = Instant::now();
        let slow = if self.kept.files() < FEW {
            SLOW_WALK_OF_FEW
        } else {
            SLOW_WALK
        };
        if self
            .walked
            .is_none_or(|(ended, took)| took < slow || ended.elapsed() > took * 4)
        {
            self.walk(vault)?;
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
            #[cfg(feature = "fill-counters")]
            {
                self.texts += count as u64;
            }
            #[cfg(feature = "disk-index")]
            if let Kept::Disk(index) = &self.kept {
                let filter = index.filter();
                let read = spread(&paths, |path| vault.read_for_disk(path, filter));
                let mut failed = Ok(());
                for (path, read) in paths.iter().zip(read) {
                    failed = failed.and(self.keep_on_disk(path, read));
                }
                self.settle(vault, false);
                failed?;
                continue;
            }
            let stamps = self.kept.known();
            let read = spread(&paths, |path| {
                // A scan of the vault may have read it already.
                let known = stamps
                    .stamp(path)
                    .filter(|stamp| *stamp != Stamp::NEVER)
                    .and_then(|stamp| {
                        let note = vault.note_cache.get(path, stamp)?;
                        Some((Arc::clone(note.text()?), stamp))
                    });
                let loaded = match known {
                    Some(known) => Ok(known),
                    None => vault.load_for_search(path),
                };
                loaded.map(|(source, after)| {
                    let file = FindIndex::read(FindFile {
                        path,
                        source: Some(&source),
                        modified: written(&after),
                    })
                    .sharing(source);
                    (after, file)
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
        #[cfg(feature = "disk-index")]
        self.settle(vault, false);
        Ok(())
    }

    /// Writes to the disk what is due, or everything that is read `now`.
    #[cfg(feature = "disk-index")]
    fn settle(&mut self, vault: &Vault, now: bool) {
        let done = self.waiting.is_empty();
        if let Kept::Disk(index) = &mut self.kept
            && let Err(trouble) = index.settle(done || now, now)
        {
            self.repair(vault, trouble);
        }
    }

    fn walk(&mut self, vault: &Vault) -> Result<(), VaultError> {
        let started = Instant::now();
        #[cfg(feature = "disk-index")]
        self.follow(vault);
        let known = self.kept.known();
        // Every client shares this index, so it holds the whole vault; what a
        // client may read is decided for each answer.
        let looks = walk(
            &vault.root,
            |_| true,
            |directory, name, path| {
                let note = is_markdown(name);
                if !(note
                    || is_base(name)
                    || is_sheet(name)
                    || is_canvas(name)
                    || is_excalidraw(name)
                    || is_artifact(name))
                {
                    return Ok(None);
                }
                let stamp = match Stamp::read(directory, name) {
                    Ok(stamp) => stamp,
                    Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
                    Err(error) => return Err(error.into()),
                };
                Ok(Some(match known.look(path, &stamp) {
                    (Some(number), true) => Look::Same(number),
                    (number, _) => Look::Changed {
                        number,
                        path: path.to_owned(),
                        stamp,
                        note,
                    },
                }))
            },
        )?;
        let mut there = vec![false; self.kept.numbers() as usize];
        let mut changed = Vec::new();
        for look in looks {
            match look {
                Look::Same(number) => there[number as usize] = true,
                Look::Changed {
                    number,
                    path,
                    stamp,
                    note,
                } => {
                    if let Some(number) = number {
                        there[number as usize] = true;
                    }
                    changed.push((number, path, stamp, note));
                }
            }
        }
        for number in (0..self.kept.numbers()).filter(|number| !there[*number as usize]) {
            if let Some(path) = self.kept.path(number).map(str::to_owned) {
                self.remove(vault, number, &path);
            }
        }
        // In one order, so that ties come out the same.
        changed.sort_unstable_by(|a, b| a.1.cmp(&b.1));
        // A new file is found by its name until it is read; others have
        // nothing else.
        let named = spread(&changed, |(number, path, stamp, note)| {
            (number.is_none() || !note).then(|| {
                FindIndex::read(FindFile {
                    path,
                    source: None,
                    modified: written(stamp),
                })
            })
        });
        for ((number, path, stamp, note), named) in changed.into_iter().zip(named) {
            match &mut self.kept {
                Kept::Memory(memory) => {
                    if let Some(file) = named {
                        memory.index.put(file);
                    }
                    memory.set_stamp(&path, stamp);
                }
                #[cfg(feature = "disk-index")]
                Kept::Disk(index) => {
                    let settled = stamp.is_settled(std::time::SystemTime::now());
                    match named {
                        Some(file) if note => index.put_name(&file),
                        Some(file) => index.put(&file, stamp, settled, None),
                        None => {}
                    }
                    if !note {
                        continue;
                    }
                    // It stays as it is in the index until it is read, so the
                    // next walk finds it changed again.
                    let number = number.or_else(|| index.number(&path));
                    if let Some(number) = number.map(|number| number as usize) {
                        if self.queued.len() <= number {
                            self.queued.resize(number + 1, false);
                        }
                        if std::mem::replace(&mut self.queued[number], true) {
                            continue;
                        }
                        self.read.remove(number as u32);
                    }
                    self.near.remove(&path);
                    self.pruned = false;
                }
            }
            if note {
                self.waiting.push_back(path);
            }
        }
        self.walked = Some((Instant::now(), started.elapsed()));
        Ok(())
    }

    /// Takes over what other windows wrote, and begins again when the vault
    /// has another mark for its tasks.
    #[cfg(feature = "disk-index")]
    fn follow(&mut self, vault: &Vault) {
        let Kept::Disk(index) = &mut self.kept else {
            return;
        };
        if vault
            .task_filter()
            .is_ok_and(|filter| filter != index.filter())
        {
            if self.begin_again(vault).is_err() {
                self.kept = Kept::default();
            }
            return;
        }
        match index.take_over() {
            Ok(false) => {}
            Ok(true) => {
                if self.read.check(|number| self.kept.mark(number)) {
                    self.near.clear();
                    self.pruned = false;
                }
            }
            Err(trouble) => self.repair(vault, trouble),
        }
    }

    fn remove(&mut self, vault: &Vault, number: u32, path: &str) {
        match &mut self.kept {
            Kept::Memory(memory) => {
                memory.index.remove(path);
                memory.links.remove(path);
                if let Some(stamp) = memory.stamps.get_mut(number as usize) {
                    *stamp = Stamp::NEVER;
                }
            }
            #[cfg(feature = "disk-index")]
            Kept::Disk(index) => {
                index.remove(number);
                vault.note_cache.remove(path);
                if let Some(queued) = self.queued.get_mut(number as usize) {
                    *queued = false;
                }
            }
        }
        self.read.remove(number);
        self.near.remove(path);
        self.pruned = false;
    }

    fn keep(
        &mut self,
        path: &str,
        loaded: Result<(Stamp, ReadFile), VaultError>,
    ) -> Result<(), VaultError> {
        // Deleted since it was put on the list.
        let Some(stamp) = self.kept.known().stamp(path) else {
            return Ok(());
        };
        let mut kept = stamp;
        let file = match loaded {
            Ok((after, file)) => {
                if after != stamp {
                    // Changed while it was read: the next walk reads it again.
                    kept = Stamp::NEVER;
                }
                file
            }
            Err(error) if is_unreadable(&error) => unread(path, stamp),
            Err(error) => return Err(error),
        };
        if let Kept::Memory(memory) = &mut self.kept {
            let (read, known) = (file.card(), memory.index.number(path));
            let same = known
                .and_then(|number| memory.index.card(number))
                .is_some_and(|known| {
                    known.is_note()
                        && known.modified() == read.modified()
                        && known.source() == read.source()
                });
            memory.set_stamp(path, kept);
            if same {
                return Ok(());
            }
            memory.index.put(file);
            memory.links.remove(path);
        }
        if let Some(number) = self.kept.number(path) {
            self.read.remove(number);
        }
        self.near.remove(path);
        self.pruned = false;
        Ok(())
    }

    /// The same for the index on the disk.
    #[cfg(feature = "disk-index")]
    fn keep_on_disk(&mut self, path: &str, read: ReadForDisk) -> Result<(), VaultError> {
        let Kept::Disk(index) = &mut self.kept else {
            return Ok(());
        };
        // Deleted since it was put on the list.
        let Some(number) = index.number(path) else {
            return Ok(());
        };
        if let Some(queued) = self.queued.get_mut(number as usize) {
            *queued = false;
        }
        let (stamp, settled) = (read.stamp, read.settled);
        match read.note {
            Ok((file, record)) => index.put(&file, stamp, settled, Some(record)),
            Err(error) => {
                // Found by its name, and not read again until it changes; at
                // the next start again, unless it is no text at all.
                let hopeless = is_unreadable(&error);
                index.put(&unread(path, stamp), stamp, settled && hopeless, None);
                if !hopeless {
                    return Err(error);
                }
            }
        }
        self.read.remove(number);
        self.near.remove(path);
        self.pruned = false;
        Ok(())
    }

    /// Reads the links of notes that have none yet for up to `budget`; whether all have them now.
    fn read_links(&mut self, budget: Duration) -> bool {
        const PIECE: usize = 512;
        let Kept::Memory(memory) = &mut self.kept else {
            return true;
        };
        let Memory { index, links, .. } = &mut **memory;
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
            done: self.kept.files().saturating_sub(self.waiting.len()),
            total: self.kept.files(),
        })
    }

    fn read_by_model(&self) -> Reading {
        // Changed notes the index on the disk has as they were are in both.
        let waiting = match &self.kept {
            Kept::Memory(_) => self.waiting.len(),
            #[cfg(feature = "disk-index")]
            Kept::Disk(_) => self
                .waiting
                .iter()
                .filter(|path| !self.kept.has_note(path))
                .count(),
        };
        Reading {
            done: self.read.done,
            total: self.kept.note_count() + waiting,
        }
    }
}

/// The first [`LIKELY`] paths that `fits` leaves.
fn fitting(near: &[(f32, &str)], fits: impl Fn(&str) -> bool) -> Vec<String> {
    let paths = near.iter().map(|(_, path)| *path);
    let fitting = paths.filter(|path| fits(path)).take(LIKELY);
    fitting.map(str::to_owned).collect()
}

/// A note whose text cannot be read is found by its name.
fn unread(path: &str, stamp: Stamp) -> ReadFile {
    FindIndex::read(FindFile {
        path,
        source: None,
        modified: written(&stamp),
    })
}

/// Whether a file is gone, or no text that could be read later.
fn is_unreadable(error: &VaultError) -> bool {
    match error {
        VaultError::NotRegularFile => true,
        VaultError::Io(error) => matches!(
            error.kind(),
            io::ErrorKind::NotFound | io::ErrorKind::InvalidData
        ),
        _ => false,
    }
}

/// A note as the index on the disk takes it.
#[cfg(feature = "disk-index")]
struct ReadForDisk {
    stamp: Stamp,
    /// Whether the next change of the file is sure to show in its stamp.
    settled: bool,
    note: Result<(ReadFile, disk_index::Record), VaultError>,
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

    /// The text of the note at `path`, if its file has this stamp.
    #[cfg(feature = "disk-index")]
    fn text_under(&self, path: &str, stamp: &[u8; Stamp::BYTES]) -> Option<Arc<str>> {
        let known = Stamp::from_bytes(stamp)?;
        if let Some(note) = self.note_cache.get(path, known)
            && let Some(text) = note.text()
        {
            return Some(Arc::clone(text));
        }
        let (text, after) = self.load_for_search(path).ok()?;
        (after == known).then_some(text)
    }

    #[cfg(feature = "disk-index")]
    fn read_for_disk(&self, path: &str, filter: &str) -> ReadForDisk {
        let read = || -> Result<(Stamp, bool, ReadFile, disk_index::Record), VaultError> {
            let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
            let directory = self.folder(parent)?;
            let now = std::time::SystemTime::now();
            // A note that changes while it is read is not kept under the
            // stamp of either text.
            let note = self
                .cached_note(&directory, name.as_ref(), path)?
                .ok_or(VaultError::NotRegularFile)?;
            let source = note.source();
            let file = FindIndex::read(FindFile {
                path,
                source: Some(source),
                modified: written(&note.stamp),
            });
            let settled = note.stamp != Stamp::NEVER && note.stamp.is_settled(now);
            Ok((note.stamp, settled, file, note.record(path, filter).pack()))
        };
        match read() {
            Ok((stamp, settled, file, record)) => ReadForDisk {
                stamp,
                settled,
                note: Ok((file, record)),
            },
            Err(error) => {
                let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
                let stamp = self
                    .folder(parent)
                    .and_then(|directory| Stamp::read(&directory, name));
                ReadForDisk {
                    stamp: stamp.unwrap_or(Stamp::NEVER),
                    settled: true,
                    note: Err(error),
                }
            }
        }
    }

    /// Notes, tables, drawings and bases this client may read that match,
    /// best first. Reads changed files for up to `budget` before it answers.
    pub fn find_notes(&self, request: &FindRequest, budget: Duration) -> Result<Found, VaultError> {
        let mut state = self.finder.lock();
        state.refresh(self, budget)?;
        let page = loop {
            match ask!(state, self, |search| search
                .find(request, |path| self.access.can_read(path)))
            {
                Some(page) => break page,
                None => state.refresh(self, budget)?,
            }
        }
        .map_err(|error| match error {
            pkm_retrieval::search::SearchError::InvalidCursor => VaultError::InvalidCursor,
            _ => VaultError::InvalidSearchCriteria,
        })?;
        Ok(Found {
            page,
            reading: state.reading(),
        })
    }

    /// Reads changed notes for up to `budget`, as a search does before it
    /// answers; how far it is, or None when all are read. For a host that
    /// has nothing to ask yet.
    pub fn read_ahead_for(&self, budget: Duration) -> Result<Option<Reading>, VaultError> {
        let mut state = self.finder.lock();
        state.refresh(self, budget)?;
        Ok(state.reading())
    }

    /// The types, tags and folders of the notes this client may read.
    pub fn search_choices(&self, budget: Duration) -> Result<Choices, VaultError> {
        let mut state = self.finder.lock();
        loop {
            state.refresh(self, budget)?;
            if let Some(choices) = ask!(state, self, |search| search
                .choices(|path| self.access.can_read(path)))
            {
                return Ok(choices);
            }
        }
    }

    /// The notes this client may read that are most like `path`: by meaning
    /// once a model has read them, else by their words. Changed notes are
    /// read first, a little at a time, so that a search meanwhile is answered.
    pub fn similar_notes(&self, path: &str, limit: usize) -> Result<Vec<SimilarHit>, VaultError> {
        self.finder.lock().refresh(self, PIECE)?;
        self.read_all()?;
        if self.is_large()? {
            if let Some(near) = self.near_to(path, limit)? {
                return Ok(near);
            }
            return self.like_by_words(path, limit);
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
        self.like_by_words(path, limit)
    }

    fn like_by_words(&self, path: &str, limit: usize) -> Result<Vec<SimilarHit>, VaultError> {
        loop {
            let mut state = self.finder.lock();
            if let Some(hits) = ask!(state, self, |search| search.similar_to(
                path,
                limit,
                |path| self.access.can_read(path)
            )) {
                return Ok(hits);
            }
            state.refresh(self, PIECE)?;
        }
    }

    /// Reads every note that waits, a little at a time.
    fn read_all(&self) -> Result<(), VaultError> {
        while {
            let mut state = self.finder.lock();
            state.read_waiting(self, PIECE)?;
            state.reading().is_some()
        } {
            std::thread::yield_now();
        }
        Ok(())
    }

    /// The same answer as [`Vault::graph`], from what is kept in memory: only
    /// changed notes are read. For a host that asks for every note it opens.
    /// The files are always looked through first, so that a link just written
    /// is there; reading is done a little at a time, so that a search
    /// meanwhile is answered.
    pub fn kept_graph(&self, options: &GraphOptions) -> Result<Graph, VaultError> {
        self.kept_graph_until(options, &|| false)
    }

    /// The same; ends with [`VaultError::Stopped`] soon after `stop` says so.
    pub fn kept_graph_until(
        &self,
        options: &GraphOptions,
        #[cfg_attr(not(feature = "disk-index"), allow(unused_variables))] stop: &(
             dyn Fn() -> bool + Sync
         ),
    ) -> Result<Graph, VaultError> {
        #[cfg(feature = "disk-index")]
        {
            // One after another: each needs the names of all notes, and a
            // question for every note that is opened must not add them up.
            let one = loop {
                if stop() {
                    return Err(VaultError::Stopped);
                }
                match self.graphs.try_lock() {
                    Ok(one) => break one,
                    Err(std::sync::TryLockError::Poisoned(one)) => break one.into_inner(),
                    Err(std::sync::TryLockError::WouldBlock) => {
                        std::thread::sleep(Duration::from_millis(3));
                    }
                }
            };
            if self.finish_reading_until(stop)?
                && let Some(notes) = self.kept_notes(None)?
            {
                let vault = self;
                let graph =
                    pkm_retrieval::graph::build_from(&KeptNotes { vault, notes, stop }, options);
                return if stop() {
                    Err(VaultError::Stopped)
                } else {
                    Ok(graph)
                };
            }
            drop(one);
        }
        self.finder.lock().walk(self)?;
        loop {
            let mut state = self.finder.lock();
            state.read_waiting(self, PIECE)?;
            if state.reading().is_none() && state.read_links(PIECE) {
                let Kept::Memory(memory) = &state.kept else {
                    drop(state);
                    return self.kept_graph_until(options, stop);
                };
                let Memory { index, links, .. } = &**memory;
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
        let words = {
            let mut state = self.finder.lock();
            loop {
                if let Some(words) = ask!(state, self, |search| search.plain_words(&request.query))
                {
                    break words;
                }
            }
        };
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
        // So does the look at all vectors, which are on the disk.
        let scores = match &query {
            None => None,
            Some(query) => Some(dense.reading().scores(query)?),
        };
        let mut state = self.finder.lock();
        let hits = match scores {
            None => Vec::new(),
            Some(scores) => loop {
                let found = ask!(state, self, |search| {
                    let nearest = state.read.iter().filter_map(|(number, note)| {
                        let long = note.passages.iter().enumerate();
                        let (passage, score) = long
                            .filter(|(_, slot)| *slot & BRIEF == 0)
                            .filter_map(|(at, slot)| Some((at, scores.get(*slot)?)))
                            .reduce(|best, one| if one.1 > best.1 { one } else { best })?;
                        Some((state.kept.path(number)?, passage, score))
                    });
                    search.by_meaning_at(
                        request,
                        nearest,
                        alone,
                        |path| self.access.can_read(path),
                        |path, text, passage| {
                            let passages = pkm_retrieval::find::model_passages(path, text);
                            Some(passages.get(*passage)?.range.clone())
                        },
                    )
                });
                if let Some(found) = found {
                    break found.map_err(|_| VaultError::InvalidSearchCriteria)?;
                }
            },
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
                let unread = (state.read.next..state.kept.numbers()).find(|number| {
                    state.read.get(*number).is_none() && state.kept.is_note(*number)
                });
                state.read.next = unread.unwrap_or_else(|| state.kept.numbers());
                let path = unread.and_then(|number| state.kept.path(number).map(str::to_owned));
                if path.is_none() && state.waiting.is_empty() && !state.pruned {
                    let read = state.read.iter().flat_map(|(_, note)| &note.passages);
                    dense.keep_only(read.map(|slot| slot & !BRIEF));
                    state.pruned = true;
                }
                path.map(|path| {
                    // A note that changed meanwhile is read again after the
                    // next walk; till then it has no passages.
                    let source = state.kept.text(&path, self).unwrap_or_else(|| "".into());
                    let passages = pkm_retrieval::find::model_passages(&path, &source);
                    (path, source, passages)
                })
            };
            let Some((path, source, passages)) = next else {
                break;
            };
            let chunks: Vec<&str> = passages.iter().map(|one| one.chunk.as_str()).collect();
            let slots = dense.slots_of(&chunks).map_err(io::Error::other)?;
            let vectors = dense.reading().vectors(&slots)?;
            let (sum, scale) = together(&vectors);
            let read = slots
                .iter()
                .zip(&passages)
                .map(|(slot, passage)| slot | if passage.brief { BRIEF } else { 0 })
                .collect();
            let mut state = self.finder.lock();
            // The model or the note may have changed meanwhile.
            if !self.dense().is_some_and(|now| Arc::ptr_eq(&now, &dense)) {
                break;
            }
            let now = state.kept.text(&path, self).unwrap_or_else(|| "".into());
            if now == source
                && let Some(number) = state.kept.number(&path)
                && state.kept.is_note(number)
                && let Some(mark) = state.kept.mark(number)
            {
                if state.is_large() {
                    state.near.clear();
                } else {
                    let vectors = Some(&*sum).filter(|sum| !sum.is_empty());
                    state.near.set(&path, vectors, dense.embedder.unrelated());
                }
                let note = ReadNoteOf {
                    passages: read,
                    mark,
                    scale,
                };
                state.read.insert(number, note);
            }
            drop(state);
            if started.elapsed() >= budget {
                break;
            }
        }
        dense.write();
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

    /// Whether there are too many notes to read or compare them all for one
    /// answer.
    pub(crate) fn is_large(&self) -> Result<bool, VaultError> {
        let mut state = self.finder.lock();
        if state.walked.is_none() {
            state.walk(self)?;
        }
        Ok(state.is_large())
    }

    /// The notes that hold most of the words of `query`, and with the model
    /// those nearest to it in meaning. See [`Search::likely`].
    pub(crate) fn likely_notes(
        &self,
        query: &str,
        criteria: &pkm_retrieval::search::SearchCriteria,
        mode: pkm_retrieval::search::SearchMode,
    ) -> Result<Likely, VaultError> {
        let readable = |path: &str| self.access.can_read(path);
        let mut state = self.finder.lock();
        let (mut paths, frequency) = loop {
            state.refresh(self, PIECE)?;
            if let Some(found) = ask!(state, self, |search| search
                .likely(query, criteria, LIKELY, readable))
            {
                break found;
            }
        };
        let notes = state.kept.note_count();
        drop(state);
        if mode == pkm_retrieval::search::SearchMode::Hybrid
            && let Some(dense) = self.dense()
            && let Ok(query) = dense.embedder.embed_query(query)
        {
            let scores = dense.reading().scores(&query)?;
            let state = self.finder.lock();
            let mut near: Vec<(f32, &str)> = state
                .read
                .iter()
                .filter_map(|(number, note)| {
                    let near = note
                        .passages
                        .iter()
                        .filter_map(|slot| scores.get(slot & !BRIEF));
                    let path = state.kept.path(number).filter(|path| readable(path))?;
                    Some((near.reduce(f32::max)?, path))
                })
                .collect();
            near.sort_unstable_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(b.1)));
            // None when the index began again: then the words have to do.
            let near = match &state.kept {
                Kept::Memory(memory) => {
                    fitting(&near, |path| Search(&memory.index).fits(path, criteria))
                }
                #[cfg(feature = "disk-index")]
                Kept::Disk(index) => {
                    let text =
                        |path: &str, stamp: &[u8; Stamp::BYTES]| self.text_under(path, stamp);
                    index
                        .ask(&text, |shelf| {
                            fitting(&near, |path| Search(shelf).fits(path, criteria))
                        })
                        .unwrap_or_default()
                }
            };
            let known: std::collections::HashSet<String> = paths.iter().cloned().collect();
            paths.extend(near.into_iter().filter(|path| !known.contains(path)));
        }
        Ok(Likely {
            paths,
            notes,
            frequency,
        })
    }

    /// The notes most like the one at `path` in meaning, when they are too many
    /// to be compared with each other beforehand. None as in [`Self::near_pairs`].
    fn near_to(&self, path: &str, limit: usize) -> Result<Option<Vec<SimilarHit>>, VaultError> {
        let Some(dense) = self.dense().filter(|_| self.meaning_ready()) else {
            return Ok(None);
        };
        let slots: Vec<u32> = {
            let state = self.finder.lock();
            let number = state
                .kept
                .number(path)
                .filter(|_| self.access.can_read(path));
            let Some(note) = number.and_then(|number| state.read.get(number)) else {
                return Ok(Some(Vec::new()));
            };
            note.passages.iter().map(|slot| slot & !BRIEF).collect()
        };
        let reading = dense.reading();
        let (mut sum, scale) = together(&reading.vectors(&slots)?);
        sum.iter_mut().for_each(|value| *value *= scale);
        let scores = reading.scores(&sum)?;
        let floor = dense.embedder.unrelated();
        let state = self.finder.lock();
        let mut near: Vec<(f32, &str)> = state
            .read
            .iter()
            .filter_map(|(number, note)| {
                let parts = note
                    .passages
                    .iter()
                    .filter_map(|slot| scores.get(slot & !BRIEF));
                let score = parts.sum::<f32>() * note.scale;
                let other = state.kept.path(number)?;
                (score >= floor && other != path && self.access.can_read(other))
                    .then_some((score, other))
            })
            .collect();
        near.sort_unstable_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(b.1)));
        let hits = near
            .into_iter()
            .take(limit)
            .map(|(score, path)| SimilarHit {
                path: path.to_owned(),
                score: pkm_retrieval::similar::shown(score, floor),
            });
        Ok(Some(hits.collect()))
    }

    /// The pairs among some notes, as [`Self::near_pairs`] gives them.
    pub(crate) fn near_pairs_of(
        &self,
        options: &SimilarOptions,
        paths: &[String],
    ) -> Result<Option<Vec<SimilarPair>>, VaultError> {
        let Some(dense) = self.dense().filter(|_| self.meaning_ready()) else {
            return Ok(None);
        };
        let of: Vec<(&String, Vec<u32>)> = {
            let state = self.finder.lock();
            let read = |path| state.read.get(state.kept.number(path)?);
            paths
                .iter()
                .filter_map(|path| {
                    let passages = read(path)?.passages.iter();
                    Some((path, passages.map(|slot| slot & !BRIEF).collect()))
                })
                .collect()
        };
        let (reading, floor) = (dense.reading(), dense.embedder.unrelated());
        let mut near = NearNotes::default();
        for (path, slots) in of {
            let vectors = reading.vectors(&slots)?;
            near.set(path, vectors.iter().map(Vec::as_slice), floor);
        }
        Ok(Some(
            near.pairs(options, floor, |path| self.access.can_read(path)),
        ))
    }

    /// Whether the model has read every note this process knows of.
    pub fn meaning_ready(&self) -> bool {
        let state = self.finder.lock();
        let read = state.read_by_model();
        self.dense().is_some() && read.done == read.total && state.walked.is_some()
    }
}

/// What the index on the disk adds to a vault.
#[cfg(feature = "disk-index")]
mod on_disk {
    use crate::note_cache::KeptRecord;
    use std::path::{Path, PathBuf};

    use pkm_retrieval::graph;

    use super::*;

    /// How much of the notes stays in memory beside the index on the disk.
    const ROOM: usize = 128 << 20;

    /// A note the index on the disk knows, with its number there.
    pub(crate) struct KeptPath {
        pub(crate) path: Box<str>,
        number: u32,
        /// Another one when the file is.
        pub(crate) mark: u64,
    }

    /// Notes for the graph, read from the disk one after another.
    pub(super) struct KeptNotes<'v> {
        pub(super) vault: &'v Vault,
        pub(super) notes: Vec<KeptPath>,
        pub(super) stop: &'v (dyn Fn() -> bool + Sync),
    }

    impl graph::Notes for KeptNotes<'_> {
        fn count(&self) -> usize {
            self.notes.len()
        }
        fn path(&self, at: usize) -> &str {
            &self.notes[at].path
        }
        fn read(&self, at: usize, visit: &mut dyn FnMut(&[String], &[graph::Link])) {
            if let Ok(Some(note)) = self.vault.facts(&self.notes[at]) {
                let links = note.links.to_vec();
                let links = graph::with_property_links(links, note.properties());
                visit(note.tags(), &links);
            }
        }
        fn text(&self, at: usize) -> Option<Arc<str>> {
            let note = self.vault.facts(&self.notes[at]).ok()??;
            self.vault.text_of(&self.notes[at].path, &note)
        }
        fn stopped(&self) -> bool {
            (self.stop)()
        }
    }

    impl Vault {
        /// Keeps the search index in `dir`, a folder of this vault alone in
        /// the app's own data, so that the next start reads changed notes
        /// only. It is shared with every view of this vault. Without it, or
        /// when `dir` cannot be used, everything is in memory. It is opened
        /// by the first search.
        pub fn keep_index(&self, dir: &Path) -> io::Result<()> {
            // Whatever part of it is there tells where it leads.
            let real = dir
                .ancestors()
                .find_map(|part| Some((part, part.canonicalize().ok()?)))
                .map(|(part, real)| {
                    let rest = dir.strip_prefix(part).unwrap_or(Path::new(""));
                    real.join(rest)
                })
                .ok_or(io::ErrorKind::NotFound)?;
            if real.starts_with(self.root_path.canonicalize()?) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "the search index cannot be kept inside the vault",
                ));
            }
            self.note_cache.limit(ROOM);
            self.note_cache.clear();
            *self.finder.lock() = State {
                unopened: Some((dir.to_owned(), self.task_filter().unwrap_or_default())),
                ..State::default()
            };
            Ok(())
        }

        /// The folder the search index is kept in, if it is on the disk.
        pub fn index_dir(&self) -> Option<PathBuf> {
            match &self.finder.lock().kept {
                Kept::Disk(index) => Some(index.dir().to_owned()),
                Kept::Memory(_) => None,
            }
        }

        /// Writes what the search index has not written yet. For a host
        /// before it closes a vault: what is not written is read again.
        pub fn save_index(&self) {
            self.finder.lock().settle(self, true);
        }

        /// Forgets the search index and lets it be built again.
        pub fn rebuild_index(&self) -> io::Result<()> {
            let mut state = self.finder.lock();
            state.repairs = 0;
            state.begin_again(self)
        }

        /// Looks through the file of the index for damage, once a week, and
        /// has it built again if there is any. For a thread that has time.
        pub fn check_index(&self, stop: &dyn Fn() -> bool) -> io::Result<()> {
            let Some(dir) = self.index_dir().filter(|dir| disk_index::is_check_due(dir)) else {
                return Ok(());
            };
            if DiskIndex::check(&dir, stop)? {
                if !stop() {
                    disk_index::checked(&dir)?;
                }
                return Ok(());
            }
            self.rebuild_index()
        }

        /// How far reading is, without reading on; None when it is done.
        pub fn index_reading(&self) -> Option<Reading> {
            self.finder.lock().reading()
        }

        /// How many texts were read into the index, test builds only.
        #[cfg(feature = "fill-counters")]
        #[doc(hidden)]
        pub fn indexed_texts_for_tests(&self) -> u64 {
            self.finder.lock().texts
        }

        /// The next question looks at the files again, test builds only: after
        /// a slow walk one is answered by the names of before for a while.
        #[cfg(feature = "fill-counters")]
        #[doc(hidden)]
        pub fn walk_again_for_tests(&self) {
            self.finder.lock().walked = None;
        }

        /// From now on a vault with more files is a large one, test builds only.
        #[cfg(feature = "fill-counters")]
        #[doc(hidden)]
        pub fn large_from_for_tests(&self, files: usize) {
            self.finder.lock().compared = Some(files);
        }

        /// Reads what changed, if the index is on the disk; else false.
        pub(crate) fn finish_reading(&self) -> Result<bool, VaultError> {
            self.finish_reading_until(&|| false)
        }

        /// The same, until `stop` says that nobody waits for it any more.
        pub(crate) fn finish_reading_until(
            &self,
            stop: &(dyn Fn() -> bool + Sync),
        ) -> Result<bool, VaultError> {
            {
                let mut state = self.finder.lock();
                if matches!(state.kept, Kept::Memory(_)) {
                    return Ok(false);
                }
                state.walk(self)?;
            }
            while {
                if stop() {
                    return Err(VaultError::Stopped);
                }
                let mut state = self.finder.lock();
                // A note that cannot be read is found by its name only.
                let _ = state.read_waiting(self, PIECE);
                !state.waiting.is_empty()
            } {
                std::thread::yield_now();
            }
            Ok(true)
        }

        /// The notes this client may read, by path, as the files are now;
        /// None when the index is in memory. With `tasks` those that have
        /// tasks under this filter, if the index has it.
        pub(crate) fn kept_notes(
            &self,
            tasks: Option<&str>,
        ) -> Result<Option<Vec<KeptPath>>, VaultError> {
            if !self.finish_reading()? {
                return Ok(None);
            }
            let state = self.finder.lock();
            let Kept::Disk(index) = &state.kept else {
                return Ok(None);
            };
            if tasks.is_some_and(|filter| filter != index.filter()) {
                return Ok(None);
            }
            let mut notes: Vec<KeptPath> = (0..index.numbers())
                .filter_map(|number| Some((number, index.card(number)?)))
                .filter(|(_, card)| card.is_note() && (tasks.is_none() || card.has_tasks()))
                .filter(|(_, card)| self.access.can_read(card.path()))
                .map(|(number, card)| KeptPath {
                    path: card.path().into(),
                    number,
                    mark: state.kept.mark(number).unwrap_or(0),
                })
                .collect();
            notes.sort_unstable_by(|a, b| a.path.cmp(&b.path));
            Ok(Some(notes))
        }

        /// The tags of the notes this client may read, as the files are now;
        /// None when the index is in memory.
        pub(crate) fn kept_tags(&self) -> Result<Option<Vec<Tagged>>, VaultError> {
            let Some(notes) = self.kept_notes(None)? else {
                return Ok(None);
            };
            let state = self.finder.lock();
            let Kept::Disk(index) = &state.kept else {
                return Ok(None);
            };
            // Many notes have the same few.
            let mut lists: std::collections::HashSet<Arc<[String]>> = Default::default();
            Ok(Some(
                notes
                    .into_iter()
                    .filter_map(|note| {
                        let card = index.card(index.number(&note.path)?)?;
                        let tags: Vec<String> = card.tags().map(str::to_owned).collect();
                        let tags = match lists.get(&tags[..]) {
                            Some(known) => Arc::clone(known),
                            None => {
                                let tags: Arc<[String]> = tags.into();
                                lists.insert(Arc::clone(&tags));
                                tags
                            }
                        };
                        Some((note.path, tags))
                    })
                    .collect(),
            ))
        }

        /// What the index on the disk has of these files, as they were under
        /// these stamps; None for each it does not have.
        pub(crate) fn kept_records<'a>(
            &self,
            wanted: impl Iterator<Item = (&'a str, &'a Stamp)>,
        ) -> Vec<Option<KeptRecord>> {
            let mut state = self.finder.lock();
            let mut found = Vec::new();
            for (path, stamp) in wanted {
                let Kept::Disk(index) = &state.kept else {
                    return Vec::new();
                };
                let number = index
                    .number(path)
                    .filter(|number| index.is_current(*number, stamp));
                match number.map_or(Ok(None), |number| index.packed_record(number)) {
                    Ok(record) => found.push(record.map(KeptRecord)),
                    Err(trouble) => {
                        state.repair(self, trouble);
                        return Vec::new();
                    }
                }
            }
            found
        }

        /// What is known of a note without its text; None when it is gone.
        pub(crate) fn facts(&self, note: &KeptPath) -> Result<Option<Arc<ParsedNote>>, VaultError> {
            let known = {
                let mut state = self.finder.lock();
                state.facts(self, note.number, &note.path)
            };
            if known.is_some() {
                return Ok(known);
            }
            // It changed since, or cannot be read.
            let (parent, name) = note.path.rsplit_once('/').unwrap_or(("", &note.path));
            match self.folder(parent) {
                Ok(directory) => self.cached_note(&directory, name.as_ref(), &note.path),
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
                Err(error) => Err(error.into()),
            }
        }

        /// The same for the note at `path`, if it has this stamp.
        pub(crate) fn kept_facts(&self, path: &str, stamp: &Stamp) -> Option<Arc<ParsedNote>> {
            let mut state = self.finder.lock();
            let Kept::Disk(index) = &state.kept else {
                return None;
            };
            let number = index
                .number(path)
                .filter(|number| index.is_current(*number, stamp))?;
            state.facts(self, number, path)
        }
    }

    impl State {
        fn facts(&mut self, vault: &Vault, number: u32, path: &str) -> Option<Arc<ParsedNote>> {
            let Kept::Disk(index) = &self.kept else {
                return None;
            };
            index.card(number).filter(|card| card.path() == path)?;
            let stamp = Stamp::from_bytes(&index.table().stamp(number)?)?;
            if stamp == Stamp::NEVER {
                return None;
            }
            if let Some(known) = vault.note_cache.get(path, stamp) {
                return Some(known);
            }
            match index.record_of(number) {
                Ok(record) => {
                    let note = Arc::new(ParsedNote::of_record(record?, stamp, index.filter()));
                    vault.note_cache.offer(path, &note);
                    Some(note)
                }
                Err(trouble) => {
                    self.repair(vault, trouble);
                    None
                }
            }
        }
    }
}

#[cfg(feature = "disk-index")]
use on_disk::KeptNotes;
#[cfg(feature = "disk-index")]
pub(crate) use on_disk::KeptPath;

#[cfg(not(feature = "disk-index"))]
impl Vault {
    pub(crate) fn finish_reading(&self) -> Result<bool, VaultError> {
        Ok(false)
    }

    pub(crate) fn finish_reading_until(
        &self,
        _: &(dyn Fn() -> bool + Sync),
    ) -> Result<bool, VaultError> {
        Ok(false)
    }

    pub(crate) fn kept_records<'a>(
        &self,
        _: impl Iterator<Item = (&'a str, &'a Stamp)>,
    ) -> Vec<Option<crate::note_cache::KeptRecord>> {
        Vec::new()
    }
}

impl Vault {
    /// The text of `note`, which a scan got for `path`, if the file still has it.
    pub(crate) fn text_of(
        &self,
        path: &str,
        note: &crate::note_cache::ParsedNote,
    ) -> Option<Arc<str>> {
        if let Some(text) = note.text() {
            return Some(Arc::clone(text));
        }
        let (text, after) = self.load_for_search(path).ok()?;
        // A stamp can lie (a copy put back with its old time); what was taken
        // from other text must not be laid over this one.
        let same = || pkm_core::Revision::of(text.as_bytes()).to_string() == *note.revision;
        (after == note.stamp && same()).then_some(text)
    }
}

#[cfg(all(test, feature = "disk-index"))]
mod tests {
    use super::*;
    use crate::disk_index::NoteRecord;
    use crate::note_cache::ParsedNote;

    /// The places of links and tasks belong to the text they were read from.
    #[test]
    fn a_text_is_given_only_for_what_was_read_from_it() {
        let folder = tempfile::tempdir().unwrap();
        std::fs::write(folder.path().join("A.md"), "\u{feff}é [[B]]\n").unwrap();
        let vault = Vault::open(folder.path()).unwrap();
        let (text, stamp) = vault.load_for_search("A.md").unwrap();
        let read_from = |revision: String| {
            let record = NoteRecord {
                revision,
                tags: Vec::new(),
                links: Vec::new(),
                properties: Default::default(),
                tasks: Vec::new(),
            };
            vault.text_of("A.md", &ParsedNote::of_record(record, stamp, ""))
        };
        let now = vault.read_note("A.md").unwrap().revision().to_string();
        assert_eq!(read_from(now), Some(text));
        let before = pkm_core::Revision::of(b"[[Old]] \n").to_string();
        assert_eq!(read_from(before), None);
    }
}

#[cfg(test)]
mod walk_tests {
    use super::*;

    #[test]
    fn a_small_vault_is_looked_at_again_although_the_computer_was_busy() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::open(dir.path()).unwrap();
        let found = |query: &str| {
            let request = FindRequest {
                query: query.to_owned(),
                ..FindRequest::default()
            };
            let found = vault.find_notes(&request, Duration::from_secs(30)).unwrap();
            found.page.hits.len()
        };
        assert_eq!(found("seal"), 0);
        vault.finder.lock().walked = Some((Instant::now(), Duration::from_millis(200)));
        std::fs::write(dir.path().join("Pump.md"), "The seal leaks.\n").unwrap();
        assert_eq!(found("seal"), 1);
    }
}
