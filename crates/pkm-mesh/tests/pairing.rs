//! Pairing a new device with a code that both users confirm,
//! over channels standing in for a connection.

use std::sync::mpsc::{Receiver, Sender, channel};

use pkm_mesh::{
    Device, RecoveryKit,
    handshake::{Answer, Gift, GreetError, Host, Info, Joiner, Notice, PairError, Say},
    membership::{DeviceKey, MemberKey},
    session::{Conn, NoSave, run},
};
use pkm_pairing::Code;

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
                key: member.member_key(),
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
