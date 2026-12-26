//! What a base knows of every file of a vault, packed: about as many bytes as
//! the words in it, so that a vault of a million files fits into memory. A row
//! is unpacked for the moment it is looked at, and only the parts asked for.
//!
//! Rows never change in place. [`Rows`] is cheap to clone, and a clone keeps
//! what it saw while the original goes on: a view that is being scrolled does
//! not shift under its reader.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hasher};
use std::ops::Range;
use std::sync::{Arc, OnceLock};

use serde_json::{Map, Number, Value as Json};

use super::{CachedNote, Files, NoteInput, RowRef};

/// The question was withdrawn, or a newer one took its place.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stopped;

/// Rows in one piece. A piece is what one thread takes at a time, and what is
/// written again when one of its rows changes.
const PIECE: usize = 1024;

// ---------------------------------------------------------------------------
// Bytes

fn put_number(out: &mut Vec<u8>, mut number: u64) {
    while number >= 0x80 {
        out.push(number as u8 | 0x80);
        number >>= 7;
    }
    out.push(number as u8);
}

fn put_text(out: &mut Vec<u8>, text: &str) {
    put_number(out, text.len() as u64);
    out.extend_from_slice(text.as_bytes());
}

/// Writes what `fill` does with its length before it, so that it can be
/// passed over.
fn put_sized(out: &mut Vec<u8>, fill: impl FnOnce(&mut Vec<u8>)) {
    let mut part = Vec::new();
    fill(&mut part);
    put_number(out, part.len() as u64);
    out.extend_from_slice(&part);
}

const NULL: u8 = 0;
const FALSE: u8 = 1;
const TRUE: u8 = 2;
const WHOLE: u8 = 3;
const NEGATIVE: u8 = 4;
const REAL: u8 = 5;
const TEXT: u8 = 6;
const LIST: u8 = 7;
const OBJECT: u8 = 8;

fn put_value(out: &mut Vec<u8>, value: &Json) {
    match value {
        Json::Null => out.push(NULL),
        Json::Bool(false) => out.push(FALSE),
        Json::Bool(true) => out.push(TRUE),
        Json::Number(number) => {
            if let Some(whole) = number.as_u64() {
                out.push(WHOLE);
                put_number(out, whole);
            } else if let Some(negative) = number.as_i64() {
                out.push(NEGATIVE);
                put_number(out, negative.unsigned_abs());
            } else {
                out.push(REAL);
                out.extend_from_slice(&number.as_f64().unwrap_or(f64::NAN).to_le_bytes());
            }
        }
        Json::String(text) => {
            out.push(TEXT);
            put_text(out, text);
        }
        Json::Array(items) => {
            out.push(LIST);
            put_number(out, items.len() as u64);
            for item in items {
                put_value(out, item);
            }
        }
        Json::Object(object) => {
            out.push(OBJECT);
            put_number(out, object.len() as u64);
            for (key, item) in object {
                put_text(out, key);
                put_value(out, item);
            }
        }
    }
}

/// Reads what this module wrote; anything else would be a mistake here, and
/// ends as nothing rather than as a panic.
#[derive(Clone, Copy)]
struct In<'a>(&'a [u8]);

