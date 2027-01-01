//! Private sessions ([`pkm_mesh::guest`]) at a device that runs in a tab;
//! the counterpart of `guests` in `pkm-mesh-native`, with the same rules.

use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
    sync::Arc,
    time::Duration,
};

use n0_future::time::Instant;
use pkm_mesh::{
    Device, DeviceKey, Hash, MemberKey, Signer,
    disk::Applied,
    guest::{
        self, Change, Desk, End, Grant, GuestView, Guests, Listing, NotDone, Pass, Reply, Standing,
        Terms, Why,
    },
    handshake::PairError,
    membership::OpId,
};
use pkm_pairing::AsyncConn;

use crate::{
    host::WebDisk,
    mesh::{Inner, now},
    net::WebConn,
};

/// How many connections one guest may have at a time. It uses three.
const MOST_CONNECTIONS: usize = 6;
/// How long after its last word a guest is still shown as here.
const HERE: Duration = Duration::from_secs(30);

pub struct Side {
    known: RefCell<Guests>,
    files: RefCell<Arc<Listing>>,
    here: RefCell<BTreeMap<MemberKey, Here>>,
}

#[derive(Default)]
struct Here {
    connections: usize,
    last: Option<Instant>,
}

impl Side {
    pub fn open(saved: Option<&[u8]>) -> Self {
        Self {
            known: RefCell::new(Guests::from_bytes(saved, now())),
            files: RefCell::default(),
            here: RefCell::default(),
        }
    }

    /// Changes with what the other members are told.
    pub fn mark(&self) -> Hash {
        self.known.borrow().mark()
    }
}

impl Inner {
    /// Nothing runs between making the bytes and handing them over, so a
    /// later save never overtakes an earlier one.
    async fn save_guests(&self) -> Result<(), String> {
        let bytes = self.guests.known.borrow().to_bytes();
        self.host.keep_guests(&bytes).await
    }

    fn device_key(&self) -> DeviceKey {
        DeviceKey::from_secret(self.secret)
    }

    async fn vault_op(&self) -> OpId {
        self.state.lock().await.device.roster.create_op().id()
    }

    /// Lets a guest in for some hours. Saved before this returns.
    pub async fn let_in(
        &self,
        key: MemberKey,
        name: &str,
        terms: Terms,
    ) -> Result<Pass, PairError> {
        let failed = |message: String| PairError::Io(std::io::Error::other(message));
        let (vault, devices) = {
            let state = self.state.lock().await;
            let vault = state.device.roster.create_op().id();
            (vault, state.device.roster.members())
        };
        let mine = self.device_key();
        let me = mine.member_key();
        if !self.is_member(&me) {
            return Err(PairError::NotAMember);
        }
        let grant = Grant::new(&mine, &vault, key, name, terms, now());
        let granted = self.guests.known.borrow_mut().grant(grant.clone(), now());
        if !granted {
            return Err(failed("too many guests".into()));
        }
        if let Err(error) = self.save_guests().await {
            let end = End::new(&mine, &vault, &key);
            let mut known = self.guests.known.borrow_mut();
            known.end(&vault, &key, &end, &|_| true);
            return Err(failed(error));
        }
        let mut members = vec![(me, self.this_device().0)];
        members.extend(
            devices
                .into_iter()
                .filter(|(key, _)| *key != me)
                .map(|(key, member)| (key, member.name)),
        );
        self.host.changed(Vec::new());
        // The others hear of it now.
        self.soon.notify_one();
        Ok(Pass {
            vault,
            grant,
            members,
        })
    }

    /// The guests that are let in now.
    pub fn guests(&self) -> Vec<GuestView> {
        let here = self.guests.here.borrow();
        let here = |key: &MemberKey| {
            let last = here.get(key).and_then(|here| here.last);
            last.is_some_and(|last| last.elapsed() < HERE)
        };
        let known = self.guests.known.borrow();
        known.views(now(), &|key| self.is_member(key), &here)
    }

    /// See `Mesh::end_guest`.
    pub async fn end_guest(&self, fingerprint: &str) -> Result<(), &'static str> {
        let vault = self.vault_op().await;
        let mine = self.device_key();
        if !self.is_member(&mine.member_key()) {
            return Err("not_a_member");
        }
        {
            let mut known = self.guests.known.borrow_mut();
            let guest = known.named(fingerprint).ok_or("unknown")?;
            let end = End::new(&mine, &vault, &guest);
            known.end(&vault, &guest, &end, &|key| self.is_member(key));
        }
        let saved = self.save_guests().await;
        self.host.changed(Vec::new());
        self.soon.notify_one();
        saved.map_err(|_| "not_saved")
    }

    /// Tells the member at the other end of the guests, and hears of theirs.
    /// A failure costs nothing: the next session does it again.
    pub async fn share_guests(&self, conn: &mut WebConn, initiator: bool) {
        let mine = self.guests.known.borrow().to_bytes();
        let Ok(theirs) = guest::share(conn, initiator, mine).await else {
            return;
        };
        let news = {
            let state = self.state.lock().await;
            let mut known = self.guests.known.borrow_mut();
            guest::take(&mut known, &state.device, &theirs, now())
        };
        if let Ok(true) = news {
            // Kept in memory also when that fails; the next news saves all.
            let _ = self.save_guests().await;
            self.host.changed(Vec::new());
            self.soon.notify_one();
        }
    }

    /// What guests see of the vault. Costs nothing while there is none.
    pub fn list_for_guests(&self, device: &Device, applied: &Applied) {
        if self.guests.here.borrow().is_empty() {
            return;
        }
        let files = guest::listing(device, applied);
        let mut shown = self.guests.files.borrow_mut();
        if **shown != files {
            *shown = Arc::new(files);
        }
    }

    pub async fn serve_guest(&self, conn: &mut impl AsyncConn) -> Result<(), String> {
        let desk = GuestDesk {
            vault: self.vault_op().await,
            key: self.device_key(),
            inner: self,
            guest: Cell::new(None),
            crowded: Cell::new(false),
            new: Cell::new(false),
        };
        let served = guest::serve(conn, &desk).await;
        served.map(|_| ()).map_err(|error| format!("{error:?}"))
    }
}

