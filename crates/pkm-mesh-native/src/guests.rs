//! Private sessions ([`pkm_mesh::guest`]) and links ([`pkm_mesh::link`]) at a
//! running service: guests are served from the vault folder, over whatever
//! path they came.

use std::{
    collections::{BTreeMap, BTreeSet},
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
        self, Change, Desk, End, Grant, GuestView, Guests, Listing, NotDone, Pass, Reply, Shelf,
        Standing, Terms, Why,
    },
    handshake::PairError,
    link::{
        self, Asking, Door, Link, LinkTerms, LinkView, NotMade, Protection, Scope, Verifier,
        good_password,
    },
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
    files: Mutex<Shelf>,
    asking: Mutex<Asking>,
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
            asking: Mutex::default(),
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

impl GuestSide {
    fn who_is_here(&self) -> BTreeSet<MemberKey> {
        let here = lock(&self.here);
        let here = here.iter().filter(|(_, here)| {
            let last = here.last;
            last.is_some_and(|last| last.elapsed() < HERE)
        });
        here.map(|(key, _)| *key).collect()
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
        let members = self.devices_by_name();
        self.log(&format!("let the guest {} in", &key.hex()[..16]));
        // The others hear of it now.
        self.round_soon();
        Ok(Pass {
            vault,
            grant,
            members,
        })
    }

    /// The user's devices, this one first.
    fn devices_by_name(&self) -> Vec<(MemberKey, String)> {
        let me = self.key.member_key();
        let mut members = vec![(me, self.device_name())];
        members.extend(
            self.status()
                .devices
                .into_iter()
                .filter(|device| device.status == DeviceStatus::Member && device.key != me)
                .map(|device| (device.key, device.name)),
        );
        members
    }

    /// The private sessions that are open now.
    pub fn guests(&self) -> Vec<GuestView> {
        let here = self.guests.who_is_here();
        let known = lock(&self.guests.known);
        known.views(contacts::now(), &|key| self.is_member(key), &|key| {
            here.contains(key)
        })
    }

    /// The links that let somebody in now.
    pub fn links(&self) -> Vec<LinkView> {
        let here = self.guests.who_is_here();
        let known = lock(&self.guests.known);
        let asking = lock(&self.guests.asking);
        known.links(
            &self.key.member_key(),
            &asking,
            contacts::now(),
            &|key| self.is_member(key),
            &|key| here.contains(key),
        )
    }

    /// Makes a link that is called `title`: for the whole vault when `notes`
    /// is `None`, and otherwise for the note at the first path and the files
    /// at the others. Saved before this returns. Returns its fingerprint; the
    /// address is for [`Self::link_address`] alone.
    pub fn make_link(
        &self,
        title: &str,
        notes: Option<&[String]>,
        terms: LinkTerms,
        password: Option<&str>,
    ) -> Result<String, NotMade> {
        if !self.is_member(&self.key.member_key()) {
            return Err(NotMade::NotAMember);
        }
        let password = password.unwrap_or_default();
        if terms.protection == Protection::Password && !good_password(password) {
            return Err(NotMade::Password);
        }
        let scope = match notes {
            None => Scope::Vault,
            Some(paths) => {
                // What was just written is in the folder, and not known yet.
                let mut state = lock(&self.state);
                self.look(&mut state).map_err(|_| NotMade::NotSaved)?;
                Scope::of(paths, &state.device, &state.applied)?
            }
        };
        let (vault, now) = (self.vault_op(), contacts::now());
        let verifier = |id: &MemberKey| Some(Verifier::of(password, id));
        let (link, half) = Link::new(&self.key, &vault, title, scope, terms, verifier, now);
        let id = link.id;
        let mut known = lock(&self.guests.known);
        if !known.add_link(link, half, now) {
            return Err(NotMade::TooManyLinks);
        }
        if self.guests.save(&known).is_err() {
            known.drop_link(&id);
            return Err(NotMade::NotSaved);
        }
        drop(known);
        let fingerprint = id.hex()[..16].to_owned();
        self.log(&format!("made the link {fingerprint}"));
        // The others hear of it now.
        self.round_soon();
        Ok(fingerprint)
    }

