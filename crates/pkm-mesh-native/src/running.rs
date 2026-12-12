//! A device that keeps running: sessions over any connection, each
//! reconciling the vault folder before and after. Shared by the tools for
//! the local network (TCP with Noise) and the internet (iroh).

use std::sync::{Mutex, MutexGuard, TryLockError};

use pkm_mesh::{disk::Report, session::Conn};
use pkm_vault_fs::Vault;

use crate::{contacts::Via, state::MeshState};

/// Where a running device reports what it does: the terminal for the
/// tools, standard error inside `pkm-mcp` (whose standard output carries
/// the MCP protocol).
pub type Log<'a> = &'a (dyn Fn(&str) + Sync);

/// Takes the folder's edits in and writes the mesh's view out, logging
/// what happened.
pub fn report(
    state: &mut MeshState,
    vault: &Vault,
    when: &str,
    log: Log,
) -> Result<Report, String> {
    let report = state
        .reconcile(vault)
        .map_err(|error| format!("reconcile {when}: {error:?}"))?;
    log(&format!(
        "reconciled {when}: {} taken, {} written, {} shadowed",
        report.taken.len(),
        report.written.len(),
        report.shadowed.len()
    ));
    Ok(report)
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
/// Returns what the reconciles did, for a running device's status.
///
/// The session itself runs on a snapshot clone WITHOUT holding the state
/// lock (bug B1): holding it across a long transfer — reconcile, network,
/// reconcile — starved every other session on the device, which then
/// failed busy/EOF/reset in a storm while histories took minutes to move.
/// Sessions are append-only exchanges, so the clone merges back under a
/// brief lock afterwards whatever the outcome was (entries landed before a
/// drop are kept, exactly as saving after each receive kept them before).
/// A gate rechecked each history round aborts the sends if the live device
/// has since learned the peer was removed.
pub fn session(
    state: &Mutex<MeshState>,
    vault: &Vault,
    conn: &mut dyn Conn,
    initiator: bool,
    via: Via,
    log: Log,
) -> Vec<Report> {
    // Snapshot-session admission is per peer, checked inside the session
    // (the peer's key is proven by its hello): at most a few sessions at
    // once on this device, and never two with the same peer. Admission is
    // try-only (see `MeshState::session_gate`).
    let gate = {
        let state = lock_blocking(state);
        std::sync::Arc::clone(&state.session_gate)
    };
    let admitted: std::cell::Cell<Option<bool>> = std::cell::Cell::new(None);
    let admitted_peer: std::cell::Cell<Option<String>> = std::cell::Cell::new(None);
    let mut reports = Vec::new();
    let result = (|| {
        // Brief lock: reconcile (edits made since the last pass go out in
        // this session) and snapshot the device for the session.
        let mut snapshot = {
            let mut state = wait_briefly(state).ok_or("busy with another session; try again")?;
            reports.push(report(&mut state, vault, "before a session", log)?);
            state.device.session_snapshot()
        };
        // Unlocked: the session proper. `NoSave` only frames in memory;
        // nothing the clone sends was not already durable on the live
        // device at snapshot time, and what it receives becomes durable
        // at merge-back below, before it can leave again.
        let gate = |peer: &pkm_mesh::MemberKey| {
            // Admission on the first history round (peer key proven by
            // now); the membership recheck follows on every round.
            if admitted.get().is_none() {
                let key = peer.hex();
                let ok = gate.try_acquire(&key);
                admitted_peer.set(Some(key));
                admitted.set(Some(ok));
            }
            admitted.get().unwrap_or(false)
                && (match state.try_lock() {
                    Ok(guard) => guard.device.roster.is_member(peer),
                    Err(TryLockError::Poisoned(poisoned)) => {
                        poisoned.into_inner().device.roster.is_member(peer)
                    }
                    Err(TryLockError::WouldBlock) => true,
                })
        };
        let outcome = pkm_mesh::session::run_gated(
            &mut snapshot,
            &mut pkm_mesh::session::NoSave,
            conn,
            initiator,
            &gate,
        );
        // Brief lock: merge back what the session exchanged, make it
        // durable, then reconcile so the folder shows it.
        let outcome = {
            let mut state = lock_blocking(state);
            let entries = snapshot
                .replica
                .missing_for(&state.device.replica.frontier());
            state
                .device
                .replica
                .receive(&entries)
                .map_err(|error| format!("merge back: {error:?}"))?;
            let ops = snapshot.roster.missing_for(&state.device.roster.ids());
            state
                .device
                .roster
                .receive(&ops)
                .map_err(|error| format!("merge back roster: {error:?}"))?;
            state.device.refresh_cutoffs();
            state
                .flush()
                .map_err(|error| format!("merge back save: {error}"))?;
            reports.push(report(&mut state, vault, "after a session", log)?);
            let outcome = outcome.map_err(|error| format!("{error:?}"))?;
            // Checked at the end: a connection that started on the relay
            // may have moved to a direct path by now.
            let via = if conn.through_relay() {
                Via::Relay
            } else {
                via
            };
            if let Err(error) = state.record_contact(outcome.peer, via, &outcome) {
                log(&format!("contacts not saved: {error}"));
            }
            outcome
        };
        Ok::<_, String>(outcome)
    })();
    match result {
        Ok(outcome) => log(&format!(
            "synced with {}: {} received, {} sent",
            outcome.peer.hex(),
            outcome.received,
            outcome.sent
        )),
        Err(message) => log(&format!("session failed: {message}")),
    }
    if let Some(peer) = admitted_peer.take() {
        gate.release(&peer);
    }
    reports
}

/// The state lock, blocking: used only when this session holds nothing the
/// holder could wait on (the connection is idle by then).
fn lock_blocking(state: &Mutex<MeshState>) -> MutexGuard<'_, MeshState> {
    state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The pause between rounds: `interval` seconds and up to half a second
/// at random, so two devices that dial each other at the same moment
/// drift apart.
pub fn pause(interval: u64) {
    std::thread::sleep(pause_length(interval));
}

/// The interval with up to half a second of jitter, so devices that start
/// together do not dial each other at the same moment forever.
pub fn pause_length(interval: u64) -> std::time::Duration {
    let mut jitter = [0u8; 2];
    getrandom::fill(&mut jitter).ok();
    let jitter = u64::from(u16::from_be_bytes(jitter)) % 500;
    std::time::Duration::from_millis(interval * 1000 + jitter)
}
