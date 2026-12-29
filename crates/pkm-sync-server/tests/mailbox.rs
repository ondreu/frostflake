//! Devices that sync directly and leave each other changes on this server:
//! the devices of `pkm-mesh`, the server's real router, and a connection that
//! can fail before or after any request.

use std::{
    cell::{Cell, RefCell},
    collections::BTreeSet,
    net::SocketAddr,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

use axum::{
    Router,
    body::{Body, to_bytes},
    extract::connect_info::MockConnectInfo,
};
use pkm_mesh::{
    Device, MemberKey, RecoveryKit, connect,
    mailbox::{Address, Gate, Mailbox, MailboxError, Post, Request, Sent},
};
use pkm_sync_server::{api::Server, store::Store};
use tower::ServiceExt;

const DAY: u64 = 24 * 60 * 60;

/// A server in a folder of its own. `now` is the time for it and the devices.
struct Host {
    folder: tempfile::TempDir,
    router: RefCell<Router>,
    server: RefCell<Arc<Server>>,
    now: Arc<AtomicU64>,
    /// Requests that still come through, and whether the one that fails
    /// reached the server.
    budget: Cell<Option<(usize, bool)>>,
    requests: RefCell<Vec<String>>,
    /// The name the server is reached by, when it is not that of the request:
    /// somebody in between passes the device's words on.
    reached_as: Cell<Option<&'static str>>,
    /// The box changes just before the next part of it is read.
    change_between: Cell<bool>,
}

/// The apps read no longer answers (`pkm_sync::api::MAX_RESPONSE_BYTES`).
const LONGEST_ANSWER: usize = 8 << 20;

/// The members never change.
struct Quiet;

impl Gate for Quiet {
    type Held = ();
    fn still(&self, _: &BTreeSet<MemberKey>) -> bool {
        true
    }
    async fn hold(&self) -> Option<()> {
        Some(())
    }
}

/// A removal that comes when it is this device's turn to send a list.
#[derive(Default)]
struct Removal {
    /// Whether it comes then, and whether it came.
    comes: bool,
    came: Cell<bool>,
    held: std::rc::Rc<Cell<bool>>,
}

struct Holding(std::rc::Rc<Cell<bool>>);

impl Drop for Holding {
    fn drop(&mut self) {
        self.0.set(false);
    }
}

impl Gate for Removal {
    type Held = Holding;
    fn still(&self, _: &BTreeSet<MemberKey>) -> bool {
        !self.came.get()
    }
    async fn hold(&self) -> Option<Holding> {
        self.came.set(self.comes);
        self.held.set(true);
        Some(Holding(std::rc::Rc::clone(&self.held)))
    }
}

/// Notes which requests went out while the turn was held.
struct Watched<'a> {
    host: &'a Host,
    held: std::rc::Rc<Cell<bool>>,
    during: RefCell<Vec<String>>,
}

impl Post for Watched<'_> {
    async fn send(&self, request: Request<'_>) -> Result<(u16, Vec<u8>), String> {
        if self.held.get() {
            let last = request.url.rsplit('/').next().unwrap().to_owned();
            self.during.borrow_mut().push(last);
        }
        self.host.send(request).await
    }
}

fn serve(folder: &Path, now: &Arc<AtomicU64>) -> (Arc<Server>, Router) {
    let store = Store::open(folder).unwrap();
    let clock = Arc::clone(now);
    store.set_clock(Arc::new(move || clock.load(Ordering::Relaxed)));
    let server = Server::new(store, vec!["sync.example".into()]);
    let peer = SocketAddr::from(([127, 0, 0, 1], 1));
    let router = pkm_sync_server::api::router(Arc::clone(&server)).layer(MockConnectInfo(peer));
    (server, router)
}

impl Host {
    fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let now = Arc::new(AtomicU64::new(1_800_000_000));
        let (server, router) = serve(folder.path(), &now);
        Self {
            folder,
            router: RefCell::new(router),
            server: RefCell::new(server),
            now,
            budget: Cell::new(None),
            requests: RefCell::default(),
            reached_as: Cell::new(None),
            change_between: Cell::new(false),
        }
    }

    fn code(&self) -> String {
        let server = self.server.borrow();
        let store = server.store();
        store.mailbox().new_code(store.now()).unwrap()
    }

    fn now(&self) -> u64 {
        self.now.load(Ordering::Relaxed)
    }

    fn pass(&self, seconds: u64) {
        self.now.fetch_add(seconds, Ordering::Relaxed);
    }

    /// A copy of the server's folder, as a backup makes it.
    fn backup(&self) -> tempfile::TempDir {
        let copy = tempfile::tempdir().unwrap();
        self.checkpoint();
        let name = "mailbox.sqlite3";
        std::fs::copy(self.folder.path().join(name), copy.path().join(name)).unwrap();
        copy
    }

    fn database(&self) -> rusqlite::Connection {
        rusqlite::Connection::open(self.folder.path().join("mailbox.sqlite3")).unwrap()
    }

    fn checkpoint(&self) {
        self.database()
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
            .unwrap();
    }

    /// Stops the server and starts one on another folder.
    fn replace(&mut self, folder: tempfile::TempDir) {
        let (server, router) = serve(folder.path(), &self.now);
        self.server.replace(server);
        *self.router.borrow_mut() = router;
        self.folder = folder;
    }

    fn parcels(&self, device: &Device) -> u64 {
        let at = Mailbox::box_name(device);
        self.server.borrow().store().mailbox().size(&at).unwrap().1
    }

    /// How many requests of the last rounds changed something.
    fn writes(&self) -> usize {
        let requests = self.requests.take();
        requests
            .iter()
            .filter(|request| {
                !request.starts_with("GET")
                    && !request.contains("/login")
                    && !request.contains("/challenge")
            })
            .count()
    }
}