/// One connection of a guest.
struct GuestDesk<'a> {
    inner: &'a Inner,
    vault: OpId,
    key: DeviceKey,
    /// Whose it is, once it proved that.
    guest: Cell<Option<MemberKey>>,
    /// The guest has too many already.
    crowded: Cell<bool>,
    /// This device heard of the guest from itself, and saves that yet.
    new: Cell<bool>,
}

impl Drop for GuestDesk<'_> {
    fn drop(&mut self) {
        let Some(guest) = self.guest.get() else {
            return;
        };
        let mut here = self.inner.guests.here.borrow_mut();
        if let Some(it) = here.get_mut(&guest) {
            it.connections -= 1;
            if it.connections == 0 {
                here.remove(&guest);
            }
        }
    }
}

impl GuestDesk<'_> {
    async fn save_new(&self) {
        if self.new.replace(false) {
            let _ = self.inner.save_guests().await;
            self.inner.soon.notify_one();
        }
    }
}

impl Desk for GuestDesk<'_> {
    fn signer(&self) -> &dyn Signer {
        &self.key
    }

    fn vault(&self) -> OpId {
        self.vault
    }

    async fn shown(&self, grant: &Grant) {
        // Of a member only: what a stranger shows takes no place here.
        if self.inner.is_member(&grant.granter) {
            let mut known = self.inner.guests.known.borrow_mut();
            self.new.set(known.learn(&self.vault, grant, now()));
        }
        self.save_new().await;
        if self.standing(&grant.guest).is_err() {
            return;
        }
        {
            let mut here = self.inner.guests.here.borrow_mut();
            let it = here.entry(grant.guest).or_default();
            if it.connections >= MOST_CONNECTIONS {
                self.crowded.set(true);
                return;
            }
            it.connections += 1;
        }
        self.guest.set(Some(grant.guest));
        // The vault as it is, for the first one that comes.
        let state = self.inner.state.lock().await;
        self.inner.list_for_guests(&state.device, &state.applied);
    }

    fn standing(&self, guest: &MemberKey) -> Result<Standing, Why> {
        // A device that was removed says nothing about the vault any more.
        if !self.inner.is_member(&self.key.member_key()) {
            return Err(Why::Unknown);
        }
        let member = |key: &MemberKey| self.inner.is_member(key);
        let known = self.inner.guests.known.borrow();
        let standing = known.standing(guest, now(), &member)?;
        if let Some(it) = self.inner.guests.here.borrow_mut().get_mut(guest) {
            it.last = Some(Instant::now());
        }
        Ok(standing)
    }

    fn files(&self) -> Arc<Listing> {
        Arc::clone(&self.inner.guests.files.borrow())
    }

    async fn read(&self, path: &str) -> Option<Vec<u8>> {
        use pkm_mesh::disk::AsyncDisk;
        let disk = WebDisk {
            host: &self.inner.host,
            written: RefCell::default(),
        };
        let apart = disk.kept_apart(&[path]).await.ok()?;
        if !apart.is_empty() {
            return None;
        }
        disk.read(path).await.ok()
    }

    async fn change(&self, change: &Change, bytes: Vec<u8>) -> Reply {
        let inner = self.inner;
        let mut state = inner.state.lock().await;
        if self.stopping() {
            return Reply::Refused {
                why: NotDone::Failed,
            };
        }
        // It may have ended while the device was busy.
        if let Some(Err(why)) = self.guest.get().map(|guest| self.standing(&guest)) {
            return Reply::Over { why };
        }
        let disk = WebDisk {
            host: &inner.host,
            written: RefCell::default(),
        };
        let reply = guest::apply(&disk, &self.files(), change, &bytes).await;
        if !matches!(reply, Reply::Done { .. }) {
            // The guest gets the file as it is now with its next question.
            if matches!(reply, Reply::Conflict { .. }) {
                inner.soon.notify_one();
            }
            return reply;
        }
        let taken = inner.reconcile(&mut state).await;
        drop(state);
        inner.soon.notify_one();
        match taken {
            Ok(report) => {
                inner.wrote_for_guest(report.taken);
                reply
            }
            // Asked again, it is taken in then.
            Err(_) => Reply::Refused {
                why: NotDone::Failed,
            },
        }
    }

    async fn end(&self, guest: &MemberKey, end: End) {
        let new = {
            let mut known = self.inner.guests.known.borrow_mut();
            known.end(&self.vault, guest, &end, &|_| false)
        };
        self.new.set(new);
        self.save_new().await;
        self.inner.host.changed(Vec::new());
    }

    fn stopping(&self) -> bool {
        self.inner.stopping.get() || self.crowded.get()
    }
}
