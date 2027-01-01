//! The running service with the internet path on, through the user's own
//! relay (`pkm-relay`, here without the HTTPS proxy in front of it). The
//! devices cannot meet on the local network: neither knows an address.

use std::{
    fs,
    net::Ipv4Addr,
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};

use iroh_relay::server::Server;
use pkm_mesh::{
    DeviceKey, MemberKey, RecoveryKit, Signer, connect,
    guest::{self, Ask, Change, NotDone, Pass, Reply, Terms, Why},
    link::{self, Address, Knocked, LinkTerms, No, NotMade, Protection, Verifier},
    session::{Blocking, at_once},
};
use pkm_mesh_iroh::{Node, Relay, check_relay};
use pkm_mesh_native::{
    contacts::Via,
    internet::{Internet, InternetConn, RelayState},
    relay::RelayLink,
    service::{LanSettings, MeshService},
    state::{DeviceStatus, MeshState},
};
use pkm_vault_fs::Vault;
use tokio::runtime::Runtime;

const TOKEN: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

fn relay(runtime: &Runtime) -> (Server, Relay) {
    let free = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let listen = free.local_addr().unwrap();
    drop(free);
    let url = format!("http://{listen}/");
    let server = runtime
        .block_on(pkm_relay::start(listen, &url, Some(TOKEN.into())))
        .unwrap();
    let relay = Relay {
        url: url.parse().unwrap(),
        token: Some(TOKEN.into()),
        ca: Vec::new(),
    };
    (server, relay)
}

fn node(key: [u8; 32], relay: Relay) -> Result<Arc<dyn Internet>, String> {
    let bind = (Ipv4Addr::LOCALHOST, 0).into();
    let node = Node::bind_with(key, bind, Some(relay), true).map_err(|e| format!("{e:?}"))?;
    Ok(Arc::new(node))
}