impl<'a> In<'a> {
    fn take(&mut self, count: usize) -> &'a [u8] {
        let (part, rest) = self.0.split_at(count.min(self.0.len()));
        self.0 = rest;
        part
    }

    fn number(&mut self) -> u64 {
        let mut number = 0;
        for shift in (0..64).step_by(7) {
            let Some((byte, rest)) = self.0.split_first() else {
                break;
            };
            self.0 = rest;
            number |= u64::from(byte & 0x7f) << shift;
            if byte & 0x80 == 0 {
                break;
            }
        }
        number
    }

    fn eight(&mut self) -> [u8; 8] {
        self.take(8).try_into().unwrap_or_default()
    }

    fn part(&mut self) -> &'a [u8] {
        let length = self.number() as usize;
        self.take(length)
    }

    fn text(&mut self) -> &'a str {
        std::str::from_utf8(self.part()).unwrap_or_default()
    }

    fn texts(self, into: &mut Vec<String>) {
        let mut rest = self;
        while !rest.0.is_empty() {
            into.push(rest.text().to_owned());
        }
    }

    fn value(&mut self) -> Json {
        match self.take(1).first().copied().unwrap_or(NULL) {
            FALSE => Json::Bool(false),
            TRUE => Json::Bool(true),
            WHOLE => Json::Number(self.number().into()),
            NEGATIVE => Json::Number((self.number() as i64).wrapping_neg().into()),
            REAL => {
                Number::from_f64(f64::from_le_bytes(self.eight())).map_or(Json::Null, Json::Number)
            }
            TEXT => Json::String(self.text().to_owned()),
            LIST => {
                let count = self.number();
                Json::Array((0..count).map(|_| self.value()).collect())
            }
            OBJECT => {
                let count = self.number();
                Json::Object(
                    (0..count)
                        .map(|_| (self.text().to_owned(), self.value()))
                        .collect(),
                )
            }
            _ => Json::Null,
        }
    }
}

/// A property's value as it is packed, for who only counts.
#[derive(Clone, Copy)]
pub(super) struct PackedValue<'a>(In<'a>);

pub(super) enum Shape<'a> {
    Nothing,
    Bool,
    Number,
    Text(&'a str),
    List,
    Object,
}

impl<'a> PackedValue<'a> {
    pub(super) fn shape(mut self) -> Shape<'a> {
        match self.0.take(1).first().copied().unwrap_or(NULL) {
            NULL => Shape::Nothing,
            FALSE | TRUE => Shape::Bool,
            TEXT => Shape::Text(self.0.text()),
            LIST => Shape::List,
            OBJECT => Shape::Object,
            _ => Shape::Number,
        }
    }

    /// The texts of a list, or the text itself.
    pub(super) fn texts(mut self, visit: &mut impl FnMut(&'a str)) {
        match self.0.take(1).first().copied().unwrap_or(NULL) {
            TEXT => visit(self.0.text()),
            LIST => {
                for _ in 0..self.0.number() {
                    let here = self.0;
                    self.0.value_passed();
                    let length = here.0.len() - self.0.0.len();
                    if let Shape::Text(text) = PackedValue(In(&here.0[..length])).shape() {
                        visit(text);
                    }
                }
            }
            _ => {}
        }
    }
}

impl In<'_> {
    /// Passes over a value without making it.
    fn value_passed(&mut self) {
        match self.take(1).first().copied().unwrap_or(NULL) {
            WHOLE | NEGATIVE => {
                self.number();
            }
            REAL => {
                self.take(8);
            }
            TEXT => {
                self.part();
            }
            LIST => {
                for _ in 0..self.number() {
                    self.value_passed();
                }
            }
            OBJECT => {
                for _ in 0..self.number() {
                    self.part();
                    self.value_passed();
                }
            }
            _ => {}
        }
    }
}

// ---------------------------------------------------------------------------
// Pieces

/// Some rows, one after another.
#[derive(Default)]
struct Piece {
    bytes: Vec<u8>,
    /// Where each row begins, and where the last one ends.
    at: Vec<u32>,
    /// The names of the properties in it.
    names: Vec<Box<str>>,
}

const NO_TIME: i64 = i64::MIN;

impl Piece {
    fn len(&self) -> usize {
        self.at.len().saturating_sub(1)
    }

    fn row(&self, at: usize) -> In<'_> {
        match (self.at.get(at), self.at.get(at + 1)) {
            (Some(from), Some(to)) => In(&self.bytes[*from as usize..*to as usize]),
            _ => In(&[]),
        }
    }
}

/// Packs rows into pieces.
#[derive(Default)]
pub struct Packer {
    full: Vec<Piece>,
    piece: Piece,
    names: HashMap<Box<str>, u32>,
}

