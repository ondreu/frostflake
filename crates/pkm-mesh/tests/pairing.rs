//! Pairing a new device with a code that both users confirm,
//! over channels standing in for a connection.

use std::sync::mpsc::{Receiver, Sender, channel};

use pkm_mesh::{
    Device, RecoveryKit,
    handshake::{Answer, Gift, GreetError, Host, Info, Joiner, Notice, PairError, Say},
    membership::{DeviceKey, MemberKey, Signer},
    session::{Conn, NoSave, run},
};
use pkm_pairing::{Code, PakeJoiner};

struct Pipe {
    tx: Sender<Vec<u8>>,
    rx: Receiver<Vec<u8>>,
    binding: [u8; 32],
}

impl Conn for Pipe {
    fn send(&mut self, message: &[u8]) -> std::io::Result<()> {
        self.tx
            .send(message.to_vec())
            .map_err(|_| std::io::ErrorKind::BrokenPipe.into())
    }
    fn recv(&mut self) -> std::io::Result<Vec<u8>> {
        self.rx
            .recv()
            .map_err(|_| std::io::ErrorKind::ConnectionReset.into())
    }
    fn binding(&self) -> [u8; 32] {
        self.binding
    }
}

fn pipes(bindings: ([u8; 32], [u8; 32])) -> (Pipe, Pipe) {
    let (a_tx, b_rx) = channel();
    let (b_tx, a_rx) = channel();
    (
        Pipe {
            tx: a_tx,
            rx: a_rx,
            binding: bindings.0,
        },
        Pipe {
            tx: b_tx,
            rx: b_rx,
            binding: bindings.1,
        },
    )
}

struct Run {
    joined: Result<(Device, Gift), Why>,
    hosted: Result<MemberKey, PairError>,
    /// What the member device's user was asked to approve.
    asked: Vec<(String, MemberKey)>,
}

#[derive(Debug)]
enum Why {
    Greeting(GreetError),
    Pairing(PairError),
}

fn gift() -> Gift {
    Gift {
        server_key: Some([7; 32]),
        relay: None,
        port: 7420,
    }
}

/// Pairs over one connection and, when both sides succeed, syncs over the
/// same connection, as the app does. `users` are what the member's and the
/// new device's users say.
fn pair(
    member: &mut Device,
    codes: (&Code, &Code),
    name: &str,
    users: (Say, Say),
    bindings: ([u8; 32], [u8; 32]),
) -> Run {
    let (mut left, mut right) = pipes(bindings);
    let mut asked = Vec::new();
    let (joined, hosted) = std::thread::scope(|scope| {
        let joiner = scope.spawn(move || {
            let key = DeviceKey::generate();
            let joiner = Joiner::greet(&mut left, codes.0, &key, name, &mut || true)
                .map_err(Why::Greeting)?;
            assert_eq!(
                (&*joiner.info.device, &*joiner.info.notebook),
                ("Desktop", "Garden")
            );
            let (mut device, gift) = joiner
                .confirm(&mut left, key, &mut |_| users.1)
                .map_err(Why::Pairing)?;
            run(&mut device, &mut NoSave, &mut left, true).expect("session after pairing");
            Ok((device, gift))
        });
        let asked = &mut asked;
        let hosted = (|| {
            let host = Host::greet(&mut right, codes.1, &mut |right| Some(right()))?;
            asked.push((host.name.clone(), host.key));
            let info = Info {
                device: "Desktop".into(),
                notebook: "Garden".into(),
                key: Some(member.member_key()),
            };
            host.confirm(&mut right, &info, &mut |theirs| match (users.0, theirs) {
                (Say::Yes, Say::Yes) => Answer::Admit,
                (mine, _) => Answer::Say(mine),
            })?;
            member
                .approve(host.key, &host.name)
                .map_err(|_| PairError::NotAMember)?;
            host.admit(&mut right, member.roster.create_op(), &gift())?;
            run(member, &mut NoSave, &mut right, false).expect("session after pairing");
            Ok(host.key)
        })();
        drop(right);
        (joiner.join().unwrap(), hosted)
    });
    Run {
        joined,
        hosted,
        asked,
    }
}

const SAME: ([u8; 32], [u8; 32]) = ([5; 32], [5; 32]);
const BOTH: (Say, Say) = (Say::Yes, Say::Yes);

