//! Setting up serverless sync from an app, over two synthetic vaults.

use std::{
    fs,
    net::{SocketAddr, TcpStream, UdpSocket},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

use pkm_mesh_native::{
    config::MeshConfig,
    service::{LanSettings, MeshService},
    setup::{
        JoinError, KitDraft, PairingHost, PairingStatus, find_pairing, find_pairing_at, join_group,
        join_group_with_server_key, suggested_device_name,
    },
    state::MeshState,
};
use pkm_vault_fs::Vault;
use tempfile::TempDir;

const NOTE: &str = "# Shared\n\nA note from the member.\n";

fn wait_until(mut check: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if check() {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    panic!("the condition did not become true in time");
}

fn free_udp_port() -> u16 {
    let socket = UdpSocket::bind(("127.0.0.1", 0)).unwrap();
    socket.local_addr().unwrap().port()
}

struct Member {
    _root: TempDir,
    state_dir: PathBuf,
    vault_dir: PathBuf,
    service: Arc<MeshService>,
    host: Arc<PairingHost>,
    kit: KitDraft,
    logs: Arc<Mutex<Vec<String>>>,
    server_key: [u8; 32],
    address: SocketAddr,
    code: String,
    baseline: usize,
}

impl Member {
    fn new(lifetime: Duration) -> Self {
        Self::new_with_wait(lifetime, Duration::from_secs(4))
    }

    fn new_with_wait(lifetime: Duration, find_wait: Duration) -> Self {
        let root = TempDir::new().unwrap();
        let vault_dir = root.path().join("vault");
        let state_dir = root.path().join("state");
        fs::create_dir_all(&vault_dir).unwrap();
        fs::write(vault_dir.join("Note.md"), NOTE).unwrap();
        let kit = KitDraft::new();
        let state = kit.create_group(&state_dir, "Member").unwrap();
        let vault = Vault::open(&vault_dir).unwrap();
        let logs = Arc::new(Mutex::new(Vec::new()));
        let captured = Arc::clone(&logs);
        let service = MeshService::start(
            state,
            vault,
            LanSettings {
                listen: "127.0.0.1:0".into(),
                peers: Vec::new(),
                discover: None,
                announce: None,
                interval: 30,
            },
            Box::new(move |line| captured.lock().unwrap().push(line.to_owned())),
        )
        .unwrap();
        let port = free_udp_port();
        let baseline = Arc::strong_count(&service);
        let server_key = [9u8; 32];
        let host = PairingHost::open(
            Arc::clone(&service),
            "127.0.0.1",
            Some(SocketAddr::from(([127, 0, 0, 1], port))),
            lifetime,
            Some(server_key),
        )
        .unwrap();
        let addresses = find_pairing(port, find_wait).unwrap();
        let address = addresses
            .into_iter()
            .next()
            .expect("the member's beacon is found");
        let code = match host.status() {
            PairingStatus::Waiting { code, .. } => code,
            other => panic!("expected a waiting host, got {other:?}"),
        };
        Self {
            _root: root,
            state_dir,
            vault_dir,
            service,
            host,
            kit,
            logs,
            server_key,
            address,
            code,
            baseline,
        }
    }

    fn stop(self) {
        self.host.cancel();
        drop(self.host);
        self.service.stop();
    }
}

fn join_in_thread(
    state_dir: PathBuf,
    vault_dir: PathBuf,
    address: SocketAddr,
    code: String,
    name: &'static str,
) -> thread::JoinHandle<Result<MeshState, JoinError>> {
    thread::spawn(move || {
        let vault = Vault::open(vault_dir).unwrap();
        join_group(&state_dir, &vault, &address.to_string(), &code, name)
    })
}

fn error(result: Result<MeshState, JoinError>) -> JoinError {
    match result {
        Ok(_) => panic!("expected an error, got a device"),
        Err(error) => error,
    }
}

#[test]
fn the_recovery_kit_is_shown_challenged_and_saved_privately() {
    let draft = KitDraft::new();
    assert_eq!(draft.words().len(), 24);
    let positions = draft.challenge();
    assert_eq!(positions.len(), 3);
    assert!(positions[0] < positions[1] && positions[1] < positions[2]);
    let words = draft.words();
    let answers: Vec<String> = positions
        .iter()
        .map(|position| format!("  {} ", words[*position].to_uppercase()))
        .collect();
    assert!(draft.confirms(&answers));
    let mut wrong = answers.clone();
    wrong[0] = "not-a-recovery-word".into();
    assert!(!draft.confirms(&wrong));

    let root = TempDir::new().unwrap();
    let file = root.path().join("recovery.txt");
    draft.save(&file).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        assert_eq!(fs::metadata(&file).unwrap().mode() & 0o777, 0o600);
    }
    let text = fs::read_to_string(&file).unwrap();
    assert!(text.contains("recovery kit"));
    assert!(text.contains(&words.join(" ")));
    assert!(draft.save(&file).is_err());

    let state_dir = root.path().join("state");
    let state = draft.create_group(&state_dir, "Member").unwrap();
    drop(state);
    assert!(MeshState::exists(&state_dir));
}

#[test]
fn a_new_device_pairs_and_receives_the_vault() {
    let member = Member::new(Duration::from_secs(30));
    let root = TempDir::new().unwrap();
    let new_state = root.path().join("state");
    let new_vault = root.path().join("vault");
    fs::create_dir_all(&new_vault).unwrap();
    let joiner = join_in_thread(
        new_state.clone(),
        new_vault.clone(),
        member.address,
        member.code.clone(),
        "Laptop",
    );
    wait_until(|| matches!(member.host.status(), PairingStatus::Approve { .. }));
    member.host.answer(true);
    let state = joiner.join().unwrap().unwrap();
    wait_until(|| matches!(member.host.status(), PairingStatus::Added { .. }));
    let devices = member.service.status().devices;
    assert!(devices.iter().any(|device| device.name == "Laptop"));
    let received = Vault::open(&new_vault)
        .unwrap()
        .read_note("Note.md")
        .unwrap();
    assert_eq!(received.source(), NOTE);
    drop(state);
    member.stop();
}

#[test]
fn a_native_join_receives_the_server_content_key() {
    let member = Member::new(Duration::from_secs(30));
    let root = TempDir::new().unwrap();
    let new_state = root.path().join("state");
    let new_vault = root.path().join("vault");
    fs::create_dir_all(&new_vault).unwrap();
    let address = member.address;
    let code = member.code.clone();
    let joiner = thread::spawn(move || {
        let vault = Vault::open(new_vault).unwrap();
        join_group_with_server_key(&new_state, &vault, &address.to_string(), &code, "Laptop")
    });
    wait_until(|| matches!(member.host.status(), PairingStatus::Approve { .. }));
    member.host.answer(true);
    let (state, key) = joiner.join().unwrap().unwrap();
    assert_eq!(key, Some(member.server_key));
    drop(state);
    member.stop();
}

/// Regression: a phone hears no broadcasts, so it never saw a waiting
/// device. Its own call is answered to the port it called from. The member
/// calls out into a network of its own here, so only the answer can arrive.
#[test]
fn a_device_that_hears_no_broadcast_finds_the_member_by_calling() {
    let member = Member::new(Duration::from_secs(60));
    let port = free_udp_port();
    let host = PairingHost::open(
        Arc::clone(&member.service),
        "127.0.0.1",
        Some(SocketAddr::from(([127, 255, 255, 255], port))),
        Duration::from_secs(60),
        None,
    )
    .unwrap();
    let PairingStatus::Waiting { addresses, .. } = host.status() else {
        panic!("the host is waiting");
    };
    let calling = UdpSocket::bind(("127.0.0.1", 0)).unwrap();
    calling.set_broadcast(true).unwrap();
    calling
        .set_read_timeout(Some(Duration::from_millis(200)))
        .unwrap();
    let mut buffer = [0u8; 64];
    let mut answered = None;
    wait_until(|| {
        calling
            .send_to(b"pkm-seek\x01", ("127.255.255.255", port))
            .unwrap();
        answered = calling
            .recv_from(&mut buffer)
            .ok()
            .and_then(|(length, _)| pkm_mesh_native::setup::decode_beacon(&buffer[..length], 0));
        answered.is_some()
    });
    assert!(addresses[0].ends_with(&format!(":{}", answered.unwrap())));
    let to = SocketAddr::from(([127, 255, 255, 255], port));
    let found = find_pairing_at(to, Duration::from_secs(2)).unwrap();
    assert!(found.iter().any(|at| at.port() == answered.unwrap()));
    host.cancel();
    drop(host);
    member.stop();
}

#[test]
fn a_wrong_code_uses_the_window_up_and_creates_nothing() {
    let member = Member::new(Duration::from_secs(30));
    let root = TempDir::new().unwrap();
    let new_state = root.path().join("state");
    let new_vault = root.path().join("vault");
    fs::create_dir_all(&new_vault).unwrap();
    let vault = Vault::open(&new_vault).unwrap();
    let error = error(join_group(
        &new_state,
        &vault,
        &member.address.to_string(),
        "000000",
        "Laptop",
    ));
    assert!(matches!(error, JoinError::WrongCode), "{error}");
    let key_hex: String = member
        .server_key
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    assert!(!error.to_string().contains(&key_hex));
    assert!(!format!("{error:?}").contains(&key_hex));
    assert!(!format!("{:?}", member.host.status()).contains(&key_hex));
    assert!(
        !member
            .logs
            .lock()
            .unwrap()
            .iter()
            .any(|line| line.contains(&key_hex))
    );
    wait_until(|| matches!(member.host.status(), PairingStatus::Failed { .. }));
    assert!(!MeshState::exists(&new_state));
    assert!(
        TcpStream::connect_timeout(&member.address, Duration::from_millis(200)).is_err(),
        "the pairing listener is closed after the one attempt"
    );
    member.stop();
}

#[test]
fn declining_leaves_the_new_device_out() {
    let member = Member::new(Duration::from_secs(30));
    let root = TempDir::new().unwrap();
    let new_state = root.path().join("state");
    let new_vault = root.path().join("vault");
    fs::create_dir_all(&new_vault).unwrap();
    let joiner = join_in_thread(
        new_state.clone(),
        new_vault,
        member.address,
        member.code.clone(),
        "Laptop",
    );
    wait_until(|| matches!(member.host.status(), PairingStatus::Approve { .. }));
    member.host.answer(false);
    let error = error(joiner.join().unwrap());
    assert!(matches!(error, JoinError::Declined), "{error}");
    wait_until(|| matches!(member.host.status(), PairingStatus::Failed { .. }));
    assert!(!MeshState::exists(&new_state));
    member.stop();
}

#[test]
fn cancelling_closes_the_listener_and_releases_the_host() {
    let member = Member::new(Duration::from_secs(30));
    let address = member.address;
    let started = Instant::now();
    member.host.cancel();
    assert!(started.elapsed() < Duration::from_secs(2));
    assert_eq!(member.host.status(), PairingStatus::Ended);
    drop(member.host);
    assert_eq!(Arc::strong_count(&member.service), member.baseline);
    assert!(TcpStream::connect_timeout(&address, Duration::from_millis(200)).is_err());
    member.service.stop();
}

#[test]
fn the_pairing_window_expires() {
    let member = Member::new_with_wait(Duration::from_secs(1), Duration::from_millis(700));
    thread::sleep(Duration::from_millis(2_200));
    assert_eq!(member.host.status(), PairingStatus::Ended);
    member.stop();
}

#[test]
fn an_existing_device_is_refused_before_connecting() {
    let member = Member::new(Duration::from_secs(30));
    let root = TempDir::new().unwrap();
    let existing = root.path().join("state");
    let draft = KitDraft::new();
    let state = draft.create_group(&existing, "Existing").unwrap();
    drop(state);
    let vault_dir = root.path().join("vault");
    fs::create_dir_all(&vault_dir).unwrap();
    let vault = Vault::open(&vault_dir).unwrap();
    let error = error(join_group(
        &existing,
        &vault,
        &member.address.to_string(),
        &member.code,
        "New",
    ));
    assert!(matches!(error, JoinError::Exists), "{error}");
    thread::sleep(Duration::from_millis(250));
    assert!(matches!(
        member.host.status(),
        PairingStatus::Waiting { .. }
    ));
    member.stop();
}

#[test]
fn pairing_does_not_put_secrets_in_status_errors_logs_or_settings() {
    let member = Member::new(Duration::from_secs(30));
    let root = TempDir::new().unwrap();
    let kit_file = root.path().join("recovery.txt");
    member.kit.save(&kit_file).unwrap();
    let new_state = root.path().join("state");
    let new_vault = root.path().join("vault");
    fs::create_dir_all(&new_vault).unwrap();
    let vault = Vault::open(&new_vault).unwrap();
    let error = error(join_group(
        &new_state,
        &vault,
        &member.address.to_string(),
        "000000",
        "Laptop",
    ));
    let error_text = error.to_string();
    wait_until(|| matches!(member.host.status(), PairingStatus::Failed { .. }));

    let statuses = [
        serde_json::to_string(&member.host.status()).unwrap(),
        serde_json::to_string(&PairingStatus::Approve {
            name: "Laptop".into(),
            fingerprint: "0123456789abcdef".into(),
        })
        .unwrap(),
    ];
    let logs = member.logs.lock().unwrap().join("\n");
    let secret = fs::read(member.state_dir.join("device.key")).unwrap();
    let secret_hex: String = secret.iter().map(|byte| format!("{byte:02x}")).collect();
    let words = member.kit.words();
    let phrase = words.join(" ");

    for text in statuses
        .iter()
        .chain(std::iter::once(&error_text))
        .chain([&logs])
    {
        assert!(
            !text.contains(&phrase),
            "the recovery phrase leaked: {text}"
        );
        assert!(
            !text.contains(&secret_hex),
            "the device secret leaked: {text}"
        );
        assert!(
            !has_full_hex(text),
            "a full key leaked in status or an error: {text}"
        );
    }
    assert!(
        !logs.contains(&member.code),
        "the pairing code leaked into the log: {logs}"
    );
    assert!(
        !error_text.contains(&member.code),
        "the pairing code leaked into an error: {error_text}"
    );

    let files = [
        member.vault_dir.clone(),
        member.state_dir.clone(),
        new_vault.clone(),
        new_state.clone(),
    ];
    for folder in files {
        scan_files(&folder, &kit_file, &[&phrase, &secret_hex], &member.code);
    }
    member.stop();
}

fn has_full_hex(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut start = 0;
    while start < bytes.len() {
        if bytes[start].is_ascii_hexdigit() {
            let mut end = start;
            while end < bytes.len() && bytes[end].is_ascii_hexdigit() {
                end += 1;
            }
            if end - start == 64 {
                return true;
            }
            start = end;
        } else {
            start += 1;
        }
    }
    false
}

fn scan_files(folder: &Path, kit_file: &Path, needles: &[&str], code: &str) {
    if folder == kit_file || !folder.exists() {
        return;
    }
    if folder.is_file() {
        if folder.file_name().and_then(|name| name.to_str()) == Some("device.key") {
            return;
        }
        let text = String::from_utf8_lossy(&fs::read(folder).unwrap()).into_owned();
        for needle in needles {
            assert!(
                !text.contains(needle),
                "{} leaked into {}",
                needle,
                folder.display()
            );
        }
        assert!(
            !text.contains(code),
            "the pairing code leaked into {}",
            folder.display()
        );
        return;
    }
    for entry in fs::read_dir(folder).unwrap() {
        scan_files(&entry.unwrap().path(), kit_file, needles, code);
    }
}

#[test]
fn the_app_settings_round_trip_with_a_private_file_and_relative_state() {
    let root = TempDir::new().unwrap();
    let file = root.path().join("config").join("mesh.json");
    let config = MeshConfig::for_app();
    config.save(&file).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        assert_eq!(fs::metadata(&file).unwrap().mode() & 0o777, 0o600);
        assert_eq!(
            fs::metadata(file.parent().unwrap()).unwrap().mode() & 0o777,
            0o700
        );
    }
    let raw = fs::read_to_string(&file).unwrap();
    assert!(raw.contains("\"state\":\"mesh\""), "{raw}");
    assert!(!raw.contains("peers"));
    let loaded = MeshConfig::load(&file).unwrap();
    assert_eq!(loaded.state, file.parent().unwrap().join("mesh"));
    assert_eq!(loaded.listen, "0.0.0.0:0");
    assert_eq!(loaded.discover, Some(7421));
    assert_eq!(loaded.interval, 30);
    assert!(loaded.peers.is_empty());
    loaded.save(&file).unwrap();
    assert!(
        fs::read_to_string(&file)
            .unwrap()
            .contains("\"state\":\"mesh\"")
    );
}

#[test]
fn a_device_name_is_short_and_safe_to_show() {
    let name = suggested_device_name();
    assert!(!name.is_empty());
    assert!(name.len() <= pkm_mesh::pairing::MAX_NAME);
    assert!(!name.chars().any(char::is_control));
}
