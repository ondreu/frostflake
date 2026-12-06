//! Pairing a new device with a short code and approval on screen.
//!
//! A member device shows a six-digit code; the new device's user types it.
//! The two run SPAKE2 with the code as the password over any [`Conn`], so
//! the code never crosses the connection and someone who watches or relays
//! the traffic learns nothing they can test offline. Someone who connects
//! instead gets exactly one guess: the member device ends the pairing on a
//! wrong code, and the code is never used again.
//!
//! After the key exchange:
//!
//! 1. The new device sends its device key and proposed name, with a tag
//!    (HMAC with the exchanged key over the channel binding and the
//!    message) that proves it knew the code.
//! 2. The member device checks the tag, asks its user to approve the named
//!    device, and on approval records the approval and answers with the
//!    vault's create operation, tagged the same way; on refusal it answers
//!    with a tagged refusal.
//!
//! The caller then runs a [`crate::session`] over the same connection, so
//! the new device receives the membership (and its approval) and the vault
//! straight away.

use hmac::{Hmac, Mac};
use sha2::Sha256;
use spake2::{Ed25519Group, Identity, Password, Spake2};

use crate::{
    Device, NotAMember,
    membership::{DeviceKey, MemberKey, Op, RosterError, Signer},
    session::Conn,
    store::{Reader, put_bytes, put_op},
};

/// The longest device name a new device may propose, in bytes.
pub const MAX_NAME: usize = 64;

const JOINER: &[u8] = b"pkm-mesh pairing v1: new device";
const MEMBER: &[u8] = b"pkm-mesh pairing v1: member device";
/// What the member device sends, untagged, when the new device's tag is
/// wrong (it cannot tag it: the two keys differ). Anyone on the path could
/// send it too, but it can only end a pairing, which they can anyway.
const WRONG_CODE: &[u8] = b"pkm-mesh pairing v1: wrong code";

#[derive(Debug)]
pub enum PairError {
    Io(std::io::Error),
    /// A message that does not parse or comes out of order.
    Protocol,
    /// The two sides used different codes (or someone guessed): the tag
    /// does not match. The code is used up either way.
    WrongCode,
    /// The member device's user did not approve.
    Declined,
    /// The approving device is no longer a member itself.
    NotAMember,
    Roster(RosterError),
}

impl From<std::io::Error> for PairError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

/// A name the member device's user can be shown safely: not empty, not
/// too long, and without control characters (which could rewrite a
/// terminal or a dialog).
fn acceptable(name: &str) -> bool {
    !name.trim().is_empty() && name.len() <= MAX_NAME && !name.chars().any(char::is_control)
}

/// A fresh six-digit code, as text (`"042917"`).
pub fn new_code() -> String {
    loop {
        let mut bytes = [0u8; 4];
        getrandom::fill(&mut bytes).expect("the system random generator works");
        let value = u32::from_be_bytes(bytes);
        // Reject the top sliver so every code is equally likely.
        if value < u32::MAX - u32::MAX % 1_000_000 {
            return format!("{:06}", value % 1_000_000);
        }
    }
}

/// The system random generator for SPAKE2.
struct SystemRng;

impl rand_core::RngCore for SystemRng {
    fn next_u32(&mut self) -> u32 {
        rand_core::impls::next_u32_via_fill(self)
    }
    fn next_u64(&mut self) -> u64 {
        rand_core::impls::next_u64_via_fill(self)
    }
    fn fill_bytes(&mut self, dest: &mut [u8]) {
        getrandom::fill(dest).expect("the system random generator works");
    }
    fn try_fill_bytes(&mut self, dest: &mut [u8]) -> Result<(), rand_core::Error> {
        self.fill_bytes(dest);
        Ok(())
    }
}

impl rand_core::CryptoRng for SystemRng {}

/// Runs SPAKE2 and returns the shared key; the new device starts.
fn exchange(conn: &mut dyn Conn, code: &str, joiner: bool) -> Result<Vec<u8>, PairError> {
    let password = Password::new(code.trim().as_bytes());
    let (ids_a, ids_b) = (Identity::new(JOINER), Identity::new(MEMBER));
    let (state, message) = if joiner {
        Spake2::<Ed25519Group>::start_a_with_rng(&password, &ids_a, &ids_b, SystemRng)
    } else {
        Spake2::<Ed25519Group>::start_b_with_rng(&password, &ids_a, &ids_b, SystemRng)
    };
    let theirs = if joiner {
        conn.send(&message)?;
        conn.recv()?
    } else {
        let theirs = conn.recv()?;
        conn.send(&message)?;
        theirs
    };
    // A malformed point is as good as a wrong code: nothing is learned.
    state.finish(&theirs).map_err(|_| PairError::WrongCode)
}