impl Post for Host {
    async fn send(&self, request: Request<'_>) -> Result<(u16, Vec<u8>), String> {
        let arrives = match self.budget.get() {
            Some((0, arrives)) => {
                if !arrives {
                    return Err("cut".into());
                }
                false
            }
            Some((left, arrives)) => {
                self.budget.set(Some((left - 1, arrives)));
                true
            }
            None => true,
        };
        let url = request.url.strip_prefix("https://").unwrap();
        let (name, path) = url.split_at(url.find('/').unwrap());
        if path.contains("from=") && self.change_between.take() {
            self.database()
                .execute("UPDATE boxes SET change = change + 1", [])
                .unwrap();
        }
        self.requests
            .borrow_mut()
            .push(format!("{} {path}", request.method));
        let mut built = axum::http::Request::builder()
            .method(request.method)
            .uri(path)
            .header("host", self.reached_as.get().unwrap_or(name));
        if let Some(token) = request.token {
            built = built.header("authorization", format!("Bearer {token}"));
        }
        if let Some(kind) = request.content_type {
            built = built.header("content-type", kind);
        }
        let router = self.router.borrow().clone();
        let answer = router
            .oneshot(built.body(Body::from(request.body)).unwrap())
            .await
            .unwrap();
        if !arrives {
            // The server did it, and the device never hears of it.
            return Err("cut".into());
        }
        let status = answer.status().as_u16();
        let body = to_bytes(answer.into_body(), LONGEST_ANSWER).await;
        let body = body.map_err(|_| "the answer is too long")?;
        Ok((status, body.to_vec()))
    }
}

/// A device with its connection to the server.
struct Member {
    device: Device,
    mailbox: Option<Mailbox>,
}

impl Member {
    async fn connect(&mut self, host: &Host, code: &str) -> Result<(), MailboxError> {
        let address = Address::parse("sync.example").unwrap();
        let before = self.mailbox.as_ref();
        let mailbox = Mailbox::connect(before, address, code, &self.device, host, &Quiet).await?;
        self.mailbox = Some(mailbox);
        Ok(())
    }

    /// One round, as the apps run it.
    async fn round(&mut self, host: &Host) -> Result<Sent, MailboxError> {
        let mailbox = self.mailbox.as_mut().expect("connected");
        let mut snapshot = self.device.session_snapshot();
        let fetched = mailbox.fetch(&mut snapshot, host.now(), host).await;
        self.device.take_over(&snapshot).unwrap();
        self.device.sync();
        fetched?;
        let snapshot = self.device.session_snapshot();
        mailbox.send(&snapshot, host.now(), host, &Quiet).await
    }

    /// The app is closed and opened again.
    fn restart(&mut self) {
        if let Some(mailbox) = &self.mailbox {
            self.mailbox = Some(Mailbox::from_text(&mailbox.to_text()).unwrap());
        }
        let key = Arc::clone(&self.device.key);
        self.device = Device::open(key, self.device.bytes()).unwrap().0;
    }

    fn write(&mut self, path: &str, text: &str) {
        self.device
            .replica
            .write(path, Some(text.as_bytes().to_vec()));
        self.device.sync();
    }

    fn delete(&mut self, path: &str) {
        self.device.replica.write(path, None);
        self.device.sync();
    }

    fn read(&self, path: &str) -> Option<String> {
        let found = self.device.replica.view().remove(path)?;
        Some(String::from_utf8(found).unwrap())
    }
}

fn group(names: &[&str]) -> Vec<Member> {
    let root = RecoveryKit::generate().root_key("pass");
    let mut first = Device::first(&root, names[0]);
    let mut others = Vec::new();
    for name in &names[1..] {
        let mut device = Device::joining(first.roster.create_op().clone()).unwrap();
        first.approve(device.member_key(), name).unwrap();
        connect(&mut first, &mut device, None).unwrap();
        others.push(device);
    }
    for device in &mut others {
        connect(&mut first, device, None).unwrap();
    }
    std::iter::once(first)
        .chain(others)
        .map(|device| Member {
            device,
            mailbox: None,
        })
        .collect()
}

/// Every device connects: the first with a code, the others are on its list.
async fn all_connect(host: &Host, members: &mut [Member]) {
    let code = host.code();
    for member in members {
        member.connect(host, &code).await.unwrap();
        member.round(host).await.unwrap();
    }
}

/// Rounds one after another, so never two devices at a time, until a whole
/// turn changes nothing on the server.
async fn settle(host: &Host, members: &mut [Member]) {
    for _ in 0..20 {
        host.writes();
        for member in &mut *members {
            // Another device was faster with the key list: the next round.
            match member.round(host).await {
                Ok(_) | Err(MailboxError::Overtaken) => {}
                Err(error) => panic!("{error}"),
            }
        }
        if host.writes() == 0 {
            return;
        }
    }
    for member in &mut *members {
        let _ = member.round(host).await;
    }
    panic!(
        "the devices never come to rest: {:#?}",
        host.requests.take()
    );
}

fn assert_same(members: &[Member]) {
    for member in &members[1..] {
        assert_eq!(
            members[0].device.replica.view(),
            member.device.replica.view()
        );
        assert_eq!(
            members[0].device.replica.frontier(),
            member.device.replica.frontier()
        );
    }
}

