//! What a user's own devices tell each other and nobody else: the AI setup
//! with its keys, the app's chats, and which devices are the user's.
//!
//! A group has devices, not people: a shared notebook has members that
//! belong to somebody else. So this is apart from the log, which every
//! member keeps for good. After a session, on its encrypted connection, each
//! side says whether its user called the other device their own. Only when
//! both did, each sends the records the other lacks. The device holds them
//! in memory only; the app keeps them where it keeps its secrets.
//!
//! A record is a name and bytes the app understands (`own-sync.ts`). The
//! same bytes on both sides mean nothing is sent.

use std::collections::BTreeMap;

use pkm_pairing::AsyncConn;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::{
    Hash,
    session::{PRIVATE, SessionError, exchange},
    store::{Reader, put_bytes},
};

/// The records by name. Never logged: some hold keys.
pub type Records = BTreeMap<String, Zeroizing<Vec<u8>>>;

/// Limits on what another device may send. The app keeps below them
/// (`own-sync.ts`).
pub const MAX_RECORD: usize = 2 * 1024 * 1024;
pub const MAX_NAME: usize = 200;
const MAX_RECORDS: usize = 20_000;
const MAX_TOTAL: usize = 64 * 1024 * 1024;
/// Records move in messages of about this size.
const CHUNK: usize = 1024 * 1024;
/// Names that may be many: when not all records fit into one exchange, these
/// wait for a later one.
const MANY: &str = "chat:";

/// What the other device said and sent.
#[derive(Default)]
pub struct Shared {
    /// Its user called this device their own, too.
    pub own: bool,
    pub received: Records,
}

/// Whether a record may be sent and is taken.
pub fn fits(name: &str, bytes: &[u8]) -> bool {
    !name.is_empty() && name.len() <= MAX_NAME && bytes.len() <= MAX_RECORD
}

fn digest(bytes: &[u8]) -> Hash {
    Hash(Sha256::digest(bytes).into())
}

/// What one exchange is about, in the order it is sent. The chats start
/// somewhere else each time: past the limits, or behind some that the other
/// app does not keep, each still has its turn.
fn chosen(records: &Records) -> Vec<(&str, &[u8])> {
    let fitting = records
        .iter()
        .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
        .filter(|(name, bytes)| fits(name, bytes));
    let (mut many, mut out): (Vec<_>, Vec<_>) =
        fitting.partition(|(name, _)| name.starts_with(MANY));
    if !many.is_empty() {
        let mut start = [0; 8];
        getrandom::fill(&mut start).expect("the system random generator works");
        let start = u64::from_be_bytes(start) % many.len() as u64;
        many.rotate_left(start as usize);
    }
    out.extend(many);
    out.truncate(MAX_RECORDS);
    out
}

fn digests(records: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out = vec![PRIVATE];
    out.extend((records.len() as u64).to_be_bytes());
    for (name, bytes) in records {
        put_bytes(&mut out, name.as_bytes());
        out.extend(digest(bytes).0);
    }
    out
}

fn parse_digests(bytes: &[u8]) -> Option<BTreeMap<String, Hash>> {
    let mut reader = Reader(bytes);
    (reader.u8()? == PRIVATE).then_some(())?;
    let count = reader.count()?;
    (count <= MAX_RECORDS).then_some(())?;
    let mut out = BTreeMap::new();
    for _ in 0..count {
        let name = reader.text()?;
        out.insert(name, Hash(reader.take(32)?.try_into().ok()?));
    }
    reader.0.is_empty().then_some(out)
}

async fn send(
    conn: &mut impl AsyncConn,
    mine: &[(&str, &[u8])],
    have: &BTreeMap<String, Hash>,
    goes_on: &dyn Fn() -> bool,
) -> Result<(), SessionError> {
    let mut message = Zeroizing::new(vec![PRIVATE]);
    let mut total = 0;
    for (name, bytes) in mine {
        // The two lengths in front take 8 bytes each. What does not fit any
        // more goes in the next exchange.
        let size = name.len() + bytes.len() + 16;
        if have.get(*name) == Some(&digest(bytes)) || total + size > MAX_TOTAL {
            continue;
        }
        total += size;
        put_bytes(&mut message, name.as_bytes());
        put_bytes(&mut message, bytes);
        if message.len() >= CHUNK {
            if !goes_on() {
                return Err(SessionError::Protocol);
            }
            conn.send(&message).await?;
            message = Zeroizing::new(vec![PRIVATE]);
        }
    }
    if message.len() > 1 {
        if !goes_on() {
            return Err(SessionError::Protocol);
        }
        conn.send(&message).await?;
    }
    // An empty one: that was all.
    conn.send(&[PRIVATE]).await?;
    Ok(())
}

/// Takes what comes. One record that may not be taken is left out, and so is
/// what is past the limits; the others count.
async fn receive(
    conn: &mut impl AsyncConn,
    goes_on: &dyn Fn() -> bool,
) -> Result<Records, SessionError> {
    let mut records = Records::new();
    let mut total = 0;
    loop {
        let message = Zeroizing::new(conn.recv().await?);
        if !goes_on() {
            return Err(SessionError::Protocol);
        }
        let [PRIVATE, rest @ ..] = message.as_slice() else {
            return Err(SessionError::Protocol);
        };
        if rest.is_empty() {
            return Ok(records);
        }
        total += rest.len();
        if total > 2 * MAX_TOTAL {
            return Err(SessionError::Protocol);
        }
        let mut reader = Reader(rest);
        while !reader.0.is_empty() {
            let name = reader.text().ok_or(SessionError::Protocol)?;
            let bytes = Zeroizing::new(reader.bytes().ok_or(SessionError::Protocol)?);
            if fits(&name, &bytes) && records.len() < MAX_RECORDS && total <= MAX_TOTAL {
                records.insert(name, bytes);
            }
        }
    }
}

/// Runs after a session that ended well, on the same connection. `mine` is
/// `None` when the user did not call the other device their own: then it is
/// told only that. `goes_on` is asked before anything is sent and when
/// something came: it ends for a device that was removed in the meantime, or
/// that the user no longer calls their own.
pub async fn share(
    conn: &mut impl AsyncConn,
    initiator: bool,
    mine: Option<&Records>,
    goes_on: &dyn Fn() -> bool,
) -> Result<Shared, SessionError> {
    let theirs = exchange(conn, initiator, vec![PRIVATE, u8::from(mine.is_some())]).await?;
    let own = match theirs.as_slice() {
        [PRIVATE, 0] => false,
        [PRIVATE, 1] => true,
        _ => return Err(SessionError::Protocol),
    };
    let (Some(mine), true) = (mine, own) else {
        return Ok(Shared {
            own,
            received: Records::new(),
        });
    };
    if !goes_on() {
        return Err(SessionError::Protocol);
    }
    let mine = &chosen(mine);
    let have = exchange(conn, initiator, digests(mine)).await?;
    let have = parse_digests(&have).ok_or(SessionError::Protocol)?;
    let received = if initiator {
        send(conn, mine, &have, goes_on).await?;
        receive(conn, goes_on).await?
    } else {
        let received = receive(conn, goes_on).await?;
        send(conn, mine, &have, goes_on).await?;
        received
    };
    Ok(Shared { own, received })
}
