//! The device behind its lock, and beside it the one thing that nobody may
//! have to wait for or guess: who is a member. A pass or a session may hold
//! the device for long, and just then take in that a device was removed.

use std::{
    cell::RefCell,
    collections::BTreeSet,
    ops::{Deref, DerefMut},
    sync::Arc,
};

use pkm_mesh::{Device, MemberKey};
use tokio::sync::{Mutex, MutexGuard, OwnedMutexGuard};

pub trait HasDevice {
    fn device(&self) -> &Device;
}

pub struct Live<S> {
    state: Mutex<S>,
    /// As the device's roster has them, at every moment.
    members: RefCell<BTreeSet<MemberKey>>,
    turn: Arc<Mutex<()>>,
}

/// See [`Live::turn`].
pub type Turn = OwnedMutexGuard<()>;

impl<S: HasDevice> Live<S> {
    pub fn new(state: S) -> Self {
        let members = RefCell::new(members(&state));
        Self {
            state: Mutex::new(state),
            members,
            turn: Arc::default(),
        }
    }

    pub async fn lock(&self) -> Held<'_, S> {
        Held {
            state: self.state.lock().await,
            members: &self.members,
        }
    }

    /// The turn that a removal and the sending of a list of members to the
    /// user's server take one after the other: a list that is on its way
    /// during a removal could let the removed device in again. The turn first,
    /// then the device; whoever holds the device does not wait for the turn.
    pub async fn turn(&self) -> Turn {
        Arc::clone(&self.turn).lock_owned().await
    }

    /// Whether exactly these are the members now.
    pub fn are(&self, members: &BTreeSet<MemberKey>) -> bool {
        *self.members.borrow() == *members
    }

    /// Whether `peer` is a member now, whoever holds the device.
    pub fn is_member(&self, peer: &MemberKey) -> bool {
        self.members.borrow().contains(peer)
    }
}

fn members(state: &impl HasDevice) -> BTreeSet<MemberKey> {
    let roster = &state.device().roster;
    roster.members().into_keys().collect()
}

/// The device, held. Whatever may change who is a member goes through
/// [`Held::change`].
pub struct Held<'a, S: HasDevice> {
    state: MutexGuard<'a, S>,
    members: &'a RefCell<BTreeSet<MemberKey>>,
}

impl<S: HasDevice> Held<'_, S> {
    /// Changes the device, and in the same step, before anything else runs,
    /// who counts as a member.
    pub fn change<R>(&mut self, change: impl FnOnce(&mut S) -> R) -> R {
        let result = change(&mut self.state);
        *self.members.borrow_mut() = members(&*self.state);
        result
    }
}

impl<S: HasDevice> Deref for Held<'_, S> {
    type Target = S;
    fn deref(&self) -> &S {
        &self.state
    }
}

impl<S: HasDevice> DerefMut for Held<'_, S> {
    fn deref_mut(&mut self) -> &mut S {
        &mut self.state
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pkm_mesh::{RecoveryKit, session::at_once};

    impl HasDevice for Device {
        fn device(&self) -> &Device {
            self
        }
    }

    /// The desk and the phone, and what the desk's group says once the phone
    /// was removed on a third device.
    fn removed_elsewhere() -> (Device, MemberKey, Device) {
        let root = RecoveryKit::generate().root_key("pass");
        let mut desk = Device::first(&root, "Desk");
        let mut join = |name: &str| {
            let new = Device::joining(desk.roster.create_op().clone()).unwrap();
            desk.approve(new.member_key(), name).unwrap();
            new
        };
        let (phone, mut laptop) = (join("Phone"), join("Laptop"));
        pkm_mesh::connect(&mut desk, &mut laptop, None).unwrap();
        laptop.remove(phone.member_key()).unwrap();
        (desk, phone.member_key(), laptop)
    }

    #[test]
    fn a_removal_counts_at_once_while_the_session_that_brought_it_still_holds_the_device() {
        let (desk, phone, laptop) = removed_elsewhere();
        let live = Live::new(desk);
        assert!(live.is_member(&phone));
        let mut held = at_once(live.lock());
        // A pass that holds the device hides nobody.
        assert!(live.is_member(&phone) && live.is_member(&laptop.member_key()));
        held.change(|desk| {
            let ops = laptop.roster.missing_for(&desk.roster.ids());
            desk.roster.receive(&ops)
        })
        .unwrap();
        // Still held: what follows is written down first.
        assert!(!live.is_member(&phone), "gets nothing any more");
        assert!(live.is_member(&laptop.member_key()));
        drop(held);
        assert!(!live.is_member(&phone));
    }

    /// A list of members goes to the user's server only in its turn, and is
    /// compared with who is a member then.
    #[test]
    fn a_removal_and_a_list_wait_for_each_other() {
        let (desk, phone, _) = removed_elsewhere();
        let live = Live::new(desk);
        let copy: BTreeSet<_> = at_once(live.lock()).roster.members().into_keys().collect();
        assert!(live.are(&copy));
        let removing = at_once(live.turn());
        assert!(live.turn.try_lock().is_err(), "a list waits");
        let mut held = at_once(live.lock());
        held.change(|desk| desk.remove(phone)).unwrap();
        // The device is still held, to save the removal.
        assert!(!live.are(&copy));
        drop(removing);
        let _list = at_once(live.turn());
        assert!(live.turn.try_lock().is_err(), "a removal waits");
    }
}
