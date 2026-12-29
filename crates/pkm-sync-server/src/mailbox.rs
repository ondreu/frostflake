//! Mailboxes for groups of devices that sync directly: what their devices
//! leave for each other, sealed (docs/p2p.md, "The user's own server as a
//! mailbox"). The server knows who may log in, and how much lies there; it can
//! read nothing of it.
//!
//! They have a database of their own, `mailbox.sqlite3`. Losing or deleting it
//! loses no note: the devices fill a new one. Its file shrinks when parcels go.

use std::{
    path::Path,
    sync::{Mutex, MutexGuard},
};

use rusqlite::{Connection, OptionalExtension, Transaction, params};

use crate::store::{StoreError, digest, private_database, random_hex};

/// How much one box holds unless the server is told otherwise.
pub const DEFAULT_LIMIT: u64 = 10 << 30;
/// How long a code for opening a box works.
pub const CODE_SECONDS: u64 = 60 * 60;
/// An upload that was not finished is kept so long for the device to go on.
const UNFINISHED_SECONDS: u64 = 24 * 60 * 60;
/// Many more than devices leave there; what is left over is put together.
const MOST_PARCELS: u64 = 4096;
const MOST_AHEAD: u64 = 1 << 32;
pub const MOST_DEVICES: usize = 256;
/// The visits of a device are written down this exactly.
const SEEN_SECONDS: u64 = 60;
/// A part of a box's contents ends with the row that reaches this many bytes
/// of notes and labels, so that every answer stays well below the 8 MiB the
/// apps read.
const PART: usize = 2 << 20;

#[derive(Debug)]
pub enum MailboxError {
    /// No such box, or no such thing in it.
    NotFound,
    /// The device is not on the box's list, or the code does not open one.
    Refused,
    /// The key list is not the one the request was made for.
    Overtaken,
    Full,
    /// The request makes no sense.
    Invalid,
    Store(StoreError),
}

impl From<rusqlite::Error> for MailboxError {
    fn from(error: rusqlite::Error) -> Self {
        match error.sqlite_error_code() {
            Some(rusqlite::ErrorCode::DiskFull) => Self::Full,
            _ => Self::Store(error.into()),
        }
    }
}

type Result<T> = std::result::Result<T, MailboxError>;

pub struct Mailboxes {
    database: Mutex<Connection>,
    limit: std::sync::atomic::AtomicU64,
}

/// A device on a box's list.
#[derive(Debug)]
pub struct Device {
    pub key: String,
    /// Seconds since its last visit, or since it was put on the list.
    pub age: u64,
    pub seen: bool,
    pub left: bool,
    pub note: Option<Vec<u8>>,
}

#[derive(Debug)]
pub struct Parcel {
    pub id: String,
    pub pieces: u32,
    pub size: u64,
    pub label: Vec<u8>,
}

#[derive(Debug)]
pub struct Contents {
    pub instance: String,
    pub change: u64,
    /// Nothing when the box is as the caller knows it.
    pub all: Option<All>,
    /// The row the next part starts from.
    pub next: Option<u64>,
}

#[derive(Debug)]
pub struct All {
    pub number: u64,
    pub keys: Option<Vec<u8>>,
    pub devices: Vec<Device>,
    pub parcels: Vec<Parcel>,
}