impl Packer {
    /// Adds a file. `mark` says which state of it this is; 0 is one that is
    /// never the same again.
    pub fn add(&mut self, note: &CachedNote<'_>, mark: u64) {
        if self.piece.len() == PIECE {
            self.close();
        }
        if self.piece.at.is_empty() {
            self.piece.at.push(0);
        }
        let out = &mut self.piece.bytes;
        out.extend_from_slice(&mark.to_le_bytes());
        out.extend_from_slice(&note.size.to_le_bytes());
        out.extend_from_slice(&note.mtime_ms.unwrap_or(NO_TIME).to_le_bytes());
        out.extend_from_slice(&note.ctime_ms.unwrap_or(NO_TIME).to_le_bytes());
        put_text(out, note.path);
        for texts in [note.tags, note.links, note.embeds] {
            put_sized(out, |out| {
                for text in texts {
                    put_text(out, text);
                }
            });
        }
        for (name, value) in note.properties {
            let number = match self.names.get(name.as_str()) {
                Some(number) => *number,
                None => {
                    let number = self.piece.names.len() as u32;
                    self.piece.names.push(name.as_str().into());
                    self.names.insert(name.as_str().into(), number);
                    number
                }
            };
            put_number(out, u64::from(number));
            put_sized(out, |out| put_value(out, value));
        }
        let end = self.piece.bytes.len() as u32;
        self.piece.at.push(end);
    }

    /// Adds a file from its text, as a web page has it.
    pub fn add_text(&mut self, note: &NoteInput, mark: u64) {
        let mut owned = super::ParsedRows::with_capacity(1);
        let rows = RowRef::from_inputs(std::slice::from_ref(note), &mut owned);
        for row in &rows {
            self.add(&cached(row), mark);
        }
    }

    fn close(&mut self) {
        let mut piece = std::mem::take(&mut self.piece);
        self.names.clear();
        piece.bytes.shrink_to_fit();
        piece.at.shrink_to_fit();
        self.full.push(piece);
    }

    fn finish(mut self) -> Vec<Piece> {
        if self.piece.len() > 0 {
            self.close();
        }
        self.full
    }
}

fn cached<'a>(row: &RowRef<'a>) -> CachedNote<'a> {
    CachedNote {
        path: row.path,
        size: row.size,
        mtime_ms: row.mtime,
        ctime_ms: row.ctime,
        properties: row.properties,
        tags: row.tags,
        links: row.links,
        embeds: row.embeds,
    }
}

// ---------------------------------------------------------------------------
// Rows

/// Which parts of a row are unpacked.
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct Needs {
    /// Every property, not only `names`.
    pub(super) all: bool,
    pub(super) names: std::collections::BTreeSet<String>,
    pub(super) tags: bool,
    pub(super) links: bool,
    pub(super) embeds: bool,
}

impl Needs {
    pub(super) fn everything() -> Self {
        Self {
            all: true,
            tags: true,
            links: true,
            embeds: true,
            ..Self::default()
        }
    }
}

/// The unpacked parts of one row; used again for the next.
#[derive(Default)]
pub(super) struct Loaded {
    pub(super) properties: Map<String, Json>,
    pub(super) tags: Vec<String>,
    pub(super) links: Vec<String>,
    pub(super) embeds: Vec<String>,
}

/// Every file of a vault as its bases see it: notes first, each by path.
#[derive(Clone, Default)]
pub struct Rows {
    pieces: Vec<Arc<Piece>>,
    /// Rows of each piece that are still there.
    live: Vec<u32>,
    /// The slots of the rows, in order.
    order: Arc<Vec<u32>>,
    /// The slots by file name, then path; made when a view first sorts.
    names: Arc<OnceLock<ByName>>,
    lookup: Arc<OnceLock<Lookup>>,
    /// Counts the changes.
    version: u64,
}

pub(super) struct ByName {
    pub(super) order: Vec<u32>,
    /// The place of each slot in `order`.
    pub(super) rank: Vec<u32>,
}

/// Who is called what, and who links to that: hashes of the names, each with
/// the place of its row in the order.
struct Lookup {
    names: Vec<(u64, u32)>,
    links: Vec<(u64, u32)>,
}

