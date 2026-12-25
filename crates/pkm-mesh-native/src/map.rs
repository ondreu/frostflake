//! The device map for Settings → Sync: every device the vault has named,
//! as this device sees it. Names, short fingerprints, who admitted each
//! device, and this device's last session with it; never full keys,
//! addresses, relay URLs, or the state folder.

use pkm_mesh::MemberKey;
use serde::Serialize;

use crate::{
    contacts::Via,
    service::MeshStatus,
    state::{DeviceStatus, DeviceView},
};

/// One device on the map.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct MapDevice {
    pub name: String,
    /// The first 16 hex digits of its key, to tell same-named devices apart.
    pub fingerprint: String,
    /// `this`, `member`, or `removed`.
    pub status: &'static str,
    /// The name of the device that admitted it; `None` for the first device
    /// (admitted by the recovery kit) and for removed devices.
    pub added_by: Option<String>,
    /// Fingerprints of the members it admitted, directly or through one it
    /// admitted: removing a stolen device offers to remove these too. Never
    /// this device, nor anything that came in through this device.
    pub added: Vec<String>,
    /// When this device last completed a session with it (Unix seconds).
    pub last_session_at: Option<u64>,
    pub sessions: u64,
    /// How that session went: `lan`, `internet`, or `relay`.
    pub via: Option<&'static str>,
    /// A member whose last session with this device is recent: within two
    /// rounds, and never less than [`ACTIVE_MIN_SECONDS`].
    pub active: bool,
}

/// The map as a whole.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DeviceMap {
    pub as_of: u64,
    /// `starting` before the first round, `running`, or `error` when the
    /// last round could not read or write the vault folder.
    pub state: &'static str,
    /// This device itself was removed: it gets nothing new and cannot add
    /// or remove devices.
    pub this_removed: bool,
    /// A removal made on this device could not be saved yet.
    pub removal_unsaved: bool,
    /// This device first, then members, then removed devices, each by name.
    pub devices: Vec<MapDevice>,
    pub last_round_at: Option<u64>,
    pub next_round_at: Option<u64>,
    /// Files the mesh has written here since it started: moves exactly when
    /// what the app shows may be out of date.
    pub writes: u64,
}

/// The shortest window that counts as active, for short intervals.
pub const ACTIVE_MIN_SECONDS: u64 = 60;

fn fingerprint(device: &DeviceView) -> String {
    device.key.hex()[..16].to_owned()
}

/// The members `device` admitted, following their own additions, without
/// going through this device.
fn added(status: &MeshStatus, device: MemberKey) -> Vec<String> {
    let mut found = Vec::new();
    let mut admitters = vec![device];
    while let Some(admitter) = admitters.pop() {
        for view in &status.devices {
            if view.status == DeviceStatus::Member
                && view.added_by == Some(admitter)
                && view.key != device
                && !found.contains(&view.key)
            {
                found.push(view.key);
                admitters.push(view.key);
            }
        }
    }
    let mut out: Vec<String> = found.iter().map(|key| key.hex()[..16].to_owned()).collect();
    out.sort();
    out
}

fn via(via: Via) -> &'static str {
    match via {
        Via::Lan => "lan",
        Via::Internet => "internet",
        Via::Relay => "relay",
    }
}

/// The map from a status snapshot, at `now`, with rounds every `interval`
/// seconds.
pub fn device_map(status: &MeshStatus, now: u64, interval: u64) -> DeviceMap {
    let window = interval.saturating_mul(2).max(ACTIVE_MIN_SECONDS);
    let name_of = |key| {
        status
            .devices
            .iter()
            .find(|device| device.key == key)
            .map_or_else(
                || format!("an unknown device ({})", &key.hex()[..16]),
                |device| device.name.clone(),
            )
    };
    let mut devices: Vec<MapDevice> = status
        .devices
        .iter()
        .map(|device| {
            let contact = device.contact.as_ref();
            let last = contact.map(|contact| contact.last);
            MapDevice {
                name: device.name.clone(),
                fingerprint: fingerprint(device),
                status: match device.status {
                    DeviceStatus::ThisDevice => "this",
                    DeviceStatus::Member => "member",
                    DeviceStatus::Removed => "removed",
                    DeviceStatus::RemovedSelf => "removed",
                },
                added_by: device.added_by.map(name_of),
                added: match device.status {
                    DeviceStatus::Member => added(status, device.key),
                    _ => Vec::new(),
                },
                last_session_at: last,
                sessions: contact.map_or(0, |contact| contact.sessions),
                via: contact.map(|contact| via(contact.via)),
                active: device.status == DeviceStatus::Member
                    && last.is_some_and(|last| now.saturating_sub(last) <= window),
            }
        })
        .collect();
    let rank = |status: &str| match status {
        "this" => 0,
        "member" => 1,
        _ => 2,
    };
    devices.sort_by(|a, b| {
        (rank(a.status), a.name.to_lowercase(), &a.fingerprint).cmp(&(
            rank(b.status),
            b.name.to_lowercase(),
            &b.fingerprint,
        ))
    });
    let state = match &status.last_round {
        None => "starting",
        Some(round) if round.result.is_err() => "error",
        Some(_) => "running",
    };
    DeviceMap {
        as_of: status.as_of,
        state,
        removal_unsaved: status.removal_unsaved,
        this_removed: status
            .devices
            .iter()
            .any(|device| device.status == DeviceStatus::RemovedSelf),
        devices,
        last_round_at: status.last_round.as_ref().map(|round| round.at),
        next_round_at: status.next_round_at,
        writes: status.writes,
    }
}
