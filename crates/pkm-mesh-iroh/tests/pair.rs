//! Adding a device through a relay only: the two devices know no address
//! of each other and call nowhere on the local network.

use std::{
    fs,
    net::Ipv4Addr,
    path::Path,
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

use iroh_relay::server::{
    CertConfig, RelayConfig, RelayUrls, Server, ServerConfig, TlsConfig,
    testing::self_signed_tls_certs_and_config,
};
use pkm_mesh_iroh::open_meeting;
use pkm_mesh_native::{
    contacts::Via,
    pair::{
        CallOptions, HostOptions, Invite, JoinOptions, JoinProblem, JoinStatus, Joiner,
        PairingHost, PairingStatus, ShowOptions, Way,
    },
    relay::{RelayChoice, RelayLink},
    service::{LanSettings, MeshService},
    setup::KitDraft,
};
use pkm_vault_fs::Vault;
use tempfile::TempDir;
use tokio::runtime::Runtime;

const TOKEN: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

/// The user's own relay with its own certificate, which is the one the
/// devices trust.
fn relay(runtime: &Runtime) -> (Server, RelayLink, Vec<Vec<u8>>) {
    runtime.block_on(async {
        let (certs, server_config) = self_signed_tls_certs_and_config();
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let tls =
            TlsConfig::from_https_listener(listener, CertConfig::Manual { server_config }).unwrap();
        let url = format!("https://{}/", tls.https_bind_addr);
        let mut relay = RelayConfig::new((Ipv4Addr::LOCALHOST, 0));
        relay.tls = Some(tls);
        relay.relay_urls = Some(RelayUrls::new([url.parse().unwrap()]).unwrap());
        let mut config = ServerConfig::default();
        config.relay = Some(relay);
        let server = Server::spawn(config).await.unwrap();
        let link = RelayLink::parse(&format!("{url}#token={TOKEN}")).unwrap();
        (
            server,
            link,
            certs.iter().map(|cert| cert.to_vec()).collect(),
        )
    })
}

fn eventually(mut condition: impl FnMut() -> bool) -> bool {
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(20) {
        if condition() {
            return true;
        }
        thread::sleep(Duration::from_millis(50));
    }
    condition()
}

struct Desk {
    dir: TempDir,
    service: Arc<MeshService>,
    host: Arc<PairingHost>,
    adopted: Arc<Mutex<Option<RelayLink>>>,
}

fn desk_at_once(ca: &[Vec<u8>], relay: Option<RelayLink>, common_relay: Option<RelayLink>) -> Desk {
    let dir = TempDir::new().unwrap();
    let vault = dir.path().join("vault");
    fs::create_dir_all(&vault).unwrap();
    fs::write(vault.join("Note.md"), "through the relay\n").unwrap();
    let state = KitDraft::new()
        .create_group(&dir.path().join("state"), "Desk")
        .unwrap();
    let service = MeshService::start(
        state,
        Vault::open(&vault).unwrap(),
        LanSettings {
            listen: "127.0.0.1:0".into(),
            peers: Vec::new(),
            discover: None,
            announce: None,
            interval: 30,
        },
        Box::new(|_| {}),
    )
    .unwrap();
    let adopted = Arc::new(Mutex::new(None));
    let kept = Arc::clone(&adopted);
    let host = PairingHost::open(
        Arc::clone(&service),
        HostOptions {
            listen_host: "127.0.0.1".into(),
            listen_port: 0,
            announce: None,
            lifetime: Duration::from_secs(60),
            notebook: "Garden".into(),
            server_key: None,
            relay: relay.map_or(RelayChoice::Unset, RelayChoice::On),
            common_relay,
            meeting: Some(open_meeting(ca.to_vec())),
            adopt: Some(Box::new(move |link| {
                *kept.lock().unwrap() = Some(link.clone())
            })),
        },
    )
    .unwrap();
    Desk {
        dir,
        service,
        host,
        adopted,
    }
}

fn desk(ca: &[Vec<u8>], relay: Option<RelayLink>, common_relay: Option<RelayLink>) -> Desk {
    let desk = desk_at_once(ca, relay, common_relay);
    assert!(connected(&desk.host));
    desk
}

fn connected(host: &PairingHost) -> bool {
    eventually(|| {
        matches!(
            host.status(),
            PairingStatus::Waiting { relays, .. }
                if relays.iter().all(|relay| relay.state == "connected")
        )
    })
}

fn phone(ca: &[Vec<u8>], invite: Invite, common_relay: Option<RelayLink>, seconds: u64) -> Joiner {
    static TRIES: std::sync::LazyLock<TempDir> =
        std::sync::LazyLock::new(|| TempDir::new().unwrap());
    Joiner::new(JoinOptions {
        invite,
        name: "Phone".into(),
        call: None,
        common_relay,
        tries: TRIES.path().join("tries"),
        meeting: Some(open_meeting(ca.to_vec())),
        search: Duration::from_secs(seconds),
    })
}

fn joins(desk: &Desk, phone: &Joiner) -> Option<RelayLink> {
    joins_at(&desk.host, phone)
}

fn joins_at(host: &PairingHost, phone: &Joiner) -> Option<RelayLink> {
    let home = TempDir::new().unwrap();
    let folder = home.path().join("vault");
    fs::create_dir_all(&folder).unwrap();
    let vault = Vault::open(&folder).unwrap();
    let relay = thread::scope(|scope| {
        let running = scope.spawn(|| phone.run());
        assert!(eventually(|| matches!(
            phone.status(),
            JoinStatus::Confirm {
                way: Way::Relay,
                ..
            }
        )));
        phone.answer(true);
        host.answer(true);
        let admitted = running
            .join()
            .unwrap()
            .unwrap_or_else(|problem| panic!("{problem:?}"));
        assert_eq!(admitted.peer, None);
        let relay = admitted.relay.link().cloned();
        let settled = admitted.settle(&home.path().join("state"), &vault).unwrap();
        let (state, synced) = (settled.state, settled.synced);
        assert!(synced);
        let met = state.devices();
        assert!(
            met.iter()
                .filter_map(|device| device.contact.as_ref())
                .all(|contact| contact.via == Via::Relay)
        );
        relay
    });
    assert_eq!(read(&folder), "through the relay\n");
    assert!(eventually(|| matches!(
        host.status(),
        PairingStatus::Added { .. }
    )));
    relay
}

fn read(folder: &Path) -> String {
    fs::read_to_string(folder.join("Note.md")).unwrap()
}

#[test]
fn a_scanned_code_with_the_users_own_relay_is_enough() {
    let runtime = Runtime::new().unwrap();
    let (_server, link, ca) = relay(&runtime);
    let desk = desk(&ca, Some(link.clone()), None);
    let PairingStatus::Waiting { invite, .. } = desk.host.status() else {
        panic!("waiting")
    };
    let mut invite = Invite::parse(&invite).unwrap();
    assert!(invite.relay == Some(link.clone()));
    invite.addresses.clear();
    // The phone has the relay from now on.
    assert!(joins(&desk, &phone(&ca, invite, None, 20)) == Some(link));
    assert!(desk.adopted.lock().unwrap().is_none());
    desk.service.stop();
    drop(desk.dir);
}

/// Nine characters say nothing about a relay, so both apps try the one they
/// both know. Without one of the user's own, the devices keep it: they met
/// nowhere else.
#[test]
fn a_typed_code_meets_at_the_relay_both_apps_know() {
    let runtime = Runtime::new().unwrap();
    let (_server, link, ca) = relay(&runtime);
    let desk = desk(&ca, None, Some(link.clone()));
    let PairingStatus::Waiting { code, .. } = desk.host.status() else {
        panic!("waiting")
    };
    let invite = Invite::parse(&code).unwrap();
    assert!(joins(&desk, &phone(&ca, invite, Some(link.clone()), 20)) == Some(link.clone()));
    assert!(*desk.adopted.lock().unwrap() == Some(link));
    desk.service.stop();
}

#[test]
fn nobody_at_the_relay_and_no_relay_are_told_apart() {
    let runtime = Runtime::new().unwrap();
    let (server, link, ca) = relay(&runtime);
    let invite = || Invite::parse(&pkm_pairing::Code::random().shown()).unwrap();
    let state = |problem| match problem {
        JoinProblem::NotFound { relay, .. } => relay.unwrap().state,
        other => panic!("{other:?}"),
    };
    let nobody = phone(&ca, invite(), Some(link.clone()), 5)
        .run()
        .err()
        .unwrap();
    assert_eq!(state(nobody), "connected");
    drop(server);
    let gone = phone(&ca, invite(), Some(link), 5).run().err().unwrap();
    assert_ne!(state(gone), "connected");
}

/// The relay (or the way to it) comes up after the code is on the screen.
#[test]
fn a_relay_that_answers_late_is_used_soon() {
    let runtime = Runtime::new().unwrap();
    let front = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let at = front.local_addr().unwrap();
    let (_server, link, ca) = relay(&runtime);
    let behind = link.host().to_owned();
    // The devices know only this address, which hangs up at first.
    let link = RelayLink::parse(&format!("https://{at}/#token={TOKEN}")).unwrap();
    let up = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let open = Arc::clone(&up);
    thread::spawn(move || {
        for stream in front.incoming().flatten() {
            if !open.load(std::sync::atomic::Ordering::SeqCst) {
                continue;
            }
            let there = std::net::TcpStream::connect(&behind).unwrap();
            for (mut from, mut to) in [
                (stream.try_clone().unwrap(), there.try_clone().unwrap()),
                (there, stream),
            ] {
                thread::spawn(move || {
                    let _ = std::io::copy(&mut from, &mut to);
                    let _ = to.shutdown(std::net::Shutdown::Both);
                });
            }
        }
    });
    let desk = desk_at_once(&ca, Some(link), None);
    thread::sleep(Duration::from_secs(8));
    up.store(true, std::sync::atomic::Ordering::SeqCst);
    let started = Instant::now();
    assert!(connected(&desk.host));
    assert!(
        started.elapsed() < Duration::from_secs(9),
        "{:?}",
        started.elapsed()
    );
    desk.service.stop();
}

/// The new device shows the code, the other one types it: they share only
/// the relay both apps know, and keep it.
#[test]
fn a_member_types_the_code_of_a_new_device_and_meets_it_at_the_relay() {
    let runtime = Runtime::new().unwrap();
    let (_server, link, ca) = relay(&runtime);
    let desk = desk(&ca, None, Some(link.clone()));
    let phone = Joiner::show(ShowOptions {
        listen_host: "127.0.0.1".into(),
        announce: None,
        lifetime: Duration::from_secs(60),
        name: "Phone".into(),
        common_relay: Some(link.clone()),
        tries: desk.dir.path().join("tries-phone"),
        meeting: Some(open_meeting(ca.clone())),
        service: None,
    })
    .unwrap();
    let JoinStatus::Waiting { code, .. } = phone.status() else {
        panic!("waiting")
    };
    let kept = Arc::clone(&desk.adopted);
    // At once: the new device may still be on its way to the relay.
    let host = PairingHost::call(
        Arc::clone(&desk.service),
        CallOptions {
            invite: Invite::parse(&code).unwrap(),
            call: None,
            notebook: "Garden".into(),
            server_key: None,
            relay: RelayChoice::Unset,
            common_relay: Some(link.clone()),
            tries: desk.dir.path().join("tries-desk"),
            meeting: Some(open_meeting(ca)),
            search: Duration::from_secs(20),
            adopt: Some(Box::new(move |link| {
                *kept.lock().unwrap() = Some(link.clone())
            })),
        },
    );
    assert!(joins_at(&host, &phone) == Some(link.clone()));
    assert!(*desk.adopted.lock().unwrap() == Some(link));
    desk.service.stop();
}