fn eventually(condition: impl Fn() -> bool) -> bool {
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(30) {
        if condition() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    condition()
}

struct Running {
    service: Arc<MeshService>,
    vault: tempfile::TempDir,
    _state: tempfile::TempDir,
}

impl Running {
    fn has(&self, name: &str, text: &str) -> bool {
        fs::read(self.vault.path().join(name)).is_ok_and(|read| read == text.as_bytes())
    }

    fn write(&self, name: &str, text: &str) {
        fs::write(self.vault.path().join(name), text).unwrap();
    }

    fn via(&self, device: MemberKey) -> Option<Via> {
        let devices = self.service.status().devices;
        let device = devices.iter().find(|d| d.key == device)?;
        device.contact.as_ref().map(|contact| contact.via)
    }
}

fn start(state: tempfile::TempDir, interval: u64) -> Running {
    let vault = tempfile::tempdir().unwrap();
    let service = MeshService::start(
        MeshState::open(state.path()).unwrap(),
        Vault::open(vault.path()).unwrap(),
        LanSettings {
            listen: "127.0.0.1:0".into(),
            peers: Vec::new(),
            discover: None,
            announce: None,
            interval,
        },
        Box::new(|_| {}),
    )
    .unwrap();
    service.spawn();
    Running {
        service,
        vault,
        _state: state,
    }
}

/// Two paired devices, running.
fn pair() -> ([Running; 2], [MemberKey; 2]) {
    pair_every(1)
}

fn pair_every(interval: u64) -> ([Running; 2], [MemberKey; 2]) {
    let states = [tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
    let root = RecoveryKit::generate().root_key("pass");
    let mut a = MeshState::create_first(states[0].path(), &root, "Desktop").unwrap();
    let mut b =
        MeshState::create_joining(states[1].path(), a.device.roster.create_op().clone()).unwrap();
    a.device.approve(b.device.member_key(), "Laptop").unwrap();
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    let keys = [a.device.member_key(), b.device.member_key()];
    drop((a, b));
    (states.map(|state| start(state, interval)), keys)
}

#[test]
fn devices_apart_sync_through_the_relay_until_it_is_turned_off() {
    let runtime = Runtime::new().unwrap();
    let (_server, relay) = relay(&runtime);
    let ([a, b], [desktop, laptop]) = pair();
    assert_eq!(a.service.relay_state(), None, "off until it is turned on");
    a.write("Plan.md", "from the desktop\n");
    b.write("Ideas.md", "from the laptop\n");
    std::thread::sleep(Duration::from_secs(2));
    assert!(!b.has("Plan.md", "from the desktop\n"), "no path yet");

    for device in [&a, &b] {
        device
            .service
            .set_internet(Some(&|key| node(key, relay.clone())))
            .unwrap();
    }
    assert!(eventually(
        || b.has("Plan.md", "from the desktop\n") && a.has("Ideas.md", "from the laptop\n")
    ));
    assert!(eventually(
        || a.via(laptop) == Some(Via::Relay) && b.via(desktop) == Some(Via::Relay)
    ));
    assert!(eventually(
        || a.service.relay_state() == Some(RelayState::Connected)
    ));

    // Off again: nothing more goes through, and the device can be stopped.
    a.service.set_internet(None).unwrap();
    assert_eq!(a.service.relay_state(), None);
    std::thread::sleep(Duration::from_millis(500));
    a.write("Later.md", "not sent\n");
    std::thread::sleep(Duration::from_secs(3));
    assert!(!b.has("Later.md", "not sent\n"));
    let started = Instant::now();
    a.service.stop();
    b.service.stop();
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "{:?}",
        started.elapsed()
    );
}

/// Saves close together, as while someone types: each one arrives at once,
/// also one made while a session runs or in the second of the last one.
#[test]
fn what_is_typed_arrives_over_the_internet_without_waiting_for_a_round() {
    let runtime = Runtime::new().unwrap();
    let (_server, relay) = relay(&runtime);
    let ([a, b], _) = pair_every(30);
    a.write("Plan.md", "start\n");
    for device in [&a, &b] {
        device
            .service
            .set_internet(Some(&|key| node(key, relay.clone())))
            .unwrap();
    }
    assert!(eventually(|| b.has("Plan.md", "start\n")));
    let mut slowest = Duration::ZERO;
    for step in 0..60u64 {
        let text = format!("word {step}\n");
        a.write("Plan.md", &text);
        a.service.round_soon();
        if step % 5 != 4 {
            std::thread::sleep(Duration::from_millis(step * 37 % 120));
            continue;
        }
        let started = Instant::now();
        while !b.has("Plan.md", &text) {
            assert!(
                started.elapsed() < Duration::from_secs(5),
                "save {step} waits for the next round"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
        slowest = slowest.max(started.elapsed());
    }
    println!("slowest: {slowest:?}");
    a.service.stop();
    b.service.stop();
}

/// The membership check stays with every session: the relay's token lets a
/// removed device reach the others, not sync with them.
#[test]
fn a_removed_device_gets_nothing_through_the_relay() {
    let runtime = Runtime::new().unwrap();
    let (_server, relay) = relay(&runtime);
    let ([a, b], [_, laptop]) = pair();
    a.service
        .remove_devices(&[laptop.hex()[..16].to_owned()])
        .unwrap();
    for device in [&a, &b] {
        device
            .service
            .set_internet(Some(&|key| node(key, relay.clone())))
            .unwrap();
    }
    a.write("Secret.md", "after the removal\n");
    b.write("Unwanted.md", "from the removed device\n");
    let connected = |d: &Running| d.service.relay_state() == Some(RelayState::Connected);
    assert!(eventually(|| connected(&a) && connected(&b)));
    std::thread::sleep(Duration::from_secs(4));
    assert!(!b.vault.path().join("Secret.md").exists());
    assert!(!a.vault.path().join("Unwanted.md").exists());
    let devices = a.service.status().devices;
    let removed = devices.iter().find(|d| d.key == laptop).unwrap();
    assert!(!matches!(removed.status, DeviceStatus::Member));
    a.service.stop();
    b.service.stop();
}

#[test]
fn the_check_tells_a_working_relay_from_a_wrong_token_and_no_answer() {
    let runtime = Runtime::new().unwrap();
    let (server, relay) = relay(&runtime);
    assert_eq!(check_relay(relay.clone()).unwrap(), RelayState::Connected);
    for token in [None, Some("f".repeat(64)), Some(String::new())] {
        let wrong = Relay {
            token,
            ..relay.clone()
        };
        assert_eq!(check_relay(wrong).unwrap(), RelayState::Refused);
    }
    runtime.block_on(server.shutdown()).unwrap();
    assert_eq!(check_relay(relay).unwrap(), RelayState::Unreachable);
}

#[test]
fn the_link_the_relay_prints_is_the_link_the_app_reads() {
    let dir = tempfile::tempdir().unwrap();
    let token = pkm_relay::new_token(Path::new(dir.path())).unwrap();
    for host in ["relay.example.com", "localhost:8443"] {
        let link = RelayLink::parse(&pkm_relay::link(host, &token)).unwrap();
        assert_eq!((link.host(), link.token()), (host, token.as_str()));
        let relay = Relay::from_link(&link, Vec::new()).unwrap();
        assert!(
            !format!("{relay:?}").contains(&token),
            "no token in debug output"
        );
    }
}

/// A guest's connection to a member; `Err` when it is not let in.
fn visit(
    node: &dyn Internet,
    key: &DeviceKey,
    pass: &Pass,
    host: MemberKey,
) -> Result<Box<dyn InternetConn>, Why> {
    let mut conn = node.connect(host).unwrap();
    at_once(guest::enter(&mut Blocking(&mut *conn), key, pass, &host))
        .unwrap()
        .map(|()| conn)
}

fn ask(conn: &mut dyn InternetConn, ask: &Ask, bytes: &[u8]) -> (Reply, Vec<u8>) {
    at_once(guest::ask(&mut Blocking(conn), ask, bytes)).unwrap()
}

#[test]
fn a_guest_works_with_any_member_until_it_is_ended_on_one() {
    let runtime = Runtime::new().unwrap();
    let (_server, relay) = relay(&runtime);
    // Long rounds: whatever is quick here was told at once.
    let ([a, b], [desktop, laptop]) = pair_every(600);
    for device in [&a, &b] {
        let open = |key| node(key, relay.clone());
        device.service.set_internet(Some(&open)).unwrap();
    }
    a.write("A.md", "one");
    a.service.round_soon();
    assert!(eventually(|| b.has("A.md", "one")));

    let key = DeviceKey::generate();
    let me = key.member_key();
    let outside = node(key.secret(), relay).unwrap();
    let refused = |pass: &Pass, host| visit(&*outside, &key, pass, host).err();
    let pass = a.service.let_in(me, "Library", Terms::default()).unwrap();
    assert_eq!(pass.members[0], (desktop, "Desktop".into()));
    assert_eq!(pass.members[1], (laptop, "Laptop".into()));

    // At the other device, whether it has heard of it by now or not.
    let mut conn = visit(&*outside, &key, &pass, laptop).unwrap();
    let (Reply::Files { files, .. }, _) = ask(&mut *conn, &Ask::Watch, &[]) else {
        panic!();
    };
    assert_eq!(files.len(), 1);
    let read = Ask::Read {
        path: "A.md".into(),
    };
    assert_eq!(ask(&mut *conn, &read, &[]).1, b"one");
    let write = Ask::Change(Change::Write {
        path: "A.md".into(),
        expected: Some(files[0].revision.clone()),
    });
    assert!(matches!(
        ask(&mut *conn, &write, b"by the guest").0,
        Reply::Done { .. }
    ));
    assert!(b.has("A.md", "by the guest"));
    assert!(eventually(|| a.has("A.md", "by the guest")));
    assert!(b.service.status().writes > 0, "the app there shows it");

    // Both list it, as a guest and not as a device.
    let name = me.hex()[..16].to_owned();
    for device in [&a, &b] {
        assert!(eventually(|| {
            let guests = device.service.guests();
            guests.len() == 1 && guests[0].fingerprint == name
        }));
        assert_eq!(device.service.status().devices.len(), 2);
    }
    assert!(b.service.guests()[0].here && !a.service.guests()[0].here);

    // Ended on the first; the second hears of it.
    a.service.end_guest(&name).unwrap();
    assert_eq!(refused(&pass, desktop), Some(Why::Ended));
    assert!(eventually(|| b.service.guests().is_empty()));
    let over = Reply::Over { why: Why::Ended };
    assert_eq!(ask(&mut *conn, &read, &[]).0, over);
    assert_eq!(refused(&pass, laptop), Some(Why::Ended));
    outside.close();
    a.service.stop();

    // Also after a restart.
    let Running {
        service,
        vault,
        _state: state,
    } = a;
    drop((service, vault));
    let again = start(state, 600);
    assert!(again.service.guests().is_empty());
    assert!(again.service.end_guest(&name).is_ok(), "it is still known");
    assert!(again.service.end_guest("0000000000000000").is_err());
    let stops = Instant::now();
    again.service.stop();
    b.service.stop();
    assert!(stops.elapsed() < Duration::from_secs(10));
}

/// Links at real services: made on one device, used at the other, and ended
/// there.
#[test]
fn a_link_to_a_note_opens_that_note_on_any_device_until_it_is_ended() {
    let runtime = Runtime::new().unwrap();
    let (_server, relay) = relay(&runtime);
    let ([a, b], [desktop, laptop]) = pair_every(600);
    for device in [&a, &b] {
        let open = |key| node(key, relay.clone());
        device.service.set_internet(Some(&open)).unwrap();
    }
    a.write("Trip.md", "see [[Diary]]");
    a.write("Diary.md", "my own words");
    let terms = LinkTerms {
        lasts: 3600,
        read_only: false,
        protection: Protection::Password,
    };
    let paths = |paths: &[&str]| -> Vec<String> { paths.iter().map(|p| p.to_string()).collect() };
    let make = |paths: &[String], password| {
        a.service
            .make_link("Trip", Some(paths), terms, Some(password))
    };
    assert_eq!(
        make(&paths(&["No.md"]), "orchard gate"),
        Err(NotMade::Missing)
    );
    assert_eq!(make(&paths(&["Trip.md"]), "short"), Err(NotMade::Password));
    // Written a moment ago, which the device has not looked at yet.
    let name = make(&paths(&["Trip.md"]), "orchard gate").unwrap();
    let text = a.service.link_address(&name).unwrap();
    let address = Address::parse(&text).unwrap();
    assert_eq!(address.hosts, [desktop, laptop]);
    assert!(eventually(
        || b.service.links().len() == 1 && b.has("Trip.md", "see [[Diary]]")
    ));
    assert!(a.service.links()[0].mine && !b.service.links()[0].mine);
    assert_eq!(
        b.service.link_address(&name),
        None,
        "only where it was made"
    );
    for device in [&a, &b] {
        let kept = fs::read(device._state.path().join("guests")).unwrap();
        let holds = |what: &[u8]| kept.windows(what.len()).any(|window| window == what);
        assert!(!holds(b"orchard gate") && !holds(text.as_bytes()));
        assert!(!holds(&address.secret.key().secret()));
    }

    // At the device that did not make it.
    let key = DeviceKey::generate();
    let outside = node(key.secret(), relay).unwrap();
    let id = address.secret.key().member_key();
    let knock = |password: &str| {
        let mut conn = outside.connect(laptop).unwrap();
        let password = Verifier::of(password, &id);
        at_once(link::knock(
            &mut Blocking(&mut *conn),
            &key,
            &address.secret,
            &laptop,
            "Library",
            Some(&password),
            &mut || true,
        ))
        .unwrap()
    };
    assert!(matches!(knock("orchard gates"), Knocked::No(No::Wrong)));
    let Knocked::In(entry) = knock("orchard gate") else {
        panic!();
    };
    let pass = entry.pass;
    let mut conn = visit(&*outside, &key, &pass, laptop).unwrap();
    let names = |reply: Reply| match reply {
        Reply::Files { files, .. } => files.into_iter().map(|file| file.path).collect::<Vec<_>>(),
        other => panic!("{other:?}"),
    };
    let (Reply::Files { files, .. }, _) = ask(&mut *conn, &Ask::Watch, &[]) else {
        panic!();
    };
    assert_eq!((files.len(), files[0].path.as_str()), (1, "Trip.md"));
    let read = |path: &str| Ask::Read { path: path.into() };
    assert_eq!(ask(&mut *conn, &read("Trip.md"), &[]).1, b"see [[Diary]]");
    assert_eq!(ask(&mut *conn, &read("Diary.md"), &[]).0, Reply::Missing);
    let write = |path: &str| {
        Ask::Change(Change::Write {
            path: path.into(),
            expected: Some(files[0].revision.clone()),
        })
    };
    let not = Reply::Refused {
        why: NotDone::NotForGuests,
    };
    assert_eq!(ask(&mut *conn, &write("Diary.md"), b"x").0, not);
    let done = ask(&mut *conn, &write("Trip.md"), b"by the guest").0;
    assert!(matches!(done, Reply::Done { .. }), "{done:?}");
    assert!(eventually(|| a.has("Trip.md", "by the guest")));

    // Renamed: the guest gets it under its new name, and nothing of another
    // note that is at the old one a moment later.
    let at = |name: &str| b.vault.path().join(name);
    fs::rename(at("Trip.md"), at("Lake.md")).unwrap();
    b.service.round_soon();
    // First what it wrote itself, then the new name.
    while names(ask(&mut *conn, &Ask::Watch, &[]).0) != ["Lake.md"] {}
    b.write("Trip.md", "a surprise");
    assert_eq!(ask(&mut *conn, &read("Trip.md"), &[]).0, Reply::Missing);
    assert_eq!(ask(&mut *conn, &write("Trip.md"), b"x").0, not);
    assert_eq!(ask(&mut *conn, &read("Lake.md"), &[]).1, b"by the guest");

    // Ended where it was not made: both let nobody in, and the guest is out.
    b.service.end_guest(&name).unwrap();
    let over = Reply::Over { why: Why::Ended };
    assert_eq!(ask(&mut *conn, &read("Lake.md"), &[]).0, over);
    assert!(matches!(knock("orchard gate"), Knocked::No(No::Ended)));
    assert!(eventually(|| a.service.links().is_empty()));
    assert_eq!(a.service.link_address(&name), None);
    assert_eq!(
        visit(&*outside, &key, &pass, desktop).err(),
        Some(Why::Ended)
    );
    outside.close();
    a.service.stop();
    b.service.stop();
}
