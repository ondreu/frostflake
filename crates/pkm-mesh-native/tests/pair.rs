//! Adding a device over the local network, with two synthetic vaults.

use std::{
    fs,
    net::{SocketAddr, TcpListener, TcpStream, UdpSocket},
    path::{Path, PathBuf},
    sync::{
        Arc, Barrier, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use pkm_mesh::{DeviceKey, handshake, session::Conn};
use pkm_mesh_native::{
    noise::NoiseConn,
    pair::{
        HostOptions, HostProblem, Invite, InviteError, JoinOptions, JoinProblem, JoinStatus,
        Joiner, PairingHost, PairingStatus,
    },
    service::{LanSettings, MeshService},
    setup::KitDraft,
};
use pkm_pairing::Code;
use pkm_vault_fs::Vault;
use tempfile::TempDir;

const NOTE: &str = "# Shared\n\nA note from the member.\n";
const SERVER_KEY: [u8; 32] = [9; 32];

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
    /// Where new devices call.
    call: SocketAddr,
}

impl Member {
    fn new() -> Self {
        Self::open_for(Duration::from_secs(60))
    }

    fn open_for(lifetime: Duration) -> Self {
        let root = TempDir::new().unwrap();
        let vault_dir = root.path().join("vault");
        let state_dir = root.path().join("state");
        fs::create_dir_all(&vault_dir).unwrap();
        fs::write(vault_dir.join("Note.md"), NOTE).unwrap();
        let kit = KitDraft::new();
        let state = kit.create_group(&state_dir, "Desk").unwrap();
        let logs = Arc::new(Mutex::new(Vec::new()));
        let captured = Arc::clone(&logs);
        let discovery = free_udp_port();
        let service = MeshService::start(
            state,
            Vault::open(&vault_dir).unwrap(),
            LanSettings {
                listen: "127.0.0.1:0".into(),
                peers: Vec::new(),
                discover: Some(discovery),
                announce: Some(([127, 0, 0, 1], discovery).into()),
                interval: 30,
            },
            Box::new(move |line| captured.lock().unwrap().push(line.to_owned())),
        )
        .unwrap();
        let call = ([127, 0, 0, 1], discovery).into();
        let host = PairingHost::open(
            Arc::clone(&service),
            HostOptions {
                listen_host: "127.0.0.1".into(),
                listen_port: 0,
                announce: Some(call),
                lifetime,
                notebook: "Garden".into(),
                server_key: Some(SERVER_KEY),
                relay: None,
                common_relay: None,
                meeting: None,
                adopt: None,
            },
        )
        .unwrap();
        Self {
            _root: root,
            state_dir,
            vault_dir,
            service,
            host,
            kit,
            logs,
            call,
        }
    }

    fn invite(&self) -> Invite {
        match self.host.status() {
            PairingStatus::Waiting { invite, .. } => Invite::parse(&invite).unwrap(),
            other => panic!("not waiting: {other:?}"),
        }
    }

    fn typed(&self) -> Invite {
        match self.host.status() {
            PairingStatus::Waiting { code, .. } => Invite::parse(&code).unwrap(),
            other => panic!("not waiting: {other:?}"),
        }
    }

    fn wrong(&self) -> u8 {
        match self.host.status() {
            PairingStatus::Waiting { wrong, .. } => wrong,
            other => panic!("not waiting: {other:?}"),
        }
    }

    fn members(&self) -> usize {
        self.service.status().devices.len()
    }

    fn stop(self) {
        self.host.cancel();
        self.service.stop();
    }
}

fn joiner(invite: Invite, call: Option<SocketAddr>, seconds: u64) -> Joiner {
    Joiner::new(JoinOptions {
        invite,
        name: "Phone".into(),
        call,
        common_relay: None,
        meeting: None,
        search: Duration::from_secs(seconds),
    })
}

/// The invite with another secret, which the member still recognizes as a
/// call for it.
fn with_wrong_code(invite: &Invite) -> Invite {
    loop {
        let code = Code::random();
        if code.text() != invite.code.text() {
            return Invite {
                code,
                ..invite.clone()
            };
        }
    }
}

fn joins(member: &Member, joiner: &Joiner) {
    let dir = TempDir::new().unwrap();
    let (state_dir, vault_dir) = (dir.path().join("state"), dir.path().join("vault"));
    fs::create_dir_all(&vault_dir).unwrap();
    let vault = Vault::open(&vault_dir).unwrap();
    thread::scope(|scope| {
        let running = scope.spawn(|| joiner.run());
        wait_until(|| matches!(joiner.status(), JoinStatus::Confirm { .. }));
        let JoinStatus::Confirm {
            device,
            notebook,
            fingerprint: shown,
            ..
        } = joiner.status()
        else {
            unreachable!()
        };
        assert_eq!((device.as_str(), notebook.as_str()), ("Desk", "Garden"));
        let PairingStatus::Approve {
            name, fingerprint, ..
        } = member.host.status()
        else {
            panic!("the member asks too");
        };
        assert_eq!((name.as_str(), fingerprint), ("Phone", shown));
        // One side alone is not enough, whoever is first.
        joiner.answer(true);
        thread::sleep(Duration::from_millis(1500));
        assert!(!running.is_finished());
        assert_eq!(member.members(), 1);
        member.host.answer(true);
        let admitted = running
            .join()
            .unwrap()
            .unwrap_or_else(|problem| panic!("{problem:?}"));
        assert_eq!(admitted.server_key, Some(SERVER_KEY));
        assert_eq!(admitted.peer, Some(member.service.listening()));
        let (state, synced) = admitted.settle(&state_dir, &vault).unwrap();
        assert!(synced);
        assert!(state.device.roster.is_member(&state.device.member_key()));
    });
    assert_eq!(fs::read_to_string(vault_dir.join("Note.md")).unwrap(), NOTE);
    wait_until(|| matches!(member.host.status(), PairingStatus::Added { .. }));
    assert_eq!(member.members(), 2);
}

#[test]
fn a_scanned_code_reaches_the_member_by_its_address() {
    let member = Member::new();
    joins(&member, &joiner(member.invite(), None, 10));
    member.stop();
}

/// No address is known; the member's running service already holds the port
/// the call arrives on.
#[test]
fn a_typed_code_finds_the_member_by_calling() {
    let member = Member::new();
    let invite = member.typed();
    assert!(invite.addresses.is_empty());
    joins(&member, &joiner(invite, Some(member.call), 10));
    member.stop();
}

/// Before, the first connection used the window up, whatever it was.
#[test]
fn connections_that_go_nowhere_leave_the_window_open() {
    let member = Member::new();
    let address = member.invite().addresses[0];
    for _ in 0..3 {
        drop(TcpStream::connect(address).unwrap());
    }
    // One that stays and says nothing.
    let _silent = TcpStream::connect(address).unwrap();
    joins(&member, &joiner(member.invite(), None, 10));
    member.stop();
}

#[test]
fn five_wrong_codes_end_the_window_and_one_does_not() {
    let member = Member::new();
    let invite = member.invite();
    for tried in 1..=4 {
        let problem = joiner(with_wrong_code(&invite), None, 10)
            .run()
            .err()
            .unwrap();
        assert_eq!(problem, JoinProblem::WrongCode);
        assert_eq!(member.wrong(), tried);
    }
    joiner(with_wrong_code(&invite), None, 10)
        .run()
        .err()
        .unwrap();
    assert_eq!(
        member.host.status(),
        PairingStatus::Failed {
            problem: HostProblem::TooManyWrong
        }
    );
    // The right code is worth nothing now, and the reason is told.
    let problem = joiner(invite, None, 10).run().err().unwrap();
    assert_eq!(problem, JoinProblem::TooManyWrong);
    assert_eq!(member.members(), 1);
    member.stop();
}

/// Many guesses at once must not get past the count.
#[test]
fn guesses_made_together_are_counted_one_by_one() {
    let member = Member::new();
    let invite = member.invite();
    let address = invite.addresses[0];
    let checked: usize = thread::scope(|scope| {
        let guesses: Vec<_> = (0..8)
            .map(|_| {
                let wrong = with_wrong_code(&invite);
                scope.spawn(move || {
                    let stream = TcpStream::connect(address).unwrap();
                    let mut conn = NoiseConn::handshake(stream, true).ok()?;
                    let key = DeviceKey::generate();
                    match handshake::Joiner::greet(
                        &mut conn,
                        &wrong.code,
                        &key,
                        "Phone",
                        &mut || true,
                    ) {
                        Err(handshake::GreetError::Refused(notice)) => Some(notice),
                        _ => None,
                    }
                })
            })
            .collect();
        guesses
            .into_iter()
            .filter(|_| true)
            .filter_map(|guess| guess.join().unwrap())
            .filter(|notice| *notice == handshake::Notice::WrongCode)
            .count()
    });
    assert_eq!(checked, usize::from(pkm_pairing::MAX_WRONG));
    member.stop();
}

/// Strangers who answer in the member's place test one guess with each proof
/// they are sent. Answering all together must not get them more than five.
#[test]
fn strangers_that_answer_together_get_no_more_than_five_proofs() {
    let together = Arc::new(Barrier::new(8));
    let proofs = Arc::new(AtomicUsize::new(0));
    let mut addresses = Vec::new();
    for _ in 0..8 {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        addresses.push(listener.local_addr().unwrap());
        let (together, proofs) = (Arc::clone(&together), Arc::clone(&proofs));
        thread::spawn(move || {
            let mut first = true;
            while let Ok((stream, _)) = listener.accept() {
                let Ok(mut conn) = NoiseConn::handshake(stream, false) else {
                    continue;
                };
                let (_machine, answer) =
                    pkm_pairing::PakeHost::start(&Code::random().text(), conn.binding());
                if conn.recv().is_err() {
                    continue;
                }
                if std::mem::take(&mut first) {
                    together.wait();
                }
                if conn.send(&answer).is_ok() && conn.recv().is_ok() {
                    proofs.fetch_add(1, Ordering::SeqCst);
                }
            }
        });
    }
    let invite = Invite {
        code: Code::random(),
        addresses,
        relay: None,
        expires_at: None,
    };
    let problem = joiner(invite, None, 20).run().err().unwrap();
    assert_eq!(problem, JoinProblem::WrongCode);
    // Attempts that were under way when the search ended may still arrive.
    thread::sleep(Duration::from_millis(500));
    assert_eq!(proofs.load(Ordering::SeqCst), 5);
}

#[test]
fn an_expired_code_is_told_as_expired() {
    let member = Member::open_for(Duration::from_secs(1));
    let (scanned, typed) = (member.invite(), member.typed());
    thread::sleep(Duration::from_millis(1200));
    assert_eq!(
        member.host.status(),
        PairingStatus::Failed {
            problem: HostProblem::Expired
        }
    );
    let started = Instant::now();
    for (invite, call) in [(scanned, None), (typed, Some(member.call))] {
        let problem = joiner(invite, call, 10).run().err().unwrap();
        assert_eq!(problem, JoinProblem::Expired);
    }
    assert!(started.elapsed() < Duration::from_secs(8));
    assert_eq!(member.members(), 1);
    member.stop();
}

#[test]
fn either_side_can_decline() {
    for by_member in [true, false] {
        let member = Member::new();
        let joiner = joiner(member.invite(), None, 10);
        let problem = thread::scope(|scope| {
            let running = scope.spawn(|| joiner.run().err().unwrap());
            wait_until(|| matches!(joiner.status(), JoinStatus::Confirm { .. }));
            // The other side had agreed.
            joiner.answer(by_member);
            member.host.answer(!by_member);
            running.join().unwrap()
        });
        let (here, there) = if by_member {
            (HostProblem::Declined, JoinProblem::Declined)
        } else {
            (HostProblem::DeclinedThere, JoinProblem::Cancelled)
        };
        assert_eq!(problem, there);
        wait_until(|| matches!(member.host.status(), PairingStatus::Failed { .. }));
        assert_eq!(
            member.host.status(),
            PairingStatus::Failed { problem: here }
        );
        assert_eq!(member.members(), 1);
        member.stop();
    }
}

/// The phone was closed during the confirmation: the code still works.
#[test]
fn a_device_that_goes_away_can_come_back() {
    let member = Member::new();
    let invite = member.invite();
    let stream = TcpStream::connect(invite.addresses[0]).unwrap();
    let mut conn = NoiseConn::handshake(stream, true).unwrap();
    let key = DeviceKey::generate();
    handshake::Joiner::greet(&mut conn, &invite.code, &key, "Phone", &mut || true).unwrap();
    assert!(matches!(
        member.host.status(),
        PairingStatus::Approve { .. }
    ));
    // Meanwhile another one with the code is not mixed up with it.
    let problem = joiner(invite.clone(), None, 2).run().err().unwrap();
    assert!(matches!(problem, JoinProblem::NotFound { .. }));
    // A yes to the one that left does not count for the next.
    member.host.answer(true);
    drop(conn);
    wait_until(|| {
        matches!(
            member.host.status(),
            PairingStatus::Waiting { left: true, .. }
        )
    });
    joins(&member, &joiner(invite, None, 10));
    member.stop();
}

#[test]
fn a_search_that_finds_nobody_ends_and_says_so() {
    let member = Member::new();
    let invite = member.invite();
    member.host.cancel();
    assert_eq!(member.host.status(), PairingStatus::Ended);
    assert!(TcpStream::connect(invite.addresses[0]).is_err());
    let started = Instant::now();
    let problem = joiner(invite, Some(member.call), 2).run().err().unwrap();
    assert!(
        matches!(problem, JoinProblem::NotFound { .. }),
        "{problem:?}"
    );
    assert!(started.elapsed() < Duration::from_secs(4));
    member.stop();
}

#[test]
fn a_search_can_be_stopped() {
    let member = Member::new();
    let invite = with_wrong_code(&member.typed());
    let joiner = joiner(invite, None, 30);
    let started = Instant::now();
    let problem = thread::scope(|scope| {
        let running = scope.spawn(|| joiner.run().err().unwrap());
        thread::sleep(Duration::from_millis(200));
        joiner.cancel();
        running.join().unwrap()
    });
    assert_eq!(problem, JoinProblem::Cancelled);
    assert!(started.elapsed() < Duration::from_secs(2));
    member.stop();
}

#[test]
fn only_a_frostflake_code_is_read() {
    for text in [
        "",
        "hello",
        "https://example.com/",
        "FROSTFLAKE/2/x/0//",
        "FROSTFLAKE/1/a",
    ] {
        assert_eq!(Invite::parse(text).err(), Some(InviteError::NotACode));
    }
    let code = Code::random().shown();
    let last = if code.ends_with('7') { '8' } else { '7' };
    let mistyped = format!("{}{last}", &code[..code.len() - 1]);
    assert_eq!(Invite::parse(&mistyped).err(), Some(InviteError::Mistyped));
    // Small letters and spaces are as good.
    let typed = code.to_lowercase().replace('-', " ");
    assert_eq!(Invite::parse(&typed).unwrap().code.shown(), code);
}

#[test]
fn a_qr_code_keeps_everything_and_uses_only_its_compact_characters() {
    use pkm_mesh_native::relay::RelayLink;
    let own = RelayLink::parse(&format!("https://relay.example/#token={}", "0a".repeat(32)));
    let public = RelayLink::parse(pkm_mesh_native::relay::PUBLIC);
    for relay in [None, own, public] {
        let invite = Invite {
            code: Code::random(),
            addresses: vec![
                "192.168.1.5:4000".parse().unwrap(),
                "[fd00::1]:5".parse().unwrap(),
            ],
            relay: relay.clone(),
            expires_at: Some(1_800_000_000),
        };
        let text = invite.text();
        assert!(text.bytes().all(|byte| byte.is_ascii_uppercase()
            || byte.is_ascii_digit()
            || b" $%*+-./:".contains(&byte)));
        let read = Invite::parse(&text).unwrap();
        assert_eq!(read.code.text(), invite.code.text());
        assert_eq!(read.addresses, invite.addresses);
        assert_eq!(read.expires_at, invite.expires_at);
        assert!(read.relay == relay);
    }
}

#[test]
fn pairing_puts_no_secret_in_logs_errors_or_files() {
    let member = Member::new();
    let invite = member.invite();
    let wrong = joiner(with_wrong_code(&invite), None, 10)
        .run()
        .err()
        .unwrap();
    joins(&member, &joiner(invite.clone(), None, 10));
    let code = invite.code.text();
    let secret = fs::read(member.state_dir.join("device.key")).unwrap();
    let secret_hex: String = secret.iter().map(|byte| format!("{byte:02x}")).collect();
    let phrase = member.kit.words().join(" ");
    let texts = [
        format!("{wrong:?}"),
        serde_json::to_string(&wrong).unwrap(),
        format!("{:?}", member.host.status()),
        serde_json::to_string(&member.host.status()).unwrap(),
        member.logs.lock().unwrap().join("\n"),
    ];
    for text in &texts {
        for secret in [&code, &invite.code.shown(), &secret_hex, &phrase] {
            assert!(!text.contains(secret.as_str()), "a secret leaked");
        }
    }
    for text in &texts[..4] {
        assert!(!has_full_hex(text), "a full key leaked");
    }
    let nowhere = Path::new("");
    for folder in [&member.vault_dir, &member.state_dir] {
        scan_files(folder, nowhere, &[&phrase, &secret_hex], &code);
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
