//! Running devices and the user's own server over HTTP, as the desktop app,
//! Android and the assistant's server run them.

use std::{
    fs,
    net::SocketAddr,
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use pkm_mesh::{RecoveryKit, connect, mailbox::Mailbox};
use pkm_mesh_native::{
    mailbox::{Courier, MailboxError},
    service::{LanSettings, MeshService, SetMailbox},
    state::MeshState,
};
use pkm_sync_server::{
    api::{Server, router},
    store::Store,
};
use pkm_vault_fs::Vault;
use tempfile::TempDir;

struct Host {
    runtime: Option<tokio::runtime::Runtime>,
    server: Arc<Server>,
    address: String,
    _folder: TempDir,
}

impl Host {
    fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let server = Server::new(Store::open(folder.path()).unwrap(), Vec::new());
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let listener = runtime
            .block_on(tokio::net::TcpListener::bind("127.0.0.1:0"))
            .unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let app = router(Arc::clone(&server)).into_make_service_with_connect_info::<SocketAddr>();
        runtime.spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self {
            runtime: Some(runtime),
            server,
            address,
            _folder: folder,
        }
    }

    fn code(&self) -> String {
        let store = self.server.store();
        store.mailbox().new_code(store.now()).unwrap()
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        self.runtime.take().unwrap().shutdown_background();
    }
}

fn courier() -> Courier {
    pkm_sync_native::mailbox_courier(None).unwrap()
}

struct Place {
    state: TempDir,
    vault: TempDir,
}

impl Place {
    fn new() -> Self {
        Self {
            state: tempfile::tempdir().unwrap(),
            vault: tempfile::tempdir().unwrap(),
        }
    }

    /// The app opens the notebook.
    fn open(&self, courier: Courier) -> Arc<MeshService> {
        let service = MeshService::start(
            MeshState::open(self.state.path()).unwrap(),
            Vault::open(self.vault.path()).unwrap(),
            LanSettings {
                listen: "127.0.0.1:0".into(),
                peers: Vec::new(),
                discover: None,
                announce: None,
                interval: 1,
            },
            Box::new(|_| {}),
        )
        .unwrap();
        service.use_mailbox(courier);
        service
    }

    fn write(&self, name: &str, text: &str) {
        fs::write(self.vault.path().join(name), text).unwrap();
    }

    fn read(&self, name: &str) -> Option<String> {
        fs::read_to_string(self.vault.path().join(name)).ok()
    }
}

fn two() -> (Place, Place) {
    let (a, b) = (Place::new(), Place::new());
    let root = RecoveryKit::generate().root_key("pass");
    let mut first = MeshState::create_first(a.state.path(), &root, "Laptop").unwrap();
    let create = first.device.roster.create_op().clone();
    let mut second = MeshState::create_joining(b.state.path(), create).unwrap();
    first
        .device
        .approve(second.device.member_key(), "Phone")
        .unwrap();
    connect(&mut first.device, &mut second.device, None).unwrap();
    first.flush().unwrap();
    second.flush().unwrap();
    (a, b)
}

fn until(what: &str, done: impl Fn() -> bool) {
    let started = Instant::now();
    while !done() {
        assert!(started.elapsed() < Duration::from_secs(30), "{what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn is_on(service: &MeshService) -> bool {
    service
        .mailbox_status()
        .is_some_and(|status| status.state == "on")
}

#[test]
fn two_devices_that_are_never_on_together_sync_through_the_server() {
    let host = Host::new();
    let (laptop, phone) = two();
    let code = host.code();

    let service = laptop.open(courier());
    assert_eq!(service.mailbox_status(), None);
    laptop.write("Trip.md", "to Brno\n");
    service.set_mailbox(&host.address, &code).unwrap();
    service.run(Some(1));
    assert!(is_on(&service), "{:?}", service.mailbox_status());
    service.stop();
    drop(service);

    let service = phone.open(courier());
    // No code: it is on the list.
    service.set_mailbox(&host.address, "").unwrap();
    service.run(Some(1));
    assert_eq!(phone.read("Trip.md").as_deref(), Some("to Brno\n"));
    phone.write("Trip.md", "to Brno by train\n");
    service.run(Some(1));
    service.stop();
    drop(service);

    // It goes on with the server it kept, which holds no code and no key.
    let kept = laptop.state.path().join("mailbox");
    assert!(!fs::read_to_string(&kept).unwrap().contains(&code));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&kept).unwrap().permissions().mode() & 0o77, 0);
    }
    let service = laptop.open(courier());
    service.run(Some(1));
    assert_eq!(
        laptop.read("Trip.md").as_deref(),
        Some("to Brno by train\n")
    );

    // Off again: forgotten here and on the server.
    service.leave_mailbox().unwrap();
    assert_eq!(service.mailbox_status(), None);
    assert!(!kept.exists());
    service.stop();
    drop(service);
    let service = laptop.open(courier());
    assert_eq!(service.mailbox_status(), None);
}

