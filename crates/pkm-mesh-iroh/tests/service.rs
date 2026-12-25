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
use pkm_mesh::{MemberKey, RecoveryKit, connect};
use pkm_mesh_iroh::{Node, Relay, check_relay};
use pkm_mesh_native::{
    contacts::Via,
    internet::{Internet, RelayState},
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
