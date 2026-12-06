//! A device that keeps running: sessions over any connection, each
//! reconciling the vault folder before and after. Shared by the tools for
//! the local network (TCP with Noise) and the internet (iroh).

use std::sync::{Mutex, MutexGuard, TryLockError};

use pkm_mesh::session::Conn;
use pkm_vault_fs::Vault;

use crate::{contacts::Via, state::MeshState};

/// Takes the folder's edits in and writes the mesh's view out, printing
/// what happened.
pub fn report(state: &mut MeshState, vault: &Vault, when: &str) -> Result<(), String> {
    let report = state
        .reconcile(vault)
        .map_err(|error| format!("reconcile {when}: {error:?}"))?;
    println!(
        "reconciled {when}: {} taken, {} written, {} shadowed",
        report.taken.len(),
        report.written.len(),
        report.shadowed.len()
    );
    Ok(())
}

/// The state, if it becomes free within a second.
fn wait_briefly(state: &Mutex<MeshState>) -> Option<MutexGuard<'_, MeshState>> {
    for _ in 0..50 {
        match state.try_lock() {
            Ok(guard) => return Some(guard),
            Err(TryLockError::Poisoned(poisoned)) => return Some(poisoned.into_inner()),
            Err(TryLockError::WouldBlock) => {
                std::thread::sleep(std::time::Duration::from_millis(20))
            }
        }
    }
    None
}

/// One session over an open connection, reconciling before and after;
/// failures are printed and the device carries on (peers come and go).
pub fn session(
    state: &Mutex<MeshState>,
    vault: &Vault,
    conn: &mut dyn Conn,
    initiator: bool,
    via: Via,
) {
    let result = (|| {
        let mut state = if initiator {
            state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
        } else {
            // This device may itself be in a session with the peer that is
            // connecting, each waiting on the other: an incoming session
            // waits a moment and then gives way.
            wait_briefly(state).ok_or("busy with another session; try again")?
        };
        // Edits made since the last reconcile go out in this session.
        report(&mut state, vault, "before a session")?;
        let outcome = state
            .sync_over(conn, initiator)
            .map_err(|error| format!("{error:?}"))?;
        report(&mut state, vault, "after a session")?;
        // Checked at the end: a connection that started on the relay may
        // have moved to a direct path by now.
        let via = if conn.through_relay() {
            Via::Relay
        } else {
            via
        };
        if let Err(error) = state.record_contact(outcome.peer, via, &outcome) {
            println!("contacts not saved: {error}");
        }
        Ok::<_, String>(outcome)
    })();
    match result {
        Ok(outcome) => println!(
            "synced with {}: {} received, {} sent",
            outcome.peer.hex(),
            outcome.received,
            outcome.sent
        ),
        Err(message) => println!("session failed: {message}"),
    }
}

/// The pause between rounds: `interval` seconds and up to half a second
/// at random, so two devices that dial each other at the same moment
/// drift apart.
pub fn pause(interval: u64) {
    let mut jitter = [0u8; 2];
    getrandom::fill(&mut jitter).ok();
    let jitter = u64::from(u16::from_be_bytes(jitter)) % 500;
    std::thread::sleep(std::time::Duration::from_millis(interval * 1000 + jitter));
}