#[tokio::test]
async fn devices_that_are_never_on_together_get_each_others_changes() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone", "Tablet"]);
    all_connect(&host, &mut all).await;
    all[0].write("Trip.md", "to Brno");
    all[0].write("Old.md", "x");
    all[0].round(&host).await.unwrap();
    host.pass(3 * DAY);
    all[1].round(&host).await.unwrap();
    assert_eq!(all[1].read("Trip.md").as_deref(), Some("to Brno"));
    all[1].write("Trip.md", "to Brno by train");
    all[1].delete("Old.md");
    all[1].round(&host).await.unwrap();
    host.pass(3 * DAY);
    all[0].restart();
    all[0].round(&host).await.unwrap();
    assert_eq!(all[0].read("Trip.md").as_deref(), Some("to Brno by train"));
    assert_eq!(all[0].read("Old.md"), None);
    settle(&host, &mut all).await;
    assert_same(&all);
    // What all of them have is gone from the server.
    assert_eq!(host.parcels(&all[0].device), 0);
}

#[tokio::test]
async fn edits_of_both_sides_meet_as_in_a_direct_session() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all[0].write("Note.md", "one\ntwo\nthree\n");
    all_connect(&host, &mut all).await;
    settle(&host, &mut all).await;
    all[0].write("Note.md", "ONE\ntwo\nthree\n");
    all[1].write("Note.md", "one\ntwo\nTHREE\n");
    all[0].write("Same.md", "laptop");
    all[1].write("Same.md", "phone");
    // The same two histories, met directly.
    let (mut left, mut right) = (all[0].device.clone(), all[1].device.clone());
    connect(&mut left, &mut right, None).unwrap();
    settle(&host, &mut all).await;
    assert_same(&all);
    assert_eq!(all[0].device.replica.view(), left.replica.view());
    assert_eq!(all[0].read("Note.md").as_deref(), Some("ONE\ntwo\nTHREE\n"));
}

/// Cuts the connection at every request of a round, before and after the
/// server did what was asked.
#[tokio::test]
async fn a_round_cut_at_any_request_is_made_up_for() {
    for arrives in [false, true] {
        for budget in 0.. {
            let host = Host::new();
            let mut all = group(&["Laptop", "Phone"]);
            all_connect(&host, &mut all).await;
            all[0].write("Trip.md", "to Brno");
            // Two pieces, so that a cut can fall between them.
            all[0].write("Big.md", &"x".repeat(1500 << 10));
            all[1].write("Phone.md", "from the phone");
            host.budget.set(Some((budget, arrives)));
            let first = all[0].round(&host).await;
            all[0].restart();
            host.budget.set(Some((budget, arrives)));
            let second = all[1].round(&host).await;
            all[1].restart();
            host.budget.set(None);
            settle(&host, &mut all).await;
            assert_same(&all);
            assert_eq!(all[1].read("Trip.md").as_deref(), Some("to Brno"));
            assert_eq!(
                all[1].read("Big.md").map(|text| text.len()),
                Some(1500 << 10)
            );
            assert_eq!(all[0].read("Phone.md").as_deref(), Some("from the phone"));
            assert_eq!(host.parcels(&all[0].device), 0, "cut after {budget}");
            if first.is_ok() && second.is_ok() {
                assert!(budget > 6, "the cut fell inside a round");
                break;
            }
        }
    }
}

#[tokio::test]
async fn an_upload_that_was_cut_goes_on_where_it_stopped() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all_connect(&host, &mut all).await;
    all[0].write("Big.md", &"x".repeat(2200 << 10));
    host.budget.set(Some((5, false)));
    let cut = all[0].round(&host).await;
    assert!(matches!(cut, Err(MailboxError::Offline(_))), "{cut:?}");
    let sent = |requests: &[String]| {
        let piece = |request: &&String| request.starts_with("PUT") && request.contains("/parcels/");
        requests.iter().filter(piece).cloned().collect::<Vec<_>>()
    };
    let before = sent(&host.requests.take());
    assert!(!before.is_empty());
    host.budget.set(None);
    all[0].restart();
    all[0].round(&host).await.unwrap();
    let after = sent(&host.requests.take());
    assert_eq!(before.len() + after.len(), 3, "{before:?} {after:?}");
    assert!(before.iter().all(|request| !after.contains(request)));
}

#[tokio::test]
async fn a_new_server_is_filled_again() {
    let mut host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all_connect(&host, &mut all).await;
    all[0].write("Trip.md", "to Brno");
    all[0].round(&host).await.unwrap();
    // Everything on the server is lost before the phone came.
    host.replace(tempfile::tempdir().unwrap());
    assert_eq!(all[0].round(&host).await, Err(MailboxError::Gone));
    assert_eq!(all[0].read("Trip.md").as_deref(), Some("to Brno"));
    let code = host.code();
    all[0].connect(&host, &code).await.unwrap();
    all[0].round(&host).await.unwrap();
    // The phone needs no code: it is on the list.
    all[1].round(&host).await.unwrap();
    assert_eq!(all[1].read("Trip.md").as_deref(), Some("to Brno"));
    assert!(all[1].mailbox.as_ref().unwrap().went_back(host.now()));
    settle(&host, &mut all).await;
    assert_same(&all);
}

#[tokio::test]
async fn an_emptied_box_is_filled_again() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all_connect(&host, &mut all).await;
    all[0].write("Trip.md", "to Brno");
    all[0].round(&host).await.unwrap();
    assert_eq!(host.parcels(&all[0].device), 1);
    let database = host.database();
    database.execute("DELETE FROM pieces", []).unwrap();
    // First the pieces only, then all of it.
    all[1].round(&host).await.unwrap();
    assert_eq!(all[1].read("Trip.md"), None);
    settle(&host, &mut all).await;
    assert_eq!(all[1].read("Trip.md").as_deref(), Some("to Brno"));
    all[0].write("Trip.md", "to Praha");
    all[0].round(&host).await.unwrap();
    database.execute("DELETE FROM parcels", []).unwrap();
    database
        .execute("UPDATE boxes SET keys = NULL, change = change + 1", [])
        .unwrap();
    settle(&host, &mut all).await;
    assert_eq!(all[1].read("Trip.md").as_deref(), Some("to Praha"));
    assert_same(&all);
}

