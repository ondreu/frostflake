//! Private sessions (`pkm_mesh::guest`): a guest works with a member's folder
//! and is never a member, over channels standing in for a connection.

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
        self, Ask, Change, Desk, End, File, Grant, Guests, LONGEST, Listing, NotDone, Pass, Reply,
        Standing, Terms, Why, apply, ending, enter, listing, serve,
    },
    handshake::{Answer, Gift, Host, Info, Joiner, PairError, Say},
    membership::{DeviceKey, OpId, Signer},
    session::{Blocking, Conn, NoSave, Purpose, SessionError, at_once, run},
};
use pkm_pairing::Code;

struct Pipe {
    tx: Sender<Vec<u8>>,
    rx: Receiver<Vec<u8>>,
    binding: [u8; 32],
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

fn pipes() -> (Pipe, Pipe) {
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
struct Folder {
    files: RefCell<BTreeMap<String, Vec<u8>>>,
    apart: Vec<&'static str>,
}

fn hash(bytes: &[u8]) -> String {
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
    fn is_apart(&self, path: &str) -> bool {
        self.apart.contains(&path)
    }
}

/// A member device with a folder, as the app runs one.
struct Member {
    inner: Mutex<Inner>,
    clock: AtomicU64,
    key: Arc<DeviceKey>,
    vault: OpId,
}

struct Inner {
    device: Device,
    applied: Applied,
    folder: Folder,
    guests: Guests,
    files: Arc<Listing>,
}

const NOW: u64 = 1_800_000_000;

impl Member {
    fn new(files: &[(&str, &str)]) -> Self {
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
            clock: AtomicU64::new(NOW),
            inner: Mutex::new(Inner {
                device,
                applied: Applied::default(),
                folder,
                guests: Guests::default(),
                files: Arc::default(),
            }),
        };
        member.pass();
        member
    }

    fn now(&self) -> u64 {
        self.clock.load(SeqCst)
    }

    /// One pass over the folder.
    fn pass(&self) {
        let mut inner = self.inner.lock().unwrap();
        let inner = &mut *inner;
        reconcile(
            &mut inner.device,
            &mut inner.applied,
            &inner.folder,
            &mut |_| Ok(()),
        )
        .unwrap();
        let files = listing(&inner.device, &inner.applied);
        if *inner.files != files {
            inner.files = Arc::new(files);
        }
    }

    fn text(&self, path: &str) -> Option<String> {
        let inner = self.inner.lock().unwrap();
        let bytes = inner.folder.read(path).ok()?;
        Some(String::from_utf8(bytes).unwrap())
    }

    fn let_in(&self, guest: &DeviceKey, terms: Terms) -> Pass {
        let mut inner = self.inner.lock().unwrap();
        let key = guest.member_key();
        let grant = Grant::new(&*self.key, &self.vault, key, "Library", terms, self.now());
        assert!(inner.guests.grant(grant.clone(), self.now()));
        Pass {
            vault: self.vault,
            grant,
            members: vec![(self.key.member_key(), "Phone".into())],
        }
    }

    fn end_now(&self, guest: &MemberKey) {
        let end = End::new(&*self.key, &self.vault, guest);
        let mut inner = self.inner.lock().unwrap();
        assert!(
            inner
                .guests
                .end(&self.vault, guest, &end, &|key| *key == end.by)
        );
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
        let mut inner = self.inner.lock().unwrap();
        inner.guests.learn(&self.vault, grant, self.now());
    }
    fn standing(&self, guest: &MemberKey) -> Result<Standing, Why> {
        let inner = self.inner.lock().unwrap();
        let member = |key: &MemberKey| inner.device.roster.is_member(key);
        inner.guests.standing(guest, self.now(), &member)
    }
    fn files(&self) -> Arc<Listing> {
        Arc::clone(&self.inner.lock().unwrap().files)
    }
    async fn read(&self, path: &str) -> Option<Vec<u8>> {
        self.inner.lock().unwrap().folder.read(path).ok()
    }
    async fn change(&self, change: &Change, bytes: Vec<u8>) -> Reply {
        let reply = {
            let inner = self.inner.lock().unwrap();
            at_once(apply(&Direct(&inner.folder), &inner.files, change, &bytes))
        };
        self.pass();
        reply
    }
    async fn end(&self, guest: &MemberKey, end: End) {
        let mut inner = self.inner.lock().unwrap();
        inner.guests.end(&self.vault, guest, &end, &|_| false);
    }
    fn stopping(&self) -> bool {
        false
    }
}

/// A guest at the member, on a connection of its own.
struct Visit {
    conn: Pipe,
    entered: Result<(), Why>,
}

fn visit(member: &Arc<Member>, key: &DeviceKey, pass: &Pass) -> Visit {
    let (mut conn, mut theirs) = pipes();
    let desk = Arc::clone(member);
    thread::spawn(move || at_once(serve(&mut Blocking(&mut theirs), &*desk)));
    let host = member.key.member_key();
    let entered = at_once(enter(&mut Blocking(&mut conn), key, pass, &host)).unwrap();
    Visit { conn, entered }
}

impl Visit {
    fn ask(&mut self, ask: &Ask, bytes: &[u8]) -> (Reply, Vec<u8>) {
        at_once(guest::ask(&mut Blocking(&mut self.conn), ask, bytes)).unwrap()
    }
    fn read(&mut self, path: &str) -> (Reply, Vec<u8>) {
        self.ask(&Ask::Read { path: path.into() }, &[])
    }
    fn write(&mut self, path: &str, expected: Option<&str>, text: &str) -> Reply {
        let change = Change::Write {
            path: path.into(),
            expected: expected.map(|text| hash(text.as_bytes())),
        };
        self.ask(&Ask::Change(change), text.as_bytes()).0
    }
}

fn done(text: &str) -> Reply {
    Reply::Done {
        revision: Some(hash(text.as_bytes())),
    }
}

const NOT_FOR_GUESTS: Reply = Reply::Refused {
    why: NotDone::NotForGuests,
};

#[test]
fn a_guest_lists_reads_and_changes_notes() {
    let member = Arc::new(Member::new(&[
        ("A.md", "one"),
        ("Folder/B.md", "two"),
        ("Kept here.md", "secret"),
        (".obsidian/plugins/x/data.json", "token"),
    ]));
    let key = DeviceKey::generate();
    let pass = member.let_in(&key, Terms::default());
    let mut visit = visit(&member, &key, &pass);
    assert_eq!(visit.entered, Ok(()));

    let (files, _) = visit.ask(&Ask::Watch, &[]);
    let Reply::Files {
        whole: true,
        files,
        left,
        read_only: false,
        ..
    } = files
    else {
        panic!("{files:?}");
    };
    assert_eq!(left, 8 * 60 * 60);
    let file = |path: &str, text: &str| File {
        path: path.into(),
        revision: hash(text.as_bytes()),
        size: Some(text.len() as u64),
    };
    // Not the note that does not sync, nor another program's settings.
    assert_eq!(files, [file("A.md", "one"), file("Folder/B.md", "two")]);
    assert_eq!(visit.read("A.md").1, b"one");
    for hidden in ["Kept here.md", ".obsidian/plugins/x/data.json", "No.md"] {
        assert_eq!(visit.read(hidden), (Reply::Missing, vec![]), "{hidden}");
    }

    let paths = ["A.md", "Kept here.md", "Folder/B.md"].map(String::from);
    let many = Ask::Many {
        paths: paths.into(),
    };
    let (reply, bytes) = visit.ask(&many, &[]);
    let all = Reply::Many {
        files: vec![file("A.md", "one"), file("Folder/B.md", "two")],
        asked: 3,
    };
    assert_eq!((reply, &bytes[..]), (all, &b"onetwo"[..]));

    assert_eq!(
        visit.write("A.md", Some("one"), "one more"),
        done("one more")
    );
    assert_eq!(member.text("A.md").unwrap(), "one more");
    // Sent again because the answer was lost: nothing happens twice.
    assert_eq!(
        visit.write("A.md", Some("one"), "one more"),
        done("one more")
    );
    // It is in the device's records, on its way to the others.
    let view = member.inner.lock().unwrap().device.replica.view();
    assert_eq!(view["A.md"], b"one more");

    // The next answer has only what is new.
    let (Reply::Files { whole, files, .. }, _) = visit.ask(&Ask::Watch, &[]) else {
        panic!();
    };
    assert_eq!((whole, files), (false, vec![file("A.md", "one more")]));

    assert_eq!(visit.write("New.md", None, "new"), done("new"));
    let rename = Ask::Change(Change::Rename {
        from: "New.md".into(),
        to: ".trash/New.md".into(),
        expected: hash(b"new"),
    });
    assert_eq!(visit.ask(&rename, &[]).0, done("new"));
    assert_eq!(visit.ask(&rename, &[]).0, done("new"), "sent again");
    assert_eq!(member.text("New.md"), None);
    assert_eq!(member.text(".trash/New.md").unwrap(), "new");
    let remove = Ask::Change(Change::Remove {
        path: ".trash/New.md".into(),
        expected: hash(b"new"),
    });
    let gone = Reply::Done { revision: None };
    assert_eq!(visit.ask(&remove, &[]).0, gone);
    assert_eq!(visit.ask(&remove, &[]).0, gone, "sent again");
}

#[test]
fn a_guest_never_writes_over_what_it_did_not_see() {
    let member = Arc::new(Member::new(&[("A.md", "one"), ("B.md", "b")]));
    let key = DeviceKey::generate();
    let pass = member.let_in(&key, Terms::default());
    let mut visit = visit(&member, &key, &pass);
    // Changed on the member, which has not looked at its folder since.
    let edited = |text: &str| {
        let inner = member.inner.lock().unwrap();
        let mut files = inner.folder.files.borrow_mut();
        files.insert("A.md".into(), text.as_bytes().to_vec());
    };
    edited("one, by the owner");
    let conflict = Reply::Conflict {
        current: Some(hash(b"one, by the owner")),
    };
    assert_eq!(visit.write("A.md", Some("one"), "mine"), conflict);
    assert_eq!(visit.write("A.md", None, "mine"), conflict);
    let expected = hash(b"one");
    let remove = Change::Remove {
        path: "A.md".into(),
        expected: expected.clone(),
    };
    assert_eq!(visit.ask(&Ask::Change(remove), &[]).0, conflict);
    let rename = |from: &str, to: &str, text: &[u8]| {
        Ask::Change(Change::Rename {
            from: from.into(),
            to: to.into(),
            expected: hash(text),
        })
    };
    let onto = |visit: &mut Visit, ask: &Ask| visit.ask(ask, &[]).0;
    assert_eq!(onto(&mut visit, &rename("A.md", "C.md", b"one")), conflict);
    // Onto a note that is there, also in another spelling.
    for to in ["A.md", "a.md"] {
        let reply = onto(&mut visit, &rename("B.md", to, b"b"));
        assert!(matches!(reply, Reply::Conflict { .. }), "{to}: {reply:?}");
    }
    let reply = visit.write("b.MD", None, "another b");
    assert_eq!(reply, Reply::Conflict { current: None });
    assert_eq!(member.text("A.md").unwrap(), "one, by the owner");
    assert_eq!(member.text("B.md").unwrap(), "b");
}

#[test]
fn a_guest_changes_nothing_that_decides_how_the_other_devices_act() {
    let member = Arc::new(Member::new(&[(".frostflake/sync.json", "{}")]));
    let key = DeviceKey::generate();
    let pass = member.let_in(&key, Terms::default());
    let mut visit = visit(&member, &key, &pass);
    for path in [
        ".obsidian/plugins/x/main.js",
        ".Obsidian/Plugins/x/main.js",
        ".obsidian/app.json",
        ".git/hooks/post-commit",
        ".frostflake/connections/main.json",
        ".frostflake/switches/claude.json",
        ".frostflake/devices/0123456789abcdef.json",
        ".Frostflake/Sync.json",
        "../outside.md",
        "Folder/../../outside.md",
        "/etc/x.md",
        "Folder\\x.md",
        "",
        "Kept here.md",
    ] {
        assert_eq!(visit.write(path, None, "x"), NOT_FOR_GUESTS, "{path}");
    }
    assert_eq!(
        visit.write(".frostflake/sync.json", Some("{}"), "x"),
        NOT_FOR_GUESTS
    );
    let rename = Change::Rename {
        from: ".frostflake/sync.json".into(),
        to: "Rules.md".into(),
        expected: hash(b"{}"),
    };
    assert_eq!(visit.ask(&Ask::Change(rename), &[]).0, NOT_FOR_GUESTS);
    // What the app itself keeps beside the notes is fine.
    for path in [".frostflake/types.json", ".Data.csv.properties.md"] {
        assert_eq!(visit.write(path, None, "x"), done("x"), "{path}");
    }
}

#[test]
fn a_read_only_guest_changes_nothing() {
    let member = Arc::new(Member::new(&[("A.md", "one")]));
    let key = DeviceKey::generate();
    let terms = Terms {
        read_only: true,
        ..Terms::default()
    };
    let pass = member.let_in(&key, terms);
    let mut visit = visit(&member, &key, &pass);
    assert_eq!(visit.read("A.md").1, b"one");
    let refused = Reply::Refused {
        why: NotDone::ReadOnly,
    };
    assert_eq!(visit.write("A.md", Some("one"), "mine"), refused);
    assert_eq!(visit.write("B.md", None, "mine"), refused);
    assert_eq!(member.text("A.md").unwrap(), "one");
}

#[test]
fn an_ended_or_expired_guest_gets_nothing_more() {
    let member = Arc::new(Member::new(&[("A.md", "one")]));
    let over = |why| (Reply::Over { why }, vec![]);
    let read = Ask::Read {
        path: "A.md".into(),
    };
    // Ended on a device, while it is connected.
    let key = DeviceKey::generate();
    let pass = member.let_in(&key, Terms::default());
    let mut open = visit(&member, &key, &pass);
    let mut watching = visit(&member, &key, &pass);
    watching.ask(&Ask::Watch, &[]);
    assert_eq!(open.read("A.md").1, b"one");
    let waits = thread::spawn(move || watching.ask(&Ask::Watch, &[]));
    member.end_now(&key.member_key());
    assert_eq!(waits.join().unwrap(), over(Why::Ended), "it hears at once");
    assert_eq!(open.ask(&read, &[]), over(Why::Ended));
    assert_eq!(visit(&member, &key, &pass).entered, Err(Why::Ended));

    // Expired, while it is connected.
    let key = DeviceKey::generate();
    let pass = member.let_in(&key, Terms::default());
    let mut open = visit(&member, &key, &pass);
    member.clock.fetch_add(8 * 60 * 60, SeqCst);
    let write = Ask::Change(Change::Write {
        path: "A.md".into(),
        expected: Some(hash(b"one")),
    });
    assert_eq!(open.ask(&write, b"late"), over(Why::Expired));
    assert_eq!(visit(&member, &key, &pass).entered, Err(Why::Expired));
    assert_eq!(member.text("A.md").unwrap(), "one");

    // Ended by the guest itself.
    let key = DeviceKey::generate();
    let pass = member.let_in(&key, Terms::default());
    let mut open = visit(&member, &key, &pass);
    assert_eq!(open.ask(&ending(&key, &pass.vault), &[]), over(Why::Ended));
    assert_eq!(visit(&member, &key, &pass).entered, Err(Why::Ended));
}

#[test]
fn only_a_grant_of_a_member_counts_and_only_as_it_was_signed() {
    let member = Arc::new(Member::new(&[("A.md", "one")]));
    let key = DeviceKey::generate();
    let good = member.let_in(&key, Terms::default());
    // Another key with the grant of the first.
    let thief = DeviceKey::generate();
    let (mut conn, mut theirs) = pipes();
    let desk = Arc::clone(&member);
    let served = thread::spawn(move || at_once(serve(&mut Blocking(&mut theirs), &*desk)));
    let host = member.key.member_key();
    assert!(at_once(enter(&mut Blocking(&mut conn), &thief, &good, &host)).is_err());
    assert!(matches!(
        served.join().unwrap(),
        Err(SessionError::Protocol)
    ));

    let refused = |pass: &Pass, key: &DeviceKey| visit(&member, key, pass).entered;
    // A grant that a stranger, or a guest, signed.
    let stranger = DeviceKey::generate();
    for signer in [&stranger, &key] {
        let mut pass = good.clone();
        let guest = stranger.member_key();
        let terms = Terms::default();
        pass.grant = Grant::new(signer, &member.vault, guest, "X", terms, NOW);
        assert_eq!(refused(&pass, &stranger), Err(Why::Unknown));
    }
    // One of a member, made longer or allowed to write afterwards: to a
    // device that has not heard of it.
    let other = DeviceKey::generate();
    let terms = Terms {
        read_only: true,
        ..Terms::default()
    };
    let guest = other.member_key();
    let real = Grant::new(&*member.key, &member.vault, guest, "X", terms, NOW);
    let changed: [fn(&mut Grant); 3] = [
        |grant| grant.expires += 1,
        |grant| grant.read_only = false,
        |grant| grant.name = "Y".into(),
    ];
    for change in changed {
        let mut pass = good.clone();
        pass.grant = real.clone();
        change(&mut pass.grant);
        assert_eq!(refused(&pass, &other), Err(Why::Unknown));
    }
    let mut pass = good.clone();
    pass.grant = real;
    assert_eq!(refused(&pass, &other), Ok(()), "as it was signed");
    // Nobody gets more than a day.
    let terms = Terms {
        lasts: u64::MAX,
        read_only: false,
    };
    let long = Grant::new(&*member.key, &member.vault, guest, "X", terms, NOW);
    assert_eq!(long.expires, NOW + LONGEST);
}

#[test]
fn an_end_stays_when_the_same_grant_comes_again() {
    let member = Member::new(&[]);
    let (laptop, vault, guest) = (&*member.key, member.vault, DeviceKey::generate());
    let terms = Terms::default();
    let grant = Grant::new(laptop, &vault, guest.member_key(), "Library", terms, NOW);
    let mut guests = Guests::default();
    assert!(guests.grant(grant.clone(), NOW));
    let end = End::new(laptop, &vault, &guest.member_key());
    assert!(guests.end(&vault, &guest.member_key(), &end, &|_| true));
    assert!(!guests.grant(grant, NOW), "it is known already");
    let standing = guests.standing(&guest.member_key(), NOW, &|_| true);
    assert_eq!(standing.unwrap_err(), Why::Ended);
}

#[test]
fn a_guest_is_no_member() {
    let member = Arc::new(Member::new(&[("A.md", "one")]));
    let key = DeviceKey::generate();
    let pass = member.let_in(&key, Terms::default());
    // It knows of the vault and has a key of its own: a session as a device
    // still brings it nothing.
    let mut inner = member.inner.lock().unwrap();
    let create = inner.device.roster.create_op().clone();
    let mut copy = inner.device.session_snapshot();
    let mut pretends = Device::joining_with(create, key).unwrap();
    let (mut mine, mut theirs) = pipes();
    let runs = thread::spawn(move || {
        let ended = run(&mut pretends, &mut NoSave, &mut theirs, true);
        (ended.is_err(), pretends.replica.view())
    });
    let served = run(&mut copy, &mut NoSave, &mut mine, false);
    assert!(matches!(served, Err(SessionError::NotMember(key)) if key == pass.grant.guest));
    assert_eq!(runs.join().unwrap(), (true, BTreeMap::new()));
    // What it could sign as a member counts for nobody.
    let guest = pass.grant.guest;
    assert!(!inner.device.roster.is_member(&guest));
    assert_eq!(inner.device.roster.members().len(), 1);
    inner.device.sync();
}

#[test]
fn members_tell_each_other_of_grants_and_ends() {
    let one = Member::new(&[]);
    let mut one = one.inner.into_inner().unwrap();
    let vault = one.device.roster.create_op().id();
    let second = DeviceKey::generate();
    one.device.approve(second.member_key(), "Laptop").unwrap();
    let guest = DeviceKey::generate().member_key();
    let terms = Terms::default();
    let grant = Grant::new(&*one.device.key, &vault, guest, "Library", terms, NOW);
    one.guests.grant(grant.clone(), NOW);

    let mut two = Guests::default();
    let news = guest::take(&mut two, &one.device, &one.guests.to_bytes(), NOW);
    assert!(news.unwrap());
    let member = |key: &MemberKey| one.device.roster.is_member(key);
    assert!(two.standing(&guest, NOW, &member).is_ok());
    // Ended on the other one.
    let end = End::new(&second, &vault, &guest);
    assert!(two.end(&vault, &guest, &end, &member));
    assert!(guest::take(&mut one.guests, &one.device, &two.to_bytes(), NOW).unwrap());
    assert_eq!(one.guests.standing(&guest, NOW, &member), Err(Why::Ended));
    // Nothing brings it back, and nothing is news twice.
    let mut before = Guests::default();
    before.grant(grant.clone(), NOW);
    assert!(!guest::take(&mut two, &one.device, &before.to_bytes(), NOW).unwrap());
    assert!(!two.learn(&vault, &grant, NOW));
    assert_eq!(two.standing(&guest, NOW, &member), Err(Why::Ended));
    assert_eq!(two.views(NOW, &member, &|_| false), []);
    // An end of somebody who is no member does not count.
    let end = End::new(&DeviceKey::generate(), &vault, &guest);
    assert!(!before.end(&vault, &guest, &end, &member));

    // Nor does the grant of a device that was removed.
    let by_second = DeviceKey::generate().member_key();
    let grant = Grant::new(&second, &vault, by_second, "Library", terms, NOW);
    one.guests.grant(grant, NOW);
    let member = |key: &MemberKey| one.device.roster.is_member(key);
    assert!(one.guests.standing(&by_second, NOW, &member).is_ok());
    one.device.remove(second.member_key()).unwrap();
    let member = |key: &MemberKey| one.device.roster.is_member(key);
    let standing = one.guests.standing(&by_second, NOW, &member);
    assert_eq!(standing, Err(Why::Unknown));
}

#[test]
fn what_was_saved_is_there_again_and_a_broken_file_lets_nobody_in() {
    let key = DeviceKey::generate();
    let vault = Member::new(&[]).vault;
    let (a, b) = (
        DeviceKey::generate().member_key(),
        DeviceKey::generate().member_key(),
    );
    let mut guests = Guests::default();
    let grant = |guest, now| Grant::new(&key, &vault, guest, "X", Terms::default(), now);
    guests.grant(grant(a, NOW), NOW);
    guests.grant(grant(b, NOW), NOW);
    guests.end(&vault, &a, &End::new(&key, &vault, &a), &|_| true);
    let bytes = guests.to_bytes();
    let again = Guests::from_bytes(Some(&bytes), NOW);
    let all = |_: &MemberKey| true;
    assert_eq!(again.standing(&a, NOW, &all), Err(Why::Ended));
    assert!(again.standing(&b, NOW, &all).is_ok());
    // The end of `a` was in it: its grant, shown again, does not count.
    let mut broken = Guests::from_bytes(Some(&bytes[..bytes.len() - 1]), NOW + 5);
    broken.learn(&vault, &grant(a, NOW), NOW + 5);
    assert_eq!(broken.standing(&a, NOW + 5, &all), Err(Why::Unknown));
    let mut later = Guests::from_bytes(Some(&broken.to_bytes()), NOW + 9);
    assert_eq!(later.standing(&a, NOW + 9, &all), Err(Why::Unknown));
    // A new one does.
    later.grant(grant(b, NOW + 10), NOW + 10);
    assert!(later.standing(&b, NOW + 10, &all).is_ok());
    // An end is remembered longer than the grant would have lasted.
    let mut old = again;
    old.forget(NOW + 9 * 60 * 60);
    assert_eq!(old.standing(&a, NOW, &all), Err(Why::Ended));
    old.forget(NOW + 40 * 60 * 60);
    assert!(old.is_empty());
}

/// Pairs over one connection; both users say yes. The member grants when
/// `grants`, and admits a device otherwise.
fn pair(guest: bool, grants: bool) -> (bool, Result<bool, PairError>) {
    let code = Code::random();
    let member = Member::new(&[]);
    let (mut host_end, mut join_end) = pipes();
    let shown = code.clone();
    let joins = thread::spawn(move || {
        let key = DeviceKey::generate();
        let mut conn = Blocking(&mut join_end);
        let mut may_prove = async || true;
        let greeted =
            Joiner::greet_async(&mut conn, &shown, &key, "Library", guest, &mut may_prove);
        let joiner = at_once(greeted).unwrap();
        let mut yes = |_| Say::Yes;
        if guest {
            let pass = at_once(joiner.confirm_guest(&mut conn, &key, &mut yes))?;
            Ok(pass.grant.guest == key.member_key())
        } else {
            at_once(joiner.confirm_async(&mut conn, key, &mut yes)).map(|_| true)
        }
    });
    let host = Host::greet(&mut host_end, &code, &mut |check| Some(check())).unwrap();
    let info = Info {
        device: "Phone".into(),
        notebook: "Notes".into(),
        key: None,
    };
    host.confirm(&mut host_end, &info, &mut |say| match say {
        Say::Yes => Answer::Admit,
        _ => Answer::Say(Say::Yes),
    })
    .unwrap();
    let mut device = member.inner.into_inner().unwrap().device;
    if grants {
        let terms = Terms::default();
        let pass = Pass {
            vault: member.vault,
            grant: Grant::new(&*member.key, &member.vault, host.key, "Library", terms, NOW),
            members: vec![],
        };
        host.grant(&mut host_end, &pass).unwrap();
    } else {
        device.approve(host.key, &host.name).unwrap();
        let create = device.roster.create_op().clone();
        host.admit(&mut host_end, &create, &Gift::default())
            .unwrap();
    }
    (host.guest, joins.join().unwrap())
}

#[test]
fn a_guest_says_what_it_is_and_takes_nothing_else() {
    assert!(matches!(pair(true, true), (true, Ok(true))));
    assert!(matches!(pair(false, false), (false, Ok(true))));
    // A member that would make it a device, and the other way round.
    assert!(matches!(
        pair(true, false),
        (true, Err(PairError::Protocol))
    ));
    assert!(matches!(
        pair(false, true),
        (false, Err(PairError::Protocol))
    ));
}

#[test]
fn its_connection_is_told_from_a_session() {
    assert_eq!(Purpose::of(&[10]), Purpose::Guest);
    assert_eq!(Purpose::of(&[1]), Purpose::Sync);
}
