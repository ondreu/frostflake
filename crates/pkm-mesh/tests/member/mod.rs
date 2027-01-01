//! A member device with a folder and its guests, over channels standing in for
//! a connection. Shared by the tests of private sessions and of links.
#![allow(dead_code)]

use std::{
    cell::RefCell,
    collections::BTreeMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering::SeqCst},
        mpsc::{Receiver, Sender, channel},
    },
    thread,
};

use pkm_mesh::{
    Device, MemberKey, RecoveryKit,
    disk::{Applied, Direct, Disk, reconcile},
    guest::{
        self, Ask, Change, Desk, End, Grant, Guests, Listing, NotDone, Pass, Reply, Shelf,
        Standing, Terms, Why, enter, make, serve,
    },
    link::{Asking, Door},
    membership::{DeviceKey, OpId, Signer},
    session::{Blocking, Conn, at_once},
};

pub struct Pipe {
    pub tx: Sender<Vec<u8>>,
    pub rx: Receiver<Vec<u8>>,
    pub binding: [u8; 32],
}

impl Conn for Pipe {
    fn send(&mut self, message: &[u8]) -> std::io::Result<()> {
        self.tx
            .send(message.to_vec())
            .map_err(|_| std::io::ErrorKind::BrokenPipe.into())
    }
    fn recv(&mut self) -> std::io::Result<Vec<u8>> {
        self.rx
            .recv()
            .map_err(|_| std::io::ErrorKind::ConnectionReset.into())
    }
    fn binding(&self) -> [u8; 32] {
        self.binding
    }
}

pub fn pipes() -> (Pipe, Pipe) {
    let (a_tx, b_rx) = channel();
    let (b_tx, a_rx) = channel();
    let end = |tx, rx| Pipe {
        tx,
        rx,
        binding: [7; 32],
    };
    (end(a_tx, a_rx), end(b_tx, b_rx))
}

#[derive(Default)]
pub struct Folder {
    pub files: RefCell<BTreeMap<String, Vec<u8>>>,
    pub apart: Vec<&'static str>,
}

pub fn hash(bytes: &[u8]) -> String {
    pkm_core::Revision::of(bytes).to_string()
}

impl Disk for Folder {
    type Error = &'static str;
    fn list(&self) -> Result<Vec<(String, String)>, Self::Error> {
        let files = self.files.borrow();
        let files = files.iter().filter(|(path, _)| !self.is_apart(path));
        Ok(files.map(|(path, b)| (path.clone(), hash(b))).collect())
    }
    fn read(&self, path: &str) -> Result<Vec<u8>, Self::Error> {
        self.files.borrow().get(path).cloned().ok_or("missing")
    }
    fn write(&self, path: &str, bytes: &[u8], expected: Option<&str>) -> Result<(), Self::Error> {
        let current = self.files.borrow().get(path).map(|bytes| hash(bytes));
        if current.as_deref() != expected {
            return Err("changed");
        }
        self.files.borrow_mut().insert(path.into(), bytes.to_vec());
        Ok(())
    }
    fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), Self::Error> {
        let bytes = self.read(from)?;
        self.write(to, &bytes, None)?;
        self.delete(from, expected)
    }
    fn delete(&self, path: &str, expected: &str) -> Result<(), Self::Error> {
        if hash(&self.read(path)?) != expected {
            return Err("changed");
        }
        self.files.borrow_mut().remove(path);
        Ok(())
    }
    fn revision(&self, bytes: &[u8]) -> String {
        hash(bytes)
    }
    fn kept_apart<'a>(&self, paths: &[&'a str]) -> Vec<&'a str> {
        let apart = paths.iter().filter(|path| self.is_apart(path));
        apart.copied().collect()
    }
}

impl Folder {
    pub fn is_apart(&self, path: &str) -> bool {
        self.apart.contains(&path)
    }
}

/// A member device with a folder, as the app runs one.
pub struct Member {
    /// Apart from the rest: who asks of a guest also asks of the members.
    pub guests: Mutex<Guests>,
    pub asking: Mutex<Asking>,
    pub inner: Mutex<Inner>,
    pub clock: AtomicU64,
    pub key: Arc<DeviceKey>,
    pub vault: OpId,
}

pub struct Inner {
    pub device: Device,
    pub applied: Applied,
    pub folder: Folder,
    pub files: Shelf,
    /// The disk is full.
    pub full: bool,
}

pub const NOW: u64 = 1_800_000_000;

impl Member {
    pub fn new(files: &[(&str, &str)]) -> Self {
        let folder = Folder {
            apart: vec!["Kept here.md"],
            ..Folder::default()
        };
        for (path, text) in files {
            let mut held = folder.files.borrow_mut();
            held.insert((*path).into(), text.as_bytes().to_vec());
        }
        let device = Device::first(&RecoveryKit::generate().root_key(""), "Phone");
        let member = Self {
            key: Arc::clone(&device.key),
            vault: device.roster.create_op().id(),
            guests: Mutex::default(),
            asking: Mutex::default(),
            clock: AtomicU64::new(NOW),
            inner: Mutex::new(Inner {
                device,
                applied: Applied::default(),
                folder,
                files: Shelf::default(),
                full: false,
            }),
        };
        member.pass();
        member
    }

    pub fn now(&self) -> u64 {
        self.clock.load(SeqCst)
    }

