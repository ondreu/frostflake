//! The search index of a vault on this device's disk, so that a start does not
//! read every note again and a vault of a million notes fits in memory.
//!
//! Everything here is derived from the notes. The file lives in the app's own
//! data folder, never in the vault, and is readable by its owner only. No text
//! of a note is taken from it: a search shows the passage as the file says it
//! now. A file whose [`Stamp`] is not the one it was indexed under counts as
//! changed. When anything about the file is wrong (another version, a
//! damaged row, a missing table) it is left and built again beside it.
//!
//! In memory stays a small card of each file ([`table`]). In SQLite are, by
//! row: the cards, what the scans of the vault take from a note
//! ([`NoteRecord`]), and for each word the rows of the notes that hold it.
//! A row never changes and its number is never used again: an edited note gets
//! a new one, and what the words say about old rows is ignored until it is
//! swept out. So two windows, or the app and an agent's server, share one
//! file: each takes over the rows the other added.

mod codec;
mod table;

use std::cell::RefCell;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use hashbrown::HashMap;
use pkm_retrieval::find::{Card, Posting, ReadFile, Shelf};
use pkm_retrieval::metadata::{Link, Task};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::{Map, Value};

use crate::sync_replica::Stamp;
use codec::{In, Out, seal, unseal};
use table::NONE;
pub(crate) use table::{Packed, Table};

/// What the rows mean, and the code that made them: `build.rs` hashes the
/// sources that read a note, so a build that reads notes differently builds
/// the index again. Raise the number when only the layout changes.
const FORMAT: &str = concat!("1 ", env!("PKM_NOTE_READER"));

/// Notes written at a time while the whole vault is read.
const BATCH: usize = 8192;
/// Later changes wait this long, so that a note being typed is written once.
const QUIET: Duration = Duration::from_secs(10);
/// After the disk was full or another window wrote for long.
const PAUSE: Duration = Duration::from_secs(5);
/// The list of a word grows in one row up to this size.
const ROW: usize = 2048;
/// Rows of notes that are gone are swept once there are this many, and more
/// than a quarter of the notes.
const SWEEP: u64 = 4096;

const PREFIX: &str = "notes-";

/// Why the index on the disk cannot be used.
#[derive(Debug)]
pub(crate) enum Trouble {
    /// It must be built again.
    Damaged,
    /// Another window writes, or the disk is full: later.
    NotNow(io::Error),
}

type Outcome<T> = Result<T, Trouble>;

impl From<rusqlite::Error> for Trouble {
    fn from(error: rusqlite::Error) -> Self {
        use rusqlite::ErrorCode as Code;
        match error.sqlite_error_code() {
            Some(
                Code::DatabaseBusy
                | Code::DatabaseLocked
                | Code::DiskFull
                | Code::OutOfMemory
                | Code::ReadOnly
                | Code::PermissionDenied
                | Code::SystemIoFailure
                | Code::CannotOpen
                | Code::OperationInterrupted
                | Code::FileLockingProtocolFailed,
            ) => Self::NotNow(io::Error::other(error)),
            _ => Self::Damaged,
        }
    }
}

impl From<io::Error> for Trouble {
    fn from(error: io::Error) -> Self {
        Self::NotNow(error)
    }
}

/// A packed [`NoteRecord`], and whether it has tasks.
pub(crate) struct Record(Vec<u8>, bool);

/// What the scans of a vault (tasks, links, bases, dates) take from a note.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct NoteRecord {
    pub(crate) revision: String,
    pub(crate) tags: Vec<String>,
    /// To every file a move may rewrite.
    pub(crate) links: Vec<Link>,
    pub(crate) properties: Map<String, Value>,
    /// The tasks under the vault's filter, each with the heading above it.
    pub(crate) tasks: Vec<(Task, Option<String>)>,
}

impl NoteRecord {
    pub(crate) fn pack(&self) -> Record {
        let mut out = Out::default();
        out.text(&self.revision);
        out.tags(&self.tags);
        out.links(&self.links);
        out.object(&self.properties);
        out.num(self.tasks.len() as u64);
        for (task, heading) in &self.tasks {
            out.task(task);
            out.maybe(heading.as_deref());
        }
        Record(out.0, !self.tasks.is_empty())
    }

    fn read(bytes: &[u8]) -> Option<Self> {
        let mut read = In(bytes);
        let record = Self {
            revision: read.text()?.to_owned(),
            tags: read.tags()?,
            links: read.links()?,
            properties: read.object()?,
            tasks: (0..read.size()?)
                .map(|_| Some((read.task()?, read.maybe()?.map(str::to_owned))))
                .collect::<Option<_>>()?,
        };
        read.0.is_empty().then_some(record)
    }
}

/// A [`NoteRecord`] as the index has it.
pub(crate) enum PackedRecord {
    Unwritten(Vec<u8>),
    /// With the row it is in.
    Written(u32, Vec<u8>),
}

