//! Two running devices as `pkm-mcp --mesh` would run them: in one
//! process, logging through a callback, with a status to report.

use std::{
    fs,
    sync::{Arc, Mutex},
};

use pkm_mesh::{RecoveryKit, connect};
use pkm_mesh_native::{
    contacts::Via,
    service::{LanSettings, MeshService},
    state::{DeviceStatus, MeshState},
};
use pkm_vault_fs::Vault;

fn settings(peers: Vec<String>) -> LanSettings {
    LanSettings {
        listen: "127.0.0.1:0".into(),
        peers,
        discover: None,
        announce: None,
        interval: 1,
    }
}

#[test]
fn a_service_syncs_logs_through_its_callback_and_reports_status() {
    let (state_a, state_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (vault_a, vault_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = RecoveryKit::generate().root_key("pass");
    let mut a = MeshState::create_first(state_a.path(), &root, "NAS").unwrap();
    let mut b =
        MeshState::create_joining(state_b.path(), a.device.roster.create_op().clone()).unwrap();
    a.device.approve(b.device.member_key(), "Laptop").unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    let laptop = b.device.member_key();
    fs::write(vault_a.path().join("Plan.md"), "from the NAS\n").unwrap();
    fs::write(vault_b.path().join("Ideas.md"), "from the laptop\n").unwrap();

    let logged = Arc::new(Mutex::new(Vec::<String>::new()));
    let sink = Arc::clone(&logged);
    let a = MeshService::start(
        a,
        Vault::open(vault_a.path()).unwrap(),
        settings(Vec::new()),
        Box::new(move |message| sink.lock().unwrap().push(message.to_owned())),
    )
    .unwrap();
    let b = MeshService::start(
        b,
        Vault::open(vault_b.path()).unwrap(),
        settings(vec![a.listening().to_string()]),
        Box::new(|_| {}),
    )
    .unwrap();
    b.run(Some(1));
    // A writes what it received after its side of the session.
    let started = std::time::Instant::now();
    while fs::read(vault_a.path().join("Ideas.md")).is_err() && started.elapsed().as_secs() < 10 {
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    assert_eq!(
        fs::read(vault_b.path().join("Plan.md")).unwrap(),
        b"from the NAS\n"
    );
    assert_eq!(
        fs::read(vault_a.path().join("Ideas.md")).unwrap(),
        b"from the laptop\n"
    );

    // A never ran a round of its own, but it accepted the session and
    // logged it through the callback (just after releasing its state).
    let started = std::time::Instant::now();
    let synced = || {
        logged
            .lock()
            .unwrap()
            .iter()
            .any(|line| line.starts_with("synced with "))
    };
    while !synced() && started.elapsed().as_secs() < 10 {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(synced(), "{:?}", logged.lock().unwrap());
    // The session logs before it ends, and the cached status is refreshed
    // when it ends: wait for the snapshot to show the contact too.
    let has_contact = || {
        a.status()
            .devices
            .iter()
            .any(|d| d.key == laptop && d.contact.is_some())
    };
    while !has_contact() && started.elapsed().as_secs() < 10 {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let status = a.status();
    assert!(status.last_round.is_none());
    let seen = status.devices.iter().find(|d| d.key == laptop).unwrap();
    assert_eq!(seen.status, DeviceStatus::Member);
    assert_eq!(seen.contact.as_ref().unwrap().via, Via::Lan);
    let status = b.status();
    assert!(status.last_round.as_ref().unwrap().result.is_ok());
    assert_eq!(status.device, laptop);
    assert!(
        status
            .recent_writes
            .iter()
            .any(|(_, path)| path == "Plan.md"),
        "{:?}",
        status.recent_writes
    );
    assert!(status.last_write_at().is_some());
    assert_eq!(status.recent_conflict_copies().count(), 0);

    // The status is a snapshot: reading it while a session holds the
    // state returns at once.
    let _busy = a.quiet();
    let started = std::time::Instant::now();
    let status = a.status();
    assert!(started.elapsed().as_millis() < 100);
    assert!(
        status
            .recent_writes
            .iter()
            .any(|(_, path)| path == "Ideas.md")
    );
}

#[test]
fn a_stopped_service_closes_its_port_and_releases_the_device() {
    let (state, vault) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = RecoveryKit::generate().root_key("pass");
    let first = MeshState::create_first(state.path(), &root, "Desktop").unwrap();
    let mut lan = settings(Vec::new());
    // A long pause: stop must not wait for it.
    lan.interval = 3600;
    let service = Arc::new(
        MeshService::start(
            first,
            Vault::open(vault.path()).unwrap(),
            lan,
            Box::new(|_| {}),
        )
        .unwrap(),
    );
    service.spawn();
    let address = service.listening();
    // Another opener is refused while the service owns the device.
    assert!(MeshState::open(state.path()).is_err());
    std::thread::sleep(std::time::Duration::from_millis(200));
    let started = std::time::Instant::now();
    service.stop();
    assert!(started.elapsed().as_secs() < 5, "{:?}", started.elapsed());
    assert!(service.status().next_round_at.is_none());
    assert!(
        std::net::TcpStream::connect_timeout(&address, std::time::Duration::from_millis(500))
            .is_err()
    );
    assert_eq!(Arc::strong_count(&service), 1);
    drop(service);
    MeshState::open(state.path()).unwrap();
}

#[test]
fn round_soon_ends_the_pause_between_rounds() {
    let (state, vault) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = RecoveryKit::generate().root_key("pass");
    let first = MeshState::create_first(state.path(), &root, "Desktop").unwrap();
    let mut lan = settings(Vec::new());
    lan.interval = 3600;
    let service = MeshService::start(
        first,
        Vault::open(vault.path()).unwrap(),
        lan,
        Box::new(|_| {}),
    )
    .unwrap();
    service.spawn();
    // The first round runs at once and takes in nothing.
    let started = std::time::Instant::now();
    while service.status().next_round_at.is_none() && started.elapsed().as_secs() < 5 {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let first_round = service.status().last_round.unwrap().at;
    fs::write(vault.path().join("New.md"), "written between rounds\n").unwrap();
    // Without the request the next round is an hour away.
    std::thread::sleep(std::time::Duration::from_millis(1100));
    service.round_soon();
    let started = std::time::Instant::now();
    let taken = || {
        service
            .status()
            .last_round
            .is_some_and(|round| round.at > first_round && round.result == Ok((1, 0, 0)))
    };
    while !taken() && started.elapsed().as_secs() < 5 {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(taken(), "{:?}", service.status().last_round);
    service.stop();
}