fn is_note(path: &[u8]) -> bool {
    path.len() > 3 && path[path.len() - 3..].eq_ignore_ascii_case(b".md")
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn hash(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    hasher.write(text.as_bytes());
    hasher.finish()
}

/// A link target or a name, so that all that name the same file are alike.
fn name_key(text: &str) -> u64 {
    hash(&text.trim().trim_end_matches(".md").to_ascii_lowercase())
}

/// `total` things in pieces of `size`, on several threads when there are many;
/// the answers in order.
pub(super) fn in_pieces<T: Send>(
    total: usize,
    size: usize,
    stop: &(dyn Fn() -> bool + Sync),
    work: impl Fn(Range<usize>) -> T + Sync,
) -> Result<Vec<T>, Stopped> {
    let pieces = total.div_ceil(size);
    let range = |piece: usize| piece * size..total.min((piece + 1) * size);
    #[cfg(not(target_family = "wasm"))]
    {
        // The rest of the machine keeps a core.
        let threads = std::thread::available_parallelism()
            .map_or(1, |cores| cores.get().saturating_sub(1))
            .clamp(1, 8)
            .min(pieces);
        if threads > 1 && total > 4 * PIECE {
            let next = std::sync::atomic::AtomicUsize::new(0);
            let run = || {
                let mut done = Vec::new();
                loop {
                    let piece = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    if piece >= pieces || stop() {
                        return done;
                    }
                    done.push((piece, work(range(piece))));
                }
            };
            let mut done: Vec<(usize, T)> = std::thread::scope(|scope| {
                let others: Vec<_> = (1..threads).map(|_| scope.spawn(run)).collect();
                let mut done = run();
                for other in others {
                    match other.join() {
                        Ok(part) => done.extend(part),
                        Err(panic) => std::panic::resume_unwind(panic),
                    }
                }
                done
            });
            if done.len() < pieces {
                return Err(Stopped);
            }
            done.sort_unstable_by_key(|(piece, _)| *piece);
            return Ok(done.into_iter().map(|(_, answer)| answer).collect());
        }
    }
    (0..pieces)
        .map(|piece| {
            if stop() {
                Err(Stopped)
            } else {
                Ok(work(range(piece)))
            }
        })
        .collect()
}

/// Sorts by `compare`, on several threads when there are many; equal ones keep their order.
pub(super) fn sort<T: Copy + Send + Sync>(
    items: &mut Vec<T>,
    stop: &(dyn Fn() -> bool + Sync),
    compare: impl Fn(&T, &T) -> Ordering + Sync,
) -> Result<(), Stopped> {
    const ENOUGH: usize = 32 * PIECE;
    let size = items.len().div_ceil(4).max(ENOUGH);
    let mut runs: Vec<Vec<T>> = in_pieces(items.len(), size, stop, |range| {
        let mut run = items[range].to_vec();
        run.sort_by(&compare);
        run
    })?;
    // Neighbours are merged, so equal ones stay in order.
    while runs.len() > 1 {
        runs = in_pieces(runs.len(), 2, stop, |pair| {
            let [left, right] = &runs[pair.clone()] else {
                return runs[pair.start].clone();
            };
            let mut merged = Vec::with_capacity(left.len() + right.len());
            let (mut a, mut b) = (0, 0);
            while a < left.len() && b < right.len() {
                if compare(&left[a], &right[b]).is_le() {
                    merged.push(left[a]);
                    a += 1;
                } else {
                    merged.push(right[b]);
                    b += 1;
                }
            }
            merged.extend_from_slice(&left[a..]);
            merged.extend_from_slice(&right[b..]);
            merged
        })?;
    }
    *items = runs.pop().unwrap_or_default();
    Ok(())
}

impl Rows {
    /// The rows of these notes, given with their text.
    pub fn of_notes(notes: &[NoteInput]) -> Self {
        let mut packer = Packer::default();
        for note in notes {
            packer.add_text(note, 0);
        }
        let mut rows = Self::default();
        rows.change(&[], [packer]);
        rows
    }

    pub fn len(&self) -> usize {
        self.order.len()
    }

    pub fn is_empty(&self) -> bool {
        self.order.is_empty()
    }

    /// Another number after every change.
    pub fn version(&self) -> u64 {
        self.version
    }

    pub(super) fn order(&self) -> &[u32] {
        &self.order
    }

    /// How many slots there are, those of rows that are gone included.
    pub(super) fn slots(&self) -> usize {
        self.pieces.len() * PIECE
    }

    /// About how many bytes the rows take.
    pub fn bytes(&self) -> usize {
        self.pieces
            .iter()
            .map(|piece| piece.bytes.len() + 4 * piece.at.len())
            .sum::<usize>()
            + 4 * self.order.len()
    }

    fn raw(&self, slot: u32) -> In<'_> {
        self.pieces
            .get(slot as usize / PIECE)
            .map_or(In(&[]), |piece| piece.row(slot as usize % PIECE))
    }

    fn path_bytes(&self, slot: u32) -> &[u8] {
        let mut row = self.raw(slot);
        row.take(32);
        row.part()
    }

    pub(super) fn path(&self, slot: u32) -> &str {
        std::str::from_utf8(self.path_bytes(slot)).unwrap_or_default()
    }

    /// The paths of all files, notes first.
    pub fn paths(&self) -> impl Iterator<Item = &str> {
        self.order.iter().map(|slot| self.path(*slot))
    }

    /// Which state of the file at `path` this is; None when it is not here.
    pub fn mark(&self, path: &str) -> Option<u64> {
        self.known(path).map(|(_, mark)| mark)
    }

    /// The place of the file at `path` in the order of [`Self::paths`], and
    /// which state of it this is.
    pub fn known(&self, path: &str) -> Option<(usize, u64)> {
        let at = self.place(&self.order, path.as_bytes()).ok()?;
        Some((at, u64::from_le_bytes(self.raw(self.order[at]).eight())))
    }

    /// The path at a place of the order.
    pub fn path_at(&self, at: usize) -> Option<&str> {
        self.order.get(at).map(|slot| self.path(*slot))
    }

    /// The place of `path` in the order, or where it would be.
    fn place(&self, order: &[u32], path: &[u8]) -> Result<usize, usize> {
        let key = |path: &[u8]| !is_note(path);
        order.binary_search_by(|slot| {
            let other = self.path_bytes(*slot);
            key(other).cmp(&key(path)).then_with(|| other.cmp(path))
        })
    }

    pub(super) fn slot(&self, path: &str) -> Option<u32> {
        self.place(&self.order, path.as_bytes())
            .ok()
            .map(|at| self.order[at])
    }

    /// Takes the files at `gone` out and the packed ones in, in place of what
    /// was known of them.
    pub fn change(&mut self, gone: &[&str], new: impl IntoIterator<Item = Packer>) {
        let first = self.pieces.len();
        for piece in new.into_iter().flat_map(Packer::finish) {
            self.live.push(piece.len() as u32);
            self.pieces.push(Arc::new(piece));
        }
        let mut added: Vec<u32> = (first..self.pieces.len())
            .flat_map(|piece| {
                let from = piece * PIECE;
                (from..from + self.pieces[piece].len()).map(|slot| slot as u32)
            })
            .collect();
        if added.is_empty() && gone.is_empty() {
            return;
        }
        let mut old: HashSet<u32> = gone.iter().filter_map(|path| self.slot(path)).collect();
        if !self.order.is_empty() {
            old.extend(added.iter().filter_map(|slot| self.slot(self.path(*slot))));
        }
        // Of two of the same path the last one counts.
        self.sort_slots(&mut added, |a, b| self.by_path(a, b).then(a.cmp(&b)));
        let mut twice = Vec::new();
        added.dedup_by(|next, kept| {
            let same = self.path_bytes(*next) == self.path_bytes(*kept);
            if same {
                twice.push(*kept);
                *kept = *next;
            }
            same
        });
        for slot in old.iter().chain(&twice) {
            self.live[*slot as usize / PIECE] -= 1;
        }
        let order = self.patched(&self.order, &old, &added, |a, b| self.by_path(a, b));
        let names = self.names.get().map(|names| {
            let mut added = added.clone();
            self.sort_slots(&mut added, |a, b| self.by_name_then_path(a, b));
            self.patched(&names.order, &old, &added, |a, b| {
                self.by_name_then_path(a, b)
            })
        });
        self.order = Arc::new(order);
        self.names = Arc::default();
        self.lookup = Arc::default();
        let moved = self.tidy();
        if let Some(mut order) = names {
            for slot in &mut order {
                *slot = moved.get(slot).copied().unwrap_or(*slot);
            }
            let _ = self.names.set(self.ranked(order));
        }
        self.version += 1;
    }

    fn by_path(&self, a: u32, b: u32) -> Ordering {
        let (a, b) = (self.path_bytes(a), self.path_bytes(b));
        is_note(b).cmp(&is_note(a)).then_with(|| a.cmp(b))
    }

    fn by_name_then_path(&self, a: u32, b: u32) -> Ordering {
        let (a, b) = (self.path(a), self.path(b));
        let (left, right) = (file_name(a), file_name(b));
        let names = if left.is_ascii() && right.is_ascii() {
            left.bytes()
                .zip(right.bytes())
                .find(|(a, b)| !a.eq_ignore_ascii_case(b))
                .map_or_else(
                    || left.len().cmp(&right.len()),
                    |(a, b)| a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase()),
                )
        } else {
            left.to_lowercase().cmp(&right.to_lowercase())
        };
        names.then_with(|| a.cmp(b))
    }

    fn sort_slots(&self, slots: &mut Vec<u32>, compare: impl Fn(u32, u32) -> Ordering + Sync) {
        // It cannot be stopped, so it cannot fail.
        let _ = sort(slots, &|| false, |a, b| compare(*a, *b));
    }

    /// `list` without the `old` and with the `added`, which are in its order.
    fn patched(
        &self,
        list: &[u32],
        old: &HashSet<u32>,
        added: &[u32],
        compare: impl Fn(u32, u32) -> Ordering,
    ) -> Vec<u32> {
        let mut kept: Vec<u32> = list.to_vec();
        if !old.is_empty() {
            kept.retain(|slot| !old.contains(slot));
        }
        let mut patched = Vec::with_capacity(kept.len() + added.len());
        let mut from = 0;
        for slot in added {
            let to = from + kept[from..].partition_point(|other| compare(*other, *slot).is_lt());
            patched.extend_from_slice(&kept[from..to]);
            patched.push(*slot);
            from = to;
        }
        patched.extend_from_slice(&kept[from..]);
        patched
    }

    /// Packs the pieces again that are mostly empty (every change makes a new
    /// one), and says where their rows are now.
    fn tidy(&mut self) -> HashMap<u32, u32> {
        let mut moved = HashMap::new();
        let sparse: Vec<usize> = (0..self.pieces.len())
            .filter(|at| self.live[*at] as usize * 2 <= PIECE)
            .collect();
        if sparse.len() < 2 {
            return moved;
        }
        let is_sparse: HashSet<u32> = sparse.iter().map(|at| *at as u32).collect();
        let everything = Needs::everything();
        let chosen = self.choose(&everything);
        let mut loaded = Loaded::default();
        let mut packer = Packer::default();
        let rows = self.order.iter().copied();
        for (nth, slot) in rows
            .filter(|slot| is_sparse.contains(&(slot / PIECE as u32)))
            .enumerate()
        {
            let mark = u64::from_le_bytes(self.raw(slot).eight());
            let row = self.load(slot, &chosen, 0, &mut loaded);
            packer.add(&cached(&row), mark);
            // They are fewer than there were, so there is a place for each.
            moved.insert(slot, (sparse[nth / PIECE] * PIECE + nth % PIECE) as u32);
        }
        let mut packed = packer.finish().into_iter();
        for at in sparse {
            let piece = packed.next().unwrap_or_default();
            self.live[at] = piece.len() as u32;
            self.pieces[at] = Arc::new(piece);
        }
        while self.pieces.last().is_some_and(|piece| piece.len() == 0) {
            self.pieces.pop();
            self.live.pop();
        }
        for slot in Arc::make_mut(&mut self.order) {
            *slot = moved.get(slot).copied().unwrap_or(*slot);
        }
        moved
    }

    fn ranked(&self, order: Vec<u32>) -> ByName {
        let mut rank = vec![u32::MAX; self.slots()];
        for (at, slot) in order.iter().enumerate() {
            rank[*slot as usize] = at as u32;
        }
        ByName { order, rank }
    }

    pub(super) fn by_name(&self) -> &ByName {
        self.names.get_or_init(|| {
            let mut order = self.order.to_vec();
            self.sort_slots(&mut order, |a, b| self.by_name_then_path(a, b));
            self.ranked(order)
        })
    }

    /// What to unpack of each row.
    pub(super) fn choose<'n>(&self, needs: &'n Needs) -> Chosen<'n> {
        Chosen {
            needs,
            pieces: self.pieces.iter().map(|_| OnceLock::new()).collect(),
        }
    }

    /// Unpacks what `chosen` asks for of the row in `slot`. Times are in the
    /// wall clock `offset_ms` ahead of the files'.
    pub(super) fn load<'r>(
        &'r self,
        slot: u32,
        chosen: &Chosen<'_>,
        offset_ms: i64,
        into: &'r mut Loaded,
    ) -> RowRef<'r> {
        into.properties.clear();
        into.tags.clear();
        into.links.clear();
        into.embeds.clear();
        let mut row = self.raw(slot);
        row.take(8);
        let size = u64::from_le_bytes(row.eight());
        let mut time = || {
            let ms = i64::from_le_bytes(row.eight());
            (ms != NO_TIME).then(|| ms.saturating_add(offset_ms))
        };
        let (mtime, ctime) = (time(), time());
        let path = row.text();
        let parts = [row.part(), row.part(), row.part()];
        for (wanted, part, list) in [
            (chosen.needs.tags, parts[0], &mut into.tags),
            (chosen.needs.links, parts[1], &mut into.links),
            (chosen.needs.embeds, parts[2], &mut into.embeds),
        ] {
            if wanted {
                In(part).texts(list);
            }
        }
        let number = slot as usize / PIECE;
        let names: &[bool] = match (self.pieces.get(number), chosen.pieces.get(number)) {
            (Some(piece), Some(chosen_here)) => chosen_here.get_or_init(|| {
                let needs = chosen.needs;
                let wanted = |name: &str| needs.all || needs.names.contains(name);
                piece.names.iter().map(|name| wanted(name)).collect()
            }),
            _ => &[],
        };
        if names.contains(&true) {
            let piece = &self.pieces[number];
            while !row.0.is_empty() {
                let name = row.number() as usize;
                let value = row.part();
                if names.get(name).copied().unwrap_or(false) {
                    into.properties
                        .insert(piece.names[name].to_string(), In(value).value());
                }
            }
        }
        RowRef {
            path,
            size,
            mtime,
            ctime,
            properties: &into.properties,
            tags: &into.tags,
            links: &into.links,
            embeds: &into.embeds,
        }
    }

    /// Everything of the row in `slot`, for one look.
    pub(super) fn with<T>(&self, slot: u32, offset_ms: i64, look: impl FnOnce(&RowRef) -> T) -> T {
        let everything = Needs::everything();
        let mut loaded = Loaded::default();
        look(&self.load(slot, &self.choose(&everything), offset_ms, &mut loaded))
    }

    /// The properties of the row in `slot`, packed: for each the number of its
    /// name in the piece, and its value.
    pub(super) fn each_property<'r>(
        &'r self,
        slot: u32,
        mut visit: impl FnMut(usize, PackedValue<'r>),
    ) {
        let mut row = self.raw(slot);
        row.take(32);
        for _ in 0..4 {
            row.part();
        }
        while !row.0.is_empty() {
            let name = row.number() as usize;
            visit(name, PackedValue(In(row.part())));
        }
    }

    /// The property names of the piece of `slot`.
    pub(super) fn names_at(&self, slot: u32) -> &[Box<str>] {
        self.pieces
            .get(slot as usize / PIECE)
            .map_or(&[], |piece| &piece.names)
    }

    fn lookup(&self) -> &Lookup {
        self.lookup.get_or_init(|| {
            let needs = Needs {
                names: ["aliases", "alias"].map(str::to_owned).into(),
                links: true,
                ..Needs::default()
            };
            let chosen = self.choose(&needs);
            let parts = in_pieces(self.order.len(), PIECE, &|| false, |range| {
                let mut found = Lookup {
                    names: Vec::new(),
                    links: Vec::new(),
                };
                let mut loaded = Loaded::default();
                for at in range {
                    let slot = self.order[at];
                    let row = self.load(slot, &chosen, 0, &mut loaded);
                    let at = at as u32;
                    for key in row.name_keys() {
                        found.names.push((key, at));
                    }
                    found
                        .links
                        .extend(row.links.iter().map(|link| (name_key(link), at)));
                }
                found
            })
            .unwrap_or_default();
            let mut all = Lookup {
                names: Vec::new(),
                links: Vec::new(),
            };
            for mut part in parts {
                all.names.append(&mut part.names);
                all.links.append(&mut part.links);
            }
            all.names.sort_unstable();
            all.names.dedup();
            all.links.sort_unstable();
            all.links.dedup();
            all.names.shrink_to_fit();
            all.links.shrink_to_fit();
            all
        })
    }
}