impl PackedRecord {
    /// None when it is damaged.
    pub(crate) fn open(self) -> Option<NoteRecord> {
        match self {
            Self::Unwritten(data) => NoteRecord::read(&data),
            Self::Written(row, data) => {
                unseal(&[b"r", &row.to_le_bytes()], &data).and_then(NoteRecord::read)
            }
        }
    }
}

/// A file that is not on the disk yet.
struct Unwritten {
    number: u32,
    /// What its row will say: [`Stamp::NEVER`] when the file was too fresh to
    /// be sure that its next change shows.
    stamp: [u8; Stamp::BYTES],
    record: Option<Vec<u8>>,
}

/// Files with their words, as they were put in. Like rows, a place is never
/// used twice: a file that is gone or was read again leaves its place empty.
#[derive(Default)]
struct Buffer {
    files: Vec<Option<Unwritten>>,
    places: HashMap<u32, u32>,
    words: HashMap<Box<str>, Vec<(u32, f32)>>,
}

impl Buffer {
    fn add(&mut self, file: Unwritten, words: &ReadFile) {
        let place = self.files.len() as u32;
        self.drop(file.number);
        self.places.insert(file.number, place);
        self.files.push(Some(file));
        for (word, weight) in words.words() {
            match self.words.get_mut(word) {
                Some(places) => places.push((place, weight)),
                None => {
                    self.words.insert(word.into(), vec![(place, weight)]);
                }
            }
        }
    }

    fn drop(&mut self, number: u32) -> bool {
        let Some(place) = self.places.remove(&number) else {
            return false;
        };
        self.files[place as usize] = None;
        if self.places.is_empty() {
            *self = Self::default();
        }
        true
    }

    fn file(&self, number: u32) -> Option<&Unwritten> {
        self.files[*self.places.get(&number)? as usize].as_ref()
    }

    fn postings<'a>(&'a self, places: &'a [(u32, f32)]) -> impl Iterator<Item = Posting> + 'a {
        places.iter().filter_map(|(place, weight)| {
            Some(Posting {
                doc: self.files[*place as usize].as_ref()?.number,
                weight: *weight,
            })
        })
    }

    /// The words that begin with `from`, in order.
    fn from<'a>(&'a self, from: &str) -> Vec<(&'a str, &'a [(u32, f32)])> {
        let mut words: Vec<_> = self
            .words
            .iter()
            .filter(|(word, _)| word.starts_with(from))
            .map(|(word, places)| (&**word, &**places))
            .collect();
        words.sort_unstable_by_key(|(word, _)| *word);
        words
    }
}

pub(crate) struct DiskIndex {
    dir: PathBuf,
    db: Connection,
    table: Table,
    /// Files known by name only until they are read; never written.
    names: Buffer,
    /// Files read and not written yet.
    read: Buffer,
    /// Rows of files that are gone or were read again.
    gone: Vec<u32>,
    /// The last row there is, of this window or another.
    last: u32,
    /// Changes when another connection wrote.
    seen: i64,
    /// The task filter the records were read under.
    filter: String,
    written: Instant,
    /// The disk was full or busy: when to try again.
    pause: Option<Instant>,
    /// How far a sweep of old rows came, and how many there were.
    sweep: Option<(String, u64)>,
    /// Old rows swept so far.
    swept: u64,
    /// The last entry of `gone` taken over.
    left: i64,
}

fn private_dir(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// The index files in `dir`, with their numbers.
fn index_files(dir: &Path) -> io::Result<Vec<(u32, PathBuf)>> {
    let entries = match fs::read_dir(dir) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries?,
    };
    let mut files = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        // `notes-3.db`, and what SQLite keeps beside it.
        if let Some(number) = name
            .to_str()
            .and_then(|name| name.strip_prefix(PREFIX)?.split_once(".db"))
            .filter(|(_, rest)| ["", "-wal", "-shm", "-journal"].contains(rest))
            .and_then(|(number, _)| number.parse().ok())
        {
            files.push((number, entry.path()));
        }
    }
    Ok(files)
}