#[tokio::test]
async fn an_old_backup_of_the_server_brings_no_deleted_note_back() {
    let mut host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all_connect(&host, &mut all).await;
    all[0].write("Secret.md", "wrong");
    all[0].write("Keep.md", "first");
    all[0].round(&host).await.unwrap();
    // Taken while the parcel with the note waited there.
    let backup = host.backup();
    settle(&host, &mut all).await;
    all[1].delete("Secret.md");
    all[1].write("Keep.md", "second");
    settle(&host, &mut all).await;
    assert_same(&all);
    // One more edit that the server alone had when it was lost.
    all[1].write("Last.md", "only on the way");
    all[1].round(&host).await.unwrap();
    host.replace(backup);
    all[0].restart();
    all[0].round(&host).await.unwrap();
    assert!(all[0].mailbox.as_ref().unwrap().went_back(host.now()));
    settle(&host, &mut all).await;
    for member in &all {
        assert_eq!(member.read("Secret.md"), None);
        assert_eq!(member.read("Keep.md").as_deref(), Some("second"));
        assert_eq!(member.read("Last.md").as_deref(), Some("only on the way"));
    }
    assert_same(&all);
    assert_eq!(host.parcels(&all[0].device), 0);
}

#[tokio::test]
async fn a_removed_device_reads_and_adds_nothing_more() {
    let mut host = Host::new();
    let mut all = group(&["Laptop", "Phone", "Lost"]);
    all_connect(&host, &mut all).await;
    settle(&host, &mut all).await;
    let backup = host.backup();
    let lost_key = all[2].device.member_key();
    all[0].device.remove(lost_key).unwrap();
    all[0].device.sync();
    all[0].write("After.md", "not for the lost one");
    // The lost device writes and leaves something before the server knows.
    all[2].write("Sneaked.md", "from the lost one");
    all[2].round(&host).await.unwrap();
    all[0].round(&host).await.unwrap();
    // From here on it is not let in, and no key was made for it.
    assert_eq!(all[2].round(&host).await, Err(MailboxError::Refused));
    assert_eq!(all[2].read("After.md"), None);
    all[1].round(&host).await.unwrap();
    assert_eq!(
        all[1].read("After.md").as_deref(),
        Some("not for the lost one")
    );
    assert!(!all[1].device.roster.is_member(&lost_key));
    settle(&host, &mut all[..2]).await;
    assert_same(&all[..2]);
    for member in &all[..2] {
        assert_eq!(member.read("Sneaked.md"), None);
    }

    // A server that puts it back on the list hands it only what it cannot
    // open, and what it leaves there counts for nothing.
    all[0].write("Later.md", "also not");
    all[0].round(&host).await.unwrap();
    host.database()
        .execute(
            "INSERT INTO devices (box, key, added) VALUES (?1, ?2, 0)",
            [Mailbox::box_name(&all[0].device), lost_key.hex()],
        )
        .unwrap();
    host.database()
        .execute("UPDATE boxes SET change = change + 1", [])
        .unwrap();
    all[2].write("Again.md", "from the lost one");
    let _ = all[2].round(&host).await;
    assert_eq!(all[2].read("Later.md"), None);
    settle(&host, &mut all[..2]).await;
    assert_same(&all[..2]);
    assert_eq!(all[1].read("Later.md").as_deref(), Some("also not"));
    assert_eq!(all[1].read("Again.md"), None);

    // Nor does a backup from before the removal let it in for long.
    host.replace(backup);
    all[2].write("Third.md", "from the lost one");
    let _ = all[2].round(&host).await;
    all[0].write("Newest.md", "still not");
    settle(&host, &mut all[..2]).await;
    assert!(all[2].round(&host).await.is_err());
    assert_eq!(all[2].read("Newest.md"), None);
    assert_eq!(all[1].read("Newest.md").as_deref(), Some("still not"));
    assert_eq!(all[1].read("Third.md"), None);
}

/// The membership changed while a round ran: nothing more leaves.
#[tokio::test]
async fn an_upload_stops_when_a_device_is_removed_meanwhile() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all_connect(&host, &mut all).await;
    all[0].write("Trip.md", "to Brno");
    let member = &mut all[0];
    let mailbox = member.mailbox.as_mut().unwrap();
    let mut snapshot = member.device.session_snapshot();
    mailbox
        .fetch(&mut snapshot, host.now(), &host)
        .await
        .unwrap();
    // The removal may come before anything that leaves.
    struct After(Cell<usize>);
    impl Gate for After {
        type Held = ();
        fn still(&self, _: &BTreeSet<MemberKey>) -> bool {
            self.0.replace(self.0.get().saturating_sub(1)) > 0
        }
        async fn hold(&self) -> Option<()> {
            Some(())
        }
    }
    for asked in 0..4 {
        let gate = After(Cell::new(asked));
        let sent = mailbox.send(&snapshot, host.now(), &host, &gate).await;
        assert_eq!(sent, Err(MailboxError::MembersChanged), "{asked}");
        assert!(!phone_would_see(&host), "{asked}");
    }
}

/// Whether a whole parcel lies there.
fn phone_would_see(host: &Host) -> bool {
    let sql = "SELECT EXISTS (SELECT 1 FROM parcels WHERE finished IS NOT NULL)";
    host.database()
        .query_row(sql, [], |row| row.get(0))
        .unwrap()
}

