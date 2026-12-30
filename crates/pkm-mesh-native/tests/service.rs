//! Two running devices as `pkm-mcp --mesh` would run them: in one
//! process, logging through a callback, with a status to report.

use std::{
    fs,
    net::SocketAddr,
    sync::{Arc, Barrier, Mutex},
    thread,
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

/// Both devices hear each other and then dial at the same moment. Neither
/// side may stall: a session that waits for the peer's first message must
/// still be served while both devices hold their own state.
#[test]
fn simultaneous_rounds_after_discovery_sync_both_ways() {
    let (state_a, state_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (vault_a, vault_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = RecoveryKit::generate().root_key("pass");
    let mut a = MeshState::create_first(state_a.path(), &root, "A").unwrap();
    let mut b =
        MeshState::create_joining(state_b.path(), a.device.roster.create_op().clone()).unwrap();
    a.device.approve(b.device.member_key(), "B").unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    fs::write(vault_a.path().join("Plan.md"), "from a\n").unwrap();

    let port = (41_000 + std::process::id() % 19_000) as u16;
    let mut lan = settings(Vec::new());
    lan.discover = Some(port);
    lan.announce = Some(SocketAddr::from(([127, 255, 255, 255], port)));
    let a_log = Arc::new(Mutex::new(Vec::<String>::new()));
    let b_log = Arc::new(Mutex::new(Vec::<String>::new()));
    let (log_a, log_b) = (Arc::clone(&a_log), Arc::clone(&b_log));
    let a = MeshService::start(
        a,
        Vault::open(vault_a.path()).unwrap(),
        lan.clone(),
        Box::new(move |message| log_a.lock().unwrap().push(message.to_owned())),
    )
    .unwrap();
    let b = MeshService::start(
        b,
        Vault::open(vault_b.path()).unwrap(),
        lan,
        Box::new(move |message| log_b.lock().unwrap().push(message.to_owned())),
    )
    .unwrap();

    // An announce goes out with each round; one round from each device is
    // enough for both to hear and remember the other's listening port.
    a.round();
    b.round();
    for log in [&a_log, &b_log] {
        let started = std::time::Instant::now();
        while !log
            .lock()
            .unwrap()
            .iter()
            .any(|line| line.starts_with("discovered "))
            && started.elapsed().as_secs() < 10
        {
            thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(
            log.lock()
                .unwrap()
                .iter()
                .any(|line| line.starts_with("discovered ")),
            "{:?}",
            log.lock().unwrap()
        );
    }

    let gate = Arc::new(Barrier::new(2));
    // A session that waits a full read timeout for its peer is a stall,
    // even if a later round eventually copies the file. Rounds continue
    // every interval, so convergence may happen on the next one.
    let mut synced = false;
    for round in 0..4 {
        let (left, right) = (Arc::clone(&a), Arc::clone(&b));
        let (first_gate, second_gate) = (Arc::clone(&gate), Arc::clone(&gate));
        let first = thread::spawn(move || {
            first_gate.wait();
            left.round();
        });
        let second = thread::spawn(move || {
            second_gate.wait();
            right.round();
        });
        let started = std::time::Instant::now();
        first.join().unwrap();
        second.join().unwrap();
        assert!(
            started.elapsed().as_secs() < 10,
            "round {round} stalled for {:?}: A {:?}, B {:?}",
            started.elapsed(),
            a_log.lock().unwrap(),
            b_log.lock().unwrap()
        );
        synced = fs::read(vault_b.path().join("Plan.md")).is_ok();
        if synced {
            break;
        }
    }
    assert!(
        synced,
        "A {:?}, B {:?}",
        a_log.lock().unwrap(),
        b_log.lock().unwrap()
    );
    a.stop();
    b.stop();
}

/// Removing from the app: by fingerprint, all or nothing, saved at once,
/// and the removed device hears of it, gets nothing new and says so.
#[test]
fn a_running_service_removes_a_device_by_its_fingerprint() {
    use pkm_mesh_native::{map::device_map, service::RemoveError};
    let (state_a, state_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (vault_a, vault_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = RecoveryKit::generate().root_key("");
    let mut a = MeshState::create_first(state_a.path(), &root, "Desktop").unwrap();
    let mut b =
        MeshState::create_joining(state_b.path(), a.device.roster.create_op().clone()).unwrap();
    a.device.approve(b.device.member_key(), "Laptop").unwrap();
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    let print = |key: pkm_mesh::MemberKey| key.hex()[..16].to_owned();
    let (desktop, laptop) = (print(a.device.member_key()), print(b.device.member_key()));
    let start = |state, vault: &tempfile::TempDir, peers| {
        MeshService::start(
            state,
            Vault::open(vault.path()).unwrap(),
            settings(peers),
            Box::new(|_| {}),
        )
        .unwrap()
    };
    let a = start(a, &vault_a, Vec::new());
    let b = start(b, &vault_b, vec![a.listening().to_string()]);
    b.run(Some(1));

    // An unknown fingerprint, this device or an empty list removes nobody.
    let list = |items: &[&str]| {
        items
            .iter()
            .map(|item| (*item).to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(
        a.remove_devices(&list(&[&laptop, "0000000000000000"])),
        Err(RemoveError::Unknown)
    );
    assert_eq!(a.remove_devices(&[]), Err(RemoveError::Unknown));
    assert_eq!(
        a.remove_devices(&list(&[&laptop, &desktop])),
        Err(RemoveError::ThisDevice)
    );
    assert!(
        a.status()
            .devices
            .iter()
            .all(|d| d.status != DeviceStatus::Removed)
    );

    // While a pairing or session holds the device, the app is told to wait.
    let held = a.quiet();
    assert_eq!(a.remove_devices(&list(&[&laptop])), Err(RemoveError::Busy));
    drop(held);

    a.remove_devices(&list(&[&laptop])).unwrap();
    // The status shows it without waiting for a round, and it is on disk.
    let gone = |devices: &[pkm_mesh_native::state::DeviceView]| {
        devices
            .iter()
            .any(|d| d.name == "Laptop" && d.status == DeviceStatus::Removed)
    };
    assert!(gone(&a.status().devices));
    fs::write(vault_a.path().join("After.md"), "after the removal\n").unwrap();
    a.run(Some(1));
    b.run(Some(1));
    assert!(!vault_b.path().join("After.md").exists());
    assert!(device_map(&b.status(), 0, 30).this_removed);
    assert!(!device_map(&a.status(), 0, 30).this_removed);
    assert_eq!(
        b.remove_devices(&list(&[&desktop])),
        Err(RemoveError::NotAMember)
    );
    a.stop();
    drop(a);
    assert!(gone(&MeshState::open(state_a.path()).unwrap().devices()));
    b.stop();
}

#[test]
fn the_answer_to_a_conflict_is_what_the_file_holds_now() {
    // A canvas never merges, so a second version beside the answer would
    // bring the conflict back.
    let (state_a, state_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (folder_a, folder_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (vault_a, vault_b) = (
        Vault::open(folder_a.path()).unwrap(),
        Vault::open(folder_b.path()).unwrap(),
    );
    let root = RecoveryKit::generate().root_key("pass");
    let mut a = MeshState::create_first(state_a.path(), &root, "NAS").unwrap();
    let mut b =
        MeshState::create_joining(state_b.path(), a.device.roster.create_op().clone()).unwrap();
    a.device.approve(b.device.member_key(), "Laptop").unwrap();
    fs::write(folder_a.path().join("Map.canvas"), "{\"nodes\":[1]}").unwrap();
    fs::write(folder_b.path().join("Map.canvas"), "{\"nodes\":[2]}").unwrap();
    a.reconcile(&vault_a).unwrap();
    b.reconcile(&vault_b).unwrap();
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.reconcile(&vault_a).unwrap();
    a.flush().unwrap();

    let a = MeshService::start(a, vault_a, settings(Vec::new()), Box::new(|_| {})).unwrap();
    let pending = a.pending_conflicts();
    assert_eq!(pending.len(), 1);
    let other = pending[0].other.clone();
    fs::write(folder_a.path().join("Map.canvas"), &other).unwrap();
    let keep = pkm_core::merge::ConflictChoice::KeepShown;
    assert_eq!(a.resolve_pending("Map.canvas", keep), Ok(true));
    a.run(Some(1));
    assert!(a.pending_conflicts().is_empty());
    assert_eq!(
        fs::read_to_string(folder_a.path().join("Map.canvas")).unwrap(),
        other
    );
    assert_eq!(a.resolve_pending("Map.canvas", keep), Ok(false));
}

/// The answer may be neither side. Here it is the text both started from,
/// which as an ordinary save would give way to the other side.
#[test]
fn an_answer_in_the_users_own_words_stands() {
    let (state_a, state_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (folder_a, folder_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (vault_a, vault_b) = (
        Vault::open(folder_a.path()).unwrap(),
        Vault::open(folder_b.path()).unwrap(),
    );
    let root = RecoveryKit::generate().root_key("pass");
    let mut a = MeshState::create_first(state_a.path(), &root, "NAS").unwrap();
    let mut b =
        MeshState::create_joining(state_b.path(), a.device.roster.create_op().clone()).unwrap();
    a.device.approve(b.device.member_key(), "Laptop").unwrap();
    let (note_a, note_b) = (
        folder_a.path().join("Plan.md"),
        folder_b.path().join("Plan.md"),
    );
    fs::write(&note_a, "budget: 10\n").unwrap();
    for (mine, theirs) in [
        ("budget: 10\n", "budget: 10\n"),
        ("budget: 12\n", "budget: 15\n"),
    ] {
        fs::write(&note_a, mine).unwrap();
        fs::write(&note_b, theirs).unwrap();
        a.reconcile(&vault_a).unwrap();
        b.reconcile(&vault_b).unwrap();
        connect(&mut a.device, &mut b.device, None).unwrap();
        a.reconcile(&vault_a).unwrap();
        b.reconcile(&vault_b).unwrap();
    }
    a.flush().unwrap();

    let a = MeshService::start(a, vault_a, settings(Vec::new()), Box::new(|_| {})).unwrap();
    assert_eq!(a.pending_conflicts().len(), 1);
    fs::write(&note_a, "budget: 10\n").unwrap();
    let keep = pkm_core::merge::ConflictChoice::KeepShown;
    assert_eq!(a.resolve_pending("Plan.md", keep), Ok(true));
    a.run(Some(1));
    assert!(a.pending_conflicts().is_empty());
    assert_eq!(fs::read_to_string(&note_a).unwrap(), "budget: 10\n");
}