/// How many bytes the index in `dir` takes.
pub fn index_size(dir: &Path) -> io::Result<u64> {
    let mut size = 0;
    for (_, file) in index_files(dir)? {
        match fs::metadata(file) {
            Ok(metadata) => size += metadata.len(),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(size)
}

const TAG: &str = "CACHEDIR.TAG";

const CHECKED: &str = "checked";

/// Whether the file in `dir` was not looked through for a week.
pub(crate) fn is_check_due(dir: &Path) -> bool {
    const WEEK: Duration = Duration::from_secs(7 * 24 * 3600);
    fs::metadata(dir.join(CHECKED))
        .and_then(|file| file.modified())
        .ok()
        .and_then(|time| time.elapsed().ok())
        .is_none_or(|age| age > WEEK)
}

pub(crate) fn checked(dir: &Path) -> io::Result<()> {
    fs::write(dir.join(CHECKED), "")
}

/// Deletes the index in `dir`, and nothing else there.
pub fn remove_index(dir: &Path) -> io::Result<()> {
    let files = index_files(dir)?.into_iter().map(|(_, file)| file);
    for file in files.chain([TAG, CHECKED].map(|name| dir.join(name))) {
        match fs::remove_file(file) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
    }
    match fs::remove_dir(dir) {
        // Something that is not ours stays, and its folder too.
        Err(error)
            if !matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::DirectoryNotEmpty
            ) =>
        {
            Err(error)
        }
        _ => Ok(()),
    }
}

fn connect(file: &Path) -> Outcome<Connection> {
    // Made here first, so that it is private from its first byte. SQLite
    // gives the files beside it the same permissions.
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(file)?;
    let db = Connection::open(file)?;
    db.busy_timeout(Duration::from_secs(2))?;
    // With a write-ahead log a crash leaves the state before or after a
    // batch. NORMAL may lose the last batches when the power fails, never
    // mix them; their notes are read again.
    db.pragma_update(None, "journal_mode", "wal")?;
    db.pragma_update(None, "synchronous", "normal")?;
    db.pragma_update(None, "cache_size", -16_000)?;
    db.pragma_update(None, "temp_store", "memory")?;
    db.set_prepared_statement_cache_capacity(32);
    Ok(db)
}

fn setting(db: &Connection, name: &str) -> Outcome<Option<String>> {
    Ok(db
        .prepare_cached("SELECT value FROM settings WHERE name = ?1")?
        .query_row([name], |row| row.get(0))
        .optional()?)
}

fn set(db: &Connection, name: &str, value: &str) -> Outcome<()> {
    db.prepare_cached("INSERT OR REPLACE INTO settings VALUES (?1, ?2)")?
        .execute([name, value])?;
    Ok(())
}

fn as_number(text: Option<String>) -> Outcome<u64> {
    match text {
        None => Ok(0),
        Some(text) => text.parse().map_err(|_| Trouble::Damaged),
    }
}

/// The rows a word is in: numbers rise, so each is kept as the step from the
/// one before, with its weight in halves.
fn add_rows(list: &mut Out, last: &mut u32, rows: impl Iterator<Item = (u32, f32)>) {
    for (row, weight) in rows {
        list.num(u64::from(row - *last));
        list.num((weight * 2.0) as u64);
        *last = row;
    }
}

fn each_row(mut list: In<'_>, mut visit: impl FnMut(u32, f32)) -> Outcome<()> {
    let mut row = 0u32;
    while !list.0.is_empty() {
        let (Some(step), Some(weight)) = (list.num(), list.num()) else {
            return Err(Trouble::Damaged);
        };
        row = u32::try_from(step)
            .ok()
            .and_then(|step| row.checked_add(step))
            .ok_or(Trouble::Damaged)?;
        visit(row, weight as f32 / 2.0);
    }
    Ok(())
}

fn word_key<'a>(word: &'a str, first: &'a [u8; 4]) -> [&'a [u8]; 3] {
    [b"w", word.as_bytes(), first]
}

/// The end of the words that begin with `from`.
fn beyond(from: &str) -> String {
    format!("{from}\u{10ffff}")
}

/// Deletes the files before `number`. A window that still uses one keeps it
/// until it closes: no name is used twice, so nothing is taken from under it.
/// Windows refuses to delete that one; the next start does it.
fn remove_older(dir: &Path, number: u32) -> io::Result<()> {
    for (_, file) in index_files(dir)?
        .into_iter()
        .filter(|(old, _)| *old < number)
    {
        let _ = fs::remove_file(file);
    }
    Ok(())
}

impl DiskIndex {
    /// Opens the index in `dir`, or begins one when there is none that can be
    /// used. `filter` is the vault's task filter.
    pub(crate) fn open(dir: &Path, filter: &str) -> io::Result<Self> {
        private_dir(dir)?;
        // Backup programs leave out a folder that says it is a cache.
        let tag = dir.join(TAG);
        if !tag.exists() {
            fs::write(
                tag,
                "Signature: 8a477f597d28d172789f06886806bc55\n# Frostflake's search index: built from the notes, and built again when it is missing.\n",
            )?;
        }
        let newest = index_files(dir)?.iter().map(|(number, _)| *number).max();
        if let Some(newest) = newest {
            match Self::load(dir, newest, filter) {
                Ok(index) => {
                    remove_older(dir, newest)?;
                    return Ok(index);
                }
                Err(Trouble::Damaged) => {}
                Err(Trouble::NotNow(error)) => return Err(error),
            }
        }
        Self::begin(dir, newest.map_or(1, |newest| newest + 1), filter)
    }

    /// Leaves this index and begins an empty one.
    pub(crate) fn again(&mut self, filter: &str) -> io::Result<()> {
        let newest = index_files(&self.dir)?
            .iter()
            .map(|(number, _)| *number)
            .max();
        let number = newest.map_or(1, |newest| newest + 1);
        *self = Self::begin(&self.dir, number, filter)?;
        // Windows deletes no open file, and the last one was open until now.
        remove_older(&self.dir, number)
    }