/// The list of members is sealed and signed, and a device is removed just
/// before it goes out: it stays here. From the server the others would take
/// it for the group, and leave the removed device what it can open.
#[tokio::test]
async fn a_list_that_a_removal_overtook_is_not_sent() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone", "Lost"]);
    let code = host.code();
    let address = || Address::parse("sync.example").unwrap();
    let removal = Removal {
        comes: true,
        ..Removal::default()
    };
    // The first list of all goes with the code.
    let opened = Mailbox::connect(None, address(), &code, &all[0].device, &host, &removal).await;
    assert_eq!(opened.err(), Some(MailboxError::MembersChanged));
    assert!(!host.requests.take().iter().any(|r| r.ends_with("/open")));

    all[0].connect(&host, &code).await.unwrap();
    let member = &mut all[0];
    let mailbox = member.mailbox.as_mut().unwrap();
    let mut snapshot = member.device.session_snapshot();
    let now = host.now();
    mailbox.fetch(&mut snapshot, now, &host).await.unwrap();
    let removal = Removal {
        comes: true,
        ..Removal::default()
    };
    let sent = mailbox.send(&snapshot, now, &host, &removal).await;
    assert_eq!(sent, Err(MailboxError::MembersChanged));
    assert!(!host.requests.take().iter().any(|r| r.ends_with("/keys")));
}

/// While a list is on its way, the host holds removals back.
#[tokio::test]
async fn a_list_goes_out_in_its_turn() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    let turn = Removal::default();
    let post = Watched {
        host: &host,
        held: std::rc::Rc::clone(&turn.held),
        during: RefCell::default(),
    };
    let address = Address::parse("sync.example").unwrap();
    let device = &mut all[0].device;
    let mut mailbox = Mailbox::connect(None, address, &host.code(), device, &post, &turn)
        .await
        .unwrap();
    mailbox.fetch(device, host.now(), &post).await.unwrap();
    mailbox
        .send(device, host.now(), &post, &turn)
        .await
        .unwrap();
    assert_eq!(*post.during.borrow(), ["open", "keys"]);
    assert!(!turn.held.get());
}

fn id_of(hex: &str) -> [u8; 32] {
    std::array::from_fn(|at| u8::from_str_radix(&hex[at * 2..at * 2 + 2], 16).unwrap())
}

/// A removed device that is not locked out yet signs labels that name what
/// is not there. What they would hide still reaches the others.
#[tokio::test]
async fn a_false_label_hides_nothing() {
    // Before the genuine parcel is left there, and after it.
    for before in [true, false] {
        let host = Host::new();
        let mut all = group(&["Laptop", "Phone", "Lost"]);
        all_connect(&host, &mut all).await;
        settle(&host, &mut all).await;
        all[1].write("Trip.md", "to Brno");
        if !before {
            all[1].round(&host).await.unwrap();
        }
        // It knows the phone's log, and so what comes next there.
        let had = all[2].device.replica.frontier();
        let has = all[1].device.replica.frontier();
        let runs: Vec<_> = has
            .iter()
            .map(|(author, (to, _))| (author.clone(), had.get(author).map_or(0, |log| log.0), *to))
            .filter(|(_, from, to)| from < to)
            .collect();
        assert!(!runs.is_empty());
        let genuine: Vec<String> = ids(&host);
        // Larger than the genuine one, so that it is the one to keep.
        all[2].write("Junk.md", &"junk ".repeat(4000));
        all[2].round(&host).await.unwrap();
        let junk: Vec<String> = ids(&host)
            .into_iter()
            .filter(|id| !genuine.contains(id))
            .collect();
        let [junk] = &junk[..] else {
            panic!("{junk:?}")
        };
        let lost = &all[2];
        let label =
            lost.mailbox
                .as_ref()
                .unwrap()
                .label_for_tests(&lost.device, &id_of(junk), &runs, &[]);
        let database = host.database();
        database
            .execute(
                "UPDATE parcels SET label = ?2 WHERE id = ?1",
                rusqlite::params![junk, label.unwrap()],
            )
            .unwrap();
        database
            .execute("UPDATE boxes SET change = change + 1", [])
            .unwrap();
        all[1].round(&host).await.unwrap();
        // The phone is off again, and the laptop comes.
        all[0].round(&host).await.unwrap();
        assert_eq!(
            all[0].read("Trip.md").as_deref(),
            Some("to Brno"),
            "{before}"
        );
        settle(&host, &mut all).await;
        assert_same(&all);
        assert_eq!(host.parcels(&all[0].device), 0);
    }
}

fn ids(host: &Host) -> Vec<String> {
    let database = host.database();
    let mut read = database.prepare("SELECT id FROM parcels").unwrap();
    let ids = read.query_map([], |row| row.get(0)).unwrap();
    ids.map(Result::unwrap).collect()
}

/// More rows than one answer may hold, and a change while they are read.
#[tokio::test]
async fn a_box_with_much_in_it_is_read_in_parts() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all_connect(&host, &mut all).await;
    settle(&host, &mut all).await;
    let database = host.database();
    for number in 0..40 {
        database
            .execute(
                "INSERT INTO parcels (box, id, started, finished, pieces, label)
                 VALUES (?1, ?2, 0, 0, 1, zeroblob(500000))",
                rusqlite::params![Mailbox::box_name(&all[0].device), format!("{number:064x}")],
            )
            .unwrap();
    }
    all[0].write("Trip.md", "to Brno");
    // It leaves its own first and is cut before it cleans up the others.
    let member = &mut all[0];
    let mailbox = member.mailbox.as_mut().unwrap();
    let snapshot = member.device.session_snapshot();
    let sent = mailbox.send(&snapshot, host.now(), &host, &Quiet).await;
    assert_eq!(sent.map(|sent| sent.left), Ok(1));
    host.change_between.set(true);
    all[1].round(&host).await.unwrap();
    assert!(!host.change_between.get(), "there were parts");
    assert_eq!(all[1].read("Trip.md").as_deref(), Some("to Brno"));
    settle(&host, &mut all).await;
    assert_eq!(host.parcels(&all[0].device), 0);
}