    /// What goes behind the `#` of a link's address. It is a secret: for the
    /// user's eyes and clipboard, and for no log. `None` when another device
    /// made the link, or it is over.
    pub fn link_address(&self, fingerprint: &str) -> Option<String> {
        let mut members = self.devices_by_name();
        members.retain(|(key, _)| self.is_member(key));
        let hosts = members.into_iter().map(|(key, _)| key);
        let known = lock(&self.guests.known);
        let id = known.named(fingerprint)?;
        let now = contacts::now();
        let link = known.link(&id, now, &|key| self.is_member(key)).ok()?;
        Some(link.address(&self.key, hosts)?.text())
    }

    /// The user's answer to somebody who waits with a link. Returns whether
    /// that one still waits.
    pub fn answer_knock(&self, fingerprint: &str, yes: bool) -> bool {
        lock(&self.guests.asking).answer(fingerprint, yes)
    }

    /// Takes the folder as it is now into the device.
    fn look(&self, state: &mut MeshState) -> Result<(), String> {
        let report = running::report(state, &self.vault, "for a guest", &|message| {
            self.log(message)
        })?;
        self.refresh(state);
        self.wrote_files(report.taken.iter().chain(&report.written));
        Ok(())
    }

    pub(crate) fn answer_link(&self, conn: &mut dyn Conn) {
        match at_once(link::answer(&mut Blocking(conn), &GuestDoor(self))) {
            Ok(Some(guest)) => {
                self.log(&format!("let the guest {} in", &guest.hex()[..16]));
                self.round_soon();
            }
            Ok(None) => {}
            Err(error) => self.log(&format!("a link was not answered: {error:?}")),
        }
    }

    /// Ends a private session or a link, by the fingerprint its list shows. This device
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
        let known = lock(&self.guests.known);
        lock(&self.guests.files).set(&known, &state.device, &state.applied);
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
            let new = service.is_member(&grant.granter) && known.shown(&self.vault(), grant, now);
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

    fn files(&self, standing: &Standing) -> Arc<Listing> {
        lock(&self.service.guests.files).of(standing)
    }

    async fn refresh(&self) {
        let _ = self.service.look(&mut lock(&self.service.state));
    }

    async fn read(&self, path: &str) -> Option<Vec<u8>> {
        let vault = &self.service.vault;
        if !vault.sync_kept_apart(&[path]).is_empty() {
            return None;
        }
        vault.sync_read(path).ok()
    }

    async fn change(&self, guest: &MemberKey, change: &Change, bytes: Vec<u8>) -> Reply {
        let service = self.service;
        let mut state = lock(&service.state);
        // It may have ended while the device was busy.
        let standing = match self.standing(guest) {
            Ok(standing) => standing,
            Err(why) => return Reply::Over { why },
        };
        // For a guest of some notes the list has to be what the folder holds.
        if standing.only.is_some() && service.look(&mut state).is_err() {
            return Reply::Refused {
                why: NotDone::Failed,
            };
        }
        let disk = VaultDisk(&service.vault);
        let files = self.files(&standing);
        let disk = Direct(&disk);
        let reply = at_once(guest::make(&disk, &files, &standing, change, &bytes));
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

/// This device, for somebody who knocks with a link.
struct GuestDoor<'a>(&'a MeshService);

impl Door for GuestDoor<'_> {
    fn key(&self) -> &dyn Signer {
        &*self.0.key
    }

    fn vault(&self) -> OpId {
        self.0.vault_op()
    }

    fn now(&self) -> u64 {
        contacts::now()
    }

    fn is_member(&self, key: &MemberKey) -> bool {
        self.0.is_member(key)
    }

    fn guests<T>(&self, work: impl FnOnce(&mut Guests) -> T) -> T {
        work(&mut lock(&self.0.guests.known))
    }

    fn asking<T>(&self, work: impl FnOnce(&mut Asking) -> T) -> T {
        work(&mut lock(&self.0.guests.asking))
    }

    async fn save(&self) -> bool {
        let saved = self.0.guests.save(&lock(&self.0.guests.known));
        if let Err(error) = &saved {
            self.0.log(&format!("the guests were not saved: {error}"));
        }
        saved.is_ok()
    }

    async fn members(&self) -> Vec<(MemberKey, String)> {
        self.0.devices_by_name()
    }

    fn changed(&self) {}

    fn stopping(&self) -> bool {
        self.0.stopped()
    }
}