/// The parts asked for of each row, and which names of each piece those are:
/// found out when a row of it is first looked at.
pub(super) struct Chosen<'n> {
    needs: &'n Needs,
    pieces: Vec<OnceLock<Box<[bool]>>>,
}

impl RowRef<'_> {
    /// Under which keys a link finds this file; see [`RowRef::is_named_by`].
    fn name_keys(&self) -> Vec<u64> {
        let mut keys = vec![
            hash(&self.path.trim_end_matches(".md").to_ascii_lowercase()),
            hash(&self.basename().to_ascii_lowercase()),
        ];
        for value in ["aliases", "alias"]
            .iter()
            .filter_map(|key| self.properties.get(*key))
        {
            let aliases = match value {
                Json::Array(items) => items.as_slice(),
                other => std::slice::from_ref(other),
            };
            keys.extend(
                aliases
                    .iter()
                    .filter_map(Json::as_str)
                    .map(|alias| hash(&alias.trim().to_ascii_lowercase())),
            );
        }
        keys
    }
}

fn with_key(list: &[(u64, u32)], key: u64) -> impl Iterator<Item = u32> {
    let from = list.partition_point(|(other, _)| *other < key);
    list[from..]
        .iter()
        .take_while(move |(other, _)| *other == key)
        .map(|(_, at)| *at)
}