    fn begin(dir: &Path, number: u32, filter: &str) -> io::Result<Self> {
        let index = Self::load(dir, number, filter).map_err(|trouble| match trouble {
            Trouble::Damaged => io::Error::other("the new search index cannot be read"),
            Trouble::NotNow(error) => error,
        })?;
        remove_older(dir, number)?;
        Ok(index)
    }

    fn load(dir: &Path, number_of_file: u32, filter: &str) -> Outcome<Self> {
        let mut db = connect(&dir.join(format!("{PREFIX}{number_of_file}.db")))?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let tables: i64 =
            tx.query_row("SELECT count(*) FROM sqlite_schema", [], |row| row.get(0))?;
        if tables == 0 {
            tx.execute_batch(
                "CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
                 CREATE TABLE cards (id INTEGER PRIMARY KEY, data BLOB NOT NULL);
                 CREATE TABLE records (id INTEGER PRIMARY KEY, data BLOB NOT NULL);
                 CREATE TABLE gone (at INTEGER PRIMARY KEY, id INTEGER NOT NULL);
                 CREATE TABLE words (word TEXT, first INTEGER, data BLOB NOT NULL,
                                     PRIMARY KEY (word, first)) WITHOUT ROWID;",
            )?;
            set(&tx, "format", FORMAT)?;
            set(&tx, "filter", filter)?;
        }
        if setting(&tx, "format")?.as_deref() != Some(FORMAT)
            || setting(&tx, "filter")?.as_deref() != Some(filter)
        {
            return Err(Trouble::Damaged);
        }
        tx.commit()?;
        let mut index = Self {
            dir: dir.to_owned(),
            db,
            table: Table::default(),
            names: Buffer::default(),
            read: Buffer::default(),
            gone: Vec::new(),
            last: 0,
            seen: 0,
            filter: filter.to_owned(),
            written: Instant::now(),
            pause: None,
            sweep: None,
            swept: 0,
            left: 0,
        };
        index.take_over()?;
        Ok(index)
    }

    pub(crate) fn filter(&self) -> &str {
        &self.filter
    }

    /// Takes over what another window wrote since the last look.
    /// Whether there was anything.
    pub(crate) fn take_over(&mut self) -> Outcome<bool> {
        let now: i64 = self
            .db
            .prepare_cached("PRAGMA data_version")?
            .query_row([], |row| row.get(0))?;
        if now == self.seen {
            return Ok(false);
        }
        // Nothing changes while the rows are read, and nothing is written.
        self.db.execute_batch("BEGIN")?;
        let taken = self.take_rows();
        self.db.execute_batch("COMMIT")?;
        taken?;
        self.seen = now;
        Ok(true)
    }

    /// Reads the cards of rows this window does not know. For use inside a
    /// transaction.
    fn take_rows(&mut self) -> Outcome<()> {
        let Self {
            db,
            table,
            names,
            read,
            gone,
            last,
            swept,
            left,
            ..
        } = self;
        // Another window took these out, so their words may be swept: if the
        // file is still there, the next walk finds it as a new one.
        {
            let mut statement =
                db.prepare_cached("SELECT at, id FROM gone WHERE at > ?1 ORDER BY at")?;
            let mut rows = statement.query([*left])?;
            while let Some(row) = rows.next()? {
                *left = row.get(0)?;
                if let Some(number) = table.of_row(row.get(1)?) {
                    table.remove(number);
                }
            }
        }
        if *last == 0 {
            let count: i64 = db.query_row("SELECT count(*) FROM cards", [], |row| row.get(0))?;
            table.reserve(usize::try_from(count).map_err(|_| Trouble::Damaged)?);
        }
        let mut statement = db.prepare_cached("SELECT id, data FROM cards WHERE id > ?1")?;
        let mut rows = statement.query([*last])?;
        while let Some(row) = rows.next()? {
            let id: u32 = row.get(0)?;
            let data = row.get_ref(1)?.as_blob().map_err(|_| Trouble::Damaged)?;
            let bytes = unseal(&[b"c", &id.to_le_bytes()], data).ok_or(Trouble::Damaged)?;
            let (stamp, card) = bytes
                .split_first_chunk::<{ Stamp::BYTES }>()
                .ok_or(Trouble::Damaged)?;
            let path = In(card).text().ok_or(Trouble::Damaged)?;
            if let Some(number) = table.number(path) {
                // Both read the file. The same bytes: the row there is will
                // do. Else the one not written yet replaces it, and the next
                // walk judges which is right.
                if read.file(number).is_some_and(|file| file.stamp != *stamp) {
                    gone.push(id);
                    continue;
                }
                read.drop(number);
                names.drop(number);
            }
            let number = table.put(card, *stamp).ok_or(Trouble::Damaged)?;
            table.set_row(number, id);
        }
        drop(rows);
        *last = u32::try_from(as_number(setting(db, "last")?)?).map_err(|_| Trouble::Damaged)?;
        *swept = as_number(setting(db, "swept")?)?;
        Ok(())
    }

    pub(crate) fn number(&self, path: &str) -> Option<u32> {
        self.table.number(path)
    }