fn member() -> Device {
    let mut device = Device::first(&RecoveryKit::generate().root_key("pass"), "Desktop");
    device
        .replica
        .write("Plan.md", Some(b"in the vault\n".to_vec()));
    device
}

#[test]
fn the_right_code_and_two_confirmations_bring_the_new_device_in_with_the_vault() {
    let mut desktop = member();
    let code = Code::random();
    let run = pair(&mut desktop, (&code, &code), "Phone", BOTH, SAME);
    let (phone, received) = run.joined.map_err(|why| format!("{why:?}")).unwrap();
    let key = run.hosted.unwrap();
    assert_eq!(key, phone.member_key());
    assert_eq!(run.asked, vec![("Phone".to_owned(), key)]);
    // The approval and the notes arrived in the same connection.
    assert!(phone.roster.is_member(&key));
    assert_eq!(phone.replica.view(), desktop.replica.view());
    assert_eq!((received.server_key, received.port), (Some([7; 32]), 7420));
}

#[test]
fn a_wrong_code_is_refused_before_anyone_is_asked() {
    let mut desktop = member();
    let before = desktop.roster.members();
    let codes = (Code::random(), Code::random());
    let run = pair(&mut desktop, (&codes.0, &codes.1), "Intruder", BOTH, SAME);
    assert!(matches!(run.hosted, Err(PairError::WrongCode)));
    // The new device's user is told why, not only cut off.
    assert!(matches!(
        run.joined,
        Err(Why::Greeting(GreetError::Refused(Notice::WrongCode)))
    ));
    assert!(run.asked.is_empty());
    assert_eq!(desktop.roster.members(), before);
}

/// The right code is not enough: each side's user has to confirm.
#[test]
fn either_user_can_decline_and_nothing_is_shared() {
    for users in [(Say::No, Say::Yes), (Say::Yes, Say::No)] {
        let mut desktop = member();
        let before = desktop.roster.members();
        let code = Code::random();
        let run = pair(&mut desktop, (&code, &code), "Unknown laptop", users, SAME);
        assert!(matches!(run.joined, Err(Why::Pairing(PairError::Declined))));
        assert!(matches!(run.hosted, Err(PairError::Declined)));
        assert_eq!(run.asked.len(), 1);
        assert_eq!(desktop.roster.members(), before);
    }
}

#[test]
fn a_relay_between_two_connections_cannot_complete_a_pairing() {
    // The relay knows the code (shoulder-surfed) but terminated two
    // separate encrypted connections: the tags bind each one.
    let mut desktop = member();
    let code = Code::random();
    let run = pair(
        &mut desktop,
        (&code, &code),
        "Phone",
        BOTH,
        ([1; 32], [2; 32]),
    );
    assert!(matches!(run.hosted, Err(PairError::WrongCode)));
    assert!(run.joined.is_err() && run.asked.is_empty());
}

#[test]
fn names_with_control_characters_are_never_shown() {
    let mut desktop = member();
    let code = Code::random();
    let run = pair(&mut desktop, (&code, &code), "Phone\u{1b}[2J", BOTH, SAME);
    assert!(matches!(run.hosted, Err(PairError::Protocol)));
    assert!(run.joined.is_err() && run.asked.is_empty());
}

#[test]
fn a_removed_device_cannot_approve_a_new_one() {
    let root = RecoveryKit::generate().root_key("");
    let mut desktop = Device::first(&root, "Desktop");
    let mut laptop = Device::joining(desktop.roster.create_op().clone()).unwrap();
    desktop.approve(laptop.member_key(), "Laptop").unwrap();
    pkm_mesh::connect(&mut desktop, &mut laptop, None).unwrap();
    desktop.remove(laptop.member_key()).unwrap();
    pkm_mesh::connect(&mut desktop, &mut laptop, None).ok();
    let code = Code::random();
    let run = pair(&mut laptop, (&code, &code), "Phone", BOTH, SAME);
    assert!(matches!(run.hosted, Err(PairError::NotAMember)));
    assert!(run.joined.is_err());
}

/// The words of an app from before the member told its key, written out as it
/// says them (nightly 01a4bfb).
mod before {
    pub const JOINER: &[u8] = b"pkm-mesh pairing v2: new device";
    pub const MEMBER: &[u8] = b"pkm-mesh pairing v2: member device";

