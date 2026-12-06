//! Two devices syncing over iroh on this machine, directly (no relay).

use pkm_mesh::{
    Device, RecoveryKit, connect,
    session::{NoSave, SessionError, run},
};
use pkm_mesh_iroh::{Address, Node};

fn vault() -> (Device, Device) {
    let root = RecoveryKit::generate().root_key("pass");
    let mut desktop = Device::first(&root, "Desktop");
    let mut laptop = Device::joining(desktop.roster.create_op().clone()).unwrap();
    desktop.approve(laptop.member_key(), "Laptop").unwrap();
    connect(&mut desktop, &mut laptop, None).unwrap();
    (desktop, laptop)
}

fn node(device: &Device) -> Node {
    Node::bind(device.key.secret(), "127.0.0.1:0".parse().unwrap(), None).unwrap()
}

/// `a` dials `b` at `to`; both run a session. Returns both results.
fn session(
    a: (&mut Device, &Node),
    b: (&mut Device, &Node),
    to: &Address,
) -> (
    Result<pkm_mesh::session::Outcome, String>,
    Result<pkm_mesh::session::Outcome, String>,
) {
    std::thread::scope(|scope| {
        let (device_b, node_b) = b;
        let responder = scope.spawn(move || {
            let (mut conn, _) = node_b.accept().map_err(|e| format!("{e:?}"))?;
            let outcome =
                run(device_b, &mut NoSave, &mut conn, false).map_err(|e| format!("{e:?}"));
            conn.finish();
            outcome
        });
        let (device_a, node_a) = a;
        let initiator = match node_a.connect(to) {
            Ok(mut conn) => {
                let outcome =
                    run(device_a, &mut NoSave, &mut conn, true).map_err(|e| format!("{e:?}"));
                conn.finish();
                outcome
            }
            // A failed dial never reaches the other side: stop waiting.
            Err(error) => return (Err(format!("{error:?}")), Err("not reached".into())),
        };
        let responder = responder.join().unwrap();
        (initiator, responder)
    })
}

#[test]
fn two_devices_sync_over_iroh_dialed_by_their_device_keys() {
    let (mut desktop, mut laptop) = vault();
    desktop.replica.write(
        "Plan.md",
        Some(b"\xef\xbb\xbf# Plan\r\nno final newline".to_vec()),
    );
    laptop
        .replica
        .write("Ideas.md", Some(b"from the laptop\n".to_vec()));
    let (node_d, node_l) = (node(&desktop), node(&laptop));
    // The iroh identity is the device key: the roster is the address book.
    assert_eq!(node_l.address().key, laptop.member_key().0);
    let to = node_l.address();
    assert!(!to.direct.is_empty());
    let (first, second) = session((&mut desktop, &node_d), (&mut laptop, &node_l), &to);
    let (first, second) = (first.unwrap(), second.unwrap());
    assert_eq!(first.peer, laptop.member_key());
    assert_eq!(second.peer, desktop.member_key());
    assert_eq!(desktop.replica.view(), laptop.replica.view());
    assert_eq!(laptop.replica.view().len(), 2);
    node_d.close();
    node_l.close();
}

#[test]
fn dialing_a_key_that_is_not_at_the_address_fails() {
    let (mut desktop, mut laptop) = vault();
    let (node_d, node_l) = (node(&desktop), node(&laptop));
    let mut to = node_l.address();
    // The address is the laptop's, the key someone else's.
    to.key = pkm_mesh::membership::DeviceKey::generate().secret();
    to.key = Node::bind(to.key, "127.0.0.1:0".parse().unwrap(), None)
        .unwrap()
        .address()
        .key;
    let started = std::time::Instant::now();
    let (first, _) = session((&mut desktop, &node_d), (&mut laptop, &node_l), &to);
    assert!(first.is_err(), "{first:?}");
    assert!(started.elapsed().as_secs() < 30);
}

#[test]
fn a_device_of_another_vault_is_refused_over_iroh() {
    let (mut ours, _) = vault();
    let (mut theirs, _) = vault();
    let (node_o, node_t) = (node(&ours), node(&theirs));
    let to = node_t.address();
    let (first, second) = session((&mut ours, &node_o), (&mut theirs, &node_t), &to);
    assert!(
        first.as_ref().is_err_and(|e| e.contains("OtherVault")),
        "{first:?}"
    );
    assert!(
        second.as_ref().is_err_and(|e| e.contains("OtherVault")),
        "{second:?}"
    );
    let _ = SessionError::Protocol;
}

#[test]
fn the_channel_binding_is_shared_by_both_ends_and_new_for_each_connection() {
    use pkm_mesh::session::Conn;
    let (desktop, laptop) = vault();
    let (node_d, node_l) = (node(&desktop), node(&laptop));
    let to = node_l.address();
    let mut seen = Vec::new();
    for _ in 0..2 {
        let (ours, theirs) = std::thread::scope(|scope| {
            let accepting = scope.spawn(|| {
                let (mut conn, peer) = node_l.accept().unwrap();
                assert_eq!(peer, desktop.member_key().0);
                let hello = conn.recv().unwrap();
                assert_eq!(hello, b"hello");
                conn.send(b"back").unwrap();
                let binding = conn.binding();
                conn.finish();
                binding
            });
            let mut conn = node_d.connect(&to).unwrap();
            conn.send(b"hello").unwrap();
            assert_eq!(conn.recv().unwrap(), b"back");
            let binding = conn.binding();
            conn.finish();
            (binding, accepting.join().unwrap())
        });
        assert_eq!(ours, theirs);
        assert_ne!(ours, [0; 32]);
        seen.push(ours);
    }
    assert_ne!(seen[0], seen[1]);
}
