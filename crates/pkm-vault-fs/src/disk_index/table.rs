//! What the disk index keeps in memory of every file: some 300 bytes, packed.
//! A search looks at each of them; words, links and tasks stay on the disk.

use std::borrow::Cow;
use std::hash::BuildHasher;

use hashbrown::{DefaultHashBuilder, HashMap, HashTable};
use pkm_retrieval::find::{Card, Field};

use super::codec::{In, Out};
use crate::search::fold;
use crate::sync_replica::Stamp;

/// No file, or no row.
pub(super) const NONE: u32 = u32::MAX;
/// Cards lie in pieces of this size: one allocation each would double them.
const PIECE: usize = 1 << 20;

const NOTE: u8 = 1;
const DRAWING: u8 = 2;
const MODIFIED: u8 = 4;
const TASKS: u8 = 8;

/// A card packed: the path first, then what every search looks at.
pub(super) fn pack<'a>(card: impl Card<'a>, tasks: bool) -> Vec<u8> {
    let mut out = Out::default();
    out.text(card.path());
    out.text(card.name());
    out.text(card.folded_title());
    out.num(u64::from(card.length()));
    let mut flags = 0;
    for (set, flag) in [
        (card.is_note(), NOTE),
        (card.is_drawing(), DRAWING),
        (card.modified().is_some(), MODIFIED),
        (tasks, TASKS),
    ] {
        if set {
            flags |= flag;
        }
    }
    out.0.push(flags);
    out.0
        .extend(card.modified().unwrap_or_default().to_le_bytes());
    out.text(card.title());
    out.maybe(card.note_type());
    out.maybe(card.created());
    out.maybe(card.updated());
    out.num(card.tags().count() as u64);
    card.tags().for_each(|tag| out.text(tag));
    out.num(card.properties().count() as u64);
    for field in card.properties() {
        out.text(field.key);
        out.maybe((field.folded != field.key).then_some(field.folded));
        out.text(field.value);
        out.maybe(field.text);
    }
    out.0
}

/// Whether all of a card can be read. Later readings do not check it again.
fn is_whole(bytes: &[u8]) -> bool {
    let check = || {
        let mut read = In(bytes);
        (0..3).try_for_each(|_| read.skip())?;
        read.num()?;
        read.bytes(9)?;
        read.skip()?;
        (0..3).try_for_each(|_| read.skip_maybe())?;
        for _ in 0..read.size()? {
            read.skip()?;
        }
        for _ in 0..read.size()? {
            read.skip()?;
            read.skip_maybe()?;
            read.skip()?;
            read.skip_maybe()?;
        }
        Some(read.0.is_empty())
    };
    check() == Some(true)
}

/// A packed card, read as far as it is asked.
#[derive(Clone, Copy)]
pub(crate) struct Packed<'a> {
    bytes: &'a [u8],
    /// Known without unpacking: it is asked for every note a word is in.
    length: u32,
}

impl<'a> Packed<'a> {
    /// What comes after `skip` texts.
    fn after(self, skip: usize) -> In<'a> {
        let mut read = In(self.bytes);
        for _ in 0..skip {
            read.skip();
        }
        read
    }

    fn nth(self, skip: usize) -> &'a str {
        self.after(skip).text().unwrap_or_default()
    }

    /// The flags, and what follows them.
    fn flags(self) -> (u8, In<'a>) {
        let mut read = self.after(3);
        read.num();
        (read.byte().unwrap_or_default(), read)
    }

    fn has(self, flag: u8) -> bool {
        self.flags().0 & flag != 0
    }

    pub(crate) fn has_tasks(self) -> bool {
        self.has(TASKS)
    }

    /// What comes after the title and `skip` of type, created and updated.
    fn rest(self, skip: usize) -> In<'a> {
        let mut read = self.flags().1;
        read.bytes(8);
        read.skip();
        for _ in 0..skip {
            read.skip_maybe();
        }
        read
    }

    /// Past the tags, at the count of properties.
    fn after_tags(self) -> In<'a> {
        let mut read = self.rest(3);
        for _ in 0..read.size().unwrap_or_default() {
            read.skip();
        }
        read
    }

    /// The names of its properties, folded.
    fn keys(self) -> impl Iterator<Item = &'a str> {
        let mut read = self.after_tags();
        let count = read.size().unwrap_or_default();
        (0..count).map_while(move |_| {
            let mut key = In(read.0);
            read.skip()?;
            let folded = read.maybe()?;
            read.skip()?;
            read.skip_maybe()?;
            match folded {
                Some(folded) => Some(folded),
                None => key.text(),
            }
        })
    }
}

