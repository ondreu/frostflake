//! Who is a member at this moment, beside the device and never locked for
//! long: a pass or a session may hold the device for a while, and just then
//! take in that a device was removed.
//!
//! And the turn: a removal and the sending of a list of members to the user's
//! server wait for each other. A list that is on its way during a removal
//! could arrive after it and let the removed device in again.
//!
//! The order is the turn first, then the device. Whoever holds the device
//! does not wait for the turn.

use std::{
    collections::BTreeSet,
    sync::{
        Arc, Condvar, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use pkm_mesh::{MemberKey, Roster};

#[derive(Default)]
struct Waiting {
    taken: Mutex<bool>,
    free: Condvar,
}

pub struct Members {
    now: Mutex<BTreeSet<MemberKey>>,
    turn: Arc<Waiting>,
    /// The app closes: nobody waits any more.
    closing: AtomicBool,
}

/// The turn, until it is dropped.
pub struct Turn(Arc<Waiting>);

impl Drop for Turn {
    fn drop(&mut self) {
        *lock(&self.0.taken) = false;
        self.0.free.notify_one();
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Members {
    pub fn new(roster: &Roster) -> Self {
        Self {
            now: Mutex::new(roster.members().into_keys().collect()),
            turn: Arc::default(),
            closing: AtomicBool::new(false),
        }
    }

    /// Takes over what the device now says. Whoever changed its roster calls
    /// this before the device is saved or let go.
    pub fn set(&self, roster: &Roster) {
        *lock(&self.now) = roster.members().into_keys().collect();
    }

    pub fn is_member(&self, key: &MemberKey) -> bool {
        lock(&self.now).contains(key)
    }

    /// Whether exactly these are the members.
    pub fn are(&self, members: &BTreeSet<MemberKey>) -> bool {
        *lock(&self.now) == *members
    }

    pub fn close(&self) {
        self.closing.store(true, Ordering::SeqCst);
    }

    /// Waits for the turn as long as `goes_on` says so and the app is open.
    pub fn turn(&self, goes_on: &dyn Fn() -> bool) -> Option<Turn> {
        let mut taken = lock(&self.turn.taken);
        while *taken {
            if self.closing.load(Ordering::SeqCst) || !goes_on() {
                return None;
            }
            let waited = self
                .turn
                .free
                .wait_timeout(taken, Duration::from_millis(50));
            taken = waited.unwrap_or_else(|poisoned| poisoned.into_inner()).0;
        }
        *taken = true;
        Some(Turn(Arc::clone(&self.turn)))
    }
}