#[test]
fn a_server_that_does_not_take_the_device_changes_nothing() {
    let host = Host::new();
    let (laptop, _) = two();
    let service = laptop.open(courier());
    let refused = |address: &str, code: &str| {
        let result = service.set_mailbox(address, code);
        assert_eq!(service.mailbox_status(), None);
        assert!(!laptop.state.path().join("mailbox").exists());
        result.unwrap_err()
    };
    assert_eq!(refused("", "x"), SetMailbox::Address);
    assert_eq!(refused("http://example.home", "x"), SetMailbox::Address);
    assert_eq!(
        refused(&host.address, "AAAA-AAAA-AAAA-AAAA"),
        SetMailbox::Server(MailboxError::WrongCode)
    );
    // Nobody listens there.
    let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", closed.local_addr().unwrap());
    drop(closed);
    assert_eq!(refused(&address, "x").code(), "offline");
}

/// The same edits arrive over the local network and through the server.
#[test]
fn both_ways_at_once_write_each_note_once() {
    let host = Host::new();
    let (laptop, phone) = two();
    let code = host.code();
    let one = laptop.open(courier());
    let two = phone.open(courier());
    one.set_mailbox(&host.address, &code).unwrap();
    two.set_mailbox(&host.address, "").unwrap();
    two.try_at(one.listening());
    one.spawn();
    two.spawn();
    for edit in 0..40 {
        laptop.write("Diary.md", &format!("edit {edit}\n"));
        phone.write(&format!("Phone {}.md", edit % 5), &format!("edit {edit}\n"));
        one.round_soon();
        two.round_soon();
        std::thread::sleep(Duration::from_millis(100));
    }
    let names = |place: &Path| {
        let mut names: Vec<String> = fs::read_dir(place)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| name.ends_with(".md"))
            .collect();
        names.sort();
        names
    };
    until("the devices agree", || {
        phone.read("Diary.md").as_deref() == Some("edit 39\n")
            && laptop.read("Phone 4.md").as_deref() == Some("edit 39\n")
    });
    until("both are at rest", || is_on(&one) && is_on(&two));
    assert_eq!(names(laptop.vault.path()), names(phone.vault.path()));
    assert_eq!(names(phone.vault.path()).len(), 6, "no conflict copies");
    assert!(one.pending_conflicts().is_empty() && two.pending_conflicts().is_empty());
    one.stop();
    two.stop();
}

/// A server that swallows requests holds up neither the rounds nor closing.
#[test]
fn a_server_that_hangs_does_not_hold_the_app() {
    let host = Host::new();
    let (laptop, _) = two();
    let hang = Arc::new(Mutex::new(false));
    let (real, stuck) = (courier(), Arc::clone(&hang));
    let service = laptop.open(Arc::new(move |request| {
        if *stuck.lock().unwrap() {
            std::thread::sleep(Duration::from_secs(20));
        }
        real(request)
    }));
    service.set_mailbox(&host.address, &host.code()).unwrap();
    *hang.lock().unwrap() = true;
    service.spawn();
    until("rounds run", || service.status().last_round.is_some());
    std::thread::sleep(Duration::from_millis(300));
    let started = Instant::now();
    service.stop();
    assert!(started.elapsed() < Duration::from_secs(5));
}

/// Three devices, the last one lost: the laptop, the lost one's key and the
/// name of the box.
fn with_a_lost_one() -> (Place, String, String) {
    let (a, b) = two();
    let mut first = MeshState::open(a.state.path()).unwrap();
    let create = first.device.roster.create_op().clone();
    let lost = MeshState::create_joining(tempfile::tempdir().unwrap().path(), create).unwrap();
    let key = lost.device.member_key();
    first.device.approve(key, "Lost").unwrap();
    first.flush().unwrap();
    drop(b);
    let at = Mailbox::box_name(&first.device);
    (a, key.hex(), at)
}