/// Two servers under one name: what a device signs for the one does not open
/// the other.
#[tokio::test]
async fn a_login_is_for_one_port() {
    let host = Host::new();
    let mut all = group(&["Laptop"]);
    let device = &all[0].device;
    let address = || Address::parse("sync.example:8443").unwrap();
    let code = host.code();
    let connect = async |code: &str| {
        Mailbox::connect(None, address(), code, device, &host, &Quiet)
            .await
            .map(|_| ())
    };
    connect(&code).await.unwrap();
    for other in ["sync.example", "sync.example:9443"] {
        host.reached_as.set(Some(other));
        assert_eq!(connect("").await, Err(MailboxError::Refused), "{other}");
    }
    host.reached_as.set(Some("SYNC.example:8443"));
    connect("").await.unwrap();
    all.clear();
}

/// A label takes room like everything else.
#[tokio::test]
async fn a_label_is_not_taken_over_the_limit() {
    let host = Host::new();
    let mut all = group(&["Laptop"]);
    all_connect(&host, &mut all).await;
    let server = host.server.borrow();
    let store = server.store().mailbox();
    let at = Mailbox::box_name(&all[0].device);
    let key = all[0].device.member_key().hex();
    let number = store
        .contents(&at, &key, None, 0, 1)
        .unwrap()
        .all
        .unwrap()
        .number;
    let used = store.size(&at).unwrap().0;
    let id = "a".repeat(64);
    store.set_limit(used + 1000);
    store
        .put_piece(&at, &key, number, &id, 0, &[1; 900], 1)
        .unwrap();
    let finish = |label: &[u8]| store.finish_parcel(&at, &key, number, &id, 1, label);
    let full = finish(&[2; 200]);
    assert!(
        matches!(full, Err(pkm_sync_server::mailbox::MailboxError::Full)),
        "{full:?}"
    );
    assert_eq!(store.size(&at).unwrap().0, used + 900);
    finish(&[2; 100]).unwrap();
    // Said twice, because the answer was lost.
    finish(&[2; 100]).unwrap();
    assert_eq!(store.size(&at).unwrap().0, used + 1000);
}

#[tokio::test]
async fn what_comes_both_ways_is_applied_once() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all_connect(&host, &mut all).await;
    all[0].write("Trip.md", "to Brno");
    all[0].round(&host).await.unwrap();
    all[0].write("Trip.md", "to Brno by train");
    // The phone takes the parcel, and before that is merged back a direct
    // session brings the same and more.
    let phone = &mut all[1];
    let mailbox = phone.mailbox.as_mut().unwrap();
    let mut snapshot = phone.device.session_snapshot();
    let fetched = mailbox
        .fetch(&mut snapshot, host.now(), &host)
        .await
        .unwrap();
    assert_eq!(fetched.received, 1);
    let (left, right) = all.split_at_mut(1);
    connect(&mut left[0].device, &mut right[0].device, None).unwrap();
    right[0].device.sync();
    let before = right[0].device.replica.frontier();
    right[0].device.take_over(&snapshot).unwrap();
    assert_eq!(right[0].device.replica.frontier(), before);
    assert!(right[0].device.sync().is_empty());
    settle(&host, &mut all).await;
    assert_same(&all);
    assert_eq!(all[1].read("Trip.md").as_deref(), Some("to Brno by train"));
    assert_eq!(all[1].device.replica.view().len(), 1, "no conflict copy");
}

/// What two devices exchanged directly does not go through the server.
#[tokio::test]
async fn a_direct_meeting_saves_the_upload() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all_connect(&host, &mut all).await;
    settle(&host, &mut all).await;
    all[0].write("Trip.md", "to Brno");
    let (left, right) = all.split_at_mut(1);
    connect(&mut left[0].device, &mut right[0].device, None).unwrap();
    let frontier = left[0].device.replica.frontier();
    let phone = right[0].device.member_key();
    left[0]
        .mailbox
        .as_mut()
        .unwrap()
        .met(phone, frontier, host.now());
    assert_eq!(left[0].round(&host).await.unwrap().left, 0);
}

#[tokio::test]
async fn a_device_away_for_months_catches_up_and_holds_nothing_up() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone", "Old tablet"]);
    all_connect(&host, &mut all).await;
    settle(&host, &mut all).await;
    all[0].write("Trip.md", "to Brno");
    all[0].round(&host).await.unwrap();
    all[1].round(&host).await.unwrap();
    all[0].round(&host).await.unwrap();
    assert_eq!(host.parcels(&all[0].device), 1, "kept for the tablet");
    host.pass(61 * DAY);
    settle(&host, &mut all[..2]).await;
    assert_eq!(host.parcels(&all[0].device), 0, "not for ever");
    for day in 0..30 {
        all[0].write("Diary.md", &format!("day {day}"));
        settle(&host, &mut all[..2]).await;
    }
    assert_eq!(host.parcels(&all[0].device), 0);
    // It comes back and says how far it is; the next one that is on leaves it
    // the rest.
    all[2].restart();
    all[2].round(&host).await.unwrap();
    assert_eq!(all[2].read("Trip.md"), None);
    host.pass(DAY);
    all[1].round(&host).await.unwrap();
    host.pass(DAY);
    all[2].round(&host).await.unwrap();
    assert_eq!(all[2].read("Diary.md").as_deref(), Some("day 29"));
    settle(&host, &mut all).await;
    assert_same(&all);
    assert_eq!(host.parcels(&all[0].device), 0);
}