/// The rows as formulas see them, in one wall clock.
pub(super) struct Shown<'a> {
    pub(super) rows: &'a Rows,
    pub(super) offset_ms: i64,
}

impl Files for Shown<'_> {
    fn at(&self, path: &str, found: &mut dyn FnMut(&RowRef)) {
        if let Some(slot) = self.rows.slot(path) {
            self.rows.with(slot, self.offset_ms, found);
        }
    }

    fn named(&self, target: &str, found: &mut dyn FnMut(&RowRef)) {
        if let Some(slot) = self.rows.slot(target) {
            return self.rows.with(slot, self.offset_ms, found);
        }
        for at in with_key(&self.rows.lookup().names, name_key(target)) {
            let slot = self.rows.order[at as usize];
            let named = self.rows.with(slot, self.offset_ms, |row| {
                let named = row.is_named_by(target);
                if named {
                    found(row);
                }
                named
            });
            if named {
                return;
            }
        }
    }

    fn linking_to(&self, row: &RowRef) -> Vec<String> {
        let links = &self.rows.lookup().links;
        let mut places: Vec<u32> = row
            .name_keys()
            .into_iter()
            .flat_map(|key| with_key(links, key))
            .collect();
        places.sort_unstable();
        places.dedup();
        places
            .into_iter()
            .map(|at| self.rows.path(self.rows.order[at as usize]).to_owned())
            .collect()
    }
}