/// A courier that stops before a request whose address ends so, once, until
/// it is let go. Counts the lists that went out with `key` on them.
struct Stop {
    at: &'static str,
    reached: Arc<AtomicBool>,
    go: Arc<AtomicBool>,
    lists: Arc<Mutex<Vec<bool>>>,
}

impl Stop {
    fn new(at: &'static str) -> Self {
        Self {
            at,
            reached: Arc::default(),
            go: Arc::default(),
            lists: Arc::default(),
        }
    }

    fn courier(&self, key: &str) -> Courier {
        let (real, at, key) = (courier(), self.at, key.to_owned());
        let (reached, go) = (Arc::clone(&self.reached), Arc::clone(&self.go));
        let lists = Arc::clone(&self.lists);
        Arc::new(move |request| {
            if request.url.ends_with(at) && !reached.swap(true, Ordering::SeqCst) {
                while !go.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(5));
                }
            }
            let list = request.url.ends_with("/keys").then(|| {
                let body = String::from_utf8(request.body.clone()).unwrap();
                body.contains(&key)
            });
            let answer = real(request);
            lists.lock().unwrap().extend(list);
            answer
        })
    }

    fn wait(&self) {
        until("the request goes out", || {
            self.reached.load(Ordering::SeqCst)
        });
    }

    fn go(&self) {
        self.go.store(true, Ordering::SeqCst);
    }
}

/// Runs the removal beside, and returns whether it is over.
fn remove(service: &Arc<MeshService>, key: &str) -> Arc<AtomicBool> {
    let over = Arc::new(AtomicBool::new(false));
    let (service, done, key) = (Arc::clone(service), Arc::clone(&over), key[..16].to_owned());
    std::thread::spawn(move || {
        service.remove_devices(&[key]).unwrap();
        done.store(true, Ordering::SeqCst);
    });
    over
}

/// Whether the server lets the device with `key` in.
fn listed(host: &Host, at: &str, key: &str) -> bool {
    let store = host.server.store();
    store.mailbox().may_enter(at, key).is_ok()
}

/// A device is removed while a visit runs, before its list goes out: no list
/// with that device leaves any more.
#[test]
fn a_removal_during_a_visit_stops_the_list() {
    let host = Host::new();
    let (laptop, lost, at) = with_a_lost_one();
    let stop = Stop::new("/login");
    let service = laptop.open(courier());
    service.set_mailbox(&host.address, &host.code()).unwrap();
    service.use_mailbox(stop.courier(&lost));
    service.spawn();
    stop.wait();
    let over = remove(&service, &lost);
    until("the removal is over", || over.load(Ordering::SeqCst));
    // A pass holds the device just when the visit goes on.
    let held = service.quiet();
    stop.go();
    std::thread::sleep(Duration::from_millis(300));
    drop(held);
    until("the server knows", || !listed(&host, &at, &lost));
    // The server has the list a moment before its answer is back and noted.
    until("the answer is back", || {
        !stop.lists.lock().unwrap().is_empty()
    });
    let lists = stop.lists.lock().unwrap().clone();
    assert!(!lists.is_empty() && !lists.contains(&true), "{lists:?}");
    service.stop();
}

/// The list is on its way: the removal waits for it, also when the visit was
/// given up meanwhile, and the next list is without the device.
#[test]
fn a_removal_waits_for_a_list_on_its_way() {
    for given_up in [false, true] {
        let host = Host::new();
        let (laptop, lost, at) = with_a_lost_one();
        let stop = Stop::new("/keys");
        let service = laptop.open(stop.courier(&lost));
        service.set_mailbox(&host.address, &host.code()).unwrap();
        service.spawn();
        stop.wait();
        if given_up {
            service.leave_mailbox().unwrap();
        }
        let over = remove(&service, &lost);
        std::thread::sleep(Duration::from_millis(500));
        assert!(!over.load(Ordering::SeqCst), "it waits ({given_up})");
        stop.go();
        until("the removal is over", || over.load(Ordering::SeqCst));
        if !given_up {
            until("the server knows", || !listed(&host, &at, &lost));
            let lists = stop.lists.lock().unwrap().clone();
            assert_eq!(lists.first(), Some(&true));
            assert!(!lists[1..].contains(&true), "{lists:?}");
        }
        service.stop();
    }
}