fn tag(key: &[u8], role: &[u8], binding: &[u8; 32], body: &[u8]) -> [u8; 32] {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(role);
    mac.update(binding);
    mac.update(body);
    mac.finalize().into_bytes().into()
}

fn check(key: &[u8], role: &[u8], binding: &[u8; 32], body: &[u8], got: &[u8]) -> bool {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(role);
    mac.update(binding);
    mac.update(body);
    mac.verify_slice(got).is_ok()
}

/// A tagged message: the tag, then the body.
fn tagged(key: &[u8], role: &[u8], binding: &[u8; 32], body: Vec<u8>) -> Vec<u8> {
    let mut out = tag(key, role, binding, &body).to_vec();
    out.extend(body);
    out
}

fn untag<'a>(
    key: &[u8],
    role: &[u8],
    binding: &[u8; 32],
    message: &'a [u8],
) -> Result<&'a [u8], PairError> {
    if message.len() < 32 {
        return Err(PairError::Protocol);
    }
    let (got, body) = message.split_at(32);
    if check(key, role, binding, body, got) {
        Ok(body)
    } else {
        Err(PairError::WrongCode)
    }
}

/// The new device's side: proves it knows `code`, proposes `name`, and on
/// approval returns the device built from `key` and the vault's create
/// operation. The caller saves it, then runs a session as the initiator.
pub fn join(
    conn: &mut dyn Conn,
    code: &str,
    name: &str,
    key: DeviceKey,
) -> Result<Device, PairError> {
    if !acceptable(name) {
        return Err(PairError::Protocol);
    }
    let shared = exchange(conn, code, true)?;
    let binding = conn.binding();
    let mut body = key.member_key().0.to_vec();
    put_bytes(&mut body, name.as_bytes());
    conn.send(&tagged(&shared, JOINER, &binding, body))?;
    let answer = conn.recv()?;
    if answer == WRONG_CODE {
        return Err(PairError::WrongCode);
    }
    let body = untag(&shared, MEMBER, &binding, &answer)?;
    let mut reader = Reader(body);
    match reader.u8() {
        Some(0) if reader.0.is_empty() => Err(PairError::Declined),
        Some(1) => {
            let create = reader.op().ok_or(PairError::Protocol)?;
            if !reader.0.is_empty() {
                return Err(PairError::Protocol);
            }
            Device::joining_with(create, key).map_err(PairError::Roster)
        }
        _ => Err(PairError::Protocol),
    }
}

/// The member device's side: checks that the other side knows `code`,
/// asks `approve` (the user, on screen) with the proposed name and device
/// key, and records the approval under the name it returns (`None`
/// declines). Returns the approved device's key; the caller saves, then
/// runs a session as the responder.
pub fn host(
    device: &mut Device,
    conn: &mut dyn Conn,
    code: &str,
    approve: &mut dyn FnMut(&str, &MemberKey) -> Option<String>,
) -> Result<MemberKey, PairError> {
    device.check_member().map_err(|_| PairError::NotAMember)?;
    let shared = exchange(conn, code, false)?;
    let binding = conn.binding();
    let message = conn.recv()?;
    let body = match untag(&shared, JOINER, &binding, &message) {
        Err(PairError::WrongCode) => {
            // Tell the new device, so its user sees why; ignore a failure.
            let _ = conn.send(WRONG_CODE);
            return Err(PairError::WrongCode);
        }
        other => other?,
    };
    let mut reader = Reader(body);
    let (Some(joining), Some(name)) = (reader.key(), reader.text()) else {
        return Err(PairError::Protocol);
    };
    if !reader.0.is_empty() || !acceptable(&name) {
        return Err(PairError::Protocol);
    }
    let Some(name) = approve(&name, &joining) else {
        conn.send(&tagged(&shared, MEMBER, &binding, vec![0]))?;
        return Err(PairError::Declined);
    };
    device
        .approve(joining, &name)
        .map_err(|NotAMember(_)| PairError::NotAMember)?;
    let create: &Op = device.roster.create_op();
    let mut body = vec![1];
    put_op(&mut body, create);
    conn.send(&tagged(&shared, MEMBER, &binding, body))?;
    Ok(joining)
}
