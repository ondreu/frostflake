//! How often a device wants to be called. A phone that syncs while its app is
//! closed is woken by every session: it reads the whole folder twice and holds
//! the radio on. So it says at the end of a session that it is quiet, and the
//! others leave it alone until they have something new for it, or until it has
//! been silent for as long as it said.
//!
//! An earlier version hangs up before this; then neither side knows, and the
//! sessions go on at the usual pace. Kept in memory only: after a start the
//! first session tells it again.

use std::collections::{BTreeMap, BTreeSet};

use pkm_pairing::AsyncConn;

use crate::{
    Device, Frontier, Hash, MemberKey,
    membership::OpId,
    session::{PACE, SessionError, exchange},
};

/// The longest silence a device may ask for. One that asks for more would
/// look present on the device map long after it is gone.
pub const MOST_SECONDS: u32 = 60 * 60;

/// What both devices had at the end of a session, as far as one of them can
/// tell. Equal to the one now: a session would bring the other nothing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mark {
    pub frontier: Frontier,
    pub roster: BTreeSet<OpId>,
    /// Counts the changes of what only the user's own devices know.
    pub private: u64,
    /// Of the guests that are let in now.
    pub guests: Hash,
}

impl Mark {
    pub fn of(device: &Device, private: u64, guests: Hash) -> Self {
        Self {
            frontier: device.replica.frontier(),
            roster: device.roster.ids(),
            private,
            guests,
        }
    }
}

struct Quiet {
    every: u64,
    /// When the last session with it ended (Unix seconds).
    at: u64,
    had: Mark,
}

/// The devices that asked to be left alone.
#[derive(Default)]
pub struct Paces(BTreeMap<MemberKey, Quiet>);

impl Paces {
    /// A session with `peer` ended at `at`, and it wants to be called every
    /// `every` seconds (0: as always).
    pub fn told(&mut self, peer: MemberKey, every: u32, at: u64, had: Mark) {
        if every == 0 {
            self.0.remove(&peer);
            return;
        }
        let every = u64::from(every.min(MOST_SECONDS));
        self.0.insert(peer, Quiet { every, at, had });
    }

    /// Whether `peer` is left alone at `now` by a device that has `mark`.
    pub fn rests(&self, peer: &MemberKey, now: u64, mark: &Mark) -> bool {
        self.0.get(peer).is_some_and(|quiet| {
            // A clock that was set back does not keep it alone forever.
            (quiet.at..quiet.at + quiet.every).contains(&now) && quiet.had == *mark
        })
    }

    /// The seconds between its sessions, when it is quiet.
    pub fn every(&self, peer: &MemberKey) -> u64 {
        self.0.get(peer).map_or(0, |quiet| quiet.every)
    }
}

/// Runs after a session that ended well, on the same connection, as the last
/// thing. `mine` is how often this device wants to be called, in seconds, and
/// 0 when it does not mind. Returns what the other one wants.
pub async fn share(
    conn: &mut impl AsyncConn,
    initiator: bool,
    mine: u32,
) -> Result<u32, SessionError> {
    let mut message = vec![PACE];
    message.extend(mine.to_be_bytes());
    let theirs = exchange(conn, initiator, message).await?;
    match theirs.as_slice() {
        [PACE, seconds @ ..] => seconds
            .try_into()
            .map(u32::from_be_bytes)
            .map_err(|_| SessionError::Protocol),
        _ => Err(SessionError::Protocol),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::RecoveryKit;

    #[test]
    fn a_quiet_device_is_left_alone_until_there_is_news_or_its_time_is_over() {
        let root = RecoveryKit::generate().root_key("pass");
        let mut device = Device::first(&root, "Desktop");
        let phone = device.member_key();
        let none = Hash([0; 32]);
        let had = Mark::of(&device, 0, none);
        let mut paces = Paces::default();
        assert!(!paces.rests(&phone, 1000, &had), "it never asked");
        paces.told(phone, 900, 1000, had.clone());
        assert!(paces.rests(&phone, 1899, &had));
        assert!(!paces.rests(&phone, 1900, &had), "its time is over");
        assert!(!paces.rests(&phone, 999, &had), "the clock was set back");
        assert!(!paces.rests(&phone, 1001, &Mark::of(&device, 1, none)));
        assert!(!paces.rests(&phone, 1001, &Mark::of(&device, 0, Hash([1; 32]))));
        device.replica.write("Note.md", Some(b"new\n".to_vec()));
        assert!(!paces.rests(&phone, 1001, &Mark::of(&device, 0, none)));
        paces.told(phone, 0, 1001, had.clone());
        assert!(!paces.rests(&phone, 1002, &had), "it is not quiet any more");
        paces.told(phone, u32::MAX, 1000, had);
        assert_eq!(paces.every(&phone), u64::from(MOST_SECONDS));
    }
}
