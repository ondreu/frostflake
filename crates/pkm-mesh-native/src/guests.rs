//! Private sessions ([`pkm_mesh::guest`]) at a running service: guests are
//! served from the vault folder, over whatever path they came.

use std::{
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use pkm_mesh::{
    Hash, MemberKey,
    disk::Direct,
    guest::{
        self, Change, Desk, End, Grant, GuestView, Guests, Listing, NotDone, Pass, Reply, Standing,
        Terms, Why,
    },
    handshake::PairError,
    membership::{OpId, Signer},
    session::{Blocking, Conn, at_once},
};

use crate::{
    VaultDisk, contacts, lock, running,
    service::{MeshService, RemoveError},
    state::{DeviceStatus, MeshState, create_private, sync_folder},
};

const FILE: &str = "guests";
/// How many connections one guest may have at a time. It uses two.
const MOST_CONNECTIONS: usize = 6;
/// How long after its last word a guest is still shown as here.
const HERE: Duration = Duration::from_secs(30);

/// What a service knows of the guests.
pub(crate) struct GuestSide {
    dir: PathBuf,
    known: Mutex<Guests>,
    files: Mutex<Arc<Listing>>,
    here: Mutex<BTreeMap<MemberKey, Here>>,
}

#[derive(Default)]
struct Here {
    connections: usize,
    last: Option<Instant>,
}

impl GuestSide {
    /// Changes with what the other members are told.
    pub(crate) fn mark(&self) -> Hash {
        lock(&self.known).mark()
    }

    pub(crate) fn load(dir: &Path) -> Self {
        let now = contacts::now();
        let known = match fs::read(dir.join(FILE)) {
            Ok(bytes) => Guests::from_bytes(Some(&bytes), now),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Guests::default(),
            // An end may be in it: none of the grants from before counts.
            Err(_) => Guests::from_bytes(Some(&[]), now),
        };
        Self {
            dir: dir.to_owned(),
            known: Mutex::new(known),
            files: Mutex::default(),
            here: Mutex::default(),
        }
    }

    /// Whole under another name, then renamed: the file is the old or the new.
    fn save(&self, known: &Guests) -> io::Result<()> {
        let aside = self.dir.join(format!("{FILE}.new"));
        let _ = fs::remove_file(&aside);
        create_private(&aside, &known.to_bytes())?;
        fs::rename(&aside, self.dir.join(FILE))?;
        sync_folder(&self.dir)
    }
}

impl MeshService {
    fn vault_op(&self) -> OpId {
        OpId::from_hex(&self.vault_id).expect("made from an operation")
    }

    /// Lets a guest in for some hours. Saved before this returns.
    pub fn let_in(&self, key: MemberKey, name: &str, terms: Terms) -> Result<Pass, PairError> {
        let me = self.key.member_key();
        if !self.is_member(&me) {
            return Err(PairError::NotAMember);
        }
        let now = contacts::now();
        let vault = self.vault_op();
        let grant = Grant::new(&*self.key, &vault, key, name, terms, now);
        {
            let mut known = lock(&self.guests.known);
            if !known.grant(grant.clone(), now) {
                return Err(PairError::Io(io::Error::other("too many guests")));
            }
            if let Err(error) = self.guests.save(&known) {
                let end = End::new(&*self.key, &vault, &key);
                known.end(&vault, &key, &end, &|_| true);
                return Err(error.into());
            }
        }
        let mut members = vec![(me, self.device_name())];
        members.extend(
            self.status()
                .devices
                .into_iter()
                .filter(|device| device.status == DeviceStatus::Member && device.key != me)
                .map(|device| (device.key, device.name)),
        );
        self.log(&format!("let the guest {} in", &key.hex()[..16]));
        // The others hear of it now.
        self.round_soon();
        Ok(Pass {
            vault,
            grant,
            members,
        })
    }

    /// The guests that are let in now.
    pub fn guests(&self) -> Vec<GuestView> {
        let here = lock(&self.guests.here);
        let here = |key: &MemberKey| {
            let last = here.get(key).and_then(|here| here.last);
            last.is_some_and(|last| last.elapsed() < HERE)
        };
        let known = lock(&self.guests.known);
        known.views(contacts::now(), &|key| self.is_member(key), &here)
    }

    /// Ends a private session, by the fingerprint its list shows. This device
    /// answers it no more, also when this fails to save it.
    pub fn end_guest(&self, fingerprint: &str) -> Result<(), RemoveError> {
        if !self.is_member(&self.key.member_key()) {
            return Err(RemoveError::NotAMember);
        }
        let vault = self.vault_op();
        let saved = {
            let mut known = lock(&self.guests.known);
            let guest = known.named(fingerprint).ok_or(RemoveError::Unknown)?;
            let end = End::new(&*self.key, &vault, &guest);
            known.end(&vault, &guest, &end, &|key| self.is_member(key));
            self.guests.save(&known)
        };
        self.log(&format!("ended the guest {fingerprint}"));
        self.round_soon();
        saved.map_err(|error| RemoveError::Save(error.to_string()))
    }

    /// Tells the member at the other end of the guests, and hears of theirs.
    /// A failure costs nothing: the next session does it again.
    pub(crate) fn share_guests(&self, conn: &mut dyn Conn, initiator: bool) {
        let mine = lock(&self.guests.known).to_bytes();
        let Ok(theirs) = at_once(guest::share(&mut Blocking(conn), initiator, mine)) else {
            return;
        };
        let state = lock(&self.state);
        let mut known = lock(&self.guests.known);
        let now = contacts::now();
        if let Ok(true) = guest::take(&mut known, &state.device, &theirs, now) {
            if let Err(error) = self.guests.save(&known) {
                self.log(&format!("the guests were not saved: {error}"));
            }
            drop(known);
            drop(state);
            self.round_soon();
        }
    }

    /// What guests see of the folder. Costs nothing while there is none.
    pub(crate) fn list_for_guests(&self, state: &MeshState) {
        if lock(&self.guests.here).is_empty() {
            return;
        }
        let files = guest::listing(&state.device, &state.applied);
        let mut shown = lock(&self.guests.files);
        if **shown != files {
            *shown = Arc::new(files);
        }
    }

    pub(crate) fn serve_guest(&self, conn: &mut dyn Conn) {
        match at_once(guest::serve(&mut Blocking(conn), &GuestDesk::new(self))) {
            Ok(guest) => self.log(&format!("the guest {} is done", &guest.hex()[..16])),
            Err(error) => self.log(&format!("a guest's connection ended: {error:?}")),
        }
    }
}

/// One connection of a guest.
struct GuestDesk<'a> {
    service: &'a MeshService,
    /// Whose it is, once it proved that.
    guest: Mutex<Option<MemberKey>>,
    /// The guest has too many already.
    crowded: AtomicBool,
}

