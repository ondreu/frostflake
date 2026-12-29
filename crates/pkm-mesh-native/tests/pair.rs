//! Adding a device over the local network, with two synthetic vaults.

use std::{
    fs,
    net::{SocketAddr, TcpListener, TcpStream, UdpSocket},
    path::{Path, PathBuf},
    sync::{
        Arc, Barrier, LazyLock, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use pkm_mesh::{DeviceKey, handshake, session::Conn};
use pkm_mesh_native::{
    internet::OpenMeeting,
    noise::NoiseConn,
    pair::{
        CallOptions, HostOptions, HostProblem, Invite, InviteError, JoinOptions, JoinProblem,
        JoinStatus, Joiner, KeptOff, PairingHost, PairingStatus, ShowOptions,
    },
    relay::{KeptRelay, PUBLIC, PUBLIC_HOST, RelayChoice, RelayLink},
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
        Self::with(lifetime, RelayChoice::Unset, None, None)
    }

    fn with(
        lifetime: Duration,
        relay: RelayChoice,
        common_relay: Option<RelayLink>,
        meeting: Option<OpenMeeting>,
    ) -> Self {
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
        // To everyone, as in the app: the service and a new device share this
        // port here, and a call to one address reaches only one of them.
        let call = ([127, 255, 255, 255], discovery).into();
        let host = PairingHost::open(
            Arc::clone(&service),
            HostOptions {
                listen_host: "127.0.0.1".into(),
                listen_port: 0,
                announce: Some(call),
                lifetime,
                notebook: "Garden".into(),
                server_key: Some(SERVER_KEY),
                relay,
                common_relay,
                meeting,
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

/// Where a new device counts its proofs, on a device of its own.
fn new_tries() -> PathBuf {
    static ALL: LazyLock<TempDir> = LazyLock::new(|| TempDir::new().unwrap());
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    ALL.path()
        .join(NEXT.fetch_add(1, Ordering::SeqCst).to_string())
}

fn joiner(invite: Invite, call: Option<SocketAddr>, seconds: u64) -> Joiner {
    joiner_again(invite, call, seconds, new_tries())
}

/// Another attempt on the device whose count is in `tries`.
fn joiner_again(invite: Invite, call: Option<SocketAddr>, seconds: u64, tries: PathBuf) -> Joiner {
    Joiner::new(JoinOptions {
        invite,
        name: "Phone".into(),
        call,
        common_relay: None,
        tries,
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

/// Returns the relay setting the new device got.
fn joins_at(member: &Member, host: &PairingHost, joiner: &Joiner) -> RelayChoice {
    let dir = TempDir::new().unwrap();
    let (state_dir, vault_dir) = (dir.path().join("state"), dir.path().join("vault"));
    fs::create_dir_all(&vault_dir).unwrap();
    let vault = Vault::open(&vault_dir).unwrap();
    let relay = thread::scope(|scope| {
        let running = scope.spawn(|| joiner.run());
        wait_until(|| matches!(joiner.status(), JoinStatus::Confirm { .. }));
        let JoinStatus::Confirm {
            device,
            notebook,
            fingerprint: shown,
            from,
            ..
        } = joiner.status()
        else {
            unreachable!()
        };
        assert_eq!((device.as_str(), notebook.as_str()), ("Desk", "Garden"));
        assert_eq!(
            from.as_deref(),
            Some(&member.service.status().device.hex()[..16])
        );
        let PairingStatus::Approve {
            name, fingerprint, ..
        } = host.status()
        else {
            panic!("the member asks too");
        };
        assert_eq!((name.as_str(), fingerprint), ("Phone", shown));
        // One side alone is not enough, whoever is first.
        joiner.answer(true);
        thread::sleep(Duration::from_millis(1500));
        assert!(!running.is_finished());
        assert_eq!(member.members(), 1);
        host.answer(true);
        let admitted = running
            .join()
            .unwrap()
            .unwrap_or_else(|problem| panic!("{problem:?}"));
        assert_eq!(admitted.server_key, Some(SERVER_KEY));
        assert_eq!(admitted.peer, Some(member.service.listening()));
        let relay = admitted.relay.clone();
        let settled = admitted.settle(&state_dir, &vault).unwrap();
        assert_eq!(settled.unasked, None, "asked while both confirmed");
        let (state, synced) = (settled.state, settled.synced);
        assert!(synced);
        assert!(state.device.roster.is_member(&state.device.member_key()));
        relay
    });
    assert_eq!(fs::read_to_string(vault_dir.join("Note.md")).unwrap(), NOTE);
    wait_until(|| matches!(host.status(), PairingStatus::Added { .. }));
    assert_eq!(member.members(), 2);
    relay
}

fn joins(member: &Member, joiner: &Joiner) -> RelayChoice {
    joins_at(member, &member.host, joiner)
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

/// Tries `count` wrong codes at the member at once; returns how many it
/// checked.
fn guess(invite: &Invite, count: usize) -> usize {
    let address = invite.addresses[0];
    thread::scope(|scope| {
        let guesses: Vec<_> = (0..count)
            .map(|_| {
                let wrong = with_wrong_code(invite);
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
            .filter_map(|guess| guess.join().unwrap())
            .filter(|notice| *notice == handshake::Notice::WrongCode)
            .count()
    })
}

/// Devices that answer in the member's place without the code. The first
/// `together` answers wait for each other. Returns where they are and how
/// many proofs they were sent.
fn strangers(count: usize, together: usize) -> (Vec<SocketAddr>, Arc<AtomicUsize>) {
    let barrier = Arc::new(Barrier::new(together));
    let proofs = Arc::new(AtomicUsize::new(0));
    let addresses = (0..count)
        .map(|_| {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let (barrier, proofs) = (Arc::clone(&barrier), Arc::clone(&proofs));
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
                        barrier.wait();
                    }
                    if conn.send(&answer).is_ok() && conn.recv().is_ok() {
                        proofs.fetch_add(1, Ordering::SeqCst);
                    }
                }
            });
            address
        })
        .collect();
    (addresses, proofs)
}

/// Many guesses at once must not get past the count.
#[test]
fn guesses_made_together_are_counted_one_by_one() {
    let member = Member::new();
    let checked = guess(&member.invite(), 8);
    assert_eq!(checked, usize::from(pkm_pairing::MAX_WRONG));
    member.stop();
}

/// Strangers who answer in the member's place test one guess with each proof
/// they are sent. Answering all together must not get them more than five.
#[test]
fn strangers_that_answer_together_get_no_more_than_five_proofs() {
    let (addresses, proofs) = strangers(8, 8);
    let invite = Invite {
        code: Code::random(),
        addresses,
        relay: None,
        expires_at: None,
    };
    let problem = joiner(invite, None, 20).run().err().unwrap();
    assert_eq!(problem, JoinProblem::TooManyWrong);
    // Attempts that were under way when the search ended may still arrive.
    thread::sleep(Duration::from_millis(500));
    assert_eq!(proofs.load(Ordering::SeqCst), 5);
}

/// The bound docs/crypto.md states: five guesses at the member and five at
/// the new device, however often its user tries again. Every attempt here
/// knows no more than the file, as after a restart of the app.
#[test]
fn one_code_gives_ten_guesses_in_all_and_trying_again_gives_no_more() {
    let member = Member::new();
    let (addresses, proofs) = strangers(2, 1);
    let mut invite = member.invite();
    let at_member = guess(&invite, 8);
    invite.addresses = addresses;
    let tries = new_tries();
    let mut attempts = 0;
    let started = loop {
        attempts += 1;
        let started = Instant::now();
        let problem = joiner_again(invite.clone(), None, 1, tries.clone())
            .run()
            .err()
            .unwrap();
        if problem == JoinProblem::TooManyWrong {
            break started;
        }
        assert!(matches!(problem, JoinProblem::NotFound { .. }));
        assert!(attempts < 10);
    };
    assert!(attempts > 1, "one attempt alone does not use them up");
    for _ in 0..3 {
        let again = joiner_again(invite.clone(), None, 1, tries.clone());
        assert_eq!(again.run().err().unwrap(), JoinProblem::TooManyWrong);
    }
    assert!(started.elapsed() < Duration::from_secs(5), "told at once");
    thread::sleep(Duration::from_millis(300));
    assert_eq!((at_member, proofs.load(Ordering::SeqCst)), (5, 5));
    // The file names no secret, and another code is not held back.
    let kept = fs::read_to_string(&tries).unwrap();
    assert!(!kept.contains(&invite.code.text()));
    member.stop();
    let next = Member::new();
    joins(&next, &joiner_again(next.invite(), None, 10, tries));
    next.stop();
}

/// Which relays were asked for, by a path that never leads anywhere.
#[derive(Clone, Default)]
struct Asked(Arc<Mutex<Vec<String>>>);

impl Asked {
    fn meeting(&self) -> OpenMeeting {
        let asked = self.clone();
        Arc::new(move |link: &RelayLink, _| {
            asked.0.lock().unwrap().push(link.host().to_owned());
            Err("no way there".into())
        })
    }

    fn hosts(&self) -> Vec<String> {
        let mut hosts = self.0.lock().unwrap().clone();
        hosts.dedup();
        hosts
    }
}

/// Who turned relays off, or has their own, never contacts the project's
/// relay: not the device with the setting, not after a restart, and not the
/// new device either, whether it scans or types.
#[test]
fn the_public_relay_is_asked_only_when_the_user_chose_nothing() {
    let own = RelayLink::parse(&format!("https://own.example/#token={}", "a".repeat(64))).unwrap();
    let public = || RelayLink::parse(PUBLIC);
    for (choice, asked_here, scanned, typed) in [
        (RelayChoice::Off, None, None, None),
        (
            RelayChoice::On(own.clone()),
            Some("own.example"),
            Some("own.example"),
            None,
        ),
        (
            RelayChoice::Unset,
            Some(PUBLIC_HOST),
            Some(PUBLIC_HOST),
            Some(PUBLIC_HOST),
        ),
    ] {
        let kept = TempDir::new().unwrap();
        choice.save(kept.path()).unwrap();
        for _start in 0..2 {
            let here = Asked::default();
            let member = Member::with(
                Duration::from_secs(60),
                RelayChoice::load(kept.path()).unwrap(),
                public(),
                Some(here.meeting()),
            );
            thread::sleep(Duration::from_millis(300));
            assert_eq!(here.hosts(), Vec::from_iter(asked_here), "{choice:?}");
            for (mut invite, expected) in [(member.invite(), scanned), (member.typed(), typed)] {
                invite.addresses.clear();
                let there = Asked::default();
                let looking = Joiner::new(JoinOptions {
                    invite,
                    name: "Phone".into(),
                    call: None,
                    common_relay: public(),
                    tries: new_tries(),
                    meeting: Some(there.meeting()),
                    search: Duration::from_millis(300),
                });
                assert!(looking.run().is_err());
                assert_eq!(there.hosts(), Vec::from_iter(expected), "{choice:?}");
            }
            // The new device keeps what was chosen, so it does not ask the
            // project's relay either when it adds the next one.
            assert!(joins(&member, &joiner(member.invite(), None, 10)) == choice);
            assert_eq!(here.hosts(), Vec::from_iter(asked_here), "{choice:?}");
            member.stop();
        }
    }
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
    // The member showed it that it has the code, so its proofs were no
    // guesses, however many it needed.
    let tries = new_tries();
    let mut often = invite.clone();
    often.addresses = vec![invite.addresses[0]; 6];
    let problem = joiner_again(often, None, 2, tries.clone())
        .run()
        .err()
        .unwrap();
    assert!(
        matches!(problem, JoinProblem::NotFound { .. }),
        "{problem:?}"
    );
    // A yes to the one that left does not count for the next.
    member.host.answer(true);
    drop(conn);
    wait_until(|| {
        matches!(
            member.host.status(),
            PairingStatus::Waiting { left: true, .. }
        )
    });
    joins(&member, &joiner_again(invite, None, 10, tries));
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

/// An app from before the question whose device it is does not tell its key.
#[test]
fn a_member_from_before_is_named_after_joining_to_ask_whose_it_is() {
    let (desk, code) = (Mutex::new(old_member()), Code::random());
    let desk_key = desk.lock().unwrap().member_key();
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let invite = Invite {
        addresses: vec![listener.local_addr().unwrap()],
        code: code.clone(),
        ..Member::new().invite()
    };
    let dir = TempDir::new().unwrap();
    let vault_dir = dir.path().join("vault");
    fs::create_dir_all(&vault_dir).unwrap();
    let joiner = joiner(invite, None, 10);
    thread::scope(|scope| {
        scope.spawn(|| {
            let mut conn = NoiseConn::handshake(listener.accept().unwrap().0, false).unwrap();
            let host =
                handshake::Host::greet(&mut conn, &code, &mut |right| Some(right())).unwrap();
            let info = handshake::Info {
                device: "Desk".into(),
                notebook: "Garden".into(),
                key: None,
            };
            host.confirm(&mut conn, &info, &mut |theirs| match theirs {
                handshake::Say::Yes => handshake::Answer::Admit,
                _ => handshake::Answer::Say(handshake::Say::Yes),
            })
            .unwrap();
            let mut desk = desk.lock().unwrap();
            desk.approve(host.key, &host.name).unwrap();
            let gift = handshake::Gift::default();
            host.admit(&mut conn, desk.roster.create_op(), &gift)
                .unwrap();
            pkm_mesh::session::run(&mut desk, &mut pkm_mesh::session::NoSave, &mut conn, false)
                .unwrap();
        });
        let running = scope.spawn(|| joiner.run());
        wait_until(|| matches!(joiner.status(), JoinStatus::Confirm { from: None, .. }));
        joiner.answer(true);
        let admitted = running
            .join()
            .unwrap()
            .unwrap_or_else(|problem| panic!("{problem:?}"));
        let settled = admitted
            .settle(&dir.path().join("state"), &Vault::open(&vault_dir).unwrap())
            .unwrap();
        assert!(settled.synced);
        let unasked = settled.unasked.expect("the user is asked now");
        assert_eq!(unasked.name, "Desk");
        assert_eq!(unasked.fingerprint, desk_key.hex()[..16]);
    });
}

fn old_member() -> pkm_mesh::Device {
    let kit = pkm_mesh::RecoveryKit::generate();
    pkm_mesh::Device::first(&kit.root_key("pass"), "Desk")
}

/// A link to the project's relay that was saved with a token, as one's own
/// relay is: Settings shows it as the Frostflake relay, by its host. The code
/// has to say the same, or a browser is told that the device is not there.
#[test]
fn a_code_leads_to_the_frostflake_relay_however_its_link_was_saved() {
    let saved = format!("https://{PUBLIC_HOST}/#token={}", "ab".repeat(32));
    let member = Member::with(
        Duration::from_secs(60),
        RelayChoice::parse(&saved).unwrap(),
        RelayLink::parse(PUBLIC),
        Some(Arc::new(|_, _| Err("no network in this test".into()))),
    );
    assert!(member.typed().code.on_known_relay());
    assert!(member.invite().relay == RelayLink::parse(PUBLIC));
}

// --- the new device shows the code ----------------------------------------

/// A new device with the code on its screen.
fn shows(call: SocketAddr, lifetime: Duration, relay: Option<(RelayLink, OpenMeeting)>) -> Joiner {
    let (common_relay, meeting) = relay.unzip();
    Joiner::show(ShowOptions {
        listen_host: "127.0.0.1".into(),
        announce: Some(call),
        lifetime,
        name: "Phone".into(),
        common_relay,
        tries: new_tries(),
        meeting,
        service: None,
    })
    .unwrap()
}

const MINUTE: Duration = Duration::from_secs(60);

fn on_screen(joiner: &Joiner) -> (Invite, Invite) {
    match joiner.status() {
        JoinStatus::Waiting { code, invite, .. } => (
            Invite::parse(&invite).unwrap(),
            Invite::parse(&code).unwrap(),
        ),
        other => panic!("not waiting: {other:?}"),
    }
}

impl Member {
    fn calls(&self, invite: Invite, seconds: u64) -> Arc<PairingHost> {
        self.calls_with(invite, None, seconds, new_tries(), RelayChoice::Unset, None)
    }

    fn calls_with(
        &self,
        invite: Invite,
        call: Option<SocketAddr>,
        seconds: u64,
        tries: PathBuf,
        relay: RelayChoice,
        common: Option<(RelayLink, OpenMeeting)>,
    ) -> Arc<PairingHost> {
        let (common_relay, meeting) = common.unzip();
        PairingHost::call(
            Arc::clone(&self.service),
            CallOptions {
                invite,
                call,
                notebook: "Garden".into(),
                server_key: Some(SERVER_KEY),
                relay,
                common_relay,
                tries,
                meeting,
                search: Duration::from_secs(seconds),
                adopt: None,
            },
        )
    }
}

fn problem(host: &PairingHost) -> HostProblem {
    wait_until(|| matches!(host.status(), PairingStatus::Failed { .. }));
    let PairingStatus::Failed { problem } = host.status() else {
        unreachable!()
    };
    problem
}

#[test]
fn a_member_scans_the_code_of_a_new_device() {
    let member = Member::new();
    let phone = shows(member.call, MINUTE, None);
    let (scanned, _) = on_screen(&phone);
    assert!(scanned.code.shown_by_new_device() && !scanned.addresses.is_empty());
    assert!(!format!("{:?}", phone.status()).contains(&scanned.code.shown()));
    let host = member.calls(scanned, 10);
    joins_at(&member, &host, &phone);
    member.stop();
}

/// Only the code: the devices find each other on the local network, also
/// when the member calls before the code is there.
#[test]
fn a_member_types_the_code_of_a_new_device() {
    let member = Member::new();
    let phone = shows(member.call, MINUTE, None);
    let (_, typed) = on_screen(&phone);
    assert!(typed.addresses.is_empty() && !typed.code.on_known_relay());
    let host = member.calls_with(
        typed,
        Some(member.call),
        10,
        new_tries(),
        RelayChoice::Unset,
        None,
    );
    joins_at(&member, &host, &phone);
    member.stop();
}

/// The new device waits on; the member is told at once, and after five
/// guesses, in however many attempts, neither of them goes on.
#[test]
fn wrong_codes_of_a_member_are_counted_on_both_devices() {
    let member = Member::new();
    let phone = shows(member.call, MINUTE, None);
    let (scanned, _) = on_screen(&phone);
    let (tries, wrong) = (new_tries(), with_wrong_code(&scanned));
    let call = || {
        member.calls_with(
            wrong.clone(),
            None,
            10,
            tries.clone(),
            RelayChoice::Unset,
            None,
        )
    };
    thread::scope(|scope| {
        let running = scope.spawn(|| phone.run().err());
        for guess in 1..=4 {
            assert_eq!(problem(&call()), HostProblem::WrongCode);
            wait_until(
                || matches!(phone.status(), JoinStatus::Waiting { wrong, .. } if wrong == guess),
            );
        }
        assert_eq!(problem(&call()), HostProblem::WrongCode);
        assert_eq!(running.join().unwrap(), Some(JoinProblem::TooManyWrong));
    });
    // Counted in the file, so a restart changes nothing.
    assert_eq!(problem(&call()), HostProblem::TooManyWrong);
    assert_eq!(member.members(), 1);
    member.stop();
}

/// Whoever stands in for the new device tests at most five codes, however
/// often the user tries again.
#[test]
fn a_stranger_in_the_new_devices_place_has_five_guesses() {
    let member = Member::new();
    let door = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let mut invite = member.invite();
    invite.code = Code::of_new_device(true);
    invite.addresses = vec![door.local_addr().unwrap()];
    let checked = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&checked);
    thread::spawn(move || {
        for stream in door.incoming().flatten() {
            let Ok(mut conn) = NoiseConn::handshake(stream, false) else {
                continue;
            };
            let _ = handshake::announced(&mut conn);
            let guess = Code::of_new_device(true);
            let key = DeviceKey::generate();
            let greeted =
                handshake::Joiner::greet(&mut conn, &guess, &key, "Stranger", &mut || true);
            if matches!(
                greeted,
                Err(handshake::GreetError::Refused(handshake::Notice::WrongCode))
            ) {
                count.fetch_add(1, Ordering::SeqCst);
            }
        }
    });
    let tries = new_tries();
    for _ in 0..8 {
        let host = member.calls_with(
            invite.clone(),
            None,
            5,
            tries.clone(),
            RelayChoice::Unset,
            None,
        );
        problem(&host);
    }
    assert_eq!(checked.load(Ordering::SeqCst), 5);
    assert_eq!(member.members(), 1);
    member.stop();
}

#[test]
fn either_user_can_decline_when_the_new_device_shows_the_code() {
    let member = Member::new();
    for (here, there) in [(false, true), (true, false)] {
        let phone = shows(member.call, MINUTE, None);
        let host = member.calls(on_screen(&phone).0, 10);
        let joined = thread::scope(|scope| {
            let running = scope.spawn(|| phone.run().err().unwrap());
            wait_until(|| matches!(phone.status(), JoinStatus::Confirm { .. }));
            if !here {
                host.answer(false);
            } else if !there {
                phone.answer(false);
            }
            running.join().unwrap()
        });
        let (expected_here, expected_there) = if here {
            (HostProblem::DeclinedThere, JoinProblem::Cancelled)
        } else {
            (HostProblem::Declined, JoinProblem::Declined)
        };
        assert_eq!((problem(&host), joined), (expected_here, expected_there));
        assert_eq!(member.members(), 1);
    }
    member.stop();
}

/// Who turned relays off, or has their own, does not go to the project's
/// relay for a new device either, and is told that this is why.
#[test]
fn a_member_looks_on_the_public_relay_only_when_the_user_chose_nothing() {
    let own = RelayLink::parse(&format!("https://own.example/#token={}", "a".repeat(64))).unwrap();
    let public = RelayLink::parse(PUBLIC).unwrap();
    let member = Member::new();
    let there = Asked::default();
    let phone = shows(member.call, MINUTE, Some((public.clone(), there.meeting())));
    let (scanned, typed) = on_screen(&phone);
    assert!(scanned.relay == Some(public.clone()) && typed.code.on_known_relay());
    wait_until(|| there.hosts() == [PUBLIC_HOST]);
    for mut invite in [scanned, typed] {
        invite.addresses.clear();
        for (choice, asked) in [
            (RelayChoice::Off, false),
            (RelayChoice::On(own.clone()), false),
            (RelayChoice::On(public.clone()), true),
            (RelayChoice::Unset, true),
        ] {
            let here = Asked::default();
            let host = member.calls_with(
                invite.clone(),
                None,
                1,
                new_tries(),
                choice.clone(),
                Some((public.clone(), here.meeting())),
            );
            wait_until(|| matches!(host.status(), PairingStatus::NotFound { .. }));
            let PairingStatus::NotFound {
                relay, kept_off, ..
            } = host.status()
            else {
                unreachable!()
            };
            let hosts = here.hosts();
            assert_eq!(hosts.is_empty(), !asked, "{choice:?}");
            assert!(hosts.iter().all(|host| host == PUBLIC_HOST));
            let expected = match choice {
                RelayChoice::Unset => None,
                RelayChoice::Off => Some(KeptOff::Off),
                RelayChoice::On(_) => (!asked).then_some(KeptOff::Own),
            };
            assert_eq!((relay.is_some(), kept_off), (asked, expected), "{choice:?}");
        }
    }
    member.stop();
}

#[test]
fn a_code_of_a_new_device_ends_with_its_time_and_when_it_is_closed() {
    let member = Member::new();
    let phone = shows(member.call, Duration::from_secs(1), None);
    let (mut scanned, _) = on_screen(&phone);
    assert_eq!(phone.run().err(), Some(JoinProblem::Expired));
    scanned.expires_at = Some(1);
    assert_eq!(
        problem(&member.calls(scanned, 1)),
        HostProblem::Expired,
        "the code says so"
    );
    let phone = shows(member.call, MINUTE, None);
    let (scanned, _) = on_screen(&phone);
    thread::scope(|scope| {
        let running = scope.spawn(|| phone.run().err());
        phone.cancel();
        assert_eq!(running.join().unwrap(), Some(JoinProblem::Cancelled));
    });
    let host = member.calls(scanned.clone(), 1);
    wait_until(|| matches!(host.status(), PairingStatus::NotFound { .. }));
    let host = member.calls(scanned, 30);
    host.cancel();
    assert_eq!(host.status(), PairingStatus::Ended);
    member.stop();
}