    pub(crate) fn is_current(&self, number: u32, stamp: &Stamp) -> bool {
        self.table.stamp(number) == Some(stamp.to_bytes())
    }

    /// What a walk of the vault compares the files with.
    pub(crate) fn table(&self) -> &Table {
        &self.table
    }

    pub(crate) fn numbers(&self) -> u32 {
        self.table.numbers()
    }

    pub(crate) fn card(&self, number: u32) -> Option<Packed<'_>> {
        self.table.card(number)
    }

    pub(crate) fn files(&self) -> usize {
        self.table.files()
    }

    pub(crate) fn note_count(&self) -> usize {
        self.table.notes
    }

    pub(crate) fn remove(&mut self, number: u32) {
        self.names.drop(number);
        self.read.drop(number);
        let row = self.table.row(number);
        if row != NONE {
            self.gone.push(row);
        }
        self.table.remove(number);
    }

    /// Adds a file by its name, until it is read.
    pub(crate) fn put_name(&mut self, file: &ReadFile) {
        self.add(
            file,
            Stamp::NEVER.to_bytes(),
            false,
            |index| &mut index.names,
            None,
        );
    }

    /// Adds a read file, or replaces the one at its path. `settled`: its next
    /// change is sure to show in its stamp.
    pub(crate) fn put(
        &mut self,
        file: &ReadFile,
        stamp: Stamp,
        settled: bool,
        record: Option<Record>,
    ) {
        let written = if settled { stamp } else { Stamp::NEVER };
        let (record, tasks) = record.map_or((None, false), |record| (Some(record.0), record.1));
        let file = (file, record);
        self.add(
            file.0,
            stamp.to_bytes(),
            tasks,
            |index| &mut index.read,
            Some((written, file.1)),
        );
    }

    fn add(
        &mut self,
        file: &ReadFile,
        stamp: [u8; Stamp::BYTES],
        tasks: bool,
        buffer: impl Fn(&mut Self) -> &mut Buffer,
        written: Option<(Stamp, Option<Vec<u8>>)>,
    ) {
        if let Some(number) = self.table.number(file.card().path()) {
            self.names.drop(number);
            self.read.drop(number);
            let row = self.table.row(number);
            if row != NONE {
                self.gone.push(row);
            }
        }
        let number = self
            .table
            .put(&table::pack(file.card(), tasks), stamp)
            .expect("a card just packed");
        let (stamp, record) = written.unwrap_or((Stamp::NEVER, None));
        let file_of = Unwritten {
            number,
            stamp: stamp.to_bytes(),
            record,
        };
        buffer(self).add(file_of, file);
    }

    /// Writes what is not written when it is much, or when it has waited.
    /// `done`: no more notes wait to be read.
    pub(crate) fn settle(&mut self, done: bool, now: bool) -> Outcome<()> {
        let count = self.read.files.len();
        let some = count > 0 || !self.gone.is_empty();
        let due = count >= BATCH
            || (some && done && (now || count > 256 || self.written.elapsed() >= QUIET));
        if !due || (!now && self.pause.is_some_and(|until| Instant::now() < until)) {
            return Ok(());
        }
        match self.write() {
            // They are in memory, and written later.
            Err(Trouble::NotNow(_)) => {
                self.pause = Some(Instant::now() + PAUSE);
                Ok(())
            }
            done => {
                self.pause = None;
                done
            }
        }
    }

    fn write(&mut self) -> Outcome<()> {
        self.written = Instant::now();
        self.db.execute_batch("BEGIN IMMEDIATE")?;
        let done = self.write_rows().and_then(|rows| {
            self.db.execute_batch("COMMIT")?;
            Ok(rows)
        });
        match done {
            Ok(rows) => {
                for (number, row) in rows {
                    self.table.set_row(number, row);
                    self.last = self.last.max(row);
                }
                self.read = Buffer::default();
                self.gone.clear();
                Ok(())
            }
            Err(trouble) => {
                if !self.db.is_autocommit() {
                    self.db.execute_batch("ROLLBACK")?;
                }
                Err(trouble)
            }
        }
    }

    /// The writing itself, inside a transaction; the rows of the files.
    fn write_rows(&mut self) -> Outcome<Vec<(u32, u32)>> {
        // Another window may have added rows: numbers go on from its last.
        self.take_rows()?;
        let tx = &self.db;
        let mut row = self.last;
        // The row of each place in the buffer.
        let mut rows: Vec<u32> = Vec::with_capacity(self.read.files.len());
        let mut written = Vec::with_capacity(self.read.files.len());
        {
            let mut forget_card = tx.prepare_cached("DELETE FROM cards WHERE id = ?1")?;
            let mut forget_record = tx.prepare_cached("DELETE FROM records WHERE id = ?1")?;
            let mut tell = tx.prepare_cached("INSERT INTO gone (id) VALUES (?1)")?;
            for id in &self.gone {
                forget_card.execute([id])?;
                forget_record.execute([id])?;
                tell.execute([id])?;
            }
            let mut add_card = tx.prepare_cached("INSERT INTO cards VALUES (?1, ?2)")?;
            let mut add_record = tx.prepare_cached("INSERT INTO records VALUES (?1, ?2)")?;
            for file in &self.read.files {
                let found = file
                    .as_ref()
                    .and_then(|file| Some((file, self.table.packed(file.number)?)));
                let Some((file, card)) = found else {
                    rows.push(NONE);
                    continue;
                };
                row += 1;
                let id = row.to_le_bytes();
                let mut data = file.stamp.to_vec();
                data.extend_from_slice(card);
                add_card.execute(params![row, seal(&[b"c", &id], &data)])?;
                if let Some(record) = &file.record {
                    add_record.execute(params![row, seal(&[b"r", &id], record)])?;
                }
                rows.push(row);
                written.push((file.number, row));
            }
            let mut newest = tx.prepare_cached(
                "SELECT first, data FROM words WHERE word = ?1 ORDER BY first DESC LIMIT 1",
            )?;
            let mut put = tx.prepare_cached("INSERT OR REPLACE INTO words VALUES (?1, ?2, ?3)")?;
            for (word, places) in self.read.from("") {
                let added: Vec<(u32, f32)> = places
                    .iter()
                    .map(|(place, weight)| (rows[*place as usize], *weight))
                    .filter(|(row, _)| *row != NONE)
                    .collect();
                let Some((mut first, _)) = added.first().copied() else {
                    continue;
                };
                // A short list is made longer, so that a word has few rows.
                let known: Option<(u32, Vec<u8>)> = newest
                    .query_row([word], |row| {
                        let data = row.get_ref(1)?.as_blob().unwrap_or_default();
                        let short = if data.len() < ROW { data } else { &[] };
                        Ok((row.get(0)?, short.to_vec()))
                    })
                    .optional()?;
                let (mut list, mut end) = (Out::default(), 0);
                if let Some((begins, data)) = known.filter(|(_, data)| !data.is_empty()) {
                    let bytes = unseal(&word_key(word, &begins.to_le_bytes()), &data)
                        .ok_or(Trouble::Damaged)?;
                    each_row(In(bytes), |row, _| end = row)?;
                    if end >= first {
                        return Err(Trouble::Damaged);
                    }
                    (first, list) = (begins, Out(bytes.to_vec()));
                }
                add_rows(&mut list, &mut end, added.into_iter());
                let data = seal(&word_key(word, &first.to_le_bytes()), &list.0);
                put.execute(params![word, first, data])?;
            }
        }
        set(tx, "last", &row.to_string())?;
        let live = self.table.files() as u64;
        let old = u64::from(row).saturating_sub(live + self.swept);
        if self.sweep.is_none() && old > SWEEP.max(live / 4) {
            self.sweep = Some((String::new(), old));
        }
        if let Some((from, count)) = self.sweep.take() {
            // Should this transaction fail, the sweep begins again later.
            let (last, table) = (self.last, &self.table);
            let live = |id: u32| id > last || table.of_row(id).is_some();
            match Self::sweep(tx, &from, live)? {
                Some(on) => self.sweep = Some((on, count)),
                None => {
                    self.swept += count;
                    set(tx, "swept", &self.swept.to_string())?;
                }
            }
        }
        Ok(written)
    }

    /// Takes rows that are gone out of the words after `from`, for a moment;
    /// where to go on, None when it is through. Any row is right before and
    /// after: what is swept was ignored.
    fn sweep(tx: &Connection, from: &str, live: impl Fn(u32) -> bool) -> Outcome<Option<String>> {
        let started = Instant::now();
        let mut after = from.to_owned();
        let mut next = tx.prepare_cached(
            "SELECT word, first, data FROM words WHERE word > ?1 ORDER BY word, first LIMIT 256",
        )?;
        let mut of_word = tx
            .prepare_cached("SELECT word, first, data FROM words WHERE word = ?1 ORDER BY first")?;
        let mut put =
            tx.prepare_cached("UPDATE words SET data = ?3 WHERE word = ?1 AND first = ?2")?;
        let mut forget = tx.prepare_cached("DELETE FROM words WHERE word = ?1 AND first = ?2")?;
        type Row = (String, u32, Vec<u8>);
        let read = |row: &rusqlite::Row| -> rusqlite::Result<Row> {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        };
        while started.elapsed() < Duration::from_millis(100) {
            let mut rows: Vec<Row> = next.query_map([&after], read)?.collect::<Result<_, _>>()?;
            let Some(last) = rows.last().map(|(word, ..)| word.clone()) else {
                return Ok(None);
            };
            // The last word may go on after the limit: it is taken whole.
            rows.retain(|(word, ..)| *word != last);
            let whole: Vec<Row> = of_word
                .query_map([&last], read)?
                .collect::<Result<_, _>>()?;
            rows.extend(whole);
            for (word, first, data) in rows {
                let key = first.to_le_bytes();
                let bytes = unseal(&word_key(&word, &key), &data).ok_or(Trouble::Damaged)?;
                let mut all = 0;
                let mut kept: Vec<(u32, f32)> = Vec::new();
                each_row(In(bytes), |row, weight| {
                    all += 1;
                    if live(row) {
                        kept.push((row, weight));
                    }
                })?;
                if kept.is_empty() {
                    forget.execute(params![word, first])?;
                } else if kept.len() < all {
                    let mut list = Out::default();
                    add_rows(&mut list, &mut 0, kept.into_iter());
                    put.execute(params![word, first, seal(&word_key(&word, &key), &list.0)])?;
                }
            }
            after = last;
        }
        Ok(Some(after))
    }

    /// What the scans take from a note; None for a file that is no note, or
    /// was replaced by another window a moment ago.
    pub(crate) fn record_of(&self, number: u32) -> Outcome<Option<NoteRecord>> {
        match self.packed_record(number)? {
            // What the file does not give back as it was written is damaged.
            Some(record @ PackedRecord::Written(..)) => {
                record.open().ok_or(Trouble::Damaged).map(Some)
            }
            record => Ok(record.and_then(PackedRecord::open)),
        }
    }

    /// The same as it is kept, to be opened without holding up others.
    pub(crate) fn packed_record(&self, number: u32) -> Outcome<Option<PackedRecord>> {
        if !self.card(number).is_some_and(Card::is_note) {
            return Ok(None);
        }
        if let Some(file) = self.read.file(number) {
            return Ok(file.record.clone().map(PackedRecord::Unwritten));
        }
        let row = self.table.row(number);
        Ok(self
            .db
            .prepare_cached("SELECT data FROM records WHERE id = ?1")?
            .query_row([row], |found| found.get(0))
            .optional()?
            .map(|data| PackedRecord::Written(row, data)))
    }

    /// Asks `answer` with a shelf that takes texts from `text`. The words it
    /// sees are those of one moment, whatever another window does.
    pub(crate) fn ask<T>(&self, text: &Texts, answer: impl FnOnce(&DiskShelf) -> T) -> Outcome<T> {
        let moment = self.db.unchecked_transaction()?;
        let shelf = DiskShelf {
            index: self,
            text,
            trouble: RefCell::new(None),
        };
        let answer = answer(&shelf);
        if let Some(trouble) = shelf.trouble.into_inner() {
            return Err(trouble);
        }
        moment.commit()?;
        Ok(answer)
    }

    /// Looks at every row for damage. For a thread that has time.
    pub(crate) fn check(dir: &Path, stop: &dyn Fn() -> bool) -> io::Result<bool> {
        let Some((_, file)) = index_files(dir)?
            .into_iter()
            .filter(|(_, file)| file.extension().is_some_and(|end| end == "db"))
            .max()
        else {
            return Ok(true);
        };
        match Self::check_file(&file, stop) {
            Ok(()) => Ok(true),
            Err(Trouble::Damaged) => Ok(false),
            Err(Trouble::NotNow(error)) => Err(error),
        }
    }

    fn check_file(file: &Path, stop: &dyn Fn() -> bool) -> Outcome<()> {
        let db = Connection::open_with_flags(file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        // In pieces, so that no long reading keeps the log from being emptied.
        let mut after: (String, u32) = Default::default();
        while !stop() {
            let mut rows = db.prepare_cached(
                "SELECT word, first, data FROM words WHERE (word, first) > (?1, ?2) ORDER BY word, first LIMIT 4096",
            )?;
            let mut rows = rows.query(params![after.0, after.1])?;
            let mut any = false;
            while let Some(row) = rows.next()? {
                any = true;
                let key: (String, u32) = (row.get(0)?, row.get(1)?);
                let data = row.get_ref(2)?.as_blob().map_err(|_| Trouble::Damaged)?;
                if key <= after || unseal(&word_key(&key.0, &key.1.to_le_bytes()), data).is_none() {
                    return Err(Trouble::Damaged);
                }
                after = key;
            }
            if !any {
                // The pages themselves: a lost one may hide rows from reading.
                let found: String = db.query_row("PRAGMA quick_check(1)", [], |row| row.get(0))?;
                return if found == "ok" {
                    Ok(())
                } else {
                    Err(Trouble::Damaged)
                };
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        Ok(())
    }

    pub(crate) fn dir(&self) -> &Path {
        &self.dir
    }
}

impl Drop for DiskIndex {
    fn drop(&mut self) {
        // What is not written is read again at the next start.
        let _ = self.settle(true, true);
    }
}

/// The text of the note at a path, if the file still has this stamp.
pub(crate) type Texts<'a> = dyn Fn(&str, &[u8; Stamp::BYTES]) -> Option<Arc<str>> + 'a;

/// The index as a search sees it.
pub(crate) struct DiskShelf<'i> {
    index: &'i DiskIndex,
    text: &'i Texts<'i>,
    trouble: RefCell<Option<Trouble>>,
}

impl DiskShelf<'_> {
    fn note(&self, done: Outcome<()>) {
        if let Err(trouble) = done {
            self.trouble.borrow_mut().get_or_insert(trouble);
        }
    }

    /// Gives `visit` each stored word from `from` on that `wanted` accepts,
    /// one row of notes after another.
    fn stored(
        &self,
        from: &str,
        to: &str,
        mut wanted: impl FnMut(&str) -> bool,
        mut visit: impl FnMut(&str, Posting),
    ) -> Outcome<()> {
        let table = &self.index.table;
        let mut statement = self.index.db.prepare_cached(
            "SELECT word, first, data FROM words WHERE word >= ?1 AND word < ?2 ORDER BY word, first",
        )?;
        let mut rows = statement.query([from, to])?;
        while let Some(row) = rows.next()? {
            let word = row.get_ref(0)?.as_str().map_err(|_| Trouble::Damaged)?;
            if !wanted(word) {
                continue;
            }
            let first: u32 = row.get(1)?;
            let data = row.get_ref(2)?.as_blob().map_err(|_| Trouble::Damaged)?;
            let bytes =
                unseal(&word_key(word, &first.to_le_bytes()), data).ok_or(Trouble::Damaged)?;
            each_row(In(bytes), |row, weight| {
                if let Some(doc) = table.of_row(row) {
                    visit(word, Posting { doc, weight });
                }
            })?;
        }
        Ok(())
    }
}