impl<'a> GuestDesk<'a> {
    fn new(service: &'a MeshService) -> Self {
        Self {
            service,
            guest: Mutex::new(None),
            crowded: AtomicBool::new(false),
        }
    }
}

impl Drop for GuestDesk<'_> {
    fn drop(&mut self) {
        let Some(guest) = *lock(&self.guest) else {
            return;
        };
        let mut here = lock(&self.service.guests.here);
        if let Some(it) = here.get_mut(&guest) {
            it.connections -= 1;
            if it.connections == 0 {
                here.remove(&guest);
            }
        }
    }
}

impl Desk for GuestDesk<'_> {
    fn signer(&self) -> &dyn Signer {
        &*self.service.key
    }

    fn vault(&self) -> OpId {
        self.service.vault_op()
    }

    async fn shown(&self, grant: &Grant) {
        let service = self.service;
        let now = contacts::now();
        let new = {
            let mut known = lock(&service.guests.known);
            // Of a member only: what a stranger shows takes no place here.
            let new = service.is_member(&grant.granter) && known.learn(&self.vault(), grant, now);
            if new && let Err(error) = service.guests.save(&known) {
                service.log(&format!("the guests were not saved: {error}"));
            }
            new
        };
        if new {
            service.round_soon();
        }
        if self.standing(&grant.guest).is_err() {
            return;
        }
        {
            let mut here = lock(&service.guests.here);
            let it = here.entry(grant.guest).or_default();
            if it.connections >= MOST_CONNECTIONS {
                self.crowded.store(true, Ordering::SeqCst);
                return;
            }
            it.connections += 1;
        }
        *lock(&self.guest) = Some(grant.guest);
        // The folder as it is, for the first one that comes.
        service.list_for_guests(&lock(&service.state));
    }

    fn standing(&self, guest: &MemberKey) -> Result<Standing, Why> {
        let service = self.service;
        // A device that was removed says nothing about the vault any more.
        if !service.is_member(&service.key.member_key()) {
            return Err(Why::Unknown);
        }
        let member = |key: &MemberKey| service.is_member(key);
        let standing = lock(&service.guests.known).standing(guest, contacts::now(), &member)?;
        if let Some(it) = lock(&service.guests.here).get_mut(guest) {
            it.last = Some(Instant::now());
        }
        Ok(standing)
    }

    fn files(&self) -> Arc<Listing> {
        Arc::clone(&lock(&self.service.guests.files))
    }

    async fn read(&self, path: &str) -> Option<Vec<u8>> {
        let vault = &self.service.vault;
        if !vault.sync_kept_apart(&[path]).is_empty() {
            return None;
        }
        vault.sync_read(path).ok()
    }

    async fn change(&self, change: &Change, bytes: Vec<u8>) -> Reply {
        let service = self.service;
        let mut state = lock(&service.state);
        // It may have ended while the device was busy.
        let guest = *lock(&self.guest);
        if let Some(Err(why)) = guest.map(|guest| self.standing(&guest)) {
            return Reply::Over { why };
        }
        let disk = VaultDisk(&service.vault);
        let files = self.files();
        let reply = at_once(guest::apply(&Direct(&disk), &files, change, &bytes));
        if !matches!(reply, Reply::Done { .. }) {
            // The guest gets the file as it is now with its next question.
            if matches!(reply, Reply::Conflict { .. }) {
                service.round_soon();
            }
            return reply;
        }
        let taken = running::report(&mut state, &service.vault, "for a guest", &|message| {
            service.log(message)
        });
        service.refresh(&state);
        drop(state);
        service.round_soon();
        match taken {
            Ok(report) => {
                service.wrote_files(report.taken.iter().chain(&report.written));
                reply
            }
            // Asked again, it is taken in then.
            Err(message) => {
                service.log(&message);
                Reply::Refused {
                    why: NotDone::Failed,
                }
            }
        }
    }

    async fn end(&self, guest: &MemberKey, end: End) {
        let service = self.service;
        let mut known = lock(&service.guests.known);
        let new = known.end(&self.vault(), guest, &end, &|_| false);
        if new && let Err(error) = service.guests.save(&known) {
            service.log(&format!("the end of a guest was not saved: {error}"));
        }
        drop(known);
        service.round_soon();
    }

    fn stopping(&self) -> bool {
        self.service.stopped() || self.crowded.load(Ordering::SeqCst)
    }
}