/// Many small changes for a device that is away do not become many parcels.
#[tokio::test]
async fn small_parcels_are_put_together() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all_connect(&host, &mut all).await;
    settle(&host, &mut all).await;
    for edit in 0..100 {
        all[0].write("Diary.md", &format!("edit {edit}"));
        all[0].round(&host).await.unwrap();
    }
    let parcels = host.parcels(&all[0].device);
    assert!(parcels <= 33, "{parcels}");
    all[1].round(&host).await.unwrap();
    assert_eq!(all[1].read("Diary.md").as_deref(), Some("edit 99"));
    assert_same(&all);
}

#[tokio::test]
async fn a_full_box_takes_no_more_and_empties_again() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all_connect(&host, &mut all).await;
    settle(&host, &mut all).await;
    host.server.borrow().store().mailbox().set_limit(100_000);
    all[0].write("Small.md", "fits");
    all[0].round(&host).await.unwrap();
    all[0].write("Big.md", &"x".repeat(200_000));
    assert_eq!(all[0].round(&host).await, Err(MailboxError::Full));
    // Its word still arrives, and so does what was there.
    all[1].round(&host).await.unwrap();
    assert_eq!(all[1].read("Small.md").as_deref(), Some("fits"));
    host.server.borrow().store().mailbox().set_limit(1 << 30);
    settle(&host, &mut all).await;
    assert_same(&all);
}

#[tokio::test]
async fn the_server_can_neither_read_nor_change_what_lies_there() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all_connect(&host, &mut all).await;
    all[0].write("Doctor Novak.md", "blood pressure");
    all[0].write("Second.md", "two");
    all[0].round(&host).await.unwrap();
    host.checkpoint();
    let file = std::fs::read(host.folder.path().join("mailbox.sqlite3")).unwrap();
    for secret in ["Novak", "blood", "Second.md", "Laptop", "Phone"] {
        let bytes = secret.as_bytes();
        assert!(!file.windows(bytes.len()).any(|at| at == bytes), "{secret}");
    }
    for member in &all {
        let secret = member.device.key.secret();
        assert!(!file.windows(32).any(|at| at == secret));
    }

    // Each kind of thing, changed by one bit: nothing of it is taken, and the
    // devices put it right.
    let flip = |table: &str, column: &str| {
        let database = host.database();
        let mut read = database
            .prepare(&format!(
                "SELECT rowid, {column} FROM {table} WHERE {column} IS NOT NULL"
            ))
            .unwrap();
        let rows: Vec<(i64, Vec<u8>)> = read
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert!(!rows.is_empty(), "{table}.{column}");
        for (row, mut bytes) in rows {
            let middle = bytes.len() / 2;
            bytes[middle] ^= 1;
            database
                .execute(
                    &format!("UPDATE {table} SET {column} = ?2 WHERE rowid = ?1"),
                    rusqlite::params![row, bytes],
                )
                .unwrap();
        }
        database
            .execute("UPDATE boxes SET change = change + 1", [])
            .unwrap();
    };
    for (index, (table, column)) in [
        ("pieces", "body"),
        ("parcels", "label"),
        ("devices", "note"),
        ("boxes", "keys"),
    ]
    .into_iter()
    .enumerate()
    {
        let text = format!("edit {index}");
        all[0].write("Second.md", &text);
        all[0].round(&host).await.unwrap();
        flip(table, column);
        all[1].round(&host).await.unwrap();
        settle(&host, &mut all).await;
        assert_same(&all);
        assert_eq!(all[1].read("Second.md"), Some(text));
    }
}

/// Parcels in another order, under each other's names, and old ones again.
#[tokio::test]
async fn swapped_and_repeated_parcels_do_no_harm() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all_connect(&host, &mut all).await;
    settle(&host, &mut all).await;
    for text in ["one", "two", "three"] {
        all[0].write("Note.md", text);
        all[0].round(&host).await.unwrap();
    }
    let database = host.database();
    database
        .execute("CREATE TEMP TABLE old AS SELECT * FROM parcels", [])
        .unwrap();
    database
        .execute("CREATE TEMP TABLE old_pieces AS SELECT * FROM pieces", [])
        .unwrap();
    // Backwards: the phone waits for what each one builds on.
    database
        .execute("UPDATE parcels SET finished = -finished", [])
        .unwrap();
    database
        .execute("UPDATE boxes SET change = change + 1", [])
        .unwrap();
    all[1].round(&host).await.unwrap();
    assert_eq!(all[1].read("Note.md").as_deref(), Some("three"));
    all[1].delete("Note.md");
    settle(&host, &mut all).await;
    assert_eq!(all[0].read("Note.md"), None);
    // The old ones again.
    database
        .execute("INSERT INTO parcels SELECT * FROM old", [])
        .unwrap();
    database
        .execute("INSERT INTO pieces SELECT * FROM old_pieces", [])
        .unwrap();
    database
        .execute("UPDATE boxes SET change = change + 1", [])
        .unwrap();
    settle(&host, &mut all).await;
    for member in &all {
        assert_eq!(member.read("Note.md"), None);
    }
    // Each label with the pieces of another.
    for text in ["four", "five"] {
        all[0].write("Note.md", text);
        all[0].write("Other.md", text);
        all[0].round(&host).await.unwrap();
    }
    database
        .execute(
            "UPDATE pieces SET parcel = -(SELECT MIN(parcel) + MAX(parcel) FROM parcels) + parcel",
            [],
        )
        .unwrap_err();
    database.pragma_update(None, "foreign_keys", "OFF").unwrap();
    database
        .execute(
            "UPDATE pieces SET parcel = parcel - (SELECT MIN(parcel) + MAX(parcel) FROM parcels)",
            [],
        )
        .unwrap();
    database
        .execute("UPDATE pieces SET parcel = -parcel", [])
        .unwrap();
    all[1].round(&host).await.unwrap();
    assert_eq!(all[1].read("Note.md"), None);
    settle(&host, &mut all).await;
    assert_eq!(all[1].read("Note.md").as_deref(), Some("five"));
    assert_same(&all);
}