impl Shelf for DiskShelf<'_> {
    type Card<'a>
        = Packed<'a>
    where
        Self: 'a;

    fn numbers(&self) -> u32 {
        self.index.numbers()
    }

    fn card(&self, doc: u32) -> Option<Packed<'_>> {
        self.index.card(doc)
    }

    fn number(&self, path: &str) -> Option<u32> {
        self.index.number(path)
    }

    fn files(&self) -> usize {
        self.index.files()
    }

    fn total_length(&self) -> u64 {
        self.index.table.total_length
    }

    fn has_key(&self, key: &str) -> bool {
        self.index.table.has_key(key)
    }

    fn text(&self, doc: u32) -> Option<Arc<str>> {
        let card = self.index.card(doc).filter(|card| card.is_note())?;
        (self.text)(card.path(), &self.index.table.stamp(doc)?)
    }

    /// The host leaves short passages out: it knows them without their text.
    fn is_brief(&self, _: u32, _: &std::ops::Range<usize>) -> bool {
        false
    }

    fn words_from(
        &self,
        from: &str,
        quality: &mut dyn FnMut(&str) -> f32,
        hold: &mut dyn FnMut(Posting, f32),
    ) {
        // Each note is in one of the two, so its words still come in order.
        let good = std::cell::Cell::new(0.0);
        let done = self.stored(
            from,
            &beyond(from),
            |word| {
                good.set(quality(word));
                good.get() > 0.0
            },
            |_, posting| hold(posting, good.get()),
        );
        self.note(done);
        for buffer in [&self.index.read, &self.index.names] {
            for (word, places) in buffer.from(from) {
                let quality = quality(word);
                if quality > 0.0 {
                    buffer
                        .postings(places)
                        .for_each(|posting| hold(posting, quality));
                }
            }
        }
    }

    fn notes_with(&self, word: &str) -> usize {
        let mut count = 0;
        for buffer in [&self.index.read, &self.index.names] {
            if let Some(places) = buffer.words.get(word) {
                count += buffer.postings(places).count();
            }
        }
        // `word` itself and nothing longer.
        let done = self.stored(word, &format!("{word}\0"), |_| true, |_, _| count += 1);
        self.note(done);
        count
    }

    fn every_word(&self, visit: &mut dyn FnMut(&str, &[Posting])) {
        // Those only in memory, by word.
        let mut unwritten: std::collections::BTreeMap<&str, Vec<Posting>> = Default::default();
        for buffer in [&self.index.read, &self.index.names] {
            for (word, places) in &buffer.words {
                let notes = unwritten.entry(word).or_default();
                notes.extend(buffer.postings(places));
            }
        }
        unwritten.retain(|_, notes| !notes.is_empty());
        let mut unwritten = unwritten.into_iter().peekable();
        let mut word = String::new();
        let mut notes: Vec<Posting> = Vec::new();
        let mut finish = |word: &str, notes: &mut Vec<Posting>, end: bool| {
            // Words only in memory that come before this one, then this one.
            while let Some((other, more)) = unwritten.next_if(|(other, _)| end || *other <= word) {
                if other == word {
                    notes.extend_from_slice(&more);
                } else {
                    visit(other, &more);
                }
            }
            if !notes.is_empty() {
                visit(word, notes);
                notes.clear();
            }
        };
        let done = self.stored(
            "",
            &beyond(""),
            |_| true,
            |next, posting| {
                if next != word {
                    finish(&word, &mut notes, false);
                    word.clear();
                    word.push_str(next);
                }
                notes.push(posting);
            },
        );
        finish(&word, &mut notes, false);
        finish("", &mut notes, true);
        self.note(done);
    }
}