    pub fn put(out: &mut Vec<u8>, bytes: &[u8]) {
        out.extend((bytes.len() as u64).to_be_bytes());
        out.extend(bytes);
    }

    pub fn info() -> Vec<u8> {
        let mut body = vec![5];
        put(&mut body, b"Desktop");
        put(&mut body, b"Garden");
        body
    }
}

/// What a new device from before does until it is let in; and the member's
/// first message to it.
fn joins_as_before(conn: &mut Pipe, code: &Code) -> (MemberKey, Vec<u8>) {
    let key = DeviceKey::generate().member_key();
    let (machine, message) = PakeJoiner::start(&code.text(), conn.binding());
    conn.send(&message).unwrap();
    let pake = machine.step(&conn.recv().unwrap()).unwrap();
    let mut body = key.0.to_vec();
    before::put(&mut body, b"Phone");
    conn.send(&pake.seal(before::JOINER, &body)).unwrap();
    let info = conn.recv().unwrap();
    let info = pake.open(before::MEMBER, &info).unwrap().to_vec();
    conn.send(&pake.seal(before::JOINER, &[1])).unwrap();
    let admitted = conn.recv().unwrap();
    assert_eq!(pake.open(before::MEMBER, &admitted).unwrap()[0], 3);
    (key, info)
}

/// The member's part up to letting the new device in.
fn lets_in(member: &mut Device, conn: &mut Pipe, code: &Code, key: Option<MemberKey>) -> MemberKey {
    let host = Host::greet(conn, code, &mut |right| Some(right())).unwrap();
    let info = Info {
        device: "Desktop".into(),
        notebook: "Garden".into(),
        key,
    };
    host.confirm(conn, &info, &mut |theirs| match theirs {
        Say::Yes => Answer::Admit,
        _ => Answer::Say(Say::Yes),
    })
    .unwrap();
    member.approve(host.key, &host.name).unwrap();
    host.admit(conn, member.roster.create_op(), &gift())
        .unwrap();
    host.key
}

#[test]
fn a_new_device_from_before_joins_a_member_that_tells_its_key() {
    let mut desktop = member();
    let desk_key = desktop.member_key();
    let code = Code::random();
    for told in [Some(desk_key), None] {
        let (mut left, mut right) = pipes(SAME);
        std::thread::scope(|scope| {
            let joining = scope.spawn(|| joins_as_before(&mut left, &code));
            let key = lets_in(&mut desktop, &mut right, &code, told);
            let (theirs, info) = joining.join().unwrap();
            assert_eq!(theirs, key);
            // It reads two names and looks at nothing behind them. Without
            // the key the message is byte for byte the one from before.
            let behind = info.strip_prefix(before::info().as_slice()).unwrap();
            assert_eq!(behind, told.map_or(vec![], |key| key.0.to_vec()));
        });
    }
}

#[test]
fn a_new_device_joins_a_member_from_before_and_learns_its_key_in_the_session() {
    let mut desktop = member();
    let desk_key = desktop.member_key();
    let code = Code::random();
    let (left, mut right) = pipes(SAME);
    std::thread::scope(|scope| {
        let hosting = scope.spawn(|| {
            // As above: this is what an app from before says.
            lets_in(&mut desktop, &mut right, &code, None);
            run(&mut desktop, &mut NoSave, &mut right, false).unwrap();
        });
        // Hangs up when something here goes wrong.
        let mut left = left;
        let key = DeviceKey::generate();
        let joiner = Joiner::greet(&mut left, &code, &key, "Phone", &mut || true)
            .unwrap_or_else(|why| panic!("{why:?}"));
        assert_eq!(joiner.info.key, None);
        assert_eq!(joiner.info.device, "Desktop");
        let (mut phone, _) = joiner
            .confirm(&mut left, key, &mut |_| Say::Yes)
            .unwrap_or_else(|why| panic!("{why:?}"));
        let peer = run(&mut phone, &mut NoSave, &mut left, true).unwrap().peer;
        hosting.join().unwrap();
        assert_eq!(peer, desk_key, "whose it is can be asked now");
        assert!(phone.roster.is_member(&desk_key));
        assert_eq!(phone.replica.view()["Plan.md"], b"in the vault\n");
    });
}
