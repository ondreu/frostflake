//! Two running devices that belong to one user: what the app keeps for them
//! alone, and one device's question about the versions another one keeps.

use std::{
    fs,
    sync::{Arc, Mutex},
    thread::sleep,
    time::{Duration, Instant},
};

use pkm_mesh::{
    RecoveryKit, connect,
    private::Records,
    session::{Conn, NoSave, run},
};
use pkm_mesh_native::{
    noise::NoiseConn,
    service::{AskError, LanSettings, MeshService},
    state::MeshState,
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

struct Side {
    service: Arc<MeshService>,
    vault: tempfile::TempDir,
    state: tempfile::TempDir,
    versions: tempfile::TempDir,
    log: Arc<Mutex<Vec<String>>>,
    fingerprint: String,
}

impl Side {
    fn new(state: MeshState, folder: tempfile::TempDir, peers: Vec<String>) -> Self {
        let (vault, versions) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let mut opened = Vault::open(vault.path()).unwrap();
        opened.set_snapshot_root(versions.path()).unwrap();
        let log = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&log);
        let fingerprint = state.device.member_key().hex()[..16].to_owned();
        let service = MeshService::start(
            state,
            opened,
            settings(peers),
            Box::new(move |line| sink.lock().unwrap().push(line.to_owned())),
        )
        .unwrap();
        Self {
            service,
            vault,
            state: folder,
            versions,
            log,
            fingerprint,
        }
    }

    /// Everything on this device's disk that the mesh writes, and its log.
    fn holds(&self, text: &str) -> bool {
        let mut folders = vec![
            self.vault.path().to_path_buf(),
            self.state.path().to_path_buf(),
        ];
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(folder).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    folders.push(path);
                } else if fs::read(&path)
                    .unwrap_or_default()
                    .windows(text.len())
                    .any(|part| part == text.as_bytes())
                {
                    return true;
                }
            }
        }
        self.log.lock().unwrap().join("\n").contains(text)
    }
}

