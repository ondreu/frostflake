//! The device map for Settings → Sync: every device the vault has named,
//! as this device sees it. Names, short fingerprints, who admitted each
//! device, and this device's last session with it; never full keys,
//! addresses, relay URLs, or the state folder.

use serde::Serialize;

use crate::{
    Device, MemberKey, MembershipError,
    contacts::{Contact, Contacts},
    guest::GuestView,
    link::LinkView,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeviceStatus {
    ThisDevice,
    Member,
    /// Removed from the vault (shown in grey on the map).
    Removed,
    /// This device itself was removed by the mesh (B3): it has learned
    /// of its removal and shows itself as removed, never as an active
    /// member. Only for this device when it is named in the roster and
    /// no longer a member; a not-yet-approved joining device reads
    /// `ThisDevice` instead.
    RemovedSelf,
}

/// One device on the device map.
#[derive(Clone, Debug)]
pub struct DeviceView {
    pub key: MemberKey,
    pub name: String,
    pub status: DeviceStatus,
    /// Who admitted it; `None` for the recovery kit (or a removed device).
    pub added_by: Option<MemberKey>,
    /// This device's last completed session with it, if any.
    pub contact: Option<Contact>,
    /// It wants to be called only every so many seconds ([`crate::pace`]);
    /// 0 when it does not mind.
    pub quiet: u64,
}

/// Every device the vault has named: this one, the members, and removed
/// ones, with what this device saw of each.
pub fn views(device: &Device, contacts: &Contacts) -> Vec<DeviceView> {
    let members = device.roster.members();
    let me = device.member_key();
    device
        .roster
        .named()
        .into_iter()
        .map(|(key, name)| {
            let member = members.get(&key);
            DeviceView {
                key,
                name: member.map_or(name, |member| member.name.clone()),
                status: if key == me && member.is_none() {
                    DeviceStatus::RemovedSelf
                } else if key == me {
                    DeviceStatus::ThisDevice
                } else if member.is_some() {
                    DeviceStatus::Member
                } else {
                    DeviceStatus::Removed
                },
                added_by: member.and_then(|member| member.added_by),
                contact: contacts.0.get(&key).cloned(),
                quiet: 0,
            }
        })
        .collect()
}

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
    /// rounds, and never less than [`ACTIVE_MIN_SECONDS`]. Rounds of its own,
    /// when it is a quiet one.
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
    /// Private sessions that are let in now. They are no devices.
    pub guests: Vec<GuestView>,
    /// The links that let somebody in now.
    pub links: Vec<LinkView>,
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
fn added(devices: &[DeviceView], device: MemberKey) -> Vec<String> {
    let mut found = Vec::new();
    let mut admitters = vec![device];
    while let Some(admitter) = admitters.pop() {
        for view in devices {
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

/// The devices of the map at `now`, with rounds every `interval` seconds:
/// this device first, then members, then removed devices, each by name.
pub fn map_devices(views: &[DeviceView], now: u64, interval: u64) -> Vec<MapDevice> {
    let window = |device: &DeviceView| {
        let interval = interval.max(device.quiet);
        interval.saturating_mul(2).max(ACTIVE_MIN_SECONDS)
    };
    let name_of = |key| {
        views.iter().find(|device| device.key == key).map_or_else(
            || format!("an unknown device ({})", &key.hex()[..16]),
            |device| device.name.clone(),
        )
    };
    let mut devices: Vec<MapDevice> = views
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
                    DeviceStatus::Member => added(views, device.key),
                    _ => Vec::new(),
                },
                last_session_at: last,
                sessions: contact.map_or(0, |contact| contact.sessions),
                via: contact.map(|contact| contact.via.as_str()),
                active: device.status == DeviceStatus::Member
                    && last.is_some_and(|last| now.saturating_sub(last) <= window(device)),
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
    devices
}

/// Whether this device itself was removed.
pub fn this_removed(views: &[DeviceView]) -> bool {
    views
        .iter()
        .any(|device| device.status == DeviceStatus::RemovedSelf)
}

/// Why the devices the user picked on the map cannot be removed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotRemoved {
    /// A fingerprint names no current member, or more than one.
    Unknown,
    /// This device was removed itself, so its removals would not count.
    NotAMember,
    /// The list includes this device.
    ThisDevice,
}

/// Removes the members with these fingerprints: all of them or, when one
/// cannot be removed, none. The caller saves the device before it goes on.
pub fn remove(device: &mut Device, fingerprints: &[String]) -> Result<usize, NotRemoved> {
    let members = device.roster.members();
    if !members.contains_key(&device.member_key()) {
        return Err(NotRemoved::NotAMember);
    }
    let mut keys = std::collections::BTreeSet::new();
    for fingerprint in fingerprints {
        let mut matching = members
            .keys()
            .filter(|key| key.hex()[..16] == **fingerprint);
        match (matching.next(), matching.next()) {
            (Some(key), None) => keys.insert(*key),
            _ => return Err(NotRemoved::Unknown),
        };
    }
    if keys.is_empty() {
        return Err(NotRemoved::Unknown);
    }
    let keys: Vec<MemberKey> = keys.into_iter().collect();
    device.remove_each(&keys).map_err(|error| match error {
        MembershipError::NotAMember(_) => NotRemoved::NotAMember,
        MembershipError::WouldRemoveSelf(_) => NotRemoved::ThisDevice,
    })?;
    Ok(keys.len())
}

/// A note's retained versions, newest first. The writing device's name
/// replaces the author label the replica reports; the label of a removed or
/// unknown author is kept as is.
pub fn note_versions(device: &Device, path: &str) -> Vec<pkm_core::versions::NoteVersion> {
    let mut versions = device.replica.note_versions(path);
    let named = device.roster.named();
    for version in &mut versions {
        // The label is the device's key in hex, plus an incarnation suffix.
        let label = version.device.split(" (incarnation ").next();
        if let Some(member) = label.and_then(MemberKey::from_hex)
            && let Some(name) = named.get(&member)
        {
            version.device = name.clone();
        }
    }
    versions
}