    /// One pass over the folder.
    pub fn pass(&self) {
        let guests = self.guests.lock().unwrap();
        let mut inner = self.inner.lock().unwrap();
        let inner = &mut *inner;
        reconcile(
            &mut inner.device,
            &mut inner.applied,
            &inner.folder,
            &mut |_| Ok(()),
        )
        .unwrap();
        inner.files.set(&guests, &inner.device, &inner.applied);
    }

    pub fn text(&self, path: &str) -> Option<String> {
        let inner = self.inner.lock().unwrap();
        let bytes = inner.folder.read(path).ok()?;
        Some(String::from_utf8(bytes).unwrap())
    }

    pub fn let_in(&self, guest: &DeviceKey, terms: Terms) -> Pass {
        let key = guest.member_key();
        let grant = Grant::new(&*self.key, &self.vault, key, "Library", terms, self.now());
        let mut guests = self.guests.lock().unwrap();
        assert!(guests.grant(grant.clone(), self.now()));
        Pass {
            vault: self.vault,
            grant,
            members: vec![(self.key.member_key(), "Phone".into())],
        }
    }

    /// Ends a guest, or a link.
    pub fn end_now(&self, whom: &MemberKey) {
        let end = End::new(&*self.key, &self.vault, whom);
        let mut guests = self.guests.lock().unwrap();
        assert!(guests.end(&self.vault, whom, &end, &|key| *key == end.by));
    }
}

impl Desk for Member {
    fn signer(&self) -> &dyn Signer {
        &*self.key
    }
    fn vault(&self) -> OpId {
        self.vault
    }
    async fn shown(&self, grant: &Grant) {
        {
            let mut guests = self.guests.lock().unwrap();
            guests.shown(&self.vault, grant, self.now());
        }
        self.pass();
    }
    fn standing(&self, guest: &MemberKey) -> Result<Standing, Why> {
        let guests = self.guests.lock().unwrap();
        guests.standing(guest, self.now(), &|key| self.is_member(key))
    }
    fn files(&self, standing: &Standing) -> Arc<Listing> {
        self.inner.lock().unwrap().files.of(standing)
    }
    async fn refresh(&self) {
        self.pass();
    }
    async fn read(&self, path: &str) -> Option<Vec<u8>> {
        self.inner.lock().unwrap().folder.read(path).ok()
    }
    async fn change(&self, guest: &MemberKey, change: &Change, bytes: Vec<u8>) -> Reply {
        let standing = self.standing(guest).unwrap();
        if standing.only.is_some() {
            self.pass();
        }
        let files = self.files(&standing);
        let reply = {
            let inner = self.inner.lock().unwrap();
            let disk = Direct(&inner.folder);
            at_once(make(&disk, &files, &standing, change, &bytes))
        };
        self.pass();
        reply
    }
    async fn end(&self, guest: &MemberKey, end: End) {
        let mut guests = self.guests.lock().unwrap();
        guests.end(&self.vault, guest, &end, &|_| false);
    }
    fn stopping(&self) -> bool {
        false
    }
}

/// A guest at the member, on a connection of its own.
pub struct Visit {
    pub conn: Pipe,
    pub entered: Result<(), Why>,
}

pub fn visit(member: &Arc<Member>, key: &DeviceKey, pass: &Pass) -> Visit {
    let (mut conn, mut theirs) = pipes();
    let desk = Arc::clone(member);
    thread::spawn(move || at_once(serve(&mut Blocking(&mut theirs), &*desk)));
    let host = member.key.member_key();
    let entered = at_once(enter(&mut Blocking(&mut conn), key, pass, &host)).unwrap();
    Visit { conn, entered }
}

impl Visit {
    pub fn ask(&mut self, ask: &Ask, bytes: &[u8]) -> (Reply, Vec<u8>) {
        at_once(guest::ask(&mut Blocking(&mut self.conn), ask, bytes)).unwrap()
    }
    pub fn read(&mut self, path: &str) -> (Reply, Vec<u8>) {
        self.ask(&Ask::Read { path: path.into() }, &[])
    }
    pub fn write(&mut self, path: &str, expected: Option<&str>, text: &str) -> Reply {
        let change = Change::Write {
            path: path.into(),
            expected: expected.map(|text| hash(text.as_bytes())),
        };
        self.ask(&Ask::Change(change), text.as_bytes()).0
    }
}

impl Door for Member {
    fn key(&self) -> &dyn Signer {
        &*self.key
    }
    fn vault(&self) -> OpId {
        self.vault
    }
    fn now(&self) -> u64 {
        self.clock.load(SeqCst)
    }
    fn is_member(&self, key: &MemberKey) -> bool {
        self.inner.lock().unwrap().device.roster.is_member(key)
    }
    fn guests<T>(&self, work: impl FnOnce(&mut Guests) -> T) -> T {
        work(&mut self.guests.lock().unwrap())
    }
    fn asking<T>(&self, work: impl FnOnce(&mut Asking) -> T) -> T {
        work(&mut self.asking.lock().unwrap())
    }
    async fn save(&self) -> bool {
        !self.inner.lock().unwrap().full
    }
    async fn members(&self) -> Vec<(MemberKey, String)> {
        vec![(self.key.member_key(), "Phone".into())]
    }
    fn changed(&self) {}
    fn stopping(&self) -> bool {
        false
    }
}

pub fn done(text: &str) -> Reply {
    Reply::Done {
        revision: Some(hash(text.as_bytes())),
    }
}

pub const NOT_FOR_GUESTS: Reply = Reply::Refused {
    why: NotDone::NotForGuests,
};
