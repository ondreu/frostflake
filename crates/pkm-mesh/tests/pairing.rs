//! Pairing a new device with a six-digit code and approval on screen,
//! over channels standing in for a connection.

use std::sync::mpsc::{Receiver, Sender, channel};

use pkm_mesh::{
    Device, RecoveryKit,
    membership::{DeviceKey, MemberKey},
    pairing::{PairError, host, host_with_server_key, join, join_with_server_key, new_code},
    session::{Conn, NoSave, run},
};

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
    joined: Result<Device, PairError>,
    hosted: Result<MemberKey, PairError>,
    /// What the member device's user was asked to approve.
    asked: Vec<(String, MemberKey)>,
}

/// Pairs over one connection and, when both sides succeed, syncs over the
/// same connection, as the tool does.
fn pair(
    member: &mut Device,
    codes: (&str, &str),
    name: &str,
    answer: Option<&str>,
    bindings: ([u8; 32], [u8; 32]),
) -> Run {
    let (mut left, mut right) = pipes(bindings);
    let mut asked = Vec::new();
    let (joined, hosted) = std::thread::scope(|scope| {
        let joiner = scope.spawn(move || {
            let mut device = join(&mut left, codes.0, name, DeviceKey::generate())?;
            run(&mut device, &mut NoSave, &mut left, true).expect("session after pairing");
            Ok(device)
        });
        let asked = &mut asked;
        let hosted = (|| {
            let key = host(member, &mut right, codes.1, &mut |name, key| {
                asked.push((name.to_owned(), *key));
                answer.map(str::to_owned)
            })?;
            run(member, &mut NoSave, &mut right, false).expect("session after pairing");
            Ok(key)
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

fn member() -> Device {
    let mut device = Device::first(&RecoveryKit::generate().root_key("pass"), "Desktop");
    device
        .replica
        .write("Plan.md", Some(b"in the vault\n".to_vec()));
    device
}

#[test]
fn the_right_code_and_an_approval_bring_the_new_device_in_with_the_vault() {
    let mut desktop = member();
    let code = new_code();
    let run = pair(
        &mut desktop,
        (&code, &code),
        "Phone",
        Some("My phone"),
        ([5; 32], [5; 32]),
    );
    let phone = run.joined.unwrap();
    let key = run.hosted.unwrap();
    assert_eq!(key, phone.member_key());
    assert_eq!(run.asked, vec![("Phone".to_owned(), key)]);
    // The approval and the notes arrived in the same connection.
    assert!(phone.roster.is_member(&key));
    assert_eq!(
        phone
            .roster
            .members()
            .get(&key)
            .map(|member| member.name.as_str()),
        Some("My phone")
    );
    assert_eq!(phone.replica.view(), desktop.replica.view());
}

#[test]
fn a_wrong_code_is_refused_before_anyone_is_asked() {
    let mut desktop = member();
    let before = desktop.roster.members();
    let run = pair(
        &mut desktop,
        ("123456", "654321"),
        "Intruder",
        Some("Intruder"),
        ([5; 32], [5; 32]),
    );
    assert!(
        matches!(run.hosted, Err(PairError::WrongCode)),
        "{:?}",
        run.hosted
    );
    // The new device's user is told why (Iris saw only a closed
    // connection on the LAN).
    assert!(
        matches!(run.joined, Err(PairError::WrongCode)),
        "{:?}",
        run.joined.err()
    );
    assert!(run.asked.is_empty());
    assert_eq!(desktop.roster.members(), before);
}

#[test]
fn a_declined_device_learns_nothing_of_the_vault() {
    let mut desktop = member();
    let before = desktop.roster.members();
    let run = pair(
        &mut desktop,
        ("111111", "111111"),
        "Unknown laptop",
        None,
        ([5; 32], [5; 32]),
    );
    assert!(
        matches!(run.joined, Err(PairError::Declined)),
        "{:?}",
        run.joined.err()
    );
    assert!(matches!(run.hosted, Err(PairError::Declined)));
    assert_eq!(run.asked.len(), 1);
    assert_eq!(desktop.roster.members(), before);
}

#[test]
fn a_relay_between_two_connections_cannot_complete_a_pairing() {
    // The relay knows the code (shoulder-surfed) but terminated two
    // separate encrypted connections: the tags bind each one.
    let mut desktop = member();
    let run = pair(
        &mut desktop,
        ("222222", "222222"),
        "Phone",
        Some("Phone"),
        ([1; 32], [2; 32]),
    );
    assert!(
        matches!(run.hosted, Err(PairError::WrongCode)),
        "{:?}",
        run.hosted
    );
    assert!(run.asked.is_empty());
}

#[test]
fn names_with_control_characters_are_never_shown() {
    let mut desktop = member();
    let run = pair(
        &mut desktop,
        ("333333", "333333"),
        "Phone\u{1b}[2J",
        Some("Phone"),
        ([5; 32], [5; 32]),
    );
    assert!(matches!(run.joined, Err(PairError::Protocol)));
    assert!(run.asked.is_empty());
}

#[test]
fn a_removed_device_cannot_approve_a_new_one() {
    let root = RecoveryKit::generate().root_key("pass");
    let mut desktop = Device::first(&root, "Desktop");
    let mut laptop = Device::joining(desktop.roster.create_op().clone()).unwrap();
    desktop.approve(laptop.member_key(), "Laptop").unwrap();
    pkm_mesh::connect(&mut desktop, &mut laptop, None).unwrap();
    desktop.remove(laptop.member_key()).unwrap();
    pkm_mesh::connect(&mut desktop, &mut laptop, None).ok();
    let (mut left, mut right) = pipes(([5; 32], [5; 32]));
    let hosted = host(&mut laptop, &mut right, "444444", &mut |_, _| {
        Some("x".into())
    });
    assert!(matches!(hosted, Err(PairError::NotAMember)), "{hosted:?}");
    drop(right);
    assert!(join(&mut left, "444444", "Phone", DeviceKey::generate()).is_err());
}

#[test]
fn a_version_one_host_still_pairs_without_a_server_key() {
    let root = RecoveryKit::generate().root_key("pass");
    let mut desktop = Device::first(&root, "Desktop");
    let (mut left, mut right) = pipes(([5; 32], [5; 32]));
    let (joined, hosted) = std::thread::scope(|scope| {
        let joiner = scope.spawn(move || {
            join_with_server_key(&mut left, "654321", "Phone", DeviceKey::generate())
        });
        let hosted = host(&mut desktop, &mut right, "654321", &mut |_, _| {
            Some("Phone".into())
        });
        (joiner.join().expect("joiner thread"), hosted)
    });
    assert!(hosted.is_ok(), "{hosted:?}");
    let (_, received) = joined.expect("the phone joins");
    assert_eq!(received, None);
}

#[test]
fn a_version_two_response_carries_the_server_content_key() {
    let root = RecoveryKit::generate().root_key("pass");
    let mut desktop = Device::first(&root, "Desktop");
    let (mut left, mut right) = pipes(([6; 32], [6; 32]));
    let server_key = [7u8; 32];
    let (joined, hosted) = std::thread::scope(|scope| {
        let joiner = scope.spawn(move || {
            join_with_server_key(&mut left, "123456", "Phone", DeviceKey::generate())
        });
        let hosted = host_with_server_key(
            &mut desktop,
            &mut right,
            "123456",
            Some(server_key),
            &mut |_, _| Some("Phone".into()),
        );
        (joiner.join().expect("joiner thread"), hosted)
    });
    assert!(hosted.is_ok(), "{hosted:?}");
    let (_, received) = joined.expect("the phone joins");
    assert_eq!(received, Some(server_key));
}

#[test]
fn codes_are_six_digits_and_vary() {
    let codes: Vec<String> = (0..20).map(|_| new_code()).collect();
    for code in &codes {
        assert!(code.len() == 6 && code.bytes().all(|byte| byte.is_ascii_digit()));
    }
    let distinct: std::collections::BTreeSet<&String> = codes.iter().collect();
    assert!(distinct.len() > 10);
}