/// The phone dials the desk; both keep versions.
fn devices() -> (Side, Side) {
    let (at_a, at_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = RecoveryKit::generate().root_key("pass");
    let mut a = MeshState::create_first(at_a.path(), &root, "Desk").unwrap();
    let create = a.device.roster.create_op().clone();
    let mut b = MeshState::create_joining(at_b.path(), create).unwrap();
    a.device.approve(b.device.member_key(), "Phone").unwrap();
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    let desk = Side::new(a, at_a, Vec::new());
    let peers = vec![desk.service.listening().to_string()];
    let phone = Side::new(b, at_b, peers);
    (desk, phone)
}

fn records(name: &str, text: &str) -> Records {
    Records::from([(name.to_owned(), text.as_bytes().to_vec().into())])
}

fn eventually(what: &str, mut done: impl FnMut() -> bool) {
    let begun = Instant::now();
    while !done() {
        assert!(begun.elapsed() < Duration::from_secs(20), "{what}");
        sleep(Duration::from_millis(20));
    }
}

fn received(side: &Side) -> Vec<(String, String)> {
    let taken = side.service.take_private().records;
    let each = taken.into_values().flatten();
    each.map(|(name, bytes)| (name, String::from_utf8(bytes.to_vec()).unwrap()))
        .collect()
}

const KEY: &str = "fake-key-of-the-desk";

#[test]
fn own_devices_share_and_the_vault_and_the_records_never_hold_it() {
    let (desk, phone) = devices();
    let own = |side: &Side| vec![side.fingerprint.clone()];
    desk.service
        .set_private(&own(&phone), records("ai:main", KEY));

    // The phone has not said that the desk is its user's own.
    phone.service.run(Some(1));
    eventually("what the phone says", || {
        !desk.service.take_private().says.is_empty()
    });
    assert_eq!(
        desk.service.take_private().says.values().next(),
        Some(&false)
    );
    assert!(received(&phone).is_empty());

    phone.service.set_private(&own(&desk), Records::new());
    phone.service.run(Some(1));
    let mut got = Vec::new();
    eventually("the desk's setup", || {
        got.extend(received(&phone));
        !got.is_empty()
    });
    assert_eq!(got, [("ai:main".to_owned(), KEY.to_owned())]);
    for side in [&desk, &phone] {
        assert!(!side.holds(KEY), "only in memory");
    }

    // The desk's user took it back.
    desk.service
        .set_private(&[], records("ai:main", "another-fake-key"));
    phone.service.run(Some(1));
    eventually("the desk's no", || {
        phone.service.take_private().says.values().next() == Some(&false)
    });
    assert!(received(&phone).is_empty());
}

#[test]
fn a_removed_device_gets_neither_records_nor_versions() {
    let (desk, phone) = devices();
    fs::write(desk.vault.path().join("Plan.md"), "one\n").unwrap();
    phone.service.run(Some(1));
    desk.service.set_private(
        std::slice::from_ref(&phone.fingerprint),
        records("ai:main", KEY),
    );
    phone
        .service
        .set_private(std::slice::from_ref(&desk.fingerprint), Records::new());
    let answered = phone.service.device_versions(&desk.fingerprint, "Plan.md");
    assert!(answered.is_ok(), "{answered:?}");
    // The phone has not heard of it: it still thinks it may ask.
    desk.service
        .remove_devices(std::slice::from_ref(&phone.fingerprint))
        .unwrap();
    let refused = phone.service.device_versions(&desk.fingerprint, "Plan.md");
    assert!(refused.is_err(), "{refused:?}");
    phone.service.run(Some(1));
    sleep(Duration::from_millis(300));
    assert!(received(&phone).is_empty());
}

#[test]
fn a_device_lists_and_gives_the_versions_only_it_keeps() {
    let (desk, phone) = devices();
    fs::write(desk.vault.path().join("Plan.md"), "first on the desk\n").unwrap();
    let vault = {
        let mut vault = Vault::open(desk.vault.path()).unwrap();
        vault.set_snapshot_root(desk.versions.path()).unwrap();
        vault
    };
    vault.snapshot_external_change("Plan.md", b"kept only on the desk\n", false);
    vault.snapshot_external_change(".frostflake/connections/main.json", b"where", false);
    vault.snapshot_external_change("notes.tmp", b"does not sync", false);
    let ask = |path: &str| phone.service.device_versions(&desk.fingerprint, path);

    let rows = ask("Plan.md").unwrap();
    assert_eq!(rows.len(), 1);
    let read = |revision: &str| {
        phone
            .service
            .device_version(&desk.fingerprint, "Plan.md", revision)
    };
    assert_eq!(
        read(&rows[0].revision).unwrap().unwrap(),
        b"kept only on the desk\n"
    );
    assert_eq!(read(&"0".repeat(64)), Ok(None));
    // Asking copied nothing.
    assert!(!phone.holds("kept only on the desk"));
    for apart in [".frostflake/connections/main.json", "notes.tmp", "../x", ""] {
        assert_eq!(ask(apart), Ok(Vec::new()), "{apart}");
    }

    let nobody = phone.service.device_versions("0000000000000000", "Plan.md");
    assert_eq!(nobody, Err(AskError::NotAMember));
    desk.service.stop();
    assert_eq!(ask("Plan.md"), Err(AskError::NotReached));
}

/// The user says "not mine" while the desk's records are on their way: what
/// has not left yet stays.
#[test]
fn not_mine_ends_what_is_under_way() {
    let (at_a, at_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = RecoveryKit::generate().root_key("pass");
    let mut a = MeshState::create_first(at_a.path(), &root, "Desk").unwrap();
    let mut phone =
        MeshState::create_joining(at_b.path(), a.device.roster.create_op().clone()).unwrap();
    let key = phone.device.member_key();
    a.device.approve(key, "Phone").unwrap();
    connect(&mut a.device, &mut phone.device, None).unwrap();
    a.flush().unwrap();
    let desk = Side::new(a, at_a, Vec::new());
    let count = 60;
    let many = (0..count)
        .map(|n| (format!("chat:{n}"), vec![b'x'; 1024 * 1024].into()))
        .collect();
    desk.service
        .set_private(&[key.hex()[..16].to_owned()], many);

    // The phone, by hand: it reads one message and then waits.
    let stream = std::net::TcpStream::connect(desk.service.listening()).unwrap();
    let mut conn = NoiseConn::handshake(stream, true).unwrap();
    run(&mut phone.device, &mut NoSave, &mut conn, true).unwrap();
    conn.send(&[6, 1]).unwrap();
    assert_eq!(conn.recv().unwrap(), [6, 1]);
    conn.send(&[&[6][..], &[0; 8]].concat()).unwrap();
    conn.recv().unwrap();
    // Nothing of its own; now the desk sends.
    conn.send(&[6]).unwrap();
    assert!(conn.recv().unwrap().len() > 1024 * 1024);
    desk.service.set_private(&[], Records::new());
    let mut more = 0;
    while conn.recv().is_ok_and(|message| message.len() > 1) {
        more += 1;
    }
    assert!(more < count - 1, "all of it went out");
}
