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

use pkm_pairing::{JOINER, MEMBER, PakeError, WRONG_CODE, acceptable, establish};

pub use pkm_pairing::{MAX_NAME, new_code};

use crate::{
    Device, MembershipError,
    membership::{DeviceKey, MemberKey, Op, RosterError, Signer},
    session::Conn,
    store::{Reader, put_bytes, put_op},
};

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

impl From<PakeError> for PairError {
    fn from(error: PakeError) -> Self {
        match error {
            PakeError::Io(error) => Self::Io(error),
            PakeError::Protocol => Self::Protocol,
            PakeError::WrongCode => Self::WrongCode,
        }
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
    join_with_server_key(conn, code, name, key).map(|(device, _)| device)
}

/// The new device's side, returning the server content key when the member
/// sent it (pairing response version 2). Version 1 responses still work.
pub fn join_with_server_key(
    conn: &mut dyn Conn,
    code: &str,
    name: &str,
    key: DeviceKey,
) -> Result<(Device, Option<[u8; 32]>), PairError> {
    if !acceptable(name) {
        return Err(PairError::Protocol);
    }
    let pake = establish(conn, code, true)?;
    let mut body = key.member_key().0.to_vec();
    put_bytes(&mut body, name.as_bytes());
    conn.send(&pake.seal(JOINER, &body))?;
    let answer = conn.recv()?;
    if answer == WRONG_CODE {
        return Err(PairError::WrongCode);
    }
    let body = pake.open(MEMBER, &answer)?;
    let mut reader = Reader(body);
    match reader.u8() {
        Some(0) if reader.0.is_empty() => Err(PairError::Declined),
        Some(1) => {
            let create = reader.op().ok_or(PairError::Protocol)?;
            if !reader.0.is_empty() {
                return Err(PairError::Protocol);
            }
            Device::joining_with(create, key)
                .map(|device| (device, None))
                .map_err(PairError::Roster)
        }
        Some(2) => {
            let create = reader.op().ok_or(PairError::Protocol)?;
            let server_key: [u8; 32] = reader
                .take(32)
                .ok_or(PairError::Protocol)?
                .try_into()
                .map_err(|_| PairError::Protocol)?;
            if !reader.0.is_empty() {
                return Err(PairError::Protocol);
            }
            Device::joining_with(create, key)
                .map(|device| (device, Some(server_key)))
                .map_err(PairError::Roster)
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
    host_with_server_key(device, conn, code, None, approve)
}

/// The member side, optionally including the server content key in the
/// sealed response. The response uses version 2 when a key is present.
pub fn host_with_server_key(
    device: &mut Device,
    conn: &mut dyn Conn,
    code: &str,
    server_key: Option<[u8; 32]>,
    approve: &mut dyn FnMut(&str, &MemberKey) -> Option<String>,
) -> Result<MemberKey, PairError> {
    device.check_member().map_err(|_| PairError::NotAMember)?;
    let pake = establish(conn, code, false)?;
    let message = conn.recv()?;
    let body = match pake.open(JOINER, &message) {
        Err(PakeError::WrongCode) => {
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
        conn.send(&pake.seal(MEMBER, &[0]))?;
        return Err(PairError::Declined);
    };
    device
        .approve(joining, &name)
        .map_err(|MembershipError::NotAMember(_)| PairError::NotAMember)?;
    let create: &Op = device.roster.create_op();
    let mut body = vec![if server_key.is_some() { 2 } else { 1 }];
    put_op(&mut body, create);
    if let Some(server_key) = server_key {
        body.extend_from_slice(&server_key);
    }
    conn.send(&pake.seal(MEMBER, &body))?;
    Ok(joining)
}