/// The next key list and who may log in from now on.
pub struct NewKeys {
    pub before: u64,
    pub number: u64,
    pub devices: Vec<String>,
    /// Everything sealed with the key before goes.
    pub empty: bool,
    pub keys: Vec<u8>,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS boxes (
    box TEXT PRIMARY KEY,
    instance TEXT NOT NULL,
    change INTEGER NOT NULL,
    number INTEGER NOT NULL,
    keys BLOB
) STRICT;
CREATE TABLE IF NOT EXISTS devices (
    box TEXT NOT NULL REFERENCES boxes ON DELETE CASCADE,
    key TEXT NOT NULL,
    added INTEGER NOT NULL,
    seen INTEGER,
    left_at INTEGER,
    note BLOB,
    PRIMARY KEY (box, key)
) STRICT;
CREATE TABLE IF NOT EXISTS parcels (
    parcel INTEGER PRIMARY KEY,
    box TEXT NOT NULL REFERENCES boxes ON DELETE CASCADE,
    id TEXT NOT NULL,
    started INTEGER NOT NULL,
    finished INTEGER,
    pieces INTEGER,
    label BLOB,
    size INTEGER NOT NULL DEFAULT 0,
    UNIQUE (box, id)
) STRICT;
CREATE TABLE IF NOT EXISTS pieces (
    parcel INTEGER NOT NULL REFERENCES parcels ON DELETE CASCADE,
    piece INTEGER NOT NULL,
    body BLOB NOT NULL,
    PRIMARY KEY (parcel, piece)
) STRICT;
CREATE TABLE IF NOT EXISTS codes (
    code_sha256 TEXT PRIMARY KEY,
    expires INTEGER NOT NULL
) STRICT;
";

fn is_key(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// A code as it was printed, whatever way it was typed.
fn plain(code: &str) -> String {
    code.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| match c.to_ascii_uppercase() {
            'O' => '0',
            'I' | 'L' => '1',
            c => c,
        })
        .collect()
}

/// Notes a change to the box, so that the devices read it again.
fn changed(transaction: &Transaction<'_>, at: &str) -> Result<()> {
    let count = transaction.execute("UPDATE boxes SET change = change + 1 WHERE box = ?1", [at])?;
    if count == 0 {
        return Err(MailboxError::NotFound);
    }
    Ok(())
}

fn list_devices(
    transaction: &Transaction<'_>,
    at: &str,
    devices: &[String],
    now: u64,
) -> Result<()> {
    if devices.is_empty() || devices.len() > MOST_DEVICES || !devices.iter().all(|key| is_key(key))
    {
        return Err(MailboxError::Invalid);
    }
    let listed: Vec<String> = transaction
        .prepare("SELECT key FROM devices WHERE box = ?1")?
        .query_map([at], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for key in listed.iter().filter(|key| !devices.contains(key)) {
        transaction.execute(
            "DELETE FROM devices WHERE box = ?1 AND key = ?2",
            params![at, key],
        )?;
    }
    for key in devices {
        transaction.execute(
            "INSERT INTO devices (box, key, added) VALUES (?1, ?2, ?3)
             ON CONFLICT (box, key) DO NOTHING",
            params![at, key, now as i64],
        )?;
    }
    Ok(())
}

impl Mailboxes {
    pub fn open(root: &Path) -> std::result::Result<Self, StoreError> {
        let path = root.join("mailbox.sqlite3");
        private_database(&path)?;
        let connection = Connection::open(&path)?;
        // Before the first table; an existing file keeps what it has.
        connection.pragma_update(None, "auto_vacuum", "FULL")?;
        connection.pragma_update(None, "journal_mode", "WAL")?;
        connection.pragma_update(None, "journal_size_limit", 64 << 20)?;
        connection.pragma_update(None, "synchronous", "FULL")?;
        connection.pragma_update(None, "foreign_keys", "ON")?;
        connection.execute_batch(SCHEMA)?;
        Ok(Self {
            database: Mutex::new(connection),
            limit: DEFAULT_LIMIT.into(),
        })
    }

    /// How many bytes one box may hold.
    pub fn set_limit(&self, bytes: u64) {
        self.limit
            .store(bytes, std::sync::atomic::Ordering::Relaxed);
    }

    fn database(&self) -> MutexGuard<'_, Connection> {
        self.database
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }

    /// Makes a one-time code that opens a box, as it is printed.
    pub fn new_code(&self, now: u64) -> std::result::Result<String, StoreError> {
        const DIGITS: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
        let random = random_hex(16)?;
        // Each pair of hex digits gives five unbiased bits.
        let code: String = (0..16)
            .map(|at| {
                let byte = u8::from_str_radix(&random[at * 2..at * 2 + 2], 16).unwrap_or(0);
                char::from(DIGITS[usize::from(byte & 31)])
            })
            .collect();
        let database = self.database();
        database.execute("DELETE FROM codes WHERE expires <= ?1", [now as i64])?;
        database.execute(
            "INSERT INTO codes (code_sha256, expires) VALUES (?1, ?2)",
            params![digest(&code), (now + CODE_SECONDS) as i64],
        )?;
        let groups: Vec<&str> = (0..4).map(|at| &code[at * 4..at * 4 + 4]).collect();
        Ok(groups.join("-"))
    }

    /// Opens the box `at` for `devices` with a code. A box that is there is
    /// emptied: who has a code of the server decides who may use it.
    pub fn open_box(&self, at: &str, code: &str, devices: &[String], now: u64) -> Result<()> {
        if !is_key(at) {
            return Err(MailboxError::Invalid);
        }
        let mut database = self.database();
        let transaction = database.transaction()?;
        let used = transaction.execute(
            "DELETE FROM codes WHERE code_sha256 = ?1 AND expires > ?2",
            params![digest(&plain(code)), now as i64],
        )?;
        if used == 0 {
            return Err(MailboxError::Refused);
        }
        transaction.execute(
            "INSERT INTO boxes (box, instance, change, number) VALUES (?1, ?2, 1, 0)
             ON CONFLICT (box) DO UPDATE
             SET change = change + 1, number = number + 1, keys = NULL",
            params![at, random_hex(16).map_err(MailboxError::Store)?],
        )?;
        transaction.execute("DELETE FROM parcels WHERE box = ?1", [at])?;
        transaction.execute("UPDATE devices SET note = NULL WHERE box = ?1", [at])?;
        list_devices(&transaction, at, devices, now)?;
        transaction.commit()?;
        Ok(())
    }

    /// Whether `key` may use the box now.
    pub fn may_enter(&self, at: &str, key: &str) -> Result<()> {
        let database = self.database();
        let found: Option<bool> = database
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM devices WHERE box = ?1 AND key = ?2)
                 FROM boxes WHERE box = ?1",
                params![at, key],
                |row| row.get(0),
            )
            .optional()?;
        match found {
            Some(true) => Ok(()),
            Some(false) => Err(MailboxError::Refused),
            None => Err(MailboxError::NotFound),
        }
    }

    /// What the box holds, or only that nothing changed since `known` (its
    /// instance and change). The rows are the devices and then the parcels; a
    /// part starts from the row `from`. Notes the visit of `key`.
    pub fn contents(
        &self,
        at: &str,
        key: &str,
        known: Option<(&str, u64)>,
        from: u64,
        now: u64,
    ) -> Result<Contents> {
        let mut database = self.database();
        let transaction = database.transaction()?;
        transaction.execute(
            "UPDATE devices SET seen = ?3, left_at = NULL WHERE box = ?1 AND key = ?2
             AND (seen IS NULL OR left_at IS NOT NULL OR seen NOT BETWEEN ?4 AND ?3)",
            params![at, key, now as i64, now.saturating_sub(SEEN_SECONDS) as i64],
        )?;
        type Row = (String, i64, i64, Option<Vec<u8>>);
        let (instance, change, number, keys): Row = transaction
            .query_row(
                "SELECT instance, change, number, keys FROM boxes WHERE box = ?1",
                [at],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?
            .ok_or(MailboxError::NotFound)?;
        let change = change as u64;
        if known == Some((&instance, change)) {
            transaction.commit()?;
            return Ok(Contents {
                instance,
                change,
                all: None,
                next: None,
            });
        }
        let (mut size, mut row_at, mut next) = (0, from, None);
        let mut devices = Vec::new();
        let count: i64 =
            transaction.query_row("SELECT COUNT(*) FROM devices WHERE box = ?1", [at], |row| {
                row.get(0)
            })?;
        let count = count as u64;
        let mut read = transaction.prepare(
            "SELECT key, added, seen, left_at IS NOT NULL, note FROM devices
                 WHERE box = ?1 ORDER BY key LIMIT -1 OFFSET ?2",
        )?;
        let rows = read.query_map(params![at, from.min(count) as i64], |row| {
            let (added, seen): (i64, Option<i64>) = (row.get(1)?, row.get(2)?);
            Ok(Device {
                key: row.get(0)?,
                age: now.saturating_sub(seen.unwrap_or(added) as u64),
                seen: seen.is_some(),
                left: row.get(3)?,
                note: row.get(4)?,
            })
        })?;
        for device in rows {
            if size >= PART {
                next = Some(row_at);
                break;
            }
            let device = device?;
            size += device.note.as_ref().map_or(0, Vec::len);
            devices.push(device);
            row_at += 1;
        }
        drop(read);
        let mut parcels = Vec::new();
        let mut read = transaction.prepare(
            "SELECT id, pieces, size, label FROM parcels
                 WHERE box = ?1 AND finished IS NOT NULL ORDER BY finished, parcel
                 LIMIT -1 OFFSET ?2",
        )?;
        let rows = read.query_map(
            params![at, row_at.saturating_sub(count).min(i64::MAX as u64) as i64],
            |row| {
                Ok(Parcel {
                    id: row.get(0)?,
                    pieces: row.get(1)?,
                    size: row.get::<_, i64>(2)? as u64,
                    label: row.get(3)?,
                })
            },
        )?;
        for parcel in rows {
            if next.is_some() {
                break;
            }
            if size >= PART {
                next = Some(row_at);
                break;
            }
            let parcel = parcel?;
            // The rest of a row is short, and there may be many.
            size += parcel.label.len() + 200;
            parcels.push(parcel);
            row_at += 1;
        }
        drop(read);
        transaction.commit()?;
        Ok(Contents {
            instance,
            change,
            all: Some(All {
                number: number as u64,
                keys: keys.filter(|_| from == 0),
                devices,
                parcels,
            }),
            next,
        })
    }

    /// Puts the next key list in the place of the one before; devices that
    /// are not on it are out from this moment.
    pub fn put_keys(&self, at: &str, key: &str, new: &NewKeys, now: u64) -> Result<()> {
        // Numbers go up by one, or by what a restored server lacks: a device
        // cannot use them all up.
        if new.number <= new.before || new.number - new.before > MOST_AHEAD {
            return Err(MailboxError::Invalid);
        }
        self.write(at, key, new.before, |transaction| {
            transaction.execute(
                "UPDATE boxes SET number = ?2, keys = ?3 WHERE box = ?1",
                params![at, new.number as i64, new.keys],
            )?;
            if new.empty {
                transaction.execute("DELETE FROM parcels WHERE box = ?1", [at])?;
                transaction.execute("UPDATE devices SET note = NULL WHERE box = ?1", [at])?;
            }
            list_devices(transaction, at, &new.devices, now)?;
            changed(transaction, at)
        })
    }

    pub fn put_note(&self, at: &str, key: &str, number: u64, note: &[u8]) -> Result<()> {
        // Also in a full box: by the notes the others know what to delete.
        self.write(at, key, number, |transaction| {
            transaction.execute(
                "UPDATE devices SET note = ?3 WHERE box = ?1 AND key = ?2",
                params![at, key, note],
            )?;
            changed(transaction, at)
        })
    }

    /// One change by `key`, sealed under the key list `number`.
    fn write<T>(
        &self,
        at: &str,
        key: &str,
        number: u64,
        work: impl FnOnce(&Transaction<'_>) -> Result<T>,
    ) -> Result<T> {
        let mut database = self.database();
        let transaction = database.transaction()?;
        // Asked in the same step as the change: a device that is taken off the
        // list at this moment writes before that or not at all.
        let current: Option<(i64, bool)> = transaction
            .query_row(
                "SELECT number, EXISTS (SELECT 1 FROM devices WHERE box = ?1 AND key = ?2)
                 FROM boxes WHERE box = ?1",
                params![at, key],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        match current {
            None => return Err(MailboxError::NotFound),
            Some((_, false)) => return Err(MailboxError::Refused),
            Some((current, _)) if current as u64 != number => {
                return Err(MailboxError::Overtaken);
            }
            Some(_) => {}
        }
        let done = work(&transaction)?;
        transaction.commit()?;
        Ok(done)
    }

    fn make_room(&self, transaction: &Transaction<'_>, at: &str, bytes: u64) -> Result<()> {
        let used: i64 = transaction.query_row(
            "SELECT COALESCE(SUM(size), 0) FROM parcels WHERE box = ?1",
            [at],
            |row| row.get(0),
        )?;
        let limit = self.limit.load(std::sync::atomic::Ordering::Relaxed);
        if used as u64 + bytes > limit {
            return Err(MailboxError::Full);
        }
        Ok(())
    }

    /// The pieces that are there of a parcel.
    pub fn pieces_of(&self, at: &str, id: &str) -> Result<Vec<u32>> {
        let database = self.database();
        let found = database
            .prepare(
                "SELECT piece FROM pieces JOIN parcels USING (parcel)
                 WHERE box = ?1 AND id = ?2 ORDER BY piece",
            )?
            .query_map(params![at, id], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(found)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn put_piece(
        &self,
        at: &str,
        key: &str,
        number: u64,
        id: &str,
        piece: u32,
        body: &[u8],
        now: u64,
    ) -> Result<()> {
        if !is_key(id) {
            return Err(MailboxError::Invalid);
        }
        self.write(at, key, number, |transaction| {
            transaction.execute(
                "DELETE FROM parcels WHERE box = ?1 AND finished IS NULL AND started < ?2",
                params![at, now.saturating_sub(UNFINISHED_SECONDS) as i64],
            )?;
            let count: i64 = transaction.query_row(
                "SELECT COUNT(*) FROM parcels WHERE box = ?1 AND id <> ?2",
                params![at, id],
                |row| row.get(0),
            )?;
            if count as u64 >= MOST_PARCELS {
                return Err(MailboxError::Full);
            }
            transaction.execute(
                "INSERT INTO parcels (box, id, started) VALUES (?1, ?2, ?3)
                 ON CONFLICT (box, id) DO NOTHING",
                params![at, id, now as i64],
            )?;
            let (parcel, there): (i64, bool) = transaction.query_row(
                "SELECT parcel, finished IS NOT NULL
                        OR EXISTS (SELECT 1 FROM pieces WHERE pieces.parcel = parcels.parcel
                                   AND piece = ?3)
                 FROM parcels WHERE box = ?1 AND id = ?2",
                params![at, id, piece],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            // Two devices that leave the same thing: its name says that the
            // content is the same.
            if there {
                return Ok(());
            }
            self.make_room(transaction, at, body.len() as u64)?;
            transaction.execute(
                "INSERT INTO pieces (parcel, piece, body) VALUES (?1, ?2, ?3)",
                params![parcel, piece, body],
            )?;
            transaction.execute(
                "UPDATE parcels SET size = size + ?2 WHERE parcel = ?1",
                params![parcel, body.len() as i64],
            )?;
            Ok(())
        })
    }

    /// Shows a parcel whose pieces are all there to the devices.
    pub fn finish_parcel(
        &self,
        at: &str,
        key: &str,
        number: u64,
        id: &str,
        pieces: u32,
        label: &[u8],
    ) -> Result<()> {
        self.write(at, key, number, |transaction| {
            let (parcel, whole, finished): (i64, bool, bool) = transaction
                .query_row(
                    "SELECT parcel, (SELECT COUNT(*) = ?3 AND MAX(piece) = ?3 - 1 FROM pieces
                                     WHERE pieces.parcel = parcels.parcel),
                            finished IS NOT NULL
                     FROM parcels WHERE box = ?1 AND id = ?2",
                    params![at, id, pieces],
                    |row| {
                        let whole = row.get::<_, Option<bool>>(1)? == Some(true);
                        Ok((row.get(0)?, whole, row.get(2)?))
                    },
                )
                .optional()?
                .ok_or(MailboxError::NotFound)?;
            if !whole {
                return Err(MailboxError::NotFound);
            }
            if finished {
                return Ok(());
            }
            self.make_room(transaction, at, label.len() as u64)?;
            transaction.execute(
                "UPDATE parcels SET pieces = ?2, label = ?3, size = size + ?4,
                        finished = (SELECT change FROM boxes WHERE box = ?5)
                 WHERE parcel = ?1",
                params![parcel, pieces, label, label.len() as i64, at],
            )?;
            changed(transaction, at)
        })
    }

    pub fn piece(&self, at: &str, id: &str, piece: u32) -> Result<Vec<u8>> {
        self.database()
            .query_row(
                "SELECT body FROM pieces JOIN parcels USING (parcel)
                 WHERE box = ?1 AND id = ?2 AND piece = ?3 AND finished IS NOT NULL",
                params![at, id, piece],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(MailboxError::NotFound)
    }

    pub fn delete_parcel(&self, at: &str, key: &str, number: u64, id: &str) -> Result<()> {
        self.write(at, key, number, |transaction| {
            let gone = transaction.execute(
                "DELETE FROM parcels WHERE box = ?1 AND id = ?2",
                params![at, id],
            )?;
            if gone == 0 {
                return Err(MailboxError::NotFound);
            }
            changed(transaction, at)
        })
    }

    /// `key` does not come any more. The box goes with the last one.
    pub fn leave(&self, at: &str, key: &str, now: u64) -> Result<()> {
        let mut database = self.database();
        let transaction = database.transaction()?;
        transaction.execute(
            "UPDATE devices SET left_at = ?3, note = NULL WHERE box = ?1 AND key = ?2",
            params![at, key, now as i64],
        )?;
        changed(&transaction, at)?;
        let used: bool = transaction.query_row(
            "SELECT EXISTS (SELECT 1 FROM devices
                            WHERE box = ?1 AND seen IS NOT NULL AND left_at IS NULL)",
            [at],
            |row| row.get(0),
        )?;
        if !used {
            transaction.execute("DELETE FROM boxes WHERE box = ?1", [at])?;
        }
        transaction.commit()?;
        Ok(())
    }

    /// How many bytes and parcels the box holds, for tests and the operator.
    pub fn size(&self, at: &str) -> Result<(u64, u64)> {
        let found: (i64, i64) = self.database().query_row(
            "SELECT COALESCE(SUM(size), 0), COUNT(*) FROM parcels WHERE box = ?1",
            [at],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        Ok((found.0 as u64, found.1 as u64))
    }
}
