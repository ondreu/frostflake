//! A device that keeps running: sessions over any connection, each
//! reconciling the vault folder before and after. Shared by the tools for
//! the local network (TCP with Noise) and the internet (iroh).

use std::sync::{Arc, Mutex, MutexGuard, TryLockError};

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

/// The device a session was with, and what both had at its end.
pub struct Met {
    pub peer: pkm_mesh::MemberKey,
    pub frontier: pkm_mesh::Frontier,
    pub roster: std::collections::BTreeSet<pkm_mesh::membership::OpId>,
}

/// One session over an open connection, reconciling before and after;
/// failures are printed and the device carries on (peers come and go).
/// Returns what the reconciles did, for a running device's status, and the
/// device it was with when it completed.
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
) -> (Vec<Report>, Option<Met>) {
    // No admission gate: with `Arc`-shared contents a snapshot clone is
    // index-sized, and every admission scheme tried here (global quota,
    // per-peer slots) starved mutual dials in testing — each side's
    // outgoing session held the slot its incoming responder needed.
    // Duplicate simultaneous sessions with one peer are wasteful but
    // correct: entries dedupe on receive and merge back by prefix.
    let mut reports = Vec::new();
    let result = (|| {
        // Brief lock: reconcile (edits made since the last pass go out in
        // this session) and snapshot the device for the session.
        let (mut snapshot, members, meeting) = {
            let mut state = wait_briefly(state).ok_or("busy with another session; try again")?;
            reports.push(report(&mut state, vault, "before a session", log)?);
            state.members.set(&state.device.roster);
            let meeting = state.applied.meets();
            (
                state.device.session_snapshot(),
                Arc::clone(&state.members),
                meeting,
            )
        };
        let known = snapshot.roster.ids();
        // Unlocked: the session proper. `NoSave` only frames in memory;
        // nothing the clone sends was not already durable on the live
        // device at snapshot time, and what it receives becomes durable
        // at merge-back below, before it can leave again.
        // Membership recheck each round: if the live device has learned
        // the peer was removed since the snapshot, stop sending.
        let gate = |peer: &pkm_mesh::MemberKey| members.is_member(peer);
        let outcome = pkm_mesh::session::run_gated(
            &mut snapshot,
            &mut pkm_mesh::session::NoSave,
            conn,
            initiator,
            &gate,
        );
        // A removal among what came waits for a list of members that is on
        // its way to the user's server.
        let _turn = if snapshot.roster.ids() == known {
            None
        } else {
            Some(members.turn(&|| true).ok_or("the app closes")?)
        };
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
            let received = state.device.roster.receive(&ops);
            members.set(&state.device.roster);
            received.map_err(|error| format!("merge back roster: {error:?}"))?;
            state.device.refresh_cutoffs();
            state.device.replica.take_answers(&snapshot.replica);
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
            state.applied.met(meeting);
            if let Err(error) = state.record_contact(outcome.peer, via, &outcome) {
                log(&format!("contacts not saved: {error}"));
            }
            outcome
        };
        Ok::<_, String>((outcome, snapshot.replica.frontier(), snapshot.roster.ids()))
    })();
    let met = match result {
        Ok((outcome, frontier, roster)) => {
            log(&format!(
                "synced with {}: {} received, {} sent",
                outcome.peer.hex(),
                outcome.received,
                outcome.sent
            ));
            Some(Met {
                peer: outcome.peer,
                frontier,
                roster,
            })
        }
        Err(message) => {
            log(&format!("session failed: {message}"));
            None
        }
    };
    (reports, met)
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