impl<'a> Card<'a> for Packed<'a> {
    fn path(self) -> &'a str {
        self.nth(0)
    }
    fn name(self) -> &'a str {
        self.nth(1)
    }
    fn folded_title(self) -> &'a str {
        self.nth(2)
    }
    fn length(self) -> u32 {
        self.length
    }
    fn is_note(self) -> bool {
        self.has(NOTE)
    }
    fn is_drawing(self) -> bool {
        self.has(DRAWING)
    }
    fn modified(self) -> Option<i64> {
        let (flags, mut read) = self.flags();
        let bytes = read.bytes(8)?.try_into().ok()?;
        (flags & MODIFIED != 0).then(|| i64::from_le_bytes(bytes))
    }
    fn title(self) -> &'a str {
        let mut read = self.flags().1;
        read.bytes(8);
        read.text().unwrap_or_default()
    }
    fn folded_path(self) -> Cow<'a, str> {
        Cow::Owned(fold(self.path()))
    }
    fn note_type(self) -> Option<&'a str> {
        self.rest(0).maybe().flatten()
    }
    fn created(self) -> Option<&'a str> {
        self.rest(1).maybe().flatten()
    }
    fn updated(self) -> Option<&'a str> {
        self.rest(2).maybe().flatten()
    }
    fn tags(self) -> impl Iterator<Item = &'a str> {
        let mut read = self.rest(3);
        let count = read.size().unwrap_or_default();
        (0..count).map_while(move |_| read.text())
    }
    fn properties(self) -> impl Iterator<Item = Field<'a>> {
        let mut read = self.after_tags();
        let count = read.size().unwrap_or_default();
        (0..count).map_while(move |_| {
            let key = read.text()?;
            Some(Field {
                key,
                folded: read.maybe()?.unwrap_or(key),
                value: read.text()?,
                text: read.maybe()?,
            })
        })
    }
}

#[derive(Clone, Copy)]
struct Slot {
    stamp: [u8; Stamp::BYTES],
    piece: u32,
    at: u32,
    size: u32,
    /// How many words it has: looked at for every note a word is in.
    length: u32,
    /// Its row on the disk; NONE until it is written.
    row: u32,
}

/// All files, by number and by path.
#[derive(Default)]
pub(crate) struct Table {
    slots: Vec<Option<Slot>>,
    free: Vec<u32>,
    by_path: HashTable<u32>,
    hasher: DefaultHashBuilder,
    pieces: Vec<Vec<u8>>,
    /// Bytes of cards in use, and in all pieces.
    used: usize,
    held: usize,
    /// The file of each row.
    by_row: Vec<u32>,
    keys: HashMap<Box<str>, usize>,
    pub(super) total_length: u64,
    pub(super) notes: usize,
}

impl Table {
    fn bytes(pieces: &[Vec<u8>], slot: Slot) -> &[u8] {
        let at = slot.at as usize;
        &pieces[slot.piece as usize][at..at + slot.size as usize]
    }

