//! `pkm-mcp --mesh`: serverless sync between the user's own devices
//! (`pkm-mesh-native`), run inside the MCP process. Its status for agents
//! shows device names, short fingerprints, and times; never full keys,
//! addresses, relay URLs, or the state folder.

use pkm_mesh_native::{
    contacts::Via,
    service::MeshStatus,
    state::{DeviceStatus, DeviceView},
};
use serde_json::{Value, json};

/// How recently a device must have synced to count as seen.
const RECENT_SECONDS: u64 = 600;

fn fingerprint(device: &DeviceView) -> String {
    device.key.hex()[..16].to_owned()
}

fn transport(via: Via) -> &'static str {
    match via {
        Via::Lan => "lan",
        Via::Internet => "wan",
        Via::Relay => "relay",
    }
}

fn members(status: &MeshStatus) -> impl Iterator<Item = &DeviceView> {
    status
        .devices
        .iter()
        .filter(|device| device.status == DeviceStatus::Member)
}

/// `sync_status` for the mesh.
pub(crate) fn status(status: &MeshStatus, now: u64) -> Value {
    let this = status.devices.iter().find(|device| {
        device.status == DeviceStatus::ThisDevice || device.status == DeviceStatus::RemovedSelf
    });
    let removed_self = status
        .devices
        .iter()
        .any(|device| device.status == DeviceStatus::RemovedSelf);
    let members: Vec<Value> = members(status)
        .map(|device| {
            json!({
                "name": device.name,
                "fingerprint": fingerprint(device),
                "last_session_at": device.contact.as_ref().map(|contact| contact.last),
                "sessions": device.contact.as_ref().map_or(0, |contact| contact.sessions),
                "transport": device.contact.as_ref().map(|contact| transport(contact.via)),
            })
        })
        .collect();
    let (state, last_reconcile) = match &status.last_round {
        None => ("starting", Value::Null),
        Some(round) => match round.result {
            Ok((taken, written, shadowed)) => (
                "running",
                json!({"at": round.at, "taken": taken, "written": written, "shadowed": shadowed}),
            ),
            // The message may name paths outside the agent's scopes.
            Err(_) => (
                "error",
                json!({"at": round.at, "error": "reconcile_failed"}),
            ),
        },
    };
    json!({
        "mode": "mesh",
        "state": state,
        "as_of": status.as_of,
        "removed_self": removed_self,
        "this_device": this.map(|device| json!({
            "name": device.name,
            "fingerprint": fingerprint(device),
        })),
        "members": members,
        "last_reconcile": last_reconcile,
        "next_attempt_in": status.next_round_at.map(|at| at.saturating_sub(now)),
        "recent_conflicts": conflicts(status, 0),
        "pending_conflicts": status.pending_conflicts,
        "last_mesh_write_at": status.last_write_at(),
    })
}

/// Legacy conflict copies the mesh wrote since `since` (none any more:
/// conflicts pend as records), newest last.
fn conflicts(status: &MeshStatus, since: u64) -> Vec<Value> {
    status
        .recent_conflict_copies()
        .filter(|(at, _)| *at >= since)
        .map(|(at, copy)| {
            json!({
                "copy": copy,
                "note": pkm_mesh::copy_origin(copy),
                "at": at,
            })
        })
        .collect()
}

/// The `sync` field of a write result with the mesh: the write is saved
/// here and goes out in the next session with another device; it says
/// how recently the others were seen, and promises nothing more.
pub(crate) fn write(status: &MeshStatus, now: u64) -> Value {
    let since = now.saturating_sub(RECENT_SECONDS);
    let seen = members(status)
        .filter(|device| device.contact.as_ref().is_some_and(|c| c.last >= since))
        .count();
    let last = members(status)
        .filter_map(|device| device.contact.as_ref().map(|contact| contact.last))
        .max();
    let message = format!(
        "Saved on this device and queued for the mesh; {seen} other device(s) synced in the last \
         10 minutes; {}.",
        match last {
            Some(at) => format!("last successful session at {at} (Unix time)"),
            None => "no session with another device yet".into(),
        }
    );
    let mut value = json!({
        "mode": "mesh",
        "pending": true,
        "members_seen_recently": seen,
        "last_session_at": last,
        "message": message,
    });
    let warning = if matches!(&status.last_round, Some(round) if round.result.is_err()) {
        Some(
            "The mesh could not read or write the vault folder on its last round: this write is \
             saved on this device only for now. Tell the user; sync_status has the state.",
        )
    } else if members(status).next().is_none() {
        Some("This vault has no other device yet: the write stays on this device.")
    } else if seen == 0 {
        Some(
            "No other device of this vault synced in the last 10 minutes: the write reaches \
             them when one is back.",
        )
    } else {
        None
    };
    if let Some(warning) = warning {
        value["warning"] = warning.into();
    }
    let recent = conflicts(status, since);
    if !recent.is_empty() {
        value["recent_conflicts"] = recent.into();
    }
    if !status.pending_conflicts.is_empty() {
        value["pending_conflicts"] = json!(status.pending_conflicts);
    }
    value
}