#[tokio::test]
async fn devices_at_rest_write_nothing() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone", "Tablet"]);
    all_connect(&host, &mut all).await;
    all[0].write("Trip.md", "to Brno");
    settle(&host, &mut all).await;
    host.writes();
    for _ in 0..3 {
        host.pass(DAY);
        for member in &mut all {
            member.round(&host).await.unwrap();
        }
    }
    assert_eq!(host.writes(), 0);
}

#[tokio::test]
async fn a_code_opens_once_and_only_for_an_hour() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    let mut strangers = group(&["Stranger"]);
    assert_eq!(
        all[0].connect(&host, "").await,
        Err(MailboxError::Gone),
        "a group the server does not know needs a code"
    );
    assert_eq!(
        all[0].connect(&host, "AAAA-AAAA-AAAA-AAAA").await,
        Err(MailboxError::WrongCode)
    );
    let late = host.code();
    host.pass(60 * 60 + 1);
    assert_eq!(
        all[0].connect(&host, &late).await,
        Err(MailboxError::WrongCode)
    );
    let code = host.code();
    all[0]
        .connect(&host, &format!(" {} ", code.to_lowercase()))
        .await
        .unwrap();
    all[0].round(&host).await.unwrap();
    assert_eq!(
        strangers[0].connect(&host, &code).await,
        Err(MailboxError::WrongCode)
    );
    // On the list of the first one.
    all[1].connect(&host, "").await.unwrap();
}

#[tokio::test]
async fn the_box_goes_with_the_last_device() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all_connect(&host, &mut all).await;
    all[0].write("Trip.md", "to Brno");
    all[0].round(&host).await.unwrap();
    let Member { device, mailbox } = &mut all[1];
    mailbox
        .as_mut()
        .unwrap()
        .leave(device, &host)
        .await
        .unwrap();
    all[0].round(&host).await.unwrap();
    assert_eq!(host.parcels(&all[0].device), 0, "nobody waits for it");
    let Member { device, mailbox } = &mut all[0];
    mailbox
        .as_mut()
        .unwrap()
        .leave(device, &host)
        .await
        .unwrap();
    let left: i64 = host
        .database()
        .query_row(
            "SELECT (SELECT COUNT(*) FROM boxes) + (SELECT COUNT(*) FROM devices)
                  + (SELECT COUNT(*) FROM parcels) + (SELECT COUNT(*) FROM pieces)",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(left, 0);
}

/// A device that joined later finds the whole notebook there.
#[tokio::test]
async fn a_new_device_gets_everything_from_the_server() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all[0].write("Trip.md", "to Brno");
    all_connect(&host, &mut all).await;
    settle(&host, &mut all).await;
    assert_eq!(host.parcels(&all[0].device), 0);
    let create = all[0].device.roster.create_op().clone();
    let device = Device::joining(create).unwrap();
    all[0].device.approve(device.member_key(), "New").unwrap();
    all[0].device.sync();
    all[0].round(&host).await.unwrap();
    let mut new = Member {
        device,
        mailbox: None,
    };
    // It learned of its admission when it was paired.
    let ops = all[0].device.roster.missing_for(&new.device.roster.ids());
    new.device.roster.receive(&ops).unwrap();
    new.connect(&host, "").await.unwrap();
    new.round(&host).await.unwrap();
    assert_eq!(new.read("Trip.md").as_deref(), Some("to Brno"));
    all.push(new);
    settle(&host, &mut all).await;
    assert_same(&all);
}

/// Old bytes are dropped with time (`keep.rs`). When a change that starts from
/// one of those versions arrives, the device asks for its bytes in its note, and
/// whoever has them leaves them in the box.
#[tokio::test]
async fn bytes_a_device_dropped_come_back_through_the_server() {
    let host = Host::new();
    let mut all = group(&["Laptop", "Phone"]);
    all_connect(&host, &mut all).await;
    // Not the first version: the history keeps that one.
    for begun in ["one\n", "one\n\ntwo\n", "one\n\ntwo\n\nthree\n"] {
        all[0].write("Plan.md", begun);
    }
    settle(&host, &mut all).await;
    // The laptop goes on for long, and cleans up. The phone starts from the old text.
    for step in 0..100 {
        all[0].write("Plan.md", &format!("one\n\ntwo\n\nthree, step {step}\n"));
    }
    all[0].device.compact(u64::MAX).unwrap();
    all[1].write("Plan.md", "one from the phone\n\ntwo\n\nthree\n");
    all[1].round(&host).await.unwrap();
    all[0].round(&host).await.unwrap();
    assert!(
        !all[0].device.replica.missing_content_wants().is_empty(),
        "the laptop needs the text the phone started from"
    );
    settle(&host, &mut all).await;
    assert_same(&all);
    for member in &all {
        assert!(member.device.replica.missing_content_wants().is_empty());
        assert_eq!(
            member.read("Plan.md").unwrap(),
            "one from the phone\n\ntwo\n\nthree, step 99\n"
        );
    }
    assert_eq!(host.parcels(&all[0].device), 0, "and nothing stays behind");
}
