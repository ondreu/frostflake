//! The device map of a running service ([`pkm_mesh::map`]).

use pkm_mesh::map::{map_devices, this_removed};

pub use pkm_mesh::map::{ACTIVE_MIN_SECONDS, DeviceMap, MapDevice};

use crate::service::MeshStatus;

/// The map from a status snapshot, at `now`, with rounds every `interval`
/// seconds.
pub fn device_map(status: &MeshStatus, now: u64, interval: u64) -> DeviceMap {
    let state = match &status.last_round {
        None => "starting",
        Some(round) if round.result.is_err() => "error",
        Some(_) => "running",
    };
    DeviceMap {
        as_of: status.as_of,
        state,
        removal_unsaved: status.removal_unsaved,
        this_removed: this_removed(&status.devices),
        devices: map_devices(&status.devices, now, interval),
        guests: status.guests.clone(),
        links: status.links.clone(),
        last_round_at: status.last_round.as_ref().map(|round| round.at),
        next_round_at: status.next_round_at,
        writes: status.writes,
    }
}
