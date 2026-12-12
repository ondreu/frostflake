//! The sealed setup envelope is readable only by the other end of the
//! PAKE channel, and only on the same channel binding.

use std::sync::mpsc::{Receiver, Sender, channel};

use pkm_pairing::{Conn, PairingSecrets, Pake, PakeError, establish};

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

fn pipes(a: [u8; 32], b: [u8; 32]) -> (Pipe, Pipe) {
    let (a_tx, b_rx) = channel();
    let (b_tx, a_rx) = channel();
    (
        Pipe {
            tx: a_tx,
            rx: a_rx,
            binding: a,
        },
        Pipe {
            tx: b_tx,
            rx: b_rx,
            binding: b,
        },
    )
}

fn exchange(bindings: ([u8; 32], [u8; 32])) -> (Pake, Pake) {
    let (mut member, mut newcomer) = pipes(bindings.0, bindings.1);
    std::thread::scope(|scope| {
        let member = scope.spawn(move || establish(&mut member, "042917", false));
        let newcomer = scope.spawn(move || establish(&mut newcomer, "042917", true));
        (
            member.join().unwrap().unwrap(),
            newcomer.join().unwrap().unwrap(),
        )
    })
}

fn secrets() -> PairingSecrets {
    PairingSecrets {
        vault_id: "vault-1".into(),
        server_content_key: [3; 32],
        device_token: "a".repeat(64),
                root_signing_public: None,
        session: None,
    }
}

#[test]
fn the_envelope_opens_only_for_the_other_side() {
    let (member, newcomer) = exchange(([7; 32], [7; 32]));
    let sealed = member.seal_secrets(&secrets()).unwrap();
    let opened = newcomer.open_secrets(&sealed).unwrap();
    assert_eq!(opened.vault_id, "vault-1");
    assert_eq!(opened.server_content_key, [3; 32]);
    assert_eq!(opened.device_token.len(), 64);
    let mut tampered = sealed;
    let last = tampered.len() - 1;
    tampered[last] ^= 1;
    assert!(member.open_secrets(&tampered).is_err());
}

#[test]
fn the_envelope_is_bound_to_the_channel() {
    let (member, newcomer) = exchange(([1; 32], [2; 32]));
    let sealed = member.seal_secrets(&secrets()).unwrap();
    assert!(matches!(
        newcomer.open_secrets(&sealed),
        Err(pkm_pairing::EnvelopeError::Invalid)
    ));
}

#[test]
fn a_wrong_code_is_detected_at_the_tag_not_at_spake2() {
    let (mut member, mut newcomer) = pipes([7; 32], [7; 32]);
    let (member_pake, newcomer_pake) = std::thread::scope(|scope| {
        let member = scope.spawn(move || establish(&mut member, "000000", false));
        let newcomer = scope.spawn(move || establish(&mut newcomer, "111111", true));
        (
            member.join().unwrap().unwrap(),
            newcomer.join().unwrap().unwrap(),
        )
    });
    let message = newcomer_pake.seal(pkm_pairing::JOINER, b"Browser");
    match member_pake.open(pkm_pairing::JOINER, &message) {
        Err(PakeError::WrongCode) => {}
        _ => panic!("a different code produced a valid tag"),
    }
}

#[test]
fn a_session_grant_travels_inside_the_envelope() {
    let (member, newcomer) = exchange(([7; 32], [7; 32]));
    let mut granted = secrets();
    granted.session = Some(pkm_pairing::SessionGrant {
        device_id: "d".repeat(32),
        expires_at: 1_800_028_800,
        read_only: true,
        bootstrap: Some(r#"{"profile":"journal"}"#.into()),
    });
    let sealed = member.seal_secrets(&granted).unwrap();
    let opened = newcomer.open_secrets(&sealed).unwrap();
    let session = opened.session.expect("the grant is kept");
    assert_eq!(session.expires_at, 1_800_028_800);
    assert!(session.read_only);
    assert_eq!(
        session.bootstrap.as_deref(),
        Some(r#"{"profile":"journal"}"#)
    );
    // A durable device's envelope has no grant.
    let plain = member.seal_secrets(&secrets()).unwrap();
    assert!(newcomer.open_secrets(&plain).unwrap().session.is_none());
}