    fn packed_at(pieces: &[Vec<u8>], slot: Slot) -> Packed<'_> {
        Packed {
            bytes: Self::bytes(pieces, slot),
            length: slot.length,
        }
    }

    fn slot(&self, number: u32) -> Option<Slot> {
        self.slots.get(number as usize).copied().flatten()
    }

    pub(super) fn numbers(&self) -> u32 {
        self.slots.len() as u32
    }

    pub(super) fn files(&self) -> usize {
        self.by_path.len()
    }

    pub(super) fn card(&self, number: u32) -> Option<Packed<'_>> {
        self.slot(number)
            .map(|slot| Self::packed_at(&self.pieces, slot))
    }

    pub(super) fn packed(&self, number: u32) -> Option<&[u8]> {
        self.card(number).map(|card| card.bytes)
    }

    pub(crate) fn number(&self, path: &str) -> Option<u32> {
        self.by_path
            .find(self.hasher.hash_one(path), |number| {
                self.card(*number).is_some_and(|card| card.path() == path)
            })
            .copied()
    }

    pub(crate) fn stamp(&self, number: u32) -> Option<[u8; Stamp::BYTES]> {
        self.slot(number).map(|slot| slot.stamp)
    }

    pub(super) fn row(&self, number: u32) -> u32 {
        self.slot(number).map_or(NONE, |slot| slot.row)
    }

    /// Says which row a file has now; its old one is nobody's.
    pub(super) fn set_row(&mut self, number: u32, row: u32) {
        let Some(Some(slot)) = self.slots.get_mut(number as usize) else {
            return;
        };
        let before = std::mem::replace(&mut slot.row, row);
        if before != NONE {
            self.by_row[before as usize] = NONE;
        }
        if row != NONE {
            if self.by_row.len() <= row as usize {
                self.by_row.resize(row as usize + 1, NONE);
            }
            self.by_row[row as usize] = number;
        }
    }

    pub(super) fn of_row(&self, row: u32) -> Option<u32> {
        self.by_row
            .get(row as usize)
            .copied()
            .filter(|number| *number != NONE)
    }

    pub(super) fn has_key(&self, key: &str) -> bool {
        self.keys.contains_key(key)
    }

    /// Makes room for this many more files: growing in steps looks at every
    /// path again each time.
    pub(super) fn reserve(&mut self, more: usize) {
        let Self {
            by_path,
            hasher,
            slots,
            pieces,
            ..
        } = self;
        by_path.reserve(more, |number| {
            let path = slots[*number as usize]
                .map(|slot| Self::packed_at(pieces, slot).path())
                .unwrap_or_default();
            hasher.hash_one(path)
        });
        slots.reserve(more);
    }

    /// Adds a file or replaces the one at its path; None when `card` is no
    /// card. It has no row yet.
    pub(super) fn put(&mut self, card: &[u8], stamp: [u8; Stamp::BYTES]) -> Option<u32> {
        if !is_whole(card) {
            return None;
        }
        let packed = Packed {
            bytes: card,
            length: 0,
        };
        let known = self.number(packed.path());
        if let Some(known) = known {
            self.set_row(known, NONE);
            self.let_go(known);
        }
        if self
            .pieces
            .last()
            .is_none_or(|piece| piece.len() + card.len() > piece.capacity())
        {
            self.pieces.push(Vec::with_capacity(PIECE.max(card.len())));
        }
        let piece = self.pieces.len() - 1;
        let at = self.pieces[piece].len();
        self.pieces[piece].extend_from_slice(card);
        self.used += card.len();
        self.held += card.len();
        let slot = Slot {
            stamp,
            piece: piece as u32,
            at: at as u32,
            size: card.len() as u32,
            length: packed.after(3).num().unwrap_or_default() as u32,
            row: NONE,
        };
        for key in packed.keys() {
            match self.keys.get_mut(key) {
                Some(count) => *count += 1,
                None => {
                    self.keys.insert(key.into(), 1);
                }
            }
        }
        self.total_length += u64::from(slot.length);
        self.notes += usize::from(packed.is_note());
        let number = match known.or_else(|| self.free.pop()) {
            Some(number) => {
                self.slots[number as usize] = Some(slot);
                number
            }
            None => {
                self.slots.push(Some(slot));
                self.slots.len() as u32 - 1
            }
        };
        if known.is_none() {
            let Self {
                by_path,
                hasher,
                slots,
                pieces,
                ..
            } = self;
            let hash = |number: &u32| {
                let path = slots[*number as usize]
                    .map(|slot| Self::packed_at(pieces, slot).path())
                    .unwrap_or_default();
                hasher.hash_one(path)
            };
            by_path.insert_unique(hash(&number), number, hash);
        }
        self.tidy();
        Some(number)
    }

    /// Takes back what the card of a file added to the counts.
    fn let_go(&mut self, number: u32) {
        let Some(slot) = self.slot(number) else {
            return;
        };
        let card = Self::packed_at(&self.pieces, slot);
        for key in card.keys() {
            if let Some(count) = self.keys.get_mut(key) {
                *count -= 1;
                if *count == 0 {
                    self.keys.remove(key);
                }
            }
        }
        self.total_length -= u64::from(slot.length);
        self.notes -= usize::from(card.is_note());
        self.used -= slot.size as usize;
    }

    pub(super) fn remove(&mut self, number: u32) {
        let Some(path) = self.card(number).map(|card| card.path().to_owned()) else {
            return;
        };
        self.set_row(number, NONE);
        self.let_go(number);
        let hash = self.hasher.hash_one(path.as_str());
        if let Ok(entry) = self.by_path.find_entry(hash, |known| *known == number) {
            entry.remove();
        }
        self.slots[number as usize] = None;
        self.free.push(number);
    }

    /// Writes the cards together again once most of the pieces is waste.
    fn tidy(&mut self) {
        if self.held < 4 * PIECE || self.held < 2 * self.used {
            return;
        }
        let before = std::mem::take(&mut self.pieces);
        for slot in self.slots.iter_mut().flatten() {
            let card = Self::bytes(&before, *slot);
            if self
                .pieces
                .last()
                .is_none_or(|piece| piece.len() + card.len() > piece.capacity())
            {
                self.pieces.push(Vec::with_capacity(PIECE.max(card.len())));
            }
            let piece = self.pieces.len() - 1;
            slot.piece = piece as u32;
            slot.at = self.pieces[piece].len() as u32;
            self.pieces[piece].extend_from_slice(card);
        }
        self.held = self.used;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pkm_retrieval::find::{FindFile, FindIndex};

    fn put(table: &mut Table, path: &str, source: Option<&str>) -> u32 {
        let read = FindIndex::read(FindFile {
            path,
            source,
            modified: Some(-5),
        });
        table
            .put(&pack(read.card(), true), [7; Stamp::BYTES])
            .unwrap()
    }

    #[test]
    fn a_packed_card_says_what_the_card_says() {
        let path = "Plán/Můj plán.md";
        let source = "---\ntype: Plan\ncreated: 2026-01-02\nupdated: 2026-01-03\nTags: [a/b, c]\nČas: [1, x]\nempty:\n---\n# Jiný název\n\nWords #d\n";
        let read = FindIndex::read(FindFile {
            path,
            source: Some(source),
            modified: Some(-5),
        });
        let mut table = Table::default();
        let number = put(&mut table, path, Some(source));
        let (kept, card) = (table.card(number).unwrap(), read.card());
        let told = |card: &dyn Fn() -> Vec<String>| card();
        fn all<'a>(card: impl Card<'a>) -> Vec<String> {
            let mut all: Vec<String> = [
                card.path(),
                card.name(),
                card.title(),
                card.folded_title(),
                &card.folded_path(),
            ]
            .map(str::to_owned)
            .to_vec();
            all.push(format!(
                "{} {} {} {:?} {:?} {:?} {:?}",
                card.is_note(),
                card.is_drawing(),
                card.length(),
                card.modified(),
                card.note_type(),
                card.created(),
                card.updated()
            ));
            all.extend(card.tags().map(str::to_owned));
            all.extend(card.properties().map(|field| format!("{field:?}")));
            all
        }
        assert_eq!(told(&|| all(kept)), told(&|| all(card)));
        assert!(kept.has_tasks());
        assert!(table.has_key("cas") && !table.has_key("Čas"));
    }

    #[test]
    fn files_come_and_go_without_waste() {
        let mut table = Table::default();
        for round in 0..6 {
            for index in 0..3000 {
                let text = format!("---\nkey{round}: {}\n---\nword\n", "x".repeat(1000));
                let number = put(&mut table, &format!("N {index}.md"), Some(&text));
                table.set_row(number, round * 3000 + index);
            }
        }
        assert_eq!((table.files(), table.notes), (3000, 3000));
        assert!(table.held <= 2 * table.used + 4 * PIECE);
        assert!(table.has_key("key5") && !table.has_key("key4"));
        assert_eq!(table.of_row(3), None);
        let number = table.of_row(15_007).unwrap();
        assert_eq!(table.card(number).unwrap().path(), "N 7.md");
        for index in 0..3000 {
            let number = table.number(&format!("N {index}.md")).unwrap();
            table.remove(number);
        }
        assert_eq!((table.files(), table.notes, table.used), (0, 0, 0));
        assert_eq!(table.total_length, 0);
        assert!(!table.has_key("key5"));
        assert_eq!(table.of_row(15_007), None);
    }
}
